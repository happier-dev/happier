import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const callSocketRpcPath = resolve(here, 'callSocketRpc.ts');

describe('callSocketRpc static import graph', () => {
  it('keeps monolithic actionSpecs and externalActionApi out of static top-level value imports', async () => {
    const source = await readFile(callSocketRpcPath, 'utf8');
    // Strip type-only imports; only runtime value imports matter for module graph load.
    const staticValueImports = [...source.matchAll(/^import\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm)]
      .map((match) => match[1]!);

    expect(
      staticValueImports.filter((specifier) => specifier.includes('actions/actionSpecs')),
      'callSocketRpc must defer @happier-dev/protocol/actions/actionSpecs to the disconnect-retry catch path',
    ).toEqual([]);
    expect(
      staticValueImports.filter((specifier) => specifier.includes('actions/externalActionApi')),
      'callSocketRpc must defer @happier-dev/protocol/actions/externalActionApi until originalActionEnvelope is supplied',
    ).toEqual([]);
  });
});
