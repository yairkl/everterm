#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../.."
trial=$(mktemp -d /tmp/everterm-environment.XXXXXX)
mkdir -p "$trial/workspace" "$trial/sockets" "$trial/user/User" "$trial/ext"
echo "Fixture: $trial"
npm run package -- --out "$trial/everterm.vsix" >/dev/null
unzip -q "$trial/everterm.vsix" 'extension/*' -d "$trial"
sed -i "s@join(homedir(), \".vscode-native-tmux-v1\")@join(__dirname, 'test-locks')@" "$trial/extension/extension.js"
cp test/terminal-env/environment.cjs "$trial/extension/test.cjs"
cp test/terminal-env/env-probe.py "$trial/workspace/"
python_extensions=${EVERTERM_TEST_EXTENSION_DIR:-"$HOME/.vscode/extensions"}
cp -a "$python_extensions"/ms-python.debugpy-* "$python_extensions"/ms-python.python-* "$trial/ext"
echo '{"security.workspace.trust.enabled":false,"workbench.startupEditor":"none","everterm.historyLimit":321,"terminal.integrated.env.linux":{"EVERTERM_TEST_ENV":"configured","EVERTERM_TEST_REMOVED":null}}' > "$trial/user/User/settings.json"
export TMUX_TMPDIR="$trial/sockets" SHELL=/bin/bash EVERTERM_TEST_REMOVED=old
trap 'tmux -L vscode-native-tmux-v1 kill-server 2>/dev/null || true' EXIT
for phase in 1 2; do
  timeout 45s xvfb-run -a code --wait --no-sandbox --disable-gpu --user-data-dir "$trial/user" --extensions-dir "$trial/ext" --extensionDevelopmentPath="$trial/extension" --extensionTestsPath="$trial/extension/test.cjs" "$trial/workspace" >"$trial/phase-$phase.log" 2>&1 || { cat "$trial/phase-$phase.log"; cat "$trial/extension/result"; exit 1; }
done
cat "$trial/extension/result"
grep -q '^PASS restored' "$trial/extension/result"
