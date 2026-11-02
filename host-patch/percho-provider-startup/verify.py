"""Verify the fixed Percho baseline or applied files; never modifies the host."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("host", type=Path, help="Percho repository root")
parser.add_argument("--state", choices=("base", "applied"), required=True)
args = parser.parse_args()
folder = Path(__file__).resolve().parent
manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
sha = lambda data: hashlib.sha256(data).hexdigest()
normalize = lambda data: data.replace(b"\r\n", b"\n")
assert sha((folder / "percho-provider-startup.patch").read_bytes()) == manifest["patchSha256"], "patch hash mismatch"
if args.state == "base":
    head = subprocess.check_output(["git", "-C", str(args.host), "rev-parse", "HEAD"], text=True).strip()
    assert head == manifest["baseCommit"], "wrong baseline commit; do not force-apply"
for entry in manifest["files"]:
    path = args.host / entry["path"]
    assert not path.is_symlink(), f"symlink target refused: {path}"
    expected = entry["baseSha256"] if args.state == "base" else entry["lfSha256"]
    if expected is None:
        assert not path.exists(), f"new target already exists: {path}"
    else:
        assert sha(normalize(path.read_bytes())) == expected, f"file mismatch: {path}"
for name, expected in manifest["prerequisites"].items():
    assert sha(normalize((args.host / name).read_bytes())) == expected, f"baseline prerequisite changed: {name}"
print(json.dumps({"verified": True, "state": args.state, "files": len(manifest["files"]),
                  "baseCommit": manifest["baseCommit"], "normalization": "CRLF to LF only"}))
