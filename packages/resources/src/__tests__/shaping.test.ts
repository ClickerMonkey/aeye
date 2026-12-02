import { describe, expect, it } from "@jest/globals";
import { createDefaultResourceRegistry } from "../default.js";
import { ROOT_SECTION_KEY } from "../section-keys.js";
import { splitCodeBlocks } from "../slicers/code.js";
import { splitMarkdownSections } from "../slicers/markdown.js";
import { breadcrumb, mergeSmallPieces, withBreadcrumb } from "../slicers/shape.js";

const registry = createDefaultResourceRegistry();

const HANDBOOK = [
  "# Payroll Handbook",
  "",
  "## Getting paid",
  "",
  "### Pay schedule",
  "",
  "Employees are paid every other Friday by direct deposit. When a payday falls on a bank holiday, pay arrives on the last business day before it. Pay stubs are available in the portal the morning of payday.",
  "",
  "### Direct deposit",
  "",
  "Set up or change your bank account in the portal under Profile, then Banking. Changes made before Wednesday at noon apply to that week's payday; later changes apply to the next one.",
  "",
  "### Questions",
  "",
  "Email payroll.",
  "",
  "## Overtime",
  "",
  "### Who qualifies",
  "",
  "Hourly employees earn overtime for hours over 40 in a work week. Salaried staff do not earn overtime unless their offer letter says otherwise.",
  "",
  "### Rates",
  "",
  "Overtime is paid at one and a half times the regular rate. Holiday hours worked are paid at double time, and they do not count toward the 40 hours.",
  "",
  "## Contacts",
  "",
].join("\n");

/** Each section's key and text. */
function texts(text: string, sections: ReturnType<typeof splitMarkdownSections>): Array<[string, string]> {
  return sections.map((section) => [section.key, text.slice(section.start, section.end)]);
}

/** The sections cover the text end to end, in order. */
function expectCovers(text: string, sections: Array<{ start: number; end: number }>): void {
  expect(sections.map((section) => text.slice(section.start, section.end)).join("")).toBe(text);
  sections.forEach((section, i) => {
    if (i > 0) expect(section.start).toBe(sections[i - 1].end);
  });
}

