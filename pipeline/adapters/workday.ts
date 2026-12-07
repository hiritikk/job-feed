import { parseLocations } from "../location.js";
import type { CompanyEntry, Http, RawJob } from "../types.js";

type WdPosting = { title: string; externalPath: string; locationsText?: string; postedOn?: string; bulletFields?: string[] };
type WdFacetValue = { descriptor?: string; id?: string; count?: number; facetParameter?: string; values?: WdFacetValue[] };
type WdFacet = { facetParameter?: string; descriptor?: string; values?: WdFacetValue[] };
type WdPage = { total?: number; jobPostings?: WdPosting[]; facets?: WdFacet[] };

export type WorkdayOptions = {
  /** Pages (20 postings each) read from the Canada-filtered list, newest first. */
  maxPages?: number;
  now?: Date;
  /** Waits before each extra try when Workday answers 429 (its bot check challenges a share of scripted requests at random). */
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
};

const PAGE = 20;
const DAY = 86_400_000;
// Short on purpose: http.ts already retries a 429 once, and the run gives Workday a time budget (run.ts).
const DEFAULT_RETRY_DELAYS_MS = [3_000, 8_000];

/** "…/Analyst--Global-Markets_R260027057" -> "R260027057"; the same id names the opening on the employer's other sites. */
export function workdayReqId(externalPath: string, bullet?: string): string | undefined {
  const tail = /_([A-Za-z]{0,4}-?\d{4,}(?:-\d+)?)$/.exec(externalPath)?.[1];
  if (tail) return tail;
  return bullet && /^[A-Za-z]{0,4}-?\d{4,}(-\d+)?$/.test(bullet) ? bullet : undefined;
}

/** Workday only exposes relative dates ("Posted 7 Days Ago"); the result is approximate. */
export function parseWorkdayPosted(text: string, now: Date): string {
  const t = text.toLowerCase();
  let days: number | null = null;
  if (/posted today/.test(t)) days = 0;
  else if (/posted yesterday/.test(t)) days = 1;
  else {
    const m = /posted (\d+)\+?\s*days? ago/.exec(t);
    if (m) days = Number(m[1]);
  }
  return days === null ? now.toISOString() : new Date(now.getTime() - days * DAY).toISOString();
}

export type CanadaFilter = { param: string; ids: string[]; country: boolean };

/**
 * Finds the facet that limits a board to Canada: a country value "Canada" if the board has one, otherwise every
 * Canadian value of its location facet (some boards, e.g. Capital One, list only cities). Null when the board lists
 * no Canadian place at all.
 */
export function findCanadaFilter(facets: WdFacet[] | undefined): CanadaFilter | null {
  let best: CanadaFilter | null = null;
  // A value spelled "Canada" counts as the country filter only in a facet that is about countries ("locationCountry",
  // "Location_Country"); elsewhere (a city list, a job family) it is just one more Canadian place.
  const visit = (param: string | undefined, values: WdFacetValue[] | undefined): CanadaFilter | null => {
    const ids: string[] = [];
    for (const v of values ?? []) {
      if (v.facetParameter) {
        const nested = visit(v.facetParameter, v.values);
        if (nested?.country) return nested;
        continue;
      }
      if (!param || !v.id || !v.descriptor) continue;
      if (/^\s*canada\s*$/i.test(v.descriptor) && /country/i.test(param)) return { param, ids: [v.id], country: true };
      if (parseLocations([v.descriptor]).countries.includes("CA")) ids.push(v.id);
    }
    if (param && ids.length > 0 && (!best || ids.length > best.ids.length)) best = { param, ids, country: false };
    return null;
  };
  for (const f of facets ?? []) {
    const country = visit(f.facetParameter, f.values);
    if (country) return country;
  }
  return best;
}

export async function fetchWorkday(entry: CompanyEntry, http: Http, opts: WorkdayOptions = {}): Promise<RawJob[]> {
  if (!entry.site || entry.wd === undefined) throw new Error(`workday ${entry.slug}: missing site/wd`);
  const maxPages = opts.maxPages ?? 3;
  const now = opts.now ?? new Date();
  const delays = opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const base = `https://${entry.slug}.wd${entry.wd}.myworkdayjobs.com`;
  const endpoint = `${base}/wday/cxs/${entry.slug}/${entry.site}/jobs`;
  const seen = new Map<string, RawJob>();

  const page = async (body: Record<string, unknown>): Promise<WdPage> => {
    for (let attempt = 0; ; attempt++) {
      try {
        const data = await http.json<WdPage>(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        if (!data || !Array.isArray(data.jobPostings)) throw new Error(`workday ${entry.slug}: response has no jobPostings array`);
        return data;
      } catch (err) {
        if (attempt >= delays.length || !/\bHTTP 429\b/.test((err as Error).message)) throw err;
        await sleep(delays[attempt]);
      }
    }
  };

  const add = (postings: WdPosting[], fallbackLocation: string | null) => {
    for (const j of postings) {
      const known = seen.get(j.externalPath);
      if (known) {
        if (known.locations.length === 0 && fallbackLocation) known.locations = [fallbackLocation];
        continue;
      }
      const placeholder = !j.locationsText || /^\d+\s+locations?$/i.test(j.locationsText);
      const loc = !placeholder ? [j.locationsText!] : fallbackLocation ? [fallbackLocation] : [];
      seen.set(j.externalPath, {
        source: "workday",
        sourceId: j.bulletFields?.[0] ?? j.externalPath,
        reqId: workdayReqId(j.externalPath, j.bulletFields?.[0]),
        company: entry.name,
        title: j.title,
        url: `${base}/${entry.site}${j.externalPath}`,
        locations: loc,
        postedAt: parseWorkdayPosted(j.postedOn ?? "", now),
        // "Posted 14 Days Ago" is accurate to the day; "30+" is only a lower bound
        postedPrecision: /posted (today|yesterday|\d+ days? ago)/i.test(j.postedOn ?? "") && !/\+/.test(j.postedOn ?? "") ? "day" : "approx",
      });
    }
  };

  // 1. The newest postings anywhere (an empty search is sorted newest first); its facets say how to ask for Canada.
  const first = await page({ appliedFacets: {}, limit: PAGE, offset: 0, searchText: "" });
  add(first.jobPostings!, null);

  // 2. Every Canadian posting, newest first. With a filter applied, "3 Locations" is known to include Canada.
  const canada = findCanadaFilter(first.facets);
  const appliedFacets = canada ? { [canada.param]: canada.ids } : {};
  const searchText = canada ? "" : "Canada"; // no Canadian facet value: fall back to a text search
  let total = Infinity; // Workday only reports `total` on the first page
  for (let p = 0; p < maxPages && p * PAGE < total; p++) {
    let data: WdPage;
    try {
      data = await page({ appliedFacets, limit: PAGE, offset: p * PAGE, searchText });
    } catch (err) {
      if (seen.size === 0) throw err;
      break; // Workday is a windowed source: what was read is still good, and nothing is closed for being absent
    }
    if (p === 0) total = data.total ?? data.jobPostings!.length;
    if (data.jobPostings!.length === 0) break;
    add(data.jobPostings!, canada ? "Canada" : null);
  }
  return [...seen.values()];
}
