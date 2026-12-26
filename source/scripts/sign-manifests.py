#!/usr/bin/env python3
"""Offline ACMF1 signer/verifier. Private-repository signing inputs stay outside web and APK assets."""
import argparse
import base64
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
SCOPES = ('remote-catalog', 'cheat-index')
TYPES = {'all', 'fc', 'sfc', 'gba', 'md', 'mame', 'arcade', 'arcade-zh'}


def openssl(*args, data=None):
    command = os.environ.get('ARCADE_OPENSSL') or shutil.which('openssl')
    if not command and os.name == 'nt':
        candidate = Path('C:/Program Files/Git/usr/bin/openssl.exe')
        if candidate.is_file():
            command = str(candidate)
    if not command:
        raise ValueError('Install OpenSSL or set ARCADE_OPENSSL to its executable')
    result = subprocess.run([command, *map(str, args)], input=data, capture_output=True)
    if result.returncode:
        raise ValueError('OpenSSL operation failed: ' + result.stderr.decode('utf-8', 'replace')[:300])
    return result.stdout


def digest(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def public_key(path):
    der = openssl('pkey', '-in', path, '-pubout', '-outform', 'DER')
    if len(der) != 91 or not der.hex().startswith('3059301306072a8648ce3d020106082a8648ce3d030107034200'):
        raise ValueError('A P-256 key is required')
    return base64.b64encode(der).decode('ascii')


def temporary():
    parent = ROOT / 'artifacts/tmp/manifest-signatures'
    parent.mkdir(parents=True, exist_ok=True)
    return tempfile.TemporaryDirectory(dir=parent)


def canonical(scope, kid, revision, generated, length, sha):
    fields = ['ACMF1', 'ES256', scope, kid, str(revision), str(generated), str(length), sha]
    if scope not in SCOPES or not re.fullmatch('[A-Za-z0-9_-]{1,64}', kid):
        raise ValueError('Invalid scope or kid')
    for value, maximum in ((str(revision), 16), (str(generated), 13), (str(length), 10)):
        if not re.fullmatch('[1-9][0-9]{0,' + str(maximum - 1) + '}', value):
            raise ValueError('Invalid revision, generatedAt or length')
    if not re.fullmatch('[a-f0-9]{64}', sha):
        raise ValueError('Invalid SHA-256')
    return ('\n'.join(fields) + '\n').encode('ascii')


def sign(path, scope, kid, revision, key, keys_file, generated=None):
    path = Path(path)
    if b'\r\n' in path.read_bytes():
        raise ValueError('Normalize the manifest to LF before signing; never normalize after signing')
    keys = json.loads(Path(keys_file).read_text(encoding='utf-8'))
    if keys.get(kid) != public_key(key):
        raise ValueError('Private key does not match the reviewed public key')
    body = canonical(scope, kid, revision, generated or int(time.time()), path.stat().st_size, digest(path))
    signature = openssl('dgst', '-sha256', '-sign', key, data=body)
    output = Path(str(path) + '.sig')
    stage = Path(str(output) + '.tmp')
    stage.write_bytes(body + base64.b64encode(signature) + b'\n')
    stage.replace(output)
    verify(path, scope, keys_file)
    return output


def verify(path, scope, keys_file):
    path = Path(path)
    envelope = Path(str(path) + '.sig').read_bytes()
    if len(envelope) > 4096:
        raise ValueError('Signature envelope too large')
    fields = envelope.decode('ascii').split('\n')
    if len(fields) != 10 or fields[-1] != '' or fields[0:2] != ['ACMF1', 'ES256'] or fields[2] != scope:
        raise ValueError('Invalid envelope or scope')
    body = canonical(fields[2], fields[3], fields[4], fields[5], fields[6], fields[7])
    keys = json.loads(Path(keys_file).read_text(encoding='utf-8'))
    if fields[3] not in keys:
        raise ValueError('Unknown kid')
    der = base64.b64decode(keys[fields[3]], validate=True)
    signature = base64.b64decode(fields[8], validate=True)
    if base64.b64encode(signature).decode('ascii') != fields[8]:
        raise ValueError('Noncanonical signature')
    with temporary() as work:
        work = Path(work)
        (work / 'key.der').write_bytes(der)
        (work / 'key.pem').write_bytes(openssl('pkey', '-pubin', '-inform', 'DER', '-in', work / 'key.der', '-outform', 'PEM'))
        (work / 'signature.der').write_bytes(signature)
        openssl('dgst', '-sha256', '-verify', work / 'key.pem', '-signature', work / 'signature.der', data=body)
    if path.stat().st_size != int(fields[6]) or digest(path) != fields[7]:
        raise ValueError('Body length or digest mismatch')
    value = json.loads(path.read_text(encoding='utf-8'))
    if scope == 'cheat-index' and value.get('revision') != int(fields[4]):
        raise ValueError('Cheat index revision mismatch')
    return int(fields[4])


def write(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')


def prepare_catalog(source, output):
    value = json.loads(Path(source).read_text(encoding='utf-8'))
    if value.get('schema') not in (1, 2) or value.get('kind') != 'game-catalog':
        raise ValueError('Unsupported catalog')
    header = {k: value[k] for k in ('schema', 'kind', 'releaseTag', 'generatedAt') if k in value}
    fields = {'id', 'hash', 'title', 'system', 'path', 'bytes', 'version', 'aliases', 'players', 'genre', 'group',
              'coverUrl', 'coverThumbUrl', 'hasPreview', 'visible', 'downloadable', 'planRevision', 'romset', 'core',
              'driver', 'py_full', 'py_abbr', 'dependencies', 'bundledPaths', 'downloadId', 'downloadVerified', 'delivery'}
    header['games'] = [{k: v for k, v in row.items() if k in fields} for row in value['games'] if row.get('visible', value['schema'] == 1) is True]
    if not header['games']:
        raise ValueError('No public games; refusing to stage an empty replacement catalog')
    for row in header['games']:
        row['visible'] = True
    value = header
    value['gameCount'] = len(value['games'])
    value['counts'] = {'public': len(value['games']), 'hidden': 0}
    from collections import Counter
    value['systems'] = dict(Counter(row.get('system', '') for row in value['games']))
    write(output, value)


def prepare_cheats(source, packages, output, revision):
    # Both outputs are staged outside the website: public index and a PRIVATE server map.
    output = Path(output)
    if (ROOT / 'source/www').resolve() in output.resolve().parents:
        raise ValueError('Private package staging must stay outside the public website')
    if output.exists():
        raise ValueError('Use an absent output directory so an incomplete batch cannot replace a release')
    if not isinstance(revision, int) or revision < 1:
        raise ValueError('revision must increase monotonically')
    value = json.loads(Path(source).read_text(encoding='utf-8'))
    if value.get('schema') != 1 or value.get('kind') != 'cheat-resource-index':
        raise ValueError('Unsupported cheat index')
    public, private, seen = [], [], set()
    for old in value['resources']:
        kinds = [x[7:] for x in old.get('provides', []) if x.startswith('cheats:')]
        if len(kinds) != 1 or kinds[0] not in TYPES or kinds[0] in seen:
            raise ValueError('Duplicate or unknown cheat type')
        seen.add(kinds[0])
        name = old['name']
        if Path(name).name != name or '/' in name or '\\' in name:
            raise ValueError('Invalid package filename')
        pack = Path(packages) / name
        if pack.stat().st_size != old['bytes'] or digest(pack) != old['sha256']:
            raise ValueError('Package digest/length mismatch: ' + name)
        expanded, sha = 0, hashlib.sha256()
        with gzip.open(pack, 'rb') as stream:
            for block in iter(lambda: stream.read(65536), b''):
                expanded += len(block)
                if expanded > 160 * 1024 * 1024:
                    raise ValueError('Expanded package too large')
                sha.update(block)
        row = {k: old[k] for k in ('id', 'version', 'name', 'bytes', 'sha256', 'gameCount', 'cheatCount', 'format', 'provides', 'dependsOn', 'description', 'requiredBytes') if k in old}
        row.update(expandedBytes=expanded, expandedSha256=sha.hexdigest(), access='account-ticket', revision=revision)
        public.append(row)
        private.append(dict(id=row['id'], type=kinds[0], sha256=row['sha256'], bytes=row['bytes'],
                            path='/cheat-packs/' + row['sha256'] + '.gz'))
    if seen != TYPES:
        raise ValueError('All eight cheat types, including arcade-zh, must be included')
    output.mkdir(parents=True)
    write(output / 'public/childhood-arcade-cheats.json', dict(schema=1, kind='cheat-resource-index', releaseTag=value.get('releaseTag', ''), updatedAt=value.get('updatedAt', ''), revision=revision, resources=public))
    write(output / 'private/cheat-delivery.json', dict(schema=1, revision=revision, resources=private))
    for row, old in zip(private, value['resources']):
        dest = output / ('private' + row['path'])
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(Path(packages) / old['name'], dest)


def stage_catalog_pointers(catalog_file, website, output, revision, website_only=False):
    value = json.loads(catalog_file.read_text(encoding='utf-8'))
    if not re.fullmatch(r'[A-Za-z0-9._-]{1,100}', value.get('releaseTag', '')):
        raise ValueError('Catalog needs a valid releaseTag')
    catalog_sha = digest(catalog_file)
    for filename in ('version.json', 'test-version.json'):
        source = Path(website) / 'upgrade' / filename
        if not source.is_file():
            if website_only:
                raise ValueError('Missing version pointer: ' + filename)
            continue
        pointer = json.loads(source.read_text(encoding='utf-8'))
        descriptor = pointer.get('remoteCatalogV2')
        if not isinstance(descriptor, dict):
            raise ValueError('No V2 descriptor in ' + filename)
        # Keep the built-in resource index, app releases and all unknown fields intact.
        if revision <= int(descriptor.get('revision', 0)):
            raise ValueError('Catalog revision must exceed ' + filename)
        descriptor.update(releaseTag=value['releaseTag'], bytes=catalog_file.stat().st_size,
                          sha256=catalog_sha, revision=revision)
        descriptor['backupUrl'] = 'https://childhood.kugent.com/games/remote/v2/catalog.json'
        descriptor['url'] = descriptor['backupUrl'] if website_only else (
            'https://gitee.com/jiavir/childhood-games/releases/download/' + value['releaseTag'] + '/remote-game-catalog-v2.json')
        write(output / 'public/upgrade' / filename, pointer)
    return value


def stage_catalog(catalog, website, output, revision, kid, key, keys):
    output = Path(output)
    for root in (Path(website).resolve(), (ROOT / 'source/www').resolve()):
        if output.resolve() == root or root in output.resolve().parents:
            raise ValueError('Catalog staging must stay outside the website')
    if output.exists():
        raise ValueError('Use an absent release staging directory')
    current = Path(website) / 'games/remote/v2/catalog.json'
    if current.with_suffix('.json.sig').is_file() and revision <= verify(current, 'remote-catalog', keys):
        raise ValueError('Catalog revision must exceed the current signed directory')
    body = output / 'public/games/remote/v2/catalog.json'
    prepare_catalog(catalog, body)
    if body.stat().st_size > 64 * 1024 * 1024:
        raise ValueError('Catalog exceeds the Android client limit of 64 MiB')
    sign(body, 'remote-catalog', kid, revision, key, keys)
    value = stage_catalog_pointers(body, website, output, revision, website_only=True)
    assets = output / 'release-assets'
    assets.mkdir()
    for suffix in ('', '.sig'):
        shutil.copyfile(str(body) + suffix, assets / ('remote-game-catalog-v2.json' + suffix))
    write(output / 'batch.json', dict(catalogRevision=revision, releaseTag=value['releaseTag'],
          catalogSha256=digest(body), publicGames=len(value['games']), state='staged-not-deployed'))
    return output


def stage_release(catalog, index, packages, website, output, catalog_revision, cheat_revision, kid, key, keys):
    output = Path(output)
    if output.resolve() == Path(website).resolve() or Path(website).resolve() in output.resolve().parents:
        raise ValueError('Private release staging must stay outside the website')
    if (ROOT / 'source/www').resolve() in output.resolve().parents:
        raise ValueError('Private package staging must stay outside the public website')
    if output.exists():
        raise ValueError('Use an absent release staging directory')
    # Validate signing inputs before touching any output.
    if json.loads(Path(keys).read_text(encoding='utf-8')).get(kid) != public_key(key):
        raise ValueError('Signing key mismatch')
    catalog_file = output / 'public/games/remote/v2/catalog.json'
    prepare_catalog(catalog, catalog_file)
    temporary_cheats = output / 'cheats-staging'
    prepare_cheats(index, packages, temporary_cheats, cheat_revision)
    shutil.copytree(temporary_cheats / 'public', output / 'public/games/cheats')
    shutil.move(str(temporary_cheats / 'private'), str(output / 'private'))
    if temporary_cheats.resolve().parent != output.resolve():
        raise ValueError('Unexpected staging path')
    shutil.rmtree(temporary_cheats)
    cheat_file = output / 'public/games/cheats/childhood-arcade-cheats.json'
    sign(catalog_file, 'remote-catalog', kid, catalog_revision, key, keys)
    sign(cheat_file, 'cheat-index', kid, cheat_revision, key, keys)
    value = stage_catalog_pointers(catalog_file, website, output, catalog_revision)
    assets = output / 'release-assets'
    assets.mkdir()
    for suffix in ('', '.sig'):
        shutil.copyfile(str(catalog_file) + suffix, assets / ('remote-game-catalog-v2.json' + suffix))
    write(output / 'batch.json', dict(catalogRevision=catalog_revision, cheatRevision=cheat_revision,
          catalogSha256=digest(catalog_file), cheatIndexSha256=digest(cheat_file),
          publicGames=len(value['games']), cheatTypes=len(TYPES), state='staged-not-deployed'))
    return output


def check_private_key_location(path):
    target = Path(path).resolve()
    for public in (ROOT / 'source/www', ROOT / 'source/app/src/main/assets'):
        if target == public.resolve() or public.resolve() in target.parents:
            raise ValueError('Private keys must stay outside website and APK assets')


def stage_cheats(index, packages, output, revision, kid, key, keys):
    # Cheat-only publication must not alter the game catalog or app version pointers.
    if json.loads(Path(keys).read_text(encoding='utf-8')).get(kid) != public_key(key):
        raise ValueError('Signing key mismatch')
    output = Path(output)
    prepare_cheats(index, packages, output, revision)
    public = output / 'public/games/cheats'
    public.mkdir(parents=True)
    manifest = public / 'childhood-arcade-cheats.json'
    (output / 'public/childhood-arcade-cheats.json').rename(manifest)
    sign(manifest, 'cheat-index', kid, revision, key, keys)
    write(output / 'batch.json', dict(cheatRevision=revision, releaseTag=json.loads(manifest.read_text(encoding='utf-8'))['releaseTag'],
          cheatIndexSha256=digest(manifest), cheatTypes=len(TYPES), state='staged-not-deployed'))
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    for action in ('sign', 'verify'):
        p = sub.add_parser(action)
        p.add_argument('file', type=Path)
        p.add_argument('--scope', choices=SCOPES, required=True)
        p.add_argument('--public-keys', type=Path, default=ROOT / 'source/manifest-public-keys.json')
        if action == 'sign':
            p.add_argument('--kid', required=True)
            p.add_argument('--revision', type=int, required=True)
            p.add_argument('--key', type=Path, required=True)
    p = sub.add_parser('prepare-catalog')
    p.add_argument('source', type=Path)
    p.add_argument('--output', type=Path, required=True)
    p = sub.add_parser('prepare-cheats')
    p.add_argument('source', type=Path)
    p.add_argument('--packages', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--revision', type=int, required=True)
    p = sub.add_parser('stage')
    for name in ('catalog', 'index', 'packages', 'website', 'output', 'key', 'public-keys'):
        p.add_argument('--' + name, type=Path, required=True)
    p.add_argument('--catalog-revision', type=int, required=True)
    p.add_argument('--cheat-revision', type=int, required=True)
    p.add_argument('--kid', required=True)
    p = sub.add_parser('stage-catalog')
    for name in ('catalog', 'website', 'output', 'key', 'public-keys'):
        p.add_argument('--' + name, type=Path, required=True)
    p.add_argument('--revision', type=int, required=True)
    p.add_argument('--kid', required=True)
    p = sub.add_parser('stage-cheats')
    for name in ('index', 'packages', 'output', 'key', 'public-keys'):
        p.add_argument('--' + name, type=Path, required=True)
    p.add_argument('--revision', type=int, required=True)
    p.add_argument('--kid', required=True)
    p = sub.add_parser('keygen')
    p.add_argument('--private-key', type=Path, required=True)
    p.add_argument('--kid', required=True)
    p.add_argument('--public-keys', type=Path, required=True)
    args = parser.parse_args()
    if args.command in ('sign', 'stage', 'stage-catalog', 'stage-cheats'):
        check_private_key_location(args.key)
    if args.command == 'sign':
        print(sign(args.file, args.scope, args.kid, args.revision, args.key, args.public_keys))
    elif args.command == 'verify':
        print('Verified revision', verify(args.file, args.scope, args.public_keys))
    elif args.command == 'stage':
        print(stage_release(args.catalog, args.index, args.packages, args.website, args.output, args.catalog_revision, args.cheat_revision, args.kid, args.key, args.public_keys))
    elif args.command == 'stage-catalog':
        print(stage_catalog(args.catalog, args.website, args.output, args.revision, args.kid, args.key, args.public_keys))
    elif args.command == 'stage-cheats':
        print(stage_cheats(args.index, args.packages, args.output, args.revision, args.kid, args.key, args.public_keys))
    elif args.command == 'prepare-catalog':
        prepare_catalog(args.source, args.output)
    elif args.command == 'prepare-cheats':
        if args.revision < 1:
            parser.error('revision must increase monotonically')
        prepare_cheats(args.source, args.packages, args.output, args.revision)
    else:
        target = args.private_key.resolve()
        check_private_key_location(target)
        if target.exists() or (args.public_keys.exists() and json.loads(args.public_keys.read_text(encoding='utf-8')) != {}):
            parser.error('Key initialization never overwrites existing keys')
        target.parent.mkdir(parents=True, exist_ok=True)
        openssl('genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256', '-out', target)
        if os.name != 'nt':
            target.chmod(0o600)
        write(args.public_keys, {args.kid: public_key(target)})
        print('Generated signing inputs; private key stays in the private repository signing directory and never in deployment outputs')


if __name__ == '__main__':
    main()
