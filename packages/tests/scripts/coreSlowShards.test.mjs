import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const vitest = join(packageRoot, 'node_modules/vitest/vitest.mjs');
const config = join(packageRoot, 'vitest.core.slow.config.ts');

test('core slow CI spreads long journeys and assigns all collected journeys once', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-core-shards-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'suites/core-e2e'), { recursive: true });

  const spec = (name) => `suites/core-e2e/${name}.slow.e2e.test.ts`;
  const heavy = [spec('heavyA'), spec('heavyC')];
  const light = [spec('lightA'), spec('lightB')];
  const untimed = spec('untimed');
  const excluded = spec('extendedDb');
  const expected = [...heavy, ...light, untimed];
  await Promise.all([...expected, excluded].map(file => writeFile(join(root, file), '')));
  await writeFile(join(root, 'vitest.core.slow-durations.json'), JSON.stringify({
    version: 1,
    seconds: { [heavy[0]]: 90, [heavy[1]]: 80, [light[0]]: 5, [light[1]]: 5, [excluded]: 120 },
  }));

  async function listShard(index) {
    const list = join(root, `shard-${index}.json`);
    await execFileAsync(process.execPath, [
      vitest, 'list', '--config', config, '--root', root, '--filesOnly', '--json', list,
      `--shard=${index}/2`, `--exclude=${excluded}`,
    ], { cwd: packageRoot });
    return JSON.parse(await readFile(list, 'utf8'))
      .map(({ file }) => relative(root, file).split(sep).join('/'));
  }

  const shards = await Promise.all([listShard(1), listShard(2)]);
  assert.deepEqual(shards.flat().sort(), expected.sort(), 'include untimed journeys and honor Vitest exclusions');
  assert.deepEqual(shards.map(files => files.filter(file => heavy.includes(file)).length), [1, 1],
    'spread both measured long journeys across different shards');
});
