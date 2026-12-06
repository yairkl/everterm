# EverTerm

**Persistent terminals for VS Code and Remote SSH.** Start a shell, close the editor, and come back to the same running session. EverTerm uses tmux on the workspace host and displays output in the integrated terminal, with familiar selection, copy, and scrollback.

## Get started

1. Download the VSIX from [GitHub Releases](https://github.com/yairkl/everterm/releases) and choose **Extensions: Install from VSIX…** in the VS Code window where you work. For Remote SSH, install it on the SSH host from the Extensions view.
2. Make sure the workspace host has `tmux` and Python 3 available. Check with `tmux -V` and `python3 --version`.
3. Open a folder or workspace and run **EverTerm: New Terminal**. To use it for every new terminal, run **Terminal: Select Default Profile** and choose **EverTerm**.

The extension runs on the workspace host. The main workflow was tested with VS Code 1.147.0 and a Linux Remote SSH host, including real Microsoft debugpy. EverTerm also runs on macOS workspace hosts, with more limited test coverage. For a Windows client, connect to a supported Unix host.

## Recover and manage sessions

- Reopen the same workspace to restore surviving sessions, their history, and live output. Managed splits restore together when both sessions are available.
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

The settings keep their original `nativeTmux` prefix for compatibility.

| Setting                           | Default | Effect                                                                                                                       |
| --------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `nativeTmux.autoRestore`          | `true`  | Reopen surviving sessions when the workspace opens.                                                                          |
| `nativeTmux.historyLimit`         | `10000` | History rows retained by new interactive sessions, from 0 to 100,000.                                                        |
| `nativeTmux.terminateOnClose`     | `true`  | End idle sessions on explicit tab close and ask about sessions with possible running work. Set to `false` to detach instead. |
| `nativeTmux.bashShellIntegration` | `true`  | Enable editor shell integration in new managed Bash shells.                                                                  |
| `nativeTmux.zshShellIntegration`  | `true`  | Enable editor shell integration in new managed Zsh shells.                                                                   |
| `nativeTmux.fishShellIntegration` | `true`  | Enable editor shell integration in new managed Fish shells.                                                                  |

Shell integration uses the editor’s scripts and respects its global toggle. Bash reloads editor connection and Git askpass variables at the next prompt after reconnecting. Press Enter at an existing prompt before using those tools. Existing shells retain their startup configuration.

## Upgrade from Native tmux Terminals

EverTerm has a new extension ID. In each environment where the preview is installed, disable the old extension before enabling EverTerm. Both versions use the same managed tmux socket and session storage. Existing sessions can be reopened, and the existing `nativeTmux.*` settings still apply. Reselect **EverTerm** as the default terminal profile if you previously selected **Native tmux**. Workspace and host debug profiles generated by recent previews use the same stable launcher path. If a profile still points to the old extension’s versioned folder, rerun its Enable command.

## Privacy and attribution

EverTerm has no telemetry. History and session metadata stay on the workspace host. The terminal bridge includes code adapted from [Persisterm](https://github.com/MikeHolman/Persisterm), with its MIT license included in the package.

For development, install Node.js 22, Python 3, tmux, and Vim, then run `npm ci` and `npm test`. See the [release guide](https://github.com/yairkl/everterm/blob/master/RELEASING.md) for the hooks, CI checks, and packaging workflow.
