import assert from 'node:assert/strict';
import test from 'node:test';

test('dispatch acknowledges the exact run before waiting and uses its terminal conclusion', async () => {
  const { dispatchAndAwaitRun } = await import('./dispatch-and-await-run.mjs');
  const calls = [];
  let finish;
  const watch = new Promise((resolve) => { finish = resolve; });
  let started;
  const running = new Promise((resolve) => { started = resolve; });
  const result = dispatchAndAwaitRun('release.yml', { nodes: 'npm:publish' }, {
    repository: 'happier-dev/happier',
    ref: 'dev',
    command: async (args, input) => {
      calls.push(args);
      if (input) {
        assert.deepEqual(JSON.parse(input), {
          ref: 'dev', return_run_details: true, inputs: { nodes: 'npm:publish' },
        });
        return '{"workflow_run_id":123}';
      }
      if (args[0] === 'run') return watch;
      return JSON.stringify({ status: calls.length > 3 ? 'completed' : 'in_progress', conclusion: 'success' });
    },
    onRun(run) {
      started(run);
    },
  });
  assert.equal((await running).id, 123);
  finish('');
  assert.equal((await result).conclusion, 'success');
  assert.match(calls[0].join(' '), /release\.yml\/dispatches/);
  assert.match(calls.at(-1)[1], /actions\/runs\/123$/);
});

test('dev npm can return its exact dispatch identity and later reattach without dispatching', async () => {
  const { dispatchAndAwaitRun, awaitHostedRun } = await import('./dispatch-and-await-run.mjs');
  const repository = 'happier-dev/happier';
  const calls = [];
  const command = async (args) => {
    calls.push(args);
    return args.includes('POST') ? '{"workflow_run_id":123}' : '{"status":"completed","conclusion":"success"}';
  };
  const detached = await dispatchAndAwaitRun('release.yml', { nodes: 'npm:publish' }, {
    repository, ref: 'dev', command, detach: true,
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(detached, { id: 123, url: `https://github.com/${repository}/actions/runs/123` });
  const result = await awaitHostedRun(detached, { repository, command });
  assert.equal(result.conclusion, 'success');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], ['api', `repos/${repository}/actions/runs/123`, '--include']);
});

test('watching leaves room in the API budget and pauses before restarting a dropped watch', async (t) => {
  const { awaitHostedRun } = await import('./dispatch-and-await-run.mjs');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const result = awaitHostedRun({ id: 123, url: 'https://example.test/123' }, {
    repository: 'happier-dev/happier',
    command: async (args) => {
      calls.push(args);
      if (args[0] === 'run') return '';
      return JSON.stringify({ status: calls.length > 3 ? 'completed' : 'queued', conclusion: 'success' });
    },
  });
  await new Promise(setImmediate);
  assert.deepEqual(calls[1].slice(-2), ['--interval', '30']);
  assert.equal(calls.filter(([command]) => command === 'run').length, 1);
  t.mock.timers.tick(2_000);
  await new Promise(setImmediate);
  t.mock.timers.tick(2_000);
  assert.equal((await result).conclusion, 'success');
});

test('a secondary rate limit is retried and an authorization refusal is surfaced', async (t) => {
  const { awaitHostedRun } = await import('./dispatch-and-await-run.mjs');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const run = { id: 123, url: 'https://example.test/123' };
  let reads = 0;
  const result = awaitHostedRun(run, {
    repository: 'happier-dev/happier',
    command: async () => {
      if (++reads === 1) throw Object.assign(new Error('gh failed'), { stderr: 'gh: You have exceeded a secondary rate limit (HTTP 403)' });
      return '{"status":"completed","conclusion":"success"}';
    },
  });
  result.catch(() => {});
  await new Promise(setImmediate);
  assert.equal(reads, 1);
  t.mock.timers.tick(60_000);
  assert.equal((await result).conclusion, 'success');
  const denied = Object.assign(new Error('gh failed'), { stderr: 'gh: Resource not accessible by integration (HTTP 403)' });
  await assert.rejects(awaitHostedRun(run, { repository: 'happier-dev/happier', command: async () => { throw denied; } }), denied);
});

