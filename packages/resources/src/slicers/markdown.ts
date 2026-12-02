import type { ResourceSlice, ResourceSlicer } from "../types.js";
import {
  DEFAULT_MAX_CHARS,
  DEFAULT_MIN_CHARS,
  createSliceId,
  dedupeSliceLinks,
  extractLinksFromMarkdown,
  extractLinksFromText,
  finalizeSlice,
  toHeadingContext,
} from "../utils.js";
import { defaultTextSegmenter } from "../segmenters/index.js";
import { sectionKeys } from "../section-keys.js";
import {
  BREADCRUMB_SEPARATOR,
  DEFAULT_SECTION_MAX_CHARS,
  DEFAULT_SECTION_MIN_CHARS,
  type SectionShapeOptions,
  type ShapePiece,
  commonPath,
  mergeSmallPieces,
  startsWithPath,
  withBreadcrumb,
} from "./shape.js";

const DEFAULT_MARKDOWN_BOUNDARIES = ["\n\n", "\n", ". ", " "];

export interface MarkdownSection {
  start: number;
  end: number;
  /** Heading path for the section (empty for text before the first heading, or for top-level sections merged together). */
  headings: string[];
  /** The section's stable key, from its heading path (see {@link sectionKeys}). */
  key: string;
  /** The heading path as one line, `Guide > Setup > Install` (empty when there are no headings). */
  breadcrumb: string;
  /**
   * The section's text led by its breadcrumb and a blank line, so it keeps the titles that give it meaning wherever it
   * ends up (an embedding, a piece of context). The text alone when there are no headings.
   */
  contextText: string;
  /** When a long section was split on paragraphs: which piece this is (1-based) of how many. */
  part?: { index: number; count: number };
}

/** How {@link splitMarkdownSections} shapes sections. */
export interface MarkdownSectionOptions extends SectionShapeOptions {
  /**
   * `false` gives one section per heading exactly as written (a heading with nothing under it is its own section,
   * nothing merges or splits): the behavior before shaping. Defaults to true.
   */
  shape?: boolean;
}

