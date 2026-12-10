import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFrontmatter, validateBundle } from "../scripts/lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("parseFrontmatter parses colons, quotes, and booleans", () => {
  const md = [
    "---",
    "name: poteto-mode",
    "description: \"poteto's style: concise, verified work\"",
    "disable-model-invocation: true",
    "---",
    "",
    "# Poteto mode",
    "",
    "Body text.",
  ].join("\n");

  const { data, body } = parseFrontmatter(md);
  assert.equal(data.name, "poteto-mode");
  assert.equal(data.description, "poteto's style: concise, verified work");
  assert.equal(data["disable-model-invocation"], true);
  assert.match(body, /^# Poteto mode/m);
});

test("validateBundle passes on synced bundle", () => {
  const result = validateBundle(ROOT);
  assert.equal(result.ok, true, `Validation problems:\n${result.problems.join("\n")}`);
  assert.ok(result.stats.skills > 0, "Expected at least one synced skill");
  assert.ok(result.stats.commands > 0, "Expected at least one generated command");
  assert.ok(result.stats.agents >= 2, "Expected poteto-agent and comment-sicko");
});

test("upstream.json and transformed agents stay consistent and free of Cursor slugs", () => {
  const upstream = JSON.parse(readFileSync(join(ROOT, "upstream.json"), "utf8"));
  assert.ok(upstream.skills.includes("poteto-mode"));
  assert.ok(upstream.skills.includes("setup-pstack"));
  assert.ok(upstream.commands.includes("poteto-mode"));
  assert.ok(!upstream.commands.some((name) => name.startsWith("principle-")));
  assert.ok(upstream.agents.includes("poteto-agent"));
  assert.ok(upstream.agents.includes("comment-sicko"));

  const potetoAgent = readFileSync(join(ROOT, "bundle", "agents", "poteto-agent.md"), "utf8");
  assert.doesNotMatch(potetoAgent, /^is_background:/m);
  assert.doesNotMatch(potetoAgent, /^model:\s*claude-/m);
  assert.match(potetoAgent, /^mode:\s*subagent$/m);
});

test("validateBundle catches unmapped Cursor terms introduced in a skill", () => {
  const scratch = mkdtempSync(join(tmpdir(), "opencode-pstack-test-"));
  try {
    cpSync(join(ROOT, "bundle"), join(scratch, "bundle"), { recursive: true });
    cpSync(join(ROOT, "docs"), join(scratch, "docs"), { recursive: true });
    cpSync(join(ROOT, "upstream.json"), join(scratch, "upstream.json"));

    // Remove `AskQuestion` from the scratch adapter copy to simulate a newly added unmapped term.
    const adapterPath = join(scratch, "docs", "harness", "opencode.md");
    const strippedAdapter = readFileSync(adapterPath, "utf8").replaceAll("AskQuestion", "RemovedTerm");
    writeFileSync(adapterPath, strippedAdapter);
    writeFileSync(join(scratch, "bundle", "docs", "harness", "opencode.md"), strippedAdapter);

    const result = validateBundle(scratch);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((p) => p.includes("`AskQuestion`")));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("install.mjs installs into a target directory and uninstalls cleanly", () => {
  const target = mkdtempSync(join(tmpdir(), "opencode-pstack-install-"));
  try {
    execFileSync(process.execPath, [join(ROOT, "scripts", "install.mjs"), "--target", target], {
      stdio: "pipe",
    });

    assert.ok(existsSync(join(target, "skills", "poteto-mode", "SKILL.md")));
    assert.ok(existsSync(join(target, "pstack", "docs", "harness", "opencode.md")));
    assert.ok(existsSync(join(target, "agents", "poteto-agent.md")));
    assert.ok(existsSync(join(target, "commands", "poteto-mode.md")));
    assert.ok(existsSync(join(target, ".opencode-pstack-manifest.json")));

    const installedAgent = readFileSync(join(target, "agents", "poteto-agent.md"), "utf8");
    assert.doesNotMatch(installedAgent, /\{\{PSTACK_ROOT\}\}/);
    assert.ok(installedAgent.includes(join(target, "skills", "poteto-mode", "SKILL.md")));

    const installedSkill = readFileSync(join(target, "skills", "poteto-mode", "SKILL.md"), "utf8");
    assert.ok(installedSkill.includes("../../pstack/docs/harness/opencode.md"));

    execFileSync(process.execPath, [join(ROOT, "scripts", "install.mjs"), "--target", target, "--uninstall"], {
      stdio: "pipe",
    });
    assert.equal(existsSync(join(target, "skills", "poteto-mode", "SKILL.md")), false);
    assert.equal(existsSync(join(target, ".opencode-pstack-manifest.json")), false);
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
});

test("opencode.md uses verified OpenCode v2.5.1 tool names and current model examples", () => {
  const adapter = readFileSync(join(ROOT, "docs", "harness", "opencode.md"), "utf8");
  assert.doesNotMatch(adapter, /\bsession-search\b/);
  assert.doesNotMatch(adapter, /\bopencode export\b/);

  for (const required of [
    "opencode.session.search",
    "opencode.session.read",
    "opencode.models",
    "opencode session list",
    "opencode session export",
    "anthropic/claude-opus-5-5",
    "google/gemini-4-neon",
    "openai/gpt-5.6",
  ]) {
    assert.ok(adapter.includes(required), `Expected docs/harness/opencode.md to include ${required}`);
  }
});

test("package.json has zero runtime or peer dependencies so Git installs pull no npm packages", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.peerDependencies, undefined);
});
