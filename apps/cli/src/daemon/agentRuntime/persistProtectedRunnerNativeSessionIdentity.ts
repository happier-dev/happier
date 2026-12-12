import { getAgentResumeConfig } from '@happier-dev/agents/manifest';
import { readProviderSessionIdSessionState, writeProviderSessionIdSessionState } from '@happier-dev/agents/session/state/bindings/providerSessionId';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { AgentSessionRunnerBindingV1 } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';

/** A verified native create can supply the identity, while the daemon retains the owner writer. */
export async function persistProtectedRunnerNativeSessionIdentity(input: Readonly<{
  runtime: RequesterSessionRuntimeContext;
  retainedAgent: AgentSessionRunnerBindingV1;
  sessionId: string;
  providerSessionId: string;
  isTrackedCurrent(): boolean;
  signal: AbortSignal;
}>): Promise<void> {
  const { runtime } = input;
  const { bootstrap } = runtime;
  const { credentials } = bootstrap;
  if (!bootstrap.allowNativeAccountCredentials
    || bootstrap.accountEncryptionMode !== 'e2ee' || bootstrap.getBoundSessionId() !== input.sessionId
    || credentials.encryption?.type !== 'dataKey' || !credentials.encryption.contentRoot) return;

  const verifyCurrent = async () => input.isTrackedCurrent() && await runtime.isCurrent(input.signal) && input.isTrackedCurrent();
  if (!await verifyCurrent()) return;
  await runWithServerHttpBaseUrl(bootstrap.serverHttpBaseUrl, async () => {
    const rawSession = await fetchSessionByIdCompat({ reason: 'session-control', token: credentials.token,
      sessionId: input.sessionId, signal: input.signal });
    if (!rawSession) throw new Error('protected_native_identity_session_unavailable');
    await updateSessionMetadataWithRetry({ credentials, token: credentials.token, sessionId: input.sessionId, rawSession,
      currentness: { signal: input.signal, verifyCurrent },
      updater: metadata => {
        if (readProviderSessionIdSessionState(metadata).value !== null) return metadata;
        const agentId = readRuntimeDescriptorV1FromMetadata(metadata)?.agentId;
        const binding = input.retainedAgent;
        if (!agentId || (agentId !== binding.agentId
          && (binding.kind !== 'host_declarative_acp_v1' || agentId !== binding.qualifiedAgentId))) {
          throw new Error('protected_native_identity_agent_mismatch');
        }
        return writeProviderSessionIdSessionState(metadata, {
          metadataKey: getAgentResumeConfig(agentId)?.vendorResumeIdField ?? null,
          value: input.providerSessionId,
        });
      },
    });
  });
}
