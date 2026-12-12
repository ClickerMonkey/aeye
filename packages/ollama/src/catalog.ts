/**
 * A curated list of models in Ollama's library to offer people who are choosing one to pull: each model's sizes (its
 * recommended tags), what it is for (chat, coding, pictures, search), what it can do (`OllamaAbility`), roughly how
 * much memory it needs to run, and its context length. Its facts come from Ollama's own pages and registry
 * (`ollama.com/library/<name>`, `registry.ollama.ai`) and are refreshed by the daily model update
 * (`npm run catalog:refresh -w @aeye/ollama`); the names come from a maintained list (`catalog/models.ts`).
 *
 * This file imports nothing at run time, so an app's client can bundle it alone (`@aeye/ollama/catalog`).
 */

import { OLLAMA_CATALOG_DATA } from './catalog-data.js';

/** What a model can do, as the catalog names it. */
export type OllamaAbility = 'chat' | 'embedding' | 'vision' | 'tools' | 'reasoning';

/** Every ability, in the order they are listed. */
export const OLLAMA_ABILITIES: readonly OllamaAbility[] = ['chat', 'embedding', 'vision', 'tools', 'reasoning'];

/** What a model is mainly for: everyday chat, writing code, reading pictures, or search (an embedding model). */
export type OllamaModelKind = 'chat' | 'coder' | 'vision' | 'embedding';

/** One size of a model: a tag in Ollama's library (`qwen3:8b`). */
export interface OllamaCatalogTag {
  /** The tag (`8b`). */
  readonly tag: string;
  /** The name to pull (`qwen3:8b`). */
  readonly name: string;
  /** Its parameter count as Ollama writes it (`8.2B`, `307.58M`). */
  readonly parameters: string;
  /** Its quantization (`Q4_K_M`, `BF16`). */
  readonly quantization: string;
  /** The download, in bytes: every layer of its manifest. */
  readonly size: number;
  /**
   * About how much memory (RAM, or VRAM on a GPU) it takes to run, in bytes: an estimate, `OLLAMA_MEMORY_ESTIMATE`
   * applied to `size` (the weights, plus room for a short context and the runtime). Long contexts need more.
   */
  readonly memory: number;
  /** The longest context it takes, in tokens, as its library page lists it. */
  readonly contextLength: number;
  /** What this size can do (sizes of one model can differ: gemma3:1b reads no pictures). */
  readonly abilities: readonly OllamaAbility[];
  /**
   * The first 12 hex digits of its manifest's sha-256, as the library lists it: an installed model with this digest
   * (`/api/tags`) is this size, whatever it was pulled as (`qwen3:latest` is `qwen3:8b`).
   */
  readonly digest: string;
}

/** One model in the catalog. */
export interface OllamaCatalogModel {
  /** Its name in Ollama's library (`qwen3`). */
  readonly name: string;
  /** What it is mainly for. */
  readonly kind: OllamaModelKind;
  /** One plain line on what it is good for. */
  readonly description: string;
  /** Ollama's own summary of it, from its library page. */
  readonly summary: string;
  /** Its model family as the registry names it (`qwen3`, `gemma3`). */
  readonly family: string;
  /** What any of its sizes can do. */
  readonly abilities: readonly OllamaAbility[];
  /** Its sizes, smallest first. */
  readonly tags: readonly OllamaCatalogTag[];
  /** The size to suggest first. */
  readonly recommended: string;
  /** The size its `latest` tag is, when it is one of `tags`. */
  readonly latest?: string;
  /** For an embedding model: the text put before stored documents and search queries (`OLLAMA_EMBEDDING_MODELS`). */
  readonly prefixes?: { readonly document?: string; readonly query?: string };
  /** Its library page. */
  readonly url: string;
}

/**
 * How `memory` is estimated from a download's size: the weights take their size in memory, and a short context (a few
 * thousand tokens) and the runtime take about a fifth more plus half a gigabyte. The result is rounded up to a tenth of
 * a gigabyte.
 */
export const OLLAMA_MEMORY_ESTIMATE = { factor: 1.2, extra: 500_000_000, step: 100_000_000 } as const;

/** About how much memory a model of this download size takes to run (`OLLAMA_MEMORY_ESTIMATE`). */
export function estimateMemory(size: number): number {
  const { factor, extra, step } = OLLAMA_MEMORY_ESTIMATE;
  return Math.ceil((size * factor + extra) / step) * step;
}

/** The catalog: chat, coding, picture and search models, in the order they are listed. */
export const OLLAMA_CATALOG: readonly OllamaCatalogModel[] = OLLAMA_CATALOG_DATA;

/** Where a name lands in the catalog. */
export interface CatalogMatch {
  readonly model: OllamaCatalogModel;
  /** The size it names: its own tag, `latest`'s, or undefined for a tag the catalog doesn't list. */
  readonly tag: OllamaCatalogTag | undefined;
}

