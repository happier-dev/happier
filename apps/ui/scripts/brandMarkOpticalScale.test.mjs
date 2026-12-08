import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveBrandMarkOpticalScale } from './brandMarkOpticalScale.mjs';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const brand = (plugin) => new Uint8Array(readFileSync(resolve(repoRoot, 'packages/plugins', plugin, 'assets/brand.png')));

test('a solid mark draws smaller than an open one so both carry the same weight (owner 11-29, deploy target cards)', () => {
  const railway = resolveBrandMarkOpticalScale(brand('deploy-railway'));
  const vercel = resolveBrandMarkOpticalScale(brand('deploy-vercel'));
  const cloudflare = resolveBrandMarkOpticalScale(brand('deploy-cloudflare'));
  assert.equal(cloudflare, undefined, 'an open mark keeps its full box');
  assert.ok(vercel !== undefined && vercel < 1, `Vercel scales down (got ${vercel})`);
  assert.ok(railway !== undefined && railway < vercel, `Railway, the fullest mark, scales most (got ${railway})`);
});

test('a mark that is not a decodable 8-bit PNG keeps its full box', () => {
  assert.equal(resolveBrandMarkOpticalScale(new Uint8Array([1, 2, 3])), undefined);
});
