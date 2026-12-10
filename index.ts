import { Agent, Plugin, Skill } from "@opencode/plugin"
import { readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import upstream from "./upstream.json" with { type: "json" }

interface FrontmatterResult {
  data: Record<string, string | boolean>
  body: string
}

function unquoteScalar(raw: string): string | boolean {
  const trimmed = raw.trim()
  if (trimmed === "true") return true
  if (trimmed === "false") return false
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    const inner = trimmed.slice(1, -1)
    if (trimmed.startsWith('"')) {
      return inner.replace(/\\"/g, '"').replace(/\\n/g, "\n").replace(/\\\\/g, "\\")
    }
    return inner.replace(/''/g, "'")
  }
  return trimmed
}

function parseFrontmatter(markdown: string): FrontmatterResult {
  const normalized = markdown.replace(/\r\n/g, "\n")
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
  if (!match) return { data: {}, body: normalized }

  const rawFrontmatter = match[1]
  const body = normalized.slice(match[0].length)
  const data: Record<string, string | boolean> = {}
  const lines = rawFrontmatter.split("\n")

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim() || line.trimStart().startsWith("#")) continue
    const kv = line.match(/^([A-Za-z0-9_-]+):(.*)$/)
    if (!kv) continue
    const key = kv[1]
    const rest = kv[2].trim()

    if (rest === "|" || rest === ">") {
      const folded = rest === ">"
      const block: string[] = []
      let baseIndent: number | null = null
      while (i + 1 < lines.length) {
        const next = lines[i + 1]
        if (!next.trim()) {
          block.push("")
          i++
          continue
        }
        const indentMatch = next.match(/^(\s+)/)
        if (!indentMatch) break
        if (baseIndent === null) baseIndent = indentMatch[1].length
        block.push(next.slice(Math.min(baseIndent, indentMatch[1].length)))
        i++
      }
      data[key] = folded
        ? block
            .join("\n")
            .replace(/([^\n])\n([^\n])/g, "$1 $2")
            .trim()
        : block.join("\n").trim()
      continue
    }

    data[key] = unquoteScalar(rest)
  }

  return { data, body }
}

function modelsRulePath(): string {
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config")
  return path.join(configHome, "opencode", "rules", "pstack-models.md")
}

async function readModelsRule(): Promise<string | undefined> {
  try {
    const content = (await readFile(modelsRulePath(), "utf8")).trim()
    return content.length > 0 ? content : undefined
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return undefined
    return undefined
  }
}

export default Plugin.define({
  id: "opencode.pstack",
  async setup(ctx) {
    const bundleUrl = new URL("./bundle/", import.meta.url)
    const bundleRoot = fileURLToPath(bundleUrl).replace(/\/$/, "")

    const loadedSkills = await Promise.all(
      upstream.skills.map(async (id) => {
        const skillUrl = new URL(`skills/${id}/SKILL.md`, bundleUrl)
        const skillPath = fileURLToPath(skillUrl)
        const { data, body } = parseFrontmatter(await readFile(skillUrl, "utf8"))
        const name = typeof data.name === "string" && data.name.length > 0 ? data.name : id
        const description = typeof data.description === "string" ? data.description : undefined
        const autoinvoke = data["disable-model-invocation"] !== true
        return {
          id,
          description,
          info: Skill.Info.make({
            id: Skill.ID.make(id),
            name: Skill.Name.make(name),
            description,
            autoinvoke,
            path: Skill.Info.fields.path.make(skillPath),
            content: body,
          }),
        }
      }),
    )

    await ctx.skill.transform((editor) => {
      for (const skill of loadedSkills) {
        if (!editor.get(skill.info.id)) {
          editor.add(skill.info)
        }
      }
    })

    const loadedAgents = await Promise.all(
      upstream.agents.map(async (id) => {
        const agentUrl = new URL(`agents/${id}.md`, bundleUrl)
        const { data, body } = parseFrontmatter(await readFile(agentUrl, "utf8"))
        const name = typeof data.name === "string" && data.name.length > 0 ? data.name : id
        const description = typeof data.description === "string" ? data.description : undefined
        const instructions = body.replaceAll("{{PSTACK_ROOT}}", bundleRoot).trim()
        return { id, name, description, instructions }
      }),
    )

    await ctx.agent.transform((editor) => {
      for (const agent of loadedAgents) {
        if (editor.get(agent.id)) continue
        editor.update(Agent.ID.make(agent.id), (item) => {
          item.name = Agent.Name.make(agent.name)
          if (agent.description) item.description = agent.description
          item.mode = "subagent"
          item.instructions = agent.instructions
        })
      }
    })

    const skillMap = new Map(loadedSkills.map((skill) => [skill.id, skill]))
    const commandList = upstream.commands
      .map((name) => skillMap.get(name))
      .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)

    await ctx.command.transform((editor) => {
      for (const cmd of commandList) {
        editor.add({
          name: cmd.id,
          description: cmd.description,
          async execute(input) {
            const skills = [...(input.prompt.skills ?? [])]
            if (!skills.some((item) => item.id === cmd.info.id)) {
              skills.push({ id: cmd.info.id })
            }
            const text = input.prompt.text.trim().length > 0 ? input.prompt.text : `Run /${cmd.id}.`
            await ctx.session.prompt({
              ...input.prompt,
              sessionID: input.sessionID,
              text,
              skills,
              delivery: input.delivery,
            })
          },
        })
      }
    })

    await ctx.session.hook("context", async (event) => {
      const rules = await readModelsRule()
      if (!rules) return
      if (event.system.some((part) => part.text.includes("# pstack model configuration"))) return
      const block = `<pstack-models path="${modelsRulePath()}">\n${rules}\n</pstack-models>`
      if (event.system.length > 0) {
        event.system[event.system.length - 1].text += `\n\n${block}`
      } else {
        event.system.push({ text: block } as (typeof event.system)[number])
      }
    })
  },
})
