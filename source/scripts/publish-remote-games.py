"""Publish standard packs as a metadata directory and self-contained single-game ZIPs.

Input packs are never changed. Upload the output folder without changing its structure.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import shutil
from urllib.parse import urlparse
import zipfile


def sha(data):
    return hashlib.sha256(data).hexdigest()


def safe(path):
    return (isinstance(path, str) and len(path) < 240 and
            re.fullmatch(r'[A-Za-z0-9._/-]+', path) and not path.startswith('/') and
            not path.endswith('/') and '//' not in path and
            not any(p in ('.', '..') for p in path.split('/')))


def manifest(archive):
    name = 'manifest.json' if 'manifest.json' in archive.namelist() else 'game-pack/manifest.json'
    if archive.getinfo(name).file_size > 1048576:
        raise ValueError('manifest exceeds 1 MiB')
    value = json.loads(archive.read(name).decode('utf-8'))
    if value.get('schema') != 1 or value.get('kind') != 'game-resources':
        raise ValueError('requires schema=1, kind=game-resources')
    paths = [f['path'] for f in value['files']]
    if len(paths) != len(set(paths)) or not all(safe(p) for p in paths):
        raise ValueError('duplicate or unsafe manifest paths')
    names = [f.filename for f in archive.infolist() if not f.is_dir()]
    if len(names) != len(set(names)) or not all(safe(p) for p in names):
        raise ValueError('duplicate or unsafe ZIP entries')
    if set(names) - set(paths) - {name}:
        raise ValueError('undeclared ZIP entries')
    return value


def checked(archive, entry, maximum=64 * 1024 * 1024):
    if entry['bytes'] > maximum or archive.getinfo(entry['path']).file_size > maximum:
        raise ValueError('console ROM or image exceeds conversion limit')
    data = archive.read(entry['path'])
    if len(data) != entry['bytes'] or sha(data) != entry['sha256']:
        raise ValueError('source bytes/hash mismatch: ' + entry['path'])
    return data


def console_rom(data, system, path):
    extensions = {'nes': ('.nes',), 'gba': ('.gba',), 'md': ('.md', '.gen', '.bin'),
                  'sfc': ('.sfc', '.smc'), 'gbc': ('.gbc', '.gb'), 'wsc': ('.wsc', '.ws'), 'pce': ('.pce',)}
    if path.lower().endswith('.zip'):
        with zipfile.ZipFile(io.BytesIO(data)) as inner:
            choices = [e for e in inner.infolist() if not e.is_dir() and
                       PurePosixPath(e.filename.lower()).suffix in extensions[system]]
            if len(choices) != 1 or choices[0].file_size > 64 * 1024 * 1024:
                raise ValueError('inner ZIP must contain exactly one supported console ROM')
            data = inner.read(choices[0])
    if system == 'nes' and not data.startswith(b'NES\x1a'):
        raise ValueError('invalid iNES ROM')
    if system == 'md' and (len(data) < 512 or data[256:260] != b'SEGA'):
        raise ValueError('MD ROM must be raw SEGA format, convert SMD first')
    if not data:
        raise ValueError('empty ROM')
    return data


def write_json(path, value):
    data = (json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + '.part')
    temporary.write_bytes(data)
    temporary.replace(path)


def publish_game(archive, package, original, output, base_url):
    game = dict(original)
    declared = {f['path']: dict(f) for f in package['files']}
    if not safe(game['path']) or game['path'] not in declared or game['hash'] != declared[game['path']]['sha256']:
        raise ValueError('game and file identity mismatch')
    system = game['system']
    converted = None
    original_path = game['path']
    if system in ('nes', 'gba', 'md', 'sfc', 'gbc', 'wsc', 'pce'):
        converted = console_rom(checked(archive, declared[original_path]), system, original_path)
        game['hash'] = sha(converted)
        game['path'] = 'roms/' + system + '/' + game['hash'] + '.' + system
        game['bytes'] = len(converted)
    game['id'] = 'remote-' + game['hash']
    # Original group IDs cannot refer to the new content-based directory IDs.
    game.pop('group', None)
    selected = [original_path] + list(game.get('dependencies', []))
    if game.get('bios'):
        bios = str(PurePosixPath(original_path).parent / game['bios'])
        if declared.get(bios, {}).get('sha256') != game.get('biosHash'):
            raise ValueError('missing/mismatched BIOS')
        selected.append(bios)
    if game.get('art'):
        selected.append(game['art'])
    selected = list(dict.fromkeys(selected))
    needed = sum(declared[p]['bytes'] for p in selected if p in declared) + (len(converted) if converted else 0) + 2 * 1024 * 1024
    if shutil.disk_usage(output).free < needed + 512 * 1024 * 1024:
        raise OSError('insufficient output space; preserve at least 512 MiB')
    files = []
    destination = output / 'roms' / (game['hash'] + '.zip')
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix('.part')
    try:
        with zipfile.ZipFile(temporary, 'w', compression=zipfile.ZIP_STORED, allowZip64=True) as target:
            for path in selected:
                if not safe(path) or path not in declared or declared[path].get('external'):
                    raise ValueError('single-game package must contain all dependencies: ' + path)
                spec = declared[path]
                if path == original_path and converted is not None:
                    target.writestr(game['path'], converted)
                    files.append({'path': game['path'], 'bytes': len(converted), 'sha256': game['hash']})
                    continue
                digest = hashlib.sha256()
                count = 0
                # Stream large arcade ROMs/dependencies without extracting the full source pack.
                with archive.open(path) as source, target.open(zipfile.ZipInfo(path), 'w', force_zip64=True) as sink:
                    while True:
                        block = source.read(262144)
                        if not block:
                            break
                        count += len(block)
                        digest.update(block)
                        sink.write(block)
                if count != spec['bytes'] or digest.hexdigest() != spec['sha256']:
                    raise ValueError('source bytes/hash mismatch: ' + path)
                files.append({'path': path, 'bytes': count, 'sha256': digest.hexdigest()})
            single = {'schema': 1, 'kind': 'game-resources', 'version': package.get('version', '1'),
                      'games': [game], 'files': files}
            target.writestr('manifest.json', json.dumps(single, ensure_ascii=False).encode('utf-8'))
        digest = hashlib.sha256()
        with temporary.open('rb') as stream:
            for block in iter(lambda: stream.read(262144), b''):
                digest.update(block)
        package_hash = digest.hexdigest()
        destination = destination.with_name(game['hash'] + '-' + package_hash + '.zip')
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)
    record = {k: game[k] for k in ('id', 'title', 'system', 'path', 'hash', 'bytes', 'version', 'players', 'genre', 'aliases') if k in game}
    record.update(installUrl=base_url + '/roms/' + destination.name,
                  installBytes=destination.stat().st_size)
    record['installSha256'] = package_hash
    if game.get('art'):
        # Pillow is only required when input packs actually supply artwork.
        from PIL import Image
        data = checked(archive, declared[game['art']], 524288)
        with Image.open(io.BytesIO(data)) as image:
            if image.width * image.height > 16000000:
                raise ValueError('cover dimensions exceed limit')
            image.thumbnail((384, 288))
            cover = output / 'covers' / (game['hash'] + '.jpg')
            cover.parent.mkdir(parents=True, exist_ok=True)
            image.convert('RGB').save(cover, 'JPEG', quality=82)
            immutable = cover.with_name(sha(cover.read_bytes()) + '.jpg')
            cover.replace(immutable)
            cover = immutable
            record['coverThumbUrl'] = base_url + '/covers/' + cover.name
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path, help='standard ZIP or directory containing final ZIPs')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--base-url', required=True, help='HTTPS URL serving the output directory')
    parser.add_argument('--tag', default='', help='Remote catalog release tag, for example v1.0.0')
    parser.add_argument('--system', choices=('nes', 'gba', 'md', 'sfc', 'gbc', 'wsc', 'pce', 'arcade'))
    parser.add_argument('--limit', type=int, default=0, help='test sample limit; zero publishes all')
    args = parser.parse_args()
    if args.tag and not re.fullmatch(r'[A-Za-z0-9._-]{1,100}', args.tag):
        parser.error('--tag contains unsupported characters')
    address = urlparse(args.base_url)
    if address.scheme != 'https' or not address.netloc or address.username or address.query or address.fragment:
        parser.error('--base-url must be a plain HTTPS directory URL')
    args.output.mkdir(parents=True, exist_ok=True)
    packs = sorted(args.input.glob('*.zip')) if args.input.is_dir() else [args.input]
    if not packs:
        parser.error('no final ZIPs found')
    records, errors, seen = [], [], set()
    for pack in packs:
        with zipfile.ZipFile(pack) as archive:
            package = manifest(archive)
            for game in package['games']:
                if args.system and game.get('system') != args.system:
                    continue
                if args.limit and len(records) >= args.limit:
                    break
                try:
                    record = publish_game(archive, package, game, args.output, args.base_url.rstrip('/'))
                    if record['hash'] not in seen:
                        records.append(record)
                        seen.add(record['hash'])
                except OSError:
                    raise
                except Exception as error:
                    errors.append({'pack': pack.name, 'id': game.get('id'), 'error': str(error)})
        print(f'{pack.name}: published {len(records)}, skipped {len(errors)}', flush=True)
        if args.limit and len(records) >= args.limit:
            break
    catalog = {'schema': 1, 'kind': 'game-catalog'}
    if args.tag:
        catalog['releaseTag'] = args.tag
    catalog['games'] = records
    if len(records) > 50000 or len(json.dumps(catalog, ensure_ascii=False).encode('utf-8')) > 64 * 1024 * 1024:
        raise ValueError('catalog exceeds application limits')
    # Commit directory last: every advertised install URL has a real output ZIP and digest.
    write_json(args.output / 'publish-report.json', {'published': len(records), 'skipped': len(errors), 'errors': errors})
    if errors or not records:
        print('Catalog was not replaced: resolve publish-report.json errors first.')
        return 2
    write_json(args.output / 'catalog.json', catalog)
    print(f'Output: {args.output.resolve()}; upload contents to {args.base_url}')
    return 0 if records and not errors else 2


if __name__ == '__main__':
    raise SystemExit(main())
