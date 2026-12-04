# @aeye/context

Each `@aeye/*` package ships reference docs written for coding agents (`aeye-<package>.md`, some with topic files). This command copies those of every installed package into one folder, with an `aeye.md` index, so their links resolve.

```bash
npx @aeye/context           # into ./docs
npx @aeye/context .aeye     # into another folder
npx @aeye/context --help
```

Run it from your project root, and again after adding or upgrading `@aeye` packages. To keep it as a script:

```json
{ "scripts": { "context:sync": "aeye-context" } }
```

It reads `node_modules/@aeye/*` (and pnpm's store), preferring direct dependencies, and only writes files: nothing in the target folder is deleted.
