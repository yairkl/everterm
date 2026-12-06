"use strict";

const { execFile } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { join } = require("node:path");
const { promisify } = require("node:util");

const exec = promisify(execFile);
const managedName = /^native-[0-9a-f]{24}-[0-9a-f]{32}$/;

function encodeMetadata(value) {
  return Buffer.from(value).toString("base64");
}

function decodeMetadata(value) {
  return value ? Buffer.from(value, "base64").toString() : undefined;
}

function workspacePrefix(identity) {
  return (
    "native-" +
    createHash("sha256").update(identity).digest("hex").slice(0, 24) +
    "-"
  );
}

function sessionService(
  identity,
  socket,
  config,
  folderIdentity,
  workspaceLabel,
  lockDir,
  tmuxPath = () => "tmux"
) {
  const prefix = workspacePrefix(identity);
  const prefixes = folderIdentity
    ? [prefix, workspacePrefix(folderIdentity)]
    : [prefix];
  const valid = (name) =>
    prefixes.some(
      (candidate) => managedName.test(name) && name.startsWith(candidate)
    );
  const args = ["-L", socket];
  const run = (...command) =>
    exec(tmuxPath(), [...args, ...command], {
      timeout: 5000,
      env: { ...process.env, LC_ALL: "C" },
    });

  async function clientOwners(sessions) {
    const attached = new Map(
      sessions
        .filter((session) => session.attached)
        .map((session) => [session.name, session])
    );
    if (!attached.size) return;
    try {
      const [{ stdout: clients }, { stdout: processes }] = await Promise.all([
        run(
          "list-clients",
          "-F",
          "#{session_name}|#{client_pid}|#{client_name}"
        ),
        exec("ps", ["-axo", "pid=,ppid="], { timeout: 2000 }),
      ]);
      const parents = new Map(
        processes
          .trim()
          .split("\n")
          .map((line) => line.trim().split(/\s+/).map(Number))
      );
      for (const line of clients.trim().split("\n")) {
        const [name, clientPid, clientName] = line.split("|");
        const session = attached.get(name);
        if (!session) continue;
        session.clientAncestors ??= [];
        session.clients ??= [];
        const ancestors = [];
        // Stop before reaching shared editor/server ancestors. The client,
        // supervisor, proxy, and optional terminal wrapper are nearby.
        let pid = Number(clientPid);
        for (let depth = 0; depth < 5 && pid > 1; depth++) {
          session.clientAncestors.push(pid);
          ancestors.push(pid);
          pid = parents.get(pid);
        }
        session.clients.push({ name: clientName, ancestors });
      }
    } catch {
      // Direct ownership checks still work when process inspection is unavailable.
    }
  }

  return {
    async create(
      cwd,
      {
        shellArgs = [],
        shellEnvironment = {},
        parent,
        historyLimit = 10000,
      } = {}
    ) {
      const name = prefix + randomUUID().replaceAll("-", "");
      if (parent && !valid(parent))
        throw new Error("Split parent is outside this workspace.");
      const metadata = [
        "-e",
        "NATIVE_TMUX_WORKSPACE_LABEL=" +
          encodeMetadata(workspaceLabel ?? folderIdentity ?? cwd),
      ];
      if (lockDir)
        metadata.push(
          "-e",
          "NATIVE_TMUX_ENV_FILE=" + join(lockDir, name + ".env")
        );
      for (const [key, value] of Object.entries(shellEnvironment)) {
        metadata.push("-e", key + "=" + value);
      }
      if (parent) metadata.push("-e", "NATIVE_TMUX_SPLIT_PARENT=" + parent);
      const lines = Number.isInteger(historyLimit)
        ? Math.max(0, Math.min(historyLimit, 100000))
        : 10000;
      await run(
        "-f",
        config,
        "start-server",
        ";",
        "set-option",
        "-gw",
        "history-limit",
        String(lines),
        ";",
        "new-session",
        "-d",
        "-s",
        name,
        "-c",
        cwd,
        ...metadata,
        ...shellArgs
      );
      return name;
    },
    async rename(name, value) {
      if (!valid(name))
        throw new Error("Session does not belong to this workspace.");
      if (!value || value.length > 80 || /[\x00-\x1f\x7f]/.test(value)) {
        throw new Error(
          "Use a name of 1–80 characters without control characters."
        );
      }
      await run(
        "set-option",
        "-t",
        name + ":",
        "@native_tmux_label",
        Buffer.from(value).toString("base64")
      );
    },
    async setPinned(name, pinned) {
      if (!managedName.test(name)) throw new Error("Invalid managed session.");
      await run(
        "set-option",
        "-t",
        name + ":",
        "@native_tmux_pinned",
        pinned ? "1" : "0"
      );
    },
    async list({ allWorkspaces = false } = {}) {
      let output;
      try {
        ({ stdout: output } = await run(
          "list-sessions",
          "-F",
          "#{session_name}|#{session_attached}|#{session_created}|#{@native_tmux_label}|#{@native_tmux_editor_pid}|#{session_last_attached}|#{NATIVE_TMUX_WORKSPACE_LABEL}|#{NATIVE_TMUX_SPLIT_PARENT}|#{@native_tmux_pinned}|#{session_id}"
        ));
      } catch (error) {
        if (
          error.code === 1 &&
          /^(no server running on |error connecting to .+ \(No such file or directory\)|no sessions)/m.test(
            error.stderr
          )
        )
          return [];
        throw error;
      }
      const sessions = output
        .trimEnd()
        .split("\n")
        .map((line) => {
          const [
            name,
            clients,
            created,
            label,
            editorPid,
            lastAttached,
            workspace,
            parent,
            pinned,
            id,
          ] = line.split("|");
          return {
            name,
            attached: Number(clients),
            pinned: pinned === "1",
            created: Number(created) * 1000,
            order: Number(id?.slice(1)) || 0,
            label: decodeMetadata(label),
            workspace: decodeMetadata(workspace),
            parent: managedName.test(parent ?? "") ? parent : undefined,
            lastAttached: Number(lastAttached) * 1000 || undefined,
            editorPid: Number(editorPid) || undefined,
          };
        })
        .filter((session) =>
          allWorkspaces ? managedName.test(session.name) : valid(session.name)
        );
      await clientOwners(sessions);
      return sessions;
    },
    async paneDetails(name) {
      if (!managedName.test(name)) throw new Error("Invalid managed session.");
      const { stdout } = await run(
        "display-message",
        "-p",
        "-t",
        name + ":",
        "#{pane_current_command}|#{pane_current_path}"
      );
      const newline = stdout.indexOf("|");
      return {
        command: stdout.slice(0, newline),
        cwd: stdout.slice(newline + 1).trimEnd(),
      };
    },
    async detachOwnedClients(terminalPids) {
      if (!terminalPids.size) return;
      const sessions = await this.list({ allWorkspaces: true });
      await Promise.allSettled(
        sessions.flatMap((session) =>
          (session.clients ?? [])
            .filter(
              (client) =>
                client.name &&
                client.ancestors.some((pid) => terminalPids.has(pid))
            )
            .map((client) => run("detach-client", "-t", client.name))
        )
      );
    },
    async detachClients(name) {
      if (!managedName.test(name)) throw new Error("Invalid managed session.");
      await run("detach-client", "-s", "=" + name);
    },
    async isIdle(name, { allWorkspaces = false } = {}) {
      if (!(allWorkspaces ? managedName.test(name) : valid(name))) return false;
      try {
        const { stdout: panes } = await run(
          "list-panes",
          "-s",
          "-t",
          name + ":",
          "-F",
          "#{pane_pid}"
        );
        const panePid = panes.trim();
        if (!/^[1-9][0-9]*$/.test(panePid)) return false;
        const { stdout } = await exec("ps", ["-axo", "pid=,ppid=,tty=,stat="], {
          timeout: 2000,
        });
        const processes = stdout
          .trim()
          .split("\n")
          .map((line) => line.trim().split(/\s+/));
        const shell = processes.find(([pid]) => pid === panePid);
        if (!shell || shell[2] === "?" || !shell[3]?.startsWith("S"))
          return false;
        return !processes.some(
          ([pid, parent, tty, status]) =>
            pid !== panePid &&
            (parent === panePid || tty === shell[2]) &&
            !status?.startsWith("Z")
        );
      } catch {
        return false;
      }
    },
    async stop(name, { allWorkspaces = false, skipPinned = false } = {}) {
      if (!(allWorkspaces ? managedName.test(name) : valid(name)))
        throw new Error("Session does not belong to this workspace.");
      // Both the client-count check and the kill run in tmux's command queue.
      try {
        const detached = "#{==:#{session_attached},0}";
        const eligible = skipPinned
          ? "#{&&:" + detached + ",#{!=:#{@native_tmux_pinned},1}}"
          : detached;
        const { stdout } = await run(
          "if-shell",
          "-F",
          "-t",
          name + ":",
          eligible,
          "kill-session -t =" + name,
          "display-message -p kept"
        );
        return stdout.trim() !== "kept";
      } catch (error) {
        if (
          !(await this.list({ allWorkspaces })).some(
            (session) => session.name === name
          )
        )
          return true;
        throw error;
      }
    },
  };
}

module.exports = { sessionService, workspacePrefix };
