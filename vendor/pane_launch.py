"""Create a tmux pane with the resolved editor terminal environment."""

import base64
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile


SESSION_NAME = re.compile(r"native-[0-9a-f]{24}-[0-9a-f]{32}")


def create_session(tmux, name, lock, startup, environment):
    workspace = startup["workspace"]
    parent = startup.get("parent")
    if not SESSION_NAME.fullmatch(name) or (parent and not SESSION_NAME.fullmatch(parent)):
        raise ValueError("Invalid EverTerm session name.")
    metadata = [
        "-e", "NATIVE_TMUX_WORKSPACE_LABEL=" + base64.b64encode(workspace.encode()).decode(),
    ]
    if startup.get("order"):
        metadata.extend(("-e", "NATIVE_TMUX_LAUNCH_ORDER=" + str(startup["order"])))
    if parent:
        metadata.extend(("-e", "NATIVE_TMUX_SPLIT_PARENT=" + parent))

    env = dict(environment)
    env.pop("VSCODE_NATIVE_TMUX_SESSION", None)
    env["NATIVE_TMUX_ENV_FILE"] = str(lock) + ".env"
    env.update(startup.get("shellEnvironment", {}))
    shell = env.get("SHELL") or "/bin/sh"
    argv = startup.get("shellArgs") or [shell]
    env["SHELL"] = argv[0]
    # Keep tmux's global environment small. The private channel below also
    # prevents stale values in a long-lived server from entering new panes.
    server_env = {
        key: value for key, value in environment.items()
        if key in {"HOME", "PATH", "SHELL", "USER", "LOGNAME", "TMUX_TMPDIR", "XDG_RUNTIME_DIR", "LANG", "LANGUAGE"}
        or key.startswith("LC_")
    }
    config = Path(__file__).resolve().parents[1] / "tmux.conf"
    history = startup.get("historyLimit", 10000)
    payload = json.dumps({"argv": argv, "env": env}).encode()

    # Pass the environment out of band. Command arguments and tmux's
    # persistent metadata should not contain environment values.
    with tempfile.TemporaryDirectory(prefix="everterm-", dir="/tmp") as directory:
        address = str(Path(directory) / "env")
        with socket.socket(socket.AF_UNIX) as listener:
            listener.bind(address)
            listener.listen(1)
            listener.settimeout(8)
            subprocess.run(
                [*tmux, "-f", str(config), "start-server", ";",
                 "set-option", "-gw", "history-limit", str(history), ";",
                 "new-session", "-d", "-s", name, "-c", os.getcwd(), *metadata,
                 sys.executable, str(Path(__file__).resolve()), address],
                env=server_env,
                check=True,
                timeout=8,
            )
            try:
                child, _ = listener.accept()
                with child:
                    child.settimeout(8)
                    child.sendall(payload)
            except OSError:
                subprocess.run([*tmux, "kill-session", "-t", "=" + name],
                               env=server_env, check=False, timeout=5)
                raise


def enter_shell(address):
    with socket.socket(socket.AF_UNIX) as connection:
        connection.connect(address)
        with connection.makefile("rb") as stream:
            startup = json.load(stream)
    env = startup["env"]
    for key in ("TERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION", "TMUX", "TMUX_PANE"):
        if key in os.environ:
            env[key] = os.environ[key]
        else:
            env.pop(key, None)
    argv = startup["argv"]
    os.execvpe(argv[0], argv, env)


if __name__ == "__main__":
    enter_shell(sys.argv[1])
