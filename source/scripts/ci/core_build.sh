#!/usr/bin/env bash
# 编译单个 libretro 核心为 iOS arm64 静态库（符号带前缀，供 App 静态链接）。
# 用法：core_build.sh <core-id>
set -euo pipefail

CORE="${1:?core id required}"
ROOT="${GITHUB_WORKSPACE:-$(cd "$(dirname "$0")/../../.." && pwd)}"
ART="${CORE_ART_DIR:-$ROOT/artifacts/cores}"
WORK="${RUNNER_TEMP:-/tmp}/core-$CORE"
LOG="$ART/$CORE.log"
mkdir -p "$ART"
: >"$LOG"
log() { echo "$*" | tee -a "$LOG"; }

# REPO | LIB | PREFIX | MAKEFILE(相对仓库根，空=自动识别) | MODE(make/cmake)
case "$CORE" in
  nes)           REPO=libretro/libretro-fceumm;          LIB=libfceumm.a;             PREFIX=fceumm_;            MK=Makefile.libretro; MODE=make ;;
  snes)          REPO=libretro/snes9x2005;               LIB=libsnes9x2005.a;         PREFIX=snes9x2005_;        MK=Makefile;          MODE=make ;;
  snes_plus)     REPO=libretro/snes9x2005;               LIB=libsnes9x2005plus.a;     PREFIX=snes9x2005plus_;    MK=Makefile;          MODE=make ;;
  snes_multitap) REPO=libretro/snes9x2005;               LIB=libsnes9x2005multitap.a; PREFIX=snes9x2005multitap_; MK=Makefile;         MODE=make ;;
  md)            REPO=libretro/picodrive;                LIB=libpicodrive.a;          PREFIX=picodrive_;         MK=Makefile.libretro; MODE=make ;;
  gba)           REPO=libretro/mgba;                     LIB=libmgba.a;               PREFIX=mgba_;              MK=;                  MODE=cmake; CMAKE_TARGET=mgba_libretro; EXTRA_DEFS="-Dpopcount32=__builtin_popcount"; CMAKE_ARGS="-DBUILD_LIBRETRO=ON -DLIBRETRO_STATIC=ON -DSKIP_LIBRARY=ON -DENABLE_DEBUGGERS=OFF -DUSE_EDITLINE=OFF -DBUILD_GL=OFF -DBUILD_GLES2=OFF -DUSE_FFMPEG=OFF -DUSE_LIBZIP=OFF -DUSE_MINIZIP=OFF -DUSE_ZLIB=ON -DUSE_LZMA=OFF -DUSE_PNG=OFF -DUSE_SQLITE3=OFF" ;;
  wsc)           REPO=libretro/beetle-wswan-libretro;    LIB=libmednafen_wswan.a;     PREFIX=mednafen_wswan_;    MK=Makefile;          MODE=make ;;
  pce)           REPO=libretro/beetle-pce-fast-libretro; LIB=libmednafen_pce_fast.a;  PREFIX=mednafen_pce_fast_; MK=Makefile;          MODE=make; PRE_PATCH='sed -i "" "/define fdopen(fd,mode) NULL/d" deps/zlib-1.2.11/zutil.h' ;;
  ngp)           REPO=libretro/beetle-ngp-libretro;      LIB=libmednafen_ngp.a;       PREFIX=mednafen_ngp_;      MK=Makefile;          MODE=make ;;
  vb)            REPO=libretro/beetle-vb-libretro;       LIB=libmednafen_vb.a;        PREFIX=mednafen_vb_;       MK=Makefile;          MODE=make ;;
  lynx)          REPO=libretro/libretro-handy;           LIB=libhandy.a;              PREFIX=handy_;             MK=Makefile;          MODE=make ;;
  # stella2023 上游仓库已不可访问，退回 stella2014（同一 Stella 血统），库名沿用避免改链接清单。
  a2600)         REPO=libretro/stella2014-libretro;      LIB=libstella2023.a;         PREFIX=stella2023_;        MK=Makefile;          MODE=make ;;
  a7800)         REPO=libretro/prosystem-libretro;       LIB=libprosystem.a;          PREFIX=prosystem_;         MK=Makefile;          MODE=make ;;
  arcade)        REPO=libretro/FBNeo;                    LIB=libfbneo.a;              PREFIX=fbneo_;             MK=src/burner/libretro/Makefile; MODE=make ;;
  ps1)           REPO=libretro/pcsx_rearmed;             LIB=libpcsx_rearmed.a;       PREFIX=pcsx_rearmed_;      MK=Makefile.libretro; MODE=make ;;
  psp)           REPO=hrydgard/ppsspp;                   LIB=libppsspp_libretro.a;    PREFIX=ppsspp_;            MK=;                  MODE=cmake; CMAKE_TARGET=ppsspp_libretro; EXTRA_DEFS="-DUSING_GLES2=ON"; CMAKE_ARGS="-DCMAKE_SYSTEM_PROCESSOR=arm64 -DLIBRETRO=ON -DMOBILE_DEVICE=ON -DUSING_GLES2=ON -DUSING_QT_UI=OFF -DHEADLESS=OFF -DUNITTEST=OFF -DUSE_DISCORD=OFF -DUSE_MINIUPNPC=OFF -DUSE_SYSTEM_FFMPEG=OFF -DUSE_SYSTEM_LIBPNG=OFF -DUSE_SYSTEM_ZIP=OFF -DUSE_SYSTEM_ZLIB=OFF" ;;
  *) log "未知核心 $CORE"; exit 2 ;;
