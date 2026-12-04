#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Build a reproducible local archive. This does not publish to the registry."""
import base64
import gzip
import hashlib
import io
import json
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILES = [
    "manifest.json", "dist/entry.mjs", "package.json", "package-lock.json",
    "README.md", "SOURCES.md", "LICENSE", "NOTICE",
]
FILES += sorted(p.relative_to(ROOT).as_posix() for directory in ("src", "tools", "test")
                for p in (ROOT / directory).rglob("*") if p.is_file() and "__pycache__" not in p.parts)


def build():
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.PAX_FORMAT) as archive:
        for name in FILES:
            data = (ROOT / name).read_bytes()
            member = tarfile.TarInfo(f"package/{name}")
            member.size = len(data)
            member.mode = 0o644
            member.mtime = 0
            archive.addfile(member, io.BytesIO(data))
    return gzip_bytes(buffer.getvalue())


def gzip_bytes(data):
    out = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=out, mtime=0, compresslevel=9) as gz:
        gz.write(data)
    raw = bytearray(out.getvalue())
    # Python before 3.13 stores the host OS in this byte. 3.13 stores 255.
    raw[9] = 255
    return bytes(raw)


if __name__ == "__main__":
    manifest = json.loads((ROOT / "manifest.json").read_text())
    archive = ROOT / "dist" / f"openkara-source-karafun-{manifest['version']}.tar.gz"
    data = build()
    if data != build():
        raise SystemExit("Archive reproducibility check failed")
    archive.write_bytes(data)
    metadata = {
        "file": archive.name,
        "size": len(data),
        "integrity": "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode(),
    }
    archive.with_suffix(archive.suffix + ".meta.json").write_text(json.dumps(metadata, indent=2) + "\n")
    print(json.dumps(metadata, indent=2))
