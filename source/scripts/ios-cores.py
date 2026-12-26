#!/usr/bin/env python3
"""iOS 核心静态库清单与链接参数生成。

用法：
  python source/scripts/ios-cores.py --plan      # 生成 Cores/CORES.lock.json 与 Cores/LinkerFlags.xcconfig（任何平台）
  python source/scripts/ios-cores.py --verify    # 在 macOS 上校验每个 .a 的前缀符号（nm）
  python source/scripts/ios-cores.py --sync      # 把 Cores/ 下 .a 写进 LinkerFlags.xcconfig

核心以静态库链接，符号统一加前缀，避免同名 retro_* 冲突：
  fceumm_retro_init / snes9x2005_retro_init / mgba_retro_init ...
编译核心时需要给 CFLAGS 加 -Dretro_init=<prefix>retro_init 等一组宏（见 macros 字段）。
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
IOS = ROOT / "ios"
CORES = IOS / "Cores"

API = [
    "retro_init", "retro_deinit", "retro_api_version", "retro_get_system_info",
    "retro_get_system_av_info", "retro_set_environment", "retro_set_video_refresh",
    "retro_set_audio_sample", "retro_set_audio_sample_batch", "retro_set_input_poll",
    "retro_set_input_state", "retro_load_game", "retro_load_game_special", "retro_unload_game",
    "retro_get_region", "retro_get_memory_data", "retro_get_memory_size",
    "retro_reset", "retro_run", "retro_serialize_size", "retro_serialize",
    "retro_unserialize", "retro_cheat_reset", "retro_cheat_set",
]

# 与 CoreRegistry 保持一致；source 字段指向 Android 侧已入库的来源记录，便于追溯版本。
TARGETS = [
    {"id": "nes", "library": "libfceumm.a", "prefix": "fceumm_", "repo": "libretro/libretro-fceumm", "source": "CARTRIDGE_CORE_ORIGIN.json"},
    {"id": "snes", "library": "libsnes9x2005.a", "prefix": "snes9x2005_", "repo": "libretro/snes9x2005", "source": "SFC_CORE_ORIGIN.json"},
    {"id": "snes_plus", "library": "libsnes9x2005plus.a", "prefix": "snes9x2005plus_", "repo": "libretro/snes9x2005", "source": "SFC_CORE_ORIGIN.json"},
    {"id": "snes_multitap", "library": "libsnes9x2005multitap.a", "prefix": "snes9x2005multitap_", "repo": "libretro/snes9x2005", "source": "SFC_CORE_ORIGIN.json"},
    {"id": "md", "library": "libpicodrive.a", "prefix": "picodrive_", "repo": "libretro/picodrive", "source": "MD_CORE_ORIGIN.json"},
    {"id": "gba", "library": "libmgba.a", "prefix": "mgba_", "repo": "libretro/mgba", "source": "GBA_CORE_ORIGIN.json"},
    {"id": "wsc", "library": "libmednafen_wswan.a", "prefix": "mednafen_wswan_", "repo": "libretro/beetle-wswan-libretro", "source": "MULTICORE_ORIGIN.json"},
    {"id": "pce", "library": "libmednafen_pce_fast.a", "prefix": "mednafen_pce_fast_", "repo": "libretro/beetle-pce-fast-libretro", "source": "MULTICORE_ORIGIN.json"},
    {"id": "ngp", "library": "libmednafen_ngp.a", "prefix": "mednafen_ngp_", "repo": "libretro/beetle-ngp-libretro", "source": "MULTICORE_ORIGIN.json"},
    {"id": "vb", "library": "libmednafen_vb.a", "prefix": "mednafen_vb_", "repo": "libretro/beetle-vb-libretro", "source": "MULTICORE_ORIGIN.json"},
    {"id": "lynx", "library": "libhandy.a", "prefix": "handy_", "repo": "libretro/libretro-handy", "source": "MULTICORE_ORIGIN.json"},
    {"id": "a2600", "library": "libstella2023.a", "prefix": "stella2023_", "repo": "libretro/stella2023-libretro", "source": "MULTICORE_ORIGIN.json"},
    {"id": "a7800", "library": "libprosystem.a", "prefix": "prosystem_", "repo": "libretro/prosystem-libretro", "source": "MULTICORE_ORIGIN.json"},
    {"id": "arcade", "library": "libfbneo.a", "prefix": "fbneo_", "repo": "libretro/FBNeo", "source": "ARCADE_CORE_ORIGIN.json"},
    {"id": "ps1", "library": "libpcsx_rearmed.a", "prefix": "pcsx_rearmed_", "repo": "libretro/pcsx_rearmed", "source": "PS1_CORE_ORIGIN.json"},
    {"id": "psp", "library": "libppsspp_libretro.a", "prefix": "ppsspp_", "repo": "hrydgard/ppsspp", "source": "PS1_CORE_ORIGIN.json"},
]


def normalize_targets() -> list[dict]:
    origin_cache: dict[str, dict] = {}
    result = []
    for target in TARGETS:
        source_path = ROOT / target["source"]
        if target["source"] not in origin_cache:
            try:
                origin_cache[target["source"]] = json.loads(source_path.read_text(encoding="utf-8"))
            except Exception:
                origin_cache[target["source"]] = {}
        origin = origin_cache[target["source"]]
        result.append({
            **target,
            "macros": {name: target["prefix"] + name for name in API},
            "origin": origin.get("revision") or origin.get("commit") or origin.get("tag") or "",
            "originFile": target["source"],
        })
    return result


def write_plan() -> None:
    CORES.mkdir(parents=True, exist_ok=True)
    targets = normalize_targets()
    lock = {
        "format": 1,
        "linkedStatically": False,
        "note": "每个核心打成独立 dylib 放进 Frameworks/，主二进制不再 -force_load；符号前缀见 prefix，缺库时 App 仍可编译，运行时会隐藏对应平台入口。",
        "targets": targets,
    }
    (CORES / "CORES.lock.json").write_text(json.dumps(lock, ensure_ascii=False, indent=2), encoding="utf-8")
    sync_flags()
    print(f"写入 {CORES / 'CORES.lock.json'}（{len(targets)} 个核心）")


def sync_flags() -> None:
    """生成链接参数与动态库映射。

    核心不能再用 -force_load 静态链接：16 个核心内部有大量同名全局符号
    （如 gpu/cpu/config 等），一起强链时 ld 会报 duplicate symbols。
    改为每个核心单独做成 Frameworks/<core>.dylib，运行时 dlopen + dlsym 取符号。
    """
    CORES.mkdir(parents=True, exist_ok=True)
    found = {library.name for library in CORES.glob("*.a")}
    # xcconfig 不支持 +=，链接参数必须写成一条赋值。
    base = "-lsqlite3 -lz -framework Metal -framework MetalKit -framework AVFoundation -framework GameController"
    # PSP 投屏的媒体加密与安卓端同源：CI 编出的 libsrtp 静态库（缺它时串流按不可用处理）。
    srtp = CORES / "srtp"
    srtp_library = srtp / "libsrtp2.a"
    if srtp_library.exists():
        base += f" {srtp_library}"
    lines = [
        "// 由 source/scripts/ios-cores.py 生成，请勿手改。",
        "// 核心以独立动态库随包分发（Arcade.app/Frameworks/<core>.dylib），主二进制只留基础框架。",
        f"OTHER_LDFLAGS = $(inherited) {base}",
    ]
    if srtp_library.exists():
        lines.append(f"HEADER_SEARCH_PATHS = $(inherited) {(srtp / 'include').as_posix()}")
    if not found:
        lines.append("// 尚未放置核心静态库：Cores/*.a 为空，入口会按缺失处理。")
    (CORES / "LinkerFlags.xcconfig").write_text("\n".join(lines) + "\n", encoding="utf-8")

    rows = [f"{target['library']}\t{target['prefix']}" for target in normalize_targets() if target["library"] in found]
    (CORES / "dylib-map.tsv").write_text(("\n".join(rows) + "\n") if rows else "", encoding="utf-8")


def verify() -> int:
    nm = shutil.which("nm")
    if not nm:
        print("需要 macOS 的 nm 才能校验符号")
        return 2
    failures = 0
    for target in normalize_targets():
        library = CORES / target["library"]
        if not library.exists():
            print(f"MISSING {library.name}")
            failures += 1
            continue
        output = subprocess.run([nm, "-gU", str(library)], capture_output=True, text=True).stdout
        missing = [name for name in API if not re.search(rf"_?{re.escape(target['prefix'] + name)}$", output, re.M)]
        if missing:
            failures += 1
            print(f"BAD {library.name}: 缺 {', '.join(missing[:4])}")
        else:
            print(f"OK {library.name}")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--plan", action="store_true")
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--sync", action="store_true")
    args = parser.parse_args()
    if args.verify:
        raise SystemExit(verify())
    if args.sync:
        sync_flags()
        print("已同步 LinkerFlags.xcconfig")
        raise SystemExit(0)
    write_plan()


