# Remote SSH regression

The local VS Code UI harness uses an actual Remote SSH window, an isolated Linux sshd and VS Code Server, real tmux, and Microsoft debugpy. The SSH target is localhost so the harness can independently inspect pane and Python PIDs and compare them with the editor's state.

## Prepare the fixture

1. Make a disposable directory containing `harness/`, `workspace/` and `sockets/`. Copy the files from `harness/` here into that harness directory and `debug_app.py` into the workspace.
2. Start a localhost-only sshd with temporary keys, public-key authentication, SFTP, forwarding, and `AcceptEnv TMUX_TMPDIR`. Make an SSH alias with a pinned temporary host key and `SendEnv TMUX_TMPDIR`. Set `TMUX_TMPDIR` to the disposable `sockets/` directory before starting the editor.
3. Use separate VS Code user data and extensions directories. Install Microsoft's Remote SSH extension there. Configure the temporary SSH config and a disposable server install directory with `remote.SSH.configFile` and `remote.SSH.serverInstallPath`. Install EverTerm, Microsoft Python and Microsoft debugpy in the remote extension host. Use a disposable per-host extension state directory when running against the same local account.
4. Start the editor with `--extensionDevelopmentPath=/absolute/fixture/harness`, `--extensionTestsPath=/absolute/fixture/harness/reconnect.cjs` and `--folder-uri vscode-remote://ssh-remote+ALIAS/absolute/fixture/workspace`. The workspace should contain no previous test marker files.

## Run

- Start the recovery harness. As soon as it records `before.json`, terminate only the SSH transport for the disposable alias. The first editor test exits after writing the baseline.
- Reopen the same remote workspace with the same harness. If the old client is still attached, the test invokes **Move Session Here**; confirm the dialog in the test editor or script its response in the disposable copy only. It checks the original pane PID, old output visible in the editor, continued output, two independent Python debug sessions, and idle debug-terminal reuse.
- Run with `debug-controls.cjs` as the test path to verify source breakpoints, Continue, Restart and Stop. Remove the fixture's `breakpoint.debug-start` marker before rerunning.
- Read the fixture's `result` file for assertions. Stop the jobs and server on the disposable socket when done.

Automatic restore covers detached sessions and, after the ownership lease expires, sessions whose editor stopped responding. Sessions created by older versions without ownership information can still be moved after confirmation. A responsive window retains its sessions.

Use `graceful.cjs` in a fresh fixture workspace to test ordinary window closure separately. Run it twice with the same fixture. It records the attached pane and closes the first window normally, then asserts automatic restoration of the same pane PID on the next connection.
