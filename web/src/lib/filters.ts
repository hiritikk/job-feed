import type { Country, Job, Level, RoleType, Tier, Track } from "./types";

export type LocationKey = "CA" | "REMOTE" | "US" | "GB" | "EU" | "OTHER";
export type SortKey = "posted" | "found" | "fit";
export type Filters = {
  /** Which list: software new-grad jobs (swe) or accounting and finance internships (fin). */
  view: Track;
  /** fin view: areas (audit, tax, ...) and terms ("Summer 2027", "none" for no term stated, "earlier" for past years). */
  areas: string[];
  terms: string[];
  locations: LocationKey[];
  cities: string[];
  roleTypes: RoleType[];
  levels: Level[];
  gradYears: (number | "none")[];
  tiers: Tier[];
  sources: string[];
  postedWithinDays: 1 | 3 | 7 | 30 | null;
  hideRestricted: boolean;
  includeClosed: boolean;
  hideApplied: boolean;
  sort: SortKey;
  q: string;
};

export const LOCATION_KEYS: LocationKey[] = ["CA", "REMOTE", "US", "GB", "EU", "OTHER"];
export const ROLE_TYPES: RoleType[] = ["sde", "ml-ai", "backend", "fullstack", "infra", "data"];
export const LEVELS: Level[] = ["new-grad", "early-career", "other"];
const DAYS = [1, 3, 7, 30] as const;
const DAY_MS = 86_400_000;

export const FIN_AREAS: [string, string][] = [
  ["audit", "Audit and assurance"], ["tax", "Tax"], ["advisory", "Advisory and deals"], ["accounting", "Accounting"], ["finance", "Finance and FP&A"],
  ["banking", "Banking and markets"], ["investments", "Investments"], ["insurance-risk", "Insurance and risk"], ["business", "Business and commerce"],
];
/** The term chips: the coming year's seasons, then postings that name no term, then anything from an earlier year. */
export const termOptions = (now: Date): [string, string][] => {
  const y = now.getUTCFullYear() + (now.getUTCMonth() >= 8 ? 1 : 0); // from September on, next year's terms are the ones being hired for
  return [[`Winter ${y}`, `Winter ${y}`], [`Summer ${y}`, `Summer ${y}`], [`Fall ${y}`, `Fall ${y}`], [`Winter ${y + 1}`, `Winter ${y + 1}`], ["later", "Other terms"], ["none", "Term not stated"], ["earlier", "Earlier terms"]];
};
const termKey = (job: Job, now: Date): string => {
  if (!job.term) return "none";
  const year = Number(/\d{4}/.exec(job.term)?.[0]);
  const first = Number(/\d{4}/.exec(termOptions(now)[0][0])?.[0]);
  if (year < first) return "earlier";
  // Spring terms and terms past the chips ("Summer 2028") fall under one "Other terms" chip.
  return termOptions(now).some(([key]) => key === job.term) ? job.term : "later";
};

export const defaultFilters = (view: Track = "swe"): Filters => (view === "fin" ? {
  view, areas: [], terms: [], locations: ["CA", "REMOTE"], cities: [], roleTypes: [], levels: [], gradYears: [],
  tiers: [1, 2, 3], sources: [], postedWithinDays: null, hideRestricted: false, includeClosed: false, hideApplied: false, sort: "posted", q: "",
} : {
  view, areas: [], terms: [],
  locations: ["CA", "REMOTE"], cities: [], roleTypes: [...ROLE_TYPES], levels: ["new-grad", "early-career"], gradYears: [],
  tiers: [1, 2, 3], sources: [], postedWithinDays: null, hideRestricted: true, includeClosed: false, hideApplied: false, sort: "posted", q: "",
});

/** The date a job should be ordered and aged by: the posting date when we know it, otherwise when we first found it. */
export const effectiveDate = (job: Job): string => (job.postedPrecision === "none" ? job.firstSeenAt : job.postedAt);

function matchesLocation(job: Job, chips: LocationKey[]): boolean {
  if (chips.length === 0) return true;
  const countryChips = chips.filter((c): c is Country => c !== "REMOTE");
  if (job.countries.some((c) => countryChips.includes(c))) return true;
  if (chips.includes("REMOTE") && job.remote === "remote") {
    if (job.remoteRegions.length === 0) return true; // remote, region not stated
    const eligible = new Set<string>([...countryChips, "CA"]); // remote roles open to Canada are always relevant here
    return job.remoteRegions.some((r) => eligible.has(r));
  }
  return false;
}

