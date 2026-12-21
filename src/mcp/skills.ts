// PowerWiki's agent skills (mcp/skills/<name>/SKILL.md): loaded for clients
// without skill support, which get each one as an MCP prompt, and copied into a
// skills folder by `powerwiki-mcp install-skills` for those with it.

import { promises as fs } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export interface Skill {
  readonly name: string;
  readonly description: string;
  /** The SKILL.md body, without its front matter. */
  readonly body: string;
  readonly directory: string;
}

/** The skills folder of the installed package: mcp/skills, next to mcp/dist. */
export function defaultSkillsDir(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills");
}

export function parseSkill(text: string, directory: string): Skill {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) {
    throw new Error(`${directory}: SKILL.md has no front matter.`);
  }
  const fields = new Map<string, string>();
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^([a-z-]+):\s*(.*)$/.exec(line);
    if (field) {
      fields.set(field[1], field[2].trim().replace(/^(["'])(.*)\1$/, "$2"));
    }
  }
  const name = fields.get("name");
  const description = fields.get("description");
  if (!name || !description) {
    throw new Error(`${directory}: SKILL.md needs a name and a description.`);
  }
  return { name, description, body: match[2].trim(), directory };
}

export async function loadSkills(skillsDir: string = defaultSkillsDir()): Promise<Skill[]> {
  let entries: string[];
  try {
    entries = (await fs.readdir(skillsDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
  const skills: Skill[] = [];
  for (const entry of entries.sort()) {
    const directory = path.join(skillsDir, entry);
    try {
      skills.push(parseSkill(await fs.readFile(path.join(directory, "SKILL.md"), "utf8"), directory));
    } catch {
      // A folder without a SKILL.md is not a skill.
    }
  }
  return skills;
}

/** Offers each skill as an MCP prompt, for clients that don't load skills. */
export function skillPromptsExtension(skills: readonly Skill[]) {
  return (server: McpServer): void => {
    for (const skill of skills) {
      server.registerPrompt(
        skill.name,
        {
          title: skill.name.replace(/^powerwiki-/, "PowerWiki: ").replace(/-/g, " "),
          description: skill.description,
          argsSchema: { request: z.string().optional().describe("What you want done, e.g. the page and the change.") }
        },
        ({ request }) => ({
          description: skill.description,
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `${skill.body}${request ? `\n\n---\n\nFollowing the guidance above: ${request}` : ""}`
              }
            }
          ]
        })
      );
    }
  };
}

/** Copies the skills into `destination` (one folder each), replacing earlier copies. */
export async function installSkills(skills: readonly Skill[], destination: string): Promise<string[]> {
  const installed: string[] = [];
  await fs.mkdir(destination, { recursive: true });
  for (const skill of skills) {
    const target = path.join(destination, skill.name);
    await fs.rm(target, { recursive: true, force: true });
    await fs.cp(skill.directory, target, { recursive: true });
    installed.push(target);
  }
  return installed;
}
