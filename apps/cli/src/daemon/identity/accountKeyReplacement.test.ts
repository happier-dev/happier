import { expect, it, vi } from 'vitest';
import { requestDaemonSelfRestartWithLockHandoff } from '../lifecycle/requestDaemonSelfRestartWithLockHandoff';
import type { RequestDaemonSelfRestartResult } from '../lifecycle/requestDaemonSelfRestart';
import { createAccountKeyReplacement } from './accountKeyReplacement';

it.each([
  { case: 'the fresh daemon took over', restart: async (): Promise<RequestDaemonSelfRestartResult> => ({ status: 'exited' }), leaves: true },
  { case: 'no fresh daemon came up', restart: async (): Promise<RequestDaemonSelfRestartResult> => ({ status: 'replacement_not_confirmed' }), leaves: false },
  { case: 'the handover failed', restart: async (): Promise<RequestDaemonSelfRestartResult> => { throw new Error('handover failed'); }, leaves: false },
])('leaves Session starts to a fresh daemon only while one is on its way: $case', async ({ restart, leaves }) => {
  const replacement = createAccountKeyReplacement(() => undefined);
  replacement.onReceived();
  expect(replacement.isReceived()).toBe(true);
  await replacement.restart(() => requestDaemonSelfRestartWithLockHandoff({
    getCurrentDaemonLockHandle: () => null, setCurrentDaemonLockHandle: () => {}, releaseDaemonLock: async () => {},
    quiesceBeforeLockRelease: async () => ({ resume: () => {} }), acquireDaemonLock: async () => 'lock', requestShutdown: () => {},
    requestSelfRestart: restart, selfRestartParams: {} as never,
  })).catch(() => undefined);
  expect(replacement.isReceived(), 'this daemon starts its Account\'s Sessions again').toBe(leaves);
});

it('asks for the replacement when the key arrives and again after a Session start, never before', () => {
  const replace = vi.fn(async () => {});
  const replacement = createAccountKeyReplacement(replace);
  replacement.follow();
  expect(replace).not.toHaveBeenCalled();
  replacement.onReceived();
  replacement.follow();
  expect(replace).toHaveBeenCalledTimes(2);
});
