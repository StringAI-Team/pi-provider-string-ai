"""Run Percho release-blocker acceptance with synthetic, loopback-only state."""
import concurrent.futures
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

plugin = Path(__file__).resolve().parents[2]
host = Path(os.environ.get("TEST_PERCHO", plugin.parent / "percho-string-ai-startup"))
package = Path(os.environ.get("TEST_PACKAGE", plugin))
# Require an explicit task-owned scratch root; never read user configuration.
scratch = Path(os.environ["TMPDIR"])
root = Path(tempfile.mkdtemp(prefix="percho-blockers-", dir=scratch))
node = shutil.which("node")
allowed = {"path", "systemroot", "windir", "comspec", "pathext", "programfiles", "programfiles(x86)"}

def run(mode):
    sandbox = root / mode
    for part in ("home", "agent", "work", "tmp"):
        (sandbox / part).mkdir(parents=True, exist_ok=True)
    env = {key: value for key, value in os.environ.items() if key.lower() in allowed}
    env.update(HOME=str(sandbox / "home"), USERPROFILE=str(sandbox / "home"),
        PI_CODING_AGENT_DIR=str(sandbox / "agent"), TMPDIR=str(sandbox / "tmp"),
        TMP=str(sandbox / "tmp"), TEMP=str(sandbox / "tmp"),
        APPDATA=str(sandbox / "home/roaming"), LOCALAPPDATA=str(sandbox / "home/local"),
        XDG_CONFIG_HOME=str(sandbox / "home/config"), XDG_DATA_HOME=str(sandbox / "home/data"),
        TEST_WORK=str(sandbox / "work"), TEST_PERCHO=str(host), TEST_PACKAGE=str(package),
        CI="1", NO_COLOR="1",
        NODE_OPTIONS="--import=" + (plugin / "tests/integration/network-guard.mjs").as_uri())
    command = [node, "--import", (plugin / "node_modules/tsx/dist/loader.mjs").as_uri(),
        str(plugin / "tests/integration/percho-blockers-runner.mjs"), mode]
    with (sandbox / "output.log").open("wb") as log:
        try:
            code = subprocess.run(command, cwd=sandbox / "work", env=env,
                stdout=log, stderr=subprocess.STDOUT, timeout=120).returncode
        except subprocess.TimeoutExpired:
            code = 124
    lines = (sandbox / "output.log").read_text(encoding="utf8", errors="replace").splitlines()
    records = [json.loads(line) for line in lines if line.startswith("{")]
    data = records[-1] if records else {}
    passed = code == 0 and bool(data)
    if mode == "queue":
        passed = passed and data["abortedState"] != "pending" and data["reentrantState"] != "pending"
    elif mode == "startup-error":
        passed = passed and all(data[key] == "resolved" for key in ("init", "retry", "list", "providers"))
    elif mode == "startup-filter":
        passed = passed and data["before"] == ["public"] and data["after"] == data["before"]
    elif mode in {"shutdown-race", "shutdown-reload"}:
        passed = passed and data["initAtShutdown"] != "pending" and data["atShutdown"] == data["afterShutdown"]
    result = {"mode": mode, "command": command, "cwd": str(sandbox / "work"),
        "exitCode": code, "passed": passed, "data": data, "log": str(sandbox / "output.log")}
    (sandbox / "result.json").write_text(json.dumps(result, indent=2), encoding="utf8")
    return result

if __name__ == "__main__":
    modes = sys.argv[1:] or ["queue", "startup-error", "startup-filter", "shutdown-race", "shutdown-reload"]
    if any(mode not in {"queue", "startup-error", "startup-filter", "shutdown-race", "shutdown-reload"} for mode in modes):
        raise SystemExit("unknown acceptance mode")
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(run, modes))
    summary = {"passed": all(row["passed"] for row in results), "checks": results}
    (root / "results.json").write_text(json.dumps(summary, indent=2), encoding="utf8")
    print(json.dumps({"evidence": str(root), **summary}, indent=2))
    sys.exit(0 if summary["passed"] else 1)