esac
CC_AS_CXX=${CC_AS_CXX:-0}
CMAKE_ARGS=${CMAKE_ARGS:-}
CMAKE_TARGET=${CMAKE_TARGET:-}
EXTRA_DEFS=${EXTRA_DEFS:-}
PRE_PATCH=${PRE_PATCH:-}

API="retro_init retro_deinit retro_api_version retro_get_system_info retro_get_system_av_info retro_set_environment retro_set_video_refresh retro_set_audio_sample retro_set_audio_sample_batch retro_set_input_poll retro_set_input_state retro_load_game retro_load_game_special retro_unload_game retro_get_region retro_get_memory_data retro_get_memory_size retro_reset retro_run retro_serialize_size retro_serialize retro_unserialize retro_cheat_reset retro_cheat_set"
DEFS=""
for fn in $API; do DEFS="$DEFS -D${fn}=${PREFIX}${fn}"; done

log "core=$CORE repo=$REPO lib=$LIB prefix=$PREFIX mode=$MODE mkfile=${MK:-auto}"

rm -rf "$WORK"; mkdir -p "$WORK"
git clone --depth 1 -q "https://github.com/$REPO.git" "$WORK/src" 2>&1 | tee -a "$LOG"
cd "$WORK/src"

log "=== 子模块 ==="
git submodule update --init --recursive --depth 1 >>"$LOG" 2>&1 || log "子模块拉取有失败，继续"

SDK=$(xcrun --sdk iphoneos --show-sdk-path)
log "sdk=$SDK"
cat >"$WORK/cc" <<EOF
#!/bin/sh
exec xcrun --sdk iphoneos clang -arch arm64 -isysroot "$SDK" -mios-version-min=13.0 $DEFS $EXTRA_DEFS "\$@" -I. -I"\$PWD"
EOF
cat >"$WORK/cxx" <<EOF
#!/bin/sh
F=""
for a in "\$@"; do
  case "\$a" in
    -std=gnu89|-std=gnu99|-std=gnu11|-std=c89|-std=c99|-std=c11|-std=c17) ;;
    *) F="\$F
\$a" ;;
  esac
done
IFS='
'
set -- \$F
unset IFS
exec xcrun --sdk iphoneos clang++ -arch arm64 -isysroot "$SDK" -mios-version-min=13.0 -std=c++17 $DEFS $EXTRA_DEFS "\$@" -I. -I"\$PWD"
EOF
chmod +x "$WORK/cc" "$WORK/cxx"

cat >"$WORK/ios.toolchain.cmake" <<EOF
set(CMAKE_SYSTEM_NAME iOS)
set(CMAKE_SYSTEM_PROCESSOR arm64)
set(CMAKE_OSX_ARCHITECTURES arm64)
set(CMAKE_OSX_DEPLOYMENT_TARGET 13.0)
set(CMAKE_C_COMPILER "$WORK/cc")
set(CMAKE_CXX_COMPILER "$WORK/cxx")
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
EOF

if [ "$MODE" = "make" ]; then
  if [ -n "$MK" ]; then
    MF="$WORK/src/$MK"
    if [ ! -f "$MF" ]; then log "缺少 $MK"; exit 3; fi
    cd "$(dirname "$MF")"
    MFNAME="$(basename "$MF")"
  else
    if [ -f Makefile.libretro ]; then MFNAME=Makefile.libretro
    elif [ -f Makefile ]; then MFNAME=Makefile
    else log "找不到 Makefile"; exit 3; fi
  fi
  log "build dir=$(pwd) makefile=$MFNAME"
