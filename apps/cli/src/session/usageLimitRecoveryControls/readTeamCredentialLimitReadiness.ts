import type { TeamCredentialQuotaReadResult } from '@happier-dev/protocol/providers/brokerRouteGrantV1';

import type { StoredCredentials } from '@/persistence';
import { deriveUsageLimitRecoveryTiming } from './deriveUsageLimitRecoveryTiming';
import type { SessionUsageLimitRecoveryReadinessProbeResult } from './sessionUsageLimitRecoveryControlTypes';

type QuotaTarget = Readonly<{ credentials: StoredCredentials; machineId: string; resourceId: string; sessionId: string }>;

async function readQuota({ credentials, machineId, resourceId, sessionId }: QuotaTarget): Promise<TeamCredentialQuotaReadResult> {
  const [{ callExactMachineRpc }, { RPC_METHODS }, { TeamCredentialQuotaReadResultSchema }] = await Promise.all([
    import('@/session/transport/rpc/machineRpc'),
    import('@happier-dev/protocol/rpc/methods'),
    import('@happier-dev/protocol/providers/brokerRouteGrantV1'),
  ]);
  const result = TeamCredentialQuotaReadResultSchema.parse(await callExactMachineRpc({ credentials, machineId,
    method: RPC_METHODS.DAEMON_TEAM_CREDENTIAL_QUOTA_READ, request: { resourceId, sessionId } }));
  if (result.ok || result.reasonCode !== 'quota_unavailable' || result.reason !== 'confidential_path_unavailable') return result;
  // A Plain Account has no confidential reply path. Home itself answers for the sources it can read.
  const [{ createTeamCredentialQuotaReader, openTeamCredentialQuotaAtHome }, { resolveServerHttpBaseUrl }] = await Promise.all([
    import('@/providers/broker/teamCredentialQuotaClient'),
    import('@/api/client/serverHttpBaseUrl'),
  ]);
  return await createTeamCredentialQuotaReader({
    openBroker: (request, signal) => openTeamCredentialQuotaAtHome({ serverHttpBaseUrl: resolveServerHttpBaseUrl(), request, signal,
      requestHeaders: { authorization: `Bearer ${credentials.token}` } }),
    openTunnel: async () => { throw new Error('recipient_quota_tunnel_unavailable'); },
  })({ resourceId, plainQuotaOnly: true });
}

/**
 * A shared credential's own answer names no reset: that would tell its account apart from the pool's others.
 * Its owner shows the quota of the whole share instead, and the wait takes the reset from there.
 */
export async function readTeamCredentialLimitReadiness(target: QuotaTarget): Promise<SessionUsageLimitRecoveryReadinessProbeResult> {
  const quota = await readQuota(target);
  if (!quota.ok) return { status: 'unavailable', errorCode: quota.reasonCode };
  const { resetAtMs } = deriveUsageLimitRecoveryTiming({ occurredAtMs: null, resetAtMs: null, retryAfterMs: null,
    allWindows: quota.windows.map(({ meterId, remainingPct, resetsAt }) => ({ meterId, remainingPct,
      ...(resetsAt === null ? {} : { resetAtMs: resetsAt }) })) });
  return resetAtMs === null ? { status: 'unavailable', errorCode: 'usage_limit_recovery_reset_unknown' }
    : { status: 'waiting', retryAfterMs: Math.max(0, resetAtMs - Date.now()) };
}
