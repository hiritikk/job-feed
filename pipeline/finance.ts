// Accounting and finance student roles (internships, co-ops, summer students) for a commerce student. This is a second
// "track" of the feed, next to the software new-grad one: same sources, its own site view and its own phone alerts.
// Recall over precision: when a posting looks like a student role in one of these areas, it is kept.
import { classifyRoleType, isSenior } from "./classify.js";

export type FinArea = "audit" | "tax" | "advisory" | "accounting" | "finance" | "banking" | "investments" | "insurance-risk" | "business";
export const FIN_AREAS: FinArea[] = ["audit", "tax", "advisory", "accounting", "finance", "banking", "investments", "insurance-risk", "business"];

/** A student role: intern, co-op, summer student, work term (English and French). */
const STUDENT_TITLE = new RegExp([
  String.raw`\bintern(ship)?s?\b`, String.raw`\bco-?op(erative)?\b`, String.raw`\bwork[\s-]?term\b`,
  String.raw`\bsummer (student|analyst|associate|intern|program|position)s?\b`, String.raw`\b(student|students)\b`,
  String.raw`\bstagiaires?\b`, String.raw`(?<![\p{L}])[ée]tudiant(e|es|s)?(?![\p{L}])`, String.raw`\bstage\b(?=.*(?<![\p{L}])(en|d[e'’]|été|automne|hiver)(?![\p{L}]))`,
  String.raw`\b(off[\s-]?cycle|placement year|industrial placement)\b`,
].join("|"), "iu");

// "Student" in these is the customer or the service, not the worker.
const NOT_STUDENT_ROLE = new RegExp([
  String.raw`\bstudent (loan|banking|services?|advis[oe]r|success|recruit(ment|er|ing)?|experience|affairs|life|financial aid|account)s?\b`,
  String.raw`\b(intern(ship)?|co-?op|student|campus|university) (program )?(coordinator|manager|recruiter|lead|specialist|advisor|partner)\b`,
  // "Campus Recruiter, Interns" and "Director, Internship Program" but not "Accounting Coordinator, Intern"
  String.raw`\b(recruiter|coordinator|director|head of|vp)\b.*\b(internships?|interns|co-?ops|students|program)\b`,
  String.raw`\bmanager(,\s*|\s+of\s+(the\s+)?)(intern(ship)?|co-?op|student|campus|university)`,
  String.raw`\bstudent (financial services|market|segment|housing|residence)s?\b`,
  String.raw`\b(talent (community|pool|network)|case competition|general application|expression of interest)\b`,
].join("|"), "i");

const TECH_WORDS = /\b(business intelligence|data|analytics|digital|technology|technologies|tech|software|it|information technology|systems|cyber\w*|cloud|product|ux|ui|ai|genai|machine learning|automation|web)\b/i;
const CORE_FINANCE = /\b(audit\w*|tax\w*|accounting|accountants?|finance|financial|fp&a|treasury|actuar\w*|investments?|banking|bank|credit|underwrit\w*|wealth|capital markets|equity|fixed income|cpa|payroll|controller)\b/i;

/** Articling (the law clerkship) is not this track, unless the title also says it is a co-op or internship. */
const ARTICLING = /\barticling\b/i;

/** Words that make "Role – Summer 2027" a permanent, contract or graduate hire rather than a student term. */
const NOT_A_TERM_HIRE = /\b(until|start(s|ing)?|contract|temporary|temp|term position|maternity|parental|leave|permanent|full[\s-]?time|new grad(uate)?|graduates?|grad|junior|staff|associate|accountant|specialist|administrator|representative|advis[oe]r|officer|coordinator|clerk|recruitment)\b/i;

