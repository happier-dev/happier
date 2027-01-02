import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { normalizeWorkspaceRootPathV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_EXPORT_ACTION_ID_V1, ARTIFACT_GET_ACTION_ID_V1, ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1, ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import type { ArtifactHostActionInvocationV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import type { CliMachineActionCall } from './machineTransport';
import type { CliProjectAdmission } from './projectAdmission';
import type { CliActionDepsParams } from './types';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { ARTIFACT_SOURCE_OUTSIDE_FOLDER_ERROR_V1, artifactSavedByFromActionContextV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { createArtifactAccessActionsV1 } from '@happier-dev/protocol/actions/executor/artifactAccessActions';
import { createWidgetSurfaceArtifactPortV1, readWidgetSurfaceArtifactV1, WIDGET_SURFACE_ARTIFACT_KIND_V1, WidgetAreaMutationErrorV1 } from '@happier-dev/protocol/widgets/widgetSurfaceArtifactV1';
import type { CliWidgetActionDeps } from './widgets';
import type { AccountArtifactStore, ArtifactRequestAuthorizationHeaders } from '@/api/artifacts/accountArtifactStore';
import type { ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { prepareAccountRoleArtifactDeletionV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import { createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import type { createCliArtifactActions } from '../artifactActions';
import { configuration } from '@/configuration';
import { isHomeAdmittedPresentUserHostInvocation, isTypedTerminalCommand } from '@happier-dev/protocol/actions/invocationAuthority';
import { isOriginalCliActionContext } from './terminalClientActions';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readRequesterDeploymentArtifactStore } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext, resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createRequesterSettingsUnavailableError } from '@/settings/secrets/savedSecretOperationContext';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { PROJECT_SETUP_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isUnapprovedWorkForAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { ArtifactReturnPublicationV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { RETURNED_ITEM_ARTIFACT_KIND_V1, ReturnedItemArtifactHeaderV1Schema, type ReturnedItemReferenceV1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import { publishReturnedArtifact } from '../publishReturnedArtifact';

type PrepareArtifactWorkspacePublication = NonNullable<ActionExecutorDeps['prepareArtifactWorkspacePublication']>;
type RoleSettingsCustody = Readonly<{
  readRawRoleSettings: ((options?: Readonly<{ requireCurrentNetwork: boolean; signal?: AbortSignal }>) => Promise<Readonly<Record<string, unknown>>>) | undefined;
  mutateRawAccountSettings: Parameters<typeof prepareAccountRoleArtifactDeletionV1>[0]['mutateRawAccountSettings'];
}>;

export function createCliArtifactsActionDeps(
  params: Pick<CliActionDepsParams, 'machineActionDirectTargetTransport' | 'onPublicLinkIssued' | 'consumeArtifactSignedInLinkSecret' | 'onArtifactSignedInLinkOpened' | 'credentials' | 'happyHomeDir' | 'isCredentialCurrent' | 'savedSecretOperationContext' | 'serverHttpBaseUrl' | 'serverId'
    | 'serverIdentityId'>,
  { artifactCallerContext, callMachineAction, homeAccountId, roleSettingsCustody, createRoleSettingsCustody, resolveServerRequestHeaders, resolveWorkspacePublishCaller, roleArtifactStore, readWidgetTitles, widgetAccountScope, isWidgetScopeCurrent, projectHomeAdmission }: Readonly<{
    artifactCallerContext: (context: ActionExecutorContext) => ActionExecutorContext;
    callMachineAction: CliMachineActionCall;
    homeAccountId: string | null;
    roleSettingsCustody: RoleSettingsCustody;
    createRoleSettingsCustody: (operation: CliActionDepsParams['savedSecretOperationContext']) => RoleSettingsCustody;
    resolveServerRequestHeaders: (context: ActionExecutorContext | undefined, effectActionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
    resolveWorkspacePublishCaller: import("../publishArtifactFromWorkspaceFile").ResolveWorkspacePublishCaller;
    roleArtifactStore: ReturnType<typeof createCredentialedAccountArtifactStore> | undefined;
    readWidgetTitles: CliWidgetActionDeps['readWidgetTitles'];
    widgetAccountScope: NonNullable<ActionExecutorDeps['widgetAccountScope']>;
    isWidgetScopeCurrent: CliWidgetActionDeps['isWidgetScopeCurrent'];
    projectHomeAdmission: CliProjectAdmission['projectHomeAdmission'];
  }>,
): Pick<ActionExecutorDeps, 'allocateLibraryArtifactId' | 'artifactAction' | 'artifactAccessAction' | 'sharedArtifactFolderAction' | 'prepareArtifactWorkspacePublication'> & {
  publishReturnedItem: (item: ReturnedItemReferenceV1, publication: ArtifactReturnPublicationV1, context: ActionExecutorContext) =>
    Promise<Awaited<ReturnType<typeof publishReturnedArtifact>> | Readonly<{ ok: false; errorCode: string; error: string }>>;
  recordArtifactReturn: (input: Omit<Parameters<AccountArtifactStore['recordReturn']>[0], 'savedBy'>, context: ActionExecutorContext) =>
    Promise<Awaited<ReturnType<AccountArtifactStore['recordReturn']>> | Readonly<{ ok: false; errorCode: string; error: string }>>;
} {
  const resolveArtifactCaller = async (caller: ActionExecutorContext, actionId: ArtifactHostActionInvocationV1['actionId'], isPrivateReturn = false) => {
    const callerContext = artifactCallerContext(caller);
    if (isPrivateReturn && isUnapprovedWorkForAnotherPersonV1(callerContext)) {
      return { ok: false as const, errorCode: 'permission_denied', error: 'permission_denied' };
    }
    const authorization = caller.externalActionExecutionAuthorization;
    const expectedHomeServerId = caller.artifactBinaryTransfer?.expectedHomeServerId;
    if (expectedHomeServerId !== undefined) {
      const admittedHome = authorization?.binding.serverIdentityId ?? caller.serverIdentityId ?? params.serverId;
      const { resolveAdmittedServerProfileHomeIdentityId } = await import('@/server/serverProfiles');
      if (!admittedHome || !await resolveAdmittedServerProfileHomeIdentityId(admittedHome, expectedHomeServerId)) {
        return { ok: false as const, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
      }
    }
    const setupAccess = authorization?.binding.actionId === PROJECT_SETUP_SET_ACTION_ID_V1
      || (authorization?.binding.actionId === PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1 && actionId === ARTIFACT_GET_ACTION_ID_V1);
    const handoff = caller.artifactBinaryTransfer?.scheduledMediaHandoff;
    // Work admitted for another Account (a recipient's pinned Action on this
    // Machine) reads with that requester's captured store, as deployment and
    // transfer do; the installed Account's material is never substituted.
    const foreignRequester = authorization !== undefined && authorization.binding.accountId !== homeAccountId;
    const signedPluginArtifact = authorization !== undefined && 'credentialId' in authorization.binding
      && authorization.binding.actionId === ACTION_INVOKE_ACTION_ID_V1 && authorization.binding.contributedActionId !== undefined
      && (actionId === 'artifact.get' || actionId === 'artifact.create' || actionId === 'artifact.update');
    const signedJoin = actionId === 'artifact.public_link.join' && authorization !== undefined;
    const needsForeignContent = foreignRequester && actionId !== ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1;
    const requesterStore = setupAccess || needsForeignContent || signedJoin || signedPluginArtifact || (expectedHomeServerId !== undefined && authorization) || handoff && authorization?.binding.accountId === handoff.request.requesterAccountId
      ? readRequesterDeploymentArtifactStore(authorization) : null;
    if (setupAccess && !requesterStore) return { ok: false as const, errorCode: 'project_requester_authority_unavailable', error: 'project_requester_authority_unavailable' };
    // Signed acceptance changes revision attribution at Home without opening Artifact content.
    if (!requesterStore && (signedPluginArtifact || needsForeignContent && authorization?.binding.accountEncryptionMode !== 'plain'))
      return { ok: false as const, errorCode: 'artifact_encryption_material_unavailable', error: 'artifact_encryption_material_unavailable' };
    if (foreignRequester && !requesterStore && (isPrivateReturn || actionId === ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1))
      return { ok: false as const, errorCode: 'requester_account_context_unavailable', error: 'requester_account_context_unavailable' };
    if (handoff && handoff.request.requesterAccountId !== homeAccountId && !requesterStore)
      return { ok: false as const, errorCode: 'artifact_encryption_material_unavailable', error: 'artifact_encryption_material_unavailable' };
    if (expectedHomeServerId !== undefined && !requesterStore
      && (authorization || caller.externalActionCredential
        || caller.runtimeAccountId && caller.runtimeAccountId !== homeAccountId)) {
      return { ok: false as const, errorCode: 'artifact_encryption_material_unavailable', error: 'artifact_encryption_material_unavailable' };
    }
    const store = requesterStore ?? roleArtifactStore;
    if (!store) return { ok: false as const, errorCode: 'not_authenticated', error: 'not_authenticated' };
    // The captured content owner also supplies new revision attribution.
    const context = { ...callerContext,
      ...(requesterStore && authorization ? { runtimeAccountId: authorization.binding.accountId } : {}) };
    return { ok: true as const, store, requesterStore, context, signedPluginArtifact, authorization, foreignRequester };
  };
  const resolveHostedPublication = async (input: Parameters<PrepareArtifactWorkspacePublication>[0],
    context: ActionExecutorContext): Promise<NonNullable<ActionExecutorContext['admittedArtifactWorkspace']>> => {
    const forbidden = () => createActionExecuteFailureError({
      ok: false, errorCode: 'artifact_source_forbidden', error: 'artifact_source_forbidden',
    });
    const caller = await resolveWorkspacePublishCaller(context, { hostedPreparation: true });
    if (!caller?.sessionId) throw forbidden();
    const placement = { sessionId: caller.sessionId, machineId: caller.machineId,
      requiresManagedTarget: caller.requiresManagedTarget === true };
    if (context.approvedActionReplay?.artifactId) {
      // The approval owner verifies the prepared folder. The registry now supplies only where to reach it.
      if (!input.workspace || input.workspace.machineId !== caller.machineId) throw forbidden();
      return { ...placement, directory: input.workspace.rootPath };
    }
    if (input.workspace) {
      const expected = normalizeWorkspaceRootPathV1(caller.directory);
      if (input.workspace.machineId !== caller.machineId || !expected
        || normalizeWorkspaceRootPathV1(input.workspace.rootPath) !== expected) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'artifact_source_forbidden', error: ARTIFACT_SOURCE_OUTSIDE_FOLDER_ERROR_V1 });
      }
    }
    return { ...placement, directory: caller.directory };
  };
  const prepareArtifactWorkspacePublication: PrepareArtifactWorkspacePublication = async (input, context) => {
    const binding = context.externalActionExecutionAuthorization?.binding;
    if (!binding || binding.accountId === binding.custodianAccountId) return null;
    const admitted = await resolveArtifactCaller(context, ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1);
    if (!admitted.ok) return admitted;
    try {
      const workspace = await resolveHostedPublication(input, admitted.context);
      return {
        input: { ...input, workspace: { machineId: workspace.machineId, rootPath: workspace.directory } },
        context: { ...admitted.context, admittedArtifactWorkspace: workspace, originalActionEnvelope: undefined },
      };
    } catch (error) {
      const failure = readActionFailureEnvelope(error);
      if (!failure) throw error;
      return failure;
    }
  };
  return {
    prepareArtifactWorkspacePublication,
    publishReturnedItem: async (item, publication, context) => {
      const admitted = await resolveArtifactCaller(context, ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1, true);
      if (!admitted.ok) return admitted;
      const header = ReturnedItemArtifactHeaderV1Schema.safeParse({
        kind: RETURNED_ITEM_ARTIFACT_KIND_V1, title: item.kind === 'source_item' ? item.title : item.url, item,
      });
      if (!header.success) return { ok: false as const, errorCode: 'invalid_arguments', error: 'invalid_arguments' };
      const publish = () => publishReturnedArtifact({
        store: admitted.store, publication, signal: context.signal,
        savedBy: artifactSavedByFromActionContextV1(admitted.context),
        checks: header.data.item.kind === 'source_item' ? header.data.item.checks : undefined,
        readContent: () => ({
          header: header.data,
          body: '',
        }),
      });
      return params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, publish) : publish();
    },
    recordArtifactReturn: async (input, context) => {
      const admitted = await resolveArtifactCaller(context, ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1, true);
      if (!admitted.ok) return admitted;
      const record = () => admitted.store.recordReturn({ ...input, savedBy: artifactSavedByFromActionContextV1(admitted.context) });
      return params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, record) : record();
    },
    allocateLibraryArtifactId: async (context, source) => {
      const admitted = await resolveArtifactCaller(context, ARTIFACT_CREATE_ACTION_ID_V1);
      if (!admitted.ok) throw createActionExecuteFailureError(admitted);
      const authorizationHeaders: ArtifactRequestAuthorizationHeaders | undefined =
        context.externalActionCredential || context.externalActionExecutionAuthorization ? async request => {
          const headers = resolveServerRequestHeaders(admitted.context, ARTIFACT_CREATE_ACTION_ID_V1, request);
          if (!headers) throw Object.assign(new Error('execution_not_authorized'), { code: 'execution_not_authorized' });
          return { ...headers };
        } : undefined;
      const allocate = () => admitted.store.allocateLibraryArtifactId(source, { signal: context.signal, authorizationHeaders });
      return params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, allocate) : allocate();
    },
    artifactAction: async (args) => {
      const admitted = await resolveArtifactCaller(args.context, args.actionId, 'returnPublication' in args && args.returnPublication !== undefined);
      if (!admitted.ok) return admitted;
      const { context, store, requesterStore, signedPluginArtifact, authorization, foreignRequester } = admitted;
      const binding = authorization?.binding;
      const foreignHost = binding !== undefined && binding.accountId !== binding.custodianAccountId;
      if (foreignHost && args.actionId === ARTIFACT_EXPORT_ACTION_ID_V1 && binding.sessionActionOrigin) {
        return { ok: false, errorCode: 'artifact_source_forbidden', error: 'artifact_source_forbidden' };
      }
      const { createCliArtifactActions } = await import("../artifactActions");
      const execute = createCliArtifactActions({ store, signedPluginArtifact, onPublicLinkIssued: params.onPublicLinkIssued,
        refreshDesignCloudPublication: async (input, context, signal, authorizationHeaders) => {
          const requester = context.actionRequestAttributionV1?.requester;
          const carried = readRequesterAccountActionTransportContext(context.externalActionExecutionAuthorization);
          const credentials = carried?.credentials ?? params.credentials;
          const endpoint = carried?.serverHttpBaseUrl ?? params.serverHttpBaseUrl;
          const homeId = carried?.authorization.binding.serverIdentityId ?? params.serverIdentityId ?? params.serverId;
          const { resolveAdmittedServerProfileHomeIdentityId } = await import('@/server/serverProfiles');
          if (!requester || !credentials || !endpoint || !homeId
            || readAccountIdFromToken(credentials.token) !== requester.accountId
            || (!requesterStore && requester.accountId !== homeAccountId)
            || !await resolveAdmittedServerProfileHomeIdentityId(homeId, requester.serverId)
            || (carried ? !await carried.isCurrent() : params.isCredentialCurrent && !await params.isCredentialCurrent())) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'requester_account_context_unavailable',
              error: 'requester_account_context_unavailable' });
          }
          const { refreshCliDesignCloudPublication } = await import('./designCloudRefresh');
          return await refreshCliDesignCloudPublication({
            artifactId: input.artifactId, shareId: input.shareId, destination: input.cloudDestination, store,
            requester: { accountId: requester.accountId, homeId, endpoint, token: credentials.token },
            happyHomeDir: params.happyHomeDir, authorizationHeaders, signal,
          });
        },
        consumeArtifactSignedInLinkSecret: params.consumeArtifactSignedInLinkSecret,
        consumeSavedArtifactSignedInLinkSecret: async (selection, signal) => {
          const refuse = (errorCode: string) => createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, effectAttempted: false });
          if (!params.credentials || (args.context.externalActionCredential && !authorization))
            throw refuse('client_required');
          const { credentials, operation } = resolveRequesterSavedSecretActionCustody({ authorization,
            credentials: params.credentials, operationContext: params.savedSecretOperationContext });
          const requester = authorization?.binding.accountId ?? args.context.machineAdmission?.actorAccountId
            ?? args.context.runtimeAccountId ?? homeAccountId;
          if (!requester || readAccountIdFromToken(credentials.token) !== requester
              || (!authorization && requester !== homeAccountId)) throw refuse('client_required');
          const { readSavedSecretMaterializerForOperation, SavedSecretOperationAdmissionError,
            withExactSavedSecretResourceForOperation } = await import('@/settings/secrets/savedSecretCatalogRead');
          try {
            if (!operation) {
              // A standalone CLI command has the admitted Account credential and no retained catalog.
              const reference = parseSavedSecretRefV1(selection.ref);
              if (authorization || reference.kind !== 'shared_resource') throw refuse('client_required');
              if (params.isCredentialCurrent && !await params.isCredentialCurrent()) throw refuse('client_required');
              const value = await withExactSavedSecretResourceForOperation({
                credentials, serverHttpBaseUrl: resolveServerHttpBaseUrl(), resourceId: reference.resourceId,
                expectedRevision: selection.resourceRevision, signal, isCurrent: () => !signal?.aborted,
              }, material => material.value);
              if (params.isCredentialCurrent && !await params.isCredentialCurrent()) throw refuse('client_required');
              return value;
            }
            const { materializer } = await readSavedSecretMaterializerForOperation({
              expectedScopeKey: resolveAccountSettingsScopeKey(credentials), operationContext: operation,
              references: [{ ref: selection.ref, revision: selection.resourceRevision }], signal,
            });
            const resolved = materializer.resolve(selection.ref);
            if (resolved.status === 'ready') return resolved.value;
            const { savedSecretOperationAdmissionReason } = await import('@/settings/secrets/savedSecretCatalog');
            throw refuse(savedSecretOperationAdmissionReason(resolved.status));
          } catch (error) {
            if (error instanceof SavedSecretOperationAdmissionError) throw refuse(error.reason);
            throw error;
          }
        },
        onArtifactSignedInLinkOpened: params.onArtifactSignedInLinkOpened,
        authorizationHeaders: (context, effectActionId) => async request => {
          const headers = resolveServerRequestHeaders(context, effectActionId, request);
          if (!headers) throw Object.assign(new Error('execution_not_authorized'), { code: 'execution_not_authorized' });
          return { ...headers };
        },
        beforeDelete: async ({ artifactId, expectedRevision, admittedArtifactKind, signal }) => {
          signal?.throwIfAborted();
          const requester = readRequesterAccountActionContext(authorization);
          const settings = requester?.accountSettingsContext
            ? createRoleSettingsCustody(requester.savedSecretOperationContext)
            : requester || foreignRequester ? null : roleSettingsCustody;
          let targetRead: ReturnType<typeof store.read> | undefined;
          const readTarget = () => targetRead ??= store.read(artifactId, { signal, includeSharedAudience: false });
          await prepareAccountRoleArtifactDeletionV1({
            artifactId, expectedRevision, admittedArtifactKind, signal, accountId: authorization?.binding.accountId ?? homeAccountId,
            rawSettings: async () => {
              if (!settings) {
                // A sealed requester may own the Artifact without making its Settings available here.
                requester?.savedSecretOperationContext.readSnapshot();
                throw createRequesterSettingsUnavailableError('requester_account_settings', REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1);
              }
              if (!settings.readRawRoleSettings) {
                throw Object.assign(new Error('account_settings_content_unavailable'), { code: 'account_settings_content_unavailable' });
              }
              const rawSettings = await settings.readRawRoleSettings({ requireCurrentNetwork: true, signal });
              signal?.throwIfAborted();
              return rawSettings;
            },
            mutateRawAccountSettings: settings?.mutateRawAccountSettings,
            readTargetArtifactRevision: async () => {
              const artifact = await readTarget();
              signal?.throwIfAborted();
              return artifact?.revision;
            },
            readTargetArtifactKind: async () => {
              const artifact = await readTarget();
              signal?.throwIfAborted();
              return typeof artifact?.header.kind === 'string' ? artifact.header.kind : undefined;
            } });
        }, resolvePublishCaller: async (context, workspace) => {
          if (foreignHost && args.actionId === ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1 && !('returnPublication' in args && args.returnPublication)) {
            return await resolveWorkspacePublishCaller(context, { hostedEffect: true });
          }
          const write = args.actionId === ARTIFACT_EXPORT_ACTION_ID_V1;
          if (!workspace) {
            // The person's own typed command may name one of their Sessions. It only says where: the request stays theirs.
            const localTerminal = !configuration.isDaemonProcess && isOriginalCliActionContext(context)
              && context.authority !== 'account_automation';
            const signedCliExport = args.actionId === ARTIFACT_EXPORT_ACTION_ID_V1
              && !foreignRequester && context.surface === 'cli'
              && (isTypedTerminalCommand(context, ARTIFACT_EXPORT_ACTION_ID_V1)
                || isHomeAdmittedPresentUserHostInvocation(context, ARTIFACT_EXPORT_ACTION_ID_V1));
            if (!context.approvedActionReplay && (localTerminal || signedCliExport)) {
              return await resolveWorkspacePublishCaller({ ...context, actionCaller: { kind: 'host' } }, { reviewedWorkspaceSessionId: context.defaultSessionId ?? undefined, write });
            }
            const origin = context.approvedActionReplay?.origin;
            const reviewedWorkspaceSessionId = (args.actionId === ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1
              || args.actionId === ARTIFACT_EXPORT_ACTION_ID_V1)
              && origin?.caller.kind === 'host' && origin.accountId === homeAccountId
              ? origin.sessionId : undefined;
            return await resolveWorkspacePublishCaller(context, { reviewedWorkspaceSessionId, write });
          }
          return await resolveWorkspacePublishCaller(context, { write,
            explicitWorkspace: { machineId: workspace.machineId, rootPath: workspace.rootPath, directory: workspace.rootPath },
          });
        },
        forwardWorkspacePublication: async (input, context, signal) => {
          // The existing Machine Action owns acquisition and publication. Never
          // copy from the invoking Session or create another Account publisher.
          if (params.machineActionDirectTargetTransport?.machineId === input.workspace.machineId
            || context.externalActionExecutionAuthorization?.binding.machineId === input.workspace.machineId)
            return { ok: false, errorCode: 'artifact_source_unavailable', error: 'artifact_source_unavailable' };
          const target = { kind: 'machine' as const, machineId: input.workspace.machineId };
          const method = getActionSpec('artifact.publish_from_file').bindings?.rpcMethod;
          if (!method) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          return await callMachineAction({ machineId: input.workspace.machineId,
            serverId: context.serverId ?? params.serverId, method,
            request: createTargetedActionRpcRequestV1(input, target, context),
            context: { ...context, externalActionTarget: target },
            authority: context.authority, authorization: context.rpcSessionAuthorization,
            effectActionId: 'artifact.publish_from_file', exactMachine: true,
            ...(signal ? { signal } : {}), timeoutMs: null });
        } });
      return params.serverHttpBaseUrl
        ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => execute({ ...args, context }))
        : execute({ ...args, context });
    },
    sharedArtifactFolderAction: async ({ actionId, input, context, shares }) => {
      const wrongHome = await projectHomeAdmission(context.serverId ?? undefined, context);
      if (wrongHome) return wrongHome;
      const authorization = context.externalActionExecutionAuthorization;
      const requester = authorization?.binding.accountId ?? context.externalActionCredential?.accountId
        ?? context.runtimeAccountId ?? homeAccountId;
      const signed = authorization !== undefined || context.externalActionCredential !== undefined;
      const requesterStore = readRequesterDeploymentArtifactStore(authorization);
      const store = requesterStore ?? roleArtifactStore;
      if (!store || !requester || (!signed && requester !== homeAccountId)) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      const authorizationHeaders: ArtifactRequestAuthorizationHeaders | undefined = signed ? async request => {
        const headers = resolveServerRequestHeaders(context, actionId, request);
        if (!headers) throw Object.assign(new Error('execution_not_authorized'), { code: 'execution_not_authorized' });
        return { ...headers };
      } : undefined;
      const execute = () => store.executeSharedFolderAction(actionId, input, {
        signal: context.signal, authorizationHeaders, shares,
        keyholder: requesterStore !== null || requester === homeAccountId,
      });
      return params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, execute) : execute();
    },
    artifactAccessAction: async (args) => {
      if (!roleArtifactStore) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      const authorizationHeaders: ArtifactRequestAuthorizationHeaders | undefined =
        args.context.externalActionCredential || args.context.externalActionExecutionAuthorization ? async request => {
          const headers = resolveServerRequestHeaders(args.context, args.actionId, request);
          if (!headers) throw Object.assign(new Error('execution_not_authorized'), { code: 'execution_not_authorized' });
          return { ...headers };
        } : undefined;
      const options = authorizationHeaders ? { authorizationHeaders } : undefined;
      const artifactAccessAction = createArtifactAccessActionsV1({
        read: (artifactId, readOptions) => roleArtifactStore.read(artifactId, { ...readOptions,
          ...(authorizationHeaders ? { authorizationHeaders, includeSharedAudience: false } : {}) }),
        prepareSharing: async (resource, signal) => {
          if (resource.header.kind !== WIDGET_SURFACE_ARTIFACT_KIND_V1) return;
          if (typeof resource.body !== 'string') throw new WidgetAreaMutationErrorV1('invalid_widget_area_record');
          const layout = readWidgetSurfaceArtifactV1({ artifactId: resource.artifactId, header: resource.header, body: resource.body });
          if (!layout) throw new WidgetAreaMutationErrorV1('invalid_widget_area_record');
          const scope = widgetAccountScope();
          if (!scope || !(scope.isSameServerId?.(layout.surface.serverId) ?? scope.serverId === layout.surface.serverId)) {
            throw new WidgetAreaMutationErrorV1('widget_area_owner_mismatch');
          }
          const isCurrent = () => {
            const current = widgetAccountScope();
            return current?.serverId === scope.serverId && current.accountId === scope.accountId
              && isWidgetScopeCurrent();
          };
          const transport = createAcknowledgedAccountArtifactTransport({
            read: (id, readOptions) => roleArtifactStore.read(id, { ...readOptions, ...options,
              prepareRecipients: false, includeSharedAudience: false }),
            create: input => roleArtifactStore.create({ ...input, ...options }),
            update: input => roleArtifactStore.update({ ...input, ...options }),
          });
          await createWidgetSurfaceArtifactPortV1(transport, {
            surface: { ...layout.surface, artifactId: resource.artifactId }, isCurrent,
            readTitles: (instances, signal) => readWidgetTitles(instances, signal, authorizationHeaders),
          }).prepareSharing(signal);
        },
        transport: {
          list: (input, signal) => roleArtifactStore.accessGrants.list(input, signal, options),
          set: (input, signal, shares) => roleArtifactStore.accessGrants.set(input, signal, { ...options, shares }),
          remove: (input, signal, shares) => roleArtifactStore.accessGrants.remove(input, signal, { ...options, shares }),
        },
      });
      return params.serverHttpBaseUrl
        ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => artifactAccessAction(args)) : artifactAccessAction(args);
    },
  };
}
