import { describe, expect, it, vi } from 'vitest';

import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { RuntimeAuthRecoveryScheduler } from '@/daemon/connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';

import { resolveInactiveConnectedServiceSessionContext } from './persistedState';

// The Home's answers are the external boundary.
const home = vi.hoisted(() => ({ session: vi.fn(), encryption: vi.fn(), replacements: vi.fn() }));
vi.mock('@/session/transport/http/sessionsHttp', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  fetchSessionByIdCompat: home.session,
}));
vi.mock('@/api/client/accountEncryptionCurrentness', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/client/accountEncryptionCurrentness')>(),
  fetchAccountEncryptionCurrentness: home.encryption,
  fetchAccountEncryptionCurrentnessFromServer: home.encryption,
}));
vi.mock('@/api/machine/fetchAccountMachineReplacements', () => ({ fetchAccountMachineReplacements: home.replacements }));

describe('a pool wait of an ended Session', () => {
  it.each([
    ['stayed here', {}, {}, 1],
    ['was archived', { archivedAt: 5 }, {}, 0],
    ['was handed to another computer', {}, { machineId: 'other-computer', host: 'other-host', homeDir: '/home/other' }, 0],
  ] as const)('looks at the pool at the reset only while the Session %s', async (_state, row, moved, expected) => {
    const serviceId = 'happier.agent.claude/claude-subscription';
    const connectedServices: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
      [serviceId]: { source: 'connected', selection: 'group', groupId: 'pool' } } };
    const { metadata } = createSessionMetadata({ flavor: 'claude', directory: '/project', machineId: 'this-computer', startedBy: 'daemon',
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} }, launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }) });
    home.encryption.mockResolvedValue({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    home.replacements.mockResolvedValue([]);
    home.session.mockResolvedValue({ id: 'ended', seq: 1, active: false, encryptionMode: 'plain', metadataVersion: 1, agentStateVersion: 0,
      agentState: null, dataEncryptionKey: null, archivedAt: null, ...row, metadata: JSON.stringify({ ...metadata, connectedServices, ...moved }) });
    const poolReads: string[] = [];
    const continued: string[] = [];
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => nowMs, jitterMs: () => 0,
      recover: async input => await handleConnectedServiceRuntimeAuthFailureForSession({ ...input, getChildren: () => [],
        resolveInactiveSession: async ({ sessionId }) => await resolveInactiveConnectedServiceSessionContext({ token: 'synthetic-owner',
          credentials: { token: 'synthetic-owner', encryption: null }, sessionId, currentMachineId: 'this-computer' }),
        switchCoordinator: { switchAfterClassifiedFailure: async ({ groupId }) => {
          poolReads.push(groupId);
          return { status: 'switched', activeProfileId: 'free', generation: 5, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa' };
        } },
        continueAfterRuntimeAuthSwitch: async ({ sessionId }) => { continued.push(sessionId); } }),
    });
    try {
      await scheduler.enqueueHandlerFailure({ reportId: 'runtime-auth-report:ended', sessionId: 'ended', switchesThisTurn: 0,
        classification: { kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account', serviceId, groupId: 'pool', profileId: null,
          resetsAtMs: 5_000, planType: null, rateLimits: null, source: 'provider_runtime_marker' },
        error: Object.assign(new Error('network unavailable'), { code: 'ECONNRESET' }) });
      nowMs = 6_000;
      await scheduler.wake({ sessionId: 'ended', reason: 'timer' });
      expect({ poolReads: poolReads.length, continued: continued.length }).toEqual({ poolReads: expected, continued: expected });
      expect(scheduler.readForSession('ended')).toHaveLength(expected);
    } finally { scheduler.dispose(); }
  });
});
