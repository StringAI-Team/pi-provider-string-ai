"""Verify an actual release tarball against the explicit npm files allowlist."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import tarfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("archive", type=Path)
parser.add_argument("--source", type=Path, default=Path(__file__).resolve().parents[1])
parser.add_argument("--extract", type=Path, help="New, nonexistent destination; no overwrite")
args = parser.parse_args()
source = args.source.resolve()
manifest = json.loads((source / "package.json").read_text(encoding="utf-8"))
lock = json.loads((source / "package-lock.json").read_text(encoding="utf-8"))
assert manifest["version"] == lock["version"] == lock["packages"][""]["version"], "lock version mismatch"
assert manifest["license"] == lock["packages"][""]["license"] == "MIT", "license mismatch"
# Deliberately exact, not all src/: unfinished launcher must stay excluded.
expected = {"package.json", "README.md", "CHANGELOG.md", "LICENSE", "src/account-api.ts",
            "src/catalog-profile.ts", "src/catalog-refresh.ts",
            "src/account-state.ts", "src/account-ui.ts", "src/catalog.ts", "src/config.ts",
            "src/deepseek-responses.ts", "src/index.ts", "src/model-selection.ts", "src/provider.ts",
            "src/model-profiles.ts", "src/model-registry.ts", "src/model-diagnostics.ts",
            "src/saved-key-login.ts", "src/profiles.ts", "src/secret-store.ts", "src/secret-store.ps1"}
assert set(manifest["files"]) | {"package.json"} == expected, "release allowlist changed"
assert manifest["pi"]["extensions"] == ["./src/index.ts"]
assert "bin" not in manifest, "launcher is not in this release"
contents = {}
with tarfile.open(args.archive, "r:gz") as archive:
    for entry in archive.getmembers():
        assert entry.isfile() and entry.name.startswith("package/"), f"unsupported entry: {entry.name}"
        name = entry.name[len("package/"):]
        path = PurePosixPath(name)
        assert not path.is_absolute() and "\\" not in name and ":" not in name
        assert not any(part in ("", ".", "..") for part in name.split("/")), "unsafe path"
        assert name in expected and name not in contents, f"unexpected/duplicate entry: {name}"
        assert entry.size <= 2_000_000, f"oversized release entry: {name}"
        stream = archive.extractfile(entry)
        assert stream is not None, "missing regular file stream"
        data = stream.read()
        assert data == (source / name).read_bytes(), f"source byte mismatch: {name}"
        contents[name] = data
assert set(contents) == expected, "missing release files"
if args.extract:
    assert not args.extract.exists(), "extraction destination already exists"
    args.extract.mkdir(parents=True)
    for name, data in contents.items():
        target = args.extract / "package" / name
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as stream:
            stream.write(data)
print(json.dumps({"verified": True, "version": manifest["version"], "files": sorted(contents),
                  "fileCount": len(contents), "byteExact": True,
                  "sha256": hashlib.sha256(args.archive.read_bytes()).hexdigest()}, indent=2))
