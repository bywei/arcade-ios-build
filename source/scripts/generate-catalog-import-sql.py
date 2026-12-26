#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Generate a reviewable MySQL import for newly added remote catalog entries.

Only the game master rows are produced. Source rows (arcade_resource_artifact) are
created by the 139 import job afterwards, and sources_json is rebuilt from that
table -- so this script writes an empty sources_json on insert and never touches
sources_json on conflict.

Usage:
  python -X utf8 source/scripts/generate-catalog-import-sql.py \
      --catalog source/www/games/remote/v2/catalog.json \
      --ids-csv <release-import.csv> \
      --output artifacts/resources/ext-01-import/game-rows.sql \
      --plan-revision plan-ext01
"""
import argparse
import csv
import hashlib
import io
import json
import os
import sys

COLUMNS = ('`game_id`', '`download_id`', '`title`', '`system`', '`runtime_hash`',
           '`dependencies_json`', '`sources_json`', '`plan_revision`',
           '`bundled_paths_json`', '`runtime_bytes`', '`visible`', '`downloadable`',
           '`status`', '`updated_at`')

# Fields refreshed when the row already exists. sources_json / dependencies_json are
# deliberately excluded: an existing game may already carry another provider's source
# and dependency graph, and this batch must not overwrite it.
UPDATE_FIELDS = ('`download_id`', '`title`', '`system`', '`runtime_hash`', '`runtime_bytes`',
                 '`bundled_paths_json`', '`plan_revision`')


def quote(value):
    if value is None:
        return 'NULL'
    text = str(value).replace('\\', '\\\\').replace("'", "''")
    return "'" + text + "'"


def flag(value):
    return 'TRUE' if value else 'FALSE'


def synthetic_download_id(game_id):
    # download_id is NOT NULL UNIQUE in the master table and the legacy client only ever
    # reads it from the catalog, so derive a stable 24-hex value instead of leaving NULL.
    return hashlib.sha256(('ext01:' + game_id).encode('utf-8')).hexdigest()[:24]


def row(game, plan_revision):
    dependencies = game.get('dependencies') or []
    bundled = game.get('bundledPaths') or ([game['path']] if game.get('path') else [])
    values = [
        quote(game['id']),
        quote(game.get('downloadId') or synthetic_download_id(game['id'])),
        quote(game.get('title') or game['id']),
        quote(game.get('system') or 'nes'),
        quote(game.get('hash') or ''),
        quote(json.dumps(dependencies, ensure_ascii=False)),
        quote('[]'),
        quote(plan_revision),
        quote(json.dumps(bundled, ensure_ascii=False)),
        str(int(game.get('bytes') or 0)),
        flag(game.get('visible', True)),
        flag(game.get('downloadable', False)),
        quote('ACTIVE'),
        'CURRENT_TIMESTAMP',
    ]
    update = ','.join('%s=VALUES(%s)' % (field, field) for field in UPDATE_FIELDS)
    return ('INSERT INTO arcade_resource_game (%s) VALUES (%s) ON DUPLICATE KEY UPDATE %s,`updated_at`=CURRENT_TIMESTAMP;'
            % (','.join(COLUMNS), ','.join(values), update))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--catalog', required=True)
    parser.add_argument('--ids-csv', required=True, help='CSV with a catalog_id column')
    parser.add_argument('--ids-column', default='catalog_id')
    parser.add_argument('--output', required=True)
    parser.add_argument('--plan-revision', default='plan-ext01')
    parser.add_argument('--expect', type=int, default=0, help='Fail when the id count differs')
    args = parser.parse_args()

    catalog = json.load(io.open(args.catalog, encoding='utf-8'))
    games = {g['id']: g for g in catalog['games']}

    with io.open(args.ids_csv, encoding='utf-8-sig') as stream:
        ids = [r[args.ids_column].strip() for r in csv.DictReader(stream) if r.get(args.ids_column)]
    unique = list(dict.fromkeys(ids))
    if len(unique) != len(ids):
        sys.exit('duplicate ids in %s: %d rows -> %d unique' % (args.ids_csv, len(ids), len(unique)))
    if args.expect and len(unique) != args.expect:
        sys.exit('expected %d ids, got %d' % (args.expect, len(unique)))
    missing = [i for i in unique if i not in games]
    if missing:
        sys.exit('ids missing from catalog: %s' % ', '.join(missing[:10]))

    total_bytes = 0
    lines = []
    for game_id in unique:
        game = games[game_id]
        total_bytes += int(game.get('bytes') or 0)
        lines.append(row(game, args.plan_revision))

    folder = os.path.dirname(os.path.abspath(args.output))
    if folder and not os.path.isdir(folder):
        os.makedirs(folder)

    header = [
        '-- ext-01 batch: game master rows only (%d games, %.2f GB runtime).' % (len(lines), total_bytes / 1073741824.0),
        '-- Generated from %s + %s. Review before applying.' % (os.path.basename(args.catalog), os.path.basename(args.ids_csv)),
        '-- Run precheck-game-rows.sql first; conflicting ids are listed there.',
        '-- sources_json stays empty here: the 139 import job creates artifact rows and rebuilds it.',
        'SET NAMES utf8mb4;',
        'START TRANSACTION;',
    ]
    footer = ['COMMIT;', '']
    with io.open(args.output, 'w', encoding='utf-8', newline='\n') as stream:
        stream.write('\n'.join(header) + '\n')
        stream.write('\n'.join(lines) + '\n')
        stream.write('\n'.join(footer))

    precheck = args.output.replace('.sql', '') + '.precheck.sql'
    chunks = [unique[i:i + 500] for i in range(0, len(unique), 500)]
    with io.open(precheck, 'w', encoding='utf-8', newline='\n') as stream:
        stream.write('-- Rows that already exist and would be updated instead of inserted.\n')
        stream.write("SELECT COUNT(*) AS existing FROM arcade_resource_game WHERE `game_id` IN (\n")
        stream.write(',\n'.join("  " + ','.join(quote(i) for i in chunk) for chunk in chunks))
        stream.write('\n);\n')

    print(json.dumps({
        'games': len(lines),
        'runtimeGB': round(total_bytes / 1073741824.0, 2),
        'sql': os.path.abspath(args.output),
        'precheck': os.path.abspath(precheck),
    }, ensure_ascii=False))


if __name__ == '__main__':
    main()