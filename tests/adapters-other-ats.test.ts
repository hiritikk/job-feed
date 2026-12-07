import { describe, test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fetchWorkday, findCanadaFilter, parseWorkdayPosted, workdayReqId } from "../pipeline/adapters/workday.js";
import { fetchWorkable } from "../pipeline/adapters/workable.js";
import { fetchSmartRecruiters } from "../pipeline/adapters/smartrecruiters.js";
import type { CompanyEntry, Http } from "../pipeline/types.js";

const fixture = (name: string) => JSON.parse(readFileSync(`tests/fixtures/${name}.json`, "utf8"));

describe("parseWorkdayPosted", () => {
  const now = new Date("2026-10-27T12:00:00Z");
  test.each([
    ["Posted 7 Days Ago", "2026-10-20T12:00:00.000Z"],
    ["Posted Today", "2026-10-27T12:00:00.000Z"],
    ["Posted Yesterday", "2026-10-26T12:00:00.000Z"],
    ["Posted 30+ Days Ago", "2026-09-27T12:00:00.000Z"],
    ["Posted 1 Day Ago", "2026-10-26T12:00:00.000Z"],
  ])("%s", (text, iso) => expect(parseWorkdayPosted(text, now)).toBe(iso));
  test("unparseable text falls back to now", () => {
    expect(parseWorkdayPosted("???", now)).toBe(now.toISOString());
  });
});

