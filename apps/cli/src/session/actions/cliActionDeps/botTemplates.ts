import { randomUUID } from 'node:crypto';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readSelectedOwnSessionCaptureRequestsV1 } from '@happier-dev/protocol/workflows';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { executeItemShareActionV1 } from '@happier-dev/protocol/actions/executor/itemShares';
import { ArtifactAccessActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { createBotTemplateActionExecuteV1 } from '@happier-dev/protocol/bots/templates/botTemplateOperations';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { createAcknowledgedAccountArtifactTransport, type ArtifactRequestAuthorizationHeaders,
  type createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { requireExternalActionHeaders } from '@/api/externalActionHeaderRefusal';
import type { CliSessionActionTransport } from '@/session/transport/cliActionTransport';
import type { updateSessionMetadataForTarget } from '@/session/services/updateSessionMetadataForTarget';
import type { CliActionDepsParams } from './types';
import type { PromptLibraryStackActionPortV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { readRequesterDeploymentArtifactStore } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';

const refuse = (code: string): never => { throw Object.assign(new Error(code), { code }); };
const refuseArtifactAuthorization = (): never => {
  throw createActionExecuteFailureError({
    ok: false, errorCode: 'execution_not_authorized', error: 'execution_not_authorized', effectAttempted: false,
  });
};

export function createCliBotTemplateActionDeps(
  params: Pick<CliActionDepsParams, 'credentials' | 'serverHttpBaseUrl' | 'savedSecretOperationContext' | 'onPublicLinkIssued'>,
  host: Pick<CliSessionActionTransport, 'resolveTransportForSession' | 'readTransportSessionOwnerMetadata'> & Readonly<{
    artifactCallerContext(context: ActionExecutorContext): ActionExecutorContext;
    homeAccountId: string | null;
    actionHomeId: string;
    isSameActionHomeId(serverId: string): boolean;
    roleArtifactStore: ReturnType<typeof createCredentialedAccountArtifactStore> | undefined;
    registryPort?: PromptLibraryStackActionPortV1;
    itemShareRecord: NonNullable<ActionExecutorDeps['itemShareRecord']>;
    content: Pick<ActionExecutorDeps, 'skillActionExecute' | 'skillsRead'>;
    resolveServerRequestHeaders(context: ActionExecutorContext | undefined, actionId: string,
      request: Readonly<{ method: string; path: string; body?: unknown }>): Readonly<Record<string, string>> | null;
  }>,
): Pick<ActionExecutorDeps, 'botTemplateAction' | 'prepareBotTemplateInstantiation' | 'prepareBotTemplateRelease' | 'prepareBotTemplateUpdate'> {
  const ordinaryContext = (context: ActionExecutorContext): ActionExecutorContext | null => {
    const root = context.externalActionExecutionAuthorization;
    if (root && root.binding.accountId !== host.homeAccountId) return null;
    return root ? { ...context, externalActionExecutionAuthorization: undefined } : context;
  };
  const metadataHeaders = async (context: ActionExecutorContext, actionId: string):
    Promise<NonNullable<Parameters<typeof updateSessionMetadataForTarget>[0]['resolveAuthorizationHeaders']>> => {
    const root = context.externalActionExecutionAuthorization;
    if (root && 'credentialId' in root.binding) {
      return request => host.resolveServerRequestHeaders(context, actionId, request);
    }
    const accountContext = ordinaryContext(context);
    return request => accountContext ? host.resolveServerRequestHeaders(accountContext, actionId, request) : null;
  };
  const createExecute = (args: Parameters<NonNullable<ActionExecutorDeps['botTemplateAction']>>[0]) => {
    const context = args.context;
    const signal = args.signal ?? context.signal;
    const requireArtifactAccess = (caller = context) => {
      const root = caller.externalActionExecutionAuthorization;
      const isPatExecution = root && 'credentialId' in root.binding;
      const accountContext = isPatExecution ? caller : ordinaryContext(caller) ?? refuseArtifactAuthorization();
      const requesterStore = readRequesterDeploymentArtifactStore(root);
      if (!requesterStore && isPatExecution && root.binding.accountEncryptionMode === 'e2ee') {
        throw createActionExecuteFailureError({
          ok: false, errorCode: 'content_unavailable', error: 'content_unavailable', effectAttempted: false,
        });
      }
      const store = requesterStore ?? host.roleArtifactStore ?? refuse('not_authenticated');
      // The admitted Artifact store holds the original requester's credential.
      const requester = requesterStore && !isPatExecution
        ? readRequesterAccountActionTransportContext(root) ?? refuseArtifactAuthorization()
        : null;
      const authorizationHeaders: ArtifactRequestAuthorizationHeaders = async request => requester
        ? requireExternalActionHeaders(resolveExternalActionServerRequestHeaders({
          context: accountContext, effectActionId: args.actionId, ...request, daemonToken: requester.credentials.token,
        }))
        : host.resolveServerRequestHeaders(accountContext, args.actionId, request) ?? refuseArtifactAuthorization();
      return { store, authorizationHeaders };
    };
    const readOwnedSession = async (source: Readonly<{ serverId: string; sessionId: string }>) => {
      if (!host.homeAccountId || !params.credentials) return refuse('not_authenticated');
      if (!host.isSameActionHomeId(source.serverId)) return refuse('server_scope_mismatch');
      const ownerAccountId = context.runtimeAccountId ?? host.homeAccountId;
      const root = context.externalActionExecutionAuthorization;
      const sessionReadContext = root && !('credentialId' in root.binding)
        ? ordinaryContext(context) : context;
      if (!sessionReadContext) return refuse('execution_not_authorized');
      const target = await host.resolveTransportForSession(source.sessionId, signal,
        { context: sessionReadContext, actionId: args.actionId }, source);
      if (!target.ok) return refuse(target.code);
      const raw = target.rawSession;
      if (target.sessionId !== source.sessionId || raw.id !== source.sessionId
        || raw.effectiveAccess === undefined && raw.share === undefined
        || readSessionAccessProjectionRoleV1(raw) !== 'owner'
        || raw.ownerAccountId !== undefined && raw.ownerAccountId !== ownerAccountId) return refuse('session_target_unavailable');
      const metadata = host.readTransportSessionOwnerMetadata(target);
      if (!metadata) return refuse('session_target_unavailable');
      const { resolveAgentIdFromSessionMetadata } = await import('@happier-dev/agents');
      const agentId = resolveAgentIdFromSessionMetadata(metadata);
      return { metadata, revision: raw.metadataVersion, target, ownerAccountId, sessionReadContext,
        ...(typeof metadata.machineId === 'string' && agentId ? { executionTarget: { machineId: metadata.machineId, agentId } } : {}) };
    };
    return createBotTemplateActionExecuteV1({
      artifacts: createAcknowledgedAccountArtifactTransport({
        read: (artifactId, options) => {
          const { store, authorizationHeaders } = requireArtifactAccess();
          return store.read(artifactId, { ...options, authorizationHeaders });
        },
        create: input => {
          const { store, authorizationHeaders } = requireArtifactAccess();
          return store.create({ ...input, authorizationHeaders });
        },
        update: input => {
          const { store, authorizationHeaders } = requireArtifactAccess();
          return store.update({ ...input, authorizationHeaders });
        },
        delete: (artifactId, options) => {
          const { store, authorizationHeaders } = requireArtifactAccess();
          return store.delete(artifactId, { ...options, authorizationHeaders });
        },
      }),
      randomId: randomUUID,
      resolvePluginRelease: async (source, _context, _signal, purpose) => {
        const { isBundledBotTemplateSource, readBundledBotTemplate } = await import('@happier-dev/plugins-bot-templates/catalog');
        if (isBundledBotTemplateSource(source)) return readBundledBotTemplate(source, purpose) ?? refuse('source_unavailable');
        const { createCliRegistryHostV1 } = await import('@/registries/createCliRegistryHost');
        const registry = createCliRegistryHostV1({ credentials: params.credentials, port: host.registryPort, signal,
          operationContext: params.savedSecretOperationContext, actionContext: context });
        return purpose === 'update' ? registry.readBotTemplateUpdate(source.registryItem, source.contributionId)
          : registry.readBotTemplate(source.registryItem, source.contributionId);
      },
      resolveRegistryRelease: async (source, _context, _signal, purpose) => {
        const { createCliRegistryHostV1 } = await import('@/registries/createCliRegistryHost');
        const registry = createCliRegistryHostV1({ credentials: params.credentials, port: host.registryPort, signal,
          operationContext: params.savedSecretOperationContext, actionContext: context });
        return purpose === 'update' ? registry.readStoreBotTemplateUpdate(source.registryItem)
          : registry.readStoreBotTemplate(source.registryItem);
      },
      isSameServerId: (left, right) => host.isSameActionHomeId(left) && host.isSameActionHomeId(right),
      recipient: { content: host.content,
        allocateLibraryArtifactId: (caller, source) => {
          const { store, authorizationHeaders } = requireArtifactAccess(caller);
          return store.allocateLibraryArtifactId(source, { signal: caller.signal, authorizationHeaders });
        },
        reportAcceptedVersion: async (input, reportContext) => {
          const { store, authorizationHeaders } = requireArtifactAccess(reportContext);
          await store.reportTemplateAcceptedVersion(input, reportContext.signal, { authorizationHeaders });
        }, readSession: readOwnedSession, writeInstance: async (ref, instance, instanceContext, settings) => {
        const credentials = params.credentials ?? refuse('not_authenticated');
        const { createSessionStateFieldMetadataUpdater } = await import('@happier-dev/agents/session/state/metadataWriters');
        const updater = createSessionStateFieldMetadataUpdater('intent.templateInstance', instance, undefined, null);
        const { seedSessionBotSettingsV1 } = await import('@happier-dev/protocol/sessions/identity/sessionBotV1');
        const { updateSessionMetadataForTarget } = await import('@/session/services/updateSessionMetadataForTarget');
        const result = await updateSessionMetadataForTarget({ credentials, idOrPrefix: ref.sessionId,
          expectedSessionId: ref.sessionId,
          resolveAuthorizationHeaders: await metadataHeaders(instanceContext, 'template.instantiate'),
          updater: (metadata, mutation) => seedSessionBotSettingsV1(updater(metadata, mutation?.metadataRevision), settings),
          currentness: { signal: instanceContext.signal },
        });
        if (!result.ok) refuse(result.code);
      }, updateInstance: async (ref, instance, expectedInstance, instanceContext) => {
        const credentials = params.credentials ?? refuse('not_authenticated');
        const { createSessionStateFieldMetadataUpdater } = await import('@happier-dev/agents/session/state/metadataWriters');
        const updater = createSessionStateFieldMetadataUpdater('intent.templateInstance', instance, undefined, expectedInstance);
        const { updateSessionMetadataForTarget } = await import('@/session/services/updateSessionMetadataForTarget');
        const result = await updateSessionMetadataForTarget({ credentials, idOrPrefix: ref.sessionId,
          expectedSessionId: ref.sessionId,
          resolveAuthorizationHeaders: await metadataHeaders(instanceContext, args.actionId),
          updater: (metadata, mutation) => updater(metadata, mutation?.metadataRevision),
          currentness: { signal: instanceContext.signal },
        });
        if (!result.ok) refuse(result.code);
      } },
      readDraftSource: async (source, _context, messageIds) => {
        const { metadata, target, ownerAccountId, sessionReadContext } = await readOwnedSession(source);
        const { readSessionStateFieldFromMetadata, resolveAgentExecutionTargetFromSessionMetadata } = await import('@happier-dev/agents');
        const base = { draftRef: readSessionStateFieldFromMetadata(metadata, 'intent.templateDraftRef') ?? null, metadata,
          serverId: host.actionHomeId };
        if (!messageIds) return base;
        const { resolveSessionModelSelectionFromMetadata } = await import('@happier-dev/agents/session/state/metadataReaders');
        const agentTarget = resolveAgentExecutionTargetFromSessionMetadata(metadata);
        const modelSelection = agentTarget ? resolveSessionModelSelectionFromMetadata(metadata, buildBackendTargetKeyV2(agentTarget)) : null;
        const { fetchEncryptedTranscriptMessagesPage } = await import('@/session/replay/fetchEncryptedTranscriptMessages');
        const { openSessionMessageContent } = await import('@/session/transport/encryption/sessionEncryptionContext');
        const selected = await readSelectedOwnSessionCaptureRequestsV1({
          sessionId: source.sessionId, requesterAccountId: ownerAccountId, ownerAccountId, metadata, agentTarget, messageIds,
          readMessage: async messageId => {
            const page = await fetchEncryptedTranscriptMessagesPage({ token: params.credentials?.token ?? refuse('not_authenticated'),
              resolveAuthorizationHeaders: request => host.resolveServerRequestHeaders(sessionReadContext, args.actionId, request),
              sessionId: source.sessionId, messageId, limit: 1, scope: 'main', role: 'user', signal });
            return page.messages[0];
          },
          openMessage: row => openSessionMessageContent({ ...target, content: row.content }),
        });
        if (selected.ok === false) throw createActionExecuteFailureError(selected);
        return { ...base, agentTarget, modelSelection, requests: selected.items };
      },
      writeSourceDraftRef: async (source, ref) => {
        const credentials = params.credentials ?? refuse('not_authenticated');
        const { createSessionStateFieldMetadataUpdater } = await import('@happier-dev/agents/session/state/metadataWriters');
        const updater = createSessionStateFieldMetadataUpdater('intent.templateDraftRef', ref, undefined, null);
        const { updateSessionMetadataForTarget } = await import('@/session/services/updateSessionMetadataForTarget');
        const result = await updateSessionMetadataForTarget({ credentials, idOrPrefix: source.sessionId,
          expectedSessionId: source.sessionId,
          resolveAuthorizationHeaders: await metadataHeaders(context, args.actionId),
          updater: (metadata, mutation) => updater(metadata, mutation?.metadataRevision),
          currentness: { signal },
        });
        if (!result.ok) refuse(result.code);
      },
      grant: async input => {
        const { store, authorizationHeaders } = requireArtifactAccess();
        const actionId = 'artifact.access.grants.set';
        const shared = await executeItemShareActionV1({ actionId, input,
          openRecord: itemKind => host.itemShareRecord({ actionId, itemKind }, context),
          callHome: shares => store.accessGrants.set(input, signal, { authorizationHeaders, shares }) });
        const failure = readActionFailureEnvelope(shared);
        if (failure) throw createActionExecuteFailureError(failure);
        const receipt = ArtifactAccessActionOutputSchemasV1[actionId].parse(shared);
        if (receipt.preparation?.status === 'pending') refuse('artifact_encryption_material_unavailable');
      },
      signedInLink: params.onPublicLinkIssued ? async (input, childContext) => {
        if (!childContext.hostReviewedChild) return refuse('admission_unavailable');
        const result = await childContext.hostReviewedChild.invoke({ action: 'artifact.public_link.create',
          role: 'signed_in_link', input });
        if (!result.ok) refuse(result.errorCode ?? 'public_share_request_failed');
      } : undefined,
    });
  };
  const withHome = <T>(operation: () => Promise<T>): Promise<T> => params.serverHttpBaseUrl
    ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, operation) : operation();
  return { botTemplateAction: args => withHome(() => {
    const admitted = { ...args, context: host.artifactCallerContext(args.context) };
    return createExecute(admitted)(admitted);
  }),
    prepareBotTemplateRelease: request => {
      const admitted = { ...request, context: host.artifactCallerContext(request.context) };
      return withHome(() => createExecute({ ...admitted, actionId: 'template.release' }).prepareRelease(admitted));
    },
    prepareBotTemplateUpdate: async request => {
      const admitted = { ...request, context: host.artifactCallerContext(request.context) };
      const prepared = await withHome(() => createExecute({ ...admitted, actionId: 'template.updates.apply' }).prepareUpdate(admitted));
      if ('ok' in prepared || !prepared.executeAdmittedAction) return prepared;
      const execute = prepared.executeAdmittedAction;
      return { ...prepared, executeAdmittedAction: args => withHome(() => execute(args)) };
    },
    prepareBotTemplateInstantiation: async request => {
      const admitted = { ...request, context: host.artifactCallerContext(request.context) };
      const prepared = await withHome(() => createExecute({ ...admitted, actionId: 'template.instantiate' }).prepareInstantiation(admitted));
      if ('ok' in prepared || !prepared.executeAdmittedAction) return prepared;
      const execute = prepared.executeAdmittedAction;
      return { ...prepared, executeAdmittedAction: args => withHome(() => execute(args)) };
    } };
}