test('run lookups retry primary rate limits at the advertised reset or Retry-After', async (t) => {
  const { awaitHostedRun } = await import('./dispatch-and-await-run.mjs');
  const now = 1_800_000_000;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: now * 1_000 });
  const errors = [
    { stderr: 'gh: API rate limit exceeded (HTTP 403)',
      stdout: `HTTP/2.0 403 Forbidden\r\nX-Ratelimit-Remaining: 0\r\nX-Ratelimit-Reset: ${now + 5}\r\n\r\n` },
    { stderr: 'gh: HTTP 429',
      stdout: 'HTTP/2.0 429 Too Many Requests\r\nRetry-After: 3\r\n\r\n' },
  ];
  const run = { id: 123, url: 'https://example.test/123' };
  const path = 'repos/happier-dev/happier/actions/runs/123';
  const calls = [];
  const result = awaitHostedRun(run, {
    repository: 'happier-dev/happier',
    command: async (args) => {
      calls.push(args);
      const error = errors.shift();
      if (error) throw Object.assign(new Error('gh failed'), error);
      return 'HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n{"status":"completed","conclusion":"success"}';
    },
  });
  let failure;
  result.catch((error) => { failure = error; });
  await new Promise(setImmediate);
  assert.ifError(failure);
  t.mock.timers.tick(4_999);
  await new Promise(setImmediate);
  assert.deepEqual(calls, [['api', path, '--include']]);
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(2_999);
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  assert.deepEqual(await result, { ...run, conclusion: 'success' });
  assert.equal(calls.length, 3);
});

test('a long wait reads the accepted run with current credentials at each poll', async (t) => {
  const { awaitHostedRun } = await import('./dispatch-and-await-run.mjs');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const keys = [];
  const result = awaitHostedRun({ id: 123, url: 'https://example.test/123' }, {
    repository: 'happier-dev/happier',
    resolveCommand: async () => {
      const current = keys.length + 1;
      return async (args) => {
        assert.equal(args[0], 'api');
        keys.push(current);
        return JSON.stringify({ status: current === 1 ? 'queued' : 'completed', conclusion: 'success' });
      };
    },
  });
  result.catch(() => {});
  await new Promise(setImmediate);
  assert.deepEqual(keys, [1]);
  t.mock.timers.tick(9_999);
  await new Promise(setImmediate);
  assert.deepEqual(keys, [1]);
  t.mock.timers.tick(1);
  assert.equal((await result).conclusion, 'success');
  assert.deepEqual(keys, [1, 2]);
});

test('a newly dispatched run can become readable after a 404 and survive a 500 after watch', async (t) => {
  const { dispatchAndAwaitRun } = await import('./dispatch-and-await-run.mjs');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const lookups = [404, 'in_progress', 500, 'in_progress', 'completed'];
  const pending = dispatchAndAwaitRun('deploy.yml', {}, {
    repository: 'happier-dev/happier',
    ref: 'deploy/production/server',
    command: async (args) => {
      calls.push(args);
      if (args.includes('POST')) return '{"workflow_run_id":123}';
      if (args[0] === 'run') return '';
      const status = lookups.shift();
      if (typeof status === 'number') throw Object.assign(new Error('gh failed'), { stderr: `HTTP ${status}` });
      return JSON.stringify({ status, conclusion: 'success' });
    },
  });
  pending.catch(() => {});
  for (const watchCount of [0, 1, 1, 2]) {
    await new Promise(setImmediate);
    assert.equal(calls.filter(([command]) => command === 'run').length, watchCount);
    t.mock.timers.tick(2_000);
  }
  assert.equal((await pending).conclusion, 'success');
  assert.equal(lookups.length, 0);
});

test('hosted dispatch surfaces failures and requires a returned run identity', async () => {
  const { dispatchAndAwaitRun, HostedRunFailedError } = await import('./dispatch-and-await-run.mjs');
  const repository = 'happier-dev/happier';
  const ref = 'deploy/production/server';
  const unauthorized = Object.assign(new Error('gh failed'), { stderr: 'HTTP 401' });
  await assert.rejects(dispatchAndAwaitRun('deploy.yml', {}, {
    repository, ref, command: async () => { throw unauthorized; },
  }), unauthorized);
  await assert.rejects(dispatchAndAwaitRun('deploy.yml', {}, {
    repository, ref, command: async () => '{}',
  }), /did not return a workflow run ID/u);

  for (const conclusion of ['failure', 'cancelled']) {
    await assert.rejects(dispatchAndAwaitRun('deploy.yml', {}, {
      repository, ref,
      command: async (args) => args.includes('POST') ? '{"workflow_run_id":123}'
        : JSON.stringify({ status: 'completed', conclusion }),
    }), (error) => error instanceof HostedRunFailedError && error.conclusion === conclusion);
  }
  await assert.rejects(dispatchAndAwaitRun('deploy.yml', {}, {
    repository, ref,
    command: async (args) => {
      if (args.includes('POST')) return '{"workflow_run_id":123}';
      assert.deepEqual(args, ['api', `repos/${repository}/actions/runs/123`, '--include']);
      throw unauthorized;
    },
  }), unauthorized);
});
