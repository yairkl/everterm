const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");

const marker = "VSCODE_NATIVE_TMUX_SESSION";
const result = path.join(__dirname, "result");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function wait(check) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const value = check();
    if (value) return value;
    await sleep(100);
  }
  throw new Error("Timed out waiting for the terminal");
}

exports.run = async () => {
  try {
    const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
    if (vscode.env.remoteName === "ssh-remote") {
      for (let attempt = 0; attempt < 120; attempt++) {
        if ((await vscode.commands.getCommands()).includes("everterm.new"))
          break;
        await sleep(100);
      }
    } else {
      await vscode.extensions.getExtension("ms-python.debugpy").activate();
      await vscode.extensions.getExtension("yairkl.everterm").activate();
    }
    const baseline = path.join(folder, "environment-before.json");
    const sample = async (terminal, name) => {
      const destination = path.join(folder, name);
      await terminal.processId;
      await sleep(750);
      terminal.sendText(
        "/usr/bin/python3 " +
          JSON.stringify(path.join(folder, "env-probe.py")) +
          " " +
          JSON.stringify(destination) +
          "; :"
      );
      await wait(
        () => fs.existsSync(destination) && fs.statSync(destination).size
      );
      return JSON.parse(fs.readFileSync(destination, "utf8"));
    };
    const managed = () =>
      vscode.window.terminals.find(
        (terminal) => terminal.creationOptions.env?.[marker]
      );
    if (!fs.existsSync(baseline)) {
      await vscode.commands.executeCommand("everterm.new");
      const terminal = await wait(managed);
      const managedEnv = await sample(terminal, "managed.json");
      const normal = vscode.window.createTerminal({
        name: "Regular Bash",
        shellPath: "/bin/bash",
        cwd: folder,
      });
      normal.show();
      const nativeEnv = await sample(normal, "native.json");
      for (const key of Object.keys(nativeEnv).filter(
        (key) => key !== "shell_pid"
      )) {
        assert.equal(managedEnv[key], nativeEnv[key], key);
      }
      assert.equal(managedEnv.EVERTERM_TEST_ENV, hash("configured"));
      assert.equal(managedEnv.EVERTERM_TEST_REMOVED, undefined);
      const history = execFileSync(
        "tmux",
        [
          "-L",
          "vscode-native-tmux-v1",
          "display-message",
          "-p",
          "-t",
          terminal.creationOptions.env[marker] + ":",
          "#{history_limit}",
        ],
        { encoding: "utf8" }
      );
      assert.equal(history.trim(), "321");
      terminal.sendText(
        'export EVERTERM_TEST_EXPORTED=retained; export PATH=/preserved-bin:"$PATH"'
      );
      await sample(terminal, path.basename(baseline));
      fs.appendFileSync(
        result,
        "PASS fresh Bash environment, configured value and unset, and history limit\n"
      );
      return;
    }

    const terminal = await wait(managed);
    const before = JSON.parse(fs.readFileSync(baseline, "utf8"));
    const after = await sample(terminal, "environment-after.json");
    assert.equal(after.shell_pid, before.shell_pid);
    assert.equal(after.PATH, before.PATH);
    assert.equal(after.EVERTERM_TEST_ENV, hash("configured"));
    assert.equal(after.EVERTERM_TEST_EXPORTED, hash("retained"));
    fs.appendFileSync(
      result,
      "PASS restored original shell and retained PATH and exports\n"
    );
  } catch (error) {
    fs.appendFileSync(result, error.stack + "\n");
    throw error;
  }
};
