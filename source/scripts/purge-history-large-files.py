"""On-demand maintenance: strip superseded large binaries (APKs by default) from history.

Why this exists
---------------
Release/test APKs ARE tracked on purpose: the Gitee WebHook shallow-clones the
``source/www`` subtree and publishes it to the website, so only APKs committed
and pushed get released. Each publish keeps only the latest APK per channel in
the HEAD tree (see the cleanup in build-production.py), but old APK blobs stay
in Git history forever once committed; ``git gc`` only reclaims dangling objects,
so a periodic history rewrite is required to actually free the space.

Warning
-------
A rewrite changes commit hashes. To publish the rewritten history, use a push
with an explicit lease; other clones must be re-cloned (do not merge old history
back). The WebHook server fetches depth=1, so it is unaffected by rewritten
history. Do NOT run this per build; run it periodically as history approaches
the repo size quota.

Usage
-----
    # Report current large objects without changing history
    py -3 source/scripts/purge-history-large-files.py --dry-run

    # Rewrite history, removing all *.apk blobs (backup bundle saved first)
    py -3 source/scripts/purge-history-large-files.py

    # Rewrite and publish master to the selected remote if its tip is unchanged
    purge-history-large-files.bat --push

    # Remove additional patterns, e.g. old tarballs
    py -3 source/scripts/purge-history-large-files.py --glob '*.apk' --glob 'source/third_party/*.tar.gz'

    # What build-test.bat / build-release.bat call before each build
    py -3 source/scripts/purge-history-large-files.py --auto --ask-push

``--auto`` only rewrites when ``.git`` exceeds ``--threshold-mb`` (default 700)
and the worktree is clean; otherwise it prints one line and exits 0. When it
rewrites without pushing it exits 2. With --ask-push, an interactive terminal
can confirm a guarded push after a successful rewrite. The script
puts the tracked APKs from ``source/www/upgrade`` back into HEAD so the
upgrade channel keeps working.
"""
import argparse
import fnmatch
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
APK_ROOT = 'source/www/upgrade'
DEFAULT_AUTO_THRESHOLD_MB = 700
MASTER_REF = 'refs/heads/master'


def repo_size_mb():
    total = 0
    for folder, _, files in os.walk(REPO / '.git'):
        for name in files:
            try:
                total += os.path.getsize(os.path.join(folder, name))
            except OSError:
                pass
    return total / (1024 * 1024)


def tracked_apks():
    out = git('ls-files', APK_ROOT).stdout.splitlines()
    return [p for p in out if p.lower().endswith('.apk')]


def stash_apks(paths, target):
    saved = []
    for path in paths:
        source = REPO / path
        if not source.is_file():
            continue
        dest = target / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, dest)
        saved.append(path)
    return saved


def restore_apks(paths, target):
    restored = []
    for path in paths:
        source = target / path
        if not source.is_file():
            continue
        dest = REPO / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, dest)
        restored.append(path)
    if restored:
        git('add', '--', *restored)
        git('commit', '-m', '清理历史后重新入库当前安装包')
    return restored


def git(*args, check=True):
    proc = subprocess.run(['git', *args], cwd=REPO, capture_output=True,
                          text=True, encoding='utf-8', errors='replace')
    if check and proc.returncode != 0:
        raise ValueError(f"git {' '.join(args)} 失败: {(proc.stderr or proc.stdout).strip()}")
    return proc


def push_url(remote):
    fetch_urls = git('remote', 'get-url', '--all', remote).stdout.splitlines()
    push_urls = git('remote', 'get-url', '--push', '--all', remote).stdout.splitlines()
    if len(fetch_urls) != 1 or fetch_urls != push_urls:
        raise ValueError('--push 要求远端只有一个相同的拉取和推送地址')
    return push_urls[0]


def push_baseline(remote):
    if git('symbolic-ref', '-q', 'HEAD', check=False).stdout.strip() != MASTER_REF:
        raise ValueError('只支持推送当前分支 master')
    url = push_url(remote)
    rows = git('ls-remote', '--exit-code', '--refs', '--', remote, MASTER_REF).stdout.splitlines()
    oid, ref = rows[0].split() if len(rows) == 1 else ('', '')
    if ref != MASTER_REF or git('merge-base', '--is-ancestor', oid, MASTER_REF, check=False).returncode:
        raise ValueError('远端 master 不在本地当前历史中')
    return oid, url


