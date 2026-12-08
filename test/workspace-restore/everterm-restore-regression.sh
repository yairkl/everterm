#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../.."
trial=$(mktemp -d /tmp/everterm-restore.XXXXXX)
mkdir -p "$trial/workspace" "$trial/sockets" "$trial/user/User"
echo "Fixture: $trial"
npm run package -- --out "$trial/everterm.vsix" >/dev/null
unzip -q "$trial/everterm.vsix" 'extension/*' -d "$trial"
sed -i "s@join(homedir(), \".vscode-native-tmux-v1\")@join(__dirname, 'test-locks')@" "$trial/extension/extension.js"
cp test/workspace-restore/everterm-restore-regression.cjs "$trial/extension/test.cjs"
export TMUX_TMPDIR="$trial/sockets" SHELL=/bin/bash
echo '{"security.workspace.trust.enabled":false,"terminal.integrated.defaultProfile.linux":"EverTerm","workbench.startupEditor":"none","terminal.integrated.tabs.hideCondition":"never"}' > "$trial/user/User/settings.json"
trap 'tmux -L vscode-native-tmux-v1 kill-server 2>/dev/null || true' EXIT
for phase in 1 2; do
  if [ "$phase" = 2 ]; then
    while read -r name; do
      TERM=xterm script -q -c "tmux -L vscode-native-tmux-v1 attach -t =$name" /dev/null < <(sleep 20) >"$trial/held-client-$name" 2>&1 &
    done < <(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8").split("\n")[0]).tabs.join("\n")' "$trial/extension/result")
    sleep 0.4
  fi
  timeout 35s xvfb-run -a code --remote-debugging-port=0 --wait --no-sandbox --disable-gpu --user-data-dir "$trial/user" --extensions-dir "$trial/ext" --extensionDevelopmentPath="$trial/extension" --extensionTestsPath="$trial/extension/test.cjs" "$trial/workspace" >"$trial/phase-$phase.log" 2>&1 || { cat "$trial/phase-$phase.log"; cat "$trial/extension/result"; exit 1; }
done
cat "$trial/extension/result"
grep -q "^PASS " "$trial/extension/result"
