import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fetchArbeitnow, fetchHimalayas, fetchJobicy, fetchRemoteOk, fetchRemotive, fetchTheMuse } from "./adapters/aggregators.js";
import { ATS_FETCHERS, boardPageUrl } from "./adapters/ats.js";
import { bigTechAdapters } from "./adapters/bigtech/index.js";
import { communityAdapters } from "./adapters/communityLists.js";
import { fetchHnHiring } from "./adapters/hn.js";
import { fetchAdzuna, fetchJooble } from "./adapters/keyed.js";
import { matchesRule, planCatchUp, planNotifications, sendNtfy } from "./alerts.js";
import { classify, isSenior } from "./classify.js";
import { stillFinance } from "./finance.js";
import { loadAlertRules, loadCompanies, loadSources, type AlertRule } from "./config.js";
import { norm } from "./dedupe.js";
import { mergeRun, type SourceRun, type State } from "./diff.js";
import { loadProfile, pastRatingWindow, rateJobs, type Profile } from "./fit.js";
import { createHttp } from "./http.js";
import { createJev, type Jev } from "./jev.js";
import { createProbe, verifyLinks, type Probe } from "./linkcheck.js";
import { toSnippet } from "./normalize.js";
import type { BlockedBoard, CompanyEntry, Http, Job, JobsFile, RawJob, Tier } from "./types.js";

export type RunOptions = {
  dataDir: string;
  now: Date;
  http: Http;
  probe: Probe;
  env: Record<string, string | undefined>;
  companies: CompanyEntry[];
  rules: AlertRule[];
  siteUrl: string;
  sources: Record<string, boolean>;
  /** Fit ratings run only when both are given (in the real run: OPENROUTER_API_KEY, and a profile from config/fit.yml or FIT_PROFILE). */
  jev?: Jev | null;
  profile?: Profile | null;
  /** Minor (tier 3) boards are split into this many groups and one group is refreshed per run; default scales with their number. */
  shards?: number;
  /** Tests: the wall clock used for per-family time budgets (defaults to Date.now), and the budgets themselves. */
  clock?: () => number;
  familyBudgetMs?: Partial<Record<string, number>>;
  /** Tests: replaces every built-in adapter. */
  adapterOverrides?: Record<string, () => Promise<RawJob[]>>;
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ALERT_WINDOW_HOURS = 24; // a missed alert is retried for this long
const ALERT_MAX_POSTING_AGE_DAYS = 7; // older postings that merely appeared in our data are not "new" jobs
const FAMILY_FAILURE_LIMIT = 0.5;
// Workday challenges a share of scripted requests (HTTP 429 from its Cloudflare bot check); fewer at once keeps that share low.
const FAMILY_CONCURRENCY: Partial<Record<string, number>> = { workday: 3 };
// A family that keeps hitting the bot check must not push the run past the workflow's 30-minute limit (that would publish
// and alert nothing from any source): after its budget, boards not yet started keep their previous jobs until next run.
const FAMILY_BUDGET_MS: Partial<Record<string, number>> = { workday: 12 * 60_000 };
// A board that keeps failing stops vouching for its old jobs after this long. Long on purpose: Workday's bot check kept
// most of its boards out for three weeks in Nov-Dec 2026, and their jobs should stay listed (marked "not rechecked").
const CARRY_MAX_DAYS = 45;
const MINOR_BOARDS_PER_RUN = 600;
const RUN_SLOT_MS = 30 * 60_000;

const shardOf = (slug: string, shards: number): number => [...slug].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % shards;
// Full listings: a job missing from one of these is really gone. Everything else returns only the newest N postings.
const COMPLETE_SOURCES = new Set(["greenhouse", "lever", "ashby", "workable", "bamboohr", "recruitee", "rippling", "atlassian", "simplify", "vanshb03", "speedyapply", "speedyapply_ai", "hanzili", "jobright", "ambicuity", "applyguy", "coawp"]);

type Task = { source: string; run: () => Promise<{ raw: RawJob[]; carried?: Job[]; ok?: boolean; error?: string; blocked?: BlockedBoard[] }> };

function loadPrev(dataDir: string): { state: State; firstRun: boolean } {
  const jobsPath = join(dataDir, "jobs.json");
  if (!existsSync(jobsPath)) return { state: { jobs: [], health: {}, alerted: [] }, firstRun: true };
  const file = JSON.parse(readFileSync(jobsPath, "utf8")) as JobsFile;
  const statePath = join(dataDir, "state.json");
  const alerted = existsSync(statePath) ? (JSON.parse(readFileSync(statePath, "utf8")) as { alerted: string[] }).alerted : [];
  // Finance postings that older classifier rules let in (safety, environment, data roles) leave the list.
  const jobs = file.jobs.filter((j) => j.track !== "fin" || stillFinance(j.title));
  if (jobs.length < file.jobs.length) console.log(`finance: ${file.jobs.length - jobs.length} postings no longer pass the rules and were removed`);
  return { state: { jobs, health: Object.fromEntries(file.sources.map((s) => [s.source, s])), alerted }, firstRun: false };
}

function writeAtomic(path: string, data: unknown): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, path);
}

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (next < items.length) await fn(items[next++]); }));
}

