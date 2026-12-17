# Changelog

## 0.7.11

- Preserved soft wraps when restoring full-screen terminal applications.

## 0.7.10

- Show the foreground process in EverTerm Sessions and in the status bar for the active managed terminal, including after reconnecting.

## 0.7.9

- Restored debug launch names and the debug icon when reattaching to existing Python debug terminals.

## 0.7.8

- Started fresh tmux panes with the editor-resolved environment, including terminal settings, extension contributions, and the configured locale.
- Preserved live shell exports and PATH changes on reattach and kept tab ordering when new panes start concurrently.

## 0.7.7

- Restored the terminal tab’s working-directory hint immediately on reconnect.

## 0.7.6

- Started Bash as an interactive non-login shell so it reads `~/.bashrc` with shell integration on or off.

## 0.7.5

- Refreshed Python Debugger’s no-config terminal environment in existing Bash sessions after reconnecting.

## 0.7.4

- Configured EverTerm automatically on the first integrated Python debug launch, with an opt-out and support for refreshing older workspace profiles.

## 0.7.3

- Preserved soft wraps in restored terminal output so long URLs and text stay intact when copied.

## 0.7.2

- Kept restored tabs in session creation order when old tmux clients detach at different times.
- Reused the first restored session when VS Code opens the default terminal during workspace startup.

## 0.7.1

- Added user-local dependency installation without sudo and host installation through the system package manager.

## 0.7.0

- Renamed settings and commands to use the `everterm` namespace.
- Added host-specific executable paths for Python 3 and tmux and a dependency setup command.

## 0.6.0

- Renamed the preview extension to EverTerm for Marketplace distribution.
- Preserved the existing session socket, storage, settings keys, and command IDs. See the migration steps in the README.
- Added Marketplace metadata, an extension icon, and installation, support, and release documentation.

## 0.5.9 and earlier previews

- Reopened remote tmux shells with retained history, live output, splits, and the last active managed tab.
- Added workspace and host session management, including labels, pinning, cleanup, and explicit transfer from another window.
- Added shell integration for Bash, Zsh, and Fish and editor connection refresh for Bash.
- Added opt-in debugpy terminal integration, isolated concurrent launches, and idle terminal reuse.
- Verified the main recovery and debug workflows against a real Linux SSH server with VS Code Remote SSH.
