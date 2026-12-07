const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const result = path.join(__dirname, "result");
const marker = "VSCODE_NATIVE_TMUX_SESSION";
const tabs = () =>
  vscode.window.terminals
    .map((t) => t.creationOptions.env?.[marker])
    .filter(Boolean);
const rows = () =>
  execFileSync(
    "tmux",
    [
      "-L",
      "vscode-native-tmux-v1",
      "list-panes",
      "-a",
      "-F",
      "#{session_name} #{pane_pid}",
    ],
    { encoding: "utf8" }
  )
    .trim()
    .split("\n")
    .sort();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
exports.run = async () => {
  try {
    await vscode.extensions.getExtension("yairkl.everterm").activate();
    if (!fs.existsSync(result)) {
      if (tabs().length === 0)
        await vscode.commands.executeCommand("workbench.action.terminal.new");
      for (let i = tabs().length; i < 3; i++)
        await vscode.commands.executeCommand("everterm.new");
      await pause(1600);
      assert.equal(tabs().length, 3);
      fs.writeFileSync(
        result,
        JSON.stringify({ tabs: tabs(), rows: rows() }) + "\n"
      );
      return;
    }
    const baseline = JSON.parse(fs.readFileSync(result, "utf8").split("\n")[0]);
    // Let the same startup action run while the previous terminal is releasing its client.
    baseline.tabs.forEach((name, index) =>
      setTimeout(
        () => {
          execFileSync("tmux", [
            "-L",
            "vscode-native-tmux-v1",
            "detach-client",
            "-s",
            name,
          ]);
        },
        index ? 1000 : 2700
      )
    );
    await vscode.commands.executeCommand("workbench.action.terminal.focus");
    await pause(8500);
    assert.deepEqual({ tabs: tabs(), rows: rows() }, baseline);
    await vscode.commands.executeCommand("workbench.action.terminal.new");
    await pause(1000);
    assert.deepEqual(tabs().slice(0, 3), baseline.tabs);
    assert.equal(
      tabs().length,
      4,
      "an explicit new terminal still creates a session"
    );
    fs.appendFileSync(
      result,
      "PASS same terminal order, IDs and pane PIDs after reopening\n"
    );
  } catch (error) {
    fs.appendFileSync(result, error.stack + "\n");
    throw error;
  }
};
