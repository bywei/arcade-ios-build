"""Verify TT release inputs and prepare pinned additional cores and a compatible resource pack.

ROMs and native binaries stay in local build inputs, outside the source repository.
The three variant cores differ from FBNeo by only a few bytes: store verified deltas
and reconstruct a selected variant on first use instead of installing four copies.
"""
import argparse, base64, hashlib, io, json, struct, zipfile
from pathlib import Path

BUILD_HASH = '05bfb52e32a86f0927c11e91e37eec1ec599e233d6e29ed5400b278f3f758eee'
GAMES_HASH = '1ae23cc9304cb8659f4b591a3816013625f6902a062aeb4368af4c54d2faa750'
LIBRARIES = {'fbneo': 'libfbneo.so', 'fbneo-3g': 'libfbneo3g.so',
             'fbneo-5g': 'libfbneo5g.so', 'fbneo-fc': 'libfbneo5w.so'}

def sha(data):
    return hashlib.sha256(data).hexdigest()

def verified(path, expected):
    with path.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != expected:
            raise ValueError('Release input checksum mismatch: ' + str(path))
    return zipfile.ZipFile(path)

def signatures(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        return sorted(str(e.file_size) + ':' + str(e.CRC) for e in archive.infolist()
                      if not e.is_dir() and not e.filename.lower().endswith(
                          ('.png', '.jpg', '.jpeg', '.webp', '.svg', '.txt', '.json')))

def patches(base, variant):
    if len(base) != len(variant):
        raise ValueError('Core variants have different lengths')
    result = []
    for offset in range(0, len(base), 32768):
        a, b = base[offset:offset+32768], variant[offset:offset+32768]
        if a == b:
            continue
        start = None
        for i, (x, y) in enumerate(zip(a, b)):
            if x != y and start is None:
                start = i
            if x == y and start is not None:
                result.append({'offset': offset+start, 'data': base64.b64encode(b[start:i]).decode('ascii')})
                start = None
        if start is not None:
            result.append({'offset': offset+start, 'data': base64.b64encode(b[start:]).decode('ascii')})
    reconstructed = bytearray(base)
    for patch in result:
        data = base64.b64decode(patch['data'])
        reconstructed[patch['offset']:patch['offset']+len(data)] = data
    if reconstructed != variant:
        raise ValueError('Delta reconstruction mismatch')
    return result

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inputs', required=True, type=Path)
    parser.add_argument('--build-root', required=True, type=Path)
    parser.add_argument('--resources-out', required=True, type=Path)
    args = parser.parse_args()
    source = Path(__file__).resolve().parents[1]
    assets = source/'app/src/main/assets'
    native = {}
    with verified(args.inputs/'childhood-arcade-build-inputs-2.0.0.zip', BUILD_HASH) as archive:
        for abi, elf_class, machine in [('armeabi-v7a', 1, 40), ('arm64-v8a', 2, 183)]:
            base = archive.read('childhood-arcade/app/src/main/jniLibs/'+abi+'/libfbneo.so')
            target = args.build_root/'app/src/main/jniLibs'/abi/'libfbneo.so'
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(base)
            for core, library in LIBRARIES.items():
                data = archive.read('childhood-arcade/app/src/main/jniLibs/'+abi+'/'+library)
                if data[:6] != b'\x7fELF'+bytes([elf_class, 1]) or struct.unpack_from('<H', data, 18)[0] != machine:
                    raise ValueError('Core ABI mismatch: '+abi+'/'+library)
                native.setdefault(core, {'library': library, 'abis': {}})['abis'][abi] = {
                    'sha256': sha(data), 'baseSha256': sha(base), 'bytes': len(data),
                    'patches': patches(base, data)}
        notices = args.build_root/'TT_CORE_NOTICES'
        notices.mkdir(exist_ok=True)
        for name in ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'ARCADE_CORE_ORIGIN.json']:
            (notices/name).write_bytes(archive.read('childhood-arcade/'+name))
    profiles = []
    with verified(args.inputs/'childhood-arcade-games-2.0.0.zip', GAMES_HASH) as archive:
        manifest = json.loads(archive.read('manifest.json'))
        declared = {f['path']: f for f in manifest['files']}
        for game in manifest['games']:
            data = archive.read(game['path'])
            if len(data) != game['bytes'] or sha(data) != game['hash']:
                raise ValueError('ROM manifest mismatch: '+game['id'])
            if game.get('system') in ['nes', 'gba', 'md', 'sfc']:
                continue
            core = game['nativeEngineId'].split('-native-')[0]
            if core not in native:  # Existing FBA2012 games retain their tested normalization path.
                continue
            dependencies = []
            if game.get('bios'):
                path = game['path'].rsplit('/', 1)[0]+'/'+game['bios']
                bios = declared[path]
                bios_data = archive.read(path)
                if sha(bios_data) != game['biosHash'] or sha(bios_data) != bios['sha256']:
                    raise ValueError('BIOS checksum mismatch')
                dependencies.append({'name': game['bios'], 'sha256': sha(bios_data),
                                     'signatures': signatures(bios_data)})
            profiles.append({'hash': game['hash'], 'title': game['title'], 'driver': Path(game['path']).stem,
                             'core': core, 'signatures': signatures(data), 'dependencies': dependencies})
        manifest['minHallVersion'] = '1.0.3'
        manifest['version'] = '1.0.3'
        additions = manifest['games']
        if any('\ufffd' in g['title'] for g in additions):
            raise ValueError('Invalid UTF-8 title in additions')
        (source/'release-catalog-additions.json').write_text(json.dumps(additions, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
        catalog_path = args.build_root/'release-catalog.json'
        catalog = json.loads(catalog_path.read_text(encoding='utf-8'))
        hashes, ids = {g['hash'] for g in catalog}, {g['id']: g['hash'] for g in catalog}
        for game in additions:
            if game['id'] in ids and ids[game['id']] != game['hash']:
                raise ValueError('Catalog id collision: '+game['id'])
            if game['hash'] not in hashes:
                catalog.append(game)
                hashes.add(game['hash'])
            if game.get('system') == 'nes':
                rom = args.build_root/'app/src/main/assets'/game['path']
                rom.parent.mkdir(parents=True, exist_ok=True)
                rom.write_bytes(archive.read(game['path']))
        catalog_path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
        args.resources_out.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(args.resources_out, 'w', zipfile.ZIP_DEFLATED) as output:
            output.writestr('manifest.json', json.dumps(manifest, ensure_ascii=False).encode('utf-8'))
            for name in declared:
                data = archive.read(name)
                if sha(data) != declared[name]['sha256']:
                    raise ValueError('Resource mismatch: '+name)
                output.writestr(name, data)
    config = {'schema': 1, 'source': 'TT-csk/childhood-arcade v2.0.0',
              'buildArchiveSha256': BUILD_HASH, 'gamesArchiveSha256': GAMES_HASH,
              'cores': native, 'games': profiles}
    (assets/'arcade-core-profiles.json').write_text(json.dumps(config, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    (source/'MULTICORE_ORIGIN.json').write_text(json.dumps(config, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    (source/'TT_CORE_NOTICES.md').write_text((args.build_root/'TT_CORE_NOTICES/THIRD_PARTY_NOTICES.md').read_text(encoding='utf-8'), encoding='utf-8')
    print(json.dumps({'additionalCores': len(native), 'romProfiles': len(profiles),
                      'resourcePack': str(args.resources_out), 'resourceSha256': hashlib.file_digest(args.resources_out.open('rb'), 'sha256').hexdigest()}))

if __name__ == '__main__':
    main()
