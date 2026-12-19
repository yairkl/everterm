"use strict";

const vscode = require("vscode");
const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { promisify } = require("node:util");
const { existsSync } = require("node:fs");
const {
  access,
  mkdir,
  lstat,
  readFile,
  rename,
  rm,
  writeFile,
} = require("node:fs/promises");
const { homedir, hostname } = require("node:os");
const { basename, join } = require("node:path");
const { sessionService, workspacePrefix } = require("./sessions");
const { registerMcp } = require("./mcp/registration");
const { available, installCommand, resolvePython } = require("./runtime");
const {
  installedTool,
  installForUser,
  userInstallSupported,
} = require("./user-install");

const socket = "vscode-native-tmux-v1";
const marker = "VSCODE_NATIVE_TMUX_SESSION";
const execFileAsync = promisify(execFile);

async function atomicWrite(path, content) {
  const temporary = path + "." + randomUUID();
  try {
    await writeFile(temporary, content, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

let detachOnExit;

async function activate(context) {
  if (process.platform !== "linux" && process.platform !== "darwin") return;
  const folders = vscode.workspace.workspaceFolders;
  const workspace = vscode.workspace.workspaceFile ?? folders?.[0]?.uri;
  if (!workspace) return;

  const settings = () => vscode.workspace.getConfiguration("everterm");
  const setting = (key, fallback) => {
    const current = settings();
    const scopes = current.inspect(key);
    if (
      scopes?.workspaceFolderValue !== undefined ||
      scopes?.workspaceValue !== undefined ||
      scopes?.globalValue !== undefined
    )
      return current.get(key, fallback);
    // Read prior settings during upgrade without exposing a second namespace.
    return vscode.workspace
      .getConfiguration("nativeTmux")
      .get(key, current.get(key, fallback));
  };
  const toolsDir = join(context.globalStorageUri.fsPath, "tools");
  const configuredPath = (key) => settings().get(key, "").trim();
  const executable = (key, tool) => {
    const path = configuredPath(key);
    return path && path !== tool ? path : installedTool(toolsDir, tool);
  };
  const tmuxPath = () => executable("tmuxPath", "tmux");
  const pythonPath = () => executable("pythonPath", "python3");
  let bridgePython;
  const ensurePython = async () => {
    try {
      // Invoke the resolved interpreter directly so a PATH shim cannot
      // mutate the editor terminal environment before the bridge reads it.
      bridgePython = await resolvePython(pythonPath());
    } catch (cause) {
      throw Object.assign(
        new Error("Python 3 is unavailable. Check everterm.pythonPath.", {
          cause,
        }),
        { code: "EVERTERM_PYTHON" }
      );
    }
  };
  const prepareInteractiveTerminal = async () => {
    await ensurePython();
    // Let Python Debugger register its terminal environment before VS Code
    // snapshots it for a new tab, including tabs restoring old tmux shells.
    const debuggerExtension =
      vscode.extensions.getExtension("ms-python.debugpy");
    if (debuggerExtension && !debuggerExtension.isActive) {
      await debuggerExtension
        .activate()
        .catch((error) =>
          console.warn("EverTerm could not initialize Python Debugger", error)
        );
    }
  };
  const lockDir = join(homedir(), ".vscode-native-tmux-v1");
  const service = sessionService(
    workspace.toString(),
    socket,
    vscode.workspace.workspaceFile ? undefined : folders?.[0]?.uri.fsPath,
    tmuxPath
  );
  await mkdir(lockDir, { recursive: true, mode: 0o700 });
  const stat = await lstat(lockDir);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid() ||
    stat.mode & 0o077
  ) {
    throw new Error("EverTerm requires a private session lock directory.");
  }
  const mcpRegistration = registerMcp(
    vscode,
    () => {
      const bundled = context.asAbsolutePath("dist/everterm-mcp.js");
      return {
        command: process.execPath,
        args: [
          existsSync(bundled)
            ? bundled
            : context.asAbsolutePath("mcp/server.js"),
          workspace.toString(),
          workspace.fsPath,
          vscode.workspace.workspaceFile
            ? ""
            : (folders?.[0]?.uri.fsPath ?? ""),
          tmuxPath(),
          pythonPath(),
          context.extensionPath,
          lockDir,
          socket,
          folders?.[0]?.uri.fsPath ?? homedir(),
        ],
        env: { ELECTRON_RUN_AS_NODE: "1" },
        version: context.extension.packageJSON.version,
      };
    },
    "everterm-" + randomUUID().replaceAll("-", "")
  );
  if (mcpRegistration) context.subscriptions.push(mcpRegistration);

  const stableLauncher = join(lockDir, "automation-launcher.py");
  await atomicWrite(
    stableLauncher,
    [
      "import os, sys",
      "from pathlib import Path",
      'launcher = Path(__file__).with_name("launcher-path").read_text(encoding="utf-8")',
      "os.execv(sys.executable, [sys.executable, launcher, *sys.argv[1:]])",
      "",
    ].join("\n")
  );
  await atomicWrite(
    join(lockDir, "launcher-path"),
    context.asAbsolutePath("vendor/automation-launcher.py")
  );
  const isLauncher = (path) =>
    path === stableLauncher ||
    (typeof path === "string" &&
      path.endsWith("/vendor/automation-launcher.py"));

  const dependencies = [
    {
      tool: "python3",
      setting: "pythonPath",
      path: pythonPath,
      args: ["--version"],
    },
    { tool: "tmux", setting: "tmuxPath", path: tmuxPath, args: ["-V"] },
  ];
  const missingDependencies = async () => {
    const status = await Promise.all(
      dependencies.map(({ path, args }) => available(path(), args))
    );
    return dependencies.filter((_, index) => !status[index]);
  };
  const verifyDependencies = async () => {
    const missing = await missingDependencies();
    if (missing.length) {
      void vscode.window.showWarningMessage(
        "EverTerm still cannot run " +
          missing.map(({ tool }) => tool).join(" and ") +
          ". Check the setup output and executable settings."
      );
      return;
    }
    refresh();
    void vscode.window.showInformationMessage(
      "EverTerm dependencies are ready on this host."
    );
    if (setting("autoRestore", true)) void restore().catch(report);
  };
  let setupInProgress = false;
  const setupDependencies = async () => {
    if (setupInProgress) return;
    setupInProgress = true;
    try {
      const missing = await missingDependencies();
      if (!missing.length) {
        void vscode.window.showInformationMessage(
          "EverTerm found Python and tmux on this host."
        );
        return;
      }
      const broken = missing.find(({ setting, tool }) => {
        const path = configuredPath(setting);
        return path && path !== tool;
      });
      if (broken) {
        const action = await vscode.window.showWarningMessage(
          "EverTerm could not run the executable configured in everterm." +
            broken.setting +
            ".",
          "Open Settings"
        );
        if (action === "Open Settings") {
          await vscode.commands.executeCommand(
            "workbench.action.openSettings",
            "everterm." + broken.setting
          );
        }
        return;
      }
      const tools = missing.map(({ tool }) => tool);
      const command = await installCommand(tools);
      const choices = [];
      if (userInstallSupported)
        choices.push({
          label: "Install for My User",
          description:
            "Downloads packages from conda-forge into EverTerm storage. No sudo.",
        });
      if (command)
        choices.push({
          label: "Install on This Host",
          description: command,
        });
      if (!choices.length) {
        void vscode.window.showWarningMessage(
          "EverTerm has no installer for this host. Set the executable paths in EverTerm settings."
        );
        return;
      }
      const choice = await vscode.window.showQuickPick(choices, {
        title: "Install " + tools.join(" and ") + " on " + hostname(),
        placeHolder: "Choose who should have access to the installed tools",
      });
      if (choice?.label === "Install for My User") {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "EverTerm dependency setup",
          },
          (progress) =>
            installForUser(toolsDir, tools, (message) =>
              progress.report({ message })
            )
        );
        await verifyDependencies();
      } else if (choice?.label === "Install on This Host") {
        const terminal = vscode.window.createTerminal({
          name: "EverTerm Host Setup",
          shellPath: "/bin/sh",
          isTransient: true,
        });
        const status = await new Promise((resolve) => {
          const listener = vscode.window.onDidCloseTerminal((closed) => {
            if (closed !== terminal) return;
            listener.dispose();
            resolve(closed.exitStatus?.code);
          });
          terminal.show();
          terminal.sendText(command + "; exit $?", true);
        });
        if (status === 0) await verifyDependencies();
        else if (status !== undefined) {
          void vscode.window.showWarningMessage(
            "EverTerm host setup exited with code " + status + "."
          );
        }
      }
    } finally {
      setupInProgress = false;
    }
  };
  const terminalPids = new Map();
  const knownSessions = new Map();
  const shutdownPids = new Set();
  detachOnExit = () =>
    service.detachOwnedClients(
      new Set([...terminalPids.values(), ...shutdownPids])
    );
  const trackPid = async (terminal) => {
    const pid = await terminal.processId;
    if (pid && vscode.window.terminals.includes(terminal))
      terminalPids.set(terminal, pid);
  };
  const terminalFor = (session) => {
    const terminal = vscode.window.terminals.find(
      (terminal) =>
        terminal.creationOptions.env?.[marker] === session.name ||
        (session.attached &&
          terminalPids.has(terminal) &&
          (terminalPids.get(terminal) === session.editorPid ||
            session.clientAncestors?.includes(terminalPids.get(terminal))))
    );
    if (terminal) knownSessions.set(terminal, session.name);
    return terminal;
  };
  const label = ({ name, label, debugTitle }) =>
    label || debugTitle || "tmux " + name.slice(-8);
  const options = (name, displayName, startup) => ({
    name: label({ name, label: displayName }),
    shellPath: "/usr/bin/env",
    shellArgs: [
      bridgePython,
      context.asAbsolutePath("vendor/tmux-proxy.py"),
      name,
      "--socket",
      socket,
      "--lock",
      join(lockDir, name),
      "--reattach",
      "--tmux-path",
      tmuxPath(),
      ...(startup ? ["--create", JSON.stringify(startup)] : []),
    ],
    ...(startup && { cwd: startup.cwd }),
    env: { [marker]: name, TMUX: null, TMUX_PANE: null },
    isTransient: true,
  });
  const restoredOptions = (session) => ({
    ...options(session.name, label(session)),
    ...(session.debugTitle && { iconPath: new vscode.ThemeIcon("debug") }),
  });
  const shellStartup = async () => {
    const shell = process.env.SHELL;
    const kind = shell && basename(shell);
    if (!["bash", "zsh", "fish"].includes(kind)) return {};
    const fallback = kind === "bash" ? { shellArgs: [shell, "-i"] } : {};
    const enabled = setting(kind + "ShellIntegration", true);
    const editorEnabled = vscode.workspace
      .getConfiguration("terminal.integrated")
      .get("shellIntegration.enabled");
    if (!enabled || editorEnabled === false) return fallback;
    const directory = join(
      vscode.env.appRoot,
      "out/vs/workbench/contrib/terminal/common/scripts"
    );
    const quote = (value) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
    if (kind === "zsh") {
      const files = {
        env: ".zshenv",
        profile: ".zprofile",
        rc: ".zshrc",
        login: ".zlogin",
      };
      const entries = Object.entries(files);
      const sources = entries.map(([file]) =>
        join(directory, "shellIntegration-" + file + ".zsh")
      );
      try {
        await Promise.all(sources.map((script) => access(script)));
      } catch {
        return {};
      }
      const zdotdir = join(lockDir, "zsh");
      await mkdir(zdotdir, { recursive: true, mode: 0o700 });
      await Promise.all(
        entries.map(([file, filename], index) =>
          atomicWrite(
            join(zdotdir, filename),
            (file === "env"
              ? "unset VSCODE_PROFILE_INITIALIZED VSCODE_SHELL_INTEGRATION\n"
              : "") +
              "source " +
              quote(sources[index]) +
              "\n"
          )
        )
      );
      return {
        shellArgs: [shell, "-il"],
        shellEnvironment: {
          ZDOTDIR: zdotdir,
          USER_ZDOTDIR: process.env.ZDOTDIR || homedir(),
          VSCODE_INJECTION: "1",
          TERM_PROGRAM: "vscode",
        },
      };
    }
    if (kind === "fish") {
      const script = join(directory, "shellIntegration.fish");
      try {
        await access(script);
      } catch {
        return {};
      }
      return {
        shellArgs: [
          shell,
          "-il",
          "--init-command",
          "if not set -q VSCODE_SHELL_INTEGRATION; source '" +
            script.replace(/[\\']/g, "\\$&") +
            "'; end",
        ],
        shellEnvironment: { TERM_PROGRAM: "vscode" },
      };
    }
    const script = join(directory, "shellIntegration-bash.sh");
    try {
      await access(script);
    } catch {
      return fallback;
    }
    const rc = join(lockDir, "bashrc");
    await atomicWrite(
      rc,
      [
        "native_tmux_refresh_editor() {",
        '  if [[ -n "${NATIVE_TMUX_ENV_FILE:-}" && -r "$NATIVE_TMUX_ENV_FILE" ]]; then',
        '    source "$NATIVE_TMUX_ENV_FILE"',
        "  fi",
        "}",
        "VSCODE_INJECTION=1",
        "unset VSCODE_SHELL_LOGIN",
        "source " + quote(script),
        "PROMPT_COMMAND+=(native_tmux_refresh_editor)",
        "native_tmux_refresh_editor",
        "",
      ].join("\n")
    );
    return { shellArgs: [shell, "--rcfile", rc, "-i"] };
  };
  let latestLaunchOrder = 0;
  const newTerminalOptions = async (cwd, parent) => {
    const name =
      workspacePrefix(workspace.toString()) + randomUUID().replaceAll("-", "");
    const limit = setting("historyLimit", 10000);
    const order = (latestLaunchOrder = Math.max(
      Date.now(),
      latestLaunchOrder + 1
    ));
    return options(name, undefined, {
      cwd,
      parent,
      workspace: workspace.fsPath,
      order,
      historyLimit: Number.isInteger(limit)
        ? Math.max(0, Math.min(limit, 100000))
        : 10000,
      ...(await shellStartup()),
    });
  };
  const newOptions = async () => {
    await prepareInteractiveTerminal();
    const active = vscode.window.activeTextEditor?.document.uri;
    const folder =
      (active && vscode.workspace.getWorkspaceFolder(active)) ?? folders?.[0];
    return newTerminalOptions(folder?.uri.fsPath ?? homedir());
  };
  const activeSessionPath = join(
    lockDir,
    workspacePrefix(workspace.toString()) + "active"
  );
  let activeSessionWrite = Promise.resolve();
  let restoreInFlight;
  let startupRestore;
  const windowOwner = randomUUID().replaceAll("-", "");
  let lastHeartbeat = 0;
  let heartbeatInFlight = false;
  let leaseTimer;
  const lease = async (action, names) => {
    if (!names.length) return [];
    await ensurePython();
    const { stdout } = await execFileAsync(
      bridgePython,
      [
        context.asAbsolutePath("vendor/owner-lease.py"),
        lockDir,
        windowOwner,
        action,
        JSON.stringify(names),
        tmuxPath(),
        socket,
      ],
      { timeout: 10000 }
    );
    return JSON.parse(stdout);
  };
  const restore = (startup) => {
    if (restoreInFlight) return restoreInFlight;
    const opened = new Map();
    restoreInFlight = (async () => {
      const preferred = await readFile(activeSessionPath, "utf8").catch(
        () => undefined
      );
      const sessions = (await service.list()).sort(
        (a, b) =>
          (a.launchOrder || a.created) - (b.launchOrder || b.created) ||
          a.order - b.order
      );
      // Wait for old clients before inserting tabs so a slow client cannot
      // move a session behind tabs that happened to detach sooner.
      for (let attempt = 0; attempt < 10; attempt++) {
        if (
          !sessions.some((session) => session.attached && !terminalFor(session))
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 500));
        const latest = new Map(
          (await service.list()).map((session) => [session.name, session])
        );
        for (let index = sessions.length - 1; index >= 0; index--) {
          const current = latest.get(sessions[index].name);
          if (current) sessions[index] = current;
          else sessions.splice(index, 1);
        }
      }
      // Only recover sessions whose previous window stopped acknowledging
      // heartbeats. Sessions without a lease may belong to older clients.
      if (Date.now() - lastHeartbeat < 10000) {
        const candidates = sessions
          .filter((session) => session.attached && !terminalFor(session))
          .map((session) => session.name);
        const recovered = await lease("recover", candidates);
        if (recovered.length) {
          // A detached control client can take a moment to release its claim.
          await new Promise((resolve) => setTimeout(resolve, 300));
          const latest = new Map(
            (await service.list()).map((session) => [session.name, session])
          );
          for (let index = sessions.length - 1; index >= 0; index--) {
            const current = latest.get(sessions[index].name);
            if (current) sessions[index] = current;
            else sessions.splice(index, 1);
          }
        }
      }
      const detached = sessions
        .filter((session) => !session.attached && !terminalFor(session))
        .map((session) => session.name);
      const adopted = new Set(await lease("adopt", detached));
      for (let index = sessions.length - 1; index >= 0; index--) {
        const session = sessions[index];
        if (
          !session.attached &&
          !terminalFor(session) &&
          !adopted.has(session.name)
        )
          sessions.splice(index, 1);
      }
      const first = sessions.find(
        (session) => !session.attached && !terminalFor(session)
      );
      if (first) await prepareInteractiveTerminal();

      if (startup) startupRestore = undefined;
      if (startup?.claim && first) {
        // The editor can request a default profile to populate an empty
        // terminal panel while the workspace is opening. Give that request
        // the first surviving session and let the editor insert its tab.
        const terminal = await new Promise((resolve) => {
          const listener = vscode.window.onDidOpenTerminal((tab) => {
            if (tab.creationOptions.env?.[marker] !== first.name) return;
            clearTimeout(timeout);
            listener.dispose();
            resolve(tab);
          });
          const timeout = setTimeout(() => {
            listener.dispose();
            resolve(undefined);
          }, 5000);
          startup.claim(new vscode.TerminalProfile(restoredOptions(first)));
        });
        if (terminal) opened.set(first.name, terminal);
      } else {
        startup?.claim?.();
      }

      const byName = new Map(
        sessions.map((session) => [session.name, session])
      );
      const open = (session, visiting = new Set()) => {
        const existing = terminalFor(session) ?? opened.get(session.name);
        if (existing || session.attached || visiting.has(session.name))
          return existing;
        visiting.add(session.name);
        const parent = byName.get(session.parent);
        const parentTerminal = parent && open(parent, visiting);
        const terminal = vscode.window.createTerminal({
          ...restoredOptions(session),
          ...(parentTerminal && { location: { parentTerminal } }),
        });
        opened.set(session.name, terminal);
        return terminal;
      };
      for (const session of sessions) open(session);
      const wasActive = opened.get(preferred);
      if (!wasActive) return;
      const restoredTabs = [...opened.values()];
      await Promise.race([
        Promise.allSettled(restoredTabs.map((terminal) => terminal.processId)),
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
      const current = vscode.window.activeTerminal;
      if (
        vscode.window.terminals.includes(wasActive) &&
        (!current || restoredTabs.includes(current))
      )
        wasActive.show(true);
    })().finally(() => {
      if (startupRestore === startup) {
        startupRestore = undefined;
        startup?.claim?.();
      }
      restoreInFlight = undefined;
    });
    return restoreInFlight;
  };
  const heartbeat = async () => {
    if (heartbeatInFlight) return;
    heartbeatInFlight = true;
    try {
      // This command runs in the editor UI, so its acknowledgement stops
      // when the remote extension host loses its editor connection.
      await vscode.commands.executeCommand(
        "setContext",
        "everterm.connected",
        true
      );
      lastHeartbeat = Date.now();
      const [sessions, hostSessions] = await Promise.all([
        service.list(),
        service.list({ allWorkspaces: true }),
      ]);
      await lease(
        "renew",
        hostSessions
          .filter((session) => terminalFor(session))
          .map((session) => session.name)
      );
      if (
        setting("autoRestore", true) &&
        sessions.some((session) => !terminalFor(session))
      )
        void restore().catch(report);
    } catch (error) {
      console.warn("EverTerm could not renew session ownership", error);
    } finally {
      heartbeatInFlight = false;
    }
  };
  const report = async (error) => {
    if (error.code !== "ENOENT" && error.code !== "EVERTERM_PYTHON") {
      return vscode.window.showErrorMessage("EverTerm: " + error.message);
    }
    const message =
      error.code === "ENOENT"
        ? "The tmux executable could not be found. Check everterm.tmuxPath."
        : error.message;
    const action = await vscode.window.showErrorMessage(
      "EverTerm: " + message,
      "Set Up Dependencies"
    );
    if (action === "Set Up Dependencies") await setupDependencies();
  };
  const register = (id, handler) =>
    vscode.commands.registerCommand(id, async (...args) => {
      try {
        await handler(...args);
      } catch (error) {
        await report(error);
      }
    });

  const changed = new vscode.EventEmitter();
  const refresh = () => changed.fire(undefined);
  const state = (session) =>
    terminalFor(session) ? "Here" : session.attached ? "Elsewhere" : "Detached";
  const descriptions = {
    Here: "Open here",
    Elsewhere: "Attached elsewhere",
    Detached: "Detached",
  };
  let view;
  view = vscode.window.createTreeView("everterm.sessions", {
    treeDataProvider: {
      onDidChangeTreeData: changed.event,
      async getChildren() {
        try {
          const sessions = await service.list();
          view.message = sessions.length
            ? undefined
            : "No sessions for this workspace.";
          return sessions.sort((a, b) => b.created - a.created);
        } catch (error) {
          view.message = "Could not list sessions. " + error.message;
          return [];
        }
      },
      getTreeItem(session) {
        const location = state(session);
        const item = new vscode.TreeItem(label(session));
        item.id = session.name;
        item.description = [session.foreground, descriptions[location]]
          .filter(Boolean)
          .join(" · ");
        item.tooltip =
          descriptions[location] +
          (session.created
            ? " · Created " + new Date(session.created).toLocaleString()
            : "");
        item.contextValue = "everterm" + location;
        item.iconPath = new vscode.ThemeIcon(
          session.debugTitle ? "debug" : "terminal"
        );
        item.command =
          location === "Elsewhere"
            ? {
                command: "everterm.takeOver",
                title: "Move Session Here",
                arguments: [session],
              }
            : {
                command: "everterm.attach",
                title: "Open Session",
                arguments: [session],
              };
        return item;
      },
    },
  });
  const openDetached = async (session) => {
    const adopted = await lease("adopt", [session.name]);
    if (!adopted.length) {
      await vscode.window.showInformationMessage(
        "This session is no longer available to attach."
      );
      return;
    }
    vscode.window.createTerminal(restoredOptions(session)).show();
  };
  const moveHere = async (item) => {
    if (!item) return;
    const host = { allWorkspaces: true };
    const current = (await service.list(host)).find(
      (session) => session.name === item.name
    );
    if (!current) return;
    const local = terminalFor(current);
    if (local) {
      local.show();
      return;
    }
    await prepareInteractiveTerminal();
    if (current.attached) {
      const answer = await vscode.window.showWarningMessage(
        "Move " + label(current) + " into this window?",
        {
          modal: true,
          detail:
            "Other clients will detach. The shell and its running processes stay alive.",
        },
        "Move Session Here"
      );
      if (answer !== "Move Session Here") return;
      const moved = await lease("move", [current.name]);
      if (!moved.length) return;
      // Give the old bridge time to release its local attachment lock.
      for (let attempt = 0; attempt < 15; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        const remaining = (await service.list(host)).find(
          (session) => session.name === current.name
        );
        if (!remaining || remaining.attached) continue;
        vscode.window.createTerminal(restoredOptions(remaining)).show();
        refresh();
        return;
      }
      await vscode.window.showWarningMessage(
        "The session is still attached. Try again from the Sessions view."
      );
      return;
    }
    await openDetached(current);
  };
  const manageHost = async () => {
    const sessions = await service.list({ allWorkspaces: true });
    sessions.sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.created - a.created
    );
    const entries = await Promise.all(
      sessions.map(async (session) => {
        let details;
        try {
          details = await service.paneDetails(session.name);
        } catch {
          /* pane may have exited */
        }
        return {
          session,
          label: label(session),
          description: [
            session.pinned ? "Pinned" : undefined,
            descriptions[state(session)],
            session.workspace ?? "Unknown workspace",
          ]
            .filter(Boolean)
            .join(" · "),
          detail: [
            details?.command,
            details?.cwd,
            session.lastAttached &&
              "Last attached " +
                new Date(session.lastAttached).toLocaleString(),
          ]
            .filter(Boolean)
            .join(" · "),
        };
      })
    );
    if (!entries.length) {
      await vscode.window.showInformationMessage(
        "No managed tmux sessions on this host."
      );
      return;
    }
    const entry = await vscode.window.showQuickPick(entries, {
      placeHolder: "Choose a managed session on this host",
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!entry) return;
    const { session } = entry;
    const localTab = terminalFor(session);
    const actions = [session.pinned ? "Unpin Session" : "Pin Session"];
    if (localTab) actions.unshift("Focus Terminal");
    else if (!session.attached)
      actions.unshift("Open Session", "Terminate Session");
    else actions.unshift("Move Session Here");
    const action = await vscode.window.showQuickPick(actions, {
      placeHolder: entry.label,
    });
    if (action === "Pin Session" || action === "Unpin Session") {
      await service.setPinned(session.name, action === "Pin Session");
      refresh();
    }
    if (action === "Move Session Here") await moveHere(session);
    if (action === "Focus Terminal") localTab.show();
    if (action === "Open Session") {
      await prepareInteractiveTerminal();
      const current = (await service.list({ allWorkspaces: true })).find(
        (item) => item.name === session.name
      );
      if (current?.attached === 0) await openDetached(current);
      else
        await vscode.window.showInformationMessage(
          "This session is no longer available to attach."
        );
    }
    if (
      action === "Terminate Session" &&
      (await vscode.window.showWarningMessage(
        "Terminate " + entry.label + " and stop its running processes?",
        { modal: true },
        "Terminate"
      )) === "Terminate"
    ) {
      if (!(await service.stop(session.name, { allWorkspaces: true }))) {
        await vscode.window.showWarningMessage(
          "Session kept running because a client is attached."
        );
      }
      refresh();
    }
  };
  const cleanHost = async () => {
    const host = { allWorkspaces: true };
    const sessions = (await service.list(host)).filter(
      (session) => !session.attached && !session.pinned
    );
    if (!sessions.length) {
      await vscode.window.showInformationMessage(
        "No unpinned detached sessions to clean up."
      );
      return;
    }
    const selected = await vscode.window.showQuickPick(
      sessions.map((session) => ({
        session,
        label: label(session),
        description: session.workspace,
      })),
      {
        canPickMany: true,
        placeHolder: "Select detached sessions to terminate",
      }
    );
    if (!selected?.length) return;
    const confirmation = await vscode.window.showWarningMessage(
      "Terminate " +
        selected.length +
        " detached session(s) and their running processes?",
      { modal: true },
      "Terminate"
    );
    if (confirmation !== "Terminate") return;
    const current = await service.list(host);
    let removed = 0;
    for (const { session } of selected) {
      const present = current.find((entry) => entry.name === session.name);
      if (
        present &&
        !present.attached &&
        !present.pinned &&
        (await service.stop(session.name, { ...host, skipPinned: true }))
      )
        removed++;
    }
    refresh();
    await vscode.window.showInformationMessage(
      "Terminated " + removed + " session(s)."
    );
  };
  const automationKey =
    "automationProfile." + (process.platform === "darwin" ? "osx" : "linux");
  const backupKey = "everterm.previousAutomationProfile";
  const terminalConfig = () =>
    vscode.workspace.getConfiguration("terminal.integrated");
  const writeDebugProfile = async (config, profile) => {
    await config.update(
      automationKey,
      profile,
      vscode.ConfigurationTarget.Workspace
    );
    // VS Code throttles terminal profile detection to two seconds. debugpy's
    // runInTerminal uses the cached profile, and no public event exposes when
    // the new profile reaches the extension host.
    await new Promise((resolve) => setTimeout(resolve, 2500));
  };
  const configureDebugProfile = async (force = false) => {
    if (!vscode.workspace.isTrusted) return false;
    const config = terminalConfig();
    const scopes = config.inspect(automationKey);
    const previous = scopes?.workspaceValue;
    const effective = config.get(automationKey);
    if (!force) {
      if (isLauncher(effective?.args?.[1])) {
        if (previous === undefined) return true;
      } else if (
        effective != null ||
        previous !== undefined ||
        scopes?.workspaceFolderValue !== undefined ||
        scopes?.globalValue !== undefined
      ) {
        return false;
      }
    }
    if (force) await ensurePython();
    else {
      const [hasPython, hasTmux] = await Promise.all([
        ensurePython().then(
          () => true,
          () => false
        ),
        available(tmuxPath(), ["-V"]),
      ]);
      if (!hasPython || !hasTmux) return false;
    }
    const backup =
      context.workspaceState.get(backupKey) ??
      context.workspaceState.get("nativeTmux.previousAutomationProfile");
    const alreadyManaged = isLauncher(previous?.args?.[1]);
    const previousShell = alreadyManaged ? previous.args[5] : previous?.path;
    // Workspace storage can be recreated on a new Remote SSH connection.
    // Recover the underlying shell from an existing managed profile instead
    // of recursively using the automation launcher as the shell.
    const candidate = backup?.previous?.path ?? previousShell;
    const shell =
      typeof candidate === "string" && basename(candidate) !== "env"
        ? candidate
        : (process.env.SHELL ?? "/bin/bash");
    await vscode.workspace.fs.stat(vscode.Uri.file(shell));
    if (!backup) {
      await context.workspaceState.update(
        backupKey,
        alreadyManaged ? {} : { previous }
      );
    }
    const profile = {
      path: "/usr/bin/env",
      args: [
        bridgePython,
        stableLauncher,
        workspacePrefix(workspace.toString()),
        socket,
        lockDir,
        shell,
        "--tmux-path",
        tmuxPath(),
      ],
    };
    if (
      previous?.path !== profile.path ||
      JSON.stringify(previous?.args) !== JSON.stringify(profile.args)
    ) {
      await writeDebugProfile(config, profile);
    }
    return true;
  };
  const enableDebug = async () => {
    if (!(await configureDebugProfile(true))) return;
    if (!autoDebugEnabled()) {
      await settings().update(
        "autoDebugTerminals",
        true,
        vscode.ConfigurationTarget.Workspace
      );
    }
    await vscode.window.showInformationMessage(
      "EverTerm debug terminals enabled. Close any existing debug terminal before pressing F5."
    );
  };
  const restoreDebugProfile = async () => {
    const backup =
      context.workspaceState.get(backupKey) ??
      context.workspaceState.get("nativeTmux.previousAutomationProfile");
    const config = terminalConfig();
    const current = config.inspect(automationKey)?.workspaceValue;
    if (
      isLauncher(current?.args?.[1]) &&
      current.args[2] === workspacePrefix(workspace.toString())
    ) {
      const previous = backup?.previous;
      await writeDebugProfile(
        config,
        isLauncher(previous?.args?.[1]) ? undefined : previous
      );
    }
    await context.workspaceState.update(backupKey, undefined);
    await context.workspaceState.update(
      "nativeTmux.previousAutomationProfile",
      undefined
    );
  };
  const autoDebugEnabled = () => setting("autoDebugTerminals", true);
  let debugProfileUpdate = Promise.resolve();
  const queueDebugProfileUpdate = (callback) => {
    const update = debugProfileUpdate.then(callback);
    debugProfileUpdate = update.catch(() => {});
    return update;
  };
  const disableDebug = async () => {
    await settings().update(
      "autoDebugTerminals",
      false,
      vscode.ConfigurationTarget.Workspace
    );
    await queueDebugProfileUpdate(restoreDebugProfile);
  };
  const enableHostDebug = async () => {
    if (vscode.env.remoteName !== "ssh-remote") {
      await vscode.window.showInformationMessage(
        "Open a Remote SSH window to configure this host."
      );
      return;
    }
    await ensurePython();
    // The public configuration API has no target for Remote User settings.
    const profile = {
      path: "/usr/bin/env",
      args: [
        bridgePython,
        stableLauncher,
        "folder:${workspaceFolder}",
        socket,
        lockDir,
        process.env.SHELL ?? "/bin/bash",
        "--tmux-path",
        tmuxPath(),
      ],
    };
    const setting = JSON.stringify(
      { ["terminal.integrated." + automationKey]: profile },
      null,
      2
    );
    await vscode.commands.executeCommand(
      "workbench.action.openRemoteSettingsFile"
    );
    await vscode.env.clipboard.writeText(setting);
    await vscode.window.showInformationMessage(
      "Host automation settings copied. Merge them into Remote Settings (JSON). Workspace overrides still take precedence."
    );
  };
  const ownsDebugProfile = () => {
    const profile = terminalConfig().get(automationKey);
    return Array.isArray(profile?.args) && isLauncher(profile.args[1]);
  };
  const idleDebugTitles = new Map();
  const debugTerminals = vscode.debug.registerDebugConfigurationProvider(
    "debugpy",
    {
      async resolveDebugConfigurationWithSubstitutedVariables(
        _folder,
        configuration
      ) {
        if (
          configuration.request !== "launch" ||
          (configuration.console &&
            configuration.console !== "integratedTerminal")
        )
          return configuration;
        try {
          await queueDebugProfileUpdate(() =>
            autoDebugEnabled() ? configureDebugProfile() : restoreDebugProfile()
          );
        } catch (error) {
          console.warn(
            "EverTerm could not configure the debug terminal",
            error
          );
        }
        if (!ownsDebugProfile()) return configuration;
        const title =
          configuration.consoleTitle ||
          configuration.name ||
          "Python Debug Console";
        try {
          const sessions = await service.list();
          for (const [candidate, base] of idleDebugTitles) {
            if (title !== base) continue;
            const tabs = vscode.window.terminals.filter(
              (terminal) => terminal.name === candidate
            );
            if (tabs.length !== 1) {
              idleDebugTitles.delete(candidate);
              continue;
            }
            const session = sessions.find(
              (entry) => entry.attached === 1 && terminalFor(entry) === tabs[0]
            );
            if (!session || !(await service.isIdle(session.name))) continue;
            // Concurrent resolves may inspect the same process. Only one can reserve it.
            if (idleDebugTitles.delete(candidate)) {
              return {
                ...configuration,
                consoleTitle: candidate,
                evertermBaseTitle: title,
              };
            }
          }
        } catch {
          // A failed probe must never make an existing terminal eligible for reuse.
        }
        return {
          ...configuration,
          consoleTitle: title + " · " + randomUUID(),
          evertermBaseTitle: title,
        };
      },
    }
  );
  const rememberDebugTitle = async (pid, title, terminal) => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const name = await service.recordDebugTitle(pid, title);
      if (name) {
        if (terminal && vscode.window.terminals.includes(terminal)) {
          knownSessions.set(terminal, name);
          void updateForeground();
        }
        refresh();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };
  const debugTracker = vscode.debug.registerDebugAdapterTrackerFactory(
    "debugpy",
    {
      createDebugAdapterTracker(session) {
        const title = session.configuration.consoleTitle;
        if (!ownsDebugProfile() || typeof title !== "string") return;
        const requests = new Set();
        return {
          onDidSendMessage(message) {
            if (
              message.type === "request" &&
              message.command === "runInTerminal" &&
              message.arguments?.kind === "integrated"
            ) {
              requests.add(message.seq);
            }
          },
          onWillReceiveMessage(message) {
            if (
              message.type !== "response" ||
              !requests.delete(message.request_seq)
            )
              return;
            const pid = message.body?.shellProcessId;
            if (!message.success || !Number.isSafeInteger(pid)) return;
            const terminals = vscode.window.terminals.filter(
              (terminal) => terminal.name === title
            );
            const displayTitle =
              session.configuration.evertermBaseTitle ?? title;
            void rememberDebugTitle(
              pid,
              displayTitle,
              terminals.length === 1 ? terminals[0] : undefined
            ).catch((error) =>
              console.warn(
                "EverTerm could not save the debug terminal title",
                error
              )
            );
            if (terminals.length === 1) {
              terminalPids.set(terminals[0], pid);
              refresh();
            }
          },
        };
      },
    }
  );
  const pendingFocus = new Map();
  const focusNewProfileTerminal = (terminal) => {
    void trackPid(terminal).then(refresh, refresh);
    refresh();
    const name = terminal.creationOptions.env?.[marker];
    const expiry = pendingFocus.get(name);
    if (!expiry) return;
    clearTimeout(expiry);
    pendingFocus.delete(name);
    // Wait for the editor to finish inserting the terminal into its group.
    setImmediate(() => {
      if (vscode.window.terminals.includes(terminal)) terminal.show();
    });
  };
  const terminateClosedTerminal = async (name, pid) => {
    const hostScope = { allWorkspaces: true };
    let session;
    // A window can emit the close event before its tmux client exits.
    for (let attempt = 0; attempt < 10; attempt++) {
      session = (await service.list(hostScope)).find((entry) =>
        name ? entry.name === name : pid && entry.editorPid === pid
      );
      if (!session || !session.attached) break;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (!session || session.attached) return;
    const idle = await service.isIdle(session.name, hostScope);
    if (!idle) {
      const answer = await vscode.window.showWarningMessage(
        label(session) + " may still have running work. Terminate the session?",
        {
          modal: true,
          detail: "Cancel to keep the session available for reattachment.",
        },
        "Terminate"
      );
      if (answer !== "Terminate") return;
    }
    // The server checks attachment again in the same command that kills it.
    if (!(await service.stop(session.name, hostScope))) {
      await vscode.window.showWarningMessage(
        "Session kept running because a client is attached."
      );
    }
  };
  const foregroundStatus = vscode.window.createStatusBarItem(
    "everterm.foregroundProcess",
    vscode.StatusBarAlignment.Left
  );
  foregroundStatus.name = "EverTerm Foreground Process";
  foregroundStatus.command = "everterm.sessions.focus";

  let readingForeground = false;
  const updateForeground = async () => {
    if (readingForeground) return;
    const terminal = vscode.window.activeTerminal;
    const name =
      terminal?.creationOptions.env?.[marker] ?? knownSessions.get(terminal);
    if (!name || !setting("showForegroundProcess", true)) {
      foregroundStatus.hide();
      return;
    }
    readingForeground = true;
    try {
      const { foreground } = await service.paneDetails(name);
      if (
        terminal !== vscode.window.activeTerminal ||
        !setting("showForegroundProcess", true)
      )
        return;
      if (!foreground) {
        foregroundStatus.hide();
        return;
      }
      foregroundStatus.text =
        "$(terminal) " + foreground.replace(/[^\p{L}\p{N}_.+-]/gu, "�");
      foregroundStatus.tooltip =
        "EverTerm foreground process in " + terminal.name;
      foregroundStatus.show();
    } catch {
      foregroundStatus.hide();
    } finally {
      readingForeground = false;
    }
  };
  const poll = setInterval(() => {
    if (view.visible) refresh();
    void updateForeground();
  }, 1500);
  context.subscriptions.push(
    foregroundStatus,
    changed,
    view,
    debugTerminals,
    debugTracker,
    vscode.debug.onDidTerminateDebugSession((session) => {
      const { consoleTitle, evertermBaseTitle } = session.configuration;
      if (
        session.type === "debugpy" &&
        typeof consoleTitle === "string" &&
        typeof evertermBaseTitle === "string" &&
        vscode.window.terminals.some(
          (terminal) => terminal.name === consoleTitle
        )
      ) {
        idleDebugTitles.set(consoleTitle, evertermBaseTitle);
      }
    }),
    { dispose: () => clearInterval(poll) },
    view.onDidChangeVisibility((event) => {
      if (event.visible) refresh();
    }),
    vscode.window.onDidOpenTerminal(focusNewProfileTerminal),
    vscode.window.onDidChangeActiveTerminal((terminal) => {
      foregroundStatus.hide();
      void updateForeground();
      if (!terminal || restoreInFlight) return;
      const name =
        terminal.creationOptions.env?.[marker] ?? knownSessions.get(terminal);
      if (name) {
        activeSessionWrite = activeSessionWrite
          .then(() => atomicWrite(activeSessionPath, name))
          .catch(() => {});
      }
    }),
    {
      dispose: () => {
        for (const expiry of pendingFocus.values()) clearTimeout(expiry);
        pendingFocus.clear();
      },
    },
    vscode.window.onDidCloseTerminal((terminal) => {
      const name =
        terminal.creationOptions.env?.[marker] ?? knownSessions.get(terminal);
      const pid = terminalPids.get(terminal);
      if (
        pid &&
        terminal.exitStatus?.reason === vscode.TerminalExitReason.Shutdown
      )
        shutdownPids.add(pid);
      knownSessions.delete(terminal);
      terminalPids.delete(terminal);
      idleDebugTitles.delete(terminal.name);
      refresh();
      if (
        terminal.exitStatus?.reason === vscode.TerminalExitReason.User &&
        (name || pid) &&
        setting("terminateOnClose", true)
      ) {
        void terminateClosedTerminal(name, pid).catch(report).finally(refresh);
      }
    }),
    vscode.window.registerTerminalProfileProvider("everterm", {
      async provideTerminalProfile(token) {
        if (token?.isCancellationRequested) return;
        if (
          startupRestore &&
          !startupRestore.claim &&
          !vscode.window.terminals.length
        ) {
          const startup = startupRestore;
          const profile = await new Promise((resolve) => {
            startup.claim = resolve;
          });
          if (profile) return profile;
        }
        const terminalOptions = await newOptions();
        const name = terminalOptions.env[marker];
        pendingFocus.set(
          name,
          setTimeout(() => pendingFocus.delete(name), 10000)
        );
        return new vscode.TerminalProfile(terminalOptions);
      },
    }),
    register("everterm.setupDependencies", setupDependencies),
    register("everterm.new", async () =>
      vscode.window.createTerminal(await newOptions()).show()
    ),
    register("everterm.restore", () => restore()),
    register("everterm.split", async () => {
      await prepareInteractiveTerminal();
      const active = vscode.window.activeTerminal;
      const parent =
        active &&
        (await service.list()).find(
          (session) => terminalFor(session) === active
        );
      if (!parent) {
        await vscode.window.showInformationMessage(
          "Select a managed terminal in this workspace to split it."
        );
        return;
      }
      const { cwd } = await service.paneDetails(parent.name);
      const terminalOptions = await newTerminalOptions(cwd, parent.name);
      const location = vscode.window.terminals.includes(active)
        ? { parentTerminal: active }
        : undefined;
      vscode.window.createTerminal({ ...terminalOptions, location }).show();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("everterm.showForegroundProcess"))
        void updateForeground();
      if (
        event.affectsConfiguration("everterm.autoDebugTerminals") &&
        !autoDebugEnabled()
      ) {
        void queueDebugProfileUpdate(restoreDebugProfile).catch(report);
      }
    }),
    register("everterm.enableDebug", () =>
      queueDebugProfileUpdate(enableDebug)
    ),
    register("everterm.enableHostDebug", enableHostDebug),
    register("everterm.disableDebug", disableDebug),
    register("everterm.refresh", refresh),
    register("everterm.manageHost", manageHost),
    register("everterm.cleanHost", cleanHost),
    register("everterm.takeOver", moveHere),
    register("everterm.attach", async (item) => {
      await prepareInteractiveTerminal();
      if (!item) return;
      const session = (await service.list()).find(
        (entry) => entry.name === item.name
      );
      if (!session) {
        refresh();
        return vscode.window.showInformationMessage(
          "This tmux session has ended."
        );
      }
      const terminal = terminalFor(session);
      if (terminal) terminal.show();
      else if (!session.attached) await openDetached(session);
      else
        await vscode.window.showInformationMessage(
          "This tmux session is attached elsewhere."
        );
    }),
    register("everterm.saveTabName", async () => {
      const terminal = vscode.window.activeTerminal;
      const name = terminal?.creationOptions.env?.[marker];
      if (!name) {
        await vscode.window.showInformationMessage(
          "Select a EverTerm terminal first."
        );
        return;
      }
      await service.rename(name, terminal.name.trim());
      refresh();
    }),
    register("everterm.rename", async (item) => {
      const session = (await service.list()).find(
        (entry) => entry.name === item?.name
      );
      if (!session) {
        refresh();
        return;
      }
      const value = await vscode.window.showInputBox({
        title: "Rename tmux Session",
        value: label(session),
        validateInput: (input) => {
          const name = input.trim();
          return !name || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)
            ? "Use a name of 1–80 characters without control characters."
            : undefined;
        },
      });
      if (value === undefined) return;
      await service.rename(session.name, value.trim());
      refresh();
    }),
    register("everterm.detach", (item) => {
      if (item) terminalFor(item)?.dispose();
    }),
    register("everterm.stop", async (item) => {
      const list = await service.list();
      const choice = item
        ? list.find((session) => session.name === item.name)
        : await vscode.window.showQuickPick(
            list.map((session) => ({
              ...session,
              label: label(session),
              description: descriptions[state(session)],
            })),
            { placeHolder: "Select the session to terminate" }
          );
      if (!choice) {
        refresh();
        return;
      }
      if (
        (await vscode.window.showWarningMessage(
          "Terminate " + label(choice) + " and stop its running processes?",
          { modal: true },
          "Terminate"
        )) !== "Terminate"
      )
        return;
      terminalFor(choice)?.dispose();
      for (let attempt = 0; attempt < 10; attempt++) {
        if (await service.stop(choice.name)) {
          refresh();
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      refresh();
      await vscode.window.showWarningMessage(
        "Session kept running because a client is still attached."
      );
    })
  );

  for (const terminal of vscode.window.terminals)
    void trackPid(terminal).then(refresh, refresh);

  leaseTimer = setInterval(() => void heartbeat(), 5000);
  context.subscriptions.push({ dispose: () => clearInterval(leaseTimer) });
  void heartbeat();

  if (!autoDebugEnabled())
    void queueDebugProfileUpdate(restoreDebugProfile).catch(report);

  // Startup restore is independent of the editor's terminal persistence.
  if (setting("autoRestore", true)) {
    startupRestore = {};
    void restore(startupRestore).catch(report);
  }
}

async function deactivate() {
  await detachOnExit?.().catch(() => {});
}

module.exports = { activate, deactivate };
