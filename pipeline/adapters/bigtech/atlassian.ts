// Atlassian lists every opening on its own careers site, which loads them from this endpoint (one JSON array, no paging;
// verified 2026-12-06). The postings themselves live on iCIMS; the careers page link is the stable public one.
import type { Http, RawJob } from "../../types.js";

type Listing = { id: number; title: string; locations?: string[]; overview?: string; portalJobPost?: { updatedDate?: string } };

/** "2026-12-04 01:44 AM" (UTC) -> ISO. It is the last update, not the posting date, so it is only approximate. */
export function parseAtlassianDate(text: string | undefined): string | null {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d) (AM|PM)$/.exec(text?.trim() ?? "");
  if (!m) return null;
  const hour = (Number(m[4]) % 12) + (m[6] === "PM" ? 12 : 0);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour, Number(m[5]))).toISOString();
}

export async function fetchAtlassian(http: Http): Promise<RawJob[]> {
  const data = await http.json<Listing[]>("https://www.atlassian.com/endpoint/careers/listings");
  if (!Array.isArray(data)) throw new Error("atlassian: response is not a list");
  return data.map((l) => ({
    source: "atlassian", sourceId: String(l.id), company: "Atlassian", title: l.title,
    url: `https://www.atlassian.com/company/careers/details/${l.id}`,
    // "Canada -     Canada", "Toronto - Canada -   Toronto,  ON Canada": collapse the padding
    locations: (l.locations ?? []).map((s) => s.replace(/\s+/g, " ").replace(/\s+,/g, ",").trim()),
    postedAt: parseAtlassianDate(l.portalJobPost?.updatedDate), postedPrecision: "approx",
    descriptionHtml: l.overview,
  }));
}
