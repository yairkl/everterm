#!/usr/bin/env python3
"""
tmux-proxy — Bridge between VS Code's terminal and tmux control mode.

VS Code runs this script in its terminal (providing a pty on our
stdin/stdout).  We create a second pty for tmux's control mode and
bridge the two, translating between the control protocol and raw
terminal I/O.

Usage:
    tmux-proxy.py <session-name> [--socket <name>] [--config <path>] [--reattach]
"""

import os
import pty
import sys
import select
import signal
import subprocess
import time
import re
import argparse
import json
import shlex
import tempfile
from pathlib import Path
import fcntl

from pane_launch import create_session

# ── CLI ─────────────────────────────────────────────────────────────

parser = argparse.ArgumentParser(description="tmux control mode proxy")
parser.add_argument("session", help="tmux session name")
parser.add_argument("--socket", default="vscode-native-tmux-v1", help="tmux socket name")
parser.add_argument("--tmux-path", default="tmux", help="tmux executable")
parser.add_argument("--config", default="", help="tmux config file path")
parser.add_argument("--reattach", action="store_true", help="replay scrollback history first")
parser.add_argument("--lock", required=True)
parser.add_argument("--debug-terminal", action="store_true")
parser.add_argument("--create", type=json.loads)
args = parser.parse_args()

# ── Helpers ─────────────────────────────────────────────────────────

def tmux_base_cmd():
    cmd = [args.tmux_path]
    if args.config:
        cmd += ["-f", args.config]
    cmd += ["-L", args.socket]
    return cmd


def unescape_output(data):
    """
    Unescape tmux control-mode %output data.
    tmux escapes non-printable bytes as octal \\NNN and backslash as \\\\.
    Takes and returns raw bytes — the payload carries literal UTF-8 (e.g.
    box-drawing chars), so we must never decode/re-encode it (a multibyte
    sequence split across reads would otherwise corrupt into U+FFFD).
    """
    result = bytearray()
    i = 0
    n = len(data)
    while i < n:
        if data[i] == 0x5C and i + 1 < n:  # backslash
            if data[i + 1] == 0x5C:
                result.append(0x5C)  # literal backslash
                i += 2
            elif (i + 3 < n and
                  0x30 <= data[i+1] <= 0x37 and
                  0x30 <= data[i+2] <= 0x37 and
                  0x30 <= data[i+3] <= 0x37):
                result.append(int(data[i+1:i+4], 8) & 0xFF)
                i += 4
            else:
                result.append(data[i])  # unknown escape — keep the backslash
                i += 1
        else:
            result.append(data[i])
            i += 1
    return bytes(result)


def bytes_to_hex(data):
    """Convert bytes to space-separated hex for send-keys -H."""
    return " ".join(f"{b:02x}" for b in data)


# ── Background colour sync ──────────────────────────────────────────
# tmux answers an app's OSC 11 (background) query itself, with black, since it
# can't know VS Code's real theme background.  Apps (e.g. Copilot CLI) that
# shade their input box from that answer then render it black.  We query VS
# Code's real background once, use it as the global fallback for hidden tabs,
# and keep a per-window override for windows with a different theme.

_STATE_FIELDS = [
    "alternate_on", "pane_height", "cursor_x", "cursor_y", "cursor_flag",
    "mouse_standard_flag", "mouse_button_flag", "mouse_all_flag",
    "mouse_sgr_flag", "keypad_cursor_flag", "keypad_flag",
]


def query_pane_state():
    """Return the pane's mode flags + cursor as a dict.

    Control mode sends no redraw/mode sequences on attach, so we rebuild them.
    """
    state = {f: 0 for f in _STATE_FIELDS}
    state["pane_height"] = 24
    fmt = "|".join("#{%s}" % f for f in _STATE_FIELDS)
    cmd = tmux_base_cmd() + ["display-message", "-p", "-t", args.session + ":", fmt]
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=5)
    if result.returncode == 0:
        parts = result.stdout.strip().split("|")
        for name, val in zip(_STATE_FIELDS, parts):
            try:
                state[name] = int(val)
            except ValueError:
                pass
    return state


