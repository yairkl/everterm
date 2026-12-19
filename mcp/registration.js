"use strict";

// Grok Build exposes its own registration API. Prefer it when present so a
// VS Code-compatible editor does not advertise the same server twice.
function registerMcp(vscode, options, serverName) {
  const grok = vscode.cursor?.mcp;
  if (
    typeof grok?.registerServer === "function" &&
    typeof grok?.unregisterServer === "function"
  ) {
    const { command, args, env } = options();
    grok.registerServer({ name: serverName, server: { command, args, env } });
    return { dispose: () => grok.unregisterServer(serverName) };
  }
  if (
    vscode.lm?.registerMcpServerDefinitionProvider &&
    vscode.McpStdioServerDefinition
  ) {
    return vscode.lm.registerMcpServerDefinitionProvider("everterm.mcp", {
      provideMcpServerDefinitions() {
        const { command, args, env, version } = options();
        return [
          new vscode.McpStdioServerDefinition(
            "EverTerm",
            command,
            args,
            env,
            version
          ),
        ];
      },
    });
  }
}
module.exports = { registerMcp };
