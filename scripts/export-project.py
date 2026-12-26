#!/usr/bin/env python3
"""Export the portable source tree without this server's configuration or data."""
from pathlib import Path
import argparse
import os
import tempfile
import zipfile

project = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('output', nargs='?', default='/root/cherry-studio-web.zip')
args = parser.parse_args()
output = Path(args.output).resolve()
files = ['AGENTS.md', 'Dockerfile', 'compose.yaml', '.env.example', '.dockerignore',
         '.gitignore', '.gitattributes', 'README.md', 'LICENSE', 'package.json',
         'package-lock.json', 'upstream.json', 'vendor/.keep']
paths = [project / name for name in files]
for name in ('src', 'public', 'scripts', 'test', '.github', 'docs'):
    paths.extend(path for path in (project / name).rglob('*') if path.is_file())
output.parent.mkdir(parents=True, exist_ok=True)
fd, temporary = tempfile.mkstemp(prefix='.cherry-studio-web-', suffix='.zip', dir=output.parent)
os.close(fd)
try:
    with zipfile.ZipFile(temporary, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for path in sorted(paths):
            relative = path.relative_to(project)
            if path.is_symlink() or any(part in {'.env', '.secrets', '__pycache__', 'node_modules'} for part in relative.parts):
                raise ValueError(f'Unexpected source entry: {relative}')
            archive.write(path, Path('cherry-studio-web') / relative)
    with zipfile.ZipFile(temporary) as archive:
        if archive.testzip() is not None:
            raise ValueError('Source archive failed CRC validation')
    os.replace(temporary, output)
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)
print(output)
