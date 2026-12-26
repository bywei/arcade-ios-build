"""把街机 ROM 目录打成 139 分发用的单款自包含标准包。

输入：裸 romset 目录（*.zip）+ V2 目录 + 逐文件审计表
输出：`remote-<slug>.zip`（内含 manifest.json）、打包台账、目录修订清单

规则（2026-12-11 已定）：
- 哈希与目录一致的包：沿用目录条目，保留原有依赖声明。
- 哈希不一致的包：按本地 merged 口径，清空依赖，并由台账记录目录应改的新哈希。
- BIOS 若本地存在且目录声明需要，则打进包内并写入 manifest 的 bios/biosHash。
- 没有目录条目的 ROM 不打包，只在台账里标 unsupported，等确认核心支持。

脚本只读输入，不改原 ZIP、不改目录文件。
"""
import argparse
import csv
import hashlib
import json
import pathlib
import re
import shutil
import zipfile

BIOS_NAMES = ('neogeo.zip', 'pgm.zip')
SLUG = re.compile(r'^[a-z0-9_-]{1,160}$')


def sha256(path, buffer=4 * 1024 * 1024):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for block in iter(lambda: stream.read(buffer), b''):
            digest.update(block)
    return digest.hexdigest()


def load_catalog(path):
    catalog = json.loads(path.read_text(encoding='utf-8'))
    by_hash, by_name = {}, {}
    for game in catalog['games']:
        by_hash[game['hash']] = game
        if game.get('system') == 'arcade':
            by_name.setdefault(pathlib.PurePosixPath(game['path']).name.lower(), []).append(game)
    return catalog, by_hash, by_name


def plan(rom_dir, by_hash, by_name):
    """逐 ROM 决定动作，返回待打包清单与台账行。"""
    rows, jobs = [], []
    for path in sorted(rom_dir.glob('*.zip')):
        digest = sha256(path)
        size = path.stat().st_size
        entry = by_hash.get(digest) or (by_name.get(path.name.lower()) or [None])[0]
        row = {'file': path.name, 'bytes': size, 'sha256': digest,
               'catalogId': entry['id'] if entry else '', 'title': entry.get('title') if entry else '',
               'action': '', 'depsCleared': '', 'bios': '', 'blocked': '',
               'coverMissing': '' if (not entry or entry.get('coverUrl')) else 'yes',
               'catalogBytes': entry.get('bytes') if entry else ''}
        if entry is None:
            row['action'] = 'unsupported'
            row['blocked'] = 'NO_CATALOG_ENTRY'
            rows.append(row)
            continue
        if entry['hash'] == digest:
            row['action'] = 'reuse'
        else:
            row['action'] = 'merged'
            row['depsCleared'] = 'yes'
        jobs.append({'path': path, 'entry': entry, 'row': row})
        rows.append(row)
    return rows, jobs


def pick_bios(entry, rom_dir, catalog_by_id):
    """只在目录确实声明 BIOS、且本地有同名文件时打包内嵌 BIOS。

    依赖既可能写成游戏 id（remote-neogeo），也可能写成文件名，两种都要能解析。
    """
    declared = []
    if entry.get('bios'):
        declared.append(entry['bios'])
    for dep in (entry.get('dependencies') or []) + (entry.get('directDependencies') or []):
        name = pathlib.PurePosixPath(dep).name
        linked = catalog_by_id.get(dep)
        if linked is not None:
            name = pathlib.PurePosixPath(linked['path']).name
        declared.append(name)
    for name in declared:
        if name.lower() not in BIOS_NAMES:
            continue
        candidate = rom_dir / name
        if candidate.exists():
            return candidate
    return None