const HEADING_PATTERN = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const FENCE_PATTERN = /^ {0,3}(`{3,}|~{3,})/;

/** A section as written: one per heading, with where its heading line ends. */
interface RawSection {
  start: number;
  end: number;
  headings: string[];
  /** Offsets of the section's heading lines (one, or none for text before the first heading). */
  headingLines: Array<[number, number]>;
  /** Offsets where a split may fall: after a blank line outside fenced code. */
  breaks: number[];
}

/** One section per heading as written, with heading lines and paragraph breaks noted. */
function rawSections(text: string): RawSection[] {
  const sections: RawSection[] = [];
  const stack: string[] = [];
  let fence: { char: string; length: number } | undefined;
  let current: RawSection = { start: 0, end: text.length, headings: [], headingLines: [], breaks: [] };
  let offset = 0;
  let blank = false;

  for (const rawLine of text.split(/(?<=\n)/)) {
    const line = rawLine.replace(/\r?\n$/, "");
    const fenceMatch = FENCE_PATTERN.exec(line);
    const inFence = fence !== undefined;
    let isHeading = false;
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence.char && fenceMatch[1].length >= fence.length && line.trim() === fenceMatch[1].trim()) {
        fence = undefined;
      }
    } else if (fenceMatch) {
      fence = { char: fenceMatch[1][0], length: fenceMatch[1].length };
    } else {
      const heading = HEADING_PATTERN.exec(line);
      if (heading) {
        isHeading = true;
        const level = heading[1].length;
        stack.length = Math.min(stack.length, level - 1);
        stack[level - 1] = heading[2].trim();
        if (offset > current.start) {
          current.end = offset;
          sections.push(current);
        }
        current = { start: offset, end: text.length, headings: stack.filter(Boolean), headingLines: [[offset, offset + line.length]], breaks: [] };
      }
    }
    const isBlank = line.trim() === "";
    if (!isHeading && !isBlank && blank && !inFence && offset > current.start) {
      current.breaks.push(offset); // a paragraph (or a fence opening) after a blank line
    }
    blank = isBlank;
    offset += rawLine.length;
  }

  if (current.end > current.start || sections.length === 0) {
    sections.push(current);
  }
  return sections;
}

/** Characters of real content in a span: everything but heading lines and whitespace. */
function contentOf(text: string, start: number, end: number, headingLines: ReadonlyArray<[number, number]>): number {
  let count = 0;
  let at = start;
  for (const [from, to] of [...headingLines].filter(([from]) => from >= start && from < end).sort((a, b) => a[0] - b[0])) {
    count += text.slice(at, from).replace(/\s+/g, "").length;
    at = Math.max(at, to);
  }
  return count + text.slice(at, end).replace(/\s+/g, "").length;
}

interface Shaped extends ShapePiece {
  headingLines: Array<[number, number]>;
  breaks: number[];
  part?: { index: number; count: number };
}

/** Splits a section longer than `maxChars` at paragraph breaks into about-equal pieces, each keeping its path. */
function splitLong(text: string, section: Shaped, maxChars: number): Shaped[] {
  const length = section.end - section.start;
  const breaks = section.breaks.filter((at) => at > section.start && at < section.end);
  if (length <= maxChars || breaks.length === 0) {
    return [section];
  }
  const count = Math.ceil(length / maxChars);
  const cuts: number[] = [];
  for (let i = 1; i < count; i++) {
    const target = section.start + (length * i) / count;
    const after = cuts.at(-1) ?? section.start;
    const best = breaks.filter((at) => at > after).sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0];
    if (best !== undefined && !cuts.includes(best)) {
      cuts.push(best);
    }
  }
  cuts.sort((a, b) => a - b);
  const bounds = [section.start, ...cuts, section.end];
  const pieces = bounds.slice(0, -1).map((start, i): Shaped => {
    const end = bounds[i + 1];
    return {
      start, end, path: section.path, headingLines: section.headingLines.filter(([from]) => from >= start && from < end),
      breaks: breaks.filter((at) => at > start && at < end), content: contentOf(text, start, end, section.headingLines),
    };
  });
  return pieces.map((piece, i) => ({ ...piece, part: { index: i + 1, count: pieces.length } }));
}

/**
 * Splits markdown into sections at ATX headings, shaped into useful pieces of context. Headings inside fenced code
 * blocks are ignored, and the sections always cover the whole text, in order, with exact offsets.
 *
 * Shaping (on unless `shape: false`):
 * - a heading with nothing of its own under it is folded into what follows it (its first subsection), so no section
 *   is just a title;
 * - a section with less than `minChars` of real content (heading lines not counted) is merged into a neighbour,
 *   preferring a sibling, then its parent, without making the merged section longer than `maxChars`; merged sections
 *   take the heading path they share;
 * - a section longer than `maxChars` is split on paragraphs into pieces that all keep its heading path.
 *
 * Every section carries its heading path, a `breadcrumb` (`Guide > Setup > Install`) and a `contextText` (the text led
 * by its breadcrumb), so its content never loses the titles that give it meaning. Each section's key comes from its
 * heading path, so it stays the same when text moves around it.
 */
export function splitMarkdownSections(text: string, options: MarkdownSectionOptions = {}): MarkdownSection[] {
  const raw = rawSections(text);
  let shaped: Shaped[] = raw.map((section) => ({
    start: section.start, end: section.end, path: section.headings, headingLines: section.headingLines, breaks: section.breaks,
    content: contentOf(text, section.start, section.end, section.headingLines),
  }));

  if (options.shape !== false) {
    const minChars = Math.max(0, options.minChars ?? DEFAULT_SECTION_MIN_CHARS);
    const maxChars = Math.max(1, options.maxChars ?? DEFAULT_SECTION_MAX_CHARS);

    // A heading with nothing under it folds into its first subsection (which keeps its own, deeper path).
    const folded: Shaped[] = [];
    let carry: Shaped | undefined;
    shaped.forEach((section, i) => {
      const next = shaped[i + 1];
      if (section.content === 0 && next && (section.path.length === 0 || (next.path.length > section.path.length && startsWithPath(next.path, section.path)))) {
        carry = carry ? { ...carry, end: section.end, headingLines: [...carry.headingLines, ...section.headingLines] } : section;
        return;
      }
      folded.push(carry
        ? { ...section, start: carry.start, headingLines: [...carry.headingLines, ...section.headingLines], breaks: [...carry.breaks, ...section.breaks] }
        : section);
      carry = undefined;
    });

    const merged = mergeSmallPieces(folded, minChars, maxChars, (first, second) => ({
      start: first.start,
      end: second.end,
      // a piece with no content (a lone heading) adds nothing to what the other piece is about
      path: first.content === 0 ? second.path : second.content === 0 ? first.path : commonPath(first.path, second.path),
      headingLines: [...first.headingLines, ...second.headingLines],
      breaks: [...first.breaks, second.start, ...second.breaks],
      content: first.content + second.content,
    }));
    shaped = merged.flatMap((section) => splitLong(text, section, maxChars));
  }

  const keys = sectionKeys(shaped.map((section) => section.path));
  return shaped.map((section, index) => {
    const crumb = section.path.join(BREADCRUMB_SEPARATOR);
    return {
      start: section.start,
      end: section.end,
      headings: [...section.path],
      key: keys[index],
      breadcrumb: crumb,
      contextText: withBreadcrumb(text.slice(section.start, section.end), section.path),
      ...(section.part ? { part: section.part } : {}),
    };
  });
}

export const markdownSlicer: ResourceSlicer = {
  id: "markdown",
  supportedTypes: ["markdown", "html"],
  async slice(resource, context) {
    const slices: ResourceSlice[] = [];
    const maxChars = context.options.maxChars ?? DEFAULT_MAX_CHARS;
    const minChars = context.options.minChars ?? DEFAULT_MIN_CHARS;
    const boundaries = context.options.boundaries ?? DEFAULT_MARKDOWN_BOUNDARIES;
    const segment = context.options.segmenter ?? defaultTextSegmenter;
    const sectionOptions: MarkdownSectionOptions = context.options.sections === false
      ? { shape: false }
      : { maxChars: Math.max(maxChars, DEFAULT_SECTION_MAX_CHARS), ...context.options.sections };

    for (const part of resource.parts) {
      if (!part.text) {
        continue;
      }

      const text = part.text;
      for (const section of splitMarkdownSections(text, sectionOptions)) {
        const sectionText = text.slice(section.start, section.end);
        const sectionId = `${part.location}#section/${section.key}`;
        const segments = await segment(sectionText, {
          maxChars,
          minChars,
          boundaries,
          type: resource.type,
          slicerId: "markdown",
          signal: context.options.signal,
        });
        segments.forEach((seg, index) => {
          const location = `${sectionId}/slice/${index}`;
          const rawSlice = {
            id: createSliceId(part, slices.length),
            resourceId: resource.id,
            partId: part.id,
            location,
            sectionId,
            text: seg.text,
            start: section.start + seg.start,
            end: section.start + seg.end,
            context: toHeadingContext(section.headings),
            links: dedupeSliceLinks([
              ...extractLinksFromMarkdown(seg.text, location),
              ...extractLinksFromText(seg.text, location)
            ])
          };
          slices.push(finalizeSlice(resource, part, rawSlice, context.options));
        });
      }
    }

    return slices;
  }
};
