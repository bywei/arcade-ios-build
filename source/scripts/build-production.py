"""Build a signed APK and optionally publish its channel index to source/www."""
import argparse
import hashlib
import importlib.util
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import urlparse
sys.path.insert(0, str(Path(__file__).resolve().parent))
from protect_build import prepare_javascript, compile_r8, write_asset_manifest, write_security_manifest, verify_assets
from build_psp_constants import ASSETS as PSP_ASSETS, LIBRARIES as PSP_LIBRARIES, CORE_REVISION, SRTP_REVISION
from protect_build import build_guard, read_certificate_fingerprint, write_security_digests

ROOT = Path(__file__).resolve().parents[1]


def run(command, env):
    subprocess.run([str(x) for x in command], check=True, env=env)


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + '.part')
    part.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    part.replace(path)


def load_release_info(path, version_name):
    value = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(value, dict) or value.get('versionName') != version_name:
        raise ValueError('Release information version must match AndroidManifest.xml: ' + version_name)
    notes = value.get('releaseNotes')
    if not isinstance(notes, list) or not 1 <= len(notes) <= 8 or any(not isinstance(note, str) or not note.strip() or len(note) > 120 for note in notes):
        raise ValueError('Release information requires 1-8 short feature summaries, each at most 120 characters.')
    website = value.get('websiteUrl', '')
    if not isinstance(website, str) or len(website) > 500:
        raise ValueError('Release information requires an HTTPS official website URL.')
    address = urlparse(website)
    if address.scheme != 'https' or not address.hostname or address.username or address.password or any(c.isspace() for c in website):
        raise ValueError('Release information requires an HTTPS official website URL.')
    return {'releaseNotes': [note.strip() for note in notes], 'websiteUrl': website}


def remote_catalog_metadata(publish_dir, channel):
    previous = publish_dir / 'upgrade' / ('version.json' if channel == 'release' else 'test-version.json')
    if previous.is_file():
        saved = json.loads(previous.read_text(encoding='utf-8'))
        if 'remoteCatalog' in saved:
            if not isinstance(saved['remoteCatalog'], dict):
                raise ValueError('Existing remoteCatalog must be an object; preserve and correct it before building.')
            return saved['remoteCatalog']
    # Only an actual remote catalog may supply a missing tag. Group-package versions are independent.
    # The publish mirror may lag the checked-in website. Read the checked-in
    # catalog first so a build does not silently keep an old catalog tag.
    catalog = ROOT / 'source/www/games/remote/v2/catalog.json'
    if not catalog.is_file():
        catalog = publish_dir / 'games/remote/v2/catalog.json'
    if catalog.is_file():
        value = json.loads(catalog.read_text(encoding='utf-8'))
        tag = value.get('releaseTag', '')
        if value.get('kind') == 'game-catalog' and isinstance(tag, str) and re.fullmatch(r'[A-Za-z0-9._-]{1,100}', tag):
            return {'releaseTag': tag}
    return None


