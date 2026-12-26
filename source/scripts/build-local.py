"""Build a signed APK using versioned project inputs and locally installed JDK/SDK tools."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile
sys.path.insert(0, str(Path(__file__).resolve().parent))
from protect_build import node_tools, verify_assets
from artifact_paths import build_paths

REPO = Path(__file__).resolve().parents[2]
SOURCE = REPO / 'source'


def installed_tool(env_key, candidates):
    explicit = os.environ.get(env_key)
    if explicit:
        return Path(explicit).resolve()
    return next((Path(p).resolve() for p in candidates if p and Path(p).exists()), Path('__missing__'))


def settings():
    java = shutil.which('javac')
    candidates = [os.environ.get('JAVA_HOME'), r'C:\work\ide\Java\jdk-17.0.13', Path(java).parent.parent if java else None]
    for folder in [Path(os.environ.get('ProgramFiles', 'C:/Program Files')) / 'Java',
                   Path(os.environ.get('ProgramFiles', 'C:/Program Files')) / 'Eclipse Adoptium']:
        candidates.extend(sorted(folder.glob('jdk-17*'), reverse=True))
    jdk = Path(os.environ.get('ARCADE_JDK', '__missing__')).resolve()
    if not os.environ.get('ARCADE_JDK'):
        for candidate in candidates:
            if not candidate or not (Path(candidate) / 'bin/javac.exe').is_file():
                continue
            version = subprocess.run([str(Path(candidate) / 'bin/javac.exe'), '-version'], capture_output=True, text=True)
            if version.returncode == 0 and (version.stdout + version.stderr).strip().startswith('javac 17.'):
                jdk = Path(candidate).resolve()
                break
    sdk = installed_tool('ARCADE_SDK', [os.environ.get('ANDROID_SDK_ROOT'), os.environ.get('ANDROID_HOME'),
                                      Path(os.environ.get('LOCALAPPDATA', '')) / 'Android/Sdk', r'C:\work\ide\Android\sdk'])
    tools = sorted((sdk / 'build-tools').glob('*'), reverse=True) if sdk.exists() else []
    return {'JDK': jdk, 'TOOLS': installed_tool('ARCADE_TOOLS', [sdk / 'build-tools/35.0.0', *tools]),
            'ANDROID_JAR': installed_tool('ARCADE_ANDROID_JAR', [sdk / 'platforms/android-35/android.jar']),
            'SIGNING_CONFIG': Path(os.environ.get('ARCADE_SIGNING_CONFIG', SOURCE / 'signing/release.json')).resolve()}


def signing_key(config):
    sign = json.loads(config.read_text(encoding='utf-8'))
    if any(not isinstance(sign.get(k), str) or not sign[k] for k in ['keystore', 'alias', 'password']):
        raise ValueError('Signing configuration requires keystore, alias and password; contents are not logged.')
    return (config.parent / sign['keystore']).resolve()


CRITICAL_ASSETS = {'index.html': 1024, 'style.css': 1024, 'cinema-theme.css': 1024, 'app.js': 1024}


def verify_critical_assets(assets):
    """打包前拦住空文件/被截断的样式与入口文件。

    2026-12-07 的 3.0.1 发布包把 0 字节的 style.css 打进了 APK：基础布局整份丢失，
    大厅没有顶栏、网格贴顶、图标被拉伸。资产清单只记录哈希，空文件同样能通过校验，
    所以必须在拷贝之前按内容做一次非空检查。
    """
    for name, minimum in CRITICAL_ASSETS.items():
        path = assets / name
        size = path.stat().st_size if path.is_file() else 0
        if size < minimum:
            raise ValueError('Packaged asset is empty or truncated: ' + name + ' (' + str(size) + ' bytes, expected >= '
                             + str(minimum) + '). Restore the file before building; an empty style.css removes the whole base layout.')
    return True


def preflight(config):
    files = [config['JDK'] / 'bin' / name for name in ['java.exe', 'javac.exe', 'jar.exe', 'keytool.exe']]
    files += [config['TOOLS'] / name for name in ['aapt2.exe', 'lib/d8.jar', 'zipalign.exe', 'lib/apksigner.jar']]
    files += [config['ANDROID_JAR'], config['SIGNING_CONFIG'], SOURCE / 'release-catalog.json',
              SOURCE / 'app/libs/jna-5.13.0.jar']
    for file in files:
        if not file.is_file():
            raise ValueError('Required file is missing: ' + str(file) + '. See docs/构建说明.md.')
    result = subprocess.run([str(config['JDK'] / 'bin/javac.exe'), '-version'], capture_output=True, text=True)
    version_text = result.stdout + result.stderr
    if result.returncode or not version_text.strip().startswith('javac 17.'):
        raise ValueError('JDK 17 is required. Set ARCADE_JDK or JAVA_HOME to its directory.')
    if not signing_key(config['SIGNING_CONFIG']).is_file():
        raise ValueError('The keystore referenced by signing configuration is missing.')
    node_tools()
    sign = json.loads(config['SIGNING_CONFIG'].read_text(encoding='utf-8'))
    signing = subprocess.run([str(config['JDK'] / 'bin/keytool.exe'), '-list', '-keystore', str(signing_key(config['SIGNING_CONFIG'])),
                              '-alias', sign['alias'], '-storepass:env', 'ARCADE_KEY_PASSWORD'],
                             env=dict(os.environ, ARCADE_KEY_PASSWORD=sign['password']), capture_output=True)
    if signing.returncode:
        raise ValueError('Signing key could not be opened with the configured alias/password; details are not logged.')
    catalog = json.loads((SOURCE / 'release-catalog.json').read_text(encoding='utf-8'))
    if not isinstance(catalog, list) or not catalog:
        raise ValueError('Release catalog must be a nonempty array.')
    assets = SOURCE / 'app/src/main/assets'
    verify_critical_assets(assets)
    for game in catalog:
        relative = Path(game['path'])
        file = (assets / relative).resolve()
        if not file.is_relative_to(assets.resolve()):
            raise ValueError('Invalid release catalog path.')
        if relative.parts[0] == 'roms' or (relative.parts[0] == 'files' and relative.suffix.lower() == '.nes'):
            if not file.is_file() or hashlib.sha256(file.read_bytes()).hexdigest() != game['hash']:
                raise ValueError('Bundled game missing or hash mismatch: ' + str(relative))
        if game.get('art') and not (assets / game['art']).is_file():
            raise ValueError('Game artwork missing: ' + game['art'])
    subprocess.run([sys.executable, str(SOURCE / 'scripts/prepare-arm64-libs.py'), '--verify'], cwd=SOURCE, check=True)
    print('[OK] JDK/SDK, Node/npm, signing inputs, bundled assets and both native ABIs verified.')
    return catalog


def verify_apk(apk, catalog):
    with zipfile.ZipFile(apk) as zipped:
        if zipped.testzip():
            raise ValueError('APK ZIP integrity check failed.')
        text = zipped.read('assets/catalog.js').decode('utf-8')
        actual = json.loads(text.removeprefix('window.GAME_CATALOG=').strip().removesuffix(';'))
        if '\ufffd' in text or actual != catalog:
            raise ValueError('APK catalog UTF-8/content verification failed.')
        assets = SOURCE / 'app/src/main/assets'
        version = json.loads(zipped.read('assets/build-info.json').decode('utf-8'))
        report = apk.parent / 'protection' / (version['channel'] + '-' + version['versionName']) / 'build-protection.json'
        verify_assets(zipped, report)
        for file in (SOURCE / 'app/src/main/jniLibs').rglob('*.so'):
            if zipped.read('lib/' + file.relative_to(SOURCE / 'app/src/main/jniLibs').as_posix()) != file.read_bytes():
                raise ValueError('APK native library mismatch: ' + file.name)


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
    # 本地未发布的构建不进网站目录，只落在 artifacts/builds，必须一起统计，否则会撞号
    builds_root = REPO / 'artifacts' / 'builds' / 'test'
    scopes = []
    if builds_root.is_dir():
        if version:
            # base_code 由版本号唯一决定，只统计本版本批次。全新版本还没有目录时从 1 起算，
            # 回落到其它版本目录会捡到别人的 test.99，导致刚升版本就误报超限。
            scopes = [builds_root / version]
        else:
            scopes = [d for d in builds_root.iterdir() if d.is_dir()]
    for scope in scopes:
        for build in scope.iterdir() if scope.is_dir() else ():
            if not build.is_dir():
                continue
            match = re.match(r'test[.-](\d+)-', build.name, re.I)
            if match:
                candidates.append(int(match.group(1)))
    number = max(candidates, default=0) + 1
    if number > 98:
        raise ValueError('Test build number exceeded 98 (99 is reserved for release builds); increase the release versionCode first')
    return number


def copy_remote_catalog(publish_dir):
    """Keep the website mirror in step before its upgrade index is written."""
    source = SOURCE / 'www/games/remote/v2/catalog.json'
    if not source.is_file():
        raise ValueError('Remote game catalog is missing: ' + str(source))
    target = publish_dir / 'games/remote/v2/catalog.json'
    if source.resolve() != target.resolve():
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        signature = source.with_suffix('.json.sig')
        if signature.is_file():
            shutil.copyfile(signature, target.with_suffix('.json.sig'))
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='Read-only environment/input check; no APK build')
    parser.add_argument('--channel', choices=('release', 'test'), default='release')
    parser.add_argument('--build-number', type=int, default=0, help='测试版构建号；默认从网站目录自动递增')
    parser.add_argument('--publish-dir', type=Path, default=SOURCE / 'www', help='Copy APK and channel index to a website root')
    parser.add_argument('--publish-base-url', default='https://childhood.kugent.com')
    parser.add_argument('--release-info', type=Path, default=SOURCE / 'release-info.json', help='Version feature summaries and official tutorial/news URL')
    parser.add_argument('--no-publish', action='store_true', help='Build locally without updating the website directory')
    parser.add_argument('--no-pause', action='store_true', help=argparse.SUPPRESS)
    # --no-purge 由 build-test.bat / build-release.bat 消费（跳过历史清理），
    # 这里接受任意写法（--no-purge / --no-purge=1 / --no-purge=）并忽略，避免转发时报错。
    parser.add_argument('--no-purge', nargs='?', const='1', default=None, help=argparse.SUPPRESS)
    parser.add_argument('--psp-runtime', type=Path, help='Optional directory produced by prepare-psp-runtime.py')
    args = parser.parse_args()
    if sys.version_info < (3, 9):
        raise ValueError('Python 3.9 or newer is required.')
    config = settings()
    publish_dir = args.publish_dir.resolve()
    manifest_root = ET.parse(SOURCE / 'app/src/main/AndroidManifest.xml').getroot()
    base_code = int(manifest_root.attrib['{http://schemas.android.com/apk/res/android}versionCode'])
    if args.channel == 'test' and args.build_number == 0:
        args.build_number = next_test_build_number(
            publish_dir, base_code, manifest_root.attrib['{http://schemas.android.com/apk/res/android}versionName'])
    if args.channel == 'test' and not 1 <= args.build_number <= 98:
        raise ValueError('Test build number must be between 1 and 98 (99 is reserved for release builds)')
    catalog = preflight(config)
    if args.check:
        print('[OK] Check only. No APK built and no signing files modified.')
        return
    version = manifest_root.attrib['{http://schemas.android.com/apk/res/android}versionName']
    output_dir, log_path = build_paths(REPO, args.channel, version, args.build_number)
    log_path.parent.mkdir(parents=True, exist_ok=True)
    command = [sys.executable, '-u', str(SOURCE / 'scripts/build-production.py'), '--jdk', str(config['JDK']),
               '--tools', str(config['TOOLS']), '--android-jar', str(config['ANDROID_JAR']),
               '--signing-config', str(config['SIGNING_CONFIG']), '--channel', args.channel,
               '--build-number', str(args.build_number), '--release-info', str(args.release_info.resolve()),
               '--output-dir', str(output_dir)]
    if args.psp_runtime:
        command += ['--psp-runtime', str(args.psp_runtime.resolve())]
    if args.no_publish:
        command += ['--no-publish']
    elif args.publish_dir:
        copy_remote_catalog(publish_dir)
        command += ['--publish-dir', str(publish_dir), '--publish-base-url', args.publish_base_url]
    print('[1/2] Compile, sign and verify APK. Log: ' + str(log_path))
    with log_path.open('w', encoding='utf-8') as log:
        process = subprocess.Popen(command, cwd=SOURCE, env=dict(os.environ, PYTHONUTF8='1'),
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace')
        for line in process.stdout:
            print(line, end='')
            log.write(line)
        if process.wait():
            raise ValueError('Build failed. Log: ' + str(log_path))
    print('[2/2] Verify final APK in the grouped build directory')
    if args.channel == 'test':
        version += '-test.' + str(args.build_number)
    apk = output_dir / ('childhood-arcade-' + version + '.apk')
    verify_apk(apk, catalog)
    print('[OK] APK: ' + str(apk))
    print('[OK] SHA-256: ' + hashlib.sha256(apk.read_bytes()).hexdigest())


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError, zipfile.BadZipFile, subprocess.CalledProcessError) as error:
        print('[ERROR] ' + str(error), file=sys.stderr)
        sys.exit(1)
