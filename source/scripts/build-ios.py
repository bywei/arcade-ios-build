#!/usr/bin/env python3
"""iOS 构建入口。

在 Windows 上只能做资源准备（--prepare-only）；编译、归档、导出 IPA 需要 macOS + Xcode。

用法：
  python source/scripts/build-ios.py --prepare-only
  python source/scripts/build-ios.py --team ABCD123456 --version 3.2.4
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
IOS = REPO / "source" / "ios"
ASSETS = REPO / "source" / "app" / "src" / "main" / "assets"
WEB = IOS / "Resources" / "web"
ARTIFACTS = REPO / "artifacts" / "builds" / "ios"

# 不需要进 iOS bundle 的目录：Android 专用或体积大且与大厅无关。
EXCLUDE_DIRS = {"roms", "__pycache__"}
EXCLUDE_FILES = {".DS_Store", "Thumbs.db"}


def prepare_assets() -> dict:
    if not ASSETS.is_dir():
        raise SystemExit(f"找不到共享资源目录：{ASSETS}")
    if WEB.exists():
        shutil.rmtree(WEB)
    WEB.mkdir(parents=True)

    copied = 0
    total = 0
    for item in ASSETS.rglob("*"):
        if item.is_dir():
            continue
        rel = item.relative_to(ASSETS)
        if any(part in EXCLUDE_DIRS for part in rel.parts):
            continue
        if item.name in EXCLUDE_FILES:
            continue
        target = WEB / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(item, target)
        copied += 1
        total += item.stat().st_size

    index = WEB / "index.html"
    if not index.exists():
        raise SystemExit("共享资源缺少 index.html，无法构建 iOS 大厅")

    digest = hashlib.sha256(index.read_bytes()).hexdigest()
    return {"files": copied, "bytes": total, "indexSha256": digest}


def prepare_cores() -> dict:
    script = REPO / "source" / "scripts" / "ios-cores.py"
    subprocess.run([sys.executable, str(script), "--plan"], check=True)
    lock = IOS / "Cores" / "CORES.lock.json"
    try:
        data = json.loads(lock.read_text(encoding="utf-8"))
    except Exception:
        data = {"targets": []}
    libraries = sorted(p.name for p in (IOS / "Cores").glob("*.a"))
    return {"targets": len(data.get("targets", [])), "libraries": libraries}


def swift_sources() -> int:
    return len(list(IOS.rglob("*.swift")))


def git_commit() -> str:
    try:
        return subprocess.check_output(
            ["git", "-C", str(REPO), "rev-parse", "--short", "HEAD"], text=True
        ).strip()
    except Exception:
        return "unknown"


def run(cmd: list[str], cwd: Path | None = None) -> None:
    print("+", " ".join(cmd))
    subprocess.run(cmd, cwd=str(cwd or REPO), check=True)


def build(team: str, version: str) -> Path:
    if sys.platform != "darwin":
        raise SystemExit("编译需要 macOS + Xcode；当前系统只能执行 --prepare-only")

    if shutil.which("xcodegen") is None:
        raise SystemExit("缺少 xcodegen：brew install xcodegen")
    if shutil.which("xcodebuild") is None:
        raise SystemExit("缺少 xcodebuild：请安装 Xcode 并执行 xcode-select --switch")

    run(["xcodegen", "generate", "--spec", "project.yml"], cwd=IOS)

    stamp = dt.datetime.now().strftime("%Y-%m-%d_%H%M%S")
    out_dir = ARTIFACTS / version / stamp
    out_dir.mkdir(parents=True, exist_ok=True)
    archive = out_dir / "Arcade.xcarchive"

    run([
        "xcodebuild", "archive",
        "-project", str(IOS / "Arcade.xcodeproj"),
        "-scheme", "Arcade",
        "-configuration", "Release",
        "-destination", "generic/platform=iOS",
        "-archivePath", str(archive),
        f"DEVELOPMENT_TEAM={team}",
        "CODE_SIGN_STYLE=Automatic",
        "PRODUCT_BUNDLE_IDENTIFIER=org.childhood.arcade",
    ])

    export_dir = out_dir / "export"
    run([
        "xcodebuild", "-exportArchive",
        "-archivePath", str(archive),
        "-exportPath", str(export_dir),
        "-exportOptionsPlist", str(IOS / "Resources" / "ExportOptions.plist"),
        f"DEVELOPMENT_TEAM={team}",
    ])
    return export_dir


def write_report(prepared: dict, version: str, output: Path | None) -> Path:
    stamp = dt.datetime.now().strftime("%Y-%m-%d_%H%M%S")
    target = ARTIFACTS / version / stamp
    target.mkdir(parents=True, exist_ok=True)
    report = {
        "platform": "ios",
        "version": version,
        "commit": git_commit(),
        "builtAt": dt.datetime.now().isoformat(timespec="seconds"),
        "web": prepared,
        "output": str(output) if output else None,
    }
    path = target / "report.json"
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return path


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--prepare-only", action="store_true", help="只准备共享资源，不编译")
    parser.add_argument("--team", default="", help="Apple Developer Team ID")
    parser.add_argument("--version", default="3.2.4")
    args = parser.parse_args()

    prepared = prepare_assets()
    print(f"共享资源：{prepared['files']} 个文件，{prepared['bytes'] / 1024 / 1024:.1f} MB")
    prepared["cores"] = prepare_cores()
    prepared["swiftFiles"] = swift_sources()
    print(f"核心清单：{prepared['cores']['targets']} 个目标，已就绪 {len(prepared['cores']['libraries'])} 个静态库")
    print(f"Swift 文件：{prepared['swiftFiles']}")

    if args.prepare_only:
        report = write_report(prepared, args.version, None)
        print(f"资源准备完成：{report}")
        return

    if not args.team:
        raise SystemExit("编译需要 --team <TeamID>")

    export_dir = build(args.team, args.version)
    ipa = next(export_dir.glob("*.ipa"), None)
    report = write_report(prepared, args.version, ipa)
    print(f"IPA：{ipa}")
    print(f"报告：{report}")


if __name__ == "__main__":
    main()