describe("fetchWorkday", () => {
  const nvidia: CompanyEntry = { name: "NVIDIA", ats: "workday", slug: "nvidia", tier: 1, site: "NVIDIAExternalCareerSite", wd: 5 };
  const wd = fixture("workday");
  const now = new Date("2026-10-27T12:00:00Z");
  const noWait = { now, sleep: async () => {} };
  const post = (n: number, extra: Record<string, unknown> = {}) => ({ title: `Job ${n}`, externalPath: `/job/x/Job_${n}`, locationsText: "Toronto, ON", postedOn: "Posted Today", bulletFields: [`JR${n}`], ...extra });
  const countryFacets = [{ facetParameter: "locationCountry", descriptor: "Country", values: [{ descriptor: "United States of America", id: "us1", count: 900 }, { descriptor: "Canada", id: "ca1", count: 40 }] }];
  /** A fake board: records each request body and answers with `respond(body)`. */
  const board = (respond: (body: any) => unknown) => {
    const calls: any[] = [];
    const http: Http = { json: async (url: string, init?: RequestInit) => { const body = JSON.parse(String(init?.body)); calls.push({ url, ...body }); return respond(body) as never; }, text: async () => "" };
    return { http, calls };
  };

  test("reads the newest page, then only Canadian postings through the board's country facet", async () => {
    const { http, calls } = board((b) => b.appliedFacets.locationCountry ? { total: 2, jobPostings: [post(1), post(2, { locationsText: "3 Locations" })] } : { total: 900, facets: countryFacets, jobPostings: [post(3, { locationsText: "Austin, TX" })] });
    const jobs = await fetchWorkday(nvidia, http, noWait);
    expect(calls[0]).toMatchObject({ url: "https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/jobs", appliedFacets: {}, searchText: "", offset: 0 });
    expect(calls[1]).toMatchObject({ appliedFacets: { locationCountry: ["ca1"] }, searchText: "", offset: 0 });
    expect(calls).toHaveLength(2); // total 2 fits in one page
    expect(jobs.map((j) => j.locations)).toEqual([["Austin, TX"], ["Toronto, ON"], ["Canada"]]); // "3 Locations" inside the Canada filter is Canada
  });

  test("a board with only city values filters on every Canadian city (Capital One's shape)", async () => {
    const facets = [{ facetParameter: "locationMainGroup", values: [{ facetParameter: "locations", descriptor: "Locations", values: [
      { descriptor: "McLean, VA", id: "mc" }, { descriptor: "Toronto, ON", id: "to" }, { descriptor: "Vancouver, WA", id: "vw" }, { descriptor: "Montréal, QC", id: "mt" }] }] }];
    const { http, calls } = board((b) => (Object.keys(b.appliedFacets).length ? { total: 1, jobPostings: [post(1)] } : { total: 50, facets, jobPostings: [] }));
    await fetchWorkday(nvidia, http, noWait);
    expect(calls[1].appliedFacets).toEqual({ locations: ["to", "mt"] });
  });

  test("a board with no Canadian place falls back to a 'Canada' text search", async () => {
    const { http, calls } = board(() => ({ total: 0, facets: [{ facetParameter: "locationCountry", values: [{ descriptor: "Germany", id: "de" }] }], jobPostings: [] }));
    await fetchWorkday(nvidia, http, noWait);
    expect(calls[1]).toMatchObject({ appliedFacets: {}, searchText: "Canada" });
  });

  test("a posting first seen as '3 Locations' on the newest page gets Canada once the filtered list returns it", async () => {
    const { http } = board((b) => (b.appliedFacets.locationCountry ? { total: 1, jobPostings: [post(1, { locationsText: "3 Locations" })] } : { total: 9, facets: countryFacets, jobPostings: [post(1, { locationsText: "3 Locations" })] }));
    const jobs = await fetchWorkday(nvidia, http, noWait);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].locations).toEqual(["Canada"]);
  });

  test("pages the Canadian list up to maxPages (newest first), not to the end", async () => {
    const { http, calls } = board((b) => (b.appliedFacets.locationCountry ? { total: 500, jobPostings: Array.from({ length: 20 }, (_, i) => post(b.offset + i)) } : { total: 900, facets: countryFacets, jobPostings: [] }));
    const jobs = await fetchWorkday(nvidia, http, { ...noWait, maxPages: 3 });
    expect(calls.slice(1).map((c) => c.offset)).toEqual([0, 20, 40]);
    expect(jobs).toHaveLength(60);
  });

  test("a 429 (Workday's bot check) is retried after a wait; other errors are not", async () => {
    let n = 0;
    const waits: number[] = [];
    const http: Http = { json: async () => { if (n++ < 2) throw new Error("HTTP 429 https://x"); return { total: 0, jobPostings: [] } as never; }, text: async () => "" };
    await fetchWorkday(nvidia, http, { now, retryDelaysMs: [5, 6, 7], sleep: async (ms) => { waits.push(ms); } });
    expect(waits).toEqual([5, 6]);
    const broken: Http = { json: async () => { throw new Error("HTTP 500 https://x"); }, text: async () => "" };
    await expect(fetchWorkday(nvidia, broken, { now, retryDelaysMs: [5], sleep: async () => { throw new Error("should not wait"); } })).rejects.toThrow(/HTTP 500/);
  });

  test("gives up after the last retry", async () => {
    const http: Http = { json: async () => { throw new Error("HTTP 429 https://x"); }, text: async () => "" };
    await expect(fetchWorkday(nvidia, http, { now, retryDelaysMs: [1, 1], sleep: async () => {} })).rejects.toThrow(/429/);
  });

  test("maps fixture jobs with absolute urls, ids and day/approx precision", async () => {
    const { http } = board(() => ({ ...wd, facets: [] }));
    const jobs = await fetchWorkday(nvidia, http, noWait);
    expect(jobs[0]).toMatchObject({ source: "workday", company: "NVIDIA", url: `https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite${wd.jobPostings[0].externalPath}`, sourceId: wd.jobPostings[0].bulletFields[0] });
    const dated = board(() => ({ total: 2, jobPostings: [post(1, { postedOn: "Posted 14 Days Ago" }), post(2, { postedOn: "Posted 30+ Days Ago" })] }));
    expect((await fetchWorkday(nvidia, dated.http, noWait)).map((j) => j.postedPrecision)).toEqual(["day", "approx"]);
  });

  test("a payload without jobPostings throws", async () => {
    const http: Http = { json: async () => ({ errorCode: "x" }) as never, text: async () => "" };
    await expect(fetchWorkday(nvidia, http, noWait)).rejects.toThrow(/jobPostings/);
  });

  test("a later page that fails keeps what was already read", async () => {
    let n = 0;
    const http: Http = { json: async () => { if (n++ === 2) throw new Error("HTTP 500 x"); return { total: 100, facets: countryFacets, jobPostings: [post(n)] } as never; }, text: async () => "" };
    expect(await fetchWorkday(nvidia, http, noWait)).toHaveLength(2);
  });

  test("requisition ids come from the posting path (the id the employer's other sites use)", () => {
    expect(workdayReqId("/job/Toronto-ON-CAN/Analyst--Global-Markets_R260027057", "R260027057")).toBe("R260027057");
    expect(workdayReqId("/job/Waterloo/Engineer_JR26101403-1")).toBe("JR26101403-1");
    expect(workdayReqId("/job/x/Some-Title", "Toronto")).toBeUndefined();
  });

  test("'Canada' outside a country facet is not taken as the country filter", () => {
    const facets = [
      { facetParameter: "locations", values: [{ descriptor: "Canada", id: "remote-ca" }, { descriptor: "Toronto, ON", id: "to" }] },
      { facetParameter: "Location_Country", values: [{ descriptor: "Canada", id: "ca" }] },
    ];
    expect(findCanadaFilter(facets)).toEqual({ param: "Location_Country", ids: ["ca"], country: true });
  });
});

