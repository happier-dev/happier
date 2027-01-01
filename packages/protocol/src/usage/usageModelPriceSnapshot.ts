/*! LiteLLM root catalog snapshot, immutable upstream commit 5e9ef2bae176e182d0a736806b892675d9893cd2.
Standard text-token rates only; no alternate tier/region/cache-duration prices.
Portions of this software are licensed as follows:

* All content that resides under the "enterprise/" directory of this repository, if that directory exists, is licensed under the license defined in "enterprise/LICENSE".
* Content outside of the above mentioned directories or restrictions above is available under the MIT license as defined below.
---
MIT License

Copyright (c) 2023 Berri AI

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import bundledSnapshot from './usageModelPriceSnapshot.json' with { type: 'json' };
import { createLazyRetainedUsageModelPriceCatalog, type UsageModelPriceCatalog } from './usageModelPriceSchemas.js';

type BundledUsageModelPriceSnapshot = Readonly<{
  v: UsageModelPriceCatalog['v'];
  models: Readonly<Record<string, Readonly<UsageModelPriceCatalog['models'][string]>>>;
  provenance: Readonly<UsageModelPriceCatalog['provenance']>;
}>;

/**
 * Compact lossless wire representation of the vendored snapshot (`usageModelPriceSnapshot.json`).
 * Providers (`p`) and source URLs (`u`) are interned once; `r` stores `;`-separated rows of
 * `|`-separated columns (`id|in|out|cacheRead|cacheWrite|reasoning|providerIdx36|sourceUrlIdx36`)
 * with trailing empty optional columns omitted. Renew via `packages/protocol/scripts/pack-usage-model-price-snapshot.mjs`.
 */
export type PackedUsageModelPriceSnapshot = Readonly<{
  v: UsageModelPriceCatalog['v'];
  provenance: Readonly<UsageModelPriceCatalog['provenance']>;
  p: readonly string[];
  u: readonly string[];
  r: string;
}>;

const ROW_SEP = ';';
const COL_SEP = '|';

export function packUsageModelPriceSnapshot(catalog: BundledUsageModelPriceSnapshot): PackedUsageModelPriceSnapshot {
  const providers: string[] = [];
  const providerIndex = new Map<string, string>();
  const urls: string[] = [];
  const urlIndex = new Map<string, string>();
  const intern = (table: string[], index: Map<string, string>, value: string | undefined): string => {
    if (value === undefined) return '';
    let encoded = index.get(value);
    if (encoded === undefined) {
      encoded = table.length.toString(36);
      table.push(value);
      index.set(value, encoded);
    }
    return encoded;
  };
  const rows: string[] = [];
  for (const [id, entry] of Object.entries(catalog.models)) {
    if (!id || id === '__proto__' || id.includes(COL_SEP) || id.includes(ROW_SEP)) {
      throw new Error(`Model price snapshot id contains a reserved delimiter or key: ${JSON.stringify(id)}`);
    }
    const cols = [
      id,
      String(entry.inputUsdPerMillion),
      String(entry.outputUsdPerMillion),
      entry.cacheReadUsdPerMillion === undefined ? '' : String(entry.cacheReadUsdPerMillion),
      entry.cacheWriteUsdPerMillion === undefined ? '' : String(entry.cacheWriteUsdPerMillion),
      entry.reasoningUsdPerMillion === undefined ? '' : String(entry.reasoningUsdPerMillion),
      intern(providers, providerIndex, entry.provider),
      intern(urls, urlIndex, entry.sourceUrl),
    ];
    while (cols.length > 3 && cols[cols.length - 1] === '') cols.pop();
    rows.push(cols.join(COL_SEP));
  }
  return {
    v: catalog.v,
    provenance: catalog.provenance,
    p: providers,
    u: urls,
    r: rows.join(ROW_SEP),
  };
}

export function decodePackedUsageModelPriceModels(
  packed: PackedUsageModelPriceSnapshot,
): UsageModelPriceCatalog['models'] {
  const models: UsageModelPriceCatalog['models'] = {};
  if (!packed.r) return models;
  const rows = packed.r.split(ROW_SEP);
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    if (!row) continue;
    const cols = row.split(COL_SEP);
    const id = cols[0]!;
    if (!id || id === '__proto__') continue;
    const entry: UsageModelPriceCatalog['models'][string] = {
      inputUsdPerMillion: Number(cols[1]),
      outputUsdPerMillion: Number(cols[2]),
    };
    if (cols[3]) entry.cacheReadUsdPerMillion = Number(cols[3]);
    if (cols[4]) entry.cacheWriteUsdPerMillion = Number(cols[4]);
    if (cols[5]) entry.reasoningUsdPerMillion = Number(cols[5]);
    if (cols[6]) {
      const provider = packed.p[Number.parseInt(cols[6], 36)];
      if (provider !== undefined) entry.provider = provider;
    }
    if (cols[7]) {
      const sourceUrl = packed.u[Number.parseInt(cols[7], 36)];
      if (sourceUrl !== undefined) entry.sourceUrl = sourceUrl;
    }
    Object.defineProperty(models, id, { enumerable: true, configurable: true, writable: true, value: entry });
  }
  return models;
}

const packedSnapshot = bundledSnapshot as PackedUsageModelPriceSnapshot;

// Expand only when a price is actually requested; importing the module pays zero expansion time or memory.
export const LITELLM_BUNDLED_SNAPSHOT: BundledUsageModelPriceSnapshot = createLazyRetainedUsageModelPriceCatalog(
  packedSnapshot.v,
  packedSnapshot.provenance,
  () => decodePackedUsageModelPriceModels(packedSnapshot),
);
