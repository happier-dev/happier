import { describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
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

  it('projects a temporary requester Home refusal instead of leaking it as spawn_failed', async () => {
    const bootstrap = {} as never;
    const result = await executeSpawnSessionRequest({
      options: { directory: '/repo', requesterSessionBootstrap: bootstrap },
      requesterSessionRuntimeContext: {
        bootstrap,
        isCurrent: async () => {
          throw new PluginError({ code: 'project_requester_home_unavailable', retryable: true,
            message: 'Requester Home is temporarily unavailable. Retry when it is available.',
            failureCause: { phase: 'requester.home_read', errorClass: 'Error',
              errorCode: 'rate_limit', httpStatus: 429, nativeErrorReason: 'rate_limit' } });
        },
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
    } as never);

    expect(result).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'Requester Home is temporarily unavailable. Retry when it is available.',
      errorDetail: { code: 'project_requester_home_unavailable',
        failureCause: { retryable: true, httpStatus: 429, actionCause: { httpStatus: 429, errorCode: 'rate_limit' } } } });
  });
});
