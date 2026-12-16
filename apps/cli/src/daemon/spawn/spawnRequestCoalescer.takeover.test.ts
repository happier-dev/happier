import { expect, it } from 'vitest';

import type { SpawnSessionOptions, SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { createDeferred } from '@/testkit/async/deferred';
import { computeDaemonSpawnRequestKey, createSpawnRequestCoalescer } from './spawnRequestCoalescer';

it('runs a fenced existing-session takeover separately from an overlapping ordinary resume', async () => {
  const coalescer = createSpawnRequestCoalescer();
  const base = { directory: '/tmp/project', existingSessionId: 'session' } satisfies SpawnSessionOptions;
  const admission = { mode: 'persisted', operationId: 'takeover', attemptId: 'attempt-1' } as const;
  const ordinary = computeDaemonSpawnRequestKey(base);
  const takeover = computeDaemonSpawnRequestKey({ ...base, persistedTakeoverAdmission: admission });
  const resumeWork = createDeferred<SpawnSessionResult>();
  const completed: string[] = [];
  const result = { type: 'success', sessionId: 'session' } as const;
  const resume = coalescer.run(ordinary, async () => {
    const resumed = await resumeWork.promise;
    completed.push('resume');
    return resumed;
  });
  const adopt = coalescer.run(takeover, async () => {
    completed.push('takeover');
    return result;
  });

  resumeWork.resolve(result);
  await expect(Promise.all([resume, adopt])).resolves.toEqual([result, result]);
  expect(completed).toEqual(['resume', 'takeover']);
  expect(computeDaemonSpawnRequestKey({ ...base, persistedTakeoverAdmission: { ...admission } })).toEqual(takeover);
  expect(computeDaemonSpawnRequestKey({
    ...base,
    persistedTakeoverAdmission: { ...admission, attemptId: 'attempt-2' },
  }).key).not.toBe(takeover.key);
});