def remote_catalog_v2_metadata(publish_dir, channel):
    previous = publish_dir / 'upgrade' / ('version.json' if channel == 'release' else 'test-version.json')
    saved = json.loads(previous.read_text(encoding='utf-8')) if previous.is_file() else {}
    existing = saved.get('remoteCatalogV2')
    catalog = publish_dir / 'games/remote/v2/catalog.json'
    if not catalog.is_file():
        return existing
    # APK publication must keep the verified catalog batch unchanged.
    if catalog.with_suffix('.json.sig').is_file() or (existing or {}).get('revision'):
        spec = importlib.util.spec_from_file_location('sign_manifests', Path(__file__).with_name('sign-manifests.py'))
        signer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(signer)
        revision = signer.verify(catalog, 'remote-catalog', ROOT / 'manifest-public-keys.json')
        identity = (revision, catalog.stat().st_size, signer.digest(catalog),
                    json.loads(catalog.read_bytes()).get('releaseTag'))
        source_pointer = ROOT / 'www/upgrade' / previous.name
        candidates = [existing]
        if source_pointer.resolve() != previous.resolve() and source_pointer.is_file():
            candidates.append(json.loads(source_pointer.read_bytes()).get('remoteCatalogV2'))
        for pointer in candidates:
            if isinstance(pointer, dict) and tuple(pointer.get(k) for k in ('revision', 'bytes', 'sha256', 'releaseTag')) == identity:
                return pointer
        raise ValueError('Signed catalog and version pointer disagree; publish the complete catalog batch first')
    # 目录按字节比对 SHA-256：仓库以 LF 存储、服务器以 LF 提供，Windows 工作区可能带 CRLF，
    # 因此摘要一律按 LF 规范化后的字节计算，避免发布信息与线上文件永远不一致。
    raw = catalog.read_bytes().replace(b'\r\n', b'\n')
    value = json.loads(raw.decode('utf-8'))
    if value.get('schema') != 2 or value.get('kind') != 'game-catalog':
        return existing
    tag = value.get('releaseTag', '')
    if not re.fullmatch(r'[A-Za-z0-9._-]{1,100}', tag):
        raise ValueError('V2 catalog requires a releaseTag')
    result = dict(existing or {})
    result.update({'releaseTag': tag, 'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest(),
                   'url': 'https://gitee.com/jiavir/childhood-games/releases/download/' + tag + '/remote-game-catalog-v2.json',
                   'backupUrl': 'https://childhood.kugent.com/games/remote/v2/catalog.json',
                   'latestReleaseApi': 'https://gitee.com/api/v5/repos/jiavir/childhood-games/releases/latest',
                   'assetName': 'remote-game-catalog-v2.json', 'serviceKey': 'childhood-production',
                   'api': {'baseUrl': 'https://childhood.kugent.com/prod-api', 'path': '/app/arcade/resources'}})
    result.setdefault('minVersionCode', 3701)
    return result


def assemble_apk(base, output, dex, libraries):
    """Rebuild the ZIP instead of appending to aapt2 output in place.

    Appending with Python's zipfile can leave local headers and the central
    directory out of sync, which makes zipalign report "header mismatch".
    """
    if output.exists():
        output.unlink()
    with zipfile.ZipFile(base, 'r') as source, zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as target:
        names = set()
        for info in source.infolist():
            if info.filename in names:
                raise ValueError('APK contains duplicate ZIP entry: ' + info.filename)
            names.add(info.filename)
            target.writestr(info, source.read(info.filename))
        additions = [(dex, 'classes.dex')]
        native_root = (ROOT / 'app/src/main/jniLibs').resolve()
        for library in libraries:
            resolved = library.resolve()
            try:
                relative = resolved.relative_to(native_root)
            except ValueError:
                # libguard 在构建目录里生成，用它的 ABI 目录名拼出 lib/<abi>/ 路径。
                relative = Path(resolved.parent.name) / resolved.name
            additions.append((resolved, 'lib/' + relative.as_posix()))
        for path, name in additions:
            if name in names:
                raise ValueError('APK entry already exists: ' + name)
            target.write(path, name)
    with zipfile.ZipFile(output) as checked:
        if checked.testzip():
            raise ValueError('APK ZIP integrity check failed before alignment')


def version_info(manifest, channel, build_number):
    text = manifest.read_text(encoding='utf-8')
    root = ET.fromstring(text)
    android = '{http://schemas.android.com/apk/res/android}'
    base_name = root.attrib[android + 'versionName']
    base_code = int(root.attrib[android + 'versionCode'])
    if not re.fullmatch(r'[0-9A-Za-z._-]+', base_name):
        raise ValueError('Invalid APK version name')
    if channel == 'release':
        # Keep the stable package above every test build of this version.
        code = base_code * 100 + 99
        text, count = re.subn(r'(android:versionCode\s*=\s*["\x27])[^"\x27]*(["\x27])', r'\g<1>' + str(code) + r'\g<2>', text, count=1)
        if count != 1:
            raise ValueError('Manifest versionCode attribute was not found')
        return base_name, code, text
    # +99 is reserved for release builds, so test builds stop at 98 and never share a versionCode with the stable package.
    if not 1 <= build_number <= 98:
        raise ValueError('Test build number must be between 1 and 98 (99 is reserved for release builds)')
    code = base_code * 100 + build_number
    name = base_name + '-test.' + str(build_number)
    text, count = re.subn(r'(android:versionName\s*=\s*["\x27])[^"\x27]*(["\x27])', r'\g<1>' + name + r'\g<2>', text, count=1)
    if count != 1:
        raise ValueError('Manifest versionName attribute was not found')
    text, count = re.subn(r'(android:versionCode\s*=\s*["\x27])[^"\x27]*(["\x27])', r'\g<1>' + str(code) + r'\g<2>', text, count=1)
    if count != 1:
        raise ValueError('Manifest versionCode attribute was not found')
    return name, code, text


