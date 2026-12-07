import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import type { CompanyEntry, Country, Job } from "./types.js";

const tier = z.union([z.literal(1), z.literal(2), z.literal(3)]);

const companySchema = z
  .object({
    name: z.string().min(1),
    ats: z.enum(["greenhouse", "lever", "ashby", "workday", "workable", "smartrecruiters", "bamboohr", "recruitee", "rippling", "phenom", "custom"]),
    slug: z.string().min(1),
    tier,
    site: z.string().optional(),
    wd: z.number().int().optional(),
  })
  .refine((c) => c.ats !== "workday" || (c.site && c.wd !== undefined), {
    message: "workday entries need both `site` and `wd`",
    path: ["site"],
  });

const alertRuleSchema = z.object({
  name: z.string(),
  countries: z.array(z.enum(["CA", "US", "GB", "EU", "OTHER"])),
  remote_ok: z.boolean(),
  levels: z.array(z.enum(["new-grad", "early-career", "intern", "other"])),
  grad_years: z.array(z.number().int().nullable()),
  role_types: z.array(z.enum(["sde", "ml-ai", "backend", "fullstack", "infra", "data", "other"])),
  tiers: z.array(tier),
  exclude_work_auth: z.array(z.enum(["none", "restricted", "no-sponsorship", "sponsors", "unknown"])),
  max_years: z.number().int().min(0).optional(),
  min_fit: z.number().min(0).max(1).optional(),
  available_from: z.string().regex(/^\d{4}-\d{2}$/, "use YYYY-MM").optional(),
  exclude_mid_level: z.boolean().optional(),
  track: z.enum(["swe", "fin"]).optional(),
  topic_env: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  min_term_year: z.number().int().optional(),
  max_term_year: z.number().int().optional(),
  priority: z.record(z.string(), z.enum(["high", "default", "low"])),
}).refine((r) => (r.track ?? "swe") === "swe" || r.topic_env !== undefined, {
  message: "a rule for another track needs its own topic_env, or its alerts would go to the software topic",
});

export type AlertRule = {
  name: string;
  countries: Country[];
  remote_ok: boolean;
  levels: Job["level"][];
  grad_years: (number | null)[];
  role_types: Job["roleType"][];
  tiers: (1 | 2 | 3)[];
  exclude_work_auth: Job["workAuth"][];
  /** When set, a posting that asks for more years of experience than this does not match (unknown experience still matches). */
  max_years?: number;
  /** When set (YYYY-MM), a posting that needs you to start before this month does not match. */
  available_from?: string;
  /** When true, "Engineer II"-style titles (a level that usually asks for 2+ years) do not match. */
  exclude_mid_level?: boolean;
  /** When set, only postings JEV has read as new-grad level, not ruled out, and rated at or above this score match. Unrated postings never do. */
  min_fit?: number;
  /** Which track the rule is for (default swe); a rule never matches postings of the other track. */
  track?: "swe" | "fin";
  /** Environment variable holding the ntfy topic this rule's alerts go to (default NTFY_TOPIC). */
  topic_env?: string;
  /** When set, a posting whose title names a work term in an earlier year does not match (no term in the title still matches). */
  min_term_year?: number;
  max_term_year?: number;
  priority: Record<string, "high" | "default" | "low">;
};

/** Identity of a board: ats + slug (+ site for Workday, where one tenant can host several career sites). */
export const companyKey = (e: CompanyEntry): string => `${e.ats}:${e.slug.toLowerCase()}${e.site ? `:${e.site.toLowerCase()}` : ""}`;

const readYaml = (path: string): unknown => parse(readFileSync(path, "utf8"));

function parseCompanies(path: string): CompanyEntry[] {
  const entries = z.array(companySchema).parse(readYaml(path) ?? []) as CompanyEntry[];
  const seen = new Set<string>();
  for (const e of entries) {
    const key = companyKey(e);
    if (seen.has(key)) throw new Error(`duplicate company entry: ${key}`);
    seen.add(key);
  }
  return entries;
}

/** Curated companies, followed by auto-discovered boards from the sibling companies.auto.yml (curated entries win). */
export function loadCompanies(path = "config/companies.yml"): CompanyEntry[] {
  const curated = parseCompanies(path);
  const autoPath = join(dirname(path), "companies.auto.yml");
  if (!existsSync(autoPath)) return curated;
  const have = new Set(curated.map(companyKey));
  const auto = parseCompanies(autoPath).filter((c) => !have.has(companyKey(c)));
  return [...curated, ...auto];
}

export function loadAlertRules(path = "config/alerts.yml"): AlertRule[] {
  return z.array(alertRuleSchema).parse(readYaml(path) ?? []) as AlertRule[];
}

export function loadSources(path = "config/sources.yml"): Record<string, boolean> {
  return z.record(z.string(), z.boolean()).parse(readYaml(path) ?? {});
}
