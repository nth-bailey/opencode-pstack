import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative } from "node:path";

export const ADAPTER_REL = "docs/harness/opencode.md";
export const ROUTE_KEY = "Run another pstack skill";
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const RESERVED_COMMANDS = new Set(["init", "review"]);
export const LINK_RE = /\]\(([^)\s]+)\)/g;

export const TERMS = [
  { key: "`Task`", re: /`Task`|\bTask (tool|subagent|call)/ },
  { key: "`AskQuestion`", re: /AskQuestion/ },
  { key: "todolist", re: /\btodo ?list\b/i },
  { key: "generalPurpose", re: /generalPurpose/ },
  { key: "poteto-agent", re: /poteto-agent/ },
  { key: "comment-sicko", re: /comment-sicko/ },
  { key: "`readonly: true`", re: /readonly: (true|false)|readonly\/Ask/ },
  { key: "`environment: \"cloud\"`", re: /environment: "(cloud|local)"/ },
  { key: "cloud_base_branch", re: /cloud_base_branch/ },
  { key: "`run_in_background: true`", re: /run_in_background/ },
  { key: "`resume`", re: /`resume`/ },
  { key: "`file_attachments`", re: /file_attachments/ },
  { key: "claude-", re: /\bclaude-[a-z]+-\d/ },
  { key: "gemini-", re: /\bgemini-\d/ },
  { key: "grok-", re: /\bgrok-\d/ },
  { key: "gpt-", re: /\bgpt-\d/ },
  { key: "inherit-parent", re: /inherit-parent/ },
  { key: "pstack-models.mdc", re: /pstack-models\.mdc/ },
  { key: ".cursor/skills/", re: /\.cursor\/skills/ },
  { key: "~/.cursor/plugins/", re: /\.cursor\/plugins|\.cursor-plugin/ },
  { key: ".cursor/rules/", re: /\.cursor\/rules|always-applied rule/ },
  { key: "agent-transcripts", re: /agent-transcripts|\.cursor\/projects/ },
  {
    key: "Cursor-only features",
    re: /Bugbot|Cursor [Aa]utomation|cursor\.(sh|com)\/automations|[Cc]loud [Aa]gent|built-in PR tool|cursor-team-kit/,
  },
];

export function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      if (name === ".DS_Store" || name === "node_modules") return [];
      const fullPath = join(dir, name);
      return statSync(fullPath).isDirectory() ? walk(fullPath) : [fullPath];
    });
}

function unquoteScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    const inner = trimmed.slice(1, -1);
    if (trimmed.startsWith('"')) {
      return inner.replace(/\\"/g, '"').replace(/\\n/g, "\n").replace(/\\\\/g, "\\");
    }
    return inner.replace(/''/g, "'");
  }
  return trimmed;
}

/**
 * Lightweight zero-dependency YAML frontmatter parser for SKILL.md and agent/*.md files.
 */
export function parseFrontmatter(markdown) {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!match) {
    return { data: {}, body: normalized, rawFrontmatter: "" };
  }
  const rawFrontmatter = match[1];
  const body = normalized.slice(match[0].length);
  const data = {};
  const lines = rawFrontmatter.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const kv = line.match(/^([A-Za-z0-9_-]+):(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const rest = kv[2].trim();

    if (rest === "|" || rest === ">") {
      const folded = rest === ">";
      const block = [];
      let baseIndent = null;
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        if (!next.trim()) {
          block.push("");
          i++;
          continue;
        }
        const indentMatch = next.match(/^(\s+)/);
        if (!indentMatch) break;
        if (baseIndent === null) baseIndent = indentMatch[1].length;
        block.push(next.slice(Math.min(baseIndent, indentMatch[1].length)));
        i++;
      }
      const joined = folded
        ? block
            .join("\n")
            .replace(/([^\n])\n([^\n])/g, "$1 $2")
            .trim()
        : block.join("\n").trim();
      data[key] = joined;
      continue;
    }

    data[key] = unquoteScalar(rest);
  }

  return { data, body, rawFrontmatter };
}

export function serializeFrontmatter(data) {
  const lines = ["---"];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (typeof value === "boolean") {
      lines.push(`${key}: ${value}`);
      continue;
    }
    const str = String(value);
    if (/[:#\n"']/.test(str) || str.startsWith(" ") || str.endsWith(" ")) {
      lines.push(`${key}: ${JSON.stringify(str)}`);
    } else {
      lines.push(`${key}: ${str}`);
    }
  }
  lines.push("---");
  return lines.join("\n");
}