/** Best fit first; postings ruled out for a stated reason come after every rated one, and unrated postings last. */
const fitRank = (j: Job): number => (!j.fit ? -2 : j.fit.skip ? -1 : j.fit.score);

export function applyFilters(jobs: Job[], f: Filters, now: Date, applied: Record<string, string> = {}): Job[] {
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  const cutoff = f.postedWithinDays === null ? null : now.getTime() - f.postedWithinDays * DAY_MS;
  const out = jobs.filter((job) => {
    if ((job.track ?? "swe") !== f.view) return false;
    if (f.view === "fin") {
      if (f.areas.length > 0 && !f.areas.includes(job.area ?? "")) return false;
      if (f.terms.length > 0 && !f.terms.includes(termKey(job, now))) return false;
    }
    if (!f.includeClosed && (job.closedAt !== null || job.linkStatus === "dead")) return false;
    if (f.hideApplied && job.id in applied) return false;
    if (f.hideRestricted && job.workAuth === "restricted") return false;
    if (f.roleTypes.length > 0 && !f.roleTypes.includes(job.roleType)) return false;
    if (f.levels.length > 0 && !f.levels.includes(job.level)) return false;
    if (f.tiers.length > 0 && !f.tiers.includes(job.tier)) return false;
    if (f.gradYears.length > 0 && !f.gradYears.includes(job.gradYear ?? "none")) return false;
    if (f.sources.length > 0 && !job.sources.some((s) => f.sources.includes(s)) && !f.sources.includes(job.source)) return false;
    if (!matchesLocation(job, f.locations)) return false;
    if (f.cities.length > 0 && !job.cities.some((c) => f.cities.includes(c))) return false;
    if (cutoff !== null && new Date(effectiveDate(job)).getTime() < cutoff) return false;
    if (words.length > 0) {
      const hay = `${job.title} ${job.company} ${job.cities.join(" ")} ${job.locations.join(" ")}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  const key = (j: Job): string => (f.sort === "found" ? j.firstSeenAt : effectiveDate(j));
  if (f.sort === "fit") return out.sort((a, b) => fitRank(b) - fitRank(a) || effectiveDate(b).localeCompare(effectiveDate(a)));
  return out.sort((a, b) => key(b).localeCompare(key(a)));
}

/** City chips: cities of jobs in the chosen countries (all when none chosen), most common first. */
export function cityOptions(jobs: Job[], chips: LocationKey[]): { city: string; count: number }[] {
  const countryChips = chips.filter((c): c is Country => c !== "REMOTE");
  const counts = new Map<string, number>();
  for (const job of jobs) {
    if (countryChips.length > 0 && !job.countries.some((c) => countryChips.includes(c))) continue;
    for (const city of job.cities) counts.set(city, (counts.get(city) ?? 0) + 1);
  }
  return [...counts].map(([city, count]) => ({ city, count })).sort((a, b) => b.count - a.count || a.city.localeCompare(b.city));
}

export const isNewSince = (job: Job, lastVisit: string | null): boolean => lastVisit !== null && job.firstSeenAt > lastVisit;

/** How many filter groups differ from the defaults (shown on the Filters button). */
export function activeFilterCount(f: Filters): number {
  const d = defaultFilters(f.view);
  const keys = ["areas", "terms", "locations", "cities", "roleTypes", "levels", "gradYears", "tiers", "sources", "postedWithinDays", "hideRestricted", "includeClosed", "hideApplied", "sort", "q"] as const;
  return keys.filter((k) => JSON.stringify(f[k]) !== JSON.stringify(d[k])).length;
}

// ---- URL state ---------------------------------------------------------------------------------------------------
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function filtersToSearch(f: Filters): string {
  const d = defaultFilters(f.view);
  const p = new URLSearchParams();
  if (f.view === "fin") p.set("view", "fin");
  for (const a of f.areas) p.append("area", a);
  for (const t of f.terms) p.append("term", t);
  const list = (key: string, value: unknown[], def: unknown[]) => { if (!same(value, def)) p.set(key, value.join(",")); };
  list("loc", f.locations, d.locations);
  list("role", f.roleTypes, d.roleTypes);
  list("lvl", f.levels, d.levels);
  list("yr", f.gradYears, d.gradYears);
  list("tier", f.tiers, d.tiers);
  list("src", f.sources, d.sources);
  for (const c of f.cities) p.append("city", c);
  if (f.postedWithinDays !== null) p.set("days", String(f.postedWithinDays));
  if (f.hideRestricted !== d.hideRestricted) p.set("restricted", f.hideRestricted ? "1" : "0");
  if (f.includeClosed) p.set("closed", "1");
  if (f.hideApplied) p.set("applied", "hide");
  if (f.sort !== "posted") p.set("sort", f.sort);
  if (f.q) p.set("q", f.q);
  const s = p.toString();
  return s ? `?${s}` : "";
}

export function searchToFilters(search: string): Filters {
  const p = new URLSearchParams(search);
  const f = defaultFilters(p.get("view") === "fin" ? "fin" : "swe");
  f.areas = p.getAll("area").filter(Boolean);
  f.terms = p.getAll("term").filter(Boolean);
  /** Present + empty -> []; present with only invalid values -> default; otherwise the valid values. */
  const pick = <T>(key: string, parse: (raw: string) => T | undefined, def: T[]): T[] => {
    const raw = p.get(key);
    if (raw === null) return def;
    if (raw === "") return [];
    const ok = raw.split(",").map(parse).filter((v): v is T => v !== undefined);
    return ok.length > 0 ? ok : def;
  };
  f.locations = pick("loc", (v) => (LOCATION_KEYS as string[]).includes(v) ? (v as LocationKey) : undefined, f.locations);
  f.roleTypes = pick("role", (v) => (ROLE_TYPES as string[]).includes(v) ? (v as RoleType) : undefined, f.roleTypes);
  f.levels = pick("lvl", (v) => (LEVELS as string[]).includes(v) ? (v as Level) : undefined, f.levels);
  f.gradYears = pick("yr", (v) => (v === "none" ? "none" : [2026, 2027, 2028].includes(Number(v)) ? Number(v) : undefined), f.gradYears);
  f.tiers = pick("tier", (v) => (["1", "2", "3"].includes(v) ? (Number(v) as Tier) : undefined), f.tiers);
  f.sources = pick("src", (v) => (/^[a-z0-9-]+$/.test(v) ? v : undefined), f.sources);
  f.cities = p.getAll("city").filter(Boolean);
  const days = Number(p.get("days"));
  f.postedWithinDays = (DAYS as readonly number[]).includes(days) ? (days as Filters["postedWithinDays"]) : null;
  const restricted = p.get("restricted");
  if (restricted !== null) f.hideRestricted = restricted !== "0";
  f.includeClosed = p.get("closed") === "1";
  f.hideApplied = p.get("applied") === "hide";
  const sort = p.get("sort");
  f.sort = sort === "found" || sort === "fit" ? sort : "posted";
  f.q = p.get("q") ?? "";
  return f;
}

export type DayGroup = { key: string; label: string; jobs: Job[] };

/**
 * Splits an already-sorted list into one group per calendar day, newest day first ("Today", "Yesterday", "Wednesday", "Nov 28"), by the date the
 * list is sorted on. A date-only posting is a UTC date; anything else is read in the viewer's time zone.
 */
export function groupByDay(jobs: Job[], sort: Filters["sort"], now: Date): DayGroup[] {
  const ymd = (d: Date, utc: boolean): string =>
    utc ? d.toISOString().slice(0, 10) : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const today = ymd(now, false);
  const yesterday = ymd(new Date(now.getTime() - 86_400_000), false);
  const label = (key: string): string => {
    if (key === today) return "Today";
    if (key === yesterday) return "Yesterday";
    const d = new Date(`${key}T12:00:00`);
    const days = (now.getTime() - d.getTime()) / 86_400_000;
    if (days < 7 && days > 0) return d.toLocaleDateString(undefined, { weekday: "long" });
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
  };
  // One group per day even when the sorted order interleaves days (a date-only posting is a UTC date, a timed one is
  // local), so no day appears twice and each heading's key is unique.
  const byDay = new Map<string, DayGroup>();
  for (const job of jobs) {
    const iso = sort === "found" ? job.firstSeenAt : effectiveDate(job);
    const key = ymd(new Date(iso), sort !== "found" && job.postedPrecision === "day");
    const group = byDay.get(key);
    if (group) group.jobs.push(job);
    else byDay.set(key, { key, label: label(key), jobs: [job] });
  }
  return [...byDay.values()].sort((a, b) => b.key.localeCompare(a.key));
}