def next_test_build_number(publish_dir, base_code, version=''):
    candidates = []
    index = publish_dir / 'upgrade' / 'test-version.json'
    if index.is_file():
        try:
            value = json.loads(index.read_text(encoding='utf-8'))
            if int(value.get('versionCode', 0)) // 100 == base_code:
                candidates.append(int(value.get('buildNumber', 0)))
        except (ValueError, TypeError, json.JSONDecodeError):
            pass
    folder = publish_dir / 'upgrade' / 'test'
    pattern = r'-' + re.escape(version) + r'-test[.-](\d+)\.apk$' if version else r'-test[.-](\d+)\.apk$'
    for apk in folder.glob('*.apk') if folder.is_dir() else ():
        match = re.search(pattern, apk.name, re.I)
        if match:
            candidates.append(int(match.group(1)))
    number = max(candidates, default=0) + 1
    if number > 98:
        raise ValueError('Test build number exceeded 98 (99 is reserved for release builds); increase the release versionCode first')
    return number


def latest_ipa(repo):
    """找出最近一次构建出来的 iOS 包。

    本机跑 build-ios 落在 artifacts/ios，GitHub Actions 下载后落在 artifacts/ci/pkg 或
    artifacts/builds/ios；三处都看，取改动时间最新的那一个。
    """
    candidates = []
    for base in ('artifacts/ios', 'artifacts/ci/pkg', 'artifacts/builds/ios'):
        folder = repo / base
        if folder.is_dir():
            candidates.extend(ipa for ipa in folder.rglob('*.ipa') if ipa.is_file())
    return max(candidates, key=lambda ipa: ipa.stat().st_mtime) if candidates else None


def read_ipa_info(ipa):
    """从 IPA 的 Info.plist 里读包名、版本与最低系统。"""
    with zipfile.ZipFile(ipa) as archive:
        names = [name for name in archive.namelist() if re.fullmatch(r'Payload/[^/]+\.app/Info\.plist', name)]
        if not names:
            raise ValueError('IPA 缺少 Payload/*.app/Info.plist：' + ipa.name)
        info = plistlib.loads(archive.read(names[0]))
    version = str(info.get('CFBundleShortVersionString', '')).strip()
    if not re.fullmatch(r'[0-9A-Za-z._-]+', version):
        raise ValueError('IPA 的 CFBundleShortVersionString 不合法：' + repr(version))
    return {
        'bundleId': str(info.get('CFBundleIdentifier', '')).strip(),
        'version': version,
        'build': str(info.get('CFBundleVersion', '')).strip(),
        'minOS': str(info.get('MinimumOSVersion', '')).strip(),
    }


def publish_ios(publish_dir, base_url, channel):
    """把最新 iOS 包同步到升级目录，返回 version.json 里的 ios 块；没有包就返回 None。

    桌面端的「IPA 口袋」推荐位读的就是这一块，所以 bytes / sha256 必须与实际文件一致。
    """
    if channel != 'release':
        return None
    source = latest_ipa(ROOT.parent)
    if source is None:
        return None
    info = read_ipa_info(source)
    folder = publish_dir / 'upgrade' / 'release'
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / ('childhood-arcade-' + info['version'] + '.ipa')
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    # 同名同内容就不重复搬 35 MB；内容变了才覆盖（重签名会改字节）
    if not (target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == digest):
        part = target.with_name(target.name + '.part')
        shutil.copy2(source, part)
        part.replace(target)
    for old in folder.glob('*.ipa'):
        if old.resolve() != target.resolve():
            old.unlink()
    prefix = base_url.rstrip('/') + '/upgrade/release'
    return {
        'fileName': target.name,
        'url': prefix + '/' + target.name,
        'bytes': target.stat().st_size,
        'sha256': digest,
        'bundleId': info['bundleId'],
        'versionName': info['version'],
        'buildNumber': int(info['build']) if info['build'].isdigit() else info['build'],
        'minOS': info['minOS'],
    }