function buildTasks(opts: RunOptions, prev: State, firstRun: boolean): Task[] {
  if (opts.adapterOverrides) return Object.entries(opts.adapterOverrides).map(([source, run]) => ({ source, run: async () => ({ raw: await run() }) }));
  const { http, env, sources } = opts;
  const tasks: Task[] = [];
  const shards = Math.max(1, opts.shards ?? Math.ceil(opts.companies.filter((c) => c.tier === 3).length / MINOR_BOARDS_PER_RUN));

  for (const family of Object.keys(ATS_FETCHERS) as (keyof typeof ATS_FETCHERS)[]) {
    const entries = opts.companies.filter((c) => c.ats === family);
    if (entries.length === 0) continue;
    tasks.push({
      source: family,
      run: async () => {
        const raw: RawJob[] = [];
        const carried: Job[] = [];
        const failed: string[] = [];
        const keep = (entry: CompanyEntry) => prev.jobs.filter((j) => !j.closedAt && j.source === family && norm(j.company) === norm(entry.name)
          && opts.now.getTime() - new Date(j.lastSeenAt).getTime() <= CARRY_MAX_DAYS * DAY);
        const budget = (opts.familyBudgetMs ?? FAMILY_BUDGET_MS)[family];
        const deadline = budget === undefined ? Infinity : (opts.clock ?? Date.now)() + budget;
        const skipped: string[] = [];
        const blockedEntries: CompanyEntry[] = [];
        const slot = Math.floor(opts.now.getTime() / RUN_SLOT_MS);
        const due = entries.filter((e) => firstRun || e.tier <= 2 || shardOf(e.slug, shards) === slot % shards).sort((a, b) => a.tier - b.tier);
        for (const entry of entries) if (!due.includes(entry)) carried.push(...keep(entry)); // not this run's turn: keep what we know
        await pool(due, FAMILY_CONCURRENCY[family] ?? 8, async (entry) => {
          if ((opts.clock ?? Date.now)() > deadline) {
            skipped.push(entry.name);
            blockedEntries.push(entry);
            carried.push(...keep(entry));
            return;
          }
          try {
            raw.push(...(await ATS_FETCHERS[family](entry, http)));
          } catch (err) {
            failed.push(`${entry.name} (${(err as Error).message})`);
            blockedEntries.push(entry);
            // keep what we already knew about this company so one flaky board can't close its jobs
            carried.push(...keep(entry));
          }
        });
        if (failed.length > 0) console.warn(`${family}: ${failed.length}/${due.length} companies failed: ${failed.slice(0, 5).join("; ")}`);
        if (skipped.length > 0) console.warn(`${family}: out of time, ${skipped.length} companies left for the next run`);
        // Companies that answered are used even when many others failed (the failed ones keep their previous jobs through
        // `carried`); only a run where nothing answered is treated as a failed source.
        const tooMany = failed.length > due.length * FAMILY_FAILURE_LIMIT;
        const ok = due.length === 0 || failed.length < due.length;
        const blocked: BlockedBoard[] = blockedEntries
          .flatMap((e) => { const url = boardPageUrl(e); return url ? [{ name: e.name, tier: e.tier, url }] : []; })
          .sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name));
        return { raw, carried, ok, blocked, error: failed.length > 0 && (tooMany || !ok) ? `${failed.length}/${due.length} companies failed` : undefined };
      },
    });
  }

  const add = (name: string, run: () => Promise<RawJob[]>) => { if (sources[name] === true) tasks.push({ source: name, run: async () => ({ raw: await run() }) }); };
  for (const [name, fn] of Object.entries(communityAdapters(http, opts.now))) add(name, fn);
  add("remotive", () => fetchRemotive(http));
  add("remoteok", () => fetchRemoteOk(http));
  add("jobicy", () => fetchJobicy(http));
  add("himalayas", () => fetchHimalayas(http));
  add("arbeitnow", () => fetchArbeitnow(http));
  add("themuse", () => fetchTheMuse(http));
  add("hn", () => fetchHnHiring(http));
  if (env.ADZUNA_APP_ID && env.ADZUNA_APP_KEY) add("adzuna", () => fetchAdzuna(http, env));
  if (env.JOOBLE_KEY) add("jooble", () => fetchJooble(http, env));
  const knownMeta = new Map<string, RawJob>();
  for (const j of prev.jobs) {
    const id = j.source === "meta" ? /job_details\/(\d+)/.exec(j.url)?.[1] : undefined;
    if (id && !j.closedAt) {
      knownMeta.set(id, { source: "meta", sourceId: id, company: j.company, title: j.title, url: j.url, locations: j.locations, postedAt: j.postedAt, postedPrecision: j.postedPrecision, descriptionHtml: j.snippet, remoteHint: j.remote === "remote" ? true : undefined });
    }
  }
  for (const [name, fn] of Object.entries(bigTechAdapters(http, knownMeta))) add(name, fn);
  return tasks;
}

