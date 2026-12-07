import type { CompanyEntry, Http, RawJob } from "../types.js";
import { fetchAshby } from "./ashby.js";
import { fetchBambooHr } from "./bamboohr.js";
import { fetchGreenhouse } from "./greenhouse.js";
import { fetchLever } from "./lever.js";
import { fetchPhenom } from "./phenom.js";
import { fetchRecruitee } from "./recruitee.js";
import { fetchRippling } from "./rippling.js";
import { fetchSmartRecruiters } from "./smartrecruiters.js";
import { fetchWorkable } from "./workable.js";
import { fetchWorkday } from "./workday.js";

export type AtsFetcher = (entry: CompanyEntry, http: Http) => Promise<RawJob[]>;

/** One fetcher per company-board ATS; "custom" employers are served by the bespoke adapters in ./bigtech. */
export const ATS_FETCHERS = {
  greenhouse: fetchGreenhouse, lever: fetchLever, ashby: fetchAshby, workday: fetchWorkday,
  workable: fetchWorkable, smartrecruiters: fetchSmartRecruiters, bamboohr: fetchBambooHr, recruitee: fetchRecruitee, rippling: fetchRippling,
  phenom: fetchPhenom,
} as const satisfies Record<string, AtsFetcher>;

/** The board's own public page, for a person to open when the feed cannot read it. Null for bespoke adapters. */
export function boardPageUrl(e: CompanyEntry): string | null {
  switch (e.ats) {
    case "workday": return e.site && e.wd !== undefined ? `https://${e.slug}.wd${e.wd}.myworkdayjobs.com/${e.site}` : null;
    case "greenhouse": return `https://job-boards.greenhouse.io/${e.slug}`;
    case "lever": return `https://jobs.lever.co/${e.slug}`;
    case "ashby": return `https://jobs.ashbyhq.com/${e.slug}`;
    case "bamboohr": return `https://${e.slug}.bamboohr.com/careers`;
    case "workable": return `https://apply.workable.com/${e.slug}/`;
    case "smartrecruiters": return `https://careers.smartrecruiters.com/${e.slug}`;
    case "recruitee": return `https://${e.slug}.recruitee.com/`;
    case "rippling": return `https://ats.rippling.com/${e.slug}/jobs`;
    case "phenom": return `https://${e.slug}/${e.site ?? "global/en"}/search-results`;
    default: return null;
  }
}
