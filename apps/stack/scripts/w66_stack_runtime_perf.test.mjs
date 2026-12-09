import test from 'node:test';
import assert from 'node:assert/strict';

import {
  listPsPidsForEnvQueries,
  parsePsPidCommandOutputForNeedles,
  parsePsPidCommandOutputForNeedlesAndEnvBindingNames,
} from './utils/proc/ownership.mjs';
import { readProcessJobScopeWorkingSetKiB } from './utils/proc/admission_memory.mjs';

test('ownership.mjs precompiles needle RegExps once per query instead of once per process line', () => {
  const lines = [];
  for (let i = 0; i < 200; i += 1) {
    const pid = 10000 + i;
    const match = i % 50 === 0 ? 'HAPPIER_STACK_STACK=qa-alpha HAPPIER_STACK_ENV_FILE=/tmp/qa/env' : 'OTHER_VAR=1';
    lines.push(`${pid} node server.js ${match}`);
  }
  const psOutput = lines.join('\n');
  const OriginalRegExp = globalThis.RegExp;
  let regexpCtors = 0;
  globalThis.RegExp = new Proxy(OriginalRegExp, {
    construct(target, args, newTarget) {
      regexpCtors += 1;
      return Reflect.construct(target, args, newTarget);
    },
  });
  try {
    const matched1 = parsePsPidCommandOutputForNeedles(psOutput, ['HAPPIER_STACK_STACK=qa-alpha', 'HAPPIER_STACK_ENV_FILE=/tmp/qa/env']);
    const matched2 = parsePsPidCommandOutputForNeedlesAndEnvBindingNames(
      psOutput,
      ['HAPPIER_STACK_STACK=qa-alpha'],
      ['HAPPIER_STACK_ENV_FILE'],
    );
    assert.deepEqual(matched1, [10000, 10050, 10100, 10150]);
    assert.deepEqual(matched2, [10000, 10050, 10100, 10150]);
    assert.ok(regexpCtors <= 6, `expected <= 6 RegExp constructions, got ${regexpCtors}`);
  } finally {
    globalThis.RegExp = OriginalRegExp;
  }
});

test('ownership.mjs listPsPidsForEnvQueries scans Linux /proc once across multiple queries with concurrent reads', async () => {
  let readdirCalls = 0;
  let readEnvironCalls = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const fakePids = Array.from({ length: 12 }, (_, i) => String(20000 + i));
  const fakeEntries = fakePids.map((name) => ({ name, isDirectory: () => true }));
  const readdirImpl = async () => {
    readdirCalls += 1;
    return fakeEntries;
  };
  const readLinuxProcEnvironImpl = async (pid) => {
    readEnvironCalls += 1;
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 15));
    inFlight -= 1;
    if (pid === 20002) return 'HAPPIER_STACK_STACK=s1 HAPPIER_STACK_ENV_FILE=/a';
    if (pid === 20007) return 'HAPPIER_STACK_STACK=s2 HAPPIER_STACK_ENV_FILE=/b';
    return 'HOME=/root';
  };

  const results = await listPsPidsForEnvQueries(
    [
      { needles: ['HAPPIER_STACK_STACK=s1'], bindingNames: ['HAPPIER_STACK_ENV_FILE'] },
      { needles: ['HAPPIER_STACK_STACK=s2'], bindingNames: [] },
      { needles: ['HAPPIER_STACK_STACK=s3'], bindingNames: [] },
      { needles: ['HAPPIER_STACK_STACK=s4'], bindingNames: [] },
    ],
    {
      platform: 'linux',
      readdirImpl,
      readLinuxProcEnvironImpl,
    },
  );
  assert.deepEqual(results, [[20002], [20007], [], []]);
  assert.equal(readdirCalls, 1, `expected 1 /proc readdir call, got ${readdirCalls}`);
  assert.equal(readEnvironCalls, 12, `expected 12 environ reads, got ${readEnvironCalls}`);
  assert.ok(maxInFlight > 1, `expected concurrent environ reads (maxInFlight > 1), got ${maxInFlight}`);
});

test('admission_memory.mjs readProcessJobScopeWorkingSetKiB compiles 0 RegExps per call', () => {
  const uid = process.getuid();
  const jobScope = `/user.slice/user-${uid}.slice/user@${uid}.service/happier.slice/happier-jobs.slice/happier-jobs-999-test.scope`;
  const fakeRead = (path) => {
    const p = String(path);
    if (p === '/proc/self/cgroup') return '0::/user.slice/other.scope\n';
    if (p.endsWith('/cgroup')) return `0::${jobScope}\n`;
    return 'anon 1048576\nfile 2048\nshmem 524288\nkernel 262144\n';
  };
  const OriginalRegExp = globalThis.RegExp;
  let regexpCtors = 0;
  globalThis.RegExp = new Proxy(OriginalRegExp, {
    construct(target, args, newTarget) {
      regexpCtors += 1;
      return Reflect.construct(target, args, newTarget);
    },
  });
  try {
    for (let i = 0; i < 40; i += 1) {
      const kib = readProcessJobScopeWorkingSetKiB(12345, fakeRead);
      assert.equal(kib, Math.ceil((1048576 + 524288 + 262144) / 1024));
    }
    assert.equal(regexpCtors, 0, `expected 0 RegExp constructions, got ${regexpCtors}`);
  } finally {
    globalThis.RegExp = OriginalRegExp;
  }
});
