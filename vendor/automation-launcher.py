"""Launch interactive automation terminals in a managed tmux session."""

import argparse
import hashlib
import re
import os
from pathlib import Path
import subprocess
import sys
import uuid

from pane_launch import create_session


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("prefix")
    parser.add_argument("socket")
    parser.add_argument("lock_dir")
    parser.add_argument("shell")
    parser.add_argument("--tmux-path", default="tmux")
    args, shell_args = parser.parse_known_args()

    if shell_args or not sys.stdin.isatty():
        os.execv(args.shell, [args.shell, *shell_args])

    directory = Path(__file__).resolve().parent
    prefix = args.prefix
    if prefix.startswith("folder:"):
        folder = prefix[len("folder:"):]
        if not os.path.isabs(folder):
            os.execv(args.shell, [args.shell])
        prefix = "native-" + hashlib.sha256(folder.encode()).hexdigest()[:24] + "-"
    if not re.fullmatch(r"native-[0-9a-f]{24}-", prefix):
        raise ValueError("Invalid workspace session prefix")
    session = prefix + uuid.uuid4().hex
    workspace = folder if args.prefix.startswith("folder:") else os.getcwd()
    env = dict(os.environ)
    env.pop("TMUX", None)
    env.pop("TMUX_PANE", None)
    create_session(
        [args.tmux_path, "-L", args.socket],
        session,
        Path(args.lock_dir) / session,
        {"workspace": workspace, "shellArgs": [args.shell]},
        env,
    )
    subprocess.run(
        [args.tmux_path, "-L", args.socket, "set-option", "-t", session + ":",
         "@native_tmux_editor_pid", str(os.getpid())],
        env=env,
        check=True,
    )
    os.execve(sys.executable, [
        sys.executable, str(directory / "tmux-proxy.py"), session,
        "--socket", args.socket, "--lock", str(Path(args.lock_dir) / session),
        "--reattach", "--debug-terminal", "--tmux-path", args.tmux_path,
    ], env)


if __name__ == "__main__":
    main()
