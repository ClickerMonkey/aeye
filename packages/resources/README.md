# @aeye/resources

Extensible **resource loading, conversion, parsing, sectioning and slicing** for the @aeye framework.
Turn a file, URL, folder or zip entry into a `ParsedResource` (typed parts, extracted links, child
resources), split it into retrieval-ready `ResourceSlice`s with embed text, resolve the links it
references, and walk the whole reference graph. Everything is driven by a configurable
`ResourceRegistry`, so parsers, slicers, converters and resolvers can be added or replaced.

Use it for RAG and knowledge-base ingestion: documents of many formats in, chunks ready to embed out,
with links followed between them and incremental rebuilds when sources change.

## Installation

```bash
npm install @aeye/resources
```

Format support is opt-in through optional peer dependencies, loaded lazily. Install the ones for the
formats you use; without one, the matching parser declines (or `isTypeSupported` returns false)
instead of crashing:

| Package | Enables |
| --- | --- |
| `pdf-parse` | PDF text |
| `node-poppler` | PDF page rendering (for vision transcription) |
| `mammoth` | DOCX |
| `xlsx` | Excel workbooks (csv/tsv need nothing) |
| `js-yaml` | YAML pretty form |
| `jszip` | ZIP archives |
| `@langchain/textsplitters` | overlap, token and language-aware segmenting |

## Entry points

| Import | Contents |
| --- | --- |
| `@aeye/resources` | `ResourceRegistry`, types, converters, sectioners, `splitMarkdownSections`, `splitCodeBlocks`, `buildResourceGraph`, `fetchResource`, utilities |
| `@aeye/resources/default` | `createDefaultResourceRegistry()` / `defaultResourceRegistry` with every built-in parser, slicer and resolver, plus each of them individually |
| `@aeye/resources/versions` | the LLM-ready version shapes (zod schemas and their types); imports only zod, safe in a browser |
| `@aeye/resources/section-keys` | stable section keys from document structure |

## Quick start

```ts
import { createDefaultResourceRegistry } from "@aeye/resources/default";

const registry = createDefaultResourceRegistry();

// resolve → convert → parse → slice
const { resource, slices } = await registry.load("/docs/guide.md", {
  maxChars: 1500,
  minChars: 300,
});

resource.type;        // "markdown"
resource.links;       // links found in the document
slices[0].embedText;  // text ready to embed, led by its heading path
```

## Section shaping (0.12.0)

The markdown and code slicers, `splitMarkdownSections`, `splitCodeBlocks` and the markdown version
sectioner shape sections into useful context by default: a heading with nothing under it folds into
its first subsection, sections with little real content (under 200 characters by default) merge
into the neighbour sharing the most heading path (never past 4000 characters), long markdown
sections split on paragraphs, and every markdown section carries a breadcrumb
(`Guide > Setup > Install`). Opt out with `{ shape: false }` on the split functions or
`sections: false` on the slicers:

```ts
import { splitMarkdownSections } from "@aeye/resources";

splitMarkdownSections(text);                                 // shaped (default)
splitMarkdownSections(text, { minChars: 400, maxChars: 3000 });
splitMarkdownSections(text, { shape: false });               // one section per heading, as written
await registry.load("/docs/guide.md", { sections: false });  // slicers: no shaping
```

## Documentation

The full reference ships with the package as agent-ready docs:

- [aeye-resources.md](./aeye-resources.md): overview, pipeline, data model, registry, built-ins
- [aeye-resources-parsers.md](./aeye-resources-parsers.md): parsers, parser stacking, per-type config, PDF rendering, type inference
- [aeye-resources-slicers.md](./aeye-resources-slicers.md): slicers, slice options, section shaping, stable section keys, segmenters
- [aeye-resources-graph.md](./aeye-resources-graph.md): resolvers, locations, `modifiedAt`, the resource graph
- [aeye-resources-converters.md](./aeye-resources-converters.md): LLM-ready versions, sectioning versions, fetching URLs, folders

`npx @aeye/context` copies these (and every other installed `@aeye/*` package's docs) into one folder
for a coding agent.

## License

GPL-3.0. See the root [LICENSE](../../LICENSE).
