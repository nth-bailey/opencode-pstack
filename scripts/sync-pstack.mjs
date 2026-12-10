#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ADAPTER_LINE,
  ADAPTER_REL,
  classifySkill,
  LINK_RE,
  parseFrontmatter,
  RESERVED_COMMANDS,
  serializeFrontmatter,
  validateBundle,
  walk,
} from "./lib.mjs";

const UPSTREAM_REPO = "https://github.com/cursor/plugins.git";
const UPSTREAM_GITHUB = "https://github.com/cursor/plugins";
const UPSTREAM_SUBPATH = "pstack";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const opts = {
    ref: "main",
    upstreamDir: undefined,
    allowCheckFailure: false,
    reportPath: undefined,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: node scripts/sync-pstack.mjs [options]",
          "",
          "Options:",
          "  --ref <branch|tag|sha>     Upstream ref to sync (default: main)",
          "  --upstream-dir <path>      Use a local cursor/plugins checkout instead of cloning",
          "  --allow-check-failure      Write bundle even if validation fails (for CI PR reporting)",
          "  --report <path>            Write JSON sync summary report to <path>",
        ].join("\n"),
      );
      process.exit(0);
    }
    if (arg === "--ref" && argv[i + 1]) {
      opts.ref = argv[++i];
    } else if (arg === "--upstream-dir" && argv[i + 1]) {
      opts.upstreamDir = argv[++i];
    } else if (arg === "--allow-check-failure") {
      opts.allowCheckFailure = true;
    } else if (arg === "--report" && argv[i + 1]) {
      opts.reportPath = argv[++i];
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return opts;
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

async function resolveUpstreamRef(ref) {
  if (/^[0-9a-f]{40}$/i.test(ref)) return ref;
  try {
    const url = `https://api.github.com/repos/cursor/plugins/commits?path=${UPSTREAM_SUBPATH}&sha=${encodeURIComponent(ref)}&per_page=1`;
    const res = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "opencode-pstack-sync",
        ...(process.env.GH_TOKEN ? { Authorization: `Bearer ${process.env.GH_TOKEN}` } : {}),
      },
    });
    if (res.ok) {
      const commits = await res.json();
      if (Array.isArray(commits) && commits[0]?.sha) {
        return commits[0].sha;
      }
    }
  } catch {
    // Fall back to fetching the ref directly if offline or rate-limited.
  }
  return ref;
}

