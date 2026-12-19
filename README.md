# EverTerm

**Persistent terminals for VS Code and Remote SSH.** Start a shell, close the editor, and come back to the same running session. EverTerm uses tmux on the workspace host and displays output in the integrated terminal, with familiar selection, copy, and scrollback.

## Get started

1. Download the VSIX from [GitHub Releases](https://github.com/yairkl/everterm/releases) and choose **Extensions: Install from VSIX…** in the VS Code window where you work. For Remote SSH, install it on the SSH host from the Extensions view.
2. Run **EverTerm: Set Up Dependencies** to check for Python 3 and tmux on the workspace host and install missing tools.
3. Open a folder or workspace and run **EverTerm: New Terminal**. To use it for every new terminal, run **Terminal: Select Default Profile** and choose **EverTerm**.

The extension runs on the workspace host. The main workflow was tested with VS Code 1.147.0 and a Linux Remote SSH host, including real Microsoft debugpy. EverTerm also runs on macOS workspace hosts, with more limited test coverage. For a Windows client, connect to a supported Unix host.

## Install dependencies

In a Remote SSH window, both options install on the SSH host.

- **Install for My User** downloads missing tools from conda-forge into EverTerm’s extension storage. It needs outbound HTTPS access to conda-forge and an executable user storage directory. It supports glibc Linux and macOS on x64 and ARM64 and requires no administrator access.
- **Install on This Host** runs the system package manager in a visible terminal. Linux package managers can prompt for `sudo`. On macOS, the option uses Homebrew when available.

EverTerm checks the tools after setup. User-local installs persist across extension upgrades. You can also point EverTerm at existing executables with the settings below.

## Recover and manage sessions

- Reopen the same workspace to restore surviving sessions, their history, and live output. Tabs restore in session creation order and report the pane’s current working directory. Managed splits restore together when both sessions are available.
- Open **Explorer → EverTerm Sessions** to see foreground processes and to focus, detach, rename, or terminate a session. A detached session keeps running. The terminal trash button ends an idle session and asks before ending one that may have work running.
- If a dropped connection leaves a client attached, EverTerm can recover the session after the old editor stops responding for at least 30 seconds. Sessions owned by a responsive window stay there. For sessions without ownership information, use **Move Session Here** and confirm; the shell and its processes keep running.
- Run **EverTerm: Manage Host Sessions** to find a session from another workspace, inspect its command and directory, or pin it. **Clean Up Detached Sessions** lets you select unpinned detached sessions and confirm termination.
- The status bar shows the foreground process for the active EverTerm terminal. Click it to open EverTerm Sessions.
- Run **EverTerm: Split Active Terminal** to open a separate session in the active shell’s current directory.

New terminals inherit the environment VS Code resolves for that terminal, including configured environment variables and extension contributions. tmux supplies its own terminal identifiers and capabilities. Reconnecting keeps the running shell’s exports and PATH changes.

Sessions live on the host. Restarting tmux or the host ends the running processes. History comes from tmux’s retained output and is also subject to the editor’s scrollback limit.

## Use EverTerm with AI agents

EverTerm registers an MCP server with supported versions of VS Code and Grok Build's IDE. Enable **EverTerm** in your agent's MCP tools to list and inspect sessions in the current workspace, read recent output, create or rename sessions, run commands, interrupt foreground processes, and terminate detached sessions. Python 3 and tmux must be available on the workspace host. Agent-created sessions use the extension host's environment and start in the first workspace folder. In VS Code, the server runs on the workspace host, including Remote SSH windows. In Grok Build, reload the window after installing dependencies or changing EverTerm's executable paths so the MCP registration picks them up. Remote SSH support for Grok Build's MCP integration has not been verified.

Commands create a separate session by default. To use an existing session, specify its ID; EverTerm refuses to send a command unless the shell appears idle. Stop a running foreground process explicitly before submitting another command. The stop tool sends SIGTERM by default and can send SIGINT or SIGKILL when requested; SIGKILL forcibly stops the foreground process group. Foreground process detection depends on host `ps` support; if it cannot identify the process group, the server refuses to signal it.

An attached session can be used, but a person typing at the same time, or text already typed at its prompt, can interfere with a submitted command. The idle check is an estimate and cannot distinguish every shell builtin waiting for input from a prompt. Use a separate session to avoid these collisions. Command submission is asynchronous: read the session output to check progress, and do not assume an exit status. Terminal output can contain sensitive information and is sent to the AI client when requested.

Command execution, process interruption, and session termination are marked as destructive MCP tools. Approvals are controlled by the AI client and its settings; these tool annotations do not guarantee a confirmation prompt.

## Debug Python in EverTerm

EverTerm sets up its debug terminal on the first **F5** launch of a Python debug configuration that uses the integrated terminal. Python 3 and tmux must be available on the workspace host. In your debugpy launch configuration, use:

```json
"console": "integratedTerminal"
```

Reopening an EverTerm debug terminal restores its launch name and debug icon. A custom EverTerm session name takes precedence. Close old debug terminals before pressing **F5** after changing the automation profile. A busy debug terminal won’t be reused. After a debug session ends, its terminal can be reused when the shell is idle. Set `everterm.autoDebugTerminals` to `false` to opt out and restore the previous workspace automation profile. **Restore Previous Automation Profile** also opts the workspace out. EverTerm preserves a custom automation profile unless you explicitly run **Enable Debug Terminals in Workspace**. Automatic setup writes the profile to workspace settings, which can contain paths specific to the host. A profile you set up separately in Remote Settings can still apply after a workspace opts out.

To configure a Linux SSH host for single-folder workspaces, run **EverTerm: Enable Debug Terminals on This Host** and merge the copied setting into **Remote Settings (JSON)**. Workspace overrides take precedence. For saved multi-root workspaces, use the workspace command. Debug and task terminals share the editor’s automation profile. Keeping a shell alive does not preserve a debugger connection.

## Settings

The automatic paths use EverTerm-managed tools when installed and otherwise fall back to `python3` and `tmux` on PATH. Set executable paths in User Settings for local workspaces or Remote Settings for the SSH host. Use a name available on that host’s PATH or an absolute path. EverTerm updates workspace automation profiles on the next integrated Python debug launch. If you installed a host profile manually, rerun **Enable Debug Terminals on This Host** after changing either path.

| Setting                          | Default | Effect                                                                                                                       |
| -------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `everterm.pythonPath`            | Auto    | Python 3 executable on the workspace host.                                                                                   |
| `everterm.tmuxPath`              | Auto    | tmux executable on the workspace host.                                                                                       |
| `everterm.autoDebugTerminals`    | `true`  | Set up EverTerm for integrated Python debugging on first launch.                                                             |
| `everterm.showForegroundProcess` | `true`  | Show the active EverTerm terminal’s foreground process in the status bar.                                                    |
| `everterm.autoRestore`           | `true`  | Reopen surviving sessions when the workspace opens.                                                                          |
| `everterm.historyLimit`          | `10000` | History rows retained by new interactive sessions, from 0 to 100,000.                                                        |
| `everterm.terminateOnClose`      | `true`  | End idle sessions on explicit tab close and ask about sessions with possible running work. Set to `false` to detach instead. |
| `everterm.bashShellIntegration`  | `true`  | Enable editor shell integration in new managed Bash shells.                                                                  |
| `everterm.zshShellIntegration`   | `true`  | Enable editor shell integration in new managed Zsh shells.                                                                   |
| `everterm.fishShellIntegration`  | `true`  | Enable editor shell integration in new managed Fish shells.                                                                  |

EverTerm starts Bash as an interactive non-login shell, which reads `~/.bashrc`. Shell integration uses the editor’s scripts and respects its global toggle. Bash reloads editor connection, Git askpass, and Python Debugger’s no-config terminal environment at the next prompt after reconnecting. Press Enter at an existing prompt before using those tools. Existing shells retain their startup configuration.

## Upgrade from earlier versions

Disable any preview installed under a previous extension ID. EverTerm can reopen sessions created by those versions. Move your preferences and custom keybindings to the `everterm.*` settings and command IDs. Reselect **EverTerm** as your default terminal profile. Recognized preview workspace debug profiles are refreshed on the next integrated Python debug launch.

## Privacy and attribution

EverTerm has no telemetry. History and session metadata stay on the workspace host. The terminal bridge includes code adapted from [Persisterm](https://github.com/MikeHolman/Persisterm), with its MIT license included in the package.

For development, install Node.js 22, Python 3, tmux, and Vim, then run `npm ci` and `npm test`. See the [release guide](https://github.com/yairkl/everterm/blob/master/RELEASING.md) for the hooks, CI checks, and packaging workflow.

On Linux with VS Code, Xvfb, and `unzip` installed, run `bash test/workspace-restore/everterm-restore-regression.sh` to reproduce workspace reopening with staggered tmux client disconnects.

On Linux with Microsoft Python and Python Debugger installed, run `bash test/debug-profile/everterm-auto-debug.sh` to verify automatic F5 setup, legacy profile migration, custom profile preservation, and opt-out in an isolated VS Code instance.

Run `bash test/bash-startup/everterm-bash-startup.sh` to check Bash startup with shell integration enabled and disabled in an isolated VS Code instance.

Run `bash test/terminal-env/environment.sh` on Linux with Microsoft Python and Python Debugger installed to compare fresh terminal environments and verify that reconnect preserves PATH edits and exports.