// Letters with accents need Unicode-aware word edges ("fiscalité", "économie").
const W = (body: string) => new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${body})(?![\p{L}\p{N}])`, "iu");
const AREAS: [FinArea, RegExp][] = [
  ["insurance-risk", W(String.raw`assurances? (de dommages|vie|collectives?|habitation|automobile|invalidit[ée]|de personnes)`)],
  ["audit", W(String.raw`audit(or|ors|ing)?|assurance|attest|v[ée]rification|certification|internal controls?|contr[ôo]les? internes?|sox`)],
  ["tax", W(String.raw`tax(es|ation)?|fiscalit[ée]|fiscal[e]?|imp[ôo]ts?`)],
  ["advisory", W(String.raw`advisory|deals?|strategy (and|&) transactions|transaction services|valuations?|forensic|restructuring|m&a|mergers|due diligence|consulting|consultant|conseils?|services-conseils|[ée]valuation d'entreprises`)],
  ["accounting", W(String.raw`accounting|accountants?|accounts (payable|receivable)|receivables?|payables?|controllership|controller|controlling|financial reporting|corporate reporting|bookkeep\p{L}*|payroll|reconciliation|comptab\p{L}*|cpa|paie`)],
  ["banking", W(String.raw`bank(ing)?|branch|capital markets|global markets|markets|sales (&|and) trading|trading|credit|lending|wealth|private client|relationship manager|commercial (banking|financial)|corporate banking|investment banking|mortgage|treasury services|bancaires?|march[ée]s des capitaux|gestion de patrimoine|cr[ée]dit`)],
  ["investments", W(String.raw`investments?|investissements?|asset management|portfolio|private (equity|markets|debt)|equity research|equities|fixed income|investor relations|credit ratings?|ratings analytical|pension|fund (accounting|services|administration)|securities|quantitative|quant|infrastructure investments?|real estate investments?|placements?`)],
  ["insurance-risk", W(String.raw`actuar(ial|y|iat)|insurance|underwrit\p{L}*|claims|risk|risques?|compliance|conformit[ée]|anti-money laundering|aml|fraud|souscription`)],
  ["finance", W(String.raw`finance|financial|financi[eè]re?s?|fp&a|treasury|tr[ée]sorerie|corporate development|budget(ing)?|pricing analyst|cost analyst|finances?`)],
  ["business", W(String.raw`commerce|business|bcom|economics?|[ée]conomi\p{L}*|commercial analyst`)],
];

/** The posting is an internship as its own employment type says ("Employment type: Intern (Fixed Term)", from Phenom). */
const STUDENT_TYPE = /\bemployment type:\s*(intern|co-?op|student|summer)/i;

export type FinanceInfo = { area: FinArea; term: string | null };

/**
 * Classifies a posting as an accounting/finance student role, or null. The title must name the area (the description is
 * only used for the employment type), and engineering roles stay in the software track.
 */
export function classifyFinance(title: string, text = ""): FinanceInfo | null {
  // A season and year in the title ("Assurance Associate – Summer 2027") marks a student or program role too.
  const marked = STUDENT_TITLE.test(title) || STUDENT_TYPE.test(text);
  // A season and year alone ("Assurance – Summer 2027") marks a student term only when nothing says senior, contract or graduate hire.
  const termOnly = !marked && titleTerm(title) !== null && !isSenior(title) && !NOT_A_TERM_HIRE.test(title);
  if (!(marked || termOnly) || NOT_STUDENT_ROLE.test(title)) return null;
  if (ARTICLING.test(title) && !/\b(co-?op|intern(ship)?)\b/i.test(title)) return null;
  if (/\b(senior|sr\.?|principal|director|head of|vp)\b/i.test(title) && !/\b(intern(ship)?|co-?op|student|stagiaire)\b/i.test(title)) return null;
  // "Infrastructure" in a deals or private-equity title is an asset class, not a software team
  if (classifyRoleType(title.replace(/\binfrastructure\b/gi, "")) !== "other") return null;
  // Data, analytics and technology roles belong to the software side unless the title also names finance work
  // ("Internal Audit Analytics Intern" stays; "Business Intelligence Analyst Co-op" and "Technology Consulting Intern" go).
  if (TECH_WORDS.test(title) && !CORE_FINANCE.test(title)) return null; // "Software Engineer Intern, Capital Markets" is not this track
  if (/\b(engineer(ing)?|developer|scientist|technician|mechanic|nurse|pharmac|teacher|driver|operator|cyber\w*|data (analyst|analytics|science))\b/i.test(title)) return null;
  // Only the title names the area: a list's own category ("finance") also covers safety, environment and data roles.
  const area = AREAS.find(([, re]) => re.test(title))?.[0];
  if (!area) return null;
  return { area, term: titleTerm(title) ?? classifyTerm(text) };
}

