import { useCallback, useEffect, useMemo, useState } from "react";
import { FilterRail } from "./components/FilterRail";
import { JobDrawer } from "./components/JobDrawer";
import { JobRow } from "./components/JobRow";
import { PrecisionMark } from "./components/Marks";
import { SourcePanel } from "./components/SourcePanel";
import { DATA_URL, loadJobs, readApplied, readLastVisit, readRailHidden, toggleApplied, writeApplied, writeLastVisit, writeRailHidden } from "./lib/data";
import { activeFilterCount, applyFilters, defaultFilters, filtersToSearch, groupByDay, isNewSince, searchToFilters, type Filters } from "./lib/filters";
import type { BlockedBoard, Job, JobsFile } from "./lib/types";

const PAGE = 150;
const RELOAD_MS = 5 * 60_000;

type Load = { status: "loading" } | { status: "error"; error: string } | { status: "ready"; file: JobsFile };

function useNow(intervalMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function App() {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [filters, setFilters] = useState<Filters>(() => searchToFilters(window.location.search));
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<Job | null>(null);
  const [railOpen, setRailOpen] = useState(false);
  const [railHidden, setRailHidden] = useState(() => readRailHidden());
  const lastVisit = useMemo(() => readLastVisit(), []);
  const [applied, setApplied] = useState(() => readApplied());
  const now = useNow();

  const fetchJobs = useCallback(async () => {
    const res = await loadJobs(DATA_URL);
    setLoad((prev) => (res.ok ? { status: "ready", file: res.data } : prev.status === "ready" ? prev : { status: "error", error: res.error }));
  }, []);

  useEffect(() => {
    void fetchJobs();
    const id = setInterval(() => void fetchJobs(), RELOAD_MS);
    return () => clearInterval(id);
  }, [fetchJobs]);

  useEffect(() => {
    const save = () => writeLastVisit(new Date().toISOString());
    const onVisibility = () => document.visibilityState === "hidden" && save();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", save);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", save);
    };
  }, []);

  useEffect(() => {
    document.title = filters.view === "fin" ? "Finance and accounting internships" : "Early-career jobs";
  }, [filters.view]);

  useEffect(() => {
    const search = filtersToSearch(filters);
    window.history.replaceState(null, "", search || window.location.pathname);
    setLimit(PAGE);
  }, [filters]);

  const jobs = load.status === "ready" ? load.file.jobs : [];
  const matches = useMemo(() => applyFilters(jobs, filters, now, applied), [jobs, filters, now, applied]);
  const sources = useMemo(() => [...new Set(jobs.filter((j) => (j.track ?? "swe") === filters.view).flatMap((j) => j.sources))].sort(), [jobs, filters.view]);
  const groups = useMemo(() => (filters.sort === "fit" ? [{ key: "all", label: "", jobs: matches }] : groupByDay(matches, filters.sort, now)), [matches, filters.sort, now]);
  // Big employers whose job sites blocked the feed on the last run: the person can still check them by hand.
  const blocked = useMemo(() => {
    const seen = new Map<string, BlockedBoard>();
    for (const s of load.status === "ready" ? load.file.sources : []) for (const b of s.blocked ?? []) if (b.tier <= 2 && !seen.has(b.name)) seen.set(b.name, b);
    return [...seen.values()].sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name));
  }, [load]);
  const newCount = useMemo(() => matches.filter((j) => isNewSince(j, lastVisit)).length, [matches, lastVisit]);
  const closeDrawer = useCallback(() => setOpen(null), []);
  const onToggleApplied = useCallback((job: Job) => {
    setApplied((prev) => {
      const next = toggleApplied(prev, job.id, new Date().toISOString());
      writeApplied(next);
      return next;
    });
  }, []);
  const active = activeFilterCount(filters);
  const toggleFilters = () => {
    // wide screens: hide or show the side panel (remembered); narrow screens: open it as a full-screen sheet
    setRailHidden(!railHidden);
    writeRailHidden(!railHidden);
    setRailOpen(true);
  };

  return (
    <div className="app" data-view={filters.view}>
      <header className="top">
        <nav className="views" aria-label="Job lists">
          <button type="button" aria-pressed={filters.view === "swe"} className={filters.view === "swe" ? "view on" : "view"} onClick={() => filters.view !== "swe" && setFilters(defaultFilters("swe"))}>
            Software new grad
          </button>
          <button type="button" aria-pressed={filters.view === "fin"} className={filters.view === "fin" ? "view on" : "view"} onClick={() => filters.view !== "fin" && setFilters(defaultFilters("fin"))}>
            Finance internships
          </button>
        </nav>
        <h1>{filters.view === "fin" ? "Finance and accounting internships" : "Early-career jobs"}</h1>
        <p className="summary">
          {load.status === "ready" ? (
            <>
              <strong>{matches.length.toLocaleString()}</strong> {matches.length === 1 ? "job matches" : "jobs match"}
              {newCount > 0 && <span className="new-count">{newCount} new since your last visit</span>}
            </>
          ) : (
            "Loading the latest jobs"
          )}
        </p>
      </header>

      <div className="toolbar">
        <label className="search">
          <span className="visually-hidden">Search title, company or city</span>
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M12.8 12.8l4.2 4.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          <input type="search" placeholder="Search jobs or companies" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} />
        </label>
        <button type="button" className="filters-btn" aria-expanded={!railHidden} onClick={toggleFilters}>
          <span className="wide-only">{railHidden ? "Show filters" : "Hide filters"}</span>
          <span className="narrow-only">Filters</span>
          {active > 0 && <span className="count-pill">{active}</span>}
        </button>
      </div>

      <div className={railHidden ? "body no-rail" : "body"}>
        <FilterRail jobs={jobs} filters={filters} setFilters={setFilters} sources={sources} open={railOpen} onClose={() => setRailOpen(false)} matchCount={matches.length} />
        <main>
          {blocked.length > 0 && (
            <details className="blocked">
              <summary>
                {blocked.length} big {blocked.length === 1 ? "employer is" : "employers are"} blocking this feed. Check {blocked.length === 1 ? "it" : "them"} yourself.
              </summary>
              <p className="hint">Their new postings can't reach this list until they let the feed in again. Each link opens the employer's own job site.</p>
              <div className="chips">
                {blocked.map((b) => (
                  <a key={b.name} className="chip" href={b.url} target="_blank" rel="noopener noreferrer">
                    {b.name}
                  </a>
                ))}
              </div>
            </details>
          )}
          {load.status === "loading" && <p className="state" role="status">Loading the latest jobs…</p>}
          {load.status === "error" && (
            <div className="state error" role="alert">
              <h2>The job list could not be loaded</h2>
              <p>{load.error}</p>
              <button type="button" onClick={() => void fetchJobs()}>Try again</button>
            </div>
          )}
          {load.status === "ready" && matches.length === 0 && (
            <div className="state">
              <h2>No jobs match these filters</h2>
              <p>{jobs.length === 0 ? "The feed is empty right now. The next refresh runs within 30 minutes." : filters.view === "fin" ? "Widen the term, area, location or posting-date filters, or reset them." : "Widen the location, level or posting-date filters, or reset them."}</p>
              <button type="button" onClick={() => setFilters(defaultFilters(filters.view))}>Reset filters</button>
            </div>
          )}
          {matches.length > 0 && (
            <>
              {(() => {
                let left = limit;
                return groups.map((g) => {
                  const shown = g.jobs.slice(0, Math.max(0, left));
                  left -= shown.length;
                  if (shown.length === 0) return null;
                  return (
                    <section key={g.key} className="day" aria-label={g.label || undefined}>
                      {g.label && (
                        <h2 className="day-head">
                          {g.label}
                          <span className="day-count">{g.jobs.length}</span>
                        </h2>
                      )}
                      <ol className="rows">
                        {shown.map((job) => (
                          <JobRow key={job.id} job={job} now={now} underDayHeading={filters.sort === "posted"} isNew={isNewSince(job, lastVisit)} applied={applied[job.id] ?? null} onOpen={setOpen} onToggleApplied={onToggleApplied} />
                        ))}
                      </ol>
                    </section>
                  );
                });
              })()}
              {matches.length > limit && (
                <button type="button" className="more" onClick={() => setLimit(limit + PAGE)}>
                  Show {Math.min(PAGE, matches.length - limit)} more of {matches.length - limit} remaining
                </button>
              )}
            </>
          )}
        </main>
      </div>
      {load.status === "ready" && (
        <footer className="about">
          <p>
            Updated {new Date(load.file.generatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}. Every job shows the date its source gives. A job with no date shows when this feed found it.
          </p>
          <details className="legend">
            <summary>How to read dates and links</summary>
            <ul>
              <li><PrecisionMark precision="exact" /> Exact posting time from the employer or source (shown as “3h ago”)</li>
              <li><PrecisionMark precision="day" /> Date only (shown as “Oct 22”)</li>
              <li><PrecisionMark precision="approx" /> Estimated from “N days ago” (shown with ~)</li>
              <li><PrecisionMark precision="none" /> No date published (shown as “found 2h ago”)</li>
              <li>Open a job to see how its link was checked. Broken links are hidden.</li>
            </ul>
          </details>
          {filters.view === "fin" && (
            <p>
              Many internships here come from <a href="https://coawp.com" target="_blank" rel="noopener noreferrer">coawp.com</a>, which lists Canadian finance and accounting internships and co-ops.
            </p>
          )}
          <SourcePanel sources={load.file.sources} now={now} />
        </footer>
      )}
      {open && <JobDrawer job={open} now={now} applied={applied[open.id] ?? null} onClose={closeDrawer} onToggleApplied={onToggleApplied} />}
    </div>
  );
}
