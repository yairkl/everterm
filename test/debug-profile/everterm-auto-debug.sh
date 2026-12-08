#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../.."
trial=$(mktemp -d /tmp/everterm-auto-debug.XXXXXX)
mkdir -p "$trial/workspace/.vscode" "$trial/sockets" "$trial/user/User" "$trial/ext"
echo "Fixture: $trial"
npm run package -- --out "$trial/everterm.vsix" >/dev/null
unzip -q "$trial/everterm.vsix" 'extension/*' -d "$trial"
sed -i "s@join(homedir(), \".vscode-native-tmux-v1\")@join(__dirname, 'test-locks')@" "$trial/extension/extension.js"
cp "test/debug-profile/everterm-auto-debug.cjs" "$trial/extension/test.cjs"
cp test/remote-ssh/debug_app.py "$trial/workspace/probe.py"
python_extensions=${EVERTERM_TEST_EXTENSION_DIR:-"$HOME/.vscode/extensions"}
cp -a "$python_extensions"/ms-python.debugpy-* "$python_extensions"/ms-python.python-* "$trial/ext"
echo '{"version":"0.2.0","configurations":[{"name":"Check F5","type":"debugpy","request":"launch","program":"${workspaceFolder}/probe.py","cwd":"${workspaceFolder}","python":"/usr/bin/python3","console":"integratedTerminal","args":["first"]}]}' > "$trial/workspace/.vscode/launch.json"
echo '{"security.workspace.trust.enabled":false,"workbench.startupEditor":"none","python.useEnvironmentsExtension":false,"terminal.integrated.env.linux":{"EVERTERM_DEBUG_ENV_PROBE":"configured"}}' > "$trial/user/User/settings.json"
export TMUX_TMPDIR="$trial/sockets" SHELL=/bin/bash
trap 'tmux -L vscode-native-tmux-v1 kill-server 2>/dev/null || true' EXIT
for phase in 1 2; do
  timeout 60s xvfb-run -a code --wait --no-sandbox --disable-gpu --user-data-dir "$trial/user" --extensions-dir "$trial/ext" --extensionDevelopmentPath="$trial/extension" --extensionTestsPath="$trial/extension/test.cjs" "$trial/workspace" >"$trial/run-$phase.log" 2>&1 || { cat "$trial/run-$phase.log"; cat "$trial/extension/result"; exit 1; }
done
cat "$trial/extension/result"
grep -q '^PASS opt-out$' "$trial/extension/result"
grep -q "^PASS restored debug name, icon, and pane PID$" "$trial/extension/result"
