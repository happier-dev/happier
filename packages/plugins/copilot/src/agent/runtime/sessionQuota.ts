import { buildQualifiedPluginContributionKey, isRecord } from '@happier-dev/plugin-sdk';
import { DEFAULT_AGENT_RUNTIME_QUOTA_FRESHNESS_MS } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentAccountUsageMeter, AgentAcpRuntimeOptions, AgentSessionOpenRequest, AgentSessionRuntimeContext,
  AgentSessionUsageLimitRecoveryResult } from '@happier-dev/plugin-sdk/agents/runtime';
import { parseProviderTimestampMs, QuotaFetchError } from '@happier-dev/plugin-sdk/connected-accounts';
import { readJsonRpcApplicationRejection } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import { createSecureTempDirectorySync } from '@happier-dev/plugin-sdk/fs';

import { COPILOT_ACP_COMMAND } from '../acp/command.js';
import { COPILOT_GITHUB_PURPOSE_ID } from '../auth/services/accountPurposes.js';
import { COPILOT_GITHUB_HOST_ENV_VAR, COPILOT_GITHUB_TOKEN_ENV_VAR, COPILOT_NATIVE_HOME } from '../auth/services/copilotAuth.js';

const GET_QUOTA = 'account.getQuota';

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function readMeters(response: unknown): AgentAccountUsageMeter[] {
  if (!isRecord(response) || !isRecord(response.quotaSnapshots)) {
    throw new QuotaFetchError('Copilot did not return quota snapshots.', { quotaFetchErrorCode: 'malformed' });
  }
  return Object.entries(response.quotaSnapshots).map(([id, value]) => {
    if (!isRecord(value) || !id) throw new QuotaFetchError('Invalid Copilot quota meter.', { quotaFetchErrorCode: 'malformed' });
    const used = nonNegativeNumber(value.usedRequests);
    const unlimited = value.isUnlimitedEntitlement === true && value.entitlementRequests === -1;
    const limit = nonNegativeNumber(value.entitlementRequests);
    const remainingPct = nonNegativeNumber(value.remainingPercentage);
    if (used === undefined || (!unlimited && (limit === undefined || remainingPct === undefined || remainingPct > 100))
      || typeof value.usageAllowedWithExhaustedQuota !== 'boolean') {
      throw new QuotaFetchError('Invalid Copilot quota meter.', { quotaFetchErrorCode: 'malformed' });
    }
    const remaining = limit === undefined ? null : Math.max(0, limit - used);
    const resetAtMs = parseProviderTimestampMs(value.resetDate);
    return {
      meterId: id, label: id.replaceAll('_', ' '), providerLimitId: id, unit: 'requests', limitScope: 'account',
      used, limit: limit ?? null, remaining, remainingPct: unlimited ? null : remainingPct,
      utilizationPct: !unlimited && remainingPct !== undefined ? 100 - remainingPct : null,
      resetsAt: resetAtMs, resetAtMs, resetSource: 'provider_probe',
      isExhausted: remaining === 0 && !value.usageAllowedWithExhaustedQuota,
      isSoftLimited: remaining === 0 && value.usageAllowedWithExhaustedQuota,
      confidence: 'exact', status: 'ok', source: 'runtime_probe', details: {},
    };
  });
}

