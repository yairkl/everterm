"""Integration test for continuous tmux history/live handoff on Linux."""

import fcntl
import os
from pathlib import Path
import pty
import re
import select
import shutil
import struct
import subprocess
import tempfile
import termios
import tty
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
    url = b"https://example.test/" + b"long-unbroken-link/" * 18 + b"end"
    tmux("send-keys", "-t", PANE,
         "printf '%s%s%s\\n' https://example.test/ "
         '"$(printf long-unbroken-link/%.0s {1..18})" end; '
         "printf '%s\\n' FIRST-HARD-LINE SECOND-HARD-LINE", "Enter")
    with tempfile.TemporaryDirectory() as directory:
        executable = Path(directory) / "custom tmux"
        executable.symlink_to(shutil.which("tmux"))
        command = (
            "for i in {1..220}; do printf 'native-line-%04d\\n' \"$i\"; "
            "sleep 0.012; done"
        )
        tmux("send-keys", "-t", PANE, command, "Enter")
        try:
            for delay, cols, rows in ((0.1, 80, 24), (0.2, 53, 16), (0.3, 94, 31)):
                time.sleep(delay)
                master, slave = pty.openpty()
                fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
                client = subprocess.Popen(
                    ["python3", str(ROOT / "vendor" / "tmux-proxy.py"),
                     "test", "--socket", SOCKET, "--lock", str(Path(directory) / "lease"),
                     "--reattach", "--tmux-path", str(executable)],
                    stdin=slave, stdout=slave, stderr=slave,
                )
                os.close(slave)
                try:
                    output = read_until(master, b"native-line-0220")
                    assert url in output, (
                        "Replayed URL contains a hard line break at a soft wrap",
                        output[output.find(b"https://"):output.find(b"https://") + 450],
                    )
                    assert b"FIRST-HARD-LINE\r\nSECOND-HARD-LINE" in output, output
                    assert tmux("display-message", "-p", "-t", PANE,
                                "#{pane_width} #{pane_height}").strip() == f"{cols} {rows}".encode()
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
    print("PASS: wrapped URL and hard breaks survive three widths; all 220 lines arrive once with the original shell PID")


def check_alternate_screen_wrap():
    url = b"https://example.test/" + b"alternate-screen-link/" * 5 + b"end"
    # Emit a real terminal soft wrap in an alternate screen without having
    # a full-screen editor manually position each continuation row.
    command = (
        r"printf '\033[?1049h%s%s%s\n%s\n%s' https://example.test/ "
        + '"$(printf alternate-screen-link/%.0s {1..5})" end HARD-BREAK SCREEN-END; sleep 30'
    )
    tmux("-f", str(ROOT / "tmux.conf"), "new-session", "-d", "-s", "test",
         "-x", "60", "-y", "10", "/bin/bash", "--norc", "--noprofile", "-c", command)
    try:
        for _ in range(100):
            if b"SCREEN-END" in tmux("capture-pane", "-p", "-t", PANE):
                break
            time.sleep(0.02)
        assert tmux("display-message", "-p", "-t", PANE, "#{alternate_on}").strip() == b"1"
        with tempfile.TemporaryDirectory() as directory:
            master, slave = pty.openpty()
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 10, 60, 0, 0))
            tty.setraw(slave)
            client = subprocess.Popen(
                ["python3", str(ROOT / "vendor" / "tmux-proxy.py"),
                 "test", "--socket", SOCKET, "--lock", str(Path(directory) / "lease"),
                 "--reattach"],
                stdin=slave, stdout=slave, stderr=slave,
            )
            os.close(slave)
            try:
                output = read_until(master, b"SCREEN-END")
                alternate = output.split(b"\x1b[?1049h", 1)[1]
                assert url + b"\r\nHARD-BREAK\r\nSCREEN-END" in alternate, alternate
            finally:
                client.terminate()
                client.wait(timeout=5)
                os.close(master)
    finally:
        tmux("kill-session", "-t", "=test")


if __name__ == "__main__":
    check_alternate_screen_wrap()
    print("PASS: full-screen reconnect preserves soft wraps and real newlines")
    run()
