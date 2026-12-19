"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { workspacePrefix } = require("../sessions");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const {
  StdioClientTransport,
} = require("@modelcontextprotocol/sdk/client/stdio.js");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
test("MCP manages workspace sessions and protects busy shells", async () => {
  const dir = await mkdtemp(join(tmpdir(), "everterm-mcp-"));
  const socket = "everterm-mcp-test-" + randomUUID();
  const identity = "file:///mcp-test";
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      resolve("dist/everterm-mcp.js"),
      identity,
      dir,
      "",
      "tmux",
      "python3",
      resolve("."),
      dir,
      socket,
      dir,
    ],
  });
  const client = new Client({ name: "everterm-test", version: "1.0.0" });
  const call = async (name, args = {}) => {
    const response = await client.callTool({ name, arguments: args });
    return {
      ...response,
      value: response.isError
        ? undefined
        : JSON.parse(response.content[0].text),
    };
  };
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    assert.ok(
      tools.tools.find((entry) => entry.name === "run_command").annotations
        .destructiveHint
    );
    const created = await call("create_session");
    assert.ok(!created.isError, JSON.stringify(created));
    const name = created.value.session;
    const other =
      workspacePrefix("another-workspace") + randomUUID().replaceAll("-", "");
    execFileSync("tmux", [
      "-L",
      socket,
      "new-session",
      "-d",
      "-s",
      other,
      "/bin/sh",
    ]);
    assert.deepEqual(
      (await call("list_sessions")).value.map((entry) => entry.name),
      [name]
    );
    assert.ok((await call("read_session", { session: other })).isError);
    assert.ok((await call("stop_foreground", { session: other })).isError);
    await delay(2000);
    assert.ok((await call("stop_foreground", { session: name })).isError);
    const command = await call("run_command", {
      session: name,
      command: "echo everterm_mcp_test",
    });
    assert.ok(!command.isError, JSON.stringify(command));
    await delay(300);
    const output = await call("read_session", { session: name });
    assert.match(output.value.output, /\neverterm_mcp_test\s*\n/);
    const busy = await call("run_command", {
      session: name,
      command: "sleep 30",
    });
    assert.ok(!busy.isError, JSON.stringify(busy));
    await delay(300);
    const refused = await call("run_command", {
      session: name,
      command: "echo unsafe",
    });
    assert.ok(refused.isError);
    const stop = await call("stop_foreground", { session: name });
    assert.ok(!stop.isError, JSON.stringify(stop));
    await delay(300);
    assert.ok(
      (await call("terminate_session", { session: name })).value.terminated
    );
    const automatic = await call("run_command", {
      command: "echo everterm_automatic_session",
    });
    assert.ok(!automatic.isError, JSON.stringify(automatic));
    assert.notEqual(automatic.value.session, name);
  } finally {
    await client.close();
    try {
      execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" });
    } catch {}
    await rm(dir, { recursive: true, force: true });
  }
});
