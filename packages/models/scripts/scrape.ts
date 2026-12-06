/**
 * Main Model Scraper
 *
 * Coordinates scraping from all sources: OpenAI, OpenRouter, Replicate, AWS, and Anthropic
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { scrapeOpenAI } from './scrapers/openai.js';
import { scrapeOpenRouter } from './scrapers/openrouter.js';
import { scrapeReplicate } from './scrapers/replicate.js';
import { scrapeAWS } from './scrapers/aws.js';
import { scrapeGoogle } from './scrapers/google.js';
import { scrapeAnthropic } from './scrapers/anthropic.js';
import { generate } from './generate.js';

type Source = 'openai' | 'openrouter' | 'replicate' | 'aws' | 'anthropic' | 'google';

const SOURCES: Source[] = ['openai', 'openrouter', 'replicate', 'aws', 'anthropic', 'google'];

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface ScraperOptions {
  outputDir?: string;
  cacheDir?: string;
  sources?: Source[];
  concurrency?: number;
  scrapeMetrics?: boolean;
  awsRegion?: string;
}

/**
 * Run all model scrapers
 */
export async function scrapeAllModels(options: ScraperOptions = {}): Promise<string[]> {
  // A key pasted with a byte-order mark or a trailing newline (as PowerShell can write one) is refused by fetch
  // ("Cannot convert argument to a ByteString"): read keys without them
  for (const name of ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) {
    const value = process.env[name];
    if (value !== undefined) process.env[name] = value.replace(/^\uFEFF/, '').trim();
  }
  const outputDir = options.outputDir || path.join(__dirname, '../data');
  const cacheDir = options.cacheDir || path.join(__dirname, '../cache');
  const sources = options.sources || SOURCES;
  const concurrency = options.concurrency || 5;
  const scrapeMetrics = options.scrapeMetrics || false;
  const awsRegion = options.awsRegion;

  console.log('========================================');
  console.log('Model Information Scraper');
  console.log('========================================\n');
  console.log(`Output directory: ${outputDir}`);
  console.log(`Cache directory: ${cacheDir}`);
  console.log(`Sources: ${sources.join(', ')}`);
  console.log(`Concurrency: ${concurrency}`);
  console.log(`Scrape metrics: ${scrapeMetrics}\n`);

  // Create directories
  await fs.mkdir(outputDir, { recursive: true });
  await fs.mkdir(cacheDir, { recursive: true });

  // Track results
  const results: Record<string, { success: boolean; error?: string }> = {};

  // Scrape OpenRouter
  if (sources.includes('openrouter')) {
    try {
      await scrapeOpenRouter(outputDir, { metrics: scrapeMetrics, concurrency });
      results.openrouter = { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\n✗ OpenRouter scraping failed: ${message}\n`);
      results.openrouter = { success: false, error: message };
    }
  }

  // Scrape OpenAI
  if (sources.includes('openai')) {
    try {
      await scrapeOpenAI(outputDir, { concurrency });
      results.openai = { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\n✗ OpenAI scraping failed: ${message}\n`);
      results.openai = { success: false, error: message };
    }
  }

  // Scrape Replicate
  if (sources.includes('replicate')) {
    try {
      await scrapeReplicate(outputDir, cacheDir, { concurrency, transformerModel: 'google/gemini-2.5-pro' });
      results.replicate = { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\n✗ Replicate scraping failed: ${message}\n`);
      results.replicate = { success: false, error: message };
    }
  }

  // Scrape AWS
  if (sources.includes('aws')) {
    try {
      await scrapeAWS(outputDir, { region: awsRegion });
      results.aws = { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\n✗ AWS scraping failed: ${message}\n`);
      results.aws = { success: false, error: message };
    }
  }

  // Scrape Anthropic
  if (sources.includes('anthropic')) {
    try {
      await scrapeAnthropic(outputDir);
      results.anthropic = { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\n✗ Anthropic scraping failed: ${message}\n`);
      results.anthropic = { success: false, error: message };
    }
  }

  // Scrape Google (Gemini API; needs GEMINI_API_KEY)
  if (sources.includes('google') && !process.env.GEMINI_API_KEY && !process.env.GOOGLE_API_KEY) {
    console.log('\n- Google skipped: set GEMINI_API_KEY (or GOOGLE_API_KEY) to list Gemini API models\n');
  } else if (sources.includes('google')) {
    try {
      await scrapeGoogle(outputDir, { concurrency });
      results.google = { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\n✗ Google scraping failed: ${message}\n`);
      results.google = { success: false, error: message };
    }
  }

  // Summary
  console.log('========================================');
  console.log('Scraping Summary');
  console.log('========================================\n');

  for (const [source, result] of Object.entries(results)) {
    if (result.success) {
      console.log(`✓ ${source.padEnd(12)} Success`);
    } else {
      console.log(`✗ ${source.padEnd(12)} Failed: ${result.error}`);
    }
  }

  const successCount = Object.values(results).filter((r) => r.success).length;
  const totalCount = Object.keys(results).length;

  console.log(`\n${successCount}/${totalCount} sources completed successfully\n`);

  // Any failed source fails the run; the sources that succeeded still regenerate
  if (successCount < totalCount) {
    process.exitCode = 1;
  }

  // Merge the new snapshots with their overrides and regenerate src/models, with a diff summary
  const succeeded = Object.entries(results).filter(([, r]) => r.success).map(([name]) => name);
  if (succeeded.length > 0) {
    console.log('========================================');
    console.log('Merging overrides (models:merge)');
    console.log('========================================\n');
    await generate(succeeded);
  }
  return succeeded;
}

// CLI execution
if (process.argv[1].endsWith('scrape.ts')) {
  const args = process.argv.slice(2);

  // Parse command line arguments
  const outputDir = args.find((arg) => arg.startsWith('--output='))?.split('=')[1];
  const cacheDir = args.find((arg) => arg.startsWith('--cache='))?.split('=')[1];
  // The last --sources= wins, so `npm run models:refresh -- --sources=anthropic` narrows the script's default
  const sourcesArg = args.filter((arg) => arg.startsWith('--sources=')).pop()?.split('=')[1];
  const sources = sourcesArg
    ? sourcesArg.split(',').flatMap((name) => SOURCES.filter((source) => source === name))
    : undefined;

  const concurrencyArg = args.find((arg) => arg.startsWith('--concurrency='));
  const concurrency = concurrencyArg
    ? parseInt(concurrencyArg.split('=')[1], 10)
    : undefined;

  const scrapeMetrics = args.includes('--metrics');

  const awsRegionArg = args.find((arg) => arg.startsWith('--aws-region='));
  const awsRegion = awsRegionArg
    ? awsRegionArg.split('=')[1]
    : undefined;

  scrapeAllModels({
    outputDir,
    cacheDir,
    sources,
    concurrency,
    scrapeMetrics,
    awsRegion,
  }).catch((error) => {
    console.error('✗ Scraping failed:', error);
    process.exit(1);
  });
}
