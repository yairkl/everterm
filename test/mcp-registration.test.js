"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { registerMcp } = require("../mcp/registration");

test("Grok Build receives a stdio server and removes it on disposal", () => {
  const calls = [];
  const vscode = {
    cursor: {
      mcp: {
        registerServer: (config) => calls.push(["register", config]),
        unregisterServer: (name) => calls.push(["unregister", name]),
      },
    },
    lm: {
      registerMcpServerDefinitionProvider: () =>
        assert.fail("duplicate provider"),
    },
    McpStdioServerDefinition: class {},
  };
  const server = {
    command: "/editor",
    args: ["server.js"],
    env: { ELECTRON_RUN_AS_NODE: "1" },
    version: "1",
  };
  const registration = registerMcp(vscode, () => server, "everterm-test");
  assert.deepEqual(calls, [
    [
      "register",
      {
        name: "everterm-test",
        server: { command: server.command, args: server.args, env: server.env },
      },
    ],
  ]);
  registration.dispose();
  assert.deepEqual(calls[1], ["unregister", "everterm-test"]);
});

test("VS Code receives the provider when the Grok API is unavailable", () => {
  let provider;
  const disposable = { dispose() {} };
  const vscode = {
    lm: {
      registerMcpServerDefinitionProvider(id, value) {
        assert.equal(id, "everterm.mcp");
        provider = value;
        return disposable;
      },
    },
    McpStdioServerDefinition: class {
      constructor(label, command, args, env, version) {
        Object.assign(this, { label, command, args, env, version });
      }
    },
  };
  let command = "before";
  assert.equal(
    registerMcp(
      vscode,
      () => ({ command, args: [], env: {}, version: "1" }),
      "everterm-test"
    ),
    disposable
  );
  command = "after";
  assert.deepEqual(
    { ...provider.provideMcpServerDefinitions()[0] },
    { label: "EverTerm", command: "after", args: [], env: {}, version: "1" }
  );
});
