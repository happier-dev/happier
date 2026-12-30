import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createRequesterHealthCheckSchedule } from './requesterHealthChecks';

// The signed call leaves this process for Home; only its answer is supplied here.
const home = vi.hoisted(() => ({ dispatch: vi.fn() }));
vi.mock('@/api/externalActionExecutionAuthorization', () => ({ dispatchOriginalAccountAction: home.dispatch }));

const checks = (revision = 1) => new Map([['trigger', revision]]);
const due = (nextEligibleAt: number | null) => ({ ok: true, result: { nextEligibleAt } });

function schedule() {
  const release = vi.fn(async () => {});
  const acquire = vi.fn<Parameters<typeof createRequesterHealthCheckSchedule>[0]['acquire']>(async (_scopeId, accountId) =>
    ({ credentials: { token: `sign-in-${accountId}`, encryption: null }, release }));
  const errors: unknown[] = [];
  const withdraw = vi.fn();
  const owner = createRequesterHealthCheckSchedule({ machineId: 'machine', serverIdentityId: 'srv_home',
    serverHttpBaseUrl: 'http://home.test', acquire, withdraw, onError: error => errors.push(error) });
  return { owner, acquire, release, errors, withdraw };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000 });
  home.dispatch.mockReset();
});
afterEach(() => { vi.useRealTimers(); });

