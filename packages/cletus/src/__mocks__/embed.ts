/**
 * Stand-in for `src/embed.ts` in Jest. The real module locates its worker
 * with `import.meta.url`, which Jest's CommonJS runtime can't parse, and the
 * unit tests only reach it through imports. Local embedding is unavailable.
 */
export async function initWorker(): Promise<boolean> {
  return false;
}

export async function canEmbed(): Promise<boolean> {
  return false;
}

export async function embed(_text: string[], _signal?: AbortSignal): Promise<number[][] | null> {
  return null;
}
