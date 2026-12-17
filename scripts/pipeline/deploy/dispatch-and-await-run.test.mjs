import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { createGitHubCommand, dispatchAndAwaitRun, HostedRunFailedError } from './dispatch-and-await-run.mjs';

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

test('the admitted hosted release retries one unacquired job and reads its exact second attempt', async (t) => {
  const repository = 'happier-dev/happier';
  const route = `repos/${repository}`;
  const run = `${route}/actions/runs/123`;
  const rerun = `${route}/actions/jobs/42/rerun`;
  const unacquired = {
    id: 42, run_id: 123, status: 'completed', conclusion: 'cancelled', runner_id: 0, steps: [],
    check_run_url: `https://api.github.com/${route}/check-runs/42`,
  };
  const caseFixtures = [
    { name: 'confirmed acquisition failure recovers', retried: true, success: true },
    { name: 'second attempt failure is terminal', retried: true },
    { name: 'a job that reached a runner is never retried', jobs: [{ ...unacquired, runner_id: 5 }] },
    { name: 'another failed job keeps the run terminal', jobs: [unacquired, { conclusion: 'failure' }] },
    { name: 'manual cancellation is terminal', annotations: [] },
    { name: 'a run already retried by a maintainer is terminal', runAttempt: 2 },
    { name: 'GitHub refuses the rerun and the original conclusion survives', denied: true, retried: true },
    { name: 'a caller without retry authority gets the original failure', allowRetry: false },
  ];
  for (const fixture of caseFixtures) await t.test(fixture.name, async (caseTest) => {
    const attempts = [];
    const effects = [];
    caseTest.mock.method(globalThis, 'fetch', async (url) => {
      assert.equal(String(url), `https://api.github.com/${route}/check-runs/42/annotations?per_page=100&page=1`);
      return Response.json(fixture.annotations ?? [
        { message: 'The job was not acquired by Runner of type hosted even after multiple attempts' },
      ]);
    });
    const command = async (args, body) => {
      if (body) {
        assert.ok(args.includes(`${route}/actions/workflows/release.yml/dispatches`));
        return JSON.stringify({ workflow_run_id: 123 });
      }
      if (args.includes(`${run}/attempts/1/jobs?per_page=100`)) return JSON.stringify([{ jobs: fixture.jobs ?? [unacquired] }]);
      if (args.includes(rerun)) {
        effects.push(rerun);
        assert.ok(args.includes('POST'));
        if (fixture.denied) throw new Error('HTTP 403');
        return '';
      }
      const exactRetry = args.includes(`${run}/attempts/2`);
      assert.ok(exactRetry || args.includes(run));
      attempts.push(exactRetry ? 2 : 1);
      return JSON.stringify({
        status: 'completed', run_attempt: exactRetry ? 2 : fixture.runAttempt ?? 1,
        conclusion: exactRetry && fixture.success ? 'success' : 'cancelled',
      });
    };
    const outcome = dispatchAndAwaitRun('release.yml', {}, {
      repository, ref: 'v0.3', command, retryRunnerAcquisition: fixture.allowRetry ?? true,
    });
    if (fixture.success) assert.equal((await outcome).conclusion, 'success');
    else await assert.rejects(outcome, (error) => error instanceof HostedRunFailedError && error.conclusion === 'cancelled');
    assert.deepEqual(effects, fixture.retried ? [rerun] : []);
    assert.deepEqual(attempts, fixture.retried && !fixture.denied ? [1, 2] : [1]);
  });
});
