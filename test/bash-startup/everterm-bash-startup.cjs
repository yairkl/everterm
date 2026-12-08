const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const output = path.join(__dirname, "result");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
exports.run = async () => {
  try {
    await vscode.extensions.getExtension("yairkl.everterm").activate();
    for (const enabled of [true, false]) {
      await vscode.workspace
        .getConfiguration("everterm")
        .update(
          "bashShellIntegration",
          enabled,
          vscode.ConfigurationTarget.Workspace
        );
      await vscode.commands.executeCommand("everterm.new");
      await sleep(900);
      const terminal = vscode.window.activeTerminal;
      assert.ok(terminal);
      const probe = path.join(
        vscode.workspace.workspaceFolders[0].uri.fsPath,
        `result-${enabled}`
      );
      terminal.sendText(
        `printf '%s:%s:%s\\n' "${"$"}{TEST_BASHRC:-missing}" "${"$"}{TEST_LOGIN:-missing}" "${"$"}{VSCODE_SHELL_INTEGRATION:-none}" > '${probe}'`
      );
      for (let tries = 0; tries < 60 && !fs.existsSync(probe); tries++)
        await sleep(100);
      assert.equal(
        fs.readFileSync(probe, "utf8").trim(),
        `loaded-1:missing:${enabled ? "1" : "none"}`
      );
      fs.appendFileSync(
        output,
        `PASS Bash startup with shell integration ${enabled}\n`
      );
    }
  } catch (e) {
    fs.appendFileSync(output, e.stack + "\n");
    throw e;
  }
};