else
  log "build dir=$(pwd) 使用 CMake"
fi

if [ -n "$PRE_PATCH" ]; then
  log "=== 预处理补丁 ==="
  eval "$PRE_PATCH" 2>&1 | tee -a "$LOG" || true
fi

CC_BIN="$WORK/cc"
if [ "$CC_AS_CXX" = "1" ]; then CC_BIN="$WORK/cxx"; log "C 文件按 C++ 编译"; fi

if [ "$MODE" = "make" ]; then
  log "=== make ==="
  set +e
  make -f "$MFNAME" platform=ios-arm64 CC="$CC_BIN" CXX="$WORK/cxx" -j"$(sysctl -n hw.ncpu)" 2>&1 | tee -a "$LOG" | tail -40
  MAKE_STATUS=${PIPESTATUS[0]}
  set -e
  log "make exit=$MAKE_STATUS"
  if [ "$MAKE_STATUS" -ne 0 ]; then log "make 失败，继续尝试归档已生成的 .o"; fi
else
  log "=== cmake ==="
  set +e
  cmake -S . -B "$WORK/build" \
    -DCMAKE_TOOLCHAIN_FILE="$WORK/ios.toolchain.cmake" \
    -DCMAKE_BUILD_TYPE=Release \
    -DBUILD_QT=OFF -DBUILD_SDL=OFF -DUSE_FFMPEG=OFF -DENABLE_FFMPEG=OFF \
    ${CMAKE_ARGS} \
    -DCMAKE_C_FLAGS="$DEFS" -DCMAKE_CXX_FLAGS="$DEFS" 2>&1 | tee -a "$LOG" | tail -20
  if [ -n "$CMAKE_TARGET" ]; then BTARGET="--target $CMAKE_TARGET"; else BTARGET=""; fi
  cmake --build "$WORK/build" -j"$(sysctl -n hw.ncpu)" $BTARGET 2>&1 | tee -a "$LOG" | tail -40
  MAKE_STATUS=${PIPESTATUS[0]}
  set -e
  log "cmake build exit=$MAKE_STATUS"
fi

OBJS=$(find "$WORK" -name '*.o' -type f | wc -l | tr -d ' ')
log "object files=$OBJS"
if [ "$OBJS" = "0" ]; then log "没有任何目标文件"; exit 4; fi

ARCHIVE_LIST="$WORK/.objects.list"
: > "$ARCHIVE_LIST"
: > "$ART/$CORE.skipped"
while IFS= read -r -d '' o; do
  ft=$(file -b "$o")
  if echo "$ft" | grep -Eqi 'mach-o|bitcode'; then
    printf '%s\0' "$o" >> "$ARCHIVE_LIST"
  else
    echo "$o :: $ft" >> "$ART/$CORE.skipped"
  fi
done < <(find "$WORK" -name '*.o' -type f -print0)
SKIPPED=$(wc -l < "$ART/$CORE.skipped" | tr -d ' ')
log "非 arm64 目标文件已跳过：$SKIPPED 个（明细见 $CORE.skipped）"; head -5 "$ART/$CORE.skipped" | tee -a "$LOG" || true
if [ -s "$ARCHIVE_LIST" ]; then
  xargs -0 ar rcs "$ART/$LIB" < "$ARCHIVE_LIST" 2>>"$LOG"
else
  log "没有可归档的 arm64 目标文件"; exit 6
fi
ls -lh "$ART/$LIB" | tee -a "$LOG"

log "=== 符号校验 ==="
nm -gU "$ART/$LIB" >"$ART/$CORE.nm" 2>/dev/null || true
if grep -q "_${PREFIX}retro_init\$" "$ART/$CORE.nm"; then
  log "OK ${PREFIX}retro_init 存在（导出符号 $(wc -l <"$ART/$CORE.nm" | tr -d ' ') 个）"
  echo success >"$ART/$CORE.status"
else
  log "BAD 缺少 ${PREFIX}retro_init"
  grep -i "retro_init" "$ART/$CORE.nm" | head -5 | tee -a "$LOG" || true
  echo failed >"$ART/$CORE.status"
  # 残缺库绝不能留在产物目录：否则会被打进 App，运行时 dlsym 失败只是静默隐藏平台，
  # 排查时却看起来"核心已构建"，比缺核更难发现。
  rm -f "$ART/$LIB"
  exit 5
fi










