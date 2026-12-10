# pstack in OpenCode

pstack skills use Cursor names. In OpenCode, read this file once per session, then map each Cursor name in a skill with the tables below. `<pstack>` means the folder that holds `skills/`, `agents/`, and `docs/`. If a Cursor field has no row, drop it and say so. Never pass a field, model slug, or value that OpenCode's tool schemas reject.

## Tools

| Cursor | OpenCode |
| --- | --- |
| `Task` | `subagent` in OpenCode v2 (or `task` in OpenCode v1). |
| `AskQuestion` | `question`. In non-interactive or headless runs where `question` is absent, ask in plain text. |
| Open a todolist, or copy steps into the todolist tool | `todowrite` (`pending`, `in_progress`, `completed`, `cancelled`). If `todowrite` is disabled in the session, keep the checklist in your reply and update it at each phase. |
| Run another pstack skill (`/name` or "the **name** skill") | Invoke the `skill` tool with `id: "<name>"`, or `read` `<pstack>/skills/<name>/SKILL.md` and follow it. When telling the user to type a command, write `/<name>`. |
| `Grep`, `Glob` | Built-in `grep` and `glob` tools (fall back to `shell` with `rg` if absent). |

## Subagent fields

| Cursor | OpenCode |
| --- | --- |
| `subagent_type: generalPurpose` | `agent: "general"` |
| `poteto-agent`, `comment-sicko` | `agent: "poteto-agent"`, `agent: "comment-sicko"` |
| The `model:` line in `poteto-agent`'s file | OpenCode's `poteto-agent` omits any Cursor model slug. Pass `model` (formatted as `providerID/modelID` or `providerID/modelID#variant`) on the `subagent` call per the Models table, or omit `model` to inherit the session model. |
| `readonly: true` | `agent: "explore"`. Also state "do not edit files" in the `prompt`, and check `git status` afterward if shell commands ran. |
| `readonly: false` | `agent: "general"`, or `agent: "poteto-agent"` inside `/poteto-mode` playbooks. |
| `environment: "cloud"` | Create or reuse an isolated git worktree via OpenCode's `opencode.worktree_create` / `opencode.worktree_list` / `opencode.worktree_remove` tools (or `git worktree add` via `shell`) and pass that worktree path and branch in the `prompt`. |
| `environment: "local"` | Omit. |
| `cloud_base_branch: <b>` | Instruct the subagent in its `prompt` to branch from or check out `<b>` first. |
| `run_in_background: true` | Omit. OpenCode v2 `subagent` always runs in the background and delivers a `<background-result kind="subagent">` message when idle. Never poll or sleep. |
| `resume` | Pass `sessionID` from the prior `subagent` response to send a follow-up to that child session. In OpenCode v1 without `sessionID`, spawn a fresh subagent and paste the earlier result into its `prompt`. |
| `file_attachments` | List the absolute file paths in the `prompt`. |

## Models

OpenCode identifies models as `"providerID/modelID"` or `"providerID/modelID#variant"` (for example `anthropic/claude-opus-5-5#xhigh`, `anthropic/claude-fable-5-2#high`, `google/gemini-4-neon#xhigh`, `openai/gpt-5.6#high`). Always inspect available models via OpenCode's `opencode.models` tool (or `opencode models` via shell) rather than guessing IDs.

| Cursor | OpenCode |
| --- | --- |
| `claude-<family>-<version>-<effort>[-fast]` (any `claude-` slug) | Map to the matching configured Anthropic model in `providerID/modelID#variant` format (for example `anthropic/claude-opus-5-5#xhigh`, `anthropic/claude-sonnet-5-5#high`, or `anthropic/claude-fable-5-2#high`). Drop `-fast`. If Anthropic is not configured, omit `model` to inherit the session model and say so. |
| `gemini-<version>-<tier>-<effort>` (any `gemini-` slug) | Map to the matching configured Google model (for example `google/gemini-4-neon#xhigh` or `google/gemini-3.1-pro-preview#high`). If Google is not configured, omit `model` to inherit the session model and say so. |
| `gpt-<version>-<effort>` (any `gpt-` slug) | Map to the matching configured OpenAI model (for example `openai/gpt-5.6#high`). If OpenAI is not configured, omit `model` to inherit the session model and say so. |
| `grok-<version>` (any `grok-` slug) | Legacy Cursor slug. Map to the matching configured xAI model if available, or omit `model` to inherit the session model. |
| `auto` or `inherit-parent` | Omit `model` so the subagent inherits the session model. |
| The `pstack-models.mdc` rule, `~/.cursor/rules/pstack-models.mdc` | `~/.config/opencode/rules/pstack-models.md`. When the `opencode-pstack` plugin is installed, it injects this file into session context automatically. In file-based installs, it is loaded via `instructions` in `~/.config/opencode/opencode.json`. If not already in context, read the file directly; if missing, use the skill's mapped default. |
| A role value `<provider/model[#variant]>` or `<model> <effort>` | Pass as `model` on `subagent` if in `providerID/modelID[#variant]` form, or translate `<model> <effort>` via the rows above. |