export function classifySkill(skillDir, skillName, allSkillNames) {
  const others = allSkillNames.filter((name) => name !== skillName).join("|");
  const route = others
    ? new RegExp(`the \\*\\*(?<bold>${others})\\*\\* skill|\`/(?<command>${others})\``, "g")
    : null;
  const linksToSkill = (line, name) => line.includes(`(../${name}/`);
  const namesBareSkill = (line) =>
    route !== null &&
    [...line.matchAll(route)].some(({ groups }) => !linksToSkill(line, groups.bold ?? groups.command));

  const usesCursorNames = new Set();
  for (const filePath of walk(skillDir).filter((p) => p.endsWith(".md"))) {
    const text = readFileSync(filePath, "utf8");
    for (const term of TERMS) {
      if (term.re.test(text)) usesCursorNames.add(term.key);
    }
    if (text.split("\n").some(namesBareSkill)) {
      usesCursorNames.add(ROUTE_KEY);
    }
  }

  const skillMdPath = join(skillDir, "SKILL.md");
  const skillText = existsSync(skillMdPath) ? readFileSync(skillMdPath, "utf8") : "";
  const wrap = usesCursorNames.size > 0 && /^# /m.test(skillText);
  return { usesCursorNames, wrap };
}

export const ADAPTER_LINE =
  `In OpenCode, read [the OpenCode adapter](../../${ADAPTER_REL}) once per session before you follow this skill. ` +
  "It maps the Cursor names in pstack skills to OpenCode.";

