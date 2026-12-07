import { fitLabel, formatApplied, formatWhen, isPostedToday, notRecheckedSince } from "../lib/format";
import type { Job } from "../lib/types";

const LEVEL_TEXT = { "new-grad": "New grad", "early-career": "Early career", intern: "Internship" } as const;
export const AREA_TEXT: Record<string, string> = {
  audit: "Audit", tax: "Tax", advisory: "Advisory", accounting: "Accounting", finance: "Finance", banking: "Banking",
  investments: "Investments", "insurance-risk": "Insurance and risk", business: "Business",
};
const REGION_TEXT: Record<string, string> = { CA: "Canada", US: "the US", GB: "the UK", EU: "Europe", OTHER: "other regions" };

export const applyUrl = (job: Job): string => job.resolvedUrl ?? job.url;

/** One quiet row. Only exceptions get a signpost: new, estimated or missing dates, work-authorization limits, broken links. */
export function JobRow({ job, now, isNew, applied, onOpen, onToggleApplied, underDayHeading = false }: { job: Job; now: Date; isNew: boolean; underDayHeading?: boolean; applied: string | null; onOpen: (job: Job) => void; onToggleApplied: (job: Job) => void }) {
  const when = formatWhen(job, now);
  const where = job.cities.length > 0 ? job.cities.slice(0, 3).join(", ") + (job.cities.length > 3 ? ` +${job.cities.length - 3}` : "") : job.locations[0] ?? "Location not stated";
  const level: string[] = job.track === "fin"
    ? [AREA_TEXT[job.area ?? ""] ?? job.area ?? "", job.term ?? ""].filter(Boolean)
    : job.level === "other" ? [] : [LEVEL_TEXT[job.level] + (job.gradYear ? ` ${job.gradYear}` : "")];
  const remote = job.remote === "remote" ? `Remote${job.remoteRegions.length ? ` in ${job.remoteRegions.map((r) => REGION_TEXT[r] ?? r).join(", ")}` : ""}` : job.remote === "hybrid" ? "Hybrid" : null;
  const dead = job.linkStatus === "dead";
  const fit = fitLabel(job);
  const stale = notRecheckedSince(job, now);
  const soft = job.postedPrecision === "none" || job.postedPrecision === "approx";
  return (
    <li className={`row tier${job.tier}${dead || job.closedAt ? " gone" : ""}${isNew ? " fresh" : ""}${isPostedToday(job, now) ? " today" : ""}${applied ? " applied" : ""}`}>
      <div className="what">
        <button type="button" className="title" onClick={() => onOpen(job)}>
          <span className="role">{job.title}</span>
          <span className="company">{job.company}</span>
        </button>
        <div className="facts">
          {isNew && <span className="flag new">New</span>}
          {applied && <span className="flag done">Applied {formatApplied(applied)}</span>}
          {/* a date-only posting under its own day heading would just repeat the heading */}
          {!(underDayHeading && job.postedPrecision === "day") && <span className={soft ? "when soft" : "when"} title={when.note ?? undefined}>{when.text}</span>}
          <span>{where}</span>
          {remote && !/^remote/i.test(where) && <span>{remote}</span>}
          {level.map((l) => <span key={l} className="level">{l}</span>)}
          {fit && <span className="fit" title={job.fit!.reasons.join("; ")}>{fit}</span>}
          {job.fit?.skip && <span className="flag warn" title="An automated reading of the posting; check it yourself">Check: {job.fit.skip}</span>}
          {job.workAuth === "restricted" && <span className="flag warn" title="The posting mentions citizenship, clearance or no visa sponsorship">Work authorization limits</span>}
          {dead && <span className="flag bad">link broken</span>}
          {job.closedAt && <span className="flag warn">Closed</span>}
          {stale && <span className="flag warn" title="The employer's site has been blocking this feed since then, so the posting may have closed. Open it to check.">Not rechecked since {stale}</span>}
        </div>
      </div>
      <div className="actions">
        <a className="apply" href={applyUrl(job)} target="_blank" rel="noopener noreferrer">
          Apply
        </a>
        <button type="button" className="mark-applied" onClick={() => onToggleApplied(job)} aria-pressed={applied !== null} title={applied ? "Applied. Tap to undo." : "Mark applied"}>
          {applied ? "Applied" : "Mark applied"}
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 10.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </div>
    </li>
  );
}
