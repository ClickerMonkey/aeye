import type { CodeParserOptions, ResourceSlice, ResourceSlicer, ResourceType } from "../types.js";
import {
  CODE_TYPES,
  DEFAULT_MAX_CHARS,
  DEFAULT_MIN_CHARS,
  createSliceId,
  dedupeSliceLinks,
  extractLinksFromCode,
  extractLinksFromText,
  finalizeSlice,
  normalizeDeclaration,
} from "../utils.js";
import { defaultTextSegmenter } from "../segmenters/index.js";
import { sectionKeys } from "../section-keys.js";
import { DEFAULT_SECTION_MAX_CHARS, DEFAULT_SECTION_MIN_CHARS, type SectionShapeOptions, mergeSmallPieces } from "./shape.js";

const JS_DECLARATION_PATTERN = /^(export\s+)?(default\s+)?(declare\s+)?(abstract\s+)?(async\s+)?(function\*?|class|interface|type|enum|const|let|var|namespace|module)\b/;
const GENERIC_DECLARATION_PATTERN = /^((public|private|protected|internal|static|final|abstract|sealed|open|override|data|export|async|suspend|inline|extern|pub)\s+)*(function|class|interface|enum|struct|record|object|trait|fun|func|def|fn|protocol|extension|namespace|module|typedef|template|impl)\b/;

/** Per-language top-level declaration patterns, matched against unindented lines. */
export const CODE_DECLARATION_PATTERNS: Partial<Record<ResourceType, RegExp>> = {
  javascript: JS_DECLARATION_PATTERN,
  typescript: JS_DECLARATION_PATTERN,
  jsx: JS_DECLARATION_PATTERN,
  tsx: JS_DECLARATION_PATTERN,
  python: /^(async\s+)?(def|class)\s/,
  ruby: /^(def|class|module)\s/,
  go: /^(func|type|var|const)\b/,
  rust: /^(pub(\([^)]*\))?\s+)?(async\s+)?(unsafe\s+)?(fn|struct|enum|trait|impl|mod|type|const|static|macro_rules!)\b/,
  lua: /^(local\s+)?function\b/,
  shell: /^(function\s+[\w-]+|[\w-]+\s*\(\)\s*\{?)/,
  sql: /^(create|alter|drop|insert|update|delete|select|with)\b/i,
  graphql: /^(type|input|enum|interface|union|scalar|schema|query|mutation|subscription|fragment|extend|directive)\b/,
};

