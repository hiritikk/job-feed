import { describe, test, expect, beforeEach } from "vitest";
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPipeline } from "../pipeline/run.js";
import { loadAlertRules } from "../pipeline/config.js";
import type { CompanyEntry, Http, JobsFile, RawJob } from "../pipeline/types.js";
import type { Probe } from "../pipeline/linkcheck.js";
import type { Answers, Jev } from "../pipeline/jev.js";
import type { Profile } from "../pipeline/fit.js";

const rules = loadAlertRules();
const companies: CompanyEntry[] = [{ name: "Acme", ats: "custom", slug: "acme", tier: 1 }];
const t0 = new Date("2026-10-27T12:00:00.000Z");
const later = (mins: number) => new Date(t0.getTime() + mins * 60_000);

const raw = (n: number, over: Partial<RawJob> = {}): RawJob => ({
  source: "greenhouse", sourceId: String(n), company: "Acme", title: `Software Engineer, New Grad ${n}`,
  url: `https://boards.greenhouse.io/acme/jobs/${n}`, locations: ["Toronto, ON"], postedAt: "2026-10-27T08:00:00.000Z", ...over,
});

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "run-"));
  const ntfy: any[] = [];
  let ntfyFails = false;
  const http: Http = {
    json: async (url: string, init?: RequestInit) => {
      if (url === "https://ntfy.sh") {
        if (ntfyFails) throw new Error("HTTP 500 https://ntfy.sh");
        ntfy.push(JSON.parse(String(init?.body)));
      }
      return {} as never;
    },
    text: async () => "",
  };
  let probeStatus = 200;
  const probe: Probe = async (url) => ({ status: probeStatus, finalUrl: url });
  let rating: { jev: Jev; profile: Profile } | null = null;
  const run = (now: Date, adapters: Record<string, () => Promise<RawJob[]>>, env: Record<string, string | undefined> = { NTFY_TOPIC: "t" }) =>
    runPipeline({ dataDir, now, http, probe, env, companies, rules, siteUrl: "https://jobs.example.app", sources: {}, adapterOverrides: adapters, jev: rating?.jev, profile: rating?.profile });
  const read = (): JobsFile => JSON.parse(readFileSync(join(dataDir, "jobs.json"), "utf8"));
  return { dataDir, ntfy, run, read, rateWith: (jev: Jev) => (rating = { jev, profile: { summary: "s", skills: ["ts"], graduation: "April 2027", citizenships: ["CA"], authorizedCountries: ["CA"] } }), failNtfy: (v: boolean) => (ntfyFails = v), setProbe: (s: number) => (probeStatus = s) };
}