function fetchUpstream(ref) {
  const work = mkdtempSync(join(tmpdir(), "opencode-pstack-sync-"));
  const checkout = join(work, "upstream");
  mkdirSync(checkout, { recursive: true });
  git(checkout, ["init", "--quiet"]);
  git(checkout, ["remote", "add", "origin", UPSTREAM_REPO]);
  git(checkout, ["config", "core.sparseCheckout", "true"]);
  writeFileSync(join(checkout, ".git", "info", "sparse-checkout"), `${UPSTREAM_SUBPATH}/\n`);
  git(checkout, ["fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", ref]);
  git(checkout, ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
  const commit = git(checkout, ["rev-parse", "HEAD"]);
  const commitDate = new Date(git(checkout, ["show", "-s", "--format=%cI", "HEAD"])).toISOString();
  return { work, checkout, commit, commitDate };
}

function transformAgent(fileName, rawContent) {
  const { data, body } = parseFrontmatter(rawContent);
  const name = String(data.name || fileName.replace(/\.md$/, ""));
  const description = String(data.description || `${name} subagent`);

  // Strip Cursor-only fields (is_background, Cursor model slugs) and enforce OpenCode subagent mode.
  const nextData = {
    name,
    description,
    mode: "subagent",
  };
  if (
    typeof data.model === "string" &&
    data.model.includes("/") &&
    !/^(claude-|gemini-|gpt-|grok-)/.test(data.model)
  ) {
    nextData.model = data.model;
  }

  let nextBody = body.trim();
  if (name === "poteto-agent") {
    const cursorSearchPattern =
      /With no path, before any other work, search `~\/\.cursor\/plugins\/`[\s\S]*?If no such file exists, stop and tell your parent\./;
    const opencodeSearchReplacement =
      "With no path, before any other work, read `{{PSTACK_ROOT}}/skills/poteto-mode/SKILL.md` (or search `.opencode/skills/poteto-mode/SKILL.md` and `~/.config/opencode/skills/poteto-mode/SKILL.md`). " +
      "Read `{{PSTACK_ROOT}}/docs/harness/opencode.md` once per session to map Cursor tool and model names to OpenCode. " +
      "If no `poteto-mode/SKILL.md` file exists, stop and tell your parent.";
    if (cursorSearchPattern.test(nextBody)) {
      nextBody = nextBody.replace(cursorSearchPattern, opencodeSearchReplacement);
    } else {
      nextBody = `${nextBody}\n\nRead \`{{PSTACK_ROOT}}/docs/harness/opencode.md\` once per session to map Cursor tool and model names to OpenCode.`;
    }
  }

  return `${serializeFrontmatter(nextData)}\n\n${nextBody}\n`;
}

function buildCommandMarkdown(skillName, description) {
  const fm = serializeFrontmatter({ description });
  return [
    fm,
    "",
    `Read and follow the \`${skillName}\` skill at \`{{PSTACK_ROOT}}/skills/${skillName}/SKILL.md\`.`,
    "If that skill references the OpenCode adapter, read `{{PSTACK_ROOT}}/docs/harness/opencode.md` once per session first.",
    "",
    "$ARGUMENTS",
    "",
  ].join("\n");
}

function rewriteOmittedLinks(pstackDir, bundleDir) {
  const resolveInPstack = (fromBundleRel, href) => {
    const target = href.replace(/[#?].*/, "");
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/")) return undefined;
    const pstackRel = posix.join(posix.dirname(fromBundleRel), target).replace(/\/$/, "");
    if (!pstackRel || pstackRel === "." || pstackRel === ".." || pstackRel.startsWith("../")) return undefined;
    return existsSync(join(pstackDir, pstackRel)) ? pstackRel : undefined;
  };

  for (const filePath of walk(bundleDir).filter((p) => p.endsWith(".md"))) {
    const rel = relative(bundleDir, filePath).replaceAll("\\", "/");
    if (rel === ADAPTER_REL) continue;
    const original = readFileSync(filePath, "utf8");
    const updated = original.replace(LINK_RE, (fullMatch, href) => {
      const target = resolveInPstack(rel, href);
      if (!target) return fullMatch;
      if (existsSync(join(bundleDir, target))) return fullMatch;
      const kind = statSync(join(pstackDir, target)).isDirectory() ? "tree" : "blob";
      const suffixStart = href.search(/[#?]|$/);
      const suffix = suffixStart >= 0 ? href.slice(suffixStart) : "";
      return `](${UPSTREAM_GITHUB}/${kind}/main/${UPSTREAM_SUBPATH}/${target}${suffix})`;
    });
    if (updated !== original) {
      writeFileSync(filePath, updated);
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const previousUpstreamPath = join(ROOT, "upstream.json");
  const previousUpstream = existsSync(previousUpstreamPath)
    ? JSON.parse(readFileSync(previousUpstreamPath, "utf8"))
    : null;

  let tempWork = null;
  let upstreamRoot;
  let commit;
  let commitDate;

  try {
    if (opts.upstreamDir) {
      upstreamRoot = opts.upstreamDir;
      commit = git(upstreamRoot, ["rev-parse", "HEAD"]);
      commitDate = new Date(git(upstreamRoot, ["show", "-s", "--format=%cI", "HEAD"])).toISOString();
    } else {
      const targetRef = await resolveUpstreamRef(opts.ref);
      const fetched = fetchUpstream(targetRef);
      tempWork = fetched.work;
      upstreamRoot = fetched.checkout;
      commit = fetched.commit;
      commitDate = fetched.commitDate;
    }

    const pstackDir = join(upstreamRoot, UPSTREAM_SUBPATH);
    if (!existsSync(join(pstackDir, "skills"))) {
      throw new Error(`Expected ${UPSTREAM_SUBPATH}/skills inside upstream checkout at ${commit}`);
    }

    const pluginMeta = JSON.parse(readFileSync(join(pstackDir, "plugin.json"), "utf8"));
    const stagingDir = mkdtempSync(join(tmpdir(), "opencode-pstack-bundle-"));
    try {
      const stageBundle = join(stagingDir, "bundle");
      mkdirSync(stageBundle, { recursive: true });

      cpSync(join(pstackDir, "skills"), join(stageBundle, "skills"), { recursive: true });
      if (existsSync(join(pstackDir, "docs", "guide"))) {
        cpSync(join(pstackDir, "docs", "guide"), join(stageBundle, "docs", "guide"), { recursive: true });
      }
      cpSync(join(pstackDir, "README.md"), join(stageBundle, "README.md"));
      cpSync(join(pstackDir, "LICENSE"), join(stageBundle, "LICENSE"));
      cpSync(join(pstackDir, "plugin.json"), join(stageBundle, "plugin.json"));
      mkdirSync(join(stageBundle, "docs", "harness"), { recursive: true });
      cpSync(join(ROOT, ADAPTER_REL), join(stageBundle, ADAPTER_REL));

      const skillsDir = join(stageBundle, "skills");
      const skillNames = readdirSync(skillsDir)
        .filter((name) => existsSync(join(skillsDir, name, "SKILL.md")))
        .sort();

      // Classify and inject the OpenCode adapter line before copying links/commands.
      let wrappedCount = 0;
      const commandNames = [];
      mkdirSync(join(stageBundle, "commands"), { recursive: true });

      for (const skill of skillNames) {
        const skillDir = join(skillsDir, skill);
        const skillMdPath = join(skillDir, "SKILL.md");
        const raw = readFileSync(skillMdPath, "utf8");
        const { wrap } = classifySkill(skillDir, skill, skillNames);
        if (wrap) {
          const updated = raw.replace(/^(# .*)\n+/m, `$1\n\n${ADAPTER_LINE}\n\n`);
          writeFileSync(skillMdPath, updated);
          wrappedCount++;
        }

        if (!skill.startsWith("principle-") && !RESERVED_COMMANDS.has(skill)) {
          const { data } = parseFrontmatter(raw);
          const desc = String(data.description || `Run the ${skill} skill`);
          writeFileSync(join(stageBundle, "commands", `${skill}.md`), buildCommandMarkdown(skill, desc));
          commandNames.push(skill);
        }
      }

      // Transform agents
      const upstreamAgentsDir = join(pstackDir, "agents");
      const stageAgentsDir = join(stageBundle, "agents");
      mkdirSync(stageAgentsDir, { recursive: true });
      const agentNames = [];
      if (existsSync(upstreamAgentsDir)) {
        for (const file of readdirSync(upstreamAgentsDir).sort()) {
          if (!file.endsWith(".md")) continue;
          const raw = readFileSync(join(upstreamAgentsDir, file), "utf8");
          const transformed = transformAgent(file, raw);
          writeFileSync(join(stageAgentsDir, file), transformed);
          agentNames.push(file.replace(/\.md$/, ""));
        }
      }

      // Rewrite relative links that point to upstream files omitted from bundle/ (e.g. assets/, automations/, docs/harness/claude-code.md)
      rewriteOmittedLinks(pstackDir, stageBundle);

      // Clean unwanted OS/build artifacts if any slipped in from upstream
      for (const p of walk(stageBundle)) {
        if (p.endsWith(".DS_Store")) rmSync(p, { force: true });
      }

      // Atomically swap bundle/
      const targetBundle = join(ROOT, "bundle");
      rmSync(targetBundle, { recursive: true, force: true });
      cpSync(stageBundle, targetBundle, { recursive: true });

      // Preserve executable permissions from staging (cpSync on some platforms can normalize permissions)
      for (const stagedPath of walk(stageBundle)) {
        const mode = statSync(stagedPath).mode;
        if ((mode & 0o111) !== 0) {
          chmodSync(join(targetBundle, relative(stageBundle, stagedPath)), 0o755);
        }
      }

      const upstreamData = {
        repository: UPSTREAM_REPO,
        path: UPSTREAM_SUBPATH,
        branch: opts.ref === commit && previousUpstream?.branch ? previousUpstream.branch : opts.ref === commit ? "main" : opts.ref,
        commit,
        version: pluginMeta.version,
        commitDate,
        skills: skillNames,
        commands: commandNames.sort(),
        agents: agentNames.sort(),
      };
      writeFileSync(previousUpstreamPath, `${JSON.stringify(upstreamData, null, 2)}\n`);

      const validation = validateBundle(ROOT);
      const prevSkills = new Set(previousUpstream?.skills ?? []);
      const nextSkills = new Set(skillNames);
      const addedSkills = skillNames.filter((s) => !prevSkills.has(s));
      const removedSkills = [...prevSkills].filter((s) => !nextSkills.has(s));

      const report = {
        oldCommit: previousUpstream?.commit ?? null,
        newCommit: commit,
        oldVersion: previousUpstream?.version ?? null,
        newVersion: pluginMeta.version,
        wrappedSkills: wrappedCount,
        addedSkills,
        removedSkills,
        checksOk: validation.ok,
        problems: validation.problems,
        stats: validation.stats,
      };

      if (opts.reportPath) {
        writeFileSync(opts.reportPath, `${JSON.stringify(report, null, 2)}\n`);
      }

      console.log(
        `Synced pstack v${pluginMeta.version} (${commit.slice(0, 7)}): ${skillNames.length} skills (${wrappedCount} with adapter note), ${commandNames.length} commands, ${agentNames.length} agents.`,
      );
      if (!validation.ok) {
        for (const p of validation.problems) console.error(`FAIL ${p}`);
        if (!opts.allowCheckFailure) process.exit(1);
      }
    } finally {
      rmSync(stagingDir, { recursive: true, force: true });
    }
  } finally {
    if (tempWork) rmSync(tempWork, { recursive: true, force: true });
  }
}

main();