async function readCopilotQuota(context: AgentSessionRuntimeContext, token: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const profile = createSecureTempDirectorySync({ prefix: 'copilot-account-quota' });
  try {
    const peer = await context.services.exec.clients.spawn({ kind: 'jsonRpc', framing: 'contentLength', launch: {
      executable: { kind: 'systemTool', id: COPILOT_ACP_COMMAND.toolId },
      args: ['--headless', '--stdio', '--no-auto-update'], cwd: profile.path,
      env: { [COPILOT_GITHUB_TOKEN_ENV_VAR]: token, [COPILOT_NATIVE_HOME.environmentKey]: profile.path,
        [COPILOT_GITHUB_HOST_ENV_VAR]: 'github.com' },
    } }, { signal });
    try {
      return readMeters(await peer.client.request(GET_QUOTA, {}, { signal }));
    } catch (error) {
      const response = readJsonRpcApplicationRejection(error);
      if (response?.method === GET_QUOTA && response.providerErrorCode === -32601) {
        throw new QuotaFetchError('Update Copilot CLI to read account usage.', {
          quotaFetchErrorCode: 'provider_backoff', providerCode: 'agent_cli_update_required',
        });
      }
      if (response?.method === GET_QUOTA && response.providerErrorCode === -32603 && error instanceof Error
        && error.message.endsWith('Not authenticated. Please authenticate first.')) {
        throw new QuotaFetchError('The selected GitHub account could not authenticate to Copilot.', { quotaFetchErrorCode: 'auth_failure' });
      }
      throw error;
    } finally {
      await peer.dispose().catch(() => context.services.logger.warn('Copilot quota process cleanup did not complete'));
    }
  } finally {
    try { profile.cleanup(); }
    catch { context.services.logger.warn('Copilot quota profile cleanup did not complete'); }
  }
}

export function createCopilotSessionQuotaReader(request: AgentSessionOpenRequest, context: AgentSessionRuntimeContext): NonNullable<AgentAcpRuntimeOptions['refreshSessionAccountUsage']> {
  const selected = request.connectedAccounts?.find(selection => selection.purpose === COPILOT_GITHUB_PURPOSE_ID);
  const token = selected?.accountStatusConsented ? request.launchEnvironment?.values?.[COPILOT_GITHUB_TOKEN_ENV_VAR] : undefined;
  return async function check(signal: AbortSignal): Promise<AgentSessionUsageLimitRecoveryResult> {
    if (signal.aborted) return { status: 'cancelled' };
    if (!selected || !token) return { status: 'unavailable', retryable: false, diagnostic: {
      code: 'missing_auth', severity: 'warning', message: 'Select a GitHub account and enable account status to read Copilot usage.',
    } };
    try {
      const observedAtMs = Date.now();
      const meters = await readCopilotQuota(context, token, signal);
      const serviceId = buildQualifiedPluginContributionKey(selected.account.service);
      const sessionId = context.session.id;
      const result = await context.session.services.accountUsage.recordSnapshot({
        snapshot: { v: 1, providerId: serviceId,
          recordKey: { providerId: serviceId, accountSubjectId: sessionId, subjectKind: 'unknown', quotaScope: 'account' },
          accountSubject: { kind: 'provisionalLocalSubject', id: sessionId },
          observedAtMs, fetchedAtMs: Date.now(), staleAfterMs: DEFAULT_AGENT_RUNTIME_QUOTA_FRESHNESS_MS,
          source: 'runtimeSignal', confidence: 'confirmed',
          state: meters.length > 0 ? 'loaded_data' : 'loaded_empty', meters,
        },
        source: { serviceId, env: request.launchEnvironment?.values, expectedProfileId: selected.account.accountId },
      }, { signal });
      if (result.status !== 'recorded') return { status: 'unavailable', retryable: result.status === 'unavailable',
        diagnostic: { code: result.reason, severity: 'warning' },
      };
      // IDE completions and other account features do not block Copilot CLI chat.
      const chatMeters = meters.filter(meter => meter.meterId === 'chat' || meter.meterId === 'premium_interactions');
      if (chatMeters.length === 0) return { status: 'noRecoveryNeeded' };
      const exhausted = chatMeters.filter(meter => meter.isExhausted);
      if (exhausted.length === 0) return { status: 'ready' };
      const resetTimes = exhausted.flatMap(meter => meter.resetsAt === null ? [] : [meter.resetsAt]);
      return { status: 'waiting', ...(resetTimes.length === exhausted.length
        ? { retryAfterMs: Math.max(0, Math.max(...resetTimes) - Date.now()) } : {}) };
    } catch (error) {
      if (signal.aborted) return { status: 'cancelled' };
      const category = QuotaFetchError.readCode(error);
      const code = error instanceof QuotaFetchError ? error.providerCode ?? category : category;
      return { status: 'unavailable', retryable: !category || category === 'network' || category === 'provider_backoff',
        diagnostic: { code: code ?? 'copilot_usage_limit_probe_failed', severity: 'warning' },
      };
    }
  };
}
