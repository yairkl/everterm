"""Recover a real busy tmux pane after an owner lease expires."""

import json
import os
from pathlib import Path
import pty
import subprocess
import sys
import tempfile
import time
import uuid


ROOT = Path(__file__).resolve().parents[1]
SOCKET = "lease-test-" + uuid.uuid4().hex
NAME = "native-" + "a" * 24 + "-" + uuid.uuid4().hex
FIRST, SECOND = "1" * 32, "2" * 32


def tmux(*args):
    return subprocess.check_output(["tmux", "-L", SOCKET, *args]).decode().strip()


with tempfile.TemporaryDirectory() as tmp:
    def lease(owner, action):
        return json.loads(subprocess.check_output([
            sys.executable, str(ROOT / "vendor/owner-lease.py"), tmp, owner,
            action, json.dumps([NAME]), "tmux", SOCKET,
        ]))

    def client():
        master, slave = pty.openpty()
        process = subprocess.Popen([
            sys.executable, str(ROOT / "vendor/tmux-proxy.py"), NAME,
            "--socket", SOCKET, "--lock", str(Path(tmp) / NAME), "--reattach",
        ], stdin=slave, stdout=slave, stderr=slave)
        os.close(slave)
        return process, master

    tmux("new-session", "-d", "-s", NAME, "/bin/bash", "--noprofile", "--norc", "-i")
    first = second = None
    try:
        pane_pid = tmux("display-message", "-p", "-t", NAME, "#{pane_pid}")
        tmux("send-keys", "-t", NAME, "sleep 90", "Enter")
        first, master = client()
        for _ in range(100):
            if tmux("display-message", "-p", "-t", NAME, "#{session_attached}") == "1":
                break
            time.sleep(0.05)
        else:
            raise AssertionError("client did not attach")
        lease(FIRST, "renew")
        assert lease(SECOND, "recover") == []
        data = json.loads((Path(tmp) / "owner-leases.json").read_text())
        data[NAME]["time"] = time.time() - 31
        (Path(tmp) / "owner-leases.json").write_text(json.dumps(data))
        other_master, other_slave = pty.openpty()
        other = subprocess.Popen(["tmux", "-L", SOCKET, "-CC", "attach", "-t", "=" + NAME],
                                 stdin=other_slave, stdout=other_slave, stderr=other_slave)
        os.close(other_slave)
        try:
            for _ in range(100):
                if tmux("display-message", "-p", "-t", NAME, "#{session_attached}") == "2":
                    break
                time.sleep(0.05)
            else:
                raise AssertionError("second client did not attach")
            assert lease(SECOND, "recover") == [], "recovery detached another client"
        finally:
            other.terminate()
            other.wait(timeout=5)
            os.close(other_master)
        for _ in range(100):
            if tmux("display-message", "-p", "-t", NAME, "#{session_attached}") == "1":
                break
            time.sleep(0.05)
        assert lease(SECOND, "recover") == [NAME]
        first.wait(timeout=5)
        os.close(master)
        first = None
        assert lease(SECOND, "adopt") == [NAME], "detached pane was not adopted"
        second, master2 = client()
        for _ in range(100):
            if second.poll() is not None:
                raise AssertionError("replacement client exited")
            if tmux("display-message", "-p", "-t", NAME, "#{session_attached}") == "1":
                break
            time.sleep(0.05)
        else:
            raise AssertionError("replacement client did not attach")
        assert tmux("display-message", "-p", "-t", NAME, "#{pane_pid}") == pane_pid
        assert tmux("display-message", "-p", "-t", NAME, "#{pane_current_command}") == "sleep"
        lease(FIRST, "renew")
        assert json.loads((Path(tmp) / "owner-leases.json").read_text())[NAME]["owner"] == SECOND
    finally:
        for process in (first, second):
            if process is not None and process.poll() is None:
                process.terminate()
                process.wait(timeout=5)
        if second is not None:
            os.close(master2)
        subprocess.run(["tmux", "-L", SOCKET, "kill-server"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

print("PASS: expired owner recovered the same running tmux pane")
