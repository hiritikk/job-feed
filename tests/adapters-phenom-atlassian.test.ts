import { describe, expect, test } from "vitest";
import { fetchPhenom } from "../pipeline/adapters/phenom.js";
import { fetchAtlassian, parseAtlassianDate } from "../pipeline/adapters/bigtech/atlassian.js";
import type { CompanyEntry, Http } from "../pipeline/types.js";

describe("fetchPhenom", () => {
  const bmo: CompanyEntry = { name: "BMO", ats: "phenom", slug: "jobs.bmo.com", tier: 2, site: "ca/en" };
  const job = (n: number, extra: Record<string, unknown> = {}) => ({
    jobId: `R${n}`, title: `Analyst &amp; Associate ${n}`, multi_location: ["Toronto, ON M8X 1C4, Canada"], postedDate: "2026-09-30T00:00:00.000+0000",
    type: "Intern (Fixed Term)", category: "Finance", descriptionTeaser: "Summer 2027.", ...extra,
  });

  test("posts the site's locale, pages 100 at a time and builds public job-page links", async () => {
    const bodies: any[] = [];
    const http: Http = {
      json: async (url: string, init?: RequestInit) => {
        expect(url).toBe("https://jobs.bmo.com/widgets");
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        const jobs = body.from === 0 ? Array.from({ length: 100 }, (_, i) => job(i)) : [job(100, { postedDate: "2026-12-02T18:19:10.000+0000" })];
        return { refineSearch: { status: 200, totalHits: 101, data: { jobs } } } as never;
      },
      text: async () => "",
    };
    const jobs = await fetchPhenom(bmo, http);
    expect(bodies.map((b) => [b.from, b.size, b.lang, b.country, b.ddoKey])).toEqual([[0, 100, "en_ca", "ca", "refineSearch"], [100, 100, "en_ca", "ca", "refineSearch"]]);
    expect(jobs).toHaveLength(101);
    expect(jobs[0]).toMatchObject({
      source: "phenom", company: "BMO", sourceId: "R0", title: "Analyst & Associate 0",
      url: "https://jobs.bmo.com/ca/en/job/R0/analyst-associate-0", locations: ["Toronto, ON M8X 1C4, Canada"],
      postedAt: "2026-09-30T00:00:00.000Z", postedPrecision: "day",
    });
    expect(jobs[0].descriptionHtml).toContain("Employment type: Intern (Fixed Term).");
    expect(jobs[100].postedPrecision).toBe("exact");
  });

  test("a global site uses the global locale", async () => {
    let body: any;
    const http: Http = { json: async (_u: string, init?: RequestInit) => ((body = JSON.parse(String(init?.body))), { refineSearch: { totalHits: 0, data: { jobs: [] } } }) as never, text: async () => "" };
    await fetchPhenom({ ...bmo, slug: "careers.manulife.com", site: "global/en" }, http);
    expect([body.lang, body.country]).toEqual(["en_global", "global"]);
  });

  test("an unexpected payload throws, and a listing too large to page through throws instead of looking complete", async () => {
    await expect(fetchPhenom(bmo, { json: async () => ({ status: "x" }) as never, text: async () => "" })).rejects.toThrow(/refineSearch/);
    const huge: Http = { json: async () => ({ refineSearch: { totalHits: 99_999, data: { jobs: [job(1)] } } }) as never, text: async () => "" };
    await expect(fetchPhenom(bmo, huge)).rejects.toThrow(/more than/);
  });
});

describe("fetchAtlassian", () => {
  test("maps listings to the careers page and cleans padded locations", async () => {
    const http: Http = {
      json: async () => [{ id: 123, title: "Software Engineer, 2027 Graduate Canada", locations: ["Canada -     Canada", "Remote - Remote"], overview: "<p>x</p>", portalJobPost: { updatedDate: "2026-12-04 01:44 PM" } }] as never,
      text: async () => "",
    };
    const [j] = await fetchAtlassian(http);
    expect(j).toMatchObject({ source: "atlassian", company: "Atlassian", url: "https://www.atlassian.com/company/careers/details/123", locations: ["Canada - Canada", "Remote - Remote"], postedAt: "2026-12-04T13:44:00.000Z", postedPrecision: "approx" });
  });
  test("dates", () => {
    expect(parseAtlassianDate("2026-12-04 12:05 AM")).toBe("2026-12-04T00:05:00.000Z");
    expect(parseAtlassianDate("nonsense")).toBeNull();
  });
});
