"""Verify a new editor connection reaches an existing Bash shell on its next prompt."""

import os
from pathlib import Path
import pty
import select
import shlex
import subprocess
import tempfile
import time
import uuid


ROOT = Path(__file__).resolve().parents[1]
SOCKET = "native-env-test-" + uuid.uuid4().hex


def tmux(*args):
    return subprocess.check_output(["tmux", "-L", SOCKET, *args])


def wait_for_pane(text):
    for _ in range(60):
        if text in tmux("capture-pane", "-p", "-t", "test:"):
            return
        time.sleep(0.05)
    raise AssertionError(f"Missing output: {text!r}")


with tempfile.TemporaryDirectory() as tmp:
    lock = Path(tmp) / "claim"
    rc = Path(tmp) / "bashrc"
    rc.write_text("refresh() { [[ ! -r $NATIVE_TMUX_ENV_FILE ]] || source \"$NATIVE_TMUX_ENV_FILE\"; }\n"
                  "PROMPT_COMMAND=refresh\nPS1='native$ '\n")
    tmux("-f", str(ROOT / "tmux.conf"), "new-session", "-d", "-s", "test",
         "-e", f"NATIVE_TMUX_ENV_FILE={lock}.env", "/bin/bash", "--rcfile", str(rc), "-i")
    shell_pid = tmux("display-message", "-p", "-t", "test:", "#{pane_pid}")
    try:
        for number, value in enumerate(("old socket", "new socket; 'quoted'")):
            master, slave = pty.openpty()
            client = subprocess.Popen(
                ["python3", str(ROOT / "vendor/tmux-proxy.py"), "test", "--socket", SOCKET,
                 "--lock", str(lock), "--reattach"],
                stdin=slave, stdout=slave, stderr=slave,
                env={**os.environ, "VSCODE_IPC_HOOK_CLI": value}
            )
            os.close(slave)
            try:
                assert select.select([master], [], [], 5)[0]
                os.read(master, 65536)
                assert Path(str(lock) + ".env").read_text() == f"export VSCODE_IPC_HOOK_CLI={shlex.quote(value)}\n"
                tmux("send-keys", "-t", "test:", "Enter")
                tmux("send-keys", "-t", "test:", f"printf 'result-%s:%s\\n' {number} \"$VSCODE_IPC_HOOK_CLI\"", "Enter")
                wait_for_pane(f"result-{number}:{value}".encode())
                assert tmux("display-message", "-p", "-t", "test:", "#{pane_pid}") == shell_pid
            finally:
                client.terminate()
                client.wait(timeout=5)
                os.close(master)
    finally:
        tmux("kill-session", "-t", "=test")
print("PASS: existing shell picks up the new editor connection at the next prompt")
