import { readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareHostedRelease } from '../pipeline/release/prepare-hosted-release.mjs';

const root = new URL('../../', import.meta.url).pathname;

test('nightly waits for standard dispatch and CI before touching a candidate', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-admission-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'gh');
  const log = join(dir, 'calls');
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, TEST_LOG: log };
  const request = { inputs: {}, repository: 'happier-dev/happier', environment: 'dev', scheduled: true };
  for (const [runs, expected] of [
    [[{ display_title: 'RELEASE — Publish (manual)' }], 'Nightly skipped because a release is in progress.'],
    [[{ display_title: 'RELEASE node (rel_fixture, npm-oidc)' }], 'Nightly is waiting for completed canonical dev CI.'],
  ]) {
    writeFileSync(log, '');
    writeFileSync(bin, `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
const route = process.argv.at(-1);
appendFileSync(process.env.TEST_LOG, route + '\\n');
if (route.includes('tests.yml')) console.log(JSON.stringify({ workflow_runs: [] }));
else console.log(JSON.stringify([{ workflow_runs: ${JSON.stringify(runs)} }]));
`, { mode: 0o755 });
    assert.equal((await prepareHostedRelease(request, { repoRoot: root, env })).skip, expected);
    const calls = readFileSync(log, 'utf8');
    assert.match(calls, /status=in_progress&event=workflow_dispatch/);
    assert.equal(calls.includes('tests.yml'), expected.includes('CI'));
  }
  writeFileSync(bin, '#!/bin/sh\nexit 91\n', { mode: 0o755 });
  await assert.rejects(prepareHostedRelease(request, { repoRoot: root, env }), { status: 91 });
});

test('credential-bearing signing tooling uses the repository frozen dependency lock', () => {
  const action=readFileSync(`${root}/.github/actions/install-signing-dependencies/action.yml`,'utf8');
  const installerPath=`${root}/scripts/pipeline/release/install-signing-dependencies.mjs`;
  const source=action+(existsSync(installerPath)?readFileSync(installerPath,'utf8'):'');
  assert.match(source,/--frozen-lockfile/);
  assert.doesNotMatch(source,/execFileSync\('npm'/);
});
