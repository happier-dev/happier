import { describe, expect, it } from 'vitest';

import type { Credentials } from '@/persistence';
import { confirmSessionIdleForStop } from './confirmSessionIdleForStop';

const credentials = { token: 'token' } as unknown as Credentials;

function idleRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 's1',
    active: true,
    archivedAt: null,
    encryptionMode: 'plain',
    latestTurnStatus: 'completed',
    pendingPermissionRequestCount: 0,
    pendingUserActionRequestCount: 0,
    pendingCount: 0,
    agentState: JSON.stringify({ requests: {} }),
    ...overrides,
  };
}

async function confirm(row: Record<string, unknown> | null) {
  return await confirmSessionIdleForStop({
    credentials,
    sessionId: 's1',
    fetchSessionById: async () => row as never,
  });
}

describe('confirmSessionIdleForStop', () => {
  it('confirms an active, unarchived session with a settled turn and nothing pending', async () => {
    expect(await confirm(idleRow())).toBe(true);
  });

  it('refuses while a turn is in progress', async () => {
    expect(await confirm(idleRow({ latestTurnStatus: 'in_progress' }))).toBe(false);
  });

  it('refuses while queued user input or a pending request is waiting', async () => {
    expect(await confirm(idleRow({ pendingCount: 2 }))).toBe(false);
    expect(await confirm(idleRow({ pendingPermissionRequestCount: 1 }))).toBe(false);
  });

  it('refuses while a local user controls the session or the agent state has pending requests', async () => {
    expect(await confirm(idleRow({ agentState: JSON.stringify({ controlledByUser: true }) }))).toBe(false);
    expect(await confirm(idleRow({ agentState: JSON.stringify({ requests: { r1: {} } }) }))).toBe(false);
  });

  it('refuses while a usage-limit recovery is pending, because Stop would cancel the automatic resume', async () => {
    const recovery = (status: string) => JSON.stringify({
      sessionUsageLimitRecoveryV1: {
        v: 1, status, issueFingerprint: 'f', armedAtMs: 1, resetAtMs: null, nextCheckAtMs: null,
        attemptCount: 0, maxAttempts: 3, lastProbeError: null, selectedAuth: { kind: 'default' },
      },
    });
    for (const status of ['armed', 'waiting', 'checking', 'paused']) {
      expect(await confirm(idleRow({ metadata: recovery(status) }))).toBe(false);
    }
    expect(await confirm(idleRow({ metadata: recovery('cancelled') }))).toBe(true);
    expect(await confirm(idleRow({ metadata: JSON.stringify({ path: '/x' }) }))).toBe(true);
  });

  it('refuses while the daemon holds another automatic recovery for the session, including one that starts during the read', async () => {
    expect(await confirmSessionIdleForStop({
      credentials,
      sessionId: 's1',
      fetchSessionById: async () => idleRow() as never,
      hasPendingDaemonRecovery: () => true,
    })).toBe(false);
    let recoveryPending = false;
    expect(await confirmSessionIdleForStop({
      credentials,
      sessionId: 's1',
      fetchSessionById: async () => {
        recoveryPending = true;
        return idleRow() as never;
      },
      hasPendingDaemonRecovery: () => recoveryPending,
    })).toBe(false);
  });

  it('refuses agent state it cannot read', async () => {
    expect(await confirm(idleRow({ agentState: '{' }))).toBe(false);
    expect(await confirm(idleRow({ agentState: '"text"' }))).toBe(false);
    // A well-formed object with a malformed `requests` field must not collapse to zero pending.
    expect(await confirm(idleRow({ agentState: JSON.stringify({ requests: 'pending' }) }))).toBe(false);
    expect(await confirm(idleRow({ agentState: JSON.stringify({ requests: [{}] }) }))).toBe(false);
    expect(await confirm(idleRow({ agentState: JSON.stringify({ controlledByUser: 'yes' }) }))).toBe(false);
    expect(await confirm(idleRow({ agentState: JSON.stringify({}) }))).toBe(true);
  });

  it('refuses archived, inactive, missing or unreadable sessions', async () => {
    expect(await confirm(idleRow({ archivedAt: 1 }))).toBe(false);
    expect(await confirm(idleRow({ active: false }))).toBe(false);
    expect(await confirm(null)).toBe(false);
    expect(await confirm(idleRow({ latestTurnStatus: undefined }))).toBe(false);
  });
});
