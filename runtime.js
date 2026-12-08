"use strict";

const { execFile } = require("node:child_process");
const { constants } = require("node:fs");
const { access } = require("node:fs/promises");
const { delimiter, isAbsolute, join } = require("node:path");
const { promisify } = require("node:util");

const exec = promisify(execFile);

async function available(executable, args) {
  try {
    await exec(executable, args, { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

async function resolvePython(executable) {
  const { stdout } = await exec(
    executable,
    [
      "-c",
      "import sys; assert sys.version_info.major == 3; print(sys.executable)",
    ],
    { timeout: 3000 }
  );
  const resolved = stdout.trim();
  if (!isAbsolute(resolved))
    throw new Error("Python did not return its executable path.");
  return resolved;
}

async function findManager(platform, candidates) {
  const managers =
    platform === "darwin"
      ? [["brew", "brew install", "python"]]
      : [
          ["apt-get", "sudo apt-get install", "python3"],
          ["dnf", "sudo dnf install", "python3"],
          ["pacman", "sudo pacman -S --needed", "python"],
          ["zypper", "sudo zypper install", "python3"],
        ];
  for (const [program, command, python] of managers) {
    for (const directory of candidates) {
      try {
        await access(join(directory, program), constants.X_OK);
        return { command, python };
      } catch {
        // Try the next directory or package manager.
      }
    }
  }
}

async function installCommand(
  missing,
  platform = process.platform,
  path = process.env.PATH
) {
  if (!missing.length) return;
  const manager = await findManager(
    platform,
    (path ?? "").split(delimiter).filter(Boolean)
  );
  if (!manager) return;
  const packages = missing.map((key) =>
    key === "python3" ? manager.python : "tmux"
  );
  return manager.command + " " + packages.join(" ");
}

module.exports = { available, installCommand, resolvePython };
