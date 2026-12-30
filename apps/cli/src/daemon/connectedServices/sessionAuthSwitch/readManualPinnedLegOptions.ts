import { normalizePermissionModeForAgent } from '@happier-dev/agents/permissions';
import { resolvePermissionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import type { SessionConnectedServiceAuthSwitchOptionsResult } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolveLinkedExternalSessionAuthorityV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';

import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { StoredCredentials } from '@/persistence';
import { resolveCurrentProviderSpawnDefinitiveRejection } from '@/providers/spawn/currentDefinitiveRejection';
import { readManualMultiProviderPoolTransitionSelection } from '@/session/agentTransition/multiProviderPoolTransitionSelection';
import { prepareTransitionConnectedServiceAdmission } from '@/session/agentTransition/sessionAgentTransitionConnectedServiceAdmission';
import { resolveSessionContinuationTargetAgent } from '@/session/agentTransition/sessionContinuationInspection';
import { createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver, readSessionSpawnConnectedServicesDefaultOptions } from '@/session/services/spawnConnectedServicesDefaults';
import { validateSessionAgentTransitionTeamBindings } from '@/session/transport/http/sessionsHttp';

import { observeConnectedServiceAuthForSpawn } from '../resolveConnectedServiceAuthForSpawn';
import { createSpawnBindingAccountApi, type ConnectedServiceQualifiedAuthGroupApi } from '../spawnBindingAccountApi';

type ManualPinnedLegs = NonNullable<Extract<SessionConnectedServiceAuthSwitchOptionsResult, { ok: true }>['manualPinnedLegs']>;
type Observation = Parameters<typeof observeConnectedServiceAuthForSpawn>[0];

export async function readManualPinnedLegOptions(params: Readonly<{
  sessionId: string;
  metadata: Record<string, unknown>;
  credentials: StoredCredentials;
  requester: RequesterSessionRuntimeContext | null;
  installedQualifiedConnectedAccountApi?: ConnectedServiceQualifiedAuthGroupApi;
  installedAccountUsageStore?: Observation['accountUsageStore'];
  signal?: AbortSignal;
}>): Promise<ManualPinnedLegs | undefined> {
  const manual = readManualMultiProviderPoolTransitionSelection(params.metadata);
  if (!manual?.agentId) return undefined;
  const transcript = resolveLinkedExternalSessionAuthorityV1(params.metadata);
  if (!transcript.ok || transcript.transcriptStorage !== 'persisted') return undefined;
  const { pin, agentId, selectTarget } = manual;
  const nowMs = Date.now();
  const permission = resolvePermissionIntentFromSessionMetadata(params.metadata)?.intent ?? 'default';
  const candidates = (await Promise.all(pin.pool.legs.map(async (_, legIndex) => {
    const candidate = selectTarget(legIndex, nowMs);
    if (!candidate) return null;
    try {
      params.signal?.throwIfAborted();
      const target = await resolveSessionContinuationTargetAgent({ readAgentCatalogSnapshot, agentId: candidate.selection.agentId });
      if (!target || normalizePermissionModeForAgent({ agentId: target.agentId, mode: permission }) !== permission) return null;
      const model = await resolveCurrentProviderSpawnDefinitiveRejection({
        agentTargetKey: target.backendTargetKey, agentId: target.agentId, selection: candidate.selection,
      });
      return model.ok ? { legIndex, candidate, agentId: target.agentId, model } : null;
    } catch {
      params.signal?.throwIfAborted();
      return null;
    }
  }))).filter(candidate => candidate !== null);
  const readTeamResources = createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver(params.credentials);
  const teamCatalog = new Map<string, ReturnType<NonNullable<typeof readTeamResources>>>();
  const resolveTeamCredentialResourceCatalog: typeof readTeamResources = readTeamResources && (input => {
    const key = JSON.stringify([input.teamIds, input.resourceId, input.application]);
    const read = teamCatalog.get(key) ?? readTeamResources(input);
    teamCatalog.set(key, read);
    return read;
  });
  const defaults = await readSessionSpawnConnectedServicesDefaultOptions({
    credentials: params.credentials, operationContext: params.requester?.bootstrap.savedSecretOperationContext, signal: params.signal,
  }, candidates.map(({ agentId, candidate }) => ({
    agentId, explicitBindings: candidate.selection.connectedServices, resolveTeamCredentialResourceCatalog,
  }))).catch(() => {
    params.signal?.throwIfAborted();
    return [];
  });
  params.signal?.throwIfAborted();
  const home = createSpawnBindingAccountApi({ token: params.credentials.token,
    api: params.requester ? params.requester.qualifiedConnectedAccountApi : params.installedQualifiedConnectedAccountApi,
  });
  const groups = new Map<string, ReturnType<ConnectedServiceQualifiedAuthGroupApi['readGroup']>>();
  const accounts = new Map<string, ReturnType<ConnectedServiceQualifiedAuthGroupApi['listAccounts']>>();
  const qualifiedConnectedAccountApi: ConnectedServiceQualifiedAuthGroupApi = {
    readGroup: input => {
      const key = JSON.stringify([buildQualifiedPluginContributionKey(input.service), input.groupId]);
      const read = groups.get(key) ?? home.readGroup(input);
      groups.set(key, read);
      return read;
    },
    listAccounts: input => {
      const key = buildQualifiedPluginContributionKey(input.service);
      const read = accounts.get(key) ?? home.listAccounts(input);
      accounts.set(key, read);
      return read;
    },
  };
  const teamWitnesses = new Map<string, ReturnType<typeof validateSessionAgentTransitionTeamBindings>>();
  const validateTeamBindings: typeof validateSessionAgentTransitionTeamBindings = input => {
    const key = JSON.stringify(input.bindings);
    const read = teamWitnesses.get(key) ?? validateSessionAgentTransitionTeamBindings(input);
    teamWitnesses.set(key, read);
    return read;
  };
  const choices = (await Promise.all(candidates.map(async ({ legIndex, candidate, agentId, model }, index) => {
    const resolved = defaults[index];
    if (!resolved) return null;
    try {
      params.signal?.throwIfAborted();
      const admission = await prepareTransitionConnectedServiceAdmission({
        agentId, connectedServices: resolved.connectedServices, teamCredentialBindings: resolved.teamCredentialBindings,
        credentials: params.credentials, sessionId: params.sessionId, signal: params.signal,
        createTeamCredentialResourceCatalogResolver: () => resolveTeamCredentialResourceCatalog, validateTeamBindings,
      });
      if (await observeConnectedServiceAuthForSpawn({
        ...admission, qualifiedConnectedAccountApi, agentId, credentials: params.credentials,
        ownMachine: params.requester?.bootstrap.allowNativeAccountCredentials,
        sessionId: params.sessionId, signal: params.signal, modelId: model.ref?.modelId, nowMs: () => nowMs,
        accountUsageStore: params.requester ? params.requester.providerAccountUsageStore : params.installedAccountUsageStore,
        connectedServicesBindingsRaw: resolved.connectedServices,
      })) {
        return { legIndex, serviceId: candidate.serviceId };
      }
    } catch {
      params.signal?.throwIfAborted();
      // This leg cannot establish current launch evidence. Other pinned choices may still be available.
    }
    return null;
  }))).filter(choice => choice !== null);
  return { label: pin.pool.label, agentId, choices };
}
