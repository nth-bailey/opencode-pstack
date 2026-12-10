#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateBundle } from "./lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function main() {
  const problems = [];
  const { ok, problems: bundleProblems, stats } = validateBundle(ROOT);
  problems.push(...bundleProblems);

  const indexPath = join(ROOT, "index.ts");
  if (!existsSync(indexPath)) {
    problems.push("Missing index.ts");
  } else {
    const indexSrc = readFileSync(indexPath, "utf8");
    if (!indexSrc.includes("Plugin.define")) {
      problems.push("index.ts must export Plugin.define(...)");
    }
  }

  for (const script of ["scripts/lib.mjs", "scripts/sync-pstack.mjs", "scripts/check.mjs", "scripts/install.mjs"]) {
    const full = join(ROOT, script);
    if (!existsSync(full)) {
      problems.push(`Missing ${script}`);
      continue;
    }
    try {
      execFileSync(process.execPath, ["--check", full], { stdio: "pipe" });
    } catch (err) {
      problems.push(`Syntax check failed for ${script}: ${err.stderr?.toString() || err.message}`);
    }
  }

  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(`FAIL ${problem}`);
    }
    process.exit(1);
  }

  console.log(
    `OK: ${stats.skills} skills, ${stats.commands} commands, ${stats.agents} agents verified against docs/harness/opencode.md.`,
  );
}

main();
