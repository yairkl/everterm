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

- Reopen the same workspace to restore surviving sessions, their history, and live output. Tabs restore in session creation order. Managed splits restore together when both sessions are available.
- Open **Explorer → EverTerm Sessions** to focus, detach, rename, or terminate a session. A detached session keeps running. The terminal trash button ends an idle session and asks before ending one that may have work running.
- If a dropped connection leaves a stale client attached, select **Move Session Here** and confirm. This detaches the old client while leaving its processes running.
- Run **EverTerm: Manage Host Sessions** to find a session from another workspace, inspect its command and directory, or pin it. **Clean Up Detached Sessions** lets you select unpinned detached sessions and confirm termination.
- Run **EverTerm: Split Active Terminal** to open a separate session in the active shell’s current directory.

Sessions live on the host. Restarting tmux or the host ends the running processes. History comes from tmux’s retained output and is also subject to the editor’s scrollback limit.

## Debug Python in EverTerm

In a Remote SSH workspace, run **EverTerm: Enable Debug Terminals in Workspace**. In your debugpy launch configuration, use:

```json
"console": "integratedTerminal"
```

Close old debug terminals, then press **F5**. A busy debug terminal won’t be reused. After a debug session ends, its terminal can be reused when the shell is idle. **Restore Previous Automation Profile** removes the workspace integration.

To configure a Linux SSH host for single-folder workspaces, run **EverTerm: Enable Debug Terminals on This Host** and merge the copied setting into **Remote Settings (JSON)**. Workspace overrides take precedence. For saved multi-root workspaces, use the workspace command. Debug and task terminals share the editor’s automation profile. Keeping a shell alive does not preserve a debugger connection.

## Settings

The automatic paths use EverTerm-managed tools when installed and otherwise fall back to `python3` and `tmux` on PATH. Set executable paths in User Settings for local workspaces or Remote Settings for the SSH host. Use a name available on that host’s PATH or an absolute path. If you change either path, rerun the debug terminal setup command for any automation profiles you enabled.

| Setting                         | Default | Effect                                                                                                                       |
| ------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `everterm.pythonPath`           | Auto    | Python 3 executable on the workspace host.                                                                                   |
| `everterm.tmuxPath`             | Auto    | tmux executable on the workspace host.                                                                                       |
| `everterm.autoRestore`          | `true`  | Reopen surviving sessions when the workspace opens.                                                                          |
| `everterm.historyLimit`         | `10000` | History rows retained by new interactive sessions, from 0 to 100,000.                                                        |
| `everterm.terminateOnClose`     | `true`  | End idle sessions on explicit tab close and ask about sessions with possible running work. Set to `false` to detach instead. |
| `everterm.bashShellIntegration` | `true`  | Enable editor shell integration in new managed Bash shells.                                                                  |
| `everterm.zshShellIntegration`  | `true`  | Enable editor shell integration in new managed Zsh shells.                                                                   |
| `everterm.fishShellIntegration` | `true`  | Enable editor shell integration in new managed Fish shells.                                                                  |

Shell integration uses the editor’s scripts and respects its global toggle. Bash reloads editor connection and Git askpass variables at the next prompt after reconnecting. Press Enter at an existing prompt before using those tools. Existing shells retain their startup configuration.

## Upgrade from earlier versions

Disable any preview installed under a previous extension ID. EverTerm can reopen sessions created by those versions. Move your preferences and custom keybindings to the `everterm.*` settings and command IDs. Reselect **EverTerm** as your default terminal profile and rerun debug terminal setup if your automation profile points to a versioned extension folder.

## Privacy and attribution

EverTerm has no telemetry. History and session metadata stay on the workspace host. The terminal bridge includes code adapted from [Persisterm](https://github.com/MikeHolman/Persisterm), with its MIT license included in the package.

For development, install Node.js 22, Python 3, tmux, and Vim, then run `npm ci` and `npm test`. See the [release guide](https://github.com/yairkl/everterm/blob/master/RELEASING.md) for the hooks, CI checks, and packaging workflow.

On Linux with VS Code, Xvfb, and `unzip` installed, run `bash test/workspace-restore/everterm-restore-regression.sh` to reproduce workspace reopening with staggered tmux client disconnects.