describe("fetchWorkable", () => {
  const wk = fixture("workable");
  const entry: CompanyEntry = { name: "Hugging Face", ats: "workable", slug: "huggingface", tier: 2 };
  test("maps widget jobs", async () => {
    const http: Http = { json: async () => wk as never, text: async () => "" };
    const jobs = await fetchWorkable(entry, http);
    expect(jobs).toHaveLength(5);
    expect(jobs[0]).toMatchObject({
      source: "workable", company: "Hugging Face", title: wk.jobs[0].title, url: wk.jobs[0].url,
      sourceId: wk.jobs[0].shortcode, remoteHint: true,
    });
    expect(jobs[0].locations).toContain("Paris, France");
    expect(jobs[0].postedAt).toBe("2026-05-29T00:00:00.000Z");
  });
  test("payload without jobs throws", async () => {
    const http: Http = { json: async () => ({}) as never, text: async () => "" };
    await expect(fetchWorkable(entry, http)).rejects.toThrow(/jobs/);
  });
});

describe("fetchSmartRecruiters", () => {
  const sr = fixture("smartrecruiters");
  const entry: CompanyEntry = { name: "ServiceNow", ats: "smartrecruiters", slug: "ServiceNow", tier: 2 };
  test("maps postings", async () => {
    const http: Http = { json: async () => ({ ...sr, totalFound: 5 }) as never, text: async () => "" };
    const jobs = await fetchSmartRecruiters(entry, http);
    expect(jobs).toHaveLength(5);
    expect(jobs[0]).toMatchObject({
      source: "smartrecruiters", company: "ServiceNow", sourceId: sr.content[0].id, title: sr.content[0].name,
      url: `https://jobs.smartrecruiters.com/ServiceNow/${sr.content[0].id}`, postedAt: sr.content[0].releasedDate,
      locations: ["Vancouver, British Columbia, Canada"], remoteHint: true,
    });
  });
  test("asks for Canadian postings explicitly, then the worldwide list, and merges them without duplicates", async () => {
    const urls: string[] = [];
    const posting = (id: string, name: string) => ({ ...sr.content[0], id, name });
    const http: Http = {
      json: async (url: string) => {
        urls.push(url);
        return (url.includes("country=ca")
          ? { totalFound: 2, content: [posting("1", "Canada role"), posting("2", "Shared role")] }
          : { totalFound: 2, content: [posting("2", "Shared role"), posting("3", "World role")] }) as never;
      },
      text: async () => "",
    };
    const jobs = await fetchSmartRecruiters(entry, http);
    expect(urls[0]).toContain("country=ca");
    expect(urls.some((u) => !u.includes("country="))).toBe(true);
    expect(jobs.map((j) => j.sourceId).sort()).toEqual(["1", "2", "3"]);
  });
  test("totalFound 0 returns []", async () => {
    const http: Http = { json: async () => ({ offset: 0, limit: 5, totalFound: 0, content: [] }) as never, text: async () => "" };
    expect(await fetchSmartRecruiters(entry, http)).toEqual([]);
  });
  test("payload without content throws", async () => {
    const http: Http = { json: async () => ({ message: "no" }) as never, text: async () => "" };
    await expect(fetchSmartRecruiters(entry, http)).rejects.toThrow(/content/);
  });
});
