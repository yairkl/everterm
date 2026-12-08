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
async function terminalTabText() {
  const port = Number(
    fs
      .readFileSync(path.join(__dirname, "../user/DevToolsActivePort"), "utf8")
      .split("\n")[0]
  );
  assert.ok(port, "local renderer test endpoint");
  const targets = await (
    await fetch("http://127.0.0.1:" + port + "/json/list")
  ).json();
  const renderer = targets.find(({ url }) => url.includes("workbench.html"));
  assert.ok(renderer, "VS Code renderer");
  const socket = new WebSocket(renderer.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      socket.addEventListener("error", reject, { once: true });
      socket.addEventListener(
        "open",
        () =>
          socket.send(
            JSON.stringify({
              id: 1,
              method: "Runtime.evaluate",
              params: {
                expression:
                  "Array.from(document.querySelectorAll('.terminal-tabs-entry'), t => t.textContent)",
                returnByValue: true,
              },
            })
          ),
        { once: true }
      );
      socket.addEventListener("message", ({ data }) => {
        const reply = JSON.parse(data);
        if (reply.id === 1) resolve(reply.result?.result?.value);
      });
    });
  } finally {
    socket.close();
  }
}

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
      const cwd = path.join(
        vscode.workspace.workspaceFolders[0].uri.fsPath,
        "subdir with spaces;more"
      );
      fs.mkdirSync(cwd);
      const first = vscode.window.terminals.find(
        (t) => t.creationOptions.env?.[marker] === tabs()[0]
      );
      first.sendText("cd -- " + "'" + cwd + "'");
      for (
        let attempt = 0;
        attempt < 30 && first.shellIntegration?.cwd?.fsPath !== cwd;
        attempt++
      )
        await pause(100);
      assert.equal(first.shellIntegration?.cwd?.fsPath, cwd);
      fs.writeFileSync(
        result,
        JSON.stringify({ tabs: tabs(), rows: rows(), cwd }) + "\n"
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
    assert.deepEqual(tabs(), baseline.tabs);
    assert.deepEqual(rows(), baseline.rows);
    const tabText = await terminalTabText();
    assert.ok(
      tabText?.some((text) => text.includes(path.basename(baseline.cwd))),
      "restored tab shows cwd before receiving input: " +
        JSON.stringify(tabText)
    );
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
      "PASS same terminal order, IDs, and pane PIDs and restored directory hint\n"
    );
  } catch (error) {
    fs.appendFileSync(result, error.stack + "\n");
    throw error;
  }
};
