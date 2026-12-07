export type Country = "CA" | "US" | "GB" | "EU" | "OTHER";
export type RoleType = "sde" | "ml-ai" | "backend" | "fullstack" | "infra" | "data" | "other";
export type Level = "new-grad" | "early-career" | "intern" | "other";
/** swe: software new-grad roles (the default); fin: accounting and finance student roles (see pipeline/finance.ts). */
export type Track = "swe" | "fin";
export type WorkAuth = "none" | "restricted" | "no-sponsorship" | "sponsors" | "unknown";
export type RemoteMode = "remote" | "hybrid" | "onsite" | "unknown";
export type Tier = 1 | 2 | 3;
/** exact = timestamp from the source; day = date only; approx = relative/estimated ("Posted 7 Days Ago"); none = unknown. */
export type PostedPrecision = "exact" | "day" | "approx" | "none";
export type LinkStatus = "ok" | "dead" | "unknown";

/** JEV's judgement of a posting against the private profile: 0 to 1, a reason it cannot work (or null), and short notes about the posting. */
export type Fit = { score: number; skip: string | null; reasons: string[]; /** JEV read it as a new-grad or early-career role whose graduation window does not exclude you. */ newGrad?: boolean };

export type Job = {
  id: string;
  company: string;
  title: string;
  url: string;
  locations: string[];
  countries: Country[];
  cities: string[];
  remote: RemoteMode;
  remoteRegions: string[];
  postedAt: string;
  postedApprox: boolean;
  postedPrecision: PostedPrecision;
  firstSeenAt: string;
  lastSeenAt: string;
  closedAt: string | null;
  linkStatus: LinkStatus;
  linkCheckedAt: string | null;
  /** Where a shortlink or tracker redirect really lands (set by the link checker); the site links here when present. */
  resolvedUrl: string | null;
  source: string;
  sources: string[];
  roleType: RoleType;
  level: Level;
  gradYear: 2026 | 2027 | 2028 | null;
  /** Smallest years of experience the posting asks for; undefined on data published before this field existed. */
  yearsRequired?: number | null;
  /** The latest month (YYYY-MM) the posting lets you start in, when it states one. */
  startBy?: string | null;
  workAuth: WorkAuth;
  tier: Tier;
  snippet: string;
  /** Absent until the posting has been rated (and always absent when fit ratings are off). */
  fit?: Fit;
  /** Employer requisition id (see RawJob.reqId); absent when the source has none. */
  reqId?: string;
  /** Absent on software postings and on data published before tracks existed. */
  track?: Track;
  /** fin track: the area (audit, tax, banking, ...) and the work term the posting names ("Summer 2027"), if any. */
  area?: string;
  term?: string | null;
};

export type RawJob = {
  source: string;
  sourceId: string;
  company: string;
  title: string;
  url: string;
  locations: string[];
  postedAt: string | null;
  postedApprox?: boolean;
  postedPrecision?: PostedPrecision;
  descriptionHtml?: string;
  remoteHint?: boolean;
  sponsorshipHint?: string;
  /** The employer's requisition id when the source exposes one (Workday, Phenom): the same opening carries it on every
   * site the employer runs, so it identifies duplicates across sources and across an employer's campus and main sites. */
  reqId?: string;
};

export type SourceHealth = {
  source: string;
  status: "ok" | "stale" | "failed";
  lastSuccessAt: string | null;
  jobCount: number;
  error?: string;
  /** Boards of this source that failed or were skipped on the last run (company boards only), for checking by hand. */
  blocked?: BlockedBoard[];
};

export type BlockedBoard = { name: string; tier: number; url: string };

export type Http = {
  json<T = unknown>(url: string, init?: RequestInit): Promise<T>;
  text(url: string, init?: RequestInit): Promise<string>;
};

export type CompanyEntry = {
  name: string;
  ats: "greenhouse" | "lever" | "ashby" | "workday" | "workable" | "smartrecruiters" | "bamboohr" | "recruitee" | "rippling" | "phenom" | "custom";
  slug: string;
  tier: Tier;
  site?: string;
  wd?: number;
};

export type JobsFile = { generatedAt: string; sources: SourceHealth[]; jobs: Job[] };
