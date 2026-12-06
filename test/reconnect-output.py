"""Integration test for continuous tmux history/live handoff on Linux."""

import os
from pathlib import Path
import pty
import re
import select
import shutil
import subprocess
import tempfile
import time
import uuid


ROOT = Path(__file__).resolve().parents[1]
SOCKET = "native-output-test-" + uuid.uuid4().hex
PANE = "test:"


def tmux(*args):
    return subprocess.check_output(["tmux", "-L", SOCKET, *args])


def read_until(fd, sentinel):
    output = bytearray()
    end = time.monotonic() + 10
    while time.monotonic() < end:
        if select.select([fd], [], [], 0.1)[0]:
            output.extend(os.read(fd, 65536))
            if sentinel in output:
                return output
    raise AssertionError(f"Timed out waiting for {sentinel!r}: {output[-512:]!r}")


def run():
    tmux("-f", str(ROOT / "tmux.conf"), "new-session", "-d", "-s", "test",
         "/bin/bash", "--norc", "--noprofile")
    original_pid = tmux("display-message", "-p", "-t", PANE, "#{pane_pid}")
    with tempfile.TemporaryDirectory() as directory:
        executable = Path(directory) / "custom tmux"
        executable.symlink_to(shutil.which("tmux"))
        command = (
            "for i in {1..220}; do printf 'native-line-%04d\\n' \"$i\"; "
            "sleep 0.012; done"
        )
        tmux("send-keys", "-t", PANE, command, "Enter")
        try:
            for delay in (0.1, 0.2, 0.3):
                time.sleep(delay)
                master, slave = pty.openpty()
                client = subprocess.Popen(
                    ["python3", str(ROOT / "vendor" / "tmux-proxy.py"),
                     "test", "--socket", SOCKET, "--lock", str(Path(directory) / "lease"),
                     "--reattach", "--tmux-path", str(executable)],
                    stdin=slave, stdout=slave, stderr=slave,
                )
                os.close(slave)
                try:
                    output = read_until(master, b"native-line-0220")
                    numbers = list(map(int, re.findall(rb"native-line-(\d{4})", output)))
                    assert numbers == list(range(1, 221)), numbers
                    assert tmux("display-message", "-p", "-t", PANE, "#{pane_pid}") == original_pid
                finally:
                    client.terminate()
                    client.wait(timeout=5)
                    os.close(master)
                # Subsequent attachments should replay the same retained output.
        finally:
            tmux("kill-session", "-t", "=test")
    print("PASS: all 220 lines arrive once, in order, with the original shell PID")


if __name__ == "__main__":
    run()
