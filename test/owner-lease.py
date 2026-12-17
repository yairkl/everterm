"""Exercise lease ownership transfer and late editor heartbeats."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time


ROOT = Path(__file__).resolve().parents[1]
NAME = "native-" + "a" * 24 + "-" + "b" * 32
FIRST = "1" * 32
SECOND = "2" * 32

with tempfile.TemporaryDirectory() as tmp:
    directory = Path(tmp)
    tmux = directory / "tmux"
    tmux.write_text('#!/bin/sh\ncase "$3" in display-message) echo 0;; esac\n')
    tmux.chmod(0o700)

    def request(owner, action):
        return json.loads(subprocess.check_output([
            sys.executable, str(ROOT / "vendor/owner-lease.py"), tmp, owner,
            action, json.dumps([NAME]), str(tmux), "test",
        ]))

    def state():
        return json.loads((directory / "owner-leases.json").read_text())

    assert request(SECOND, "recover") == [], "unknown owner must not be moved"
    request(FIRST, "renew")
    assert request(SECOND, "recover") == [], "active owner must not be moved"
    data = state()
    data[NAME]["time"] = time.time() - 31
    (directory / "owner-leases.json").write_text(json.dumps(data))
    assert request(SECOND, "recover") == [NAME]
    request(FIRST, "renew")
    assert state()[NAME]["owner"] == SECOND, "late heartbeat stole ownership"
    assert request(FIRST, "adopt") == [], "reserved terminal was stolen"
    assert request(FIRST, "move") == [NAME]
    request(SECOND, "renew")
    assert state()[NAME]["owner"] == FIRST

print("PASS: active, expired, reserved and explicitly moved ownership")
