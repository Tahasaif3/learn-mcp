import type { McpServer } from "@modelcontextprotocol/server";
import { SkillsExtension, skillEntry, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import reviewSkill from "../skills/monthly-sales-review/SKILL.md";
import summaryFormat from "../skills/monthly-sales-review/references/summary-format.md";
import { readPlaybook, renderPlaybookSkill } from "./playbook";
import type { TenantData } from "./router";
import type { Caller } from "./tenant";

// Skills over MCP (the io.modelcontextprotocol/skills extension). The SDK answers skills/list,
// skills/get and resources/read for skill files. Two things stay with us:
//   1. WHICH skills this caller may see: the shared one for everybody, and the playbook built for
//      the caller's own company. The company comes from the verified token, never from a URI or an input.
//   2. HOW the answers may be cached: always private, with a lifetime of zero, so no shared cache can
//      hand one company's playbook to another, and a changed playbook shows at the next request.

/** Every skill of this server lives under this address. */
export const SKILL_BASE = "skill://stockroom";

/** The shared skill's files. They hold no company data and name only tools of this server. */
const SHARED_FILES: Record<string, string> = {
  "SKILL.md": reviewSkill,
  "references/summary-format.md": summaryFormat,
};

type Built = { entries: Skill[]; files: Map<string, string> };

/** What this caller's catalogue holds right now. The playbook is read fresh, so an edit shows at once. */
async function buildCatalog(caller: Caller, data: TenantData): Promise<Built> {
  const files = new Map<string, string>();
  const shared = await skillEntry("monthly-sales-review", SHARED_FILES, { baseUri: SKILL_BASE });
  for (const [path, text] of Object.entries(SHARED_FILES)) files.set(`${SKILL_BASE}/monthly-sales-review/${path}`, text);

  const playbookText = renderPlaybookSkill(await readPlaybook(data, caller.orgId));
  const playbook = await skillEntry("company-playbook", { "SKILL.md": playbookText }, { baseUri: SKILL_BASE });
  files.set(playbook.uri, playbookText);
  return { entries: [shared, playbook], files };
}

/** Attaches the skills extension to this request's server, for this request's caller only. */
export function registerSkills(server: McpServer, caller: Caller, data: TenantData): void {
  const source: SkillSource = {
    async list() {
      return { skills: (await buildCatalog(caller, data)).entries };
    },
    async get(uri) {
      return (await buildCatalog(caller, data)).entries.find((e) => e.uri === uri);
    },
    async read(uri) {
      const text = (await buildCatalog(caller, data)).files.get(uri);
      return text === undefined ? undefined : { text, mimeType: "text/markdown" };
    },
  };
  new SkillsExtension({ source, baseUri: SKILL_BASE, cacheHint: { ttlMs: 0, cacheScope: "private" } }).attach(server);
}
