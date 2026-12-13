"""Build a Windows ZIP from committed files.

Run after committing: python scripts/build-release.py
No working-tree data, local settings or virtual environments are copied.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import subprocess
import zipfile


ROOT = Path(__file__).resolve().parents[1]
PREFIX = 'literature-reviewer/'


def build(output: Path) -> Path:
    # Read project files from the commit, so a release matches what was committed.
    source = subprocess.check_output(['git', 'archive', '--format=zip', 'HEAD'], cwd=ROOT)
    with zipfile.ZipFile(io.BytesIO(source)) as tracked:
        version = json.loads(tracked.read('version.json'))['version']
        names = [name for name in tracked.namelist() if not name.endswith('/')]
        # Refuse accidental private-data commits before anything is written.
        for name in names:
            parts = PurePosixPath(name).parts
            if parts[0] in {'data', '.venv', 'venv', '.git', '.build', 'dist', '.updates'} or parts[0].startswith('.env') or name == 'release-files.json':
                raise ValueError(f'Private/build file tracked in Git: {name}')
        output.parent.mkdir(parents=True, exist_ok=True)
        release_files = {}
        with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as release:
            for name in names:
                content = tracked.read(name)
                release.writestr(PREFIX + name, content)
                release_files[name] = hashlib.sha256(content).hexdigest()
            release.writestr(PREFIX + 'release-files.json', json.dumps(
                {'format': 1, 'version': version, 'files': release_files}, ensure_ascii=False, indent=2))
    with output.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    checksum = output.with_suffix('.zip.sha256')
    checksum.write_text(f'{digest}  {output.name}\n', encoding='ascii')
    return checksum


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'dist/literature-reviewer-windows-x64.zip')
    args = parser.parse_args()
    print(build(args.output.resolve()))
