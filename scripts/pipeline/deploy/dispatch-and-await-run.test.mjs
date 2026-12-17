import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { createGitHubCommand } from './dispatch-and-await-run.mjs';

test('hosted run discovery reads a paginated GitHub response larger than one MiB', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-gh-page-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rows = Array.from({ length: 1_000 }, (_, i) => ({ id: i + 1, description: 'x'.repeat(1_100) }));
  const pages = Array.from({ length: 10 }, (_, i) => ({ workflow_runs: rows.slice(i * 100, (i + 1) * 100) }));
  const response = join(dir, 'response.json');
  await writeFile(response, JSON.stringify(pages));
  await writeFile(join(dir, 'gh'), '#!/bin/sh\ncat "$GH_TEST_RESPONSE"\n', { mode: 0o700 });
  const gh = createGitHubCommand({ ...process.env, PATH: dir + delimiter + process.env.PATH, GH_TEST_RESPONSE: response });

  const result = JSON.parse(await gh(['api', '--paginate', '--slurp', 'repos/example/repository/actions/workflows/release.yml/runs']));
  assert.equal(result.flatMap((page) => page.workflow_runs).at(-1).id, 1_000);
});
