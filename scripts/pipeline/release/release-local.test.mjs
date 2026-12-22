import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { planGraph } from './release-graph.mjs';
import { runRelease } from './release-runner.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const sha = 'a'.repeat(40);
const repository = 'happier-dev/happier';

test('local alpha checks exact manual CI before touching native build tools', { skip: process.platform === 'win32' }, (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'happier-alpha-admission-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const bin = join(temp, 'bin');
  mkdirSync(bin);
  for (const [command, body] of Object.entries({
    git: `
      const args = process.argv.slice(2);
      if (args[0] === '--no-optional-locks' && args[1] === 'status') {
        if (process.env.FIXTURE_DIRTY === '1') console.log(' M scripts/pipeline/run.mjs');
        process.exit(0);
      }
      if (args[0] === 'rev-parse') console.log(args[1] === 'HEAD' ? '${sha}' : 'true');
      else if (args[0] === 'ls-remote' && args[2] === 'refs/heads/v0.3') console.log('${sha}\\trefs/heads/v0.3');
      else process.exit(3);
    `,
    gh: `
      const args = process.argv.slice(2);
      if (args[0] === 'run' && args[1] === 'download' && process.env.FIXTURE_CI_SHA === '${sha}') {
        const out = require('node:path').join(args[args.indexOf('--dir') + 1], 'ci-summary.json');
        require('node:fs').writeFileSync(out, JSON.stringify({
          schemaVersion: 1, runId: '42', sourceSha: '${sha}', failures: [],
          lanes: [{id:'release-contracts', result:'success', outputs:{
            source_suite:'release-contracts', source_profile:'stable', source_policy:'production', source_sha:'${sha}',
          }}, ...[
            'gate-prepare', 'gate-source-policy', 'gate-compiler', 'gate-build-artifacts',
            'gate-protocol', 'gate-ui-smoke', 'e2e-core',
          ].map(id => ({ id, result: 'success', outputs: {} }))],
        }));
        process.exit(0);
      }
      if (!process.argv.at(-1).endsWith('/actions/runs/42')) process.exit(3);
      console.log(JSON.stringify({id:42, head_sha:process.env.FIXTURE_CI_SHA, head_branch:'v0.3',
        head_repository:{full_name:'${repository}'}, path:'.github/workflows/tests.yml',
        event:'workflow_dispatch', status:'completed', conclusion:'success'}));
    `,
  })) {
    writeFileSync(join(bin, command), `#!${process.execPath}\n${body}`, { mode: 0o700 });
  }
  const run = (channel, { dirty = false, ciSha = 'b'.repeat(40) } = {}) => spawnSync(process.execPath, [
    'scripts/pipeline/run.mjs', 'release', '--run', 'local', '--dry-run', '--channel', channel,
    '--source-sha', sha, '--ci-run-id', '42', '--products', 'ios,desktop',
  ], {
    cwd: root,
    env: {
      ...process.env, FIXTURE_DIRTY: dirty ? '1' : '0', FIXTURE_CI_SHA: ciSha,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
    },
    encoding: 'utf8',
  });
  const result = run('alpha');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /not a successful canonical workflow_dispatch CI/);
  const dev = run('dev');
  assert.equal(dev.status, 1);
  assert.match(dev.stderr, /v0\.3 local release requires --channel alpha/);
  const dirty = run('alpha', { dirty: true });
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /worktree is dirty/);
  if (process.platform !== 'darwin') {
    const admitted = run('alpha', { ciSha: sha });
    assert.match(admitted.stdout, /admitted alpha [a-f0-9]{40} with CI 42/, admitted.stderr);
    assert.match(admitted.stderr, /local iOS and desktop builds require macOS/);
  }
});

test('Apple rehearsal selects only Darwin build nodes through the shared release graph', async () => {
  for (const product of ['ios', 'desktop']) {
    const input = { product, environment: 'alpha', selected: true, rehearsal: true, run: 'local' };
    assert.deepEqual(planGraph(input).map(({ id, placement }) => [id, placement]), [[`${product}:build`, 'darwin']]);
    const result = { sourceSha: sha, version: '0.3.0' };
    const observed = await runRelease({ ...input, ...result }, {
      execute: async () => result,
    });
    assert.deepEqual(observed, { [`${product}:build`]: result });
    assert.deepEqual(planGraph({ ...input, run: 'hosted' }), []);
    assert.deepEqual(planGraph({ ...input, rehearsal: false }), []);
  }
});