def build_mode_restore(state):
    """Re-emit the private modes the app had set (else scroll/mouse break)."""
    out = bytearray()

    # Most specific active mouse tracking mode (1000/1002/1003 are exclusive).
    if state.get("mouse_all_flag"):
        out += b"\x1b[?1003h"
    elif state.get("mouse_button_flag"):
        out += b"\x1b[?1002h"
    elif state.get("mouse_standard_flag"):
        out += b"\x1b[?1000h"
    if state.get("mouse_sgr_flag"):
        out += b"\x1b[?1006h"

    # App cursor keys (DECCKM) and keypad (DECKPAM/DECKPNM).
    out += b"\x1b[?1h" if state.get("keypad_cursor_flag") else b"\x1b[?1l"
    out += b"\x1b=" if state.get("keypad_flag") else b"\x1b>"

    return bytes(out)


def replay_history():
    """Replay session history into VS Code's terminal before reconnecting.

    Returns True if the pane is in alternate screen mode (fullscreen app).
    """
    try:
        # Full-screen apps (vim, htop, copilot CLI) use the alternate screen.
        state = query_pane_state()
        alternate_on = state["alternate_on"] == 1

        if alternate_on:
            # Under-app shell scrollback lives in the base ("-a") grid; the
            # plain capture is the app itself. Replay the base grid so it
            # reappears when the user exits the app. (The old code mis-read the
            # no-"-a" capture as history and leaked the app's top lines.)
            base_cmd = tmux_base_cmd() + [
                "capture-pane", "-e", "-J", "-p", "-a", "-t", args.session + ":"
            ]
            base = subprocess.run(base_cmd, capture_output=True, text=True, timeout=5)
            if base.returncode == 0 and base.stdout:
                base_text = base.stdout.rstrip("\n")  # drop trailing blank rows
                if base_text.strip():
                    sys.stdout.buffer.write(
                        base_text.replace("\n", "\r\n").encode("utf-8", errors="replace")
                    )
                    sys.stdout.buffer.write(b"\x1b[0m\r\n")
                    sys.stdout.buffer.flush()

            # Now enter alt screen and draw the fullscreen app's content.
            vis_cmd = tmux_base_cmd() + [
                "capture-pane", "-e", "-J", "-p", "-t", args.session + ":"
            ]
            vis = subprocess.run(vis_cmd, capture_output=True, text=True, timeout=5)
            sys.stdout.buffer.write(b"\x1b[?1049h")  # enter alt screen
            sys.stdout.buffer.write(b"\x1b[H\x1b[J")  # home + clear
            if vis.returncode == 0 and vis.stdout:
                # tmux terminates each captured logical line with LF. Drop
                # the final delimiter so the bottom row does not scroll.
                text = vis.stdout[:-1] if vis.stdout.endswith("\n") else vis.stdout
                text = text.replace("\n", "\r\n")
                sys.stdout.buffer.write(text.encode("utf-8", errors="replace"))
            sys.stdout.buffer.write(b"\x1b[0m")

            # Restore the modes tmux never re-sends on attach (mouse, cursor
            # keys, keypad), then cursor visibility + position (last, so the
            # caret lands where the app expects — e.g. inside its input box).
            sys.stdout.buffer.write(build_mode_restore(state))
            sys.stdout.buffer.write(
                b"\x1b[?25h" if state.get("cursor_flag") else b"\x1b[?25l"
            )
            sys.stdout.buffer.write(
                b"\x1b[%d;%dH" % (state["cursor_y"] + 1, state["cursor_x"] + 1)
            )
            sys.stdout.buffer.flush()
            return True
    except (OSError, subprocess.SubprocessError) as error:
        print(f"EverTerm could not replay terminal history: {error}", file=sys.stderr)
        return False


def write_normal_snapshot(lines, state):
    """Replay logical lines, letting the terminal wrap them at its own width."""
    sys.stdout.buffer.write(b"\r\n".join(lines))
    # The capture includes the full visible grid, including blank rows below
    # the cursor. Use pane coordinates because one logical line can span rows.
    sys.stdout.buffer.write(b"\x1b[0m\x1b[%d;%dH" % (
        state["cursor_y"] + 1, state["cursor_x"] + 1
    ))
    sys.stdout.buffer.flush()


