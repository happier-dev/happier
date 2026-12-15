import { applyRuntimeDescriptorSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { projectRuntimeDescriptorForAgentSurface } from '@happier-dev/agents/runtime/identity/readAgentSurfaceRuntimeDescriptorV1';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { getAgentResumeConfig } from '@happier-dev/agents/manifest';
import { applySessionProviderBindingMetadataV1, type SessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { PluginError } from '@happier-dev/plugin-sdk';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { readProviderSessionIdSessionState, writeProviderSessionIdSessionState } from '@happier-dev/agents/session/state/bindings/providerSessionId';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';

import {
  applySessionOwnerRuntimeFacts,
  createSessionModelIntentCandidate,
  type SessionOwnerRuntimeFacts,
  type SessionOwnerRuntimeFactsReceipt,
} from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { applySessionRunnerStart, type SessionRunnerStart } from '@/agent/runtime/identity/metadata/runnerStart';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { Metadata } from '@/api/types';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { AgentSessionRunnerBindingV1 } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { applyActiveModelFacts } from '@/providers/sessions/applyActiveModelFacts';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';

import { matchesRetainedSessionAgentId } from './runnerAgentSessionOpenAttestation';

type ProtectedRunnerOwnerPublication =
  | Readonly<{ kind: 'identity'; providerSessionId: string | null; openedRuntimeDescriptor?: RuntimeDescriptorV1 }>
  | Readonly<{ kind: 'runtimeFacts'; facts: SessionOwnerRuntimeFacts }>
  | Readonly<{ kind: 'runnerStart'; start: SessionRunnerStart }>
  | Readonly<{ kind: 'providerBinding'; sessionBindingMetadata: SessionProviderBindingMetadataV1 }>;

/** Publish the exact runner's owner fields through the daemon's Account credentials. */
export async function persistProtectedRunnerOwnerMetadata(input: Readonly<{
  runtime: RequesterSessionRuntimeContext;
  retainedAgent: AgentSessionRunnerBindingV1;
  sessionId: string;
  publication: ProtectedRunnerOwnerPublication;
  isTrackedCurrent(): boolean | Promise<boolean>;
  signal: AbortSignal;
}>): Promise<boolean | SessionOwnerRuntimeFactsReceipt> {
  const { publication } = input;
  const { runtime } = input;
  const { bootstrap } = runtime;
  const { credentials } = bootstrap;
  if ((publication.kind === 'identity' && !bootstrap.allowNativeAccountCredentials)
    || bootstrap.accountEncryptionMode !== 'e2ee' || bootstrap.getBoundSessionId() !== input.sessionId
    || credentials.encryption?.type !== 'dataKey' || !credentials.encryption.contentRoot) return false;

  const verifyCurrent = async (): Promise<boolean> => {
    if (!await input.isTrackedCurrent()) return false;
    if (!await runtime.isCurrent(input.signal)) {
      throw new PluginError({ code: 'requester_session_not_current', message: 'Requester Session is no longer current' });
    }
    return await input.isTrackedCurrent();
  };
  if (!await verifyCurrent()) return false;
  return await runWithServerHttpBaseUrl(bootstrap.serverHttpBaseUrl, async () => {
    const rawSession = await fetchSessionByIdCompat({ reason: 'session-control', token: credentials.token,
      sessionId: input.sessionId, signal: input.signal });
    if (!rawSession) throw new Error('protected_runner_owner_metadata_session_unavailable');
    // Only the Session's owner has owner metadata to seal. A shared person's runner has no owner
    // metadata either, so its binding and runtime facts have nowhere to go and the Session proceeds.
    if (publication.kind !== 'identity' && readSessionAccessProjectionRoleV1(rawSession) !== 'owner') return true;
    const modelIntent = publication.kind === 'runtimeFacts' && publication.facts.modelIntent
      ? createSessionModelIntentCandidate(publication.facts.modelIntent, {
        serverId: bootstrap.attribution.serverId, accountId: bootstrap.attribution.accountId, sessionId: input.sessionId,
      }) : null;
    const written = await updateSessionMetadataWithRetry({ credentials, token: credentials.token, sessionId: input.sessionId, rawSession,
      currentness: { signal: input.signal, verifyCurrent },
      // The decrypted record is this Session's metadata; the owner-fact helpers below take it as Metadata.
      updater: record => {
        const metadata = record as Metadata;
        const needsProviderIdentity = publication.kind === 'identity' && publication.providerSessionId !== null
          && readProviderSessionIdSessionState(metadata).value === null;
        if (publication.kind === 'identity' && !publication.openedRuntimeDescriptor && !needsProviderIdentity) return metadata;
        const agentId = resolveAgentIdFromSessionMetadata(metadata);
        if (!agentId || !matchesRetainedSessionAgentId(input.retainedAgent, agentId)) {
          throw new PluginError({
            code: 'protected_runner_owner_metadata_agent_mismatch',
            message: 'Session Agent does not match the retained runner Agent',
          });
        }
        if (publication.kind === 'providerBinding') {
          return applySessionProviderBindingMetadataV1(metadata, publication.sessionBindingMetadata) as typeof metadata;
        }
        if (publication.kind === 'runnerStart') return applySessionRunnerStart(metadata, publication.start);
        if (publication.kind === 'runtimeFacts') {
          const { activeModel } = publication.facts;
          const model = activeModel?.sessionBindingMetadata?.model;
          const withModel = activeModel ? applyActiveModelFacts(metadata, {
            selection: { modelId: activeModel.modelId },
            sessionBindingMetadata: activeModel.sessionBindingMetadata,
            providerBinding: model ? { model } : null,
          }, agentId, activeModel.activeSelectionV1) : metadata;
          const withIntent = modelIntent ? modelIntent.update(withModel) : withModel;
          // The work state is labelled with the Session's Agent, which matched the retained runner above.
          const facts = publication.facts.workState
            ? { ...publication.facts, workState: { ...publication.facts.workState, agentId } } : publication.facts;
          return applySessionOwnerRuntimeFacts(withIntent, facts);
        }

        const updated = publication.openedRuntimeDescriptor
          ? applyRuntimeDescriptorSessionMetadata(metadata, projectRuntimeDescriptorForAgentSurface(publication.openedRuntimeDescriptor))
          : metadata;
        return needsProviderIdentity
          ? writeProviderSessionIdSessionState(updated, {
            metadataKey: getAgentResumeConfig(agentId)?.vendorResumeIdField ?? null,
            value: publication.providerSessionId,
          })
          : updated;
      },
    });
    if (modelIntent) {
      const { accepted, updatedAt } = modelIntent.readState();
      return { modelIntent: { accepted, updatedAt } };
    }
    return publication.kind !== 'identity' || publication.providerSessionId === null
      || readProviderSessionIdSessionState(written.metadata).value === publication.providerSessionId;
  });
}
