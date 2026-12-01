"""Build the five-file archive for the external training environment."""

import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from train_qlora import file_hash, read_bundle


HERE = Path(__file__).resolve().parent


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('data', type=Path)
    p.add_argument('output', type=Path)
    args = p.parse_args()
    read_bundle(args.data)
    members = [HERE/'train_qlora.py', HERE/'requirements-gpu.txt',
               *(args.data/name for name in ('train.jsonl', 'dev.jsonl', 'manifest.json'))]
    tmp = args.output.with_suffix('.tmp')
    with ZipFile(tmp, 'w', compression=ZIP_DEFLATED) as out:
        for file in members:
            metadata = ZipInfo(file.name)
            metadata.external_attr = 0o100644 << 16
            out.writestr(metadata, file.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
    tmp.replace(args.output)
    print(file_hash(args.output))


if __name__ == '__main__':
    main()
