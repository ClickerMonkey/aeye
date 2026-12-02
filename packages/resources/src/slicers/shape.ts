/**
 * Shaping sections into useful pieces of context: a heading or declaration alone says little, and a one-line section
 * loses the meaning its neighbours give it. These helpers merge pieces below a minimum size into a neighbour (up to a
 * maximum size) and give every piece a breadcrumb (its heading path), so its text never loses its titles.
 */

/** Size limits for shaping sections. */
export interface SectionShapeOptions {
  /**
   * A section with less real content than this (in characters, heading lines not counted) is merged into a neighbour.
   * Defaults to {@link DEFAULT_SECTION_MIN_CHARS}; 0 merges only sections with no content at all.
   */
  minChars?: number;
  /**
   * Merging never makes a section longer than this, and a markdown section longer than this is split on paragraphs
   * (each piece keeping its heading path). Defaults to {@link DEFAULT_SECTION_MAX_CHARS}.
   */
  maxChars?: number;
}

/** Sections with less real content than this merge into a neighbour, by default. */
export const DEFAULT_SECTION_MIN_CHARS = 200;

/** Sections are kept at or under this many characters when merging, and longer markdown sections are split, by default. */
export const DEFAULT_SECTION_MAX_CHARS = 4000;

/** Separates the parts of a breadcrumb: `Guide > Setup > Install`. */
export const BREADCRUMB_SEPARATOR = " > ";

/** A span being shaped: where it is, its outline path and how much real content it has. */
export interface ShapePiece {
  start: number;
  end: number;
  path: string[];
  /** Characters of real content (not headings, not whitespace). */
  content: number;
}

/** The longest path both paths start with. */
export function commonPath(a: readonly string[], b: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < Math.min(a.length, b.length) && a[i] === b[i]; i++) {
    out.push(a[i]);
  }
  return out;
}

/** Whether `path` starts with all of `prefix`. */
export function startsWithPath(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((part, i) => path[i] === part);
}

/**
 * How closely two adjacent pieces belong together: how much of their outline path they share. Siblings share their
 * parent's path and a parent shares its own with its child, so both rank above a neighbour from another branch.
 */
export function kinship(piece: ShapePiece, neighbour: ShapePiece): number {
  return commonPath(piece.path, neighbour.path).length;
}

/**
 * Merges pieces with less than `minChars` of content into an adjacent piece, smallest first, preferring a sibling,
 * then a parent, then a child, then any neighbour, never making a piece longer than `maxChars`. A piece with no content
 * at all is merged even past `maxChars` (a lone heading is never worth keeping on its own). Pieces must be adjacent
 * and in order; the result still covers the same text. `merge` builds the merged piece from two neighbours.
 */
export function mergeSmallPieces<T extends ShapePiece>(
  pieces: readonly T[],
  minChars: number,
  maxChars: number,
  merge: (first: T, second: T) => T,
): T[] {
  const out = [...pieces];
  const threshold = Math.max(minChars, 1);
  for (;;) {
    const small = out
      .map((piece, index) => ({ piece, index }))
      .filter(({ piece }) => piece.content < threshold)
      .sort((a, b) => a.piece.content - b.piece.content || a.index - b.index);
    let merged = false;
    for (const { piece, index } of small) {
      const options = [index - 1, index + 1]
        .filter((at) => at >= 0 && at < out.length)
        .map((at) => {
          const neighbour = out[at];
          const length = Math.max(piece.end, neighbour.end) - Math.min(piece.start, neighbour.start);
          return { at, neighbour, length, fits: length <= maxChars || piece.content === 0 };
        })
        .filter((option) => option.fits)
        .sort((a, b) => kinship(piece, b.neighbour) - kinship(piece, a.neighbour) || a.length - b.length);
      const best = options[0];
      if (!best) {
        continue;
      }
      const first = Math.min(index, best.at);
      out.splice(first, 2, merge(out[first], out[first + 1]));
      merged = true;
      break;
    }
    if (!merged || out.length <= 1) {
      return out;
    }
  }
}

/** A breadcrumb line for a path, led by a title when it isn't already the path's first part: `Doc > Setup > Install`. */
export function breadcrumb(path: readonly string[], title?: string): string {
  const parts = title && title.trim() && path[0] !== title.trim() ? [title.trim(), ...path] : [...path];
  return parts.join(BREADCRUMB_SEPARATOR);
}

/**
 * A section's text led by its breadcrumb (`Doc > Setup > Install`, then a blank line), so the text keeps the titles
 * that give it meaning wherever it ends up. The text alone when there is no breadcrumb.
 */
export function withBreadcrumb(text: string, path: readonly string[], title?: string): string {
  const crumb = breadcrumb(path, title);
  return crumb ? `${crumb}\n\n${text}` : text;
}
