"""Synchronize Android and release-info versions without building or publishing an APK."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import xml.etree.ElementTree as ET

MANIFEST = Path(__file__).resolve().parents[1] / 'app/src/main/AndroidManifest.xml'
RELEASE_INFO = Path(__file__).resolve().parents[1] / 'release-info.json'
ANDROID = '{http://schemas.android.com/apk/res/android}'
MAX_CODE = 2100000000


def version_parts(value):
    if not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:\.(0|[1-9][0-9]*))?', value):
        raise ValueError('Version must be numeric major.minor or major.minor.patch, e.g. 2.0.1.')
    return tuple(int(p) for p in value.split('.')) + ((0,) if value.count('.') == 1 else ())


def current_version(data):
    root = ET.fromstring(data)
    return root.attrib[ANDROID + 'versionName'], int(root.attrib[ANDROID + 'versionCode'])


def upgrade(manifest, release_info, name, code, dry_run=False):
    original = manifest.read_bytes()
    current_name, current_code = current_version(original)
    if version_parts(name) < version_parts(current_name):
        raise ValueError('Version name cannot be lower than the current version.')
    if not current_code < code <= MAX_CODE:
        raise ValueError('versionCode must be greater than the current code and at most 2100000000.')
    text = original.decode('utf-8')
    tag = re.search(r'<manifest\b[^>]*>', text)
    if not tag:
        raise ValueError('Android manifest root tag was not found.')
    updated = tag.group()
    for key, value in [('versionName', name), ('versionCode', str(code))]:
        updated, count = re.subn(r'(\bandroid:' + key + r'\s*=\s*)([\x22\x27])[^\x22\x27]*\2',
                                 lambda m: m[1] + m[2] + value + m[2], updated)
        if count != 1:
            raise ValueError('Expected exactly one android:' + key + ' attribute.')
    result = (text[:tag.start()] + updated + text[tag.end():]).encode('utf-8')
    if current_version(result) != (name, code):
        raise ValueError('Updated manifest validation failed.')
    info_original = release_info.read_bytes()
    info_text = info_original.decode('utf-8')
    info = json.loads(info_text)
    if not isinstance(info, dict) or not isinstance(info.get('versionName'), str):
        raise ValueError('release-info.json must contain a versionName string; no files changed.')
    info_result, count = re.subn(r'("versionName"\s*:\s*)"(?:[^"\\]|\\.)*"',
                                 lambda match: match[1] + json.dumps(name), info_text)
    if count != 1 or json.loads(info_result) != dict(info, versionName=name):
        raise ValueError('Expected exactly one release-info versionName; no files changed.')
    changes = [(manifest, original, result), (release_info, info_original, info_result.encode('utf-8'))]
    print('Current: ' + current_name + ' / versionCode ' + str(current_code))
    print('Target:  ' + name + ' / versionCode ' + str(code))
    print('Release info: ' + str(release_info) + ' -> ' + name)
    print('APK:     artifacts/builds/<channel>/' + name + '/<batch>/childhood-arcade-' + name + '.apk (after build-local.bat)')
    if dry_run:
        print('[OK] Dry run only. No files changed and no APK built.')
        return
    staged, backups, committed = {}, {}, []
    success = False
    try:
        for target, before, after in changes:
            for storage, data in ((staged, after), (backups, before)):
                with tempfile.NamedTemporaryFile(dir=target.parent, prefix='.version-', delete=False) as file:
                    storage[target] = Path(file.name)
                    file.write(data)
                shutil.copymode(target, storage[target])
        for target, before, after in changes:
            if target.read_bytes() != before:
                raise ValueError(str(target) + ' changed during editing. Retry using its current version.')
        try:
            for target, before, after in changes:
                os.replace(staged[target], target)
                committed.append(target)
        except BaseException:
            for target in reversed(committed[:]):
                try:
                    os.replace(backups[target], target)
                    committed.remove(target)
                except OSError as error:
                    raise OSError('Could not restore ' + str(target) + '; recovery copy retained at ' + str(backups[target])) from error
            raise
        success = True
    finally:
        for temporary in staged.values():
            if temporary.exists():
                temporary.unlink()
        for target, backup in backups.items():
            if (success or target not in committed) and backup.exists():
                backup.unlink()
    print('[OK] Android and release-info versions updated. Review releaseNotes before packaging.')
    print('[OK] Website version indexes were not changed. Run build-release.bat or build-test.bat to build and publish locally.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('version', nargs='?', help='New version name; omit for interactive mode')
    parser.add_argument('code', nargs='?', type=int, help='New versionCode; defaults to current + 1')
    parser.add_argument('--dry-run', action='store_true', help='Show the change without writing it')
    parser.add_argument('--no-pause', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    name, code = current_version(MANIFEST.read_bytes())
    parts = version_parts(name)
    suggested = '.'.join(str(p) for p in (parts[0], parts[1], parts[2] + 1))
    target_name = args.version
    target_code = args.code
    if target_name is None and not args.dry_run:
        print('Current: ' + name + ' / versionCode ' + str(code))
        target_name = input('New version [' + suggested + ']: ').strip() or suggested
        target_code = int(input('New versionCode [' + str(code + 1) + ']: ').strip() or str(code + 1))
    upgrade(MANIFEST, RELEASE_INFO, target_name or suggested, target_code if target_code is not None else code + 1, args.dry_run)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError, ET.ParseError, EOFError) as error:
        print('[ERROR] ' + str(error), file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print('\nCancelled. Version was not updated.', file=sys.stderr)
        sys.exit(1)
