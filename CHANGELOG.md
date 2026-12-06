# Changelog

## 0.6.0

- Renamed Native tmux Terminals to EverTerm for Marketplace distribution.
- Preserved the existing session socket, storage, settings keys, and command IDs. See the migration steps in the README.
- Added Marketplace metadata, an extension icon, and installation, support, and release documentation.

## 0.5.9 and earlier previews

- Reopened remote tmux shells with retained history, live output, splits, and the last active managed tab.
- Added workspace and host session management, including labels, pinning, cleanup, and explicit transfer from another window.
- Added shell integration for Bash, Zsh, and Fish and editor connection refresh for Bash.
- Added opt-in debugpy terminal integration, isolated concurrent launches, and idle terminal reuse.
- Verified the main recovery and debug workflows against a real Linux SSH server with VS Code Remote SSH.
