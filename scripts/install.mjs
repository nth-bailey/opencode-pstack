#!/usr/bin/env node

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { walk } from "./lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE = join(ROOT, "bundle");
const MANIFEST_NAME = ".opencode-pstack-manifest.json";

function parseArgs(argv) {
  const opts = {
    target: undefined,
    project: undefined,
    uninstall: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: node scripts/install.mjs [options]",
          "",
          "Installs the opencode-pstack bundle into OpenCode's config directory.",
          "",
          "Options:",
          "  --target <dir>     Install into <dir> (default: ~/.config/opencode)",
          "  --project <dir>    Install into <dir>/.opencode",
          "  --uninstall        Remove files previously installed by opencode-pstack",
          "  --dry-run          Print planned actions without writing files",
        ].join("\n"),
      );
      process.exit(0);
    }
    if (arg === "--target" && argv[i + 1]) {
      opts.target = resolve(argv[++i]);
    } else if (arg === "--project" && argv[i + 1]) {
      opts.project = resolve(argv[++i]);
    } else if (arg === "--uninstall") {
      opts.uninstall = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return opts;
}

function defaultTarget() {
  const xdg = process.env.XDG_CONFIG_HOME;
  return xdg ? join(xdg, "opencode") : join(homedir(), ".config", "opencode");
}

function resolveTarget(opts) {
  if (opts.target) return opts.target;
  if (opts.project) return join(opts.project, ".opencode");
  return defaultTarget();
}

function uninstall(targetDir, dryRun) {
  const manifestPath = join(targetDir, MANIFEST_NAME);
  if (!existsSync(manifestPath)) {
    console.log(`No ${MANIFEST_NAME} found in ${targetDir}. Nothing to uninstall.`);
    return;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  for (const rel of manifest.files ?? []) {
    const full = join(targetDir, rel);
    if (existsSync(full)) {
      if (!dryRun) rmSync(full, { force: true });
    }
  }
  for (const relDir of [...(manifest.dirs ?? [])].reverse()) {
    const fullDir = join(targetDir, relDir);
    if (existsSync(fullDir) && readdirSync(fullDir).length === 0) {
      if (!dryRun) rmSync(fullDir, { recursive: true, force: true });
    }
  }
  if (!dryRun) rmSync(manifestPath, { force: true });
  console.log(`${dryRun ? "[dry-run] Would remove" : "Removed"} ${manifest.files?.length ?? 0} files from ${targetDir}.`);
}

function install(targetDir, dryRun) {
  if (!existsSync(BUNDLE)) {
    throw new Error("bundle/ not found. Run `npm run sync` first.");
  }

  // Clean previous manifest entries before reinstalling so removed upstream skills don't linger.
  if (existsSync(join(targetDir, MANIFEST_NAME))) {
    uninstall(targetDir, dryRun);
  }

  const installedFiles = [];
  const createdDirs = new Set();
  const pstackSupportDir = join(targetDir, "pstack");

  const ensureDir = (dir) => {
    if (!dryRun) mkdirSync(dir, { recursive: true });
    const rel = dir.slice(targetDir.length + 1);
    if (rel) createdDirs.add(rel);
  };

  const writeInstalledFile = (destPath, content, executable = false) => {
    ensureDir(dirname(destPath));
    if (!dryRun) {
      writeFileSync(destPath, content);
      if (executable) chmodSync(destPath, 0o755);
    }
    installedFiles.push(destPath.slice(targetDir.length + 1).replaceAll("\\", "/"));
  };

  // 1. Support files -> <target>/pstack/ (docs/, README.md, LICENSE, plugin.json)
  for (const rel of ["README.md", "LICENSE", "plugin.json"]) {
    const src = join(BUNDLE, rel);
    if (existsSync(src)) {
      writeInstalledFile(join(pstackSupportDir, rel), readFileSync(src));
    }
  }
  for (const srcFile of walk(join(BUNDLE, "docs"))) {
    const rel = srcFile.slice(BUNDLE.length + 1);
    const executable = (statSync(srcFile).mode & 0o111) !== 0;
    writeInstalledFile(join(pstackSupportDir, rel), readFileSync(srcFile), executable);
  }

  // 2. Skills -> <target>/skills/<name>/ (rewrite adapter relative link to ../../pstack/docs/harness/opencode.md)
  const skillsRoot = join(BUNDLE, "skills");
  for (const srcFile of walk(skillsRoot)) {
    const relFromBundle = srcFile.slice(BUNDLE.length + 1).replaceAll("\\", "/");
    const destPath = join(targetDir, relFromBundle);
    const executable = (statSync(srcFile).mode & 0o111) !== 0;
    if (relFromBundle.endsWith("/SKILL.md")) {
      const text = readFileSync(srcFile, "utf8")
        .replaceAll("(../../docs/harness/opencode.md)", "(../../pstack/docs/harness/opencode.md)")
        .replaceAll("(../../docs/guide/", "(../../pstack/docs/guide/")
        .replaceAll("(../../README.md)", "(../../pstack/README.md)");
      writeInstalledFile(destPath, text, executable);
    } else {
      writeInstalledFile(destPath, readFileSync(srcFile), executable);
    }
  }

  // 3. Agents -> <target>/agents/
  const agentsDir = join(BUNDLE, "agents");
  if (existsSync(agentsDir)) {
    for (const file of readdirSync(agentsDir).sort()) {
      if (!file.endsWith(".md")) continue;
      const text = readFileSync(join(agentsDir, file), "utf8")
        .replaceAll("{{PSTACK_ROOT}}/skills/", `${targetDir}/skills/`)
        .replaceAll("{{PSTACK_ROOT}}", pstackSupportDir);
      writeInstalledFile(join(targetDir, "agents", file), text);
    }
  }

  // 4. Commands -> <target>/commands/
  const commandsDir = join(BUNDLE, "commands");
  if (existsSync(commandsDir)) {
    for (const file of readdirSync(commandsDir).sort()) {
      if (!file.endsWith(".md")) continue;
      const text = readFileSync(join(commandsDir, file), "utf8")
        .replaceAll("{{PSTACK_ROOT}}/skills/", `${targetDir}/skills/`)
        .replaceAll("{{PSTACK_ROOT}}", pstackSupportDir);
      writeInstalledFile(join(targetDir, "commands", file), text);
    }
  }

  if (!dryRun) {
    ensureDir(targetDir);
    writeFileSync(
      join(targetDir, MANIFEST_NAME),
      `${JSON.stringify(
        {
          package: "opencode-pstack",
          installedAt: new Date().toISOString(),
          targetDir,
          dirs: [...createdDirs].sort(),
          files: installedFiles.sort(),
        },
        null,
        2,
      )}\n`,
    );
  }

  console.log(
    `${dryRun ? "[dry-run] Would install" : "Installed"} ${installedFiles.length} files into ${targetDir}.`,
  );
  console.log(
    `Note: after running /setup-pstack, ensure "${join(targetDir, "rules", "pstack-models.md")}" is listed in "instructions" in ${join(targetDir, "opencode.json")} if you are not using the native v2 plugin.`,
  );
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targetDir = resolveTarget(opts);
  if (opts.uninstall) {
    uninstall(targetDir, opts.dryRun);
  } else {
    install(targetDir, opts.dryRun);
  }
}

main();
