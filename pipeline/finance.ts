// Accounting and finance student roles (internships, co-ops, summer students) for a commerce student. This is a second
// "track" of the feed, next to the software new-grad one: same sources, its own site view and its own phone alerts.
// Recall over precision: when a posting looks like a student role in one of these areas, it is kept.
import { classifyRoleType } from "./classify.js";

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
  String.raw`\b(recruiter|coordinator|director|head of|vp)\b.*\b(intern(ship)?s?|co-?ops?|students?)\b`,
  String.raw`\bmanager(,\s*|\s+of\s+(the\s+)?)(intern(ship)?|co-?op|student|campus|university)`,
  String.raw`\barticling\b`,
].join("|"), "i");

const AREAS: [FinArea, RegExp][] = [
  ["audit", /\b(audit(or|ing)?|assurance|attest|v[ée]rification)\b/i],
  ["tax", /\b(tax(ation)?|fiscalit[ée]|fiscal)\b/i],
  ["advisory", /\b(advisory|deals?|transaction services|valuations?|forensic|restructuring|m&a|mergers|due diligence|consulting|consultant|conseil)\b/i],
  ["accounting", /\b(accounting|accountants?|accounts (payable|receivable)|controllership|controller|financial reporting|bookkeep\w*|payroll|reconciliation|comptab\w*|cpa)\b/i],
  ["banking", /\b(bank(ing)?|capital markets|global markets|markets|sales (&|and) trading|trading|credit|lending|wealth|private client|relationship manager|commercial (banking|financial)|corporate banking|investment banking|mortgage|treasury services)\b/i],
  ["investments", /\b(investments?|asset management|portfolio|private (equity|markets|debt)|equity research|equities|fixed income|pension|fund (accounting|services|administration)|securities|infrastructure investments?|real estate investments?)\b/i],
  ["insurance-risk", /\b(actuar(ial|y)|insurance|underwrit\w*|risk|compliance|anti-money laundering|aml|fraud)\b/i],
  ["finance", /\b(finance|financial|fp&a|treasury|corporate development|budget(ing)?|pricing analyst|cost analyst|finances?)\b/i],
  ["business", /\b(commerce|business|bcom|economics?|économi\w*)\b/i],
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
  const student = (STUDENT_TITLE.test(title) || STUDENT_TYPE.test(text) || classifyTerm(title) !== null) && !NOT_STUDENT_ROLE.test(title);
  if (!student) return null;
  if (classifyRoleType(title) !== "other") return null; // "Software Engineer Intern, Capital Markets" is not this track
  if (/\b(engineer(ing)?|developer|scientist|technician|mechanic|nurse|pharmac|teacher|driver|operator)\b/i.test(title)) return null;
  const area = AREAS.find(([, re]) => re.test(title))?.[0];
  if (!area) return null;
  return { area, term: classifyTerm(title) ?? looseTitleTerm(title) ?? classifyTerm(text) };
}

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
  for (const [season, words] of SEASONS) {
    const re = new RegExp(`${EDGE_L}(?:${words})${EDGE_R}\\s*(?:term|session|semester)?\\s*[-–,:]?\\s*(20\\d\\d)${EDGE_R}|${EDGE_L}(20\\d\\d)\\s*[-–]?\\s*(?:${words})${EDGE_R}`, "iu");
    const m = re.exec(text);
    if (m) return `${season} ${m[1] ?? m[2]}`;
  }
  for (const [season, words] of MONTHS) {
    const m = new RegExp(`${EDGE_L}(?:${words})\\.?\\s+(20\\d\\d)${EDGE_R}`, "iu").exec(text);
    if (m) return `${season} ${m[1]}`;
  }
  return null;
}

/** "2027 Global Markets Summer Analyst": a season word and a year anywhere in the title. */
function looseTitleTerm(title: string): string | null {
  const year = /(?<!\d)(20\d\d)(?!\d)/.exec(title)?.[1];
  if (!year) return null;
  const season = SEASONS.find(([, words]) => new RegExp(`${EDGE_L}(?:${words})${EDGE_R}`, "iu").test(title))?.[0];
  return season ? `${season} ${year}` : null;
}

/** The year of a term ("Summer 2027" -> 2027), or null. */
export const termYear = (term: string | null | undefined): number | null => (term ? Number(/\d{4}/.exec(term)?.[0]) || null : null);
