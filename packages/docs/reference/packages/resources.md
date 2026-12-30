# @aeye/resources

Loading, conversion, parsing, sectioning and slicing of resources: turn a file, URL, folder or zip entry into a `ParsedResource` (typed parts, links, child resources), split it into slices with text ready to embed, and walk the graph of what it references. For retrieval and knowledge-base ingestion.

```bash
npm install @aeye/resources
```

## Quick start

```typescript
import { createDefaultResourceRegistry } from '@aeye/resources/default';

const registry = createDefaultResourceRegistry();

// resolve, convert, parse, slice
const { resource, slices } = await registry.load('/docs/guide.md', { maxChars: 1500, minChars: 300 });

resource.type;        // 'markdown'
resource.links;       // links found in the document
slices[0].embedText;  // led by its heading path
```

## Entry points

| Import | Contents |
|---|---|
| `@aeye/resources` | `ResourceRegistry`, types, converters, sectioners, `splitMarkdownSections`, `splitCodeBlocks`, `buildResourceGraph`, `fetchResource`, `guardedFetch` (public addresses only, pinned against DNS rebinding) |
| `@aeye/resources/default` | `createDefaultResourceRegistry()` and `defaultResourceRegistry`, with every built-in parser, slicer and resolver |
| `@aeye/resources/versions` | The LLM-ready version shapes (zod schemas and types); browser safe |
| `@aeye/resources/section-keys` | Stable section keys from document structure |

## Formats

Format support comes from optional peer dependencies, loaded when first needed. Without one, its parser declines.

| Package | Enables |
|---|---|
| `pdf-parse` | PDF text |
| `node-poppler` | PDF page rendering |
| `mammoth` | DOCX |
| `xlsx` | Excel workbooks |
| `js-yaml` | YAML |
| `jszip` | ZIP archives |
| `@langchain/textsplitters` | Overlap, token and language-aware segmenting |

## Section shaping

The markdown and code slicers and the split functions shape sections by default: a heading with nothing under it folds into its first subsection, thin sections merge into their closest neighbour, long markdown sections split on paragraphs, and every markdown section carries a breadcrumb.

```typescript
import { splitMarkdownSections } from '@aeye/resources';

splitMarkdownSections(text);                                  // shaped
splitMarkdownSections(text, { minChars: 400, maxChars: 3000 });
splitMarkdownSections(text, { shape: false });                // one section per heading
await registry.load('/docs/guide.md', { sections: false });   // slicers without shaping
```

The full reference ships in the package as `aeye-resources*.md`; see the [package folder](https://github.com/ClickerMonkey/aeye/tree/main/packages/resources).
