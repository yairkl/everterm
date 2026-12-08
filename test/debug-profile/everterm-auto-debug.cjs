const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const result = path.join(__dirname, "result");
const key = "automationProfile.linux";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function wait(check, label) {
  for (let i = 0; i < 120; i++) {
    const value = check();
    if (value) return value;
    await sleep(100);
  }
  throw Error(label);
}
exports.run = async () => {
  try {
    const folder = vscode.workspace.workspaceFolders[0];
    const config = () =>
      vscode.workspace.getConfiguration("terminal.integrated");
    const current = () => config().inspect(key).workspaceValue;
    const set = (value) =>
      config().update(key, value, vscode.ConfigurationTarget.Workspace);
    const launch = {
      name: "Check F5",
      type: "debugpy",
      request: "launch",
      program: path.join(folder.uri.fsPath, "probe.py"),
      cwd: folder.uri.fsPath,
      python: "/usr/bin/python3",
      console: "integratedTerminal",
    };
    const run = async (id, expectedTmux, f5 = false) => {
      if (f5)
        await vscode.commands.executeCommand("workbench.action.debug.start");
      else
        assert.ok(
          await vscode.debug.startDebugging(folder, { ...launch, args: [id] })
        );
      const filename = path.join(folder.uri.fsPath, id + ".debug-start");
      await wait(
        () => fs.existsSync(filename),
        "debug program did not start for " + id
      );
      const [, tmux, pane, configured] = fs
        .readFileSync(filename, "utf8")
        .split("\n");
      assert.equal(
        configured,
        "configured",
        "debug target got the configured terminal environment"
      );
      assert.equal(
        Boolean(tmux),
        expectedTmux,
        id + " tmux environment " + tmux
      );
      fs.writeFileSync(path.join(folder.uri.fsPath, id + ".debug-stop"), "");
      await wait(
        () => !vscode.debug.activeDebugSession,
        "debug run did not finish"
      );
      fs.appendFileSync(result, "PASS " + id + "\n");
      return pane;
    };
    assert.equal(current(), undefined);
    const first = await run("first", true, true);
    await sleep(600);
    assert.ok(first);
    assert.equal(await run("idle-reuse", true), first);
    const generated = current();
    assert.ok(generated?.args[1].endsWith("automation-launcher.py"));

    await set({
      ...generated,
      args: generated.args.map((arg, i) =>
        i === 1 ? "/obsolete/native-tmux/vendor/automation-launcher.py" : arg
      ),
    });
    await run("legacy", true);
    assert.deepEqual(current(), generated);

    const customized = { path: "/bin/bash", args: ["--norc"] };
    await set(customized);
    await sleep(2600);
    await run("custom", false);
    assert.deepEqual(current(), customized);

    await set(generated);
    await vscode.workspace
      .getConfiguration("everterm")
      .update(
        "autoDebugTerminals",
        false,
        vscode.ConfigurationTarget.Workspace
      );
    await run("opt-out", false);
    assert.equal(current(), undefined);
  } catch (error) {
    fs.appendFileSync(result, error.stack + "\n");
    throw error;
  }
};
