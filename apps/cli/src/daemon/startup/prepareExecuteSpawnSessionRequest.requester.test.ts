import { describe, expect, it, vi } from 'vitest';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { executeSpawnSessionRequest } from './executeSpawnSessionRequest';

describe('spawn requester admission currentness', () => {
  it('refuses expired requester admission before resolving Account or Agent inputs', async () => {
    expect(await executeSpawnSessionRequest({
      options: { directory: '/repo',
        requesterWorkAttributionV1: { serverId: 'home', accountId: 'alice', machineId: 'machine', installationId: 'installation' },
        verifyRequesterMachineAdmissionCurrent: async () => false,
      },
      credentials: { token: 'owner-token', encryption: null },
      api: {},
      connectedServicesMaterializationBaseDir: '/tmp/connected-services',
      connectedServiceRefreshCoordinator: null,
      connectedServiceQuotasCoordinator: null,
      connectedServiceRuntimeRegistry: { registerTarget: vi.fn() },
      trackedSessionsByKey: new Map(),
      spawnAwaiterByKey: new Map(),
      spawnResultResolverByKey: new Map(),
      spawnWebhookTimeoutByKey: new Map(),
      resolveCanonicalTrackedSessionId: vi.fn(() => 'never'),
      onChildExited: vi.fn(),
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      processEnv: {},
    } as never)).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE,
      errorDetail: { code: 'requester_machine_admission_unavailable' } });
  });
});