def pack_size_kb():
    out = git('count-objects', '-v').stdout
    for line in out.splitlines():
        if line.startswith('size-pack:'):
            return int(line.split()[1])
    return 0


def matching_paths(globs):
    out = git('rev-list', '--objects', '--all').stdout
    paths = []
    for line in out.splitlines():
        if not line.strip():
            continue
        paths.append(line.split(' ', 1)[1] if ' ' in line else line)
    return [p for p in paths if any(fnmatch.fnmatch(p, g) for g in globs)]


def ensure_filter_repo():
    proc = subprocess.run([sys.executable, '-c', 'import git_filter_repo'], cwd=REPO)
    if proc.returncode != 0:
        raise ValueError('git-filter-repo 未安装，请先执行: ' + sys.executable + ' -m pip install git-filter-repo')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--glob', action='append', default=[],
                        help='要从历史中剔除的路径 glob，可重复；默认 *.apk')
    parser.add_argument('--backup-dir', type=Path, default=REPO / '.git-history-backups',
                        help='改写前全量 bundle 备份目录（已在 .gitignore 中忽略）')
    parser.add_argument('--dry-run', action='store_true', help='只统计现状，不改写历史')
    parser.add_argument('--allow-dirty', action='store_true', help='工作区有未提交改动时仍继续')
    parser.add_argument('--skip-gc', action='store_true', help='改写后跳过 git gc 回收')
    parser.add_argument('--remote', default='origin', help='改写后恢复的远端名，默认 origin')
    parser.add_argument('--push', action='store_true', help='备份并清理后，核对远端提交未变化再推送 master')
    parser.add_argument('--ask-push', action='store_true', help='自动清理完成后询问是否推送')
    parser.add_argument('--auto', action='store_true',
                        help='构建脚本调用：体积未超阈值或工作区不干净时静默跳过')
    parser.add_argument('--threshold-mb', type=float, default=0,
                        help=f'仅当 .git 超过该体积(MiB)才清理；--auto 下默认 {DEFAULT_AUTO_THRESHOLD_MB}')
    parser.add_argument('--no-keep', dest='keep_apk', action='store_false',
                        help='不自动恢复并重新入库 source/www/upgrade 下的安装包')
    parser.set_defaults(keep_apk=True)
    args = parser.parse_args()
    if args.push and (args.auto or args.allow_dirty or not args.keep_apk):
        parser.error('--push 不能与 --auto、--allow-dirty 或 --no-keep 同用')
    if args.ask_push and (not args.auto or args.allow_dirty or not args.keep_apk):
        parser.error('--ask-push 仅用于 --auto，且要求工作区干净并保留当前安装包')
    globs = args.glob or ['*.apk']

    threshold = args.threshold_mb or (DEFAULT_AUTO_THRESHOLD_MB if args.auto else 0)
    size_mb = repo_size_mb()
    print(f'[体积] .git = {size_mb:.1f} MiB')
    if threshold and size_mb < threshold:
        print(f'[跳过] 未超过阈值 {threshold:.0f} MiB，历史无需清理。')
        return 0

    status = git('status', '--porcelain').stdout.strip()
    if status and not args.allow_dirty:
        if args.auto:
            print('[跳过] 工作区有未提交改动；先提交再清理历史，避免误删构建产物。')
            return 0
        raise ValueError('工作区有未提交改动；请先提交或 stash，或加 --allow-dirty 继续')

    before_count = git('rev-list', '--all', '--count').stdout.strip()
    before_pack = pack_size_kb()
    hits = matching_paths(globs)
    print(f'[现状] 提交 {before_count} 个，pack {before_pack / 1024:.2f} MiB，匹配 {len(hits)} 个对象')
    for path in hits[:20]:
        print('  -', path)
    if len(hits) > 20:
        print(f'  ... 其余 {len(hits) - 20} 个略')

    if args.dry_run:
        print('[dry-run] 未改写历史。')
        return

    if (args.push or args.ask_push) and not hits:
        print('[跳过] 没有匹配的历史文件，未改写或推送。')
        return 0

    baseline = None
    if args.push:
        baseline = push_baseline(args.remote)
    elif args.ask_push and sys.stdin.isatty():
        try:
            baseline = push_baseline(args.remote)
        except ValueError as error:
            print(f'[仅本地清理] 无法确认远端推送条件：{error}')
    ensure_filter_repo()

    args.backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime('%Y%m%d-%H%M%S')
    bundle = args.backup_dir / f'history-backup-{stamp}.bundle'
    print(f'[备份] 全量历史 -> {bundle}')
    git('bundle', 'create', str(bundle), '--all')
    verify = git('bundle', 'verify', str(bundle))
    if verify.returncode != 0:
        raise ValueError('备份 bundle 校验失败，已中止改写；未对历史做任何改动')

    # filter-repo 会移除所有远端记录，先保存目标远端地址以便恢复
    remote_url = None
    if args.remote in git('remote').stdout.split():
        remote_url = git('remote', 'get-url', args.remote).stdout.strip()

    keep_dir = None
    saved = []
    if args.keep_apk:
        keep_dir = Path(tempfile.mkdtemp(prefix='arcade-apk-'))
        saved = stash_apks(tracked_apks(), keep_dir)
        print(f'[暂存] {len(saved)} 个安装包 -> {keep_dir}')

    # 上一次改写留下的标记会让 filter-repo 停下来要人工确认，构建流水线里必须清掉
    already_ran = REPO / '.git' / 'filter-repo' / 'already_ran'
    if already_ran.is_file():
        already_ran.unlink()

    cmd = [sys.executable, '-m', 'git_filter_repo', '--force', '--invert-paths']
    for pattern in globs:
        cmd += ['--path-glob', pattern]
    print('[改写]', ' '.join(cmd))
    proc = subprocess.run(cmd, cwd=REPO, stdin=subprocess.DEVNULL)
    if proc.returncode != 0:
        raise ValueError('filter-repo 改写失败；可从备份 bundle 恢复: ' + str(bundle))

    if remote_url:
        git('remote', 'remove', args.remote, check=False)
        git('remote', 'add', args.remote, remote_url)

    if not args.skip_gc:
        print('[回收] git gc --aggressive --prune=now')
        git('gc', '--aggressive', '--prune=now')

    restored = restore_apks(saved, keep_dir) if saved else []
    if restored:
        print(f'[恢复] {len(restored)} 个安装包已重新入库到 HEAD')
    if keep_dir:
        shutil.rmtree(keep_dir, ignore_errors=True)

    after_count = git('rev-list', '--all', '--count').stdout.strip()
    after_pack = pack_size_kb()
    after_size = repo_size_mb()
    after_hits = matching_paths(globs)
    print(f'[完成] 提交 {after_count} 个，.git {after_size:.1f} MiB，历史中剩余 {len(after_hits)} 个（含刚恢复的安装包）')
    if args.ask_push and baseline:
        rewritten_tip = git('rev-parse', MASTER_REF).stdout.strip()
        try:
            answer = input(f'本地历史已清理，是否立即推送到 {args.remote}/master（可能触发网站同步）？[y/N] ')
        except (EOFError, KeyboardInterrupt):
            answer = ''
        if answer.strip().lower() != 'y':
            baseline = None
        elif (git('symbolic-ref', '-q', 'HEAD', check=False).stdout.strip() != MASTER_REF
              or git('rev-parse', MASTER_REF).stdout.strip() != rewritten_tip):
            raise ValueError('当前分支或 master 提交已变化；未推送。备份：' + str(bundle))
    if not baseline:
        print('[未推送] 远端历史未改动。核对改写前的远端提交后，可使用带明确提交哈希的 --force-with-lease 推送。')
        return 2

    if git('status', '--porcelain').stdout.strip():
        raise ValueError('清理后工作区不干净；未推送。备份：' + str(bundle))
    expected, url = baseline
    if push_url(args.remote) != url:
        raise ValueError('远端地址已变化；未推送。备份：' + str(bundle))
    lease = f'--force-with-lease={MASTER_REF}:{expected}'
    print(f'[推送] {args.remote} master，仅在远端仍为 {expected} 时更新。')
    proc = git('push', '--set-upstream', '--no-follow-tags', lease, '--', args.remote,
               f'{MASTER_REF}:{MASTER_REF}', check=False)
    if proc.returncode:
        raise ValueError('本地清理成功，但远端推送失败：' + (proc.stderr or proc.stdout).strip()
                         + '\n备份：' + str(bundle))
    print((proc.stderr or proc.stdout).strip())
    print('[已推送] 其他机器上的旧克隆要重新 clone，不要 merge 旧历史回来。')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main() or 0)
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        print('[ERROR] ' + str(error), file=sys.stderr)
        sys.exit(1)
