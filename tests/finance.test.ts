import { describe, expect, test } from "vitest";
import { classifyFinance, classifyTerm, termYear } from "../pipeline/finance.js";
import { classify } from "../pipeline/classify.js";
import { matchesRule } from "../pipeline/alerts.js";
import { loadAlertRules } from "../pipeline/config.js";
import type { RawJob } from "../pipeline/types.js";

describe("classifyFinance", () => {
  test.each([
    ["Audit Intern - Summer 2027", "audit", "Summer 2027"],
    ["Assurance Associate – Summer 2027 (Edmonton)", "audit", "Summer 2027"],
    ["Tax Co-op Student, Winter 2027", "tax", "Winter 2027"],
    ["Stagiaire en audit – Été 2027", "audit", "Summer 2027"],
    ["Étudiant(e) — Comptabilité, automne 2027", "accounting", "Fall 2027"],
    ["Relationship Manager Intern, Commercial Financial Services", "banking", null],
    ["2027 Global Markets Summer Analyst", "banking", "Summer 2027"],
    ["Internal Audit Intern", "audit", null],
    ["Actuarial Co-op (4 months)", "insurance-risk", null],
    ["FP&A Co-op, September 2027", "finance", "Fall 2027"],
    ["January 2027 Business Process Co-op Student", "business", "Winter 2027"],
    ["Deal Advisory Intern - Valuations", "advisory", null],
    ["Payroll Student", "accounting", null],
  ])("%s", (title, area, term) => expect(classifyFinance(title)).toEqual({ area, term }));

  test.each([
    "Software Engineer Intern, Capital Markets", "Campus Recruiter, Interns", "Student Banking Advisor", "Senior Associate, Audit",
    "Manager, Internship Program", "Accounting Clerk", "Summer Associate (Law)", "Intern Coordinator", "Mechanical Engineering Co-op",
    "Data Analyst Intern", "Articling Student",
  ])("not a finance student role: %s", (title) => expect(classifyFinance(title)).toBeNull());

  test("an employment type of Intern in the text counts (Phenom sites)", () => {
    expect(classifyFinance("Analyst, Commercial Banking", "Employment type: Intern (Fixed Term). Summer 2027.")).toEqual({ area: "banking", term: "Summer 2027" });
  });
});

describe("classifyTerm", () => {
  test.each([
    ["Summer 2027", "Summer 2027"], ["2027 Winter", "Winter 2027"], ["Fall-2027", "Fall 2027"], ["été 2027", "Summer 2027"],
    ["starts May 2027", "Summer 2027"], ["summer", null], ["2027", null], ["summer term 2026", "Summer 2026"],
  ])("%s", (text, term) => expect(classifyTerm(text)).toBe(term));
  test("termYear", () => {
    expect(termYear("Summer 2027")).toBe(2027);
    expect(termYear(null)).toBeNull();
  });
});

describe("fin track", () => {
  const now = new Date("2026-12-06T12:00:00Z");
  const raw = (title: string, over: Partial<RawJob> = {}): RawJob => ({ source: "greenhouse", sourceId: title, company: "MNP", title, url: `https://x.example/${encodeURIComponent(title)}`, locations: ["Edmonton, AB"], postedAt: now.toISOString(), ...over });
  const rules = loadAlertRules();
  const fin = rules.find((r) => r.name === "fin-internships")!;

  test("a finance internship is kept as the fin track; a software internship is still dropped", () => {
    const job = classify(raw("Audit Intern - Summer 2027"), () => 3, now)!;
    expect(job).toMatchObject({ track: "fin", area: "audit", term: "Summer 2027", level: "intern", roleType: "other", gradYear: null });
    expect(classify(raw("Software Engineer Intern"), () => 1, now)).toBeNull();
  });

  test("the internship rule matches Canadian fin postings at any tier, skips past terms, and software rules never match them", () => {
    const job = classify(raw("Tax Co-op Student"), () => 3, now)!;
    expect(matchesRule(job, fin)).toBe(true);
    expect(rules.filter((r) => r !== fin).some((r) => matchesRule(job, r))).toBe(false);
    expect(matchesRule(classify(raw("Audit Intern - Summer 2026"), () => 3, now)!, fin)).toBe(false);
    expect(matchesRule(classify(raw("Audit Intern - Summer 2027"), () => 3, now)!, fin)).toBe(true);
    expect(matchesRule(classify(raw("Audit Intern", { locations: ["New York, NY"] }), () => 3, now)!, fin)).toBe(false);
    const swe = classify(raw("Software Engineer, New Grad", { locations: ["Toronto, ON"] }), () => 1, now)!;
    expect(matchesRule(swe, fin)).toBe(false);
  });
});