describe("markdown section shaping", () => {
  it("never leaves a heading on its own: an empty heading folds into its first subsection", () => {
    const text = "# Guide\n## Setup\n### Install\nRun the installer and follow the prompts.\n";
    const sections = splitMarkdownSections(text, { minChars: 0 });
    expect(texts(text, sections)).toEqual([["Guide > Setup > Install", text]]);
    expect(sections[0].breadcrumb).toBe("Guide > Setup > Install");
    // as written, the first two sections are just titles
    expect(splitMarkdownSections(text, { shape: false }).map((s) => text.slice(s.start, s.end))).toEqual(["# Guide\n", "## Setup\n", "### Install\nRun the installer and follow the prompts.\n"]);
  });

  it("merges small sections with their closest relatives and keeps the titles", () => {
    const sections = splitMarkdownSections(HANDBOOK);
    expect(sections.map((s) => s.key)).toEqual(["Payroll Handbook > Getting paid", "Payroll Handbook > Overtime"]);
    expectCovers(HANDBOOK, sections);
    const [paid, overtime] = sections;
    expect(paid.contextText.startsWith("Payroll Handbook > Getting paid\n\n# Payroll Handbook\n\n## Getting paid\n\n### Pay schedule")).toBe(true);
    expect(paid.contextText).toContain("Email payroll.");
    // the trailing empty heading joins the section before it without changing what that section is about
    expect(overtime.contextText.startsWith("Payroll Handbook > Overtime\n\n## Overtime")).toBe(true);
    expect(overtime.contextText.trimEnd().endsWith("## Contacts")).toBe(true);
  });

  it("keeps sections that are big enough as written", () => {
    const sections = splitMarkdownSections(HANDBOOK, { minChars: 20 });
    expect(sections.map((s) => s.key)).toEqual([
      "Payroll Handbook > Getting paid > Pay schedule",
      "Payroll Handbook > Getting paid",
      "Payroll Handbook > Overtime > Who qualifies",
      "Payroll Handbook > Overtime > Rates",
    ]);
    // the short "Questions" section joined its sibling (so that section is at their parent's path), the empty "Contacts" heading the section before it
    expect(HANDBOOK.slice(sections[1].start, sections[1].end)).toContain("### Questions\n\nEmail payroll.");
    expectCovers(HANDBOOK, sections);
  });

  it("does not merge past maxChars", () => {
    const sections = splitMarkdownSections(HANDBOOK, { minChars: 1000, maxChars: 500 });
    expect(sections.every((s) => s.end - s.start <= 500)).toBe(true);
    expectCovers(HANDBOOK, sections);
  });

  it("splits a long section on paragraphs, every piece keeping its heading path", () => {
    const paragraph = (n: number) => `Paragraph ${n} ${"words ".repeat(40).trim()}.`;
    const fence = "```\nline one\n\nline two\n```";
    const body = [1, 2, 3, 4, 5, 6].map(paragraph);
    body.splice(3, 0, fence);
    const text = `# Manual\n\n## Long part\n\n${body.join("\n\n")}\n`;
    const sections = splitMarkdownSections(text, { maxChars: 700 });
    expect(sections.length).toBeGreaterThan(1);
    expectCovers(text, sections);
    for (const section of sections) {
      expect(section.headings).toEqual(["Manual", "Long part"]);
      expect(section.contextText.startsWith("Manual > Long part\n\n")).toBe(true);
      expect(section.part?.count).toBe(sections.length);
      // never cut inside the fence
      const piece = text.slice(section.start, section.end);
      expect((piece.match(/```/g) ?? []).length % 2).toBe(0);
    }
    expect(sections.map((s) => s.key)).toEqual(["Manual > Long part", ...sections.slice(1).map((_, i) => `Manual > Long part ~${i + 2}`)]);
  });

  it("keeps the old one-section-per-heading output with shape: false", () => {
    const text = "intro\n# A\none\n## B\ntwo\n";
    expect(splitMarkdownSections(text, { shape: false }).map((s) => s.key)).toEqual([ROOT_SECTION_KEY, "A", "A > B"]);
  });

  it("folds blank text before the first heading into it", () => {
    const text = "\n\n# Title\nBody text that is long enough to stand alone as a section of its own here.\n";
    expect(splitMarkdownSections(text, { minChars: 10 }).map((s) => [s.key, s.start])).toEqual([["Title", 0]]);
  });

  it("slices merged and split sections with their headings in the embed text", async () => {
    const { resource, slices } = await registry.load({ location: "/virtual/handbook.md", type: "markdown", input: HANDBOOK }, { maxChars: 300 });
    expect(slices.map((slice) => slice.text).join("")).toBe(resource.parts[0].text);
    expect(slices.every((slice) => slice.embedText.includes("Headings: Payroll Handbook > "))).toBe(true);
    expect(new Set(slices.map((slice) => slice.sectionId?.split("#section/")[1]))).toEqual(new Set(["Payroll Handbook > Getting paid", "Payroll Handbook > Overtime"]));
  });
});

describe("breadcrumbs", () => {
  it("lead text with the title and heading path", () => {
    expect(breadcrumb(["Setup", "Install"], "Guide")).toBe("Guide > Setup > Install");
    expect(breadcrumb(["Guide", "Install"], "Guide")).toBe("Guide > Install");
    expect(breadcrumb([], "")).toBe("");
    expect(withBreadcrumb("Run it.", ["Setup"], "Guide")).toBe("Guide > Setup\n\nRun it.");
    expect(withBreadcrumb("Run it.", [])).toBe("Run it.");
  });

  it("merge pieces smallest first", () => {
    const pieces = [
      { start: 0, end: 10, path: ["A", "x"], content: 10 },
      { start: 10, end: 12, path: ["A", "y"], content: 2 },
      { start: 12, end: 40, path: ["B"], content: 28 },
    ];
    const merged = mergeSmallPieces(pieces, 5, 100, (a, b) => ({ start: a.start, end: b.end, path: a.path.filter((p, i) => b.path[i] === p), content: a.content + b.content }));
    expect(merged.map((p) => [p.path, p.start, p.end])).toEqual([[["A"], 0, 12], [["B"], 12, 40]]);
  });
});

describe("code block shaping", () => {
  const text = [
    "import { a } from './a';",
    "",
    "export const ONE = 1;",
    "export const TWO = 2;",
    "export const THREE = 3;",
    "",
    "/** Adds the numbers it is given and returns the total, checking that each one is finite first. */",
    "export function add(...values: number[]): number {",
    "  let total = 0;",
    "  for (const value of values) {",
    "    if (!Number.isFinite(value)) throw new Error(`not a number: ${value}`);",
    "    total += value;",
    "  }",
    "  return total;",
    "}",
    "",
  ].join("\n");

  it("merges a short preamble and a run of one-line declarations", () => {
    const blocks = splitCodeBlocks(text, "typescript", { minChars: 60 });
    expect(blocks.map((b) => b.key)).toEqual(["ONE, TWO, THREE", "add"]);
    expect(blocks[0].merged).toEqual(["ONE", "TWO", "THREE"]);
    expect(text.slice(blocks[0].start, blocks[0].end).startsWith("import { a }")).toBe(true);
    expectCovers(text, blocks);
  });

  it("keeps one block per declaration with shape: false", () => {
    expect(splitCodeBlocks(text, "typescript", { shape: false }).map((b) => b.key)).toEqual([ROOT_SECTION_KEY, "ONE", "TWO", "THREE", "add"]);
  });
});
