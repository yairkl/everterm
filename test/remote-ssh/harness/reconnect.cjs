const vscode = require("vscode");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const trial = path.dirname(__dirname);
const socket = "vscode-native-tmux-v1";
const log = (text) =>
  fs.appendFileSync(path.join(trial, "result"), text + "\n");
const marker = "VSCODE_NATIVE_TMUX_SESSION";
const command = (...args) =>
  execFileSync("tmux", ["-L", socket, ...args], {
    encoding: "utf8",
    env: { ...process.env, TMUX_TMPDIR: path.join(trial, "sockets") },
  }).trim();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function wait(test, label, retries = 100) {
  let error;
  for (let i = 0; i < retries; i++) {
    try {
      const value = await test();
      if (value) return value;
    } catch (e) {
      error = e;
    }
    await pause(150);
  }
  throw new Error(label + (error ? " " + error.message : ""));
}
const tabs = () =>
  vscode.window.terminals.filter((t) => t.creationOptions.env?.[marker]);
const sessions = () =>
  command(
    "list-panes",
    "-a",
    "-F",
    "#{session_name} #{pane_pid} #{session_attached} #{@native_tmux_editor_pid}"
  );
const tickCount = (id) =>
  Math.max(
    0,
    ...Array.from(
      command("capture-pane", "-p", "-S", "-", "-t", id + ":").matchAll(
        /^ssh-tick-(\d+)$/gm
      ),
      (x) => Number(x[1])
    )
  );
async function debugCheck(folder) {
  const file = (id, type) =>
    path.join(folder.uri.fsPath, id + ".debug-" + type);
  const started = new Map();
  const terminated = new Set();
  const onStart = vscode.debug.onDidStartDebugSession((s) => {
    if (s.type === "debugpy") started.set(s.configuration.args?.[0], s);
  });
  const onEnd = vscode.debug.onDidTerminateDebugSession((s) =>
    terminated.add(s.id)
  );
  try {
    void vscode.commands.executeCommand("nativeTmux.enableDebug");
    await wait(
      () =>
        vscode.workspace
          .getConfiguration("terminal.integrated")
          .get("automationProfile.linux")
          ?.args?.[1]?.endsWith("automation-launcher.py"),
      "automation profile"
    );
    await pause(1800);
    async function start(id) {
      assert.equal(
        await vscode.debug.startDebugging(folder, {
          name: "Remote Python",
          type: "debugpy",
          request: "launch",
          program: path.join(folder.uri.fsPath, "debug_app.py"),
          cwd: folder.uri.fsPath,
          args: [id],
          python: "/usr/bin/python3",
          console: "integratedTerminal",
        }),
        true
      );
      await wait(
        () => fs.existsSync(file(id, "start")) && started.get(id),
        "debug " + id
      );
      const [pid, tmuxEnv] = fs
        .readFileSync(file(id, "start"), "utf8")
        .trimEnd()
        .split("\n");
      assert.match(tmuxEnv, /vscode-native-tmux-v1/);
      const tab = await wait(
        () =>
          vscode.window.terminals.find(
            (t) => t.name === started.get(id).configuration.consoleTitle
          ),
        "debug tab " + id
      );
      return {
        pid: Number(pid),
        shell: await tab.processId,
        session: started.get(id),
      };
    }
    const a = await start("one"),
      b = await start("two");
    assert.notEqual(a.shell, b.shell);
    process.kill(a.pid, 0);
    log(
      "PASS actual remote debugpy: two overlapping targets in separate tmux debug terminals"
    );
    fs.writeFileSync(file("one", "stop"), "");
    await wait(
      () => terminated.has(a.session.id),
      "first debug run termination"
    );
    const c = await start("three");
    assert.equal(c.shell, a.shell);
    process.kill(b.pid, 0);
    log(
      "PASS actual remote debugpy: idle terminal reused and second process still running"
    );
    for (const id of ["two", "three"]) fs.writeFileSync(file(id, "stop"), "");
  } finally {
    onStart.dispose();
    onEnd.dispose();
  }
}
exports.run = async () => {
  try {
    const folder = vscode.workspace.workspaceFolders[0];
    assert.equal(vscode.env.remoteName, "ssh-remote");
    assert.equal(folder.uri.scheme, "vscode-remote");
    await wait(
      async () =>
        (await vscode.commands.getCommands()).includes("nativeTmux.new"),
      "remote EverTerm command"
    );
    log("REMOTE window " + vscode.env.remoteName + " " + folder.uri.scheme);
    const before = path.join(trial, "before.json");
    if (!fs.existsSync(before)) {
      await vscode.commands.executeCommand("nativeTmux.new");
      const term = await wait(() => tabs()[0], "remote terminal");
      const id = term.creationOptions.env[marker];
      await wait(
        () =>
          sessions()
            .split("\n")
            .some((s) => s.startsWith(id + " ") && s.split(" ")[2] === "1"),
        "tmux bound"
      );
      await pause(500);
      term.sendText(
        'i=0; while true; do i=$((i+1)); printf "ssh-tick-%04d\\n" "$i"; sleep 0.35; done'
      );
      const tick = await wait(
        () => tickCount(id) >= 3 && tickCount(id),
        "running remote output"
      );
      const pid = Number(
        sessions()
          .split("\n")
          .find((s) => s.startsWith(id + " "))
          .split(" ")[1]
      );
      fs.writeFileSync(before, JSON.stringify({ id, pid, tick }));
      log("PASS first remote shell, ready for forced SSH transport loss");
      await pause(3000);
      return;
    }
    const { id, pid, tick } = JSON.parse(fs.readFileSync(before));
    if (!tabs().some((t) => t.creationOptions.env[marker] === id)) {
      await vscode.commands.executeCommand("nativeTmux.takeOver", { name: id });
    }
    const restored = await wait(
      () => tabs().find((t) => t.creationOptions.env[marker] === id),
      "restore existing remote shell"
    );
    restored.show();
    const rendered = await wait(async () => {
      await vscode.commands.executeCommand(
        "workbench.action.terminal.selectAll"
      );
      await vscode.commands.executeCommand(
        "workbench.action.terminal.copySelection"
      );
      const text = await vscode.env.clipboard.readText();
      assert.match(
        text,
        new RegExp("ssh-tick-" + String(tick).padStart(4, "0"))
      );
      return text;
    }, "editor clipboard contains pre-disconnect output");
    log(
      "PASS visible terminal replay contains old history and " +
        rendered.split("\n").length +
        " lines"
    );
    await wait(
      () =>
        sessions()
          .split("\n")
          .some((s) => s.startsWith(id + " " + pid + " 1")),
      "same attached pane PID"
    );
    const observed = await wait(
      () => tickCount(id) > tick + 4 && tickCount(id),
      "continued remote output"
    );
    log(
      "PASS actual SSH reconnect: same session and pane PID, output progressed from " +
        tick +
        " to " +
        observed
    );
    const newTick = await wait(
      () => tickCount(id) > observed && tickCount(id),
      "live output after reconnect"
    );
    log("PASS continued output after attachment " + newTick);
    await debugCheck(folder);
  } catch (e) {
    log(e.stack);
    throw e;
  }
};
