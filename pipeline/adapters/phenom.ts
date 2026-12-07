import { toIso } from "../normalize.js";
import type { CompanyEntry, Http, RawJob } from "../types.js";

// Phenom "CareerConnect" sites (jobs.bmo.com, jobs.rbc.com, careers.manulife.com, ...). The search page calls a public
// JSON endpoint on the same host: POST {origin}/widgets with ddoKey "refineSearch". Several banks run one of these in
// front of a Workday board; unlike Workday's own hosts they are not behind a bot check, so they are the reliable way in.
// Row shape: { ats: phenom, slug: <host>, site: <country>/<lang> as in the site's own URLs, e.g. "ca/en" }.
// Approach adapted from career-ops providers/phenom.mjs (MIT, github.com/santifer/career-ops).

type PhJob = {
  jobId?: string; reqId?: string; title?: string; location?: string; multi_location?: string[]; cityStateCountry?: string;
  postedDate?: string; dateCreated?: string; descriptionTeaser?: string; type?: string; category?: string;
};
type PhResponse = { refineSearch?: { status?: number; totalHits?: number; data?: { jobs?: PhJob[] } } };

// Large pages: paging through 100 at a time returned an unstable order (different postings skipped and repeated on each
// read, 7-16% at RBC), so this reads few pages, keeps each posting once, and is not treated as a complete listing.
const PAGE = 500;
const MAX_PAGES = 6;

const slugify = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "job";
const decode = (s: string): string => s.replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&#xa;/gi, " ");

export async function fetchPhenom(entry: CompanyEntry, http: Http): Promise<RawJob[]> {
  const [country, lang] = (entry.site ?? "ca/en").split("/");
  if (!country || !lang) throw new Error(`phenom ${entry.slug}: site must look like "ca/en"`);
  const origin = `https://${entry.slug}`;
  const out = new Map<string, RawJob>();
  let total = Infinity;
  for (let page = 0; page < MAX_PAGES && page * PAGE < total; page++) {
    const data = await http.json<PhResponse>(`${origin}/widgets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        lang: `${lang}_${country}`, country, pageName: "search-results", ddoKey: "refineSearch", siteType: "external",
        from: page * PAGE, size: PAGE, jobs: true, counts: true, all_fields: ["category", "country", "city", "type"],
        keywords: "", global: true, selected_fields: {},
      }),
    });
    const rs = data?.refineSearch;
    const jobs = rs?.data?.jobs;
    if (!rs || !Array.isArray(jobs)) throw new Error(`phenom ${entry.slug}: response has no refineSearch.data.jobs`);
    if (page === 0) {
      total = rs.totalHits ?? jobs.length;
      if (total > MAX_PAGES * PAGE) throw new Error(`phenom ${entry.slug}: ${total} postings is more than the ${MAX_PAGES * PAGE} this reader pages through`);
    }
    if (jobs.length === 0) break;
    for (const j of jobs) {
      const id = j.jobId ?? j.reqId;
      if (!id || !j.title || out.has(String(id))) continue;
      const title = decode(j.title);
      const locations = (j.multi_location?.length ? j.multi_location : [j.location ?? j.cityStateCountry ?? ""]).map(decode).filter(Boolean);
      // The employment type ("Intern (Fixed Term)") is kept in the text so the classifier can see it.
      const teaser = [j.type ? `Employment type: ${j.type}.` : "", j.category ? `Category: ${j.category}.` : "", j.descriptionTeaser ?? ""].filter(Boolean).join(" ");
      out.set(String(id), {
        source: "phenom", sourceId: String(id), reqId: String(id), company: entry.name, title,
        url: `${origin}/${country}/${lang}/job/${encodeURIComponent(String(id))}/${slugify(title)}`,
        locations, postedAt: toIso(j.postedDate ?? j.dateCreated), descriptionHtml: decode(teaser),
        // most sites stamp the posting date at midnight: that is a day, not an exact time
        postedPrecision: /T00:00:00(\.0+)?(Z|[+-]00:?00)?$/.test(j.postedDate ?? j.dateCreated ?? "") ? "day" : "exact",
      });
    }
  }
  return [...out.values()];
}
