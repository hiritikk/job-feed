import { describe, test, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAlertRules, loadCompanies, loadSources } from "../pipeline/config.js";

function tmpFile(name: string, content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "cfg-"));
  const p = join(dir, name);
  writeFileSync(p, content);
  return p;
}

describe("loadAlertRules", () => {
  test("default config/alerts.yml parses to the spec §7 core rule", () => {
    const [rule] = loadAlertRules();
    expect(rule).toMatchObject({ name: "core", tiers: [1, 2], grad_years: [2027, null], countries: ["CA"], remote_ok: true });
    expect(rule.exclude_work_auth).toEqual(["restricted"]);
    expect(rule.priority[1]).toBe("high");
  });
});

describe("alert rules: plain-title roles at top companies", () => {
  test("the default config has a second, quieter rule for level 'other' with a years cap", () => {
    const rules = loadAlertRules();
    expect(rules.map((r) => r.name)).toEqual(["core", "plain-title-top-companies", "high-fit", "fin-internships"]);
    expect(rules[1]).toMatchObject({ levels: ["other"], max_years: 1, tiers: [1, 2], countries: ["CA"] });
    expect(rules[2]).toMatchObject({ tiers: [1, 2], min_fit: 0.65 });
    expect(rules[2].max_years).toBeUndefined(); // JEV judges the level, so a stray number in the text does not block it
    expect(rules[0].min_fit).toBeUndefined();
    expect(rules[0].max_years).toBe(1);
  });
});

describe("loadCompanies", () => {
  test("parses valid entries", () => {
    const p = tmpFile("c.yml", "- { name: Stripe, ats: greenhouse, slug: stripe, tier: 1 }\n- { name: NVIDIA, ats: workday, slug: nvidia, tier: 1, site: NVIDIAExternalCareerSite, wd: 5 }\n");
    expect(loadCompanies(p)).toHaveLength(2);
  });
  test("unknown ats throws an error naming the field", () => {
    const p = tmpFile("c.yml", "- { name: X, ats: taleo, slug: x, tier: 1 }\n");
    expect(() => loadCompanies(p)).toThrow(/ats/);
  });
  test("ats: custom is accepted for employers served by a bespoke adapter", () => {
    const p = tmpFile("c.yml", "- { name: Amazon, ats: custom, slug: amazon, tier: 1 }\n");
    expect(loadCompanies(p)[0]).toMatchObject({ name: "Amazon", ats: "custom", tier: 1 });
  });
  test("duplicate ats+slug throws", () => {
    const p = tmpFile("c.yml", "- { name: A, ats: lever, slug: a, tier: 1 }\n- { name: A2, ats: lever, slug: a, tier: 2 }\n");
    expect(() => loadCompanies(p)).toThrow(/duplicate/i);
  });
  test("the same workday tenant may appear with different sites, but not twice with the same site", () => {
    const ok = tmpFile("c.yml", "- { name: BB, ats: workday, slug: bb, tier: 3, site: Ext, wd: 1 }\n- { name: BB2, ats: workday, slug: bb, tier: 3, site: Careers, wd: 1 }\n");
    expect(loadCompanies(ok)).toHaveLength(2);
    const dup = tmpFile("c.yml", "- { name: BB, ats: workday, slug: bb, tier: 3, site: Ext, wd: 1 }\n- { name: BB2, ats: workday, slug: bb, tier: 3, site: Ext, wd: 1 }\n");
    expect(() => loadCompanies(dup)).toThrow(/duplicate/i);
  });
  test("workday entry without site/wd throws", () => {
    const p = tmpFile("c.yml", "- { name: N, ats: workday, slug: n, tier: 1 }\n");
    expect(() => loadCompanies(p)).toThrow(/site|wd/);
  });
});

describe("companies.auto.yml merging", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "cfgauto-"));
  test("auto-discovered boards are appended after the curated ones", () => {
    const d = dir();
    writeFileSync(join(d, "companies.yml"), "- { name: Stripe, ats: greenhouse, slug: stripe, tier: 1 }\n");
    writeFileSync(join(d, "companies.auto.yml"), "- { name: Acme, ats: lever, slug: acme, tier: 3 }\n");
    expect(loadCompanies(join(d, "companies.yml")).map((c) => c.name)).toEqual(["Stripe", "Acme"]);
  });
  test("a board in both files keeps the curated entry (and its tier)", () => {
    const d = dir();
    writeFileSync(join(d, "companies.yml"), "- { name: Stripe, ats: greenhouse, slug: stripe, tier: 1 }\n");
    writeFileSync(join(d, "companies.auto.yml"), "- { name: Stripe Inc, ats: greenhouse, slug: stripe, tier: 3 }\n");
    const all = loadCompanies(join(d, "companies.yml"));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ name: "Stripe", tier: 1 });
  });
  test("a missing auto file is fine", () => {
    const d = dir();
    writeFileSync(join(d, "companies.yml"), "- { name: Stripe, ats: greenhouse, slug: stripe, tier: 1 }\n");
    expect(loadCompanies(join(d, "companies.yml"))).toHaveLength(1);
  });
});

describe("loadSources", () => {
  test("default config/sources.yml enables simplify", () => {
    expect(loadSources().simplify).toBe(true);
  });
});
