import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { buildExampleProjects } from './buildExampleProjects.mjs';

async function writeFixtureFile(root, relativePath, contents) {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, contents, 'utf8');
}

test('W79: builds multiple example projects concurrently while preserving deterministic result order', async () => {
  const packageRoot = await mkdtemp(join(tmpdir(), 'w79-example-parallel-'));
  const names = ['one', 'two', 'three', 'four'];
  try {
    for (const name of names) {
      await writeFixtureFile(packageRoot, `examples/${name}/package.json`, JSON.stringify({ name: `@ex/${name}` }));
      await writeFixtureFile(packageRoot, `examples/${name}/index.ts`, `export const v = ${JSON.stringify(name)};\n`);
    }
    let inFlight = 0;
    let maxInFlight = 0;
    const results = await buildExampleProjects({
      packageRoot,
      projects: names.map((name) => ({ name, entry: 'happier-dev' })),
      runBuild: async ({ projectRoot }) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 40));
        await writeFixtureFile(projectRoot, 'dist/index.js', 'export const ok = true;\n');
        inFlight -= 1;
        return { status: 0 };
      },
    });
    assert.ok(maxInFlight > 1, `expected parallel example builds (maxInFlight > 1), got ${maxInFlight}`);
    assert.deepEqual(results.map((r) => r.name), names);
  } finally {
    await rm(packageRoot, { recursive: true, force: true });
  }
});