export async function runPipeline(opts: RunOptions): Promise<{ jobCount: number; newCount: number; alerted: number; firstRun: boolean }> {
  const { now } = opts;
  mkdirSync(opts.dataDir, { recursive: true });
  const { state: prev, firstRun } = loadPrev(opts.dataDir);
  // A name listed more than once (curated, auto-discovered, campus site) takes its best tier: the auto-discovered file
  // loads last and lists most boards at tier 3, which used to overwrite curated tiers (Snowflake 1 -> 3).
  const tiers = new Map<string, Tier>();
  for (const c of opts.companies) {
    const key = norm(c.name);
    const had = tiers.get(key);
    if (had === undefined || c.tier < had) tiers.set(key, c.tier);
  }
  const tierOf = (company: string): Tier => tiers.get(norm(company)) ?? 3;
  const rating = opts.jev && opts.profile ? { jev: opts.jev, profile: opts.profile } : null;
  // Posting text by URL, kept only for postings that may still be rated this run (the feed stores a short snippet).
  const texts = new Map<string, string>();
  const settled = new Set(rating ? prev.jobs.filter((j) => j.fit || pastRatingWindow(j, now)).map((j) => j.url) : []);

  const runs: SourceRun[] = await Promise.all(
    buildTasks(opts, prev, firstRun).map(async (task): Promise<SourceRun> => {
      try {
        const out = await task.run();
        const jobs = out.raw.flatMap((r) => {
          const job = classify(r, tierOf, now);
          if (!job) return [];
          if (job.track !== "fin" && (job.roleType === "other" || isSenior(job.title))) return [];
          if (rating && job.track !== "fin" && !settled.has(job.url)) texts.set(job.url, toSnippet(r.descriptionHtml ?? "", 6000));
          return [job];
        });
        const rejected = out.raw.length - jobs.length;
        console.log(`${task.source}: ${out.raw.length} fetched, ${jobs.length} kept${rejected ? ` (${rejected} dropped: internships, senior, non-engineering, bad links)` : ""}`);
        return { source: task.source, ok: out.ok ?? true, jobs: [...jobs, ...(out.carried ?? [])], error: out.error, complete: COMPLETE_SOURCES.has(task.source), blocked: out.blocked };
      } catch (err) {
        console.warn(`${task.source}: FAILED ${(err as Error).message}`);
        return { source: task.source, ok: false, jobs: [], error: (err as Error).message, complete: COMPLETE_SOURCES.has(task.source) };
      }
    }),
  );

  const merged = mergeRun(prev, runs, now);
  const jobs = (await verifyLinks(merged.jobs, opts.probe, { now })).sort((a, b) => b.postedAt.localeCompare(a.postedAt));

  if (rating) {
    const { rated, failed } = await rateJobs(jobs, texts, rating.jev, rating.profile, now);
    if (rated + failed > 0) console.log(`fit: ${rated} rated, ${failed} failed, $${rating.jev.usage.costUsd.toFixed(4)} spent`);
  }
  // A posting still waiting for its rating may yet match a fit rule, so it is not final for alert purposes.
  const awaitsRating = (j: Job): boolean => rating !== null && j.track !== "fin" && !j.fit && opts.rules.some((r) => r.min_fit !== undefined);

  const alerted = new Set(prev.alerted);
  let sentCount = 0;
  {
    const candidates = jobs.filter((j) =>
      !j.closedAt && !alerted.has(j.id) && (firstRun || now.getTime() - new Date(j.firstSeenAt).getTime() <= ALERT_WINDOW_HOURS * HOUR));
    // A fresh posting gets its own alert; the first run's backlog and postings a source picked up late go into one catch-up digest.
    const isFresh = (j: Job): boolean => !firstRun && now.getTime() - new Date(j.postedAt).getTime() <= ALERT_MAX_POSTING_AGE_DAYS * DAY;
    // Rules are grouped by the ntfy topic they send to (the software alerts and the internship alerts go to different
    // phones); each group plans and sends on its own, with digests that open the matching view of the site.
    const groups = new Map<string, AlertRule[]>();
    for (const r of opts.rules) groups.set(r.topic_env ?? "NTFY_TOPIC", [...(groups.get(r.topic_env ?? "NTFY_TOPIC") ?? []), r]);
    for (const [topicEnv, rules] of groups) {
      const site = rules.every((r) => r.track === "fin") ? siteViewUrl(opts.siteUrl, "fin") : opts.siteUrl;
      const plan = planNotifications(candidates.filter(isFresh), rules, site);
      const catchUp = planCatchUp(candidates.filter((j) => !isFresh(j)), rules, site);
      const { sentIds } = await sendNtfy(opts.http, opts.env[topicEnv], catchUp ? [...plan.messages, catchUp] : plan.messages, topicEnv);
      for (const id of sentIds) alerted.add(id);
      sentCount += sentIds.length;
    }
    // jobs that match no rule are final for alert purposes; remember them so they are not re-evaluated every run
    const matching = new Set(candidates.filter((j) => opts.rules.some((r) => matchesRule(j, r))).map((j) => j.id));
    for (const j of candidates) if (!matching.has(j.id) && !awaitsRating(j)) alerted.add(j.id);
    // The first run's backlog was offered once in the digest; later runs treat all of it as seen, rated or not.
    if (firstRun) for (const j of jobs) alerted.add(j.id);
  }

  const liveIds = new Set(jobs.map((j) => j.id));
  const file: JobsFile = { generatedAt: now.toISOString(), sources: merged.health, jobs };
  writeAtomic(join(opts.dataDir, "jobs.json"), file);
  writeAtomic(join(opts.dataDir, "state.json"), { alerted: [...alerted].filter((id) => liveIds.has(id)) });

  return { jobCount: jobs.length, newCount: merged.newJobs.length, alerted: sentCount, firstRun };
}

/** The site address with a view selected (?view=fin), for digests that should open the internship list. */
export function siteViewUrl(siteUrl: string, view: string): string {
  try {
    const u = new URL(siteUrl);
    u.searchParams.set("view", view);
    return u.toString();
  } catch {
    return siteUrl;
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const http = createHttp();
  const key = process.env.OPENROUTER_API_KEY?.trim();
  const profile = loadProfile(process.env);
  const result = await runPipeline({
    dataDir: process.env.DATA_DIR ?? "data", now: new Date(), http, probe: createProbe(), env: process.env,
    companies: loadCompanies(), rules: loadAlertRules(), siteUrl: process.env.SITE_URL ?? "https://example.invalid", sources: loadSources(),
    jev: key ? createJev(http, key) : null, profile,
  });
  console.log(JSON.stringify(result));
}