it('runs one pass as the owner of the checks and the next one at the returned time', async () => {
  home.dispatch.mockResolvedValueOnce(due(61_000)).mockResolvedValue(due(null));
  const f = schedule();
  f.owner.update('guest', checks());
  await vi.advanceTimersByTimeAsync(0);
  expect(home.dispatch).toHaveBeenCalledTimes(1);
  expect(home.dispatch.mock.lastCall![0]).toMatchObject({ credentials: { token: 'sign-in-guest' },
    target: { kind: 'machine', machineId: 'machine' }, serverIdentityId: 'srv_home', authority: 'account_automation' });
  // A reconnect that reads the same saved checks does not ask again before they are due.
  f.owner.update('guest', checks());
  await vi.advanceTimersByTimeAsync(59_000);
  expect(home.dispatch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(home.dispatch).toHaveBeenCalledTimes(2);
  expect(f.release).toHaveBeenCalledTimes(2);
  f.owner.dispose();
});

it('asks again at once after the saved checks changed', async () => {
  home.dispatch.mockResolvedValue(due(61_000));
  const f = schedule();
  f.owner.update('guest', checks());
  await vi.advanceTimersByTimeAsync(0);
  f.owner.update('guest', checks(2));
  await vi.advanceTimersByTimeAsync(0);
  expect(home.dispatch).toHaveBeenCalledTimes(2);
  f.owner.dispose();
});

it('names the changed deployments to the next pass, also after a running or refused one, and keeps the last results', async () => {
  const running = Promise.withResolvers<unknown>();
  home.dispatch.mockResolvedValueOnce(due(61_000)).mockReturnValueOnce(running.promise)
    .mockResolvedValueOnce({ ok: false, errorCode: 'temporarily_unavailable', error: 'temporarily_unavailable' }).mockResolvedValue(due(61_000));
  const f = schedule();
  const inputs = () => home.dispatch.mock.calls.map(([request]) => request.input.input);
  const deployed = (deploymentId: string) => [{ environmentId: 'production', deploymentId }];
  f.owner.update('guest', checks());
  await vi.advanceTimersByTimeAsync(0);
  f.owner.update('guest', checks(), deployed('first'));
  await vi.advanceTimersByTimeAsync(0);
  f.owner.update('guest', checks(), deployed('second'));
  f.owner.update('guest', checks(), deployed('second'));
  running.resolve(due(61_000));
  await vi.advanceTimersByTimeAsync(0);
  expect(inputs()).toEqual([{}, { deployments: deployed('first') }, { deployments: deployed('second') }]);
  await vi.advanceTimersByTimeAsync(40_000);
  expect(inputs().slice(3)).toEqual([{ deployments: deployed('second') }]);
  expect(f.withdraw).not.toHaveBeenCalled();
  f.owner.dispose();
});

it('sends nothing without the kept sign-in and asks again on the next read', async () => {
  home.dispatch.mockResolvedValue(due(null));
  const f = schedule();
  f.acquire.mockResolvedValueOnce(null);
  f.owner.update('guest', checks());
  await vi.advanceTimersByTimeAsync(600_000);
  expect(home.dispatch).not.toHaveBeenCalled();
  f.owner.update('guest', checks());
  await vi.advanceTimersByTimeAsync(0);
  expect(home.dispatch).toHaveBeenCalledTimes(1);
  f.owner.dispose();
});

it('uses the sign-in of another saved check when the first one ended', async () => {
  home.dispatch.mockResolvedValue(due(61_000));
  const f = schedule();
  f.acquire.mockResolvedValueOnce(null);
  f.owner.update('guest', new Map([['ended', 1], ['kept', 1]]));
  await vi.advanceTimersByTimeAsync(0);
  expect(f.acquire.mock.calls.map(([scopeId]) => scopeId)).toEqual(['ended', 'kept']);
  expect(home.dispatch).toHaveBeenCalledTimes(1);
  f.owner.dispose();
});

it.each(['removed', 'changed'] as const)('withdraws the last results when the checks are %s, again after a pass that was still running', async end => {
  const pass = Promise.withResolvers<ReturnType<typeof due>>();
  home.dispatch.mockResolvedValueOnce(due(61_000)).mockReturnValueOnce(pass.promise).mockResolvedValue(due(null));
  const f = schedule();
  f.owner.update('guest', checks());
  await vi.advanceTimersByTimeAsync(60_000);
  expect(home.dispatch).toHaveBeenCalledTimes(2);
  expect(f.withdraw).not.toHaveBeenCalled();
  f.owner.update('guest', end === 'removed' ? new Map() : checks(2));
  expect(f.withdraw.mock.calls).toEqual([['guest']]);
  pass.resolve(due(121_000));
  await vi.advanceTimersByTimeAsync(0);
  expect(f.withdraw.mock.calls).toEqual([['guest'], ['guest']]);
  expect(home.dispatch).toHaveBeenCalledTimes(end === 'removed' ? 2 : 3);
  f.owner.dispose();
});

it('withdraws the last results without a kept sign-in, not after a refused pass', async () => {
  home.dispatch.mockResolvedValue({ ok: false, errorCode: 'machine_offline', error: 'machine_offline' });
  const f = schedule();
  f.owner.update('guest', checks());
  await vi.advanceTimersByTimeAsync(0);
  expect(f.errors).toHaveLength(1);
  expect(f.withdraw).not.toHaveBeenCalled();
  f.acquire.mockResolvedValue(null);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(f.withdraw.mock.calls).toEqual([['guest']]);
  f.owner.dispose();
});

it('keeps the returned time when giving the sign-in back fails', async () => {
  home.dispatch.mockResolvedValue(due(61_000));
  const f = schedule();
  const failure = new Error('release failed');
  f.release.mockRejectedValueOnce(failure);
  f.owner.update('guest', checks());
  await vi.advanceTimersByTimeAsync(59_000);
  expect(f.errors).toEqual([failure]);
  expect(home.dispatch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(home.dispatch).toHaveBeenCalledTimes(2);
  f.owner.dispose();
});

it('reports a refused pass, releases the sign-in and tries again later', async () => {
  home.dispatch.mockResolvedValueOnce({ ok: false, errorCode: 'machine_offline', error: 'machine_offline' })
    .mockResolvedValue(due(null));
  const f = schedule();
  f.owner.update('guest', checks());
  await vi.advanceTimersByTimeAsync(0);
  expect(f.errors).toMatchObject([{ errorCode: 'machine_offline' }]);
  expect(f.release).toHaveBeenCalledTimes(1);
  expect(home.dispatch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(home.dispatch).toHaveBeenCalledTimes(2);
  f.owner.dispose();
});

it.each(['removed', 'disposed'] as const)('stops when the last saved check is %s', async end => {
  home.dispatch.mockResolvedValue(due(61_000));
  const f = schedule();
  f.owner.update('guest', checks());
  await vi.advanceTimersByTimeAsync(0);
  if (end === 'removed') f.owner.update('guest', new Map());
  else f.owner.dispose();
  const reconnected = schedule();
  reconnected.owner.update('guest', new Map());
  await vi.advanceTimersByTimeAsync(600_000);
  expect(home.dispatch).toHaveBeenCalledTimes(1);
  expect(f.withdraw.mock.calls).toEqual([['guest']]);
  f.owner.dispose();
  reconnected.owner.dispose();
});
