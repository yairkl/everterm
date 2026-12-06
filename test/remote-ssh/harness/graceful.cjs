const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const trial = path.dirname(__dirname),
  state = path.join(trial, "graceful.json"),
  marker = "VSCODE_NATIVE_TMUX_SESSION";
const rows = () =>
  execFileSync(
    "tmux",
    [
      "-L",
      "vscode-native-tmux-v1",
      "list-panes",
      "-a",
      "-F",
      "#{session_name} #{pane_pid} #{session_attached}",
    ],
    {
      encoding: "utf8",
      env: { ...process.env, TMUX_TMPDIR: path.join(trial, "sockets") },
    }
  );
async function wait(fn, label) {
  for (let i = 0; i < 90; i++) {
    try {
      const result = fn();
      if (result) return result;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw Error(label);
}
exports.run = async () => {
  try {
    assert.equal(vscode.env.remoteName, "ssh-remote");
    if (!fs.existsSync(state)) {
      await vscode.commands.executeCommand("nativeTmux.new");
      const terminal = await wait(
        () =>
          vscode.window.terminals.find((t) => t.creationOptions.env?.[marker]),
        "new remote tab"
      );
      const name = terminal.creationOptions.env[marker];
      const row = await wait(
        () =>
          rows()
            .split("\n")
            .find((line) => line.startsWith(name + " ") && line.endsWith(" 1")),
        "connected pane"
      );
      fs.writeFileSync(state, row);
      await vscode.commands.executeCommand("workbench.action.closeWindow");
      return;
    }
    const [name, pid] = fs.readFileSync(state, "utf8").split(" ");
    await wait(
      () =>
        vscode.window.terminals.find(
          (t) => t.creationOptions.env?.[marker] === name
        ),
      "auto restore did not reopen the remote tab"
    );
    await wait(
      () => rows().includes(name + " " + pid + " 1"),
      "original remote pane did not attach"
    );
    fs.appendFileSync(
      path.join(trial, "result"),
      "PASS normal remote workspace close/reopen automatically restored original shell PID\n"
    );
  } catch (e) {
    fs.appendFileSync(path.join(trial, "result"), e.stack + "\n");
    throw e;
  }
};
