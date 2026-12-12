import { applyRuntimeDescriptorSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { projectRuntimeDescriptorForAgentSurface } from '@happier-dev/agents/runtime/identity/readAgentSurfaceRuntimeDescriptorV1';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { getAgentResumeConfig } from '@happier-dev/agents/manifest';
import { readProviderSessionIdSessionState, writeProviderSessionIdSessionState } from '@happier-dev/agents/session/state/bindings/providerSessionId';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { AgentSessionRunnerBindingV1 } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';

import { matchesRetainedSessionAgentId } from './runnerAgentSessionOpenAttestation';

/** Publish the exact runner's native identity through the daemon's Account credentials. */
export async function persistProtectedRunnerNativeSessionIdentity(input: Readonly<{
  runtime: RequesterSessionRuntimeContext;
  retainedAgent: AgentSessionRunnerBindingV1;
  sessionId: string;
  providerSessionId: string | null;
  openedRuntimeDescriptor?: RuntimeDescriptorV1;
  isTrackedCurrent(): boolean;
  signal: AbortSignal;
}>): Promise<boolean> {
  const { runtime } = input;
  const { bootstrap } = runtime;
  const { credentials } = bootstrap;
  if (!bootstrap.allowNativeAccountCredentials
    || bootstrap.accountEncryptionMode !== 'e2ee' || bootstrap.getBoundSessionId() !== input.sessionId
    || credentials.encryption?.type !== 'dataKey' || !credentials.encryption.contentRoot) return false;

  const verifyCurrent = async () => input.isTrackedCurrent() && await runtime.isCurrent(input.signal) && input.isTrackedCurrent();
  if (!await verifyCurrent()) return false;
  return await runWithServerHttpBaseUrl(bootstrap.serverHttpBaseUrl, async () => {
    const rawSession = await fetchSessionByIdCompat({ reason: 'session-control', token: credentials.token,
      sessionId: input.sessionId, signal: input.signal });
    if (!rawSession) throw new Error('protected_native_identity_session_unavailable');
    const written = await updateSessionMetadataWithRetry({ credentials, token: credentials.token, sessionId: input.sessionId, rawSession,
      currentness: { signal: input.signal, verifyCurrent },
      updater: metadata => {
        const needsProviderIdentity = input.providerSessionId !== null
          && readProviderSessionIdSessionState(metadata).value === null;
        if (!input.openedRuntimeDescriptor && !needsProviderIdentity) return metadata;
        const agentId = resolveAgentIdFromSessionMetadata(metadata);
        if (!agentId || !matchesRetainedSessionAgentId(input.retainedAgent, agentId)) {
          throw new Error('protected_native_identity_agent_mismatch');
        }
        const updated = input.openedRuntimeDescriptor
          ? applyRuntimeDescriptorSessionMetadata(metadata, projectRuntimeDescriptorForAgentSurface(input.openedRuntimeDescriptor))
          : metadata;
        return needsProviderIdentity
          ? writeProviderSessionIdSessionState(updated, {
            metadataKey: getAgentResumeConfig(agentId)?.vendorResumeIdField ?? null,
            value: input.providerSessionId,
          })
          : updated;
      },
    });
    return input.providerSessionId === null
      || readProviderSessionIdSessionState(written.metadata).value === input.providerSessionId;
  });
}