class ControlSnapshot:
    """Consume attach, pane-state and capture replies on the live connection."""

    def __init__(self, pane):
        self.pane = pane
        self.replies = 0
        self.header = None
        self.lines = []
        self.state = dict(cursor_x=0, cursor_y=0)
        self.done = False

    def request(self, fd, cols, rows):
        # tmux executes the state and capture commands as one command list.
        format_fields = "#{cursor_x}|#{cursor_y}"
        os.write(fd, (
            f"refresh-client -C {cols}x{rows} ; "
            f"display-message -p -t {self.pane} '{format_fields}' ; "
            f"capture-pane -p -e -C -J -t {self.pane} -S -\n"
        ).encode())

    def accept(self, line):
        if self.done or line.startswith(b"%exit"):
            return False
        if self.header is None:
            if line.startswith(b"%begin "):
                self.header = line[7:]
                self.lines = []
            return True
        if line not in (b"%end " + self.header, b"%error " + self.header):
            self.lines.append(line)
            return True

        self.header = None
        self.replies += 1
        if line.startswith(b"%error "):
            print("EverTerm could not replay terminal history.", file=sys.stderr)
            self.done = True
        elif self.replies == 3 and self.lines:
            try:
                x, y = map(int, self.lines[0].split(b"|"))
                self.state = dict(cursor_x=x, cursor_y=y)
            except ValueError:
                pass
        elif self.replies == 4:
            write_normal_snapshot([unescape_output(row) for row in self.lines], self.state)
            self.done = True
        return True


# ── Terminal size ───────────────────────────────────────────────────

def get_terminal_size():
    try:
        cols, rows = os.get_terminal_size(sys.stdout.fileno())
        return cols or 80, rows or 24
    except Exception:
        return 80, 24


# ── Main proxy ──────────────────────────────────────────────────────

def refresh_editor_environment():
    """Publish editor connection and debugger environment for the Bash prompt hook."""
    keys = (
        "VSCODE_IPC_HOOK_CLI", "VSCODE_GIT_IPC_HANDLE", "VSCODE_GIT_ASKPASS_NODE",
        "VSCODE_GIT_ASKPASS_MAIN", "VSCODE_GIT_ASKPASS_EXTRA_ARGS", "GIT_ASKPASS",
    )
    exports = [f"export {key}={shlex.quote(os.environ[key])}\n" for key in keys if key in os.environ]
    bundled_debugpy = os.environ.get("BUNDLED_DEBUGPY_PATH")
    adapter_endpoints = os.environ.get("VSCODE_DEBUGPY_ADAPTER_ENDPOINTS")
    if bundled_debugpy and adapter_endpoints:
        library = Path(bundled_debugpy)
        if library.is_absolute() and library.parent.name == "libs":
            scripts = str(library.parent.parent / "scripts" / "noConfigScripts")
            if scripts in os.environ.get("PATH", "").split(os.pathsep):
                exports.extend(debugpy_environment(scripts, bundled_debugpy, adapter_endpoints))

    destination = Path(args.lock + ".env")
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=destination.parent,
                                     prefix=".editor-env-", delete=False) as staged:
        staged.write("".join(exports))
    try:
        os.replace(staged.name, destination)
    finally:
        Path(staged.name).unlink(missing_ok=True)


def debugpy_environment(scripts, library, endpoints):
    quoted = shlex.quote(scripts)
    # Replace only the path entry we appended on an earlier connection.
    # Retain the existing path and the debugger extension's append precedence.
    return [
        f"if [[ -n ${{_everterm_debugpy_scripts:-}} && $_everterm_debugpy_scripts != {quoted} ]]; then\n",
        '  _everterm_path=":$PATH:"\n',
        '  _everterm_path=${_everterm_path/":$_everterm_debugpy_scripts:"/:}\n',
        '  PATH=${_everterm_path:1:${#_everterm_path}-2}\n',
        '  unset _everterm_path _everterm_debugpy_scripts\n',
        'fi\n',
        f'case ":$PATH:" in *:{quoted}:*) ;;\n',
        f'  *) export PATH="$PATH":{quoted}; _everterm_debugpy_scripts={quoted} ;;\n',
        'esac\n',
        f"export BUNDLED_DEBUGPY_PATH={shlex.quote(library)}\n",
        f"export VSCODE_DEBUGPY_ADAPTER_ENDPOINTS={shlex.quote(endpoints)}\n",
        *(
            [f"export PYDEVD_DISABLE_FILE_VALIDATION={shlex.quote(os.environ['PYDEVD_DISABLE_FILE_VALIDATION'])}\n"]
            if "PYDEVD_DISABLE_FILE_VALIDATION" in os.environ else []
        ),
    ]


