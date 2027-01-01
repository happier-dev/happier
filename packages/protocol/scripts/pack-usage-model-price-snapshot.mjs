#!/usr/bin/env node
/**
 * Pack an expanded `{ v, models, provenance }` catalog JSON or a raw LiteLLM
 * `model_prices_and_context_window.json` file into the compact lossless format
 * consumed by `packages/protocol/src/usage/usageModelPriceSnapshot.ts`.
 *
 * Usage:
 *   node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *     packages/protocol/scripts/pack-usage-model-price-snapshot.mjs \
 *     --input <catalog.json> [--output packages/protocol/src/usage/usageModelPriceSnapshot.json]
 *
 *   node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *     packages/protocol/scripts/pack-usage-model-price-snapshot.mjs \
 *     --raw-litellm <litellm.json> --revision <commit-sha> [--as-of-ms <epoch-ms>] \
 *     [--output packages/protocol/src/usage/usageModelPriceSnapshot.json]
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decodePackedUsageModelPriceModels,
  packUsageModelPriceSnapshot,
} from '../src/usage/usageModelPriceSnapshot.ts';
import { parseLiteLlmModelPriceCatalog } from '../src/usage/usageModelPriceCatalog.ts';
import { UsageModelPriceCatalogSchema } from '../src/usage/usageModelPriceSchemas.ts';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const defaultOutput = resolve(scriptDir, '../src/usage/usageModelPriceSnapshot.json');

function readArg(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return null;
  return process.argv[idx + 1] ?? null;
}

const inputPath = readArg('--input');
const rawLiteLlmPath = readArg('--raw-litellm');
const outputPath = resolve(readArg('--output') ?? defaultOutput);

if (!inputPath && !rawLiteLlmPath) {
  console.error('Pass either --input <catalog.json> or --raw-litellm <litellm.json> --revision <sha>.');
  process.exit(1);
}

let catalog;
if (rawLiteLlmPath) {
  const revision = readArg('--revision');
  if (!revision) {
    console.error('--raw-litellm requires --revision <commit-sha>.');
    process.exit(1);
  }
  const asOfMs = Number(readArg('--as-of-ms') ?? Date.now());
  const raw = JSON.parse(readFileSync(resolve(rawLiteLlmPath), 'utf8'));
  catalog = parseLiteLlmModelPriceCatalog(raw, {
    source: 'litellm',
    origin: 'bundled',
    asOfMs,
    revision,
    fetchStatus: 'ready',
  });
} else {
  const raw = JSON.parse(readFileSync(resolve(inputPath), 'utf8'));
  catalog = UsageModelPriceCatalogSchema.parse(raw);
}

const packed = packUsageModelPriceSnapshot(catalog);
const decoded = decodePackedUsageModelPriceModels(packed);
assert.deepStrictEqual(decoded, catalog.models);
const validated = UsageModelPriceCatalogSchema.parse({
  v: packed.v,
  provenance: packed.provenance,
  models: decoded,
});
assert.deepStrictEqual(validated.models, catalog.models);

const serialized = `${JSON.stringify(packed)}\n`;
writeFileSync(outputPath, serialized, 'utf8');
console.log(
  `Packed ${Object.keys(catalog.models).length} models (${packed.p.length} providers, ${packed.u.length} sourceUrls) -> ${serialized.length} bytes at ${outputPath}`,
);