def publish(apk, publish_dir, channel, version_name, version_code, build_number, base_url, release_info):
    remote_catalog = remote_catalog_metadata(publish_dir, channel)
    descriptor = remote_catalog_v2_metadata(publish_dir, channel)
    folder = publish_dir / 'upgrade' / ('release' if channel == 'release' else 'test')
    target = folder / apk.name
    folder.mkdir(parents=True, exist_ok=True)
    part = target.with_name(target.name + '.part')
    shutil.copy2(apk, part)
    part.replace(target)
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    prefix = base_url.rstrip('/') + '/upgrade/' + ('release' if channel == 'release' else 'test')
    metadata = {
        'schema': 1, 'channel': channel, 'packageName': 'org.childhood.arcade',
        'versionName': version_name, 'versionCode': version_code,
        'buildNumber': build_number if channel == 'test' else 0,
        'apk': {'fileName': target.name, 'url': prefix + '/' + target.name,
                'bytes': target.stat().st_size, 'sha256': digest}
    }
    metadata.update(release_info)
    # iOS 包与 Android 版本号不一定同步，块里自带 versionName，客户端以块内为准
    ios = publish_ios(publish_dir, base_url, channel)
    if ios is not None:
        metadata['ios'] = ios
        print('[ios] ' + ios['fileName'] + ' ' + str(ios['bytes']) + ' 字节 ' + ios['sha256'][:12] + '…')
    if descriptor is not None:
        metadata['remoteCatalogV2'] = descriptor
    if remote_catalog is not None:
        metadata['remoteCatalog'] = remote_catalog
    atomic_json(publish_dir / 'upgrade' / ('version.json' if channel == 'release' else 'test-version.json'), metadata)
    # 每个通道只保留本次新包：旧 APK 删除并把增删结果暂存进 Git 索引。
    # HEAD 始终只有最新包；历史里残留的旧包 blob 需定期跑 purge-history-large-files.py 剔除。
    for old in folder.glob('*.apk'):
        if old.resolve() != target.resolve():
            old.unlink()
    if (ROOT / '.git').is_dir() and folder.is_relative_to(ROOT):
        subprocess.run(['git', 'add', '-A', '--', str(folder.relative_to(ROOT))], cwd=ROOT, check=False)
    return target


