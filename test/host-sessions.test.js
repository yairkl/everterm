"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { join } = require("node:path");
const { test } = require("node:test");
const { sessionService } = require("../sessions");

test("host management can find an old workspace without changing normal restore scope", async () => {
  const socket = "native-test-" + randomUUID();
  const config = join(__dirname, "../tmux.conf");
  const one = sessionService(
    "workspace-a",
    socket,
    config,
    undefined,
    "Project α"
  );
  const two = sessionService(
    "workspace-b",
    socket,
    config,
    undefined,
    "Project β"
  );
  const original = await one.create("/tmp", { historyLimit: 321 });
  try {
    assert.deepEqual(await two.list(), []);
    const [found] = await two.list({ allWorkspaces: true });
    assert.equal(found.name, original);
    assert.equal(found.workspace, "Project α");
    const details = await two.paneDetails(found.name);
    assert.ok(details.cwd.startsWith("/"));
    assert.ok(details.command);
    const history = execFileSync(
      "tmux",
      [
        "-L",
        socket,
        "display-message",
        "-p",
        "-t",
        original + ":",
        "#{history_limit}",
      ],
      { encoding: "utf8" }
    ).trim();
    assert.equal(history, "321");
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
    const sentinel = await two.create("/tmp");
    try {
      assert.equal(await two.stop(original, { allWorkspaces: true }), true);
    } finally {
      await two.stop(sentinel);
    }
  }
});
