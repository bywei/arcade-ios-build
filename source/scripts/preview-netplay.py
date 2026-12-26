"""Launch the isolated Java test server; never loads zven production configuration."""
import argparse
import os
from pathlib import Path
import subprocess
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--server-root', type=Path, default=Path(r'D:\workspace\learn\outwild\zven\zven-center'))
    parser.add_argument('--java', type=Path, default=Path(r'C:\work\ide\Java\jdk1.8.0_292\bin\java.exe'))
    args = parser.parse_args()
    target = args.server_root / 'zven-app/target'
    report = target / 'surefire-reports/TEST-com.ruoyi.app.arcade.NetplayWebSocketTest.xml'
    if not report.is_file() or not (target / 'test-classes/com/ruoyi/app/arcade/NetplayPreviewServer.class').is_file():
        raise SystemExit('Run the documented netplay Maven tests first to compile the isolated preview server.')
    properties = {item.attrib['name']: item.attrib['value'] for item in ET.parse(report).getroot().find('properties')}
    entries = properties['java.class.path'].split(os.pathsep)
    uris = []
    for entry in entries:
        path = Path(entry).resolve()
        uris.append(path.as_uri() + ('/' if path.is_dir() and not path.as_uri().endswith('/') else ''))
    manifest = 'Manifest-Version: 1.0\r\nMain-Class: com.ruoyi.app.arcade.NetplayPreviewServer\r\n'
    line = 'Class-Path: ' + ' '.join(uris)
    # Manifest continuation lines keep the Windows launch command below its length limit.
    manifest += line[:70] + '\r\n'
    line = line[70:]
    while line:
        manifest += ' ' + line[:69] + '\r\n'
        line = line[69:]
    manifest += '\r\n'
    jar = target / 'arcade-preview-classpath.jar'
    with zipfile.ZipFile(jar, 'w') as archive:
        archive.writestr('META-INF/MANIFEST.MF', manifest.encode('utf-8'))
    subprocess.run([str(args.java), '-Dfile.encoding=UTF-8',
                    '-Darcade.previewAssets=' + str(ROOT / 'source/app/src/main/assets'),
                    '-Darcade.previewCatalog=' + str(ROOT / 'source/release-catalog.json'),
                    '-jar', str(jar)], cwd=args.server_root / 'zven-app', check=True)


if __name__ == '__main__':
    main()
