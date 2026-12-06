const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const trial = path.dirname(__dirname);
const log = (s) => fs.appendFileSync(path.join(trial, "result"), s + "\n");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function wait(fn, label) {
  let error;
  for (let i = 0; i < 130; i++) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) {
      error = e;
    }
    await pause(125);
  }
  throw new Error(label + (error ? " " + error.message : ""));
}
function running(pid) {
  try {
    return !/\) Z /.test(fs.readFileSync("/proc/" + pid + "/stat", "utf8"));
  } catch {
    return false;
  }
}
exports.run = async () => {
  let bp;
  const started = new Map();
  const ended = new Set();
  const startEvent = vscode.debug.onDidStartDebugSession((session) =>
    started.set(session.id, session)
  );
  const endEvent = vscode.debug.onDidTerminateDebugSession((session) =>
    ended.add(session.id)
  );
  try {
    const folder = vscode.workspace.workspaceFolders[0];
    assert.equal(vscode.env.remoteName, "ssh-remote");
    const program = vscode.Uri.joinPath(folder.uri, "debug_app.py");
    const file = path.join(folder.uri.fsPath, "breakpoint.debug-start");
    await wait(
      async () =>
        (await vscode.commands.getCommands()).includes(
          "nativeTmux.enableDebug"
        ),
      "remote command"
    );
    void vscode.commands.executeCommand("nativeTmux.enableDebug");
    await wait(
      () =>
        vscode.workspace
          .getConfiguration("terminal.integrated")
          .get("automationProfile.linux")
          ?.args?.[1]?.endsWith("automation-launcher.py"),
      "debug settings"
    );
    await pause(1500);
    await wait(
      () =>
        !/\/env$/.test(
          vscode.workspace
            .getConfiguration("terminal.integrated")
            .get("automationProfile.linux")?.args?.[5] || "/env"
        ),
      "underlying shell verified"
    );
    log("PASS repeated enable repaired invalid underlying shell");
    bp = new vscode.SourceBreakpoint(
      new vscode.Location(program, new vscode.Position(5, 0))
    );
    vscode.debug.addBreakpoints([bp]);
    assert.equal(
      await vscode.debug.startDebugging(folder, {
        name: "SSH breakpoint and restart",
        type: "debugpy",
        request: "launch",
        program: program.fsPath,
        cwd: folder.uri.fsPath,
        args: ["breakpoint"],
        python: "/usr/bin/python3",
        console: "integratedTerminal",
      }),
      true
    );
    const first = await wait(
      () =>
        [...started.values()].find(
          (s) => s.name === "SSH breakpoint and restart"
        ),
      "first debug session"
    );
    await wait(
      () => vscode.debug.activeStackItem?.session?.id === first.id,
      "first breakpoint"
    );
    assert.equal(fs.existsSync(file), false);
    log(
      "PASS actual remote debugpy stopped at source breakpoint before executing the line"
    );
    vscode.debug.removeBreakpoints([bp]);
    bp = undefined;
    await vscode.commands.executeCommand("workbench.action.debug.continue");
    const initial = await wait(
      () => fs.existsSync(file) && fs.readFileSync(file, "utf8").trim(),
      "program after continue"
    );
    const pid = Number(initial.split("\n")[0]);
    assert.match(initial, /vscode-native-tmux-v1/);
    assert.ok(running(pid));
    await vscode.commands.executeCommand("workbench.action.debug.restart");
    const nextPid = await wait(() => {
      if (!fs.existsSync(file)) return false;
      const value = Number(fs.readFileSync(file, "utf8").split("\n")[0]);
      return value && value !== pid && running(value) && value;
    }, "new Python PID after Restart");
    await wait(() => !running(pid), "old debug target stops on Restart");
    log("PASS actual remote debugpy Restart replaced target PID inside tmux");
    const active = await wait(
      () => vscode.debug.activeDebugSession,
      "active session after restart"
    );
    await vscode.debug.stopDebugging(active);
    await wait(
      () => ended.has(active.id) && !running(nextPid),
      "Stop terminates restarted target"
    );
    log("PASS actual remote debugpy Stop terminates the debug target");
  } catch (e) {
    log(e.stack);
    throw e;
  } finally {
    if (bp) vscode.debug.removeBreakpoints([bp]);
    startEvent.dispose();
    endEvent.dispose();
  }
};
