# -*- coding: utf-8 -*-
"""把内置卡带 ROM（GBA/MD/SFC）打成 139 单款标准包 `remote-<id>.zip`。

与街机版 build-arcade-remote-packs.py 的差别：
- 元数据直接取 `source/release-catalog.json`（内置目录：id/标题/路径/哈希/引擎都已验证过）；
- 卡带没有依赖与 BIOS，manifest 只声明单个 ROM 文件；
- manifest 的 path 沿用内置路径（如 `md/roms/comix-zone.md`），客户端按包内清单落地。

用法：
  python -X utf8 source/scripts/build-console-remote-packs.py \
      --rom-root "artifacts/resources/game-resource/游戏资源包" \
      --catalog source/release-catalog.json \
      --out artifacts/resources/console-139/console-2026-12 \
      --systems gba,md,sfc
"""
import argparse
import csv
import hashlib
import json
import pathlib
import re
import shutil
import zipfile

SLUG = re.compile(r'^[a-z0-9_-]{1,160}$')
SYSTEM_DIR = {'gba': 'GBA', 'md': 'MD', 'sfc': 'SFC', 'nes': '红白机'}


def sha256(path, buffer=4 * 1024 * 1024):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for block in iter(lambda: handle.read(buffer), b''):
            digest.update(block)
    return digest.hexdigest()


def collect(root, systems):
    """按平台目录收文件，返回 {system: {stem: path}}。"""
    found = {}
    for system in systems:
        folder = root / SYSTEM_DIR[system]
        if not folder.is_dir():
            continue
        for path in sorted(folder.iterdir()):
            if path.is_file():
                found.setdefault(system, {})[path.stem] = path
    return found


def build(entry, rom, out_dir):
    game_id = entry['id']
    if not SLUG.match(game_id):
        return None, 'SLUG_INVALID'
    rom_path = entry['path']
    digest = sha256(rom)
    if digest != entry['hash'] or rom.stat().st_size != entry['bytes']:
        return None, 'HASH_DRIFT'
    game = {'id': game_id, 'title': entry['title'], 'system': entry['system'],
            'path': rom_path, 'hash': digest, 'bytes': rom.stat().st_size}
    for key in ('version', 'aliases', 'players', 'genre'):
        if entry.get(key):
            game[key] = entry[key]
    manifest = {'schema': 1, 'kind': 'game-resources', 'version': '2026-12-11',
                'games': [game],
                'files': [{'path': rom_path, 'bytes': rom.stat().st_size, 'sha256': digest}]}
    target = out_dir / ('remote-' + game_id + '.zip')
    temporary = target.with_suffix('.part')
    try:
        with zipfile.ZipFile(temporary, 'w', compression=zipfile.ZIP_STORED, allowZip64=True) as archive:
            archive.writestr(rom_path, rom.read_bytes())
            archive.writestr('manifest.json', json.dumps(manifest, ensure_ascii=False).encode('utf-8'))
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)
    return {'gameId': game_id, 'file': target.name, 'bytes': target.stat().st_size,
            'sha256': sha256(target), 'romBytes': rom.stat().st_size, 'romSha256': digest,
            'system': entry['system'], 'title': entry['title'], 'rom': rom.name}, None


def main():
    parser = argparse.ArgumentParser(description='把内置卡带 ROM 打包成 139 单款标准包')
    parser.add_argument('--rom-root', type=pathlib.Path, required=True)
    parser.add_argument('--catalog', type=pathlib.Path, required=True)
    parser.add_argument('--out', type=pathlib.Path, required=True)
    parser.add_argument('--systems', default='gba,md,sfc')
    parser.add_argument('--clean', action='store_true')
    args = parser.parse_args()

    systems = [x.strip() for x in args.systems.split(',') if x.strip()]
    entries = json.loads(args.catalog.read_text(encoding='utf-8'))
    by_id = {entry['id']: entry for entry in entries}
    found = collect(args.rom_root, systems)

    args.out.mkdir(parents=True, exist_ok=True)
    free = shutil.disk_usage(args.out).free
    need = sum(p.stat().st_size for group in found.values() for p in group.values()) * 1.1 + 128 * 1024 * 1024
    if free < need:
        raise SystemExit('输出空间不足：需要约 %.1f GiB，可用 %.1f GiB' % (need / 2**30, free / 2**30))
    if args.clean:
        for stale in args.out.glob('remote-*.zip'):
            stale.unlink()

    records, failures, rows = [], [], []
    for system, group in found.items():
        for stem, rom in group.items():
            entry = by_id.get(stem)
            if entry is None:
                failures.append({'file': str(rom), 'error': 'NOT_IN_CATALOG'})
                rows.append({'system': system, 'file': rom.name, 'bytes': rom.stat().st_size,
                             'sha256': sha256(rom), 'gameId': '', 'action': 'skip'})
                continue
            record, error = build(entry, rom, args.out)
            if error:
                failures.append({'file': str(rom), 'error': error})
                rows.append({'system': system, 'file': rom.name, 'bytes': rom.stat().st_size,
                             'sha256': entry['hash'], 'gameId': entry['id'], 'action': error})
            else:
                records.append(record)
                rows.append({'system': system, 'file': rom.name, 'bytes': rom.stat().st_size,
                             'sha256': entry['hash'], 'gameId': entry['id'], 'action': 'packed'})

    (args.out / 'packages.json').write_text(json.dumps({
        'generatedAt': '2026-12-11', 'count': len(records),
        'totalBytes': sum(r['bytes'] for r in records),
        'packages': records, 'failures': failures}, ensure_ascii=False, indent=1), encoding='utf-8')
    with open(args.out / 'upload-list.csv', 'w', encoding='utf-8-sig', newline='') as handle:
        writer = csv.DictWriter(handle, fieldnames=['file', 'gameId', 'title', 'system', 'romBytes', 'bytes', 'sha256'])
        writer.writeheader()
        for record in records:
            writer.writerow({k: record[k] for k in writer.fieldnames})
    with open(args.out / 'decision-table.csv', 'w', encoding='utf-8-sig', newline='') as handle:
        writer = csv.DictWriter(handle, fieldnames=['system', 'file', 'bytes', 'sha256', 'gameId', 'action'])
        writer.writeheader()
        writer.writerows(rows)
    print('包数 %d，总体积 %.2f GiB，失败 %d' % (len(records), sum(r['bytes'] for r in records) / 2**30, len(failures)))
    for failure in failures:
        print('  !', failure['file'], failure['error'])
    return 0 if records and not failures else 2


if __name__ == '__main__':
    raise SystemExit(main())