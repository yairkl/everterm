"""Verify a new editor connection reaches an existing Bash shell on its next prompt."""

import fcntl
import struct
import termios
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
    raise AssertionError(f"Missing output: {text!r}: {tmux('capture-pane', '-p', '-t', 'test:')!r}")


with tempfile.TemporaryDirectory() as tmp:
    lock = Path(tmp) / "claim"
    rc = Path(tmp) / "bashrc"
    rc.write_text("refresh() { [[ ! -r $NATIVE_TMUX_ENV_FILE ]] || source \"$NATIVE_TMUX_ENV_FILE\"; }\n"
                  "PROMPT_COMMAND=refresh\nPS1='native$ '\n")
    tmux("-f", str(ROOT / "tmux.conf"), "new-session", "-d", "-s", "test", "-x", "500",
         "-e", f"NATIVE_TMUX_ENV_FILE={lock}.env", "/bin/bash", "--rcfile", str(rc), "-i")
    shell_pid = tmux("display-message", "-p", "-t", "test:", "#{pane_pid}")
    try:
        previous_scripts = None
        for number, value in enumerate(("old socket", "new socket; 'quoted'")):
            bundled = Path(tmp) / f"extension {number}" / "bundled"
            scripts = bundled / "scripts" / "noConfigScripts"
            scripts.mkdir(parents=True)
            executable = scripts / "debugpy"
            executable.write_text("#!/bin/sh\n")
            executable.chmod(0o700)
            endpoint = bundled / "endpoint.txt"
            master, slave = pty.openpty()
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 500, 0, 0))
            client = subprocess.Popen(
                ["python3", str(ROOT / "vendor/tmux-proxy.py"), "test", "--socket", SOCKET,
                 "--lock", str(lock), "--reattach"],
                stdin=slave, stdout=slave, stderr=slave,
                env={
                    **os.environ,
                    "VSCODE_IPC_HOOK_CLI": value,
                    "PATH": os.environ["PATH"] + os.pathsep + str(scripts),
                    "BUNDLED_DEBUGPY_PATH": str(bundled / "libs" / "debugpy"),
                    "VSCODE_DEBUGPY_ADAPTER_ENDPOINTS": str(endpoint),
                    "PYDEVD_DISABLE_FILE_VALIDATION": "1",
                }
            )
            os.close(slave)
            try:
                assert select.select([master], [], [], 5)[0]
                os.read(master, 65536)
                assert Path(str(lock) + ".env").read_text().startswith(
                    f"export VSCODE_IPC_HOOK_CLI={shlex.quote(value)}\n"
                )
                tmux("send-keys", "-t", "test:", "Enter")
                tmux("send-keys", "-t", "test:", f"printf 'result-%s:%s\\n' {number} \"$VSCODE_IPC_HOOK_CLI\"", "Enter")
                wait_for_pane(f"result-{number}:{value}".encode())
                tmux("send-keys", "-t", "test:",
                     f"""printf 'debugpy-%s:%s:%s\\n' {number} "$(type -aP debugpy | tail -1)" "$VSCODE_DEBUGPY_ADAPTER_ENDPOINTS" """, "Enter")
                wait_for_pane(f"debugpy-{number}:{executable}:{endpoint}".encode())
                if previous_scripts:
                    tmux("send-keys", "-t", "test:",
                         f'case ":$PATH:" in *:{shlex.quote(str(previous_scripts))}:*) ;; '
                         "*) printf 'old-path-%s\\n' removed ;; esac", "Enter")
                    wait_for_pane(b"old-path-removed")
                previous_scripts = scripts
                assert tmux("display-message", "-p", "-t", "test:", "#{pane_pid}") == shell_pid
            finally:
                client.terminate()
                client.wait(timeout=5)
                os.close(master)
    finally:
        tmux("kill-session", "-t", "=test")
print("PASS: existing Bash shell picks up the new editor and Python Debugger environment at the next prompt")
