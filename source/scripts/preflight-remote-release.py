#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Check local V2 catalog, image artifacts, version pointers and source state."""
import argparse
import hashlib
import json
import os
import re
import sys


ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CATALOG = os.path.join(ROOT, 'source', 'www', 'games', 'remote', 'v2', 'catalog.json')
COVERS = os.path.join(ROOT, 'source', 'www', 'game-assets', 'remote', 'covers')
PREVIEWS = os.path.join(ROOT, 'source', 'www', 'game-assets', 'remote', 'previews')
SOURCE_MAP = os.path.join(ROOT, 'artifacts', 'resources', 'remote-game-catalog-v2', 'source-map.jsonl')
CHECKLIST = os.path.join(ROOT, 'artifacts', 'resources', 'remote-game-catalog-v2', 'release-checklist.json')


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for block in iter(lambda: stream.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def check_image(url, root, extension):
    prefix = 'https://childhood.kugent.com/game-assets/remote/' + ('covers/' if extension == '.jpg' else 'previews/')
    if not url.startswith(prefix):
        return False, 'wrong domain or path'
    name = url[len(prefix):]
    if not name.endswith(extension) or '/' in name:
        return False, 'invalid filename'
    path = os.path.join(root, name)
    if not os.path.isfile(path):
        return False, 'file missing'
    if sha256(path) + extension != name:
        return False, 'digest mismatch'
    return True, ''


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--website-root', default=os.path.join(ROOT, 'source', 'www'))
    parser.add_argument('--expect-tag', default='v2-2026-12-02')
    parser.add_argument('--skip-version-pointer', action='store_true')
    parser.add_argument('--catalog', default=CATALOG, help='待发布目录；默认线上目录位置')
    parser.add_argument('--covers', default=COVERS, help='封面目录；默认网站封面目录')
    parser.add_argument('--previews', default=PREVIEWS, help='大图目录；默认网站大图目录')
    parser.add_argument('--expect-total', type=int)
    parser.add_argument('--expect-public', type=int)
    parser.add_argument('--expect-hidden', type=int)
    parser.add_argument('--expect-thumbs', type=int)
    parser.add_argument('--expect-previews', type=int)
    parser.add_argument('--skip-source-map', action='store_true', help='新批次条目尚未进 source-map 时跳过行数比对')
    parser.add_argument('--public-keys', default=os.path.join(ROOT, 'source', 'manifest-public-keys.json'))
    parser.add_argument('--unsigned-draft', action='store_true', help='仅检查未发布草稿；该结果不能用于上线验收')
    args = parser.parse_args()
    failures = []
    revision = None
    if not args.unsigned_draft:
        try:
            import importlib.util
            spec = importlib.util.spec_from_file_location('sign_manifests', os.path.join(ROOT, 'source', 'scripts', 'sign-manifests.py'))
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            revision = module.verify(args.catalog, 'remote-catalog', args.public_keys)
        except Exception as error:
            failures.append('catalog signature: ' + str(error))
    warnings = []
    if not os.path.isfile(args.catalog):
        raise SystemExit('catalog missing: ' + args.catalog)
    catalog = json.load(open(args.catalog, encoding='utf-8'))
    games = catalog.get('games') or []
    public = [game for game in games if game.get('visible')]
    hidden = [game for game in games if not game.get('visible')]
    expected = (args.expect_total, args.expect_public, args.expect_hidden)
    if any(v is not None for v in expected):
        want = (args.expect_total or 0, args.expect_public or 0, args.expect_hidden or 0)
        if (len(games), len(public), len(hidden)) != want:
            failures.append('counts: total=%d public=%d hidden=%d expected=%s' %
                            (len(games), len(public), len(hidden), want))
    if catalog.get('releaseTag') != args.expect_tag:
        failures.append('catalog releaseTag=%r expected=%r' % (catalog.get('releaseTag'), args.expect_tag))
    ids = [game.get('id') for game in games]
    if len(set(ids)) != len(ids):
        failures.append('duplicate game ids')
    covers = previews = missing_public = 0
    for game in games:
        cover = game.get('coverThumbUrl') or ''
        preview = game.get('coverUrl') or ''
        if cover:
            covers += 1
            ok, why = check_image(cover, args.covers, '.jpg')
            if not ok:
                failures.append('%s thumbnail: %s' % (game.get('id'), why))
        if game.get('hasPreview'):
            previews += 1
            ok, why = check_image(preview, args.previews, '.png')
            if not ok:
                failures.append('%s preview: %s' % (game.get('id'), why))
        if game.get('visible') and not cover:
            missing_public += 1
    if (args.expect_thumbs is not None and covers != args.expect_thumbs) or \
            (args.expect_previews is not None and previews != args.expect_previews):
        failures.append('images: thumbnails=%d previews=%d public_without_image=%d expected=(%s,%s)' %
                        (covers, previews, missing_public, args.expect_thumbs, args.expect_previews))
    if missing_public:
        warnings.append('public without image: %d' % missing_public)
    if not args.skip_source_map:
        source_rows = [json.loads(line) for line in open(SOURCE_MAP, encoding='utf-8') if line.strip()]
        if len(source_rows) != len(games):
            failures.append('source-map rows=%d catalog rows=%d' % (len(source_rows), len(games)))
        pending = sum(1 for row in source_rows if row.get('availability') != 'verified')
        verified = len(source_rows) - pending
        if verified:
            warnings.append('verified sources=%d; confirm they were really tested' % verified)
    if os.path.isfile(CHECKLIST):
        checklist = json.load(open(CHECKLIST, encoding='utf-8'))
        if checklist.get('readyForRelease'):
            warnings.append('release checklist is green; recheck that source verification was not skipped')
    if not args.skip_version_pointer:
        catalog_bytes = open(args.catalog, 'rb').read()
        catalog_sha = hashlib.sha256(catalog_bytes).hexdigest()
        for name in ('version.json', 'test-version.json'):
            path = os.path.join(args.website_root, 'upgrade', name)
            if not os.path.isfile(path):
                failures.append('missing ' + name)
                continue
            value = json.load(open(path, encoding='utf-8'))
            descriptor = value.get('remoteCatalogV2') or {}
            if not descriptor:
                failures.append('missing V2 descriptor in ' + name)
            if descriptor:
                if revision is not None and descriptor.get('revision') != revision:
                    failures.append('%s catalog revision does not match the signature (%s)' % (name, revision))
                if descriptor.get('releaseTag') != args.expect_tag:
                    failures.append('%s remoteCatalogV2.releaseTag=%r expected=%r' % (name, descriptor.get('releaseTag'), args.expect_tag))
                if descriptor.get('bytes') != len(catalog_bytes):
                    failures.append('%s remoteCatalogV2.bytes=%r catalog bytes=%d（强制校验不一致）' % (name, descriptor.get('bytes'), len(catalog_bytes)))
                if descriptor.get('sha256') != catalog_sha:
                    failures.append('%s remoteCatalogV2.sha256=%r catalog sha256(raw)=%r（强制校验不一致）' % (name, descriptor.get('sha256'), catalog_sha))
    if failures:
        print('FAIL')
        for item in failures[:30]:
            print(' - ' + item)
        if len(failures) > 30:
            print(' - ... %d more failures' % (len(failures) - 30))
        return 1
    print('PASS: %d records, %d public, %d hidden, %d thumbnails, %d previews, %s pending sources' %
          (len(games), len(public), len(hidden), covers, previews, 'n/a' if args.skip_source_map else pending))
    for item in warnings:
        print('WARN: ' + item)
    return 0


if __name__ == '__main__':
    sys.exit(main())
