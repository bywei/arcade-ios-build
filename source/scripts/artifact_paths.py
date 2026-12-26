"""Shared paths for local build batches; website publication has its own destination."""
from datetime import datetime
from pathlib import Path

def build_paths(repo, channel, version, build_number=0, now=None):
    now = now or datetime.now()
    batch = now.strftime('%Y-%m-%d_%H%M%S_%f')
    if channel == 'test':
        batch = 'test.' + str(build_number) + '-' + batch
    output = Path(repo) / 'artifacts/builds' / channel / version / batch
    log = Path(repo) / 'artifacts/logs/build' / channel / version / (batch + '.log')
    return output, log