describe("runPipeline", () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => { ctx = setup(); });

  test("first run writes jobs.json and state.json and sends the open matches as one catch-up digest, not one alert each", async () => {
    const res = await ctx.run(t0, { greenhouse: async () => [raw(1), raw(2), raw(3, { title: "Account Manager" })] });
    expect(ctx.ntfy).toHaveLength(1);
    expect(ctx.ntfy[0].title).toBe("Catch-up: 2 open roles match your alerts");
    expect(ctx.ntfy[0].message).toContain("Acme: Software Engineer, New Grad 1");
    expect(ctx.ntfy[0].click).toBe("https://jobs.example.app");
    expect(res).toMatchObject({ jobCount: 2, firstRun: true, alerted: 2 });
    const file = ctx.read();
    expect(file.jobs).toHaveLength(2);
    expect(file.sources).toEqual([expect.objectContaining({ source: "greenhouse", status: "ok", jobCount: 2 })]);
    expect(file.generatedAt).toBe(t0.toISOString());
    expect(existsSync(join(ctx.dataDir, "state.json"))).toBe(true);
    await ctx.run(later(30), { greenhouse: async () => [raw(1), raw(2)] });
    expect(ctx.ntfy).toHaveLength(1); // never repeated
  });

  test("a later run alerts exactly once for a newly appeared matching job, and never twice", async () => {
    await ctx.run(t0, { greenhouse: async () => [raw(1)] }); ctx.ntfy.length = 0; // ignore the first run's catch-up digest
    await ctx.run(later(30), { greenhouse: async () => [raw(1), raw(2)] });
    expect(ctx.ntfy).toHaveLength(1);
    expect(ctx.ntfy[0].title).toContain("Acme");
    expect(ctx.ntfy[0].click).toBe("https://boards.greenhouse.io/acme/jobs/2");
    await ctx.run(later(60), { greenhouse: async () => [raw(1), raw(2)] });
    expect(ctx.ntfy).toHaveLength(1);
  });

  test("a failing adapter is reported and does not stop the others", async () => {
    const res = await ctx.run(t0, { greenhouse: async () => [raw(1)], lever: async () => { throw new Error("HTTP 500 lever"); } });
    expect(res.jobCount).toBe(1);
    const h = Object.fromEntries(ctx.read().sources.map((s) => [s.source, s]));
    expect(h.greenhouse.status).toBe("ok");
    expect(h.lever).toMatchObject({ status: "failed", error: expect.stringContaining("lever") });
  });

  test("when every adapter fails the previous jobs are published unchanged, nothing closed, nothing alerted", async () => {
    await ctx.run(t0, { greenhouse: async () => [raw(1), raw(2)] }); ctx.ntfy.length = 0; // ignore the first run's catch-up digest
    const before = ctx.read().jobs;
    await ctx.run(later(30), { greenhouse: async () => { throw new Error("HTTP 503"); } });
    const after = ctx.read();
    expect(after.jobs.map((j) => j.id).sort()).toEqual(before.map((j) => j.id).sort());
    expect(after.jobs.every((j) => j.closedAt === null)).toBe(true);
    expect(after.sources[0].status).toBe("stale");
    expect(ctx.ntfy).toHaveLength(0);
  });

  test("a failed ntfy send is retried on the next run", async () => {
    await ctx.run(t0, { greenhouse: async () => [raw(1)] }); ctx.ntfy.length = 0; // ignore the first run's catch-up digest
    ctx.failNtfy(true);
    await ctx.run(later(30), { greenhouse: async () => [raw(1), raw(2)] });
    expect(ctx.ntfy).toHaveLength(0);
    ctx.failNtfy(false);
    await ctx.run(later(60), { greenhouse: async () => [raw(1), raw(2)] });
    expect(ctx.ntfy).toHaveLength(1);
  });

  test("postings already old when they first appear go into one catch-up digest (a new source can't flood, and nothing is dropped)", async () => {
    await ctx.run(t0, { greenhouse: async () => [raw(1)] });
    ctx.ntfy.length = 0;
    const old = (n: number) => raw(n, { postedAt: "2026-09-01T00:00:00.000Z" });
    await ctx.run(later(30), { greenhouse: async () => [raw(1), raw(2), old(3), old(4), old(5)] });
    expect(ctx.ntfy.map((m) => m.title)).toEqual(["Acme: Software Engineer, New Grad 2", "Catch-up: 3 open roles match your alerts"]);
    await ctx.run(later(60), { greenhouse: async () => [raw(1), raw(2), old(3), old(4), old(5)] });
    expect(ctx.ntfy).toHaveLength(2);
  });

  test("an old posting that matches no rule sends nothing", async () => {
    await ctx.run(t0, { greenhouse: async () => [raw(1)] });
    ctx.ntfy.length = 0;
    await ctx.run(later(30), { greenhouse: async () => [raw(1), raw(2, { postedAt: "2026-09-01T00:00:00.000Z", locations: ["Berlin, Germany"] })] });
    expect(ctx.ntfy).toHaveLength(0);
  });

  test("non-engineering roles and internships are not published", async () => {
    await ctx.run(t0, { greenhouse: async () => [raw(1), raw(2, { title: "Account Executive" }), raw(3, { title: "Software Engineer Intern" })] });
    expect(ctx.read().jobs.map((j) => j.title)).toEqual(["Software Engineer, New Grad 1"]);
  });

  test("senior-titled roles are not published", async () => {
    await ctx.run(t0, { greenhouse: async () => [raw(1), raw(2, { title: "Senior Software Engineer" }), raw(3, { title: "Staff Backend Engineer" })] });
    expect(ctx.read().jobs.map((j) => j.title)).toEqual(["Software Engineer, New Grad 1"]);
  });

  test("a dead link from a non-direct source is marked dead and never alerted", async () => {
    await ctx.run(t0, { jobright: async () => [raw(1, { source: "jobright", url: "https://jobright.ai/jobs/info/1" })] }); ctx.ntfy.length = 0; // ignore the first run's catch-up digest
    ctx.setProbe(404);
    await ctx.run(later(30), { jobright: async () => [raw(1, { source: "jobright", url: "https://jobright.ai/jobs/info/1" }), raw(2, { source: "jobright", url: "https://jobright.ai/jobs/info/2" })] });
    const jobs = ctx.read().jobs;
    expect(jobs.find((j) => j.url.endsWith("/2"))!.linkStatus).toBe("dead");
    expect(ctx.ntfy).toHaveLength(0);
  });

  test("jobs are published newest first and carry city, precision and link fields", async () => {
    await ctx.run(t0, { greenhouse: async () => [raw(1, { postedAt: "2026-10-20T00:00:00.000Z" }), raw(2, { postedAt: "2026-10-26T00:00:00.000Z" })] });
    const jobs = ctx.read().jobs;
    expect(jobs.map((j) => j.title)).toEqual(["Software Engineer, New Grad 2", "Software Engineer, New Grad 1"]);
    expect(jobs[0]).toMatchObject({ cities: ["Toronto"], postedPrecision: "exact", tier: 1 });
  });

  test("company boards go through the real ATS path: a failing board keeps its previous jobs, a healthy one is fetched", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "run-ats-"));
    const boards: Record<string, unknown> = {
      acme: { jobs: [{ id: 1, title: "Software Engineer, New Grad", absolute_url: "https://boards.greenhouse.io/acme/jobs/1", location: { name: "Toronto, ON" }, first_published: "2026-10-27T08:00:00Z", content: "" }] },
      flaky: { jobs: [{ id: 2, title: "Backend Engineer, New Grad", absolute_url: "https://boards.greenhouse.io/flaky/jobs/2", location: { name: "Vancouver, BC" }, first_published: "2026-10-27T08:00:00Z", content: "" }] },
    };
    let flakyDown = false;
    const http: Http = {
      json: async (url: string) => {
        const slug = /boards\/([^/]+)\/jobs/.exec(url)?.[1] ?? "";
        if (slug === "flaky" && flakyDown) throw new Error("HTTP 503");
        return boards[slug] as never;
      },
      text: async () => "",
    };
    const entries: CompanyEntry[] = [
      { name: "Acme", ats: "greenhouse", slug: "acme", tier: 1 },
      { name: "Flaky", ats: "greenhouse", slug: "flaky", tier: 1 },
    ];
    const probe: Probe = async (url) => ({ status: 200, finalUrl: url });
    const go = (now: Date) => runPipeline({ dataDir, now, http, probe, env: {}, companies: entries, rules, siteUrl: "https://s.app", sources: {} });
    await go(t0);
    flakyDown = true;
    await go(later(30));
    const file = JSON.parse(readFileSync(join(dataDir, "jobs.json"), "utf8")) as JobsFile;
    expect(file.jobs.map((j) => j.company).sort()).toEqual(["Acme", "Flaky"]);
    expect(file.jobs.every((j) => j.closedAt === null)).toBe(true);
    expect(file.sources.find((s) => s.source === "greenhouse")!.status).toBe("ok");
  });

  test("a finance internship alerts the internship topic only, and a software job alerts the software topic only", async () => {
    const env = { NTFY_TOPIC: "swe-topic", NTFY_TOPIC_FIN: "fin-topic" };
    await ctx.run(t0, { greenhouse: async () => [raw(1)] }, env); ctx.ntfy.length = 0; // first run: backlog digest
    await ctx.run(later(30), { greenhouse: async () => [raw(1), raw(2), raw(3, { title: "Audit Intern - Summer 2027", locations: ["Edmonton, AB"] })] }, env);
    expect(ctx.ntfy.map((m) => [m.topic, m.title])).toEqual([
      ["swe-topic", "Acme: Software Engineer, New Grad 2"],
      ["fin-topic", "Acme: Audit Intern - Summer 2027"],
    ]);
    expect(ctx.ntfy[1].message).toBe("Edmonton, AB · audit · Summer 2027");
    const fin = ctx.read().jobs.find((j) => j.title.startsWith("Audit"))!;
    expect(fin).toMatchObject({ track: "fin", area: "audit", term: "Summer 2027" });
    expect(fin.fit).toBeUndefined();
  });

  test("a finance posting that older rules let in leaves the list on the next run", async () => {
    await ctx.run(t0, { greenhouse: async () => [raw(1), raw(2, { title: "Audit Intern - Summer 2027" }), raw(3, { title: "Tax Co-op Student" })] });
    const file = ctx.read();
    file.jobs.find((j) => j.title.startsWith("Audit"))!.title = "Natural Gas, Co-op"; // as an older rule filed it
    writeFileSync(join(ctx.dataDir, "jobs.json"), JSON.stringify(file));
    await ctx.run(later(30), { greenhouse: async () => [raw(1), raw(3, { title: "Tax Co-op Student" })] });
    expect(ctx.read().jobs.map((j) => j.title).sort()).toEqual(["Software Engineer, New Grad 1", "Tax Co-op Student"]);
  });

  test("without an internship topic, internship matches wait (and are retried) while software alerts still go out", async () => {
    await ctx.run(t0, { greenhouse: async () => [raw(1)] }); ctx.ntfy.length = 0;
    const jobs = [raw(1), raw(2), raw(3, { title: "Tax Co-op Student", locations: ["Calgary, AB"] })];
    await ctx.run(later(30), { greenhouse: async () => jobs });
    expect(ctx.ntfy.map((m) => m.topic)).toEqual(["t"]);
    await ctx.run(later(60), { greenhouse: async () => jobs }, { NTFY_TOPIC: "t", NTFY_TOPIC_FIN: "f" });
    expect(ctx.ntfy.map((m) => [m.topic, m.title])).toEqual([["t", "Acme: Software Engineer, New Grad 2"], ["f", "Acme: Tax Co-op Student"]]);
  });

  test("a family out of time starts no more boards; the boards it skipped keep their jobs open", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "run-budget-"));
    const job = (slug: string) => ({ jobs: [{ id: slug.length, title: "Software Engineer, New Grad", absolute_url: `https://boards.greenhouse.io/${slug}/jobs/1`, location: { name: "Toronto, ON" }, first_published: "2026-10-27T08:00:00Z", content: "" }] });
    let clock = 0;
    const fetched: string[] = [];
    const http: Http = { json: async (url: string) => { const slug = /boards\/([^/]+)\/jobs/.exec(url)![1]; fetched.push(slug); clock += 60_000; return job(slug) as never; }, text: async () => "" };
    const entries: CompanyEntry[] = ["a", "bb", "ccc"].map((slug) => ({ name: slug, ats: "greenhouse", slug, tier: 1 }));
    const probe: Probe = async (url) => ({ status: 200, finalUrl: url });
    const go = (now: Date, budget: number) => runPipeline({ dataDir, now, http, probe, env: {}, companies: entries, rules, siteUrl: "https://s.app", sources: {}, clock: () => clock, familyBudgetMs: { greenhouse: budget } });
    await go(t0, Infinity);
    fetched.length = 0;
    await go(later(30), 30_000); // the first board uses up the budget
    expect(fetched).toHaveLength(1);
    const file = JSON.parse(readFileSync(join(dataDir, "jobs.json"), "utf8")) as JobsFile;
    expect(file.jobs.filter((j) => j.closedAt === null)).toHaveLength(3);
  });

  test("a company listed twice keeps its best tier, whichever file lists it last", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "run-tier-"));
    const listed: CompanyEntry[] = [{ name: "Snowflake", ats: "ashby", slug: "snowflake", tier: 1 }, { name: "snowflake", ats: "ashby", slug: "snowflake-auto", tier: 3 }];
    const probe: Probe = async (url) => ({ status: 200, finalUrl: url });
    await runPipeline({ dataDir, now: t0, http: { json: async () => ({}) as never, text: async () => "" }, probe, env: {}, companies: listed, rules, siteUrl: "https://s.app", sources: {},
      adapterOverrides: { ashby: async () => [raw(1, { source: "ashby", company: "Snowflake" })] } });
    const file = JSON.parse(readFileSync(join(dataDir, "jobs.json"), "utf8")) as JobsFile;
    expect(file.jobs[0].tier).toBe(1);
  });

  test("when most boards of a family fail, new jobs from the boards that answered are still published (the Workday outage of 2026-11-15)", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "run-partial-"));
    const job = (id: number, slug: string) => ({ id, title: "Software Engineer, New Grad", absolute_url: `https://boards.greenhouse.io/${slug}/jobs/${id}`, location: { name: "Toronto, ON" }, first_published: "2026-10-27T08:00:00Z", content: "" });
    const answering = { jobs: [job(1, "ok")] };
    const down = new Set(["a", "b", "c"]);
    const http: Http = {
      json: async (url: string) => {
        const slug = /boards\/([^/]+)\/jobs/.exec(url)?.[1] ?? "";
        if (down.has(slug)) throw new Error("HTTP 429");
        return (slug === "ok" ? answering : { jobs: [job(10 + slug.charCodeAt(0), slug)] }) as never;
      },
      text: async () => "",
    };
    const entries: CompanyEntry[] = ["ok", "a", "b", "c"].map((slug) => ({ name: slug.toUpperCase(), ats: "greenhouse", slug, tier: 1 }));
    const probe: Probe = async (url) => ({ status: 200, finalUrl: url });
    const go = (now: Date) => runPipeline({ dataDir, now, http, probe, env: {}, companies: entries, rules, siteUrl: "https://s.app", sources: {} });
    down.clear();
    await go(t0);
    ["a", "b", "c"].forEach((s) => down.add(s));
    answering.jobs.push(job(2, "ok"));
    await go(later(30));
    const file = JSON.parse(readFileSync(join(dataDir, "jobs.json"), "utf8")) as JobsFile;
    expect(file.jobs.map((j) => j.url)).toContain("https://boards.greenhouse.io/ok/jobs/2");
    expect(file.jobs.filter((j) => j.closedAt === null)).toHaveLength(5); // the failed boards' jobs are kept open
    expect(file.sources.find((s) => s.source === "greenhouse")).toMatchObject({ status: "ok", error: "3/4 companies failed" });
    expect(file.sources.find((s) => s.source === "greenhouse")!.blocked).toEqual(["A", "B", "C"].map((name) => ({ name, tier: 1, url: `https://job-boards.greenhouse.io/${name.toLowerCase()}` })));
    // three weeks blocked: the old jobs are still listed (the site marks them "not rechecked")
    await go(new Date(t0.getTime() + 21 * 86_400_000));
    const later21 = JSON.parse(readFileSync(join(dataDir, "jobs.json"), "utf8")) as JobsFile;
    expect(later21.jobs.filter((j) => j.closedAt === null && /\/(a|b|c)\//.test(j.url))).toHaveLength(3);
  });

  test("minor boards are refreshed in rotating shards; skipped boards keep their jobs and stay open", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "run-shard-"));
    const fetched: string[] = [];
    const http: Http = {
      json: async (url: string) => {
        const slug = /boards\/([^/]+)\/jobs/.exec(url)?.[1] ?? "";
        fetched.push(slug);
        return { jobs: [{ id: 1, title: `Software Engineer, New Grad ${slug}`, absolute_url: `https://boards.greenhouse.io/${slug}/jobs/1`, location: { name: "Toronto, ON" }, first_published: "2026-10-27T08:00:00Z", content: "" }] } as never;
      },
      text: async () => "",
    };
    const entries: CompanyEntry[] = [
      { name: "Big", ats: "greenhouse", slug: "big", tier: 1 },
      ...["m1", "m2", "m3", "m4"].map((slug): CompanyEntry => ({ name: slug, ats: "greenhouse", slug, tier: 3 })),
    ];
    const probe: Probe = async (url) => ({ status: 200, finalUrl: url });
    const go = (now: Date) => runPipeline({ dataDir, now, http, probe, env: {}, companies: entries, rules, siteUrl: "https://s.app", sources: {}, shards: 2 });

    await go(new Date("2026-10-27T12:00:00.000Z"));                       // first run fetches everything so nothing is missing
    expect(fetched.sort()).toEqual(["big", "m1", "m2", "m3", "m4"]);
    fetched.length = 0;
    await go(new Date("2026-10-27T12:30:00.000Z"));
    const firstShard = [...fetched];
    fetched.length = 0;
    await go(new Date("2026-10-27T13:00:00.000Z"));
    const secondShard = [...fetched];

    expect(firstShard).toContain("big");                                   // tier 1-2 boards are fetched every run
    expect(secondShard).toContain("big");
    const minors = (l: string[]) => l.filter((s) => s !== "big").sort();
    expect(minors(firstShard).length).toBeGreaterThan(0);
    expect(minors(firstShard).length).toBeLessThan(4);                     // only part of the minor boards per run
    expect([...minors(firstShard), ...minors(secondShard)].sort()).toEqual(["m1", "m2", "m3", "m4"]); // together they cover all of them
    const file = JSON.parse(readFileSync(join(dataDir, "jobs.json"), "utf8")) as JobsFile;
    expect(file.jobs).toHaveLength(5);
    expect(file.jobs.every((j) => j.closedAt === null)).toBe(true);        // skipped boards are not closed
  });

  describe("fit ratings", () => {
    const strong = (stack = 3): Answers => ({
      is_software_role: { type: "noul", noul: 0.98 }, level: { type: "choice", choice: "new_grad", confidence: 0.9 },
      needs_advanced_degree: { type: "noul", noul: 0 }, graduation_excluded: { type: "noul", noul: 0 }, work_auth: { type: "choice", choice: "canada_ok", confidence: 0.8 },
      stack_match: { type: "score", score: stack, confidence: 0.7 }, experience_match: { type: "score", score: stack, confidence: 0.7 }, callback_likelihood: { type: "score", score: stack, confidence: 0.7 },
    });
    const jevOf = (decide: Jev["decide"]): Jev => ({ decide, usage: { calls: 0, costUsd: 0 } });
    // a top company's plain-titled posting whose text mentions 3 years: no keyword rule alerts on it
    const small = (n: number, over: Partial<RawJob> = {}) => raw(n, { title: `Software Developer, Team ${n}`, descriptionHtml: `<p>Posting ${n}: our team has 3 years of experience shipping this.</p>`, ...over });

    test("without a key and profile nothing is rated and no job carries a fit", async () => {
      await ctx.run(t0, { greenhouse: async () => [small(1)] });
      expect(ctx.read().jobs[0].fit).toBeUndefined();
    });

    test("a new posting is rated once from its full text, and the rating survives later runs", async () => {
      const seen: string[] = [];
      ctx.rateWith(jevOf(async (state) => { seen.push((state.job as { description: string }).description); return strong(); }));
      await ctx.run(t0, { greenhouse: async () => [small(1)] });
      expect(ctx.read().jobs[0].fit).toEqual({ score: 0.78, skip: null, reasons: ["stack match: strong", "new-grad level", "no work-authorization barrier stated"], newGrad: true });
      await ctx.run(later(30), { greenhouse: async () => [small(1)] });
      expect(seen).toEqual(["Posting 1: our team has 3 years of experience shipping this."]);
      expect(ctx.read().jobs[0].fit?.score).toBe(0.78);
    });

    test("a high-fit posting alerts, though no keyword rule matches it", async () => {
      ctx.rateWith(jevOf(async () => strong()));
      await ctx.run(t0, { greenhouse: async () => [small(1)] }); ctx.ntfy.length = 0; // ignore the first run's catch-up digest
      await ctx.run(later(30), { greenhouse: async () => [small(1), small(2)] });
      expect(ctx.ntfy).toHaveLength(1);
      expect(ctx.ntfy[0].title).toBe("Acme: Software Developer, Team 2");
      expect(ctx.ntfy[0].message).toContain("fit 78%");
    });

    test("a low-fit posting the keyword rules turned away does not alert", async () => {
      ctx.rateWith(jevOf(async () => strong(1)));
      await ctx.run(t0, { greenhouse: async () => [small(1)] }); ctx.ntfy.length = 0; // ignore the first run's catch-up digest
      await ctx.run(later(30), { greenhouse: async () => [small(1), small(2)] });
      expect(ctx.ntfy).toHaveLength(0);
    });

    test("when JEV is down the run still publishes and keyword alerts still fire", async () => {
      ctx.rateWith(jevOf(async () => { throw new Error("HTTP 503"); }));
      await ctx.run(t0, { greenhouse: async () => [raw(1)] }); ctx.ntfy.length = 0; // ignore the first run's catch-up digest
      const res = await ctx.run(later(30), { greenhouse: async () => [raw(1), raw(2)] });
      expect(res.jobCount).toBe(2);
      expect(ctx.ntfy).toHaveLength(1);
      expect(ctx.read().jobs.every((j) => j.fit === undefined)).toBe(true);
    });

    test("a posting JEV could not rate in one run is rated, and alerted, in the next", async () => {
      let down = true;
      ctx.rateWith(jevOf(async () => { if (down) throw new Error("HTTP 503"); return strong(); }));
      await ctx.run(t0, { greenhouse: async () => [small(1)] }); ctx.ntfy.length = 0; // ignore the first run's catch-up digest
      await ctx.run(later(30), { greenhouse: async () => [small(1), small(2)] });
      expect(ctx.ntfy).toHaveLength(0);
      down = false;
      await ctx.run(later(60), { greenhouse: async () => [small(1), small(2)] });
      expect(ctx.ntfy.map((m) => m.title)).toEqual(["Acme: Software Developer, Team 2"]);
    });
  });
});