def stage_psp_runtime(directory, assets):
    manifest = json.loads((directory / 'psp-runtime.json').read_text(encoding='utf-8'))
    if manifest.get('ppsspp') != CORE_REVISION or manifest.get('srtp') != SRTP_REVISION:
        raise ValueError('PSP runtime source revisions do not match this build')
    for name in (*PSP_LIBRARIES, *PSP_ASSETS):
        with (directory / name).open('rb') as file:
            if hashlib.file_digest(file, 'sha256').hexdigest() != manifest.get('files', {}).get(name):
                raise ValueError('PSP runtime file does not match its build record: ' + name)
    for name in PSP_ASSETS:
        shutil.copyfile(directory / name, assets / name)
    return [directory / name for name in PSP_LIBRARIES]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--jdk', required=True)
    parser.add_argument('--tools', required=True)
    parser.add_argument('--android-jar', required=True)
    parser.add_argument('--signing-config', required=True)
    parser.add_argument('--channel', choices=('release', 'test'), default='release')
    parser.add_argument('--build-number', type=int, default=0, help='测试版构建号；默认从网站目录自动递增')
    parser.add_argument('--publish-dir', type=Path, default=ROOT / 'www')
    parser.add_argument('--publish-base-url', default='https://childhood.kugent.com')
    parser.add_argument('--release-info', type=Path, default=ROOT / 'release-info.json', help='Version-specific feature summaries and official tutorial/news URL')
    parser.add_argument('--no-publish', action='store_true', help='Build locally without changing website APKs/indexes')
    parser.add_argument('--psp-runtime', type=Path, help='Optional directory produced by prepare-psp-runtime.py')
    parser.add_argument('--output-dir', type=Path, help='Override the default artifacts/builds/<channel>/<version>/<batch> directory')
    args = parser.parse_args()
    root = ROOT
    jdk, tools, platform = Path(args.jdk), Path(args.tools), Path(args.android_jar)
    signing = json.loads(Path(args.signing_config).read_text(encoding='utf-8'))
    env = dict(os.environ, JAVA_HOME=str(jdk), ARCADE_SIGNING_PASSWORD=signing['password'], PYTHONUTF8='1')
    signing['keystore'] = str((Path(args.signing_config).resolve().parent / signing['keystore']).resolve())
    manifest = root / 'app/src/main/AndroidManifest.xml'
    base_code = int(ET.parse(manifest).getroot().attrib['{http://schemas.android.com/apk/res/android}versionCode'])
    publish_dir = args.publish_dir.resolve()
    if args.channel == 'test' and args.build_number == 0:
        if args.no_publish:
            raise ValueError('Specify --build-number for an isolated test build.')
        args.build_number = next_test_build_number(
            publish_dir, base_code, ET.parse(manifest).getroot().attrib['{http://schemas.android.com/apk/res/android}versionName'])
    version, code, manifest_text = version_info(manifest, args.channel, args.build_number)
    base_version = ET.parse(manifest).getroot().attrib['{http://schemas.android.com/apk/res/android}versionName']
    from artifact_paths import build_paths
    out = (args.output_dir or build_paths(root.parent, args.channel, base_version, args.build_number)[0]).resolve()
    out.mkdir(parents=True, exist_ok=True)
    release_info = load_release_info(args.release_info, base_version)
    if not args.no_publish:
        remote_catalog_metadata(publish_dir, args.channel)
    run([sys.executable, root / 'scripts/prepare-arm64-libs.py', '--verify'], env)
    assets = out / 'assets'; shutil.rmtree(assets, ignore_errors=True); shutil.copytree(root / 'app/src/main/assets', assets)
    for relative in ['arcade', 'gba', 'md', 'sfc', 'vendor/fbneo', 'vendor/mgba', 'vendor/picodrive', 'vendor/snes9x']:
        shutil.rmtree(assets / relative, ignore_errors=True)
    (assets / 'catalog.js').write_text('window.GAME_CATALOG=' + json.dumps(json.loads((root / 'release-catalog.json').read_text(encoding='utf-8')), ensure_ascii=False) + ';\n', encoding='utf-8')
    (assets / 'build-info.json').write_text(json.dumps({'schema': 1, 'channel': args.channel, 'versionName': version, 'versionCode': code, 'buildNumber': args.build_number if args.channel == 'test' else 0}, ensure_ascii=False) + '\n', encoding='utf-8')
    psp_libraries = stage_psp_runtime(args.psp_runtime.resolve(), assets) if args.psp_runtime else []
    protection_dir = out / 'protection' / (args.channel + '-' + version)
    protection_dir.mkdir(parents=True, exist_ok=True)
    javascript = prepare_javascript(assets, protection_dir, env)
    write_security_manifest(assets)
    # 资源哈希进 DEX 常量 + 原生校验库：两份真值必须同时改掉才能绕过。
    gen_dir = out / 'gen'
    fingerprint = read_certificate_fingerprint(jdk, Path(signing['keystore']), signing['alias'],
                                              signing['password'], gen_dir)
    guard_digests = write_security_digests(assets, gen_dir, fingerprint)
    print('[guard] assets pinned: ' + ', '.join(item[:12] + '…' for item in guard_digests))
    guard_libraries = build_guard(tools, root, gen_dir, out, env)
    print('[guard] native libraries: ' + ', '.join(str(item.name) + '@' + item.parent.name for item in guard_libraries))
    manifest_file = out / 'AndroidManifest.xml'; manifest_file.write_text(manifest_text, encoding='utf-8')
    for name in ['classes', 'dex']:
        shutil.rmtree(out / name, ignore_errors=True); (out / name).mkdir()
    run([tools / 'aapt2', 'compile', '--dir', root / 'app/src/main/res', '-o', out / 'resources.zip'], env)
    run([tools / 'aapt2', 'link', '-o', out / 'base.apk', '-I', platform, '--manifest', manifest_file, '-A', assets, out / 'resources.zip', '--auto-add-overlay'], env)
    java = sorted((root / 'app/src/main/java/org/childhood/arcade').glob('*.java'))
    java.append(gen_dir / 'SecurityDigests.java')
    # Use the Java 8 language API for javac's lambda bootstrap. R8 desugars it for Android API 21.
    compile_path = os.pathsep.join((str(platform), str(root / 'app/libs/jna-5.13.0.jar')))
    run([jdk / 'bin/javac', '-encoding', 'UTF-8', '--release', '8', '-cp', compile_path, '-d', out / 'classes', *java], env)
    run([jdk / ('bin/jar.exe' if os.name == 'nt' else 'bin/jar'), 'cf', out / 'classes.jar', '-C', out / 'classes', '.'], env)
    java_report = compile_r8(jdk, tools, platform, out / 'classes.jar', root / 'app/libs/jna-5.13.0.jar', manifest_file, out / 'dex', protection_dir, env)
    write_asset_manifest(assets, protection_dir, javascript, java_report)
    libraries = sorted((root / 'app/src/main/jniLibs').rglob('*.so')) + guard_libraries + psp_libraries
    assemble_apk(out / 'base.apk', out / 'unsigned.apk', out / 'dex/classes.dex', libraries)
    run([tools / ('zipalign.exe' if os.name == 'nt' else 'zipalign'), '-f', '-p', '4', out / 'unsigned.apk', out / 'aligned.apk'], env)
    file_name = 'childhood-arcade-' + version + '.apk'
    apk = out / file_name
    run([jdk / 'bin/java', '-jar', tools / 'lib/apksigner.jar', 'sign', '--ks', signing['keystore'], '--ks-key-alias', signing['alias'], '--ks-pass', 'env:ARCADE_SIGNING_PASSWORD', '--key-pass', 'env:ARCADE_SIGNING_PASSWORD', '--out', apk, out / 'aligned.apk'], env)
    run([jdk / 'bin/java', '-jar', tools / 'lib/apksigner.jar', 'verify', '--verbose', apk], env)
    with zipfile.ZipFile(apk) as archive:
        verify_assets(archive, protection_dir / 'build-protection.json')
        for library in psp_libraries:
            with archive.open('lib/' + library.parent.name + '/' + library.name) as packaged, library.open('rb') as original:
                if hashlib.file_digest(packaged, 'sha256').digest() != hashlib.file_digest(original, 'sha256').digest():
                    raise ValueError('PSP native library changed in APK: ' + library.name)
        anchors = json.loads((root / 'manifest-public-keys.json').read_bytes())
        for abi in ('armeabi-v7a', 'arm64-v8a'):
            guard = archive.read('lib/' + abi + '/libguard.so')
            if (b'Java_org_childhood_arcade_SecurityNative_manifestKeysNative' not in guard
                    or any((kid + ':' + key).encode('ascii') not in guard for kid, key in anchors.items())):
                raise ValueError('APK is missing the manifest trust anchors for ' + abi)
        text = archive.read('assets/catalog.js').decode('utf-8')
        if '\ufffd' in text:
            raise ValueError('APK catalog encoding verification failed')
    artifact_report = json.loads((protection_dir / 'build-protection.json').read_text(encoding='utf-8'))
    artifact_report['apk'] = {'fileName': apk.name, 'sha256': hashlib.sha256(apk.read_bytes()).hexdigest()}
    atomic_json(protection_dir / 'build-protection.json', artifact_report)
    if not args.no_publish:
        published = publish(apk, publish_dir, args.channel, version, code, args.build_number, args.publish_base_url, release_info)
        print(json.dumps({'apk': str(apk), 'published': str(published), 'versionCode': code, 'channel': args.channel, 'sha256': hashlib.sha256(published.read_bytes()).hexdigest()}))
    else:
        print(json.dumps({'apk': str(apk), 'versionCode': code, 'channel': args.channel, 'sha256': hashlib.sha256(apk.read_bytes()).hexdigest()}))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError, zipfile.BadZipFile, subprocess.CalledProcessError) as error:
        print('[ERROR] ' + str(error), file=sys.stderr)
        sys.exit(1)