/** The term the title names, if any. Only a title term is trusted for year limits: a description also mentions school years and posting dates. */
export const titleTerm = (title: string): string | null => classifyTerm(title) ?? looseTitleTerm(title);

// Season words and their spellings; letters with accents need Unicode-aware word edges.
const SEASONS: [string, string][] = [["Summer", "summer|été|ete"], ["Fall", "fall|autumn|automne"], ["Winter", "winter|hiver"], ["Spring", "spring|printemps"]];
const EDGE_L = String.raw`(?<![\p{L}\p{N}])`;
const EDGE_R = String.raw`(?![\p{L}\p{N}])`;
const MONTHS: [string, string][] = [
  ["Winter", "jan|january|janvier|feb|february|février|fevrier"], ["Summer", "may|mai|jun|june|juin"], ["Fall", "sep|sept|september|septembre"],
];

/**
 * The work term the posting names, e.g. "Summer 2027", from the title first, then the text. Season and year must sit
 * together ("Summer 2027", "2027 Summer", "May 2027"); a bare year or season is not enough. Null when none is stated.
 */
export function classifyTerm(text: string): string | null {
  // Every season or month with a year; the latest year wins ("returning to school in Fall 2026 … the May 2027 term"),
  // and "Summer 2026/2027" counts as 2027. Within a year, the first one named wins.
  const found: { term: string; year: number; at: number }[] = [];
  const add = (season: string, year: string, at: number) => found.push({ term: `${season} ${year}`, year: Number(year), at });
  const Y = String.raw`(20\d\d)(?:\s*[/-]\s*(20\d\d))?`;
  for (const [season, words] of SEASONS) {
    const re = new RegExp(`${EDGE_L}(?:${words})${EDGE_R}\\s*(?:term|session|semester)?\\s*[-–,:]?\\s*${Y}${EDGE_R}|${EDGE_L}(20\\d\\d)\\s*[-–]?\\s*(?:${words})${EDGE_R}`, "giu");
    for (const m of text.matchAll(re)) add(season, m[2] ?? m[1] ?? m[3], m.index);
  }
  for (const [season, words] of MONTHS) {
    for (const m of text.matchAll(new RegExp(`${EDGE_L}(?:${words})\\.?\\s+${Y}${EDGE_R}`, "giu"))) add(season, m[2] ?? m[1], m.index);
  }
  if (found.length === 0) return null;
  found.sort((a, b) => b.year - a.year || a.at - b.at);
  return found[0].term;
}

/** "2027 Global Markets Summer Analyst": a season word and a year anywhere in the title. */
function looseTitleTerm(title: string): string | null {
  const year = /(?<!\d)(20\d\d)(?!\d)/.exec(title)?.[1];
  if (!year) return null;
  const season = SEASONS.find(([, words]) => new RegExp(`${EDGE_L}(?:${words})${EDGE_R}`, "iu").test(title))?.[0];
  return season ? `${season} ${year}` : null;
}

/**
 * Re-checks a posting already filed as a finance student role against today's rules (it was a student role when filed,
 * so only the area and the data/technology checks can change). Used to drop postings that older rules let in.
 */
export const stillFinance = (title: string): boolean => classifyFinance(title, "Employment type: Intern.") !== null;

/** The year of a term ("Summer 2027" -> 2027), or null. */
export const termYear = (term: string | null | undefined): number | null => (term ? Number(/\d{4}/.exec(term)?.[0]) || null : null);