/** A name split into its library name and tag (`library/qwen3:8b` → `qwen3`, `8b`); no tag is `latest`. */
export function splitName(name: string): { readonly name: string; readonly tag: string } {
  const bare = name.trim().replace(/^(registry\.ollama\.ai\/)?library\//, '');
  const colon = bare.lastIndexOf(':');
  return colon > bare.lastIndexOf('/') && colon > 0 ? { name: bare.slice(0, colon), tag: bare.slice(colon + 1) } : { name: bare, tag: 'latest' };
}

/** The catalog's entry for a name as Ollama names it (`qwen3:8b`, `embeddinggemma`, `embeddinggemma:latest`), if any. */
export function findInCatalog(name: string, catalog: readonly OllamaCatalogModel[] = OLLAMA_CATALOG): CatalogMatch | undefined {
  const { name: base, tag } = splitName(name.toLowerCase());
  const model = catalog.find((m) => m.name === base);
  if (model === undefined) { return undefined; }
  const wanted = tag === 'latest' ? model.latest ?? 'latest' : tag;
  return { model, tag: model.tags.find((t) => t.tag === wanted) };
}

/** The catalog's size an installed model is, by its digest (`/api/tags`' `digest`, full or the first 12 digits). */
export function findByDigest(digest: string, catalog: readonly OllamaCatalogModel[] = OLLAMA_CATALOG): CatalogMatch | undefined {
  const short = digest.replace(/^sha256:/, '').slice(0, 12).toLowerCase();
  if (short.length < 12) { return undefined; }
  for (const model of catalog) {
    const tag = model.tags.find((t) => t.digest === short);
    if (tag !== undefined) { return { model, tag }; }
  }
  return undefined;
}

/** What a name typed by hand most likely means. */
export interface NameCheck {
  /** `known`: in the catalog; `fixed`: a slip with an obvious fix (`suggestion`); `unknown`: neither. */
  readonly status: 'known' | 'fixed' | 'unknown';
  /** The name it most likely means, for `fixed`. */
  readonly suggestion?: string;
  readonly match?: CatalogMatch;
}

/** Letters and digits only, lower case: `EmbeddingGemma-300M` → `embeddinggemma300m`. */
const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Lower case, with spaces and underscores as dashes: `Nomic Embed_Text` → `nomic-embed-text`. */
const dashed = (text: string): string => text.toLowerCase().replace(/[\s_]+/g, '-');

/**
 * Check a model name typed by hand against the catalog: known as it is, a slip with an obvious fix
 * (`embeddinggemma-300m` → `embeddinggemma`, `Qwen3-8B` → `qwen3:8b`, `nomic embed text` → `nomic-embed-text`), or
 * unknown. A size the catalog doesn't list of a model it knows (`qwen3:235b`) is known: Ollama has it.
 */
export function checkName(typed: string, catalog: readonly OllamaCatalogModel[] = OLLAMA_CATALOG): NameCheck {
  const text = typed.trim();
  if (text === '') { return { status: 'unknown' }; }
  const exact = findInCatalog(text, catalog);
  if (exact !== undefined && text === text.toLowerCase()) { return { status: 'known', match: exact }; }
  if (exact !== undefined) {
    const { tag } = splitName(text.toLowerCase());
    return { status: 'fixed', suggestion: tag === 'latest' && !/:latest$/i.test(text) ? exact.model.name : `${exact.model.name}:${tag}`, match: exact };
  }
  const { name: base, tag } = splitName(text);
  const byLength = [...catalog].sort((a, b) => b.name.length - a.name.length);
  const fixedTo = (model: OllamaCatalogModel, size: OllamaCatalogTag | undefined): NameCheck => {
    // a model with one size reads best as its bare name (`embeddinggemma`, as Ollama's own docs write it)
    const fixed = size === undefined || (model.tags.length === 1 && size.tag === model.latest) ? model.name : size.name;
    return { status: 'fixed', suggestion: fixed, match: { model, tag: size ?? model.tags.find((t) => t.tag === model.latest) } };
  };
  // separators kept (`qwen3.8` is not `qwen3-8b`), then dropped (`nomicembedtext`); at each, the whole name, then a
  // name with a size written after a dash (`qwen3-8b`, `embeddinggemma-300m`)
  for (const norm of [dashed, squash]) {
    const typedName = norm(base);
    for (const model of byLength) {
      const name = norm(model.name);
      if (typedName === name) {
        if (tag === 'latest') { return { status: 'fixed', suggestion: model.name, match: { model, tag: model.tags.find((t) => t.tag === model.latest) } }; }
        const fixed = `${model.name}:${tag.toLowerCase()}`;
        return { status: 'fixed', suggestion: fixed, match: findInCatalog(fixed, catalog) ?? { model, tag: undefined } };
      }
    }
    if (tag !== 'latest') { continue; }
    for (const model of byLength) {
      const name = norm(model.name);
      const rest = typedName.startsWith(name) ? typedName.slice(name.length).replace(/^-/, '') : '';
      const size = rest === '' ? undefined : model.tags.find((t) => norm(t.tag) === rest);
      if (size !== undefined) { return fixedTo(model, size); }
    }
  }
  return { status: 'unknown' };
}
