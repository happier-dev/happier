import { isRestrictedProjectScriptBindingV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { createRpcCallError } from '@happier-dev/protocol/rpc/errors';
import { requireExternalActionHeaders } from '@/api/externalActionHeaderRefusal';
import { createSentWorkspaceExecutionConfigClientV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { PROJECT_SERVICE_PLACEMENT_UNAVAILABLE, PROJECT_SERVICE_PLACEMENT_UNAVAILABLE_MESSAGE } from '@/workspaces/execution/projectServicePlacement';
import { normalizeWorkspaceRootPathV1, workspaceAddressFromRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { ApiMachineClientLifecycleDependencies } from '@/api/apiMachine';
import type { ApiClient } from '@/api/api';
import type { StoredCredentials } from '@/persistence';
import { readStoredCredentialsForServerId, sameStartedSignIn } from '@/persistence';
import { readInstallationIdentityIfExistsSync } from '../identity/store';
import { selectHostRequesterExecutionIdentity } from '../agentIsolation/agentIsolationLaunchPolicy';
import { readAdmittedRequesterAccountReadRuntime, readOriginalRequesterSessionCustodyId } from "../sessionEncryption/requesterAccountActionProjection";
import { readRequesterAccountActionContext } from "@/daemon/sessionEncryption/requesterAccountActionContext";
import { MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, PROJECT_SCRIPT_FAILED_HOST_EVENT_V1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { publishDaemonHostEvent } from '@/daemon/events/publishDaemonHostEvent';
import type { ProjectFiniteActionRuntime } from '@/workspaces/projectSetup/projectFiniteAction';
import { resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import type { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import type { WorkspaceSyncHandoffAdapterDeps } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import type { CurrentMachineExecutionOriginContext } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { isServerProfileHomeIdentity, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { logger } from '@/ui/logger';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

import { readKeptScopedSession } from '../sessionRegistry';
import { startProjectMissing } from '../spawn/readRestrictedDaemonSessionEnvironment';

/** Installed composition shared by the daemon and its real ingress harness. */
export function createInstalledProjectFiniteRuntime(params: Readonly<{
  api: Pick<ApiClient, 'getMachine'>;
  credentials: StoredCredentials;
  externalActionAccountId: string | null;
  finiteServerId: string;
  finiteServerHttpBaseUrl: string;
  registeredMachineId: string;
  admission: ProjectFiniteActionRuntime['workerAdmission'];
  nativeIo: ReturnType<typeof createProjectNativeIo>;
  agentIsolation?: ProjectFiniteActionRuntime['agentIsolation'];
  plugins?: ProjectFiniteActionRuntime['plugins'];
  readTestInboxCode?: ProjectFiniteActionRuntime['readTestInboxCode'];
  publishSetupSettlement?: ProjectFiniteActionRuntime['publishSetupSettlement'];
  successHomeDir: string;
  isCurrent(): Promise<boolean>;
  prepareBetween: NonNullable<WorkspaceSyncHandoffAdapterDeps['prepareBetween']>;
  resolveCurrentMachineExecutionOriginContext(signal?: AbortSignal): Promise<CurrentMachineExecutionOriginContext | null>;
}>): NonNullable<ApiMachineClientLifecycleDependencies['createProjectFiniteRuntime']> {
  const { api, credentials, externalActionAccountId, finiteServerId,
    registeredMachineId, admission, isCurrent, resolveCurrentMachineExecutionOriginContext } = params;
  const secretEnvironment = async (operationContext: SavedSecretOperationContextV1,
    bindings: Parameters<NonNullable<ProjectFiniteActionRuntime['resolveSecretEnvironment']>>[0], signal?: AbortSignal) => {
    const captured = operationContext.readSnapshot();
    if (!captured?.scopeKey) throw Object.assign(new Error('project_requester_credentials_unavailable'), { code: 'project_requester_credentials_unavailable' });
    const { readSavedSecretMaterializerForOperation } = await import('@/settings/secrets/savedSecretCatalogRead');
    const { snapshot, materializer } = await readSavedSecretMaterializerForOperation({ expectedScopeKey: captured.scopeKey,
      operationContext, secretSources: params.plugins?.secretSources, secretReferenceOverlay: bindings, signal });
    return { accountSettings: snapshot.rawSettings ?? snapshot.settings, settingsSecretsReadKeys: snapshot.settingsSecretsReadKeys,
      savedSecretMaterializer: materializer, ...(snapshot.savedSecretResources ? { savedSecretResources: snapshot.savedSecretResources } : {}) };
  };
  const nativeRuntime = (runtimeCurrent: () => Promise<boolean>, accountId: string, observationServerIdentityId: string | null,
    scopedScript = false) => ({
    ...(accountId === externalActionAccountId && params.publishSetupSettlement
      ? { publishSetupSettlement: params.publishSetupSettlement } : {}),
    ...(accountId === externalActionAccountId ? {
      publishMachineServiceObservation: (payload: Parameters<NonNullable<ProjectFiniteActionRuntime['publishMachineServiceObservation']>>[0]) => {
        if (!observationServerIdentityId) throw Object.assign(new Error('automation_event_host_evidence_unavailable'),
          { code: 'automation_event_host_evidence_unavailable' });
        if (payload.kind === 'projectScriptFailed') {
          publishDaemonHostEvent({ eventId: PROJECT_SCRIPT_FAILED_HOST_EVENT_V1, scope: { kind: 'account' },
            payload: { ...payload, serverId: observationServerIdentityId } }, () => false);
          return;
        }
        publishDaemonHostEvent({ eventId: MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, scope: { kind: 'account' },
          payload: { ...payload, serverId: observationServerIdentityId } }, () => false);
      },
    } : {}),
    workerAdmission: admission, isCurrent: runtimeCurrent,
    ...(!scopedScript ? { readTestInboxCode: params.readTestInboxCode } : {}),
    nativeIo: params.nativeIo.commandIo, environmentIo: params.nativeIo.environmentIo,
    agentIsolation: params.agentIsolation,
    ...(!scopedScript && params.plugins ? { plugins: params.plugins } : {}),
    successHomeDir: params.successHomeDir,
  });
  // One owner for Project execution preferences: the acting Account reads its
  // own rows with its own credentials and Home, never the custodian's.
  const workspaceExecutionConfig = (account: Readonly<{ credentials: StoredCredentials | null; serverHttpBaseUrl: string;
    operationContext?: SavedSecretOperationContextV1;
    createRequesterHeaders?: (request: Readonly<{ effectActionId: string; method: string; path: string; body?: unknown }>,
      signal: AbortSignal) => Promise<Readonly<Record<string, string>> | null>;
  }>): ProjectFiniteActionRuntime['resolveWorkspaceExecutionConfig'] => async (context, currentIngress, actionId) => {
    const preferenceCredentials = account.credentials;
    if (!preferenceCredentials) return null;
    const origin = await resolveCurrentMachineExecutionOriginContext(currentIngress.signal);
    if (!origin || origin.machineId !== registeredMachineId) return null;
    const authorization = currentIngress.callerInputAuthorization;
    const requestContext = { ...context, ...(authorization ? {
      externalActionExecutionAuthorization: authorization,
      externalActionTarget: authorization.binding.target,
    } : {}) };
    const installation = readInstallationIdentityIfExistsSync();
    const { createAccountServerWorkspaceWorkerPreferenceClient } = await import('@/api/workspaces/workspaceWorkerPreferences');
    return await createAccountServerWorkspaceWorkerPreferenceClient({
      token: preferenceCredentials.token, credentials: preferenceCredentials,
      serverHttpBaseUrl: account.serverHttpBaseUrl, signal: currentIngress.signal,
      context: requestContext, actionId,
      ...(account.operationContext ? { operationContext: account.operationContext } : {}),
      resolveRequestHeaders: async request => {
        if (account.createRequesterHeaders) return await account.createRequesterHeaders(request, currentIngress.signal);
        const result = resolveExternalActionServerRequestHeaders({ ...request,
          daemonToken: preferenceCredentials.token, serverIdentityId: origin.serverIdentityId,
          ...(installation ? { privateKey: installation.privateKey, installationId: installation.installationId } : {}),
        });
        return requireExternalActionHeaders(result);
      },
    });
  };
  const sessionServiceProject = (subject: Readonly<{ sessionId: string | null; accountId: string; installationId: string | undefined;
    homeId: string | undefined; serverHttpBaseUrl: string }>): NonNullable<ProjectFiniteActionRuntime['readSessionServiceProject']> =>
    async (request, signal) => {
      const wrongWorkspace = () => createRpcCallError({ errorCode: 'wrong_workspace', error: 'wrong_workspace' });
      const unavailable = () => createRpcCallError({ errorCode: PROJECT_SERVICE_PLACEMENT_UNAVAILABLE, error: PROJECT_SERVICE_PLACEMENT_UNAVAILABLE_MESSAGE });
      if (!subject.sessionId) throw unavailable();
      if ((request.sessionId !== undefined && request.sessionId !== subject.sessionId) || request.workspace?.machineId !== registeredMachineId) {
        throw wrongWorkspace();
      }
      const kept = await readKeptScopedSession(subject.sessionId);
      const requester = kept?.scopedSessionRequester;
      const start = requester?.start?.binding;
      if (!kept || !requester || !start
        || start.accountId !== subject.accountId || start.custodianAccountId !== externalActionAccountId
        || start.machineId !== registeredMachineId || start.installationId !== subject.installationId
        || start.serverIdentityId !== subject.homeId || requester.homeServerIdentityId !== subject.homeId) throw unavailable();
      const { projectScopedSessionAccountRows, readScopedSessionStartProject } = await import('../spawn/readScopedSessionStartProject');
      const scoped = await readScopedSessionStartProject({ token: credentials.token, serverId: finiteServerId,
        serverHttpBaseUrl: subject.serverHttpBaseUrl }, subject.sessionId, requester, signal).catch(error => {
        signal.throwIfAborted();
        if (error instanceof Error && 'code' in error && error.code === startProjectMissing.code) throw unavailable();
        throw error;
      });
      // An explicit grant carries the selected checkout. The Project workspace owner validates the request against its rows.
      if (!scoped.projectWorkspaceRef
        && normalizeWorkspaceRootPathV1(kept.respawn.directory) !== normalizeWorkspaceRootPathV1(request.workspace.rootPath)) throw wrongWorkspace();
      return { accountAuthorization: projectScopedSessionAccountRows(scoped),
        resolveWorkspaceExecutionConfig: async (context, ingress) => createSentWorkspaceExecutionConfigClientV1(scoped.project.rows,
          () => !ingress.signal.aborted && !context.signal?.aborted) };
    };
  const resolve: NonNullable<ApiMachineClientLifecycleDependencies['createProjectFiniteRuntime']> = async (ports, ingress) => {
    const finiteServerHttpBaseUrl = params.finiteServerHttpBaseUrl;
    const refuse = (reason: string): null => {
      logger.debug('[ProjectFinite] Runtime resolution refused', { reason,
        ...(ingress.requesterSessionBootstrap?.getBoundSessionId()
          ? { sessionId: ingress.requesterSessionBootstrap.getBoundSessionId() } : {}) });
      return null;
    };
    if (!await isCurrent()) return refuse('installed_not_current');
    const installationId = readInstallationIdentityIfExistsSync()?.installationId;
    if (ingress.retainedCheckoutTeardown && ingress.callerInputAuthorization) {
      // The signed target receiver already admitted the exact retirement. There
      // are deliberately no Account readers or preference ports at this target.
      const authorization = ingress.callerInputAuthorization;
      const { accountId, serverIdentityId } = authorization.binding;
      if (!installationId || !externalActionAccountId) return refuse('installed_account_unavailable');
      const requesterIdentity = selectHostRequesterExecutionIdentity({ rpcContext: ingress,
        hostHomeServerIdentityId: serverIdentityId, hostCustodianAccountId: externalActionAccountId,
        // The person's removal was signed for the computer that runs the link; this one admitted them itself.
        ...(ingress.machineAdmission ? { verifiedReceivingChild: ingress.machineAdmission } : {}),
        hostExecutionTarget: { machineId: registeredMachineId, installationId } });
      return { ...ports, ...nativeRuntime(async () => !ingress.signal.aborted, accountId, serverIdentityId),
        accountAuthorization: authorization, requesterIdentity, accountId, serverId: finiteServerId, machineId: registeredMachineId,
        serverHttpBaseUrl: finiteServerHttpBaseUrl, resolveWorkspaceExecutionConfig: async () => null };
    }
    const { readProjectFiniteIngressRefusal } = await import('@/workspaces/projectSetup/projectFiniteAction');
    const ingressRefusal = readProjectFiniteIngressRefusal(ingress);
    if (ingressRefusal) throw createRpcCallError(ingressRefusal);
    const session = !ingress.callerInputAuthorization ? ingress.requesterSessionBootstrap : undefined;
    if (session) {
      const runtimeCurrent = async () => {
        const reason = ingress.signal.aborted ? 'request_cancelled'
          : !await isCurrent() ? 'installed_not_current'
          : session.attribution.machineId !== registeredMachineId ? 'machine_mismatch'
          : session.attribution.installationId !== readInstallationIdentityIfExistsSync()?.installationId ? 'installation_mismatch'
          : !await isServerProfileHomeIdentity(finiteServerId, session.attribution.serverId) ? 'home_mismatch'
          : !await session.isCurrent() ? 'session_not_current'
          : !await isCurrent() ? 'installed_not_current'
          : ingress.signal.aborted ? 'request_cancelled' : null;
        if (reason) { refuse(reason); return false; }
        return true;
      };
      if (!await runtimeCurrent()) return null;
      const observationOrigin = session.attribution.accountId === externalActionAccountId
        ? await resolveCurrentMachineExecutionOriginContext(ingress.signal) : null;
      return { ...ports, ...nativeRuntime(runtimeCurrent, session.attribution.accountId, observationOrigin?.serverIdentityId ?? null), credentials: session.credentials,
        requesterIdentity: selectHostRequesterExecutionIdentity({ sessionRequester: session.attribution,
          sessionRequesterHomeServerIdentityId: session.homeServerIdentityId,
          hostHomeServerIdentityId: await resolveServerProfileHomeIdentityId(finiteServerId),
          sessionCustodianAccountId: externalActionAccountId }),
        serverId: finiteServerId, machineId: registeredMachineId, accountId: session.attribution.accountId,
        serverHttpBaseUrl: session.serverHttpBaseUrl,
        sessionCustody: { serverId: session.attribution.serverId, accountId: session.attribution.accountId,
          serverHttpBaseUrl: session.serverHttpBaseUrl, isCurrent: runtimeCurrent },
        resolveSecretEnvironment: async (bindings, signal) => bindings
          ? await secretEnvironment(session.savedSecretOperationContext, bindings, signal) : undefined,
        ...(session.settingsWithheld ? { readSessionServiceProject: sessionServiceProject({
          sessionId: session.getBoundSessionId(), accountId: session.attribution.accountId, installationId: session.attribution.installationId,
          homeId: session.homeServerIdentityId, serverHttpBaseUrl: session.serverHttpBaseUrl,
        }) } : {}),
        // Ordinary Session custody does not grant the custodian's worker/source
        // routing ports. Cold native launch consumes only the installed local IO;
        // execution preferences are the requester's own Account rows.
        resolveWorkspaceExecutionConfig: workspaceExecutionConfig({ credentials: session.credentials,
          serverHttpBaseUrl: session.serverHttpBaseUrl, operationContext: session.savedSecretOperationContext }),
      };
    }
    if (!externalActionAccountId) return refuse('installed_account_unavailable');
    const requester = ingress.callerInputAuthorization && installationId
      ? readAdmittedRequesterAccountReadRuntime({ ingress, serverId: finiteServerId,
        machineId: registeredMachineId, installationId, isInstalledCurrent: isCurrent }) : null;
    if (ingress.callerInputAuthorization && !requester) {
      throw createRpcCallError({ error: 'project_requester_credentials_unavailable', errorCode: 'project_requester_credentials_unavailable' });
    }
    if (requester && installationId && isRestrictedProjectScriptBindingV1(requester.accountAuthorization.binding)) {
      const { accountAuthorization, accountId, isCurrent: runtimeCurrent } = requester;
      const rows = accountAuthorization.requesterAccountProjection?.projectRequestRows?.sent;
      const ref = rows?.workspaceRefs[0];
      if (!rows || !ref) return refuse('project_requester_credentials_unavailable');
      const requesterIdentity = selectHostRequesterExecutionIdentity({ rpcContext: ingress,
        hostHomeServerIdentityId: accountAuthorization.binding.serverIdentityId, hostCustodianAccountId: externalActionAccountId,
        hostExecutionTarget: { machineId: registeredMachineId, installationId } });
      if (requesterIdentity.kind !== 'isolated' || !requesterIdentity.separationRequired) {
        throw createRpcCallError({ error: 'agent_isolation_unavailable', errorCode: 'agent_isolation_unavailable' });
      }
      // This invocation selects its checkout on this installation. The finite runner
      // uses its ordinary primary defaults without opening any Account preferences.
      const preferenceRows = { ...rows, setups: [{ key: { kind: 'project-organization' as const, ...projectWorkspaceRefV1(ref) }, value: { executionSettings: { [ref.id]: null } } }] };
      return { ...ports, ...requester, ...nativeRuntime(runtimeCurrent, accountId, null, true), requesterIdentity,
        resolveWorkspaceExecutionConfig: async () => createSentWorkspaceExecutionConfigClientV1(preferenceRows, runtimeCurrent) };
    }
    const currentCredentials = requester ? null : await readStoredCredentialsForServerId(finiteServerId).catch(() => null);
    if (!requester && (!currentCredentials || !sameStartedSignIn(credentials, currentCredentials)) || !await isCurrent()) return refuse('installed_credentials_not_current');
    const requesterContext = requester ? readRequesterAccountActionContext(requester.accountAuthorization) : null;
    if (requester && (!requesterContext || !await (requesterContext.isCustodyCurrent ?? requesterContext.isCurrent)())) return refuse('requester_context_not_current');
    const runtimeCurrent = requesterContext?.isCustodyCurrent
      ? async () => await isCurrent() && await requesterContext.isCustodyCurrent!() && await isCurrent()
      : requester?.isCurrent ?? isCurrent;
    const workerCredentials = requesterContext?.credentials ?? currentCredentials;
    if (!workerCredentials) return refuse('worker_credentials_unavailable');
    const accountAccess = requester ?? (currentCredentials ? { serverId: finiteServerId, machineId: registeredMachineId,
      accountId: externalActionAccountId, credentials: currentCredentials, serverHttpBaseUrl: finiteServerHttpBaseUrl } : null);
    if (!accountAccess) return refuse('account_access_unavailable');
    // Account rows retain their local profile qualifier. Event sources match
    // the portable Home identity already bound by the receiving transport.
    const observationServerIdentityId = requester?.accountAuthorization.binding.serverIdentityId
      ?? (await resolveCurrentMachineExecutionOriginContext(ingress.signal))?.serverIdentityId ?? null;
    // Load while the original ingress still owns requester custody; publication
    // captures that context synchronously before its first network await.
    const reportPublicationUnavailable = (error: unknown) => {
      const code: unknown = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
      logger.warn('[DAEMON RUN] Requester Host Event projection unavailable (ignored)', {
        code: typeof code === 'string' ? code : 'automation_event_host_evidence_unavailable',
      });
    };
    const requesterPublisher = requester
      ? await import('@/plugins/runtime/automations/requesterMachineServicePublication')
        .then(module => module.publishRequesterMachineServiceObservation)
        .catch(error => { reportPublicationUnavailable(error); return null; }) : null;
    const publishRequesterObservation: ProjectFiniteActionRuntime['publishMachineServiceObservation'] = requester
      ? observation => {
        if (!requesterPublisher) return;
        const operationId = observation.kind === 'worktreeCreated' ? observation.creation.operationId
          : observation.kind === 'worktreeRemoved' ? observation.removal.operationId
          : (observation.kind === 'projectSetupSettled' || observation.kind === 'projectScriptFailed') ? observation.settlement.operationId
          : observation.kind === 'backup' ? observation.operationId : undefined;
        if (!operationId) return;
        const operation = ports.operationRuntime.store.get({ accountId: accountAccess.accountId, machineId: registeredMachineId }, operationId);
        // `action.invoke` is the signed root for a contributed Action routed
        // to this native owner; the operation retains the nested effect id.
        if (operation?.requestId !== requester.accountAuthorization.binding.requestId
          || (operation.actionId !== requester.accountAuthorization.binding.actionId
            && requester.accountAuthorization.binding.actionId !== 'action.invoke')) return;
        void requesterPublisher({ publisherCredentials: credentials, authorization: requester.accountAuthorization,
          observation: { ...observation, serverId: requester.accountAuthorization.binding.serverIdentityId } })
          .catch(reportPublicationUnavailable);
      } : undefined;
    // This computer can't open an encrypted requester's saved places. Their own device sent them with the request.
    const sentRows = requester?.accountAuthorization.requesterAccountProjection?.projectRequestRows?.sent;
    const binding = requester?.accountAuthorization.binding;
    // Otherwise a Session's own start uses the Project its person's device sealed into that Session.
    const sessionId = !sentRows && binding?.sessionActionOrigin?.caller.kind === 'session'
      && binding.accountEncryptionMode === 'e2ee' && binding.accountId !== binding.custodianAccountId
      ? readOriginalRequesterSessionCustodyId(binding) : null;
    const { createWorkspaceSyncWorkerPreparation } = await import('@/workspaces/sync/workspaceSyncPreparation');
    return { ...ports, ...accountAccess, ...nativeRuntime(runtimeCurrent, accountAccess.accountId, observationServerIdentityId),
      ...(requester && publishRequesterObservation ? {
        publishMachineServiceObservation: publishRequesterObservation,
        publishSetupSettlement: (settlement: Parameters<NonNullable<ProjectFiniteActionRuntime['publishSetupSettlement']>>[0]) => publishRequesterObservation({ kind: 'projectSetupSettled',
          serverId: requester.accountAuthorization.binding.serverIdentityId, machineId: registeredMachineId, occurredAt: Date.now(),
          settlement: { ...settlement, workspace: workspaceAddressFromRefV1(settlement.workspace) } }),
      } : {}),
      ...(!requester ? { resolveSecretEnvironment: async (bindings, signal) => {
        if (!bindings) return undefined;
        const [{ bootstrapAccountSettingsContext }, { createInvocationSavedSecretOperationContextV1 }] = await Promise.all([
          import('@/settings/accountSettings/bootstrapAccountSettingsContext'),
          import('@/settings/secrets/savedSecretOperationContext'),
        ]);
        return await runWithServerHttpBaseUrl(accountAccess.serverHttpBaseUrl, async () => {
          const snapshot = await bootstrapAccountSettingsContext({ credentials: workerCredentials, signal,
            mode: 'blocking', publication: 'invocation', honorAccountSettingsModeEnv: false });
          const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: workerCredentials, snapshot,
            machineAdmission: ingress.machineAdmission, secretSources: params.plugins?.secretSources,
            serverHttpBaseUrl: accountAccess.serverHttpBaseUrl, isCurrent: runtimeCurrent });
          return await secretEnvironment(operationContext, bindings, signal);
        });
      } } satisfies Pick<ProjectFiniteActionRuntime, 'resolveSecretEnvironment'> : {}),
      inspectSourceProjectManifest: async input => {
        const { createProjectFiniteSourceManifestInspector } = await import('./createDaemonMachineBootstrapRuntime');
        return await createProjectFiniteSourceManifestInspector({
          credentials: workerCredentials, serverId: accountAccess.serverId,
          serverHttpBaseUrl: accountAccess.serverHttpBaseUrl,
          accountId: accountAccess.accountId, ingress })(input);
      },
      ...createWorkspaceSyncWorkerPreparation({ serverId: finiteServerId,
        serverHttpBaseUrl: accountAccess.serverHttpBaseUrl, targetMachineId: registeredMachineId,
        credentials: workerCredentials,
        ...(requester ? { authorization: requester.accountAuthorization } : {}),
        prepareBetween: (request, signal, admittedRoute) => params.prepareBetween(request, signal, requester ? ingress : undefined, admittedRoute) }),
      ...(requester && binding && sessionId ? { readSessionServiceProject: sessionServiceProject({
        sessionId, accountId: binding.accountId, installationId, homeId: binding.serverIdentityId,
        serverHttpBaseUrl: requester.serverHttpBaseUrl,
      }) } : {}),
      resolveWorkspaceExecutionConfig: sentRows ? async () => createSentWorkspaceExecutionConfigClientV1(sentRows, runtimeCurrent) : workspaceExecutionConfig({
        credentials: requesterContext?.credentials ?? currentCredentials,
        serverHttpBaseUrl: accountAccess.serverHttpBaseUrl,
        ...(requesterContext ? { operationContext: requesterContext.savedSecretOperationContext } : {}),
        ...(requester ? { createRequesterHeaders: async (request, signal) => await requester.accountAuthorization
          .requesterHttpProjection!.createRequestHeaders({ effectActionId: request.effectActionId, method: request.method,
            path: request.path, ...(request.body === undefined ? {} : { body: request.body }), signal }) } : {}),
      }),
    };
  };
  return Object.assign(resolve, {
    async scopedLaunchPorts(ports: Parameters<typeof resolve>[0], signal: AbortSignal) {
      const current = async () => !signal.aborted && await isCurrent();
      if (!await current()) return null;
      return { ...ports, isCurrent: current, serverId: finiteServerId, machineId: registeredMachineId,
        serverHttpBaseUrl: params.finiteServerHttpBaseUrl, workerAdmission: admission,
        nativeIo: params.nativeIo.commandIo, environmentIo: params.nativeIo.environmentIo,
        agentIsolation: params.agentIsolation, successHomeDir: params.successHomeDir };
    },
  });
}
