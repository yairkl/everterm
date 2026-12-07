"""Verify recovery of a live Vim alternate screen using real tmux and PTYs."""

import fcntl
import os
from pathlib import Path
import pty
import select
import shlex
import struct
import sys
import subprocess
import tempfile
import termios
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
socket = "native-vim-test-" + uuid.uuid4().hex
def tmux(*args):
    return subprocess.check_output(["tmux", "-L", socket, *args])
def await_pane(token):
    until = time.monotonic() + 6
    while time.monotonic() < until:
        output = tmux("capture-pane", "-p", "-t", "vimtest:")
        if token in output:
            return
        time.sleep(.05)
    raise AssertionError(output)
def attach(lock, rows=24, cols=80):
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    proc = subprocess.Popen(["python3", str(ROOT / "vendor/tmux-proxy.py"), "vimtest",
                             "--socket", socket, "--lock", lock, "--reattach"],
                            stdin=slave, stdout=slave, stderr=slave)
    os.close(slave)
    return master, proc
def read_until(master, condition):
    data = b""
    until = time.monotonic() + 6
    while time.monotonic() < until:
        if select.select([master], [], [], .1)[0]:
            data += os.read(master, 65536)
            if condition(data):
                return data
    raise AssertionError(data)
def detach(master, proc):
    proc.terminate()
    proc.wait(timeout=5)
    os.close(master)
with tempfile.TemporaryDirectory() as temp:
    file = str(Path(temp) / "vim.txt")
    lock = str(Path(temp) / "lock")
    tmux("-f", str(ROOT / "tmux.conf"), "new-session", "-d", "-s", "vimtest",
         "-x", "80", "-y", "24", "/bin/bash", "--norc", "--noprofile")
    try:
        url = b"https://example.test/" + b"wrapped-link/" * 9 + b"end"
        tmux("send-keys", "-t", "vimtest:",
             "printf '%s%s%s\\n' https://example.test/ "
             '"$(printf wrapped-link/%.0s {1..9})" end; '
             "printf 'BASE-%s\\n' HISTORY", "Enter")
        await_pane(b"BASE-HISTORY")
        first, proc = attach(lock)
        try:
            read_until(first, lambda data: b"BASE-HISTORY" in data)
            time.sleep(.25)
            os.write(first, ("vim -Nu NONE -i NONE -n " + shlex.quote(file) + "\r").encode())
            read_until(first, lambda data: b"\x1b[?1049h" in data)
            os.write(first, b"iUnsaved draft\x1b0ll")
            await_pane(b"Unsaved draft")
            assert not Path(file).exists()
            assert tmux("display-message", "-p", "-t", "vimtest:", "#{alternate_on}").strip() == b"1"
            cursor = tmux("display-message", "-p", "-t", "vimtest:", "#{cursor_y} #{cursor_x}")
            row, col = map(int, cursor.split())
            assert col == 2, cursor
        finally:
            detach(first, proc)
        resize = "--resize" in sys.argv
        second, proc = attach(lock, 18, 60) if resize else attach(lock)
        try:
            data = read_until(second, lambda data: b"Unsaved draft" in data and f"\x1b[{row+1};{col+1}H".encode() in data)
            base_history = data.split(b"\x1b[?1049h", 1)[0]
            assert b"BASE-HISTORY" in base_history, data
            assert url in base_history, base_history
            time.sleep(.25)
            if resize:
                assert tmux("display-message", "-p", "-t", "vimtest:",
                            "#{pane_width} #{pane_height}").strip() == b"60 18"
                os.write(second, b":echo &columns * 1000 + &lines\r")
                await_pane(b"60018")
            os.write(second, b"a[restored]\x1b:wq\r")
            read_until(second, lambda data: b"\x1b[?1049l" in data)
            assert Path(file).read_text() == "Uns[restored]aved draft\n"
            await_pane(b"BASE-HISTORY")
        finally:
            detach(second, proc)
    finally:
        tmux("kill-session", "-t", "=vimtest")
print("PASS: Vim screen, unsaved edit, cursor-relative input, save, and shell restoration")
