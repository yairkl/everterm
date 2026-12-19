"use strict";

const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const {
  StdioServerTransport,
} = require("@modelcontextprotocol/sdk/server/stdio.js");
const { z } = require("zod");
const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { promisify } = require("node:util");
const { join } = require("node:path");
const { sessionService, workspacePrefix } = require("../sessions");

const exec = promisify(execFile);
const [
  identity,
  workspace,
  folderIdentity,
  tmux,
  python,
  extensionPath,
  lockDir,
  socket,
  cwd,
] = process.argv.slice(2);
if (
  !identity ||
  !workspace ||
  !tmux ||
  !python ||
  !extensionPath ||
  !lockDir ||
  !socket ||
  !cwd
) {
  throw new Error("EverTerm MCP server requires a workspace configuration.");
}
const service = sessionService(
  identity,
  socket,
  folderIdentity || undefined,
  () => tmux
);
const run = (...args) =>
  exec(tmux, ["-L", socket, ...args], {
    timeout: 8000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, LC_ALL: "C" },
  });
const server = new McpServer({ name: "everterm", version: "1.0.0" });
const sessionId = z
  .string()
  .describe("EverTerm session ID returned by list_sessions or create_session");
const result = (value) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});
const errorResult = (error) => ({
  isError: true,
  content: [{ type: "text", text: error.message }],
});
function tool(name, description, schema, annotations, handler) {
  server.registerTool(
    name,
    { description, inputSchema: schema, annotations },
    async (args) => {
      try {
        return result(await handler(args));
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
async function requireSession(name) {
  const session = (await service.list()).find((entry) => entry.name === name);
  if (!session) throw new Error("Session not found in this workspace.");
  return session;
}
async function createSession(cwd) {
  const name = workspacePrefix(identity) + randomUUID().replaceAll("-", "");
  const launch = join(extensionPath, "vendor", "pane_launch.py");
  const code =
    'import json, os, sys; sys.path.insert(0, sys.argv[1]); from pane_launch import create_session; os.chdir(sys.argv[5]); env = dict(os.environ); [env.pop(key, None) for key in ("ELECTRON_RUN_AS_NODE", "TMUX", "TMUX_PANE")]; create_session([sys.argv[2], "-L", sys.argv[3]], sys.argv[4], sys.argv[6], json.loads(sys.argv[7]), env)';
  const startup = { workspace, order: Date.now(), historyLimit: 10000 };
  await exec(
    python,
    [
      "-c",
      code,
      join(extensionPath, "vendor"),
      tmux,
      socket,
      name,
      cwd,
      join(lockDir, name),
      JSON.stringify(startup),
    ],
    { timeout: 15000 }
  );
  return name;
}
const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
};
const destructive = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: true,
};
tool(
  "list_sessions",
  "List EverTerm sessions in the current workspace.",
  {},
  readOnly,
  async () => {
    const sessions = await service.list();
    return Promise.all(
      sessions.map(
        async ({ name, label, attached, foreground, pinned, created }) => ({
          name,
          label,
          attached,
          foreground,
          pinned,
          created,
          ...(await service.paneDetails(name)),
        })
      )
    );
  }
);
tool(
  "read_session",
  "Read recent text from a session's visible pane and scrollback.",
  { session: sessionId, lines: z.number().int().min(1).max(1000).default(200) },
  readOnly,
  async ({ session, lines }) => {
    await requireSession(session);
    const { stdout } = await run(
      "capture-pane",
      "-p",
      "-J",
      "-t",
      "=" + session + ":",
      "-S",
      "-" + lines
    );
    return { session, output: stdout.slice(-100000) };
  }
);
tool(
  "create_session",
  "Create a detached EverTerm session in this workspace.",
  {},
  { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  async () => ({ session: await createSession(cwd) })
);
tool(
  "rename_session",
  "Set a session's display name.",
  { session: sessionId, name: z.string().min(1).max(80) },
  { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  async ({ session, name }) => {
    await requireSession(session);
    await service.rename(session, name);
    return { session, name };
  }
);
tool(
  "terminate_session",
  "Terminate a detached session and its processes. Attached sessions are refused.",
  { session: sessionId },
  destructive,
  async ({ session }) => {
    await requireSession(session);
    if (!(await service.stop(session)))
      throw new Error("Session is attached and was not terminated.");
    return { session, terminated: true };
  }
);
tool(
  "run_command",
  "Send a single-line shell command to an idle session. Omit session to create a separate agent session. Output and completion must be checked with read_session; no exit status is inferred. An attached user may type concurrently.",
  {
    command: z
      .string()
      .min(1)
      .max(16384)
      .refine(
        (s) => !/[\x00-\x1f\x7f]/.test(s),
        "Command must be a single line without control characters."
      ),
    session: sessionId.optional(),
  },
  destructive,
  async ({ command, session }) => {
    const name = session || (await createSession(cwd));
    await requireSession(name);
    let idle = false;
    for (let i = 0; i < (session ? 1 : 30); i++) {
      if (await service.isIdle(name)) {
        idle = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!idle)
      throw new Error(
        "Session is busy or its idle state could not be verified. Stop its foreground process explicitly or choose another session. Session: " +
          name
      );
    await run(
      "send-keys",
      "-t",
      "=" + name + ":",
      "-l",
      "--",
      command,
      ";",
      "send-keys",
      "-t",
      "=" + name + ":",
      "Enter"
    );
    return {
      session: name,
      submitted: true,
      completion: "unknown",
      note: "Use read_session to inspect output. Concurrent terminal input may interfere.",
    };
  }
);
tool(
  "stop_foreground",
  "Signal the current foreground process group of a session. Never targets an idle shell. SIGKILL forcibly terminates the process group.",
  {
    session: sessionId,
    signal: z.enum(["SIGINT", "SIGTERM", "SIGKILL"]).default("SIGTERM"),
  },
  destructive,
  async ({ session, signal }) => {
    await requireSession(session);
    const { stdout } = await run(
      "display-message",
      "-p",
      "-t",
      "=" + session + ":",
      "#{pane_pid}"
    );
    const pid = Number(stdout.trim());
    if (!Number.isSafeInteger(pid) || pid < 2)
      throw new Error("Unable to identify session shell.");
    const getGroups = async () => {
      const { stdout: ps } = await exec(
        "ps",
        ["-o", "pgid=,tpgid=", "-p", String(pid)],
        { timeout: 2000 }
      );
      const values = ps.trim().split(/\s+/).map(Number);
      if (
        values.length !== 2 ||
        values.some((x) => !Number.isSafeInteger(x) || x <= 1)
      )
        throw new Error(
          "Cannot identify the foreground process group on this host."
        );
      return values;
    };
    const [shellGroup, foreground] = await getGroups();
    if (shellGroup === foreground)
      throw new Error("No foreground process to stop.");
    const [shellGroupAgain, foregroundAgain] = await getGroups();
    if (shellGroupAgain !== shellGroup || foregroundAgain !== foreground)
      throw new Error("Foreground process changed; no signal sent.");
    process.kill(-foreground, signal);
    return { session, signal, requested: true };
  }
);
server.connect(new StdioServerTransport()).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
