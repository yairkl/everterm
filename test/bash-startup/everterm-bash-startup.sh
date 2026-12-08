#!/usr/bin/env bash
#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../.."
trial=$(mktemp -d /tmp/everterm-bash-startup.XXXXXX)
mkdir -p "$trial/workspace" "$trial/sockets" "$trial/user/User"
echo "Fixture: $trial"
npm run package -- --out "$trial/everterm.vsix" >/dev/null
unzip -q "$trial/everterm.vsix" 'extension/*' -d "$trial"
sed -i "s@join(homedir(), \".vscode-native-tmux-v1\")@join(__dirname, 'test-locks')@" "$trial/extension/extension.js"
cp test/bash-startup/everterm-bash-startup.cjs "$trial/extension/test.cjs"
export TMUX_TMPDIR="$trial/sockets" SHELL=/bin/bash
echo '{"security.workspace.trust.enabled":false,"terminal.integrated.defaultProfile.linux":"EverTerm","workbench.startupEditor":"none"}' > "$trial/user/User/settings.json"
trap 'tmux -L vscode-native-tmux-v1 kill-server 2>/dev/null || true' EXIT
mkdir "$trial/shell-home"
printf '%s\n' 'export TEST_BASHRC=loaded-$((${TEST_BASHRC#loaded-}+1))' > "$trial/shell-home/.bashrc"
printf '%s\n' 'export TEST_LOGIN=loaded' > "$trial/shell-home/.bash_profile"
node -e 'const fs = require("node:fs"); const [settings, shellHome] = process.argv.slice(1); const config = JSON.parse(fs.readFileSync(settings)); config["terminal.integrated.env.linux"] = { HOME: shellHome }; fs.writeFileSync(settings, JSON.stringify(config));' "$trial/user/User/settings.json" "$trial/shell-home"
timeout 35s xvfb-run -a code --wait --no-sandbox --disable-gpu --user-data-dir "$trial/user" --extensions-dir "$trial/ext" --extensionDevelopmentPath="$trial/extension" --extensionTestsPath="$trial/extension/test.cjs" "$trial/workspace" >"$trial/run.log" 2>&1 || { cat "$trial/run.log"; cat "$trial/extension/result"; exit 1; }
cat "$trial/extension/result"
grep -q "^PASS " "$trial/extension/result"