def build(job, out_dir, rom_dir, merged, catalog_by_id):
    rom = job['path']
    entry = job['entry']
    game_id = entry['id']
    slug = game_id[len('remote-'):] if game_id.startswith('remote-') else game_id
    if not SLUG.match(slug):
        return None, 'SLUG_INVALID'
    rom_path = entry['path']            # roms/arcade/<driver>.zip
    files = [{'path': rom_path, 'bytes': rom.stat().st_size, 'sha256': job['row']['sha256']}]
    game = {'id': game_id, 'title': entry['title'], 'system': 'arcade',
            'path': rom_path, 'hash': job['row']['sha256'], 'bytes': rom.stat().st_size}
    for key in ('version', 'aliases', 'players', 'genre'):
        if entry.get(key):
            game[key] = entry[key]
    if merged:
        game.pop('dependencies', None)
    else:
        deps = [d for d in (entry.get('dependencies') or []) if d]
        if deps:
            game['dependencies'] = deps
    bios = pick_bios(entry, rom_dir, catalog_by_id)
    if bios is not None:
        bios_name = bios.name
        bios_bytes = bios.stat().st_size
        bios_sha = sha256(bios)
        game['bios'] = bios_name
        game['biosHash'] = bios_sha
        files.append({'path': pathlib.PurePosixPath(rom_path).parent.joinpath(bios_name).as_posix(),
                      'bytes': bios_bytes, 'sha256': bios_sha})
        job['row']['bios'] = bios_name
    manifest = {'schema': 1, 'kind': 'game-resources', 'version': '2026-12-11',
                'games': [game], 'files': files}
    target = out_dir / ('remote-' + slug + '.zip')
    temporary = target.with_suffix('.part')
    try:
        with zipfile.ZipFile(temporary, 'w', compression=zipfile.ZIP_STORED, allowZip64=True) as archive:
            archive.writestr(rom_path, rom.read_bytes())
            if bios is not None:
                archive.writestr(pathlib.PurePosixPath(rom_path).parent.joinpath(bios.name).as_posix(),
                                 bios.read_bytes())
            archive.writestr('manifest.json', json.dumps(manifest, ensure_ascii=False).encode('utf-8'))
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)
    return {'gameId': game_id, 'slug': slug, 'file': target.name,
            'bytes': target.stat().st_size, 'sha256': sha256(target),
            'romBytes': rom.stat().st_size, 'romSha256': job['row']['sha256'],
            'action': job['row']['action'],
            'bios': job['row']['bios'], 'title': entry['title']}, None


def main():
    parser = argparse.ArgumentParser(description='打包街机 ROM 为 139 单款标准包')
    parser.add_argument('--rom-dir', type=pathlib.Path, required=True)
    parser.add_argument('--catalog', type=pathlib.Path, required=True)
    parser.add_argument('--out', type=pathlib.Path, required=True)
    parser.add_argument('--include', default='', help='只处理这些文件名，逗号分隔；留空表示全部')
    parser.add_argument('--skip', default='', help='跳过这些文件名，逗号分隔')
    parser.add_argument('--clean', action='store_true', help='打包前清空输出目录中已有的 remote-*.zip')
    args = parser.parse_args()

    catalog, by_hash, by_name = load_catalog(args.catalog)
    by_id = {game['id']: game for game in catalog['games']}
    rows, jobs = plan(args.rom_dir, by_hash, by_name)
    include = {x.strip().lower() for x in args.include.split(',') if x.strip()}
    skip = {x.strip().lower() for x in args.skip.split(',') if x.strip()}
    if include:
        jobs = [j for j in jobs if j['path'].name.lower() in include]
    if skip:
        jobs = [j for j in jobs if j['path'].name.lower() not in skip]

    need = sum(j['path'].stat().st_size for j in jobs) * 1.1 + 256 * 1024 * 1024
    args.out.mkdir(parents=True, exist_ok=True)
    free = shutil.disk_usage(args.out).free
    if free < need:
        raise SystemExit('输出空间不足：需要约 %.1f GiB，可用 %.1f GiB' % (need / 2**30, free / 2**30))
    if args.clean:
        for stale in args.out.glob('remote-*.zip'):
            stale.unlink()

    records, failures = [], []
    for index, job in enumerate(jobs, 1):
        record, error = build(job, args.out, args.rom_dir, job['row']['action'] == 'merged', by_id)
        if error:
            failures.append({'file': job['path'].name, 'error': error})
        else:
            records.append(record)
        if index % 25 == 0 or index == len(jobs):
            print('已打包 %d/%d' % (index, len(jobs)), flush=True)

    patches = [{'id': r['gameId'], 'file': r['file'], 'hash': r['romSha256'],
                'bytes': r['romBytes'], 'clearDependencies': True}
               for r in records if r['action'] == 'merged']
    (args.out / 'packages.json').write_text(json.dumps({
        'generatedAt': '2026-12-11', 'count': len(records),
        'totalBytes': sum(r['bytes'] for r in records),
        'packages': records, 'failures': failures,
        'catalogPatches': patches}, ensure_ascii=False, indent=1), encoding='utf-8')
    with open(args.out / 'decision-table.csv', 'w', encoding='utf-8-sig', newline='') as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)
    print('包数 %d，总体积 %.2f GiB，失败 %d，目录待改 %d'
          % (len(records), sum(r['bytes'] for r in records) / 2**30, len(failures), len(patches)))
    return 0 if records and not failures else 2


if __name__ == '__main__':
    raise SystemExit(main())