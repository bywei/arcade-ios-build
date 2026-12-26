"""Offline pinyin enrichment for game catalogs: adds ``py_full`` / ``py_abbr`` search fields.

This is a build-time maintenance script; pypinyin is NOT packaged into the TV app,
and the device never performs pinyin conversion itself.

Usage:
    py -3 source/scripts/pinyin_catalog.py <catalog.json> [<catalog.json> ...]
    py -3 source/scripts/pinyin_catalog.py <catalog.json> --check

The script is idempotent: both fields are regenerated from ``title`` / ``aliases``
on every run, so re-running after a catalog refresh does not accumulate stale data.

Catalog shapes accepted:
    - ``{"schema":..., "games": [...]}``  (remote v1/v2 directory)
    - ``[ {...}, ... ]``                  (builtin release catalog)
"""
import argparse
import json
import re
import sys
from pathlib import Path

try:
    from pypinyin import pinyin, Style
except ImportError:  # pragma: no cover - dependency is declared for the build env
    pinyin = None

HANZI = re.compile(r'[一-鿿]')
BRACKET = re.compile(r'[\(（\[【][^\)）\]】]*[\)）\]】]')
ALIAS_SPLIT = re.compile(r'[,，、/／|；;]')

# 多音字人工覆盖：游戏名常用读音（无声调）。补充新游戏译名时在此登记。
PINYIN_OVERRIDE = {
    '乐': 'le',
    '传': 'chuan',
    '斗': 'dou',
    '藏': 'zang',
    '堡': 'bao',
    '侠': 'xia',
    '螺': 'luo',
}


def strip_brackets(text):
    return BRACKET.sub('', str(text or ''))


def split_aliases(text):
    return [segment for segment in ALIAS_SPLIT.split(str(text or ''))]


def _syllable(ch):
    if ch in PINYIN_OVERRIDE:
        return PINYIN_OVERRIDE[ch]
    return pinyin(ch, style=Style.NORMAL, heteronym=False)[0][0]


def enrich_record(record):
    """Regenerate ``py_full`` / ``py_abbr`` for one game record in place.

    ``py_full``  : space-separated pinyin syllables for hanzi, latin/digit tokens kept as-is.
    ``py_abbr``  : first letters (hanzi pinyin initial + latin token initial), concatenated.
    Records without any hanzi drop both fields; latin-only titles rely on alias/key channels.
    """
    title = str(record.get('title') or '')
    aliases = str(record.get('aliases') or '')
    title_segment = strip_brackets(title)
    alias_segments = [strip_brackets(segment) for segment in split_aliases(aliases)]

    full, abbr = [], []
    has_hanzi = False

    def append_hanzi(text, with_abbr):
        nonlocal has_hanzi
        for ch in text:
            if HANZI.match(ch):
                syllable = _syllable(ch)
                full.append(syllable)
                if with_abbr:
                    abbr.append(syllable[0])
                has_hanzi = True
        # latin / digits / punctuation are covered by the alias and key channels.

    append_hanzi(title_segment, True)
    for segment in alias_segments:
        if segment.strip():
            append_hanzi(segment, False)

    if not has_hanzi:
        record.pop('py_full', None)
        record.pop('py_abbr', None)
        return record

    seen, full_dedup = set(), []
    for token in full:
        if token not in seen:
            seen.add(token)
            full_dedup.append(token)
    record['py_full'] = ' '.join(full_dedup)
    record['py_abbr'] = ''.join(abbr)
    return record


def _games_from_catalog(data):
    if isinstance(data, dict) and isinstance(data.get('games'), list):
        return data['games']
    if isinstance(data, list):
        return data
    return None


def enrich_catalog(path, check_only=False):
    data = json.loads(path.read_text(encoding='utf-8'))
    games = _games_from_catalog(data)
    if games is None:
        raise ValueError(f'{path}: unsupported catalog shape')

    updated = 0
    for record in games:
        if not isinstance(record, dict):
            continue
        before = (record.get('py_full'), record.get('py_abbr'))
        enrich_record(record)
        after = (record.get('py_full'), record.get('py_abbr'))
        if before != after:
            updated += 1

    if check_only:
        return len(games), updated

    payload = json.dumps(data, ensure_ascii=False, indent=2) + '\n'
    part = path.with_name(path.name + '.part')
    part.write_text(payload, encoding='utf-8')
    part.replace(path)
    return len(games), updated


def main():
    parser = argparse.ArgumentParser(description='Add offline pinyin search fields to a game catalog JSON.')
    parser.add_argument('catalogs', nargs='+', type=Path, help='catalog JSON files to enrich')
    parser.add_argument('--check', action='store_true', help='report changes without writing files')
    args = parser.parse_args()

    if pinyin is None:
        print('ERROR: pypinyin is required for offline pinyin enrichment. Install it in the build environment: py -3 -m pip install pypinyin', file=sys.stderr)
        return 2

    for path in args.catalogs:
        total, updated = enrich_catalog(path, check_only=args.check)
        verb = 'would update' if args.check else 'updated'
        print(f'{path.name}: {verb} {updated}/{total} records')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
