"""Serialize window lease renewal and stale tmux client recovery."""

import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time


NAME = re.compile(r"native-[0-9a-f]{24}-[0-9a-f]{32}")
OWNER = re.compile(r"[0-9a-f]{32}")
LEASE_SECONDS = 30


def main():
    directory, owner, action, names_json, tmux, socket = sys.argv[1:]
    names = json.loads(names_json)
    if not OWNER.fullmatch(owner) or not isinstance(names, list) or any(
        not isinstance(name, str) or not NAME.fullmatch(name) for name in names
    ):
        raise ValueError("Invalid lease request")
    directory = Path(directory)
    with (directory / "owner-leases.lock").open("a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        path = directory / "owner-leases.json"
        try:
            state = json.loads(path.read_text())
        except FileNotFoundError:
            state = {}
        now = time.time()
        recovered = []
        for name in names:
            lease = state.get(name)
            if action == "renew":
                if lease is None or lease["owner"] == owner:
                    state[name] = {"owner": owner, "time": now,
                                   "reserved": bool(lease and lease.get("reserved"))}
            elif action == "adopt":
                if (lease and lease["owner"] != owner and lease.get("reserved")
                        and now - lease["time"] < LEASE_SECONDS):
                    continue
                result = subprocess.run(
                    [tmux, "-L", socket, "display-message", "-p", "-t", name + ":",
                     "#{session_attached}"], capture_output=True, text=True, timeout=5,
                )
                if result.returncode == 0 and result.stdout.strip() == "0":
                    state[name] = {"owner": owner, "time": now, "reserved": True}
                    recovered.append(name)
            elif action in ("recover", "move"):
                if action == "recover" and (
                    not lease or now - lease["time"] < LEASE_SECONDS
                ):
                    continue
                if action == "recover":
                    command = ["if-shell", "-F", "-t", name + ":",
                               "#{==:#{session_attached},1}",
                               "detach-client -s =" + name,
                               "display-message -p LEASE_NOT_EXCLUSIVE"]
                else:
                    command = ["detach-client", "-s", "=" + name]
                result = subprocess.run(
                    [tmux, "-L", socket, *command],
                    capture_output=True, text=True, timeout=5,
                )
                if result.returncode == 0 and "LEASE_NOT_EXCLUSIVE" not in result.stdout:
                    state[name] = {"owner": owner, "time": now, "reserved": True}
                    recovered.append(name)
            else:
                raise ValueError("Invalid lease action")
        with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as output:
            json.dump(state, output)
            temporary = output.name
        try:
            os.replace(temporary, path)
        finally:
            Path(temporary).unlink(missing_ok=True)
        print(json.dumps(recovered))


if __name__ == "__main__":
    main()
