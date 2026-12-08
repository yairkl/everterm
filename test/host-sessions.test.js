"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { join } = require("node:path");
const { test } = require("node:test");
const { sessionService, workspacePrefix } = require("../sessions");

test("host management can find an old workspace without changing normal restore scope", async () => {
  const socket = "native-test-" + randomUUID();
  const config = join(__dirname, "../tmux.conf");
  const one = sessionService("workspace-a", socket);
  const two = sessionService("workspace-b", socket);
  const createFixture = (identity, workspace) => {
    const name = workspacePrefix(identity) + randomUUID().replaceAll("-", "");
    execFileSync("tmux", [
      "-L",
      socket,
      "-f",
      config,
      "new-session",
      "-d",
      "-s",
      name,
      "-c",
      "/tmp",
      "-e",
      "NATIVE_TMUX_WORKSPACE_LABEL=" +
        Buffer.from(workspace).toString("base64"),
      "/bin/sh",
      "-i",
    ]);
    return name;
  };
  const original = createFixture("workspace-a", "Project α");
  try {
    assert.deepEqual(await two.list(), []);
    const [found] = await two.list({ allWorkspaces: true });
    assert.equal(found.name, original);
    assert.equal(found.workspace, "Project α");
    const details = await two.paneDetails(found.name);
    assert.ok(details.cwd.startsWith("/"));
    assert.ok(details.command);
    await two.setPinned(original, true);
    assert.equal((await two.list({ allWorkspaces: true }))[0].pinned, true);
    assert.equal(
      await two.stop(original, { allWorkspaces: true, skipPinned: true }),
      false
    );
    await two.setPinned(original, false);
    await assert.rejects(two.stop(original), /does not belong/);
  } finally {
    // Keep a second session alive so the post-termination check can query tmux.
    const sentinel = createFixture("workspace-b", "Project β");
    try {
      assert.equal(await two.stop(original, { allWorkspaces: true }), true);
    } finally {
      await two.stop(sentinel);
    }
  }
});
