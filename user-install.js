"use strict";

const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const { createWriteStream, realpathSync } = require("node:fs");
const {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
} = require("node:fs/promises");
const { join } = require("node:path");
const { pipeline } = require("node:stream/promises");
const { promisify } = require("node:util");
const { available } = require("./runtime");

const exec = promisify(execFile);
const platforms = {
  "linux-x64": [
    "linux-64",
    "9a97976244929bbae28fb1fae504e74a3e7e6d1932870e3a03321f01b7fbd07b",
  ],
  "linux-arm64": [
    "linux-aarch64",
    "890bc4906e6ab17f1b393f0da21547f75e000078e573a156316ec925b92a4a4c",
  ],
  "darwin-x64": [
    "osx-64",
    "17b20c4271d65c030a5c86788f5ca86eb575187209f626edabdb8c6a875c6838",
  ],
  "darwin-arm64": [
    "osx-arm64",
    "acef4eaab19ec2174ad5a449e5aad981ca326270db819502ff096a92fc31caa6",
  ],
};
const platform =
  process.platform === "linux" &&
  !process.report?.getReport().header.glibcVersionRuntime
    ? undefined
    : platforms[process.platform + "-" + process.arch];

function installedTool(directory, tool) {
  try {
    return realpathSync(join(directory, tool, "bin", tool));
  } catch {
    return tool;
  }
}

async function installForUser(directory, missing, progress) {
  if (!platform)
    throw new Error("User installation is unavailable on this platform.");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(directory, "setup-"));
  const [subdir, checksum] = platform;
  try {
    progress("Downloading the user-local package manager");
    const archive = join(temporary, "micromamba.tar.bz2");
    const url =
      "https://conda.anaconda.org/conda-forge/" +
      subdir +
      "/micromamba-2.10.0-0.tar.bz2";
    const signal = AbortSignal.timeout(120000);
    const response = await fetch(url, { signal });
    if (!response.ok)
      throw new Error(
        "Package manager download failed (HTTP " + response.status + ")."
      );
    await pipeline(response.body, createWriteStream(archive, { flags: "wx" }), {
      signal,
    });
    const actual = createHash("sha256")
      .update(await readFile(archive))
      .digest("hex");
    if (actual !== checksum)
      throw new Error("Package manager checksum verification failed.");
    await exec("tar", ["-xjf", archive, "-C", temporary, "bin/micromamba"], {
      timeout: 15000,
    });

    for (const tool of missing) {
      progress("Installing " + tool + " for your user");
      // Conda environments record their absolute prefix, so publish a link to
      // the verified environment instead of moving it after installation.
      const installation = await mkdtemp(join(directory, tool + "-"));
      const prefix = join(installation, "env");
      const link = join(installation, "current");
      try {
        await exec(
          join(temporary, "bin", "micromamba"),
          [
            "--no-rc",
            "--no-env",
            "--root-prefix",
            join(temporary, "cache"),
            "create",
            "--yes",
            "--prefix",
            prefix,
            "--override-channels",
            "--channel",
            "https://conda.anaconda.org/conda-forge",
            tool === "python3" ? "python=3.13" : "tmux",
          ],
          { cwd: temporary, timeout: 600000, maxBuffer: 4 * 1024 * 1024 }
        );
        if (
          !(await available(join(prefix, "bin", tool), [
            tool === "tmux" ? "-V" : "--version",
          ]))
        ) {
          throw new Error("Installed " + tool + " could not run on this host.");
        }
        await symlink(prefix, link);
        await rename(link, join(directory, tool));
      } catch (error) {
        await rm(installation, { recursive: true, force: true });
        throw error;
      }
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

module.exports = {
  installedTool,
  installForUser,
  userInstallSupported: Boolean(platform),
};
