#!/usr/bin/env bash
# 把构建结果与日志回传 ci-logs 分支（无需仓库 API 权限也能从本机 git fetch 读取）。
set -euo pipefail

ROOT="${GITHUB_WORKSPACE:-$(cd "$(dirname "$0")/../../.." && pwd)}"
ART="$ROOT/artifacts/ci"
LOG="${LOG_FILE:-$ART/xcodebuild.log}"
WORK="$(mktemp -d)"
STATUS=$(cat "$ART/status.txt" 2>/dev/null || echo failure)
IPA="$ART/pkg/Arcade-unsigned.ipa"
BYTES=0
SHA=""
if [ -f "$IPA" ]; then
  BYTES=$(stat -f%z "$IPA" 2>/dev/null || stat -c%s "$IPA")
  SHA=$(shasum -a 256 "$IPA" | awk '{print $1}')
fi
BUNDLE=""
if [ -d "$ART/dd/Build/Products/Release-iphoneos/Arcade.app" ]; then
  BUNDLE=$(du -sk "$ART/dd/Build/Products/Release-iphoneos/Arcade.app" | awk '{print $1}')
fi

mkdir -p "$WORK/repo"
cd "$WORK/repo"
git init -q
git checkout -q -b ci-logs
cat >status.json <<JSON
{
  "status": "${STATUS}",
  "run_number": "${GITHUB_RUN_NUMBER:-0}",
  "sha": "${GITHUB_SHA:-}",
  "run_url": "${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-0}",
  "ipa_bytes": ${BYTES},
  "ipa_sha256": "${SHA}",
  "app_kb": ${BUNDLE:-0},
  "finished_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
JSON
if [ -f "$LOG" ]; then tail -4000 "$LOG" >build.log; fi
ls -1 "$ROOT/source/ios/Cores" 2>/dev/null | grep -E '\.(a|dylib)$' >cores.txt || true

git config user.name "arcade-ci"
git config user.email "ci@childhood.arcade"
git add -A
git commit -qm "ci: run ${GITHUB_RUN_NUMBER:-0} ${STATUS}" || echo "no changes"
git push -q --force "https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}.git" ci-logs
echo "reported to ci-logs: $STATUS"