def main():
    # Hold the claim for the lifetime of this terminal attachment.
    claim = os.open(args.lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(claim, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit("This session is already open in another terminal.")
    try:
        refresh_editor_environment()
    except OSError as error:
        print(f"EverTerm could not refresh editor environment: {error}", file=sys.stderr)
    if args.create:
        create_session(tmux_base_cmd(), args.session, args.lock, args.create, os.environ)

    pane_info = subprocess.check_output(
        tmux_base_cmd() + [
            "display-message", "-p", "-t", args.session + ":",
            "#{pane_id}\n#{pane_current_path}",
        ],
        timeout=5,
    )
    pane, _, cwd = pane_info.rpartition(b"\n")[0].partition(b"\n")
    if not re.fullmatch(rb"%[0-9]+", pane):
        sys.exit("The tmux session no longer has a pane.")
    target_pane = pane.decode("ascii")

    # Capturing pane history strips shell integration metadata. Set the
    # current directory immediately, even if the shell is still busy.
    if cwd.startswith(b"/"):
        escaped_cwd = re.sub(
            rb"[\x00-\x1f\x7f;]",
            lambda match: b"\\x%02x" % match[0][0],
            cwd.replace(b"\\", b"\\\\"),
        )
        sys.stdout.buffer.write(b"\x1b]633;P;Cwd=" + escaped_cwd + b"\x07")
        sys.stdout.buffer.flush()

    alternate = args.reattach and query_pane_state()["alternate_on"] == 1
    if alternate:
        replay_history()

    # Create a pty pair for tmux control mode.
    master_fd, slave_fd = pty.openpty()

    # Spawn tmux in control mode (-CC = no command echo).
    tmux_cmd = tmux_base_cmd() + ["-CC", "attach-session", "-t", "=" + args.session]
    if args.debug_terminal:
        # VS Code ignores direct tmux children when deciding if a debug
        # terminal is busy. Keep a supervisor as the immediate child.
        tmux_cmd = [sys.executable, str(Path(__file__).with_name("control-client.py")), *tmux_cmd]
    proc = subprocess.Popen(
        tmux_cmd,
        stdin=slave_fd,
        stdout=slave_fd,
        stderr=subprocess.PIPE,
    )
    os.close(slave_fd)  # parent only uses master

    pane_id = target_pane
    exiting = False
    line_buf = b""

    # Resize before taking the snapshot so tmux's cursor coordinates match
    # the replayed grid. The ordered control connection keeps later output live.
    snapshot = ControlSnapshot(pane_id) if args.reattach and not alternate else None
    cols, rows = get_terminal_size()
    if snapshot:
        snapshot.request(master_fd, cols, rows)
    else:
        os.write(master_fd, f"refresh-client -C {cols}x{rows}\n".encode())

    # Handle SIGWINCH (terminal resize).
    def on_resize(signum, frame):
        nonlocal cols, rows
        cols, rows = get_terminal_size()
        try:
            os.write(master_fd, f"refresh-client -C {cols}x{rows}\n".encode())
        except Exception:
            pass

    signal.signal(signal.SIGWINCH, on_resize)

    def on_detach(_signum, _frame):
        nonlocal exiting
        exiting = True

    signal.signal(signal.SIGHUP, on_detach)
    signal.signal(signal.SIGTERM, on_detach)

    # Don't exit on SIGINT — forward it to tmux as Ctrl+C.
    def on_sigint(signum, frame):
        try:
            os.write(master_fd, f"send-keys -H -t {pane_id} 03\n".encode())
        except Exception:
            pass

    signal.signal(signal.SIGINT, on_sigint)

    # Forward SIGTSTP (Ctrl+Z) to tmux as well.
    def on_sigtstp(signum, frame):
        try:
            os.write(master_fd, f"send-keys -H -t {pane_id} 1a\n".encode())  # 0x1A = SUB (Ctrl+Z)
        except Exception:
            pass

    signal.signal(signal.SIGTSTP, on_sigtstp)

    # Put our stdin in raw mode so we get individual bytes.
    old_settings = None
    if os.isatty(sys.stdin.fileno()):
        import tty
        import termios
        old_settings = termios.tcgetattr(sys.stdin.fileno())
        tty.setraw(sys.stdin.fileno())

    def cleanup():
        nonlocal old_settings
        if old_settings is not None:
            import termios
            try:
                termios.tcsetattr(sys.stdin.fileno(), termios.TCSADRAIN, old_settings)
            except Exception:
                pass
            old_settings = None
        try:
            os.close(master_fd)
        except Exception:
            pass

    def process_control_line(line):
        """Parse a single line (bytes) of tmux control mode output."""
        nonlocal pane_id, exiting

        if line.startswith(b"%output "):
            # %output %<pane-id> <escaped-data>
            rest = line[8:]  # after "%output "
            space = rest.find(b" ")
            if space > 0:
                pane_id = rest[:space].decode("ascii", errors="replace")
                escaped = rest[space + 1:]
                raw = unescape_output(escaped)
                sys.stdout.buffer.write(raw)
                sys.stdout.buffer.flush()

        elif line.startswith(b"%extended-output "):
            # %extended-output %<pane-id> <age> ... : <escaped-data>
            # New format in tmux 3.4+ with pause-after.
            colon_idx = line.find(b" : ")
            if colon_idx > 0:
                # Extract pane-id from after "%extended-output "
                parts = line[17:colon_idx].split()
                if parts:
                    pane_id = parts[0].decode("ascii", errors="replace")
                escaped = line[colon_idx + 3:]
                raw = unescape_output(escaped)
                sys.stdout.buffer.write(raw)
                sys.stdout.buffer.flush()

        elif line.startswith(b"%exit"):
            exiting = True

    try:
        stdin_fd = sys.stdin.fileno()

        # Input batching: accumulate bytes and flush every ~2ms
        input_buf = bytearray()
        last_input_time = 0.0

        while not exiting:
            # Compute timeout: if we have buffered input, use a short timeout
            timeout = 0.002 if input_buf else 0.1

            try:
                readable, _, _ = select.select([master_fd, stdin_fd], [], [], timeout)
            except (select.error, ValueError, OSError):
                break

            # Flush buffered input if timeout elapsed
            now = time.monotonic()
            if input_buf and (not readable or now - last_input_time > 0.002):
                hex_str = bytes_to_hex(input_buf[:512])
                cmd = f"send-keys -H -t {pane_id} {hex_str}\n"
                try:
                    os.write(master_fd, cmd.encode())
                except Exception:
                    break
                del input_buf[:512]

            if master_fd in readable:
                try:
                    data = os.read(master_fd, 65536)
                except OSError:
                    break
                if not data:
                    break

                # Parse control mode output line by line, at the BYTE level.
                # %output payloads carry literal UTF-8, so decoding here would
                # corrupt multibyte chars split across reads (border artifacts).
                line_buf += data
                lines = line_buf.split(b"\n")
                line_buf = lines.pop()  # keep incomplete last line

                for line in lines:
                    line = line.rstrip(b"\r")
                    # tmux wraps the initial output in DCS (ESC P 1000p).
                    # Strip that wrapper — it only appears at the start.
                    if line.startswith(b"\x1bP1000p"):
                        line = line[7:]
                    # ST (String Terminator \x1b\\) can end the DCS block.
                    if line == b"\x1b\\":
                        continue
                    if snapshot and snapshot.accept(line):
                        continue
                    if line:
                        process_control_line(line)

            if stdin_fd in readable:
                try:
                    data = os.read(stdin_fd, 4096)
                except OSError:
                    break
                if not data:
                    break
                input_buf.extend(data)
                last_input_time = time.monotonic()

    except Exception as e:
        import traceback
        err_msg = traceback.format_exc()
        sys.stderr.write(f"tmux-proxy error: {err_msg}\n")
        # Also write to stdout so the error is visible in the terminal
        sys.stdout.buffer.write(f"\r\n\x1b[31mtmux-proxy error: {e}\x1b[0m\r\n".encode())
        sys.stdout.buffer.flush()
    finally:
        cleanup()
        try:
            proc.terminate()
            proc.wait(timeout=2)
        except Exception:
            pass


if __name__ == "__main__":
    main()
