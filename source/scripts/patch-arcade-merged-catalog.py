"""把 merged 包的新哈希写回 remote catalog v2。

背景：26 个街机包按"本地 merged"口径重打，包内 ROM 与目录里的 split 版本不同。
数据库侧已用 catalog-patch-merged.sql 改过 runtime_hash / dependencies_json / plan_revision，
这里把同一批值同步进 catalog.json，避免计划接口因 plan_revision 不一致返回 CATALOG_STALE。

用法：
  python -X utf8 source/scripts/patch-arcade-merged-catalog.py            # 只报告差异
  python -X utf8 source/scripts/patch-arcade-merged-catalog.py --apply    # 原地改写
"""
import argparse
import datetime
import json
import pathlib

CATALOG = pathlib.Path('source/www/games/remote/v2/catalog.json')
PACKAGES = pathlib.Path('artifacts/resources/arcade-139/arcade-2026-12/packages.json')
RELEASE_TAG = 'v2-2026-12-11'


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--catalog', type=pathlib.Path, default=CATALOG)
    parser.add_argument('--packages', type=pathlib.Path, default=PACKAGES)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()

    catalog = json.loads(args.catalog.read_text(encoding='utf-8'))
    patches = {p['id']: p for p in json.loads(args.packages.read_text(encoding='utf-8'))['catalogPatches']}
    games = catalog['games']

    changed, missing = [], []
    for index, game in enumerate(games):
        patch = patches.get(game.get('id'))
        if patch is None:
            continue
        revision = '139-' + patch['hash'][:12]
        before = (game.get('hash'), game.get('bytes'))
        game['hash'] = patch['hash']
        game['bytes'] = patch['bytes']
        game['dependencies'] = []
        game['directDependencies'] = []
        game['directPaths'] = []
        game['bundledPaths'] = [game['path']]
        game['planRevision'] = revision
        if before != (patch['hash'], patch['bytes']):
            changed.append((game['id'], before[0][:12], patch['hash'][:12], patch['bytes']))

    found = {g.get('id') for g in games}
    missing = sorted(set(patches) - found)

    print('命中条目 %d，实际改动 %d，目录中缺失 %d' % (len(patches), len(changed), len(missing)))
    for row in changed[:30]:
        print('  %s %s -> %s (%d B)' % row)
    if missing:
        print('  缺失:', missing)

    if args.apply:
        catalog['releaseTag'] = RELEASE_TAG
        catalog['generatedAt'] = datetime.datetime.now().astimezone().replace(microsecond=0).isoformat()
        args.catalog.write_text(json.dumps(catalog, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
        print('已写入', args.catalog, 'releaseTag=', RELEASE_TAG)


if __name__ == '__main__':
    main()