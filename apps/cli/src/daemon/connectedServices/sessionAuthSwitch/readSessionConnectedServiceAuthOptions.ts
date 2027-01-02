import type { SessionConnectedServiceAuthSwitchOptionsResult } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';

import { fetchAccountProfile } from '@/api/accountProfile';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { isCustodianMachineAdmission, projectRpcRequesterWorkAttribution } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { RequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { resolveTrackedSessionCatalogAgentId } from '@/daemon/sessions/resolveTrackedSessionCatalogAgentId';
import type { TrackedSession } from '@/daemon/types';
import type { StoredCredentials } from '@/persistence';
import { readSessionTeamCredentialResourceCatalog } from '@/session/services/sessionTeamCredentialCatalog';
import { resolveCatalogAgentId } from '@/agent/catalog/resolution';
import { loadConnectedAccountLabels } from '@/settings/connected/connectedAccountNames';

import { resolveTrackedConnectedServiceBindingsRaw } from '../trackedSessionConnectedServiceBindings';
import { readConnectedServiceBindingsOrEmpty } from './credentialApplicationState';
import { resolveInactiveConnectedServiceSessionContext, resolvePersistedConnectedServiceSwitchSessionState } from './persistedState';
import { projectSessionConnectedServiceAuthSwitchOptions } from './projectSessionConnectedServiceAuthSwitchOptions';
import { readManualPinnedLegOptions } from './readManualPinnedLegOptions';
import type { ConnectedServiceQualifiedAuthGroupApi } from '../spawnBindingAccountApi';

export type ReadSessionConnectedServiceAuthOptions = (
  sessionId: string, context?: RpcHandlerContext, includeManualPinnedLegs?: true, conversationLabels?: true,
) => Promise<SessionConnectedServiceAuthSwitchOptionsResult>;

export function createSessionConnectedServiceAuthOptionsReader(params: Readonly<{
  machineId: string;
  serverId: string;
  requesterCustodyServerId: string;
  serverHttpBaseUrl: string;
  credentials: StoredCredentials;
  findTrackedSession: (sessionId: string) => TrackedSession | null | undefined;
  withSessionAccountContext: RequesterSessionAccountContextCustody['withSessionAccountContext'];
  isRetired: () => boolean;
  readInstalledAccountUsageStore?: () => RequesterSessionRuntimeContext['providerAccountUsageStore'];
  readInstalledQualifiedConnectedAccountApi?: () => ConnectedServiceQualifiedAuthGroupApi;
}>): ReadSessionConnectedServiceAuthOptions {
  return async (sessionId, context, includeManualPinnedLegs, conversationLabels) => {
    const signal = context?.signal;
    signal?.throwIfAborted();
    if (params.isRetired()) return { ok: false, errorCode: 'unavailable' };
    const admission = context?.machineAdmission;
    if (includeManualPinnedLegs && (!admission || admission.machineId !== params.machineId
      || context?.authorization?.kind !== 'session.read' || context.authorization.sessionId !== sessionId)) {
      return { ok: false, errorCode: 'forbidden' };
    }

    const read = async (requester: RequesterSessionRuntimeContext | null): Promise<SessionConnectedServiceAuthSwitchOptionsResult> => {
      signal?.throwIfAborted();
      if (includeManualPinnedLegs && admission && (requester
        ? requester.bootstrap.attribution.accountId !== admission.actorAccountId
        : !isCustodianMachineAdmission(admission))) return { ok: false, errorCode: 'requester_session_not_current' };
      const credentials = requester?.bootstrap.credentials ?? params.credentials;
      const serverHttpBaseUrl = requester?.bootstrap.serverHttpBaseUrl ?? params.serverHttpBaseUrl;
      return await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
        const persisted = includeManualPinnedLegs ? await resolvePersistedConnectedServiceSwitchSessionState({
          token: credentials.token, credentials, sessionId, signal,
        }) : null;
        const metadata = persisted?.metadata;
        if (includeManualPinnedLegs && !metadata) return { ok: false, errorCode: 'session_not_found' };
        const tracked = includeManualPinnedLegs ? null : params.findTrackedSession(sessionId);
        const inactive = tracked || includeManualPinnedLegs ? null : await resolveInactiveConnectedServiceSessionContext({
          token: credentials.token, credentials, sessionId, currentMachineId: params.machineId, signal,
        });
        if (!metadata && !tracked && !inactive?.cwd) return { ok: false, errorCode: 'session_not_found' };
        const agentId = metadata ? resolveCatalogAgentId(resolveAgentIdFromSessionMetadata(metadata))
          : tracked ? resolveTrackedSessionCatalogAgentId(tracked) : inactive?.agentId;
        if (!agentId) return { ok: false, errorCode: 'agent_mismatch' };
        const bindings = metadata ? readConnectedServiceBindingsOrEmpty(metadata.connectedServices) : tracked
          ? readConnectedServiceBindingsOrEmpty(resolveTrackedConnectedServiceBindingsRaw(tracked))
          : inactive!.connectedServices;
        const { homeDomainAction } = createAccountServerActionDeps({
          token: credentials.token,
          serverId: requester?.bootstrap.attribution.serverId ?? params.serverId,
          serverHttpBaseUrl,
        });
        if (!homeDomainAction) return { ok: false, errorCode: 'unavailable' };
        const [profile, labelsByKey, teamResources, manualPinnedLegs] = await Promise.all([
          fetchAccountProfile({ token: credentials.token, signal }),
          loadConnectedAccountLabels({ credentials, serverHttpBaseUrl, signal,
            ...(requester ? { operationContext: requester.bootstrap.savedSecretOperationContext } : {}) }),
          readSessionTeamCredentialResourceCatalog({
            homeDomainAction, applications: [], executionMachineId: params.machineId, signal,
          }),
          metadata && persisted?.archivedAt == null ? readManualPinnedLegOptions({ sessionId, metadata, credentials, requester, signal,
            installedAccountUsageStore: requester ? undefined : params.readInstalledAccountUsageStore?.(),
            installedQualifiedConnectedAccountApi: requester ? undefined : params.readInstalledQualifiedConnectedAccountApi?.(),
          }) : undefined,
        ]);
        return { ok: true, options: projectSessionConnectedServiceAuthSwitchOptions({ agentId, bindings, profile, teamResources, labelsByKey, ...(conversationLabels ? { audience: 'conversation' } : {}) }),
          ...(manualPinnedLegs ? { manualPinnedLegs } : {}) };
      });
    };

    try {
      return await params.withSessionAccountContext(sessionId, read,
        projectRpcRequesterWorkAttribution(context, params.requesterCustodyServerId), signal,
        // Pinned cutover follows Session requester custody even for the Machine's custodian.
        includeManualPinnedLegs ? undefined : context);
    } catch (error) {
      if (includeManualPinnedLegs && isPluginError(error) && error.code === 'requester_session_not_current') {
        return { ok: false, errorCode: 'requester_session_not_current' };
      }
      throw error;
    }
  };
}
