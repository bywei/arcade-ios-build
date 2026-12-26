"""Reject ungrouped output at the artifacts root; does not change any files."""
from pathlib import Path
import sys


ALLOWED = {'builds', 'downloads', 'evidence', 'fixtures', 'logs', 'reports', 'resources', 'tmp', '.gitignore', 'README.md'}


def unexpected_entries(root):
    if not root.exists():
        return []
    return sorted(p.name for p in root.iterdir() if p.name not in ALLOWED)


def main():
    root = Path(__file__).resolve().parents[2] / 'artifacts'
    unexpected = unexpected_entries(root)
    if unexpected:
        print('Ungrouped artifacts: ' + ', '.join(unexpected), file=sys.stderr)
        return 1
    print('PASS: artifacts root contains only grouped directories and its README/.gitignore.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