const DEFAULT_IMPORT_PATTERN = /^(import\b|from\s+\S+\s+import\b|export\b[^;]*\bfrom\b|(const|let|var)\b[^;]*=\s*require\(|use\s+[\w:{]|#include\b|require(_relative)?\b)/;
const DEFAULT_CODE_BOUNDARIES = ["\n\n", "\n", " "];
const DEFAULT_MAX_IMPORT_PREFIXES = 5;
const HASH_COMMENT_TYPES = new Set<ResourceType>(["python", "ruby", "shell", "r", "dockerfile"]);

/** Lines that belong to the declaration below them: decorators, attributes and doc comments. */
function isLeadingLine(trimmed: string, type: ResourceType): boolean {
  return /^(@|\/\/|\/\*|\*|#\[|--)/.test(trimmed) || (HASH_COMMENT_TYPES.has(type) && trimmed.startsWith("#"));
}

export interface CodeBlock {
  start: number;
  end: number;
  /** The declaration line (whitespace collapsed); undefined for the text before the first declaration. */
  declaration?: string;
  /** The declared name (`add` for `export function add(`); undefined for the preamble or a nameless declaration. */
  name?: string;
  /** The block's outline path: its name, else its declaration line, else empty (the preamble). */
  path: string[];
  /** The block's stable key, from its path (see {@link sectionKeys}). */
  key: string;
  /** When small declarations were merged into one block: the name (or declaration line) of each, in order. */
  merged?: string[];
}

/** How {@link splitCodeBlocks} finds and shapes blocks. */
export interface CodeBlockOptions extends CodeParserOptions, SectionShapeOptions {
  /** `false` gives one block per declaration exactly as written (nothing merges): the behavior before shaping. Defaults to true. */
  shape?: boolean;
}

/** An identifier or quoted name right after a declaration keyword, past a Go receiver or generic parameters. */
const NAME_AFTER_KEYWORD = /^[\s*]*(?:\([^)]*\)\s*)?(?:<[^>]*>\s*)?(?:(["'`])([^"'`]+)\1|([A-Za-z_$][\w$]*))/;

/** Where a language's declarations put their name somewhere other than right after the keyword (group 1). */
export const CODE_NAME_PATTERNS: Partial<Record<ResourceType, RegExp>> = {
  shell: /^(?:function\s+)?([\w-]+)/,
  sql: /^(?:create|alter|drop)\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(?:table|view|index|function|procedure|trigger|type|schema|sequence)\s+(?:if\s+(?:not\s+)?exists\s+)?([\w."]+)/i,
};

/**
 * The name a declaration line declares: group 1 of the type's {@link CODE_NAME_PATTERNS} entry when it has one, else
 * the identifier after the matched keyword (`function add`, `class Store`, `func (r *R) Serve`, `module "x"`).
 * Undefined for a nameless declaration (`export default function () {`, `select …`).
 */
export function declarationName(line: string, pattern: RegExp, type?: ResourceType): string | undefined {
  const namePattern = type === undefined ? undefined : CODE_NAME_PATTERNS[type];
  if (namePattern) {
    return namePattern.exec(line)?.[1];
  }
  const match = new RegExp(pattern.source, pattern.flags.replace("g", "")).exec(line);
  const after = match ? NAME_AFTER_KEYWORD.exec(line.slice(match.index + match[0].length)) : null;
  return after ? after[2] ?? after[3] : undefined;
}

/**
 * Splits code into blocks at top-level declarations. Text before the first declaration (license
 * header, imports) is its own block, so the blocks cover the whole text. Doc comments and decorators
 * directly above a declaration stay with it. Each block's key comes from the name it declares, so it
 * stays the same when code moves around it.
 *
 * Shaping (on unless `shape: false`): a block with less than `minChars` of real content (whitespace not counted) is
 * merged into a neighbour without making it longer than `maxChars`, so a preamble of imports joins the first
 * declaration and a run of one-line constants becomes one block (its path the names joined, `merged` listing them).
 */
export function splitCodeBlocks(text: string, type: ResourceType, options: CodeBlockOptions = {}): CodeBlock[] {
  const pattern = options.declarationPattern ?? CODE_DECLARATION_PATTERNS[type] ?? GENERIC_DECLARATION_PATTERN;
  const topLevelOnly = options.topLevelOnly ?? true;
  const lines = text.split(/(?<=\n)/);
  const offsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    offsets.push(offset);
    offset += line.length;
  }

  const starts: Array<{ start: number; declaration: string; name: string | undefined }> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (topLevelOnly && /^\s/.test(line)) {
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed || !pattern.test(trimmed)) {
      continue;
    }
    // Pull in contiguous doc comments / decorators above the declaration.
    let first = i;
    while (first > 0 && (starts.length === 0 || offsets[first - 1] > starts[starts.length - 1].start)) {
      const above = lines[first - 1].trim();
      if (!above || !isLeadingLine(above, type)) break;
      first--;
    }
    starts.push({ start: offsets[first], declaration: normalizeDeclaration(trimmed), name: declarationName(trimmed, pattern, type) });
  }

  const blocks: Array<Omit<CodeBlock, "key">> = [];
  if (starts.length === 0 || starts[0].start > 0) {
    blocks.push({ start: 0, end: starts[0]?.start ?? text.length, path: [] });
  }
  starts.forEach((entry, index) => {
    blocks.push({
      start: entry.start,
      end: starts[index + 1]?.start ?? text.length,
      declaration: entry.declaration,
      ...(entry.name === undefined ? {} : { name: entry.name }),
      path: [entry.name ?? entry.declaration],
    });
  });
  const shaped = options.shape === false ? blocks : shapeBlocks(text, blocks, options);
  const keys = sectionKeys(shaped.map((block) => block.path));
  return shaped.map((block, index) => ({ ...block, key: keys[index] }));
}

/** Merges blocks with too little content into a neighbour (see {@link splitCodeBlocks}). */
function shapeBlocks(text: string, blocks: ReadonlyArray<Omit<CodeBlock, "key">>, options: SectionShapeOptions): Array<Omit<CodeBlock, "key">> {
  const minChars = Math.max(0, options.minChars ?? DEFAULT_SECTION_MIN_CHARS);
  const maxChars = Math.max(1, options.maxChars ?? DEFAULT_SECTION_MAX_CHARS);
  type Piece = Omit<CodeBlock, "key"> & { content: number; labels: string[] };
  const pieces: Piece[] = blocks.map((block) => ({
    ...block,
    content: text.slice(block.start, block.end).replace(/\s+/g, "").length,
    labels: block.path.length > 0 ? [...block.path] : [],
  }));
  const merged = mergeSmallPieces(pieces, minChars, maxChars, (first, second): Piece => {
    const labels = [...first.labels, ...second.labels];
    const declaration = first.declaration ?? second.declaration;
    const name = labels.length === 1 ? (first.name ?? second.name) : undefined;
    return {
      start: first.start,
      end: second.end,
      ...(declaration === undefined ? {} : { declaration }),
      ...(name === undefined ? {} : { name }),
      path: labels.length === 0 ? [] : [labels.join(", ")],
      content: first.content + second.content,
      labels,
      ...(labels.length > 1 ? { merged: labels } : {}),
    };
  });
  return merged.map(({ content: _content, labels: _labels, ...block }) => block);
}

export const codeSlicer: ResourceSlicer = {
  id: "code",
  supportedTypes: [...CODE_TYPES],
  async slice(resource, context) {
    const slices: ResourceSlice[] = [];
    const maxChars = context.options.maxChars ?? DEFAULT_MAX_CHARS;
    const minChars = context.options.minChars ?? DEFAULT_MIN_CHARS;
    const boundaries = context.options.boundaries ?? DEFAULT_CODE_BOUNDARIES;
    const segment = context.options.segmenter ?? defaultTextSegmenter;
    const codeOpts: CodeParserOptions = context.options.code ?? {};
    const importPattern = codeOpts.importPattern ?? DEFAULT_IMPORT_PATTERN;
    const maxImportPrefixes = codeOpts.maxImportPrefixes ?? DEFAULT_MAX_IMPORT_PREFIXES;

    for (const part of resource.parts) {
      const text = part.text;
      if (!text) {
        continue;
      }

      const importLines = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => importPattern.test(line))
        .map(normalizeDeclaration);

      for (const block of splitCodeBlocks(text, resource.type, context.options.sections === false
        ? { ...codeOpts, shape: false }
        : { maxChars: Math.max(maxChars, DEFAULT_SECTION_MAX_CHARS), ...codeOpts, ...context.options.sections })) {
        const blockText = text.slice(block.start, block.end);
        const sectionId = `${part.location}#block/${block.key}`;
        const segments = await segment(blockText, {
          maxChars,
          minChars,
          boundaries,
          type: resource.type,
          slicerId: "code",
          signal: context.options.signal,
        });

        segments.forEach((seg, segmentIndex) => {
          const location = `${sectionId}/slice/${segmentIndex}`;
          const rawSlice = {
            id: createSliceId(part, slices.length),
            resourceId: resource.id,
            partId: part.id,
            location,
            sectionId,
            text: seg.text,
            start: block.start + seg.start,
            end: block.start + seg.end,
            context: {
              declaration: block.declaration,
              prefixes: importLines.slice(0, maxImportPrefixes)
            },
            links: dedupeSliceLinks([
              // Only the part's links that actually appear in this slice.
              ...(part.links ?? []).filter((link) => seg.text.includes(link.value)),
              ...extractLinksFromCode(seg.text, location),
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