## setup-pstack

OpenCode reads `~/.config/opencode/rules/pstack-models.md` via the `opencode-pstack` plugin context hook (or via `instructions` in `~/.config/opencode/opencode.json` in file-based installs). Follow `setup-pstack` with these changes:

- Detect. Inspect available models using OpenCode's `opencode.models` tool (or `opencode models` via shell). Record real models as `providerID/modelID#variant` (or `providerID/modelID` when no reasoning variant applies).
- Defaults. Map each upstream default role (`claude-`, `gemini-`, `gpt-`, `grok-`) to the best matching available model across the user's configured providers, using `inherit-parent` for any vendor not configured.
- Write. Overwrite `~/.config/opencode/rules/pstack-models.md` with no YAML frontmatter: keep the comment header, `# defaults: 3`, `# budget: <label> (<effort>)`, and one `role: <value>` line per role. Never put role lines in `AGENTS.md` or `CLAUDE.md`. If using a file-based install (without the v2 plugin), ensure `~/.config/opencode/rules/pstack-models.md` is listed under `instructions` in `~/.config/opencode/opencode.json`.

## Paths

| Cursor | OpenCode |
| --- | --- |
| `.cursor/skills/`, `~/.cursor/skills/` | `.opencode/skills/`, `~/.config/opencode/skills/` |
| `~/.cursor/plugins/`, `.cursor-plugin/plugin.json` | `<pstack>` (the `opencode-pstack` bundle directory) and `plugin.json` |
| `.cursor/rules/*.mdc`, always-applied rules | `AGENTS.md` (project or `~/.config/opencode/AGENTS.md`) or `instructions` in `opencode.json`. The model rule is the exception at `~/.config/opencode/rules/pstack-models.md` (see Models). |
| `https://github.com/cursor/plugins/blob/main/pstack/<path>` | `<pstack>/<path>` when that file exists locally. Read the local copy instead of fetching it; give the user the GitHub URL only when they ask for a link. |
| Transcripts in `~/.cursor/projects/<slug>/agent-transcripts/` | OpenCode stores sessions in SQLite (`~/.local/share/opencode/opencode.db`, or `$XDG_DATA_HOME/opencode/opencode.db`). When `sqlite_fts` is enabled, query past sessions with `opencode.session.search` (defaults to `scope: "project"`) and read messages with `opencode.session.read`. Otherwise (or in OpenCode v1), use `opencode session list --format json` and `opencode session export <sessionID>` via `shell`. |

## Past sessions (`recall`, `automate-me`, `session-pickup`)

When a pstack skill instructs you or subagents to mine `~/.cursor/projects/<slug>/agent-transcripts/` with `ls -t` or `grep`:

- Do not look for `.jsonl` files under `~/.cursor/projects/`. Use OpenCode's session history instead.
- **Preferred (when `opencode.session.search` and `opencode.session.read` are available):** keep searches scoped to the active project (`scope: "project"`, or pass `directory`) unless the user explicitly asks across projects (`scope: "all"`). Call `opencode.session.search` without `query` to list sessions newest-first, or with `query` for full-text search, then call `opencode.session.read({ sessionID, messageID })` to inspect messages (including pre-compaction history).
- **Fallback (when `sqlite_fts` is off or in OpenCode v1):** run `opencode session list --format json` via `shell` to list the current project's top-level sessions newest-first, and `opencode session export <sessionID>` to read a session's messages.
- Cite findings by OpenCode `sessionID` instead of Cursor chat UUID.

## Cursor-only features

OpenCode has no Bugbot, Cursor cloud agents, `cursor-team-kit`, or Cursor built-in PR tool. When a step requires a Cursor-only feature with no OpenCode equivalent, write one line in your reply: `Skipped in OpenCode: <step>. <reason>.`, then continue to the next step. Do not stop, ask, or retry. When a later step needs a value the skipped step would have produced, leave a placeholder and name it in that line.

| Cursor | OpenCode |
| --- | --- |
| Cursor Automations: routines, `update_state` routine calls, `api2.cursor.sh/automations` webhooks, routine wakes, and `SendToUser` secret requests | Skip with the line unless the user explicitly asks to configure OpenCode's native `automations` tool instead. |
| Bugbot | Bugbot comments on a GitHub PR are ordinary review threads, so triage them with `gh`. Skip any step that starts, waits for, or configures Bugbot when the PR has no Bugbot check or comment. |
| Cursor cloud agents | `environment: "cloud"` maps to a local git worktree (see Subagent fields). Skip any step that requires the Cursor cloud agent dashboard or remote VM. |
| A built-in PR tool | Use `gh pr create` (or the forge CLI named in the step). This is not a skip, so write no skip line. |
| `cursor-team-kit` skills (`/deslop`, `control-ui`, `control-cli`) | Run the repository's own lint/test/browser checks directly if `cursor-team-kit` is absent, or skip with the line if no equivalent exists. |