export function resolveRelativeLink(fromBundleRelPath, href, rootDir) {
  const target = href.replace(/[#?].*/, "");
  if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/")) {
    return undefined;
  }
  const resolved = posix.join(posix.dirname(fromBundleRelPath), target).replace(/\/$/, "");
  if (!resolved || resolved === ".") return ".";
  if (resolved === ".." || resolved.startsWith("../")) {
    return resolved;
  }
  return existsSync(join(rootDir, resolved)) ? resolved : `MISSING:${resolved}`;
}

export function validateBundle(rootDir) {
  const problems = [];
  const bundleDir = join(rootDir, "bundle");
  const upstreamPath = join(rootDir, "upstream.json");
  const rootAdapterPath = join(rootDir, ADAPTER_REL);
  const bundleAdapterPath = join(bundleDir, ADAPTER_REL);

  if (!existsSync(rootAdapterPath)) {
    problems.push(`Missing adapter at ${ADAPTER_REL}`);
  }
  if (!existsSync(bundleAdapterPath)) {
    problems.push(`Missing bundled adapter at bundle/${ADAPTER_REL}`);
  }
  if (existsSync(rootAdapterPath) && existsSync(bundleAdapterPath)) {
    const rootAdapter = readFileSync(rootAdapterPath, "utf8");
    const bundleAdapter = readFileSync(bundleAdapterPath, "utf8");
    if (rootAdapter !== bundleAdapter) {
      problems.push(`bundle/${ADAPTER_REL} is out of sync with ${ADAPTER_REL}`);
    }
  }

  if (!existsSync(upstreamPath)) {
    problems.push("Missing upstream.json");
    return { ok: false, problems, stats: {} };
  }

  let upstream;
  try {
    upstream = JSON.parse(readFileSync(upstreamPath, "utf8"));
  } catch (err) {
    problems.push(`Invalid upstream.json: ${err.message}`);
    return { ok: false, problems, stats: {} };
  }

  for (const field of ["repository", "path", "branch", "commit", "version", "commitDate", "skills", "commands", "agents"]) {
    if (upstream[field] === undefined) {
      problems.push(`upstream.json missing field ${field}`);
    }
  }

  const skillsDir = join(bundleDir, "skills");
  if (!existsSync(skillsDir)) {
    problems.push("Missing bundle/skills directory");
    return { ok: false, problems, stats: {} };
  }

  const skillDirs = readdirSync(skillsDir)
    .filter((name) => statSync(join(skillsDir, name)).isDirectory())
    .sort();

  const adapterText = existsSync(rootAdapterPath) ? readFileSync(rootAdapterPath, "utf8") : "";
  const termUsers = new Map();

  for (const skill of skillDirs) {
    const skillPath = join(skillsDir, skill);
    const skillMd = join(skillPath, "SKILL.md");
    if (!existsSync(skillMd)) {
      problems.push(`bundle/skills/${skill} is missing SKILL.md`);
      continue;
    }
    if (!SKILL_NAME.test(skill) || skill.length > 64) {
      problems.push(`bundle/skills/${skill} is not lowercase words joined by hyphens (<= 64 chars)`);
    }
    const raw = readFileSync(skillMd, "utf8");
    const { data, body } = parseFrontmatter(raw);
    if (data.name !== skill) {
      problems.push(`bundle/skills/${skill}/SKILL.md has name ${JSON.stringify(data.name ?? "")}, expected ${skill}`);
    }
    if (!data.description || typeof data.description !== "string") {
      problems.push(`bundle/skills/${skill}/SKILL.md is missing description`);
    }

    const { usesCursorNames, wrap } = classifySkill(skillPath, skill, skillDirs);
    if (usesCursorNames.size > 0 && !/^# /m.test(body)) {
      problems.push(`bundle/skills/${skill}/SKILL.md uses Cursor names but has no H1`);
    }
    if (wrap && !body.includes(ADAPTER_REL)) {
      problems.push(`bundle/skills/${skill}/SKILL.md is missing the injected OpenCode adapter line`);
    }
    for (const key of usesCursorNames) {
      termUsers.set(key, [...(termUsers.get(key) ?? []), skill]);
    }
  }

  for (const [key, using] of termUsers) {
    if (!adapterText.includes(key)) {
      problems.push(`OpenCode adapter (${ADAPTER_REL}) has no row/coverage for ${key}, used by ${using.join(", ")}`);
    }
  }

  // Validate relative links in every markdown file in bundle/
  for (const filePath of walk(bundleDir).filter((p) => p.endsWith(".md"))) {
    const rel = relative(bundleDir, filePath).replaceAll("\\", "/");
    const text = readFileSync(filePath, "utf8");
    for (const [, href] of text.matchAll(LINK_RE)) {
      const target = resolveRelativeLink(rel, href, bundleDir);
      if (!target) continue;
      if (target.startsWith("MISSING:") || target === ".." || target.startsWith("../")) {
        problems.push(`bundle/${rel} has dangling relative link (${href} -> ${target})`);
      }
    }
  }

  // Validate agents
  const agentsDir = join(bundleDir, "agents");
  const agentFiles = existsSync(agentsDir)
    ? readdirSync(agentsDir)
        .filter((name) => name.endsWith(".md"))
        .sort()
    : [];
  const agentNames = agentFiles.map((f) => f.replace(/\.md$/, "")).sort();

  for (const file of agentFiles) {
    const raw = readFileSync(join(agentsDir, file), "utf8");
    const { data, rawFrontmatter } = parseFrontmatter(raw);
    if (!data.name) problems.push(`bundle/agents/${file} missing frontmatter name`);
    if (!data.description) problems.push(`bundle/agents/${file} missing frontmatter description`);
    if (data.mode !== "subagent") problems.push(`bundle/agents/${file} must have mode: subagent`);
    if (/^is_background:/m.test(rawFrontmatter)) {
      problems.push(`bundle/agents/${file} still contains Cursor-only is_background field`);
    }
    if (/^model:\s*(claude-|gemini-|gpt-|grok-)/m.test(rawFrontmatter)) {
      problems.push(`bundle/agents/${file} still contains a Cursor model slug`);
    }
  }

  // Validate commands match non-principle skills
  const expectedCommands = skillDirs.filter((s) => !s.startsWith("principle-") && !RESERVED_COMMANDS.has(s));
  const commandsDir = join(bundleDir, "commands");
  const commandFiles = existsSync(commandsDir)
    ? readdirSync(commandsDir)
        .filter((name) => name.endsWith(".md"))
        .sort()
    : [];
  const commandNames = commandFiles.map((f) => f.replace(/\.md$/, "")).sort();

  if (JSON.stringify(commandNames) !== JSON.stringify(expectedCommands)) {
    problems.push(
      `bundle/commands mismatch: expected [${expectedCommands.join(", ")}], got [${commandNames.join(", ")}]`,
    );
  }
  for (const file of commandFiles) {
    const { data } = parseFrontmatter(readFileSync(join(commandsDir, file), "utf8"));
    if (!data.description) problems.push(`bundle/commands/${file} missing frontmatter description`);
  }

  if (Array.isArray(upstream.skills) && JSON.stringify(upstream.skills) !== JSON.stringify(skillDirs)) {
    problems.push("upstream.json skills list does not match bundle/skills/");
  }
  if (Array.isArray(upstream.commands) && JSON.stringify(upstream.commands) !== JSON.stringify(commandNames)) {
    problems.push("upstream.json commands list does not match bundle/commands/");
  }
  if (Array.isArray(upstream.agents) && JSON.stringify(upstream.agents) !== JSON.stringify(agentNames)) {
    problems.push("upstream.json agents list does not match bundle/agents/");
  }

  return {
    ok: problems.length === 0,
    problems,
    stats: {
      skills: skillDirs.length,
      commands: commandNames.length,
      agents: agentNames.length,
    },
  };
}
