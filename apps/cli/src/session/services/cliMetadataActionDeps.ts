import { describeCommittedBotSettingChoice } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { createHash } from 'node:crypto';
import { readSessionStateFieldApprovalBasis } from '@happier-dev/agents/session/state/metadataWriters';
import { ExternalActionRequestIdV1Schema } from '@happier-dev/protocol/actions/externalActionRequestId';
import * as z from 'zod/mini';
import { createSessionAgentTitleWriteGuard, SessionAgentTitleUpdateDenied } from '@/agent/permissions/codingPromptTitlePermission';
import type { RuntimeActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import type { ResolvedSessionTransport } from '../actions/cliActionDeps/types';
import type { CliActionDepsParams } from '../actions/cliActionDeps/types';
import { writeSessionApprovalReviewerOverrideV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { projectCurrentSessionPresentationActionResult } from '@/session/presentation/currentSessionPresentationService';
import { readSessionWorkCapacityV1 } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { admitSessionContextIntentV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { admitDeclaredSessionVoicePreferenceV1, readBuiltInSessionVoiceDeclarationV1 } from '@happier-dev/protocol/sessions/instructions/sessionVoicePreferenceV1';
import { VoiceProviderContributionSchema } from '@happier-dev/protocol/plugins/contributions/voice';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { withCliPromptLibraryArtifactReader } from '@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks';
import { isVersionedArtifact, keepReportFiles } from '@/session/services/keepReportFiles';
import type { createCliArtifactsActionDeps } from '../actions/cliActionDeps/artifacts';
import { ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { workerDeliverablesBelongToSessionV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { isUnapprovedWorkForAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { projectSessionManagerSourceKeyPreparationV1, readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import type { SessionFollowSourceKeyPreparationResultV1, ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import type { updateSessionStateFieldForTarget } from '@/session/services/updateSessionStateFieldForTarget';
import type { resolveCurrentSessionUiBinding } from '@/session/presentation/currentSessionUiBindings';
import type { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { tryDecryptSessionMetadata, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { getActionRequiredServerFeatureId } from '@happier-dev/protocol/actions/actionRequiredServerFeature';
import { SESSION_FIELD_LEFT_TO_OWN_PROCESS_V1, SESSION_FIELD_NOT_SAVED_V1 } from '@happier-dev/protocol/actions/sessionStateFieldActions';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import type { updateSessionMetadataForTarget } from '@/session/services/updateSessionMetadataForTarget';
import type { fetchSessionById, setSessionManager } from '@/session/transport/http/sessionsHttp';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readActionSessionRequester, resolveReceivedSessionRequester } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { resolveCliFeatureDecision } from '@/features/featureDecisionService';

// The Action identity survives attempts. Socket request IDs still identify
// individual calls and cancellation, and older bare input remains accepted.
const SessionUpdatePostRpcRequestV1Schema = z.strictObject({
  actionRequestId: ExternalActionRequestIdV1Schema,
  input: z.unknown(),
});

export function mapSessionUpdatePostRpcRequest(input: unknown) {
  if (!input || typeof input !== 'object' || !('actionRequestId' in input)) return { accepted: true as const, input };
  const request = SessionUpdatePostRpcRequestV1Schema.safeParse(input);
  if (!request.success || !Object.hasOwn(input, 'input')) {
    return { accepted: false as const, response: {
      ok: false, errorCode: 'invalid_action_transport_input', error: 'invalid_action_transport_input',
    } };
  }
  return { accepted: true as const, ...request.data };
}

/** A Session of somebody else on this computer: its own Agent asks, and only its own process has the key. */
const isOwnSessionWithoutKey = (code: string, context: ActionExecutorContext, sessionId: string): boolean =>
  code === 'encryption_material_unavailable' && context.actionCaller?.kind === 'session' && context.actionCaller.sessionId === sessionId;

type FamilyActionDeps = Pick<ActionExecutorDeps, 'sessionUpdatePost' | 'sessionManagerSet' | 'sessionOrganizationPinSet' | 'sessionAttentionSet' | 'sessionApprovalReviewerSet' | 'prepareSessionStateFieldApproval' | 'sessionStateFieldSet' | 'currentSessionPresentationApply'>;

export function createCliMetadataActionDeps(
  params: CliActionDepsParams,
  { artifactAction, callSessionActionRpc, executionRunActionFailure, isSameActionHomeId, normalizeStringValue, prepareSourceKeyAfterCommit, projectHomeId, readAccountSettings, readServerFeaturesSnapshot, publishReturnedItem, recordArtifactReturn, resolveServerRequestHeaders, resolveTransportForSession, withProjectHome }: Readonly<{
    artifactAction: NonNullable<ActionExecutorDeps['artifactAction']>;
    publishReturnedItem: ReturnType<typeof createCliArtifactsActionDeps>['publishReturnedItem'];
    recordArtifactReturn: ReturnType<typeof createCliArtifactsActionDeps>['recordArtifactReturn'];
    callSessionActionRpc: (transport: ResolvedSessionTransport, method: string, input: unknown, context: ActionExecutorContext) => Promise<unknown>;
    executionRunActionFailure: (code: string, message?: string, details?: unknown) => Readonly<{ ok: false; errorCode: string; error: string; details?: unknown }>;
    isSameActionHomeId: (serverId: string) => boolean;
    normalizeStringValue: (value: unknown) => string | null;
    prepareSourceKeyAfterCommit: (input: Readonly<{
    effectActionId: 'session.manager.set' | 'session.spawn_new';
    sourceSessionId: string;
    destinationSessionId: string;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<SessionFollowSourceKeyPreparationResultV1>;
    projectHomeId: string;
    readAccountSettings: RuntimeActionSettingsProvider['getAccountSettings'];
    readServerFeaturesSnapshot: () => Promise<CliServerFeaturesSnapshot | undefined>;
    resolveServerRequestHeaders: (context: ActionExecutorContext | undefined, effectActionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
    resolveTransportForSession: (idOrPrefix: string, signal?: AbortSignal, caller?: Readonly<{ context: ActionExecutorContext; actionId: ActionId }>, expectedSessionAddress?: ActionExecutorContext['expectedSessionAddress']) => Promise<ResolvedSessionTransport | Readonly<{
    ok: false;
    code: string;
    candidates?: string[];
  }>>;
    withProjectHome: <T>(operation: () => Promise<T>) => Promise<T>;
  }>,
): FamilyActionDeps {
  return {

    sessionUpdatePost: async ({ context, ...input }) => {
      if (context.actionCaller?.kind === 'session' && context.actionCaller.sessionId !== params.sessionId) {
        return { ok: false, errorCode: 'session_update_source_mismatch', error: 'session_update_source_mismatch' };
      }
      // A tester can post progress to its own transcript while the step is running.
      // The workflow still owns publishing the step's result and files.
      const isFeatureProgress = context.actionCaller?.kind === 'session'
        && input.appFeature !== undefined && input.deliverables === undefined
        && input.reportsOccurrence === undefined && input.deviations === undefined && input.nextStep === undefined;
      const caller = params.getAgentStartRunCaller?.();
      if (caller && 'runId' in caller && !isFeatureProgress) {
        return { ok: false, errorCode: 'session_update_run_step_requires_publish_draft', error: 'session_update_run_step_requires_publish_draft' };
      }
      if (!params.postSessionUpdate) {
        // Account callers reach the current Session publisher through its
        // registered Action; only that host commits the original transcript event.
        return await withProjectHome(async () => {
          const transport = await resolveTransportForSession(params.sessionId, context.signal, {
            context, actionId: 'session.update.post',
          });
          if (!transport.ok) return { ok: false, errorCode: transport.code, error: transport.code };
          const request = context.authority === 'present_user' && context.actionRequestId
            ? { input, actionRequestId: context.actionRequestId }
            : input;
          return await callSessionActionRpc(transport, 'session.update.post', request, context);
        });
      }
      const read = async () => {
        const { fetchSessionById } = await import("@/session/transport/http/sessionsHttp");
        return fetchSessionById({
          reason: 'session-action',
          token: params.token, sessionId: params.sessionId,
          serverFeaturesSnapshot: await readServerFeaturesSnapshot(),
          ...(context.signal ? { signal: context.signal } : {}),
          resolveAuthorizationHeaders: (request) => resolveServerRequestHeaders(context, 'session.update.post', request),
        });
      };
      const current = await (params.readRestrictedSessionDetail?.(context.signal)
        ?? (params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, read) : read()));
      if (!current) return { ok: false, errorCode: 'session_not_found', error: 'session_not_found' };
      if (current.origin?.kind === 'run_step' && !isFeatureProgress) return { ok: false, errorCode: 'session_update_run_step_requires_publish_draft', error: 'session_update_run_step_requires_publish_draft' };
      if (!workerDeliverablesBelongToSessionV1(input.deliverables, params.sessionId)) {
        return { ok: false, errorCode: 'session_update_deliverable_scope_mismatch', error: 'session_update_deliverable_scope_mismatch' };
      }
      context.signal?.throwIfAborted();
      // Transcript local IDs normalize punctuation. Hash the opaque Action
      // identity so distinct request IDs cannot collapse during normalization.
      const requestEventId = context.actionRequestId ? createHash('sha256').update(context.actionRequestId).digest('hex') : undefined;
      const leadSessionId = readSessionManagerSessionIdV1(current);
      const { reportsOccurrence, ...reportContent } = input;
      const { report, eventId, filesNotKept } = await keepReportFiles({ report: reportContent, eventId: requestEventId,
        by: { kind: 'session', id: params.sessionId }, ...(context.signal ? { signal: context.signal } : {}),
        forSessionId: leadSessionId,
        projectKey: normalizeStringValue(params.getCurrentSessionProjectKey?.() ?? current.projectKey),
        publish: (file, returnPublication, signal) => artifactAction({ actionId: ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1, input: file,
          returnPublication, context, signal }),
        publishItem: (item, publication, signal) => publishReturnedItem(item, publication, { ...context, signal }),
        recordReturn: input => recordArtifactReturn(input, context) });
      const committed = await params.postSessionUpdate({ ...report,
        ...(leadSessionId && reportsOccurrence ? { directionReport: { leadSessionId, occurrence: reportsOccurrence } } : {}),
      }, eventId);
      if (!committed.persisted || !committed.localId) return { ok: false, errorCode: 'session_update_not_committed', error: 'session_update_not_committed' };
      // App clients parse the older strict receipt over Session RPC.
      const workerReply = context.surface === 'agent' || context.surface === 'mcp' || context.surface === 'voice';
      const deliverables = workerReply ? report.deliverables?.flatMap(ref => isVersionedArtifact(ref)
        ? [{ kind: ref.kind, artifactId: ref.artifactId, bodyVersion: ref.bodyVersion,
          ...(ref.title !== undefined ? { title: ref.title } : {}),
          ...(ref.sourcePath !== undefined ? { sourcePath: ref.sourcePath } : {}),
          ...(ref.kind === 'artifact' && ref.notKept ? { notKept: ref.notKept } : {}) }]
        : []) : undefined;
      return { sessionId: params.sessionId, localId: committed.localId, persisted: true,
        ...(workerReply && filesNotKept ? { filesNotKept } : {}),
        ...(deliverables?.length ? { deliverables } : {}) };
    },

    sessionManagerSet: async ({ context, sessionId, managerSessionId, expectedManagerSessionId, serverId, signal }) => {
      const credentials = params.credentials;
      if (!credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      if (params.serverId !== undefined && serverId != null && !isSameActionHomeId(serverId)) {
        return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
      }
      const { setSessionManager } = await import("@/session/transport/http/sessionsHttp");
      const mutate = () => setSessionManager({
        token: credentials.token, sessionId, managerSessionId, expectedManagerSessionId,
        ...(isUnapprovedWorkForAnotherPersonV1(context) ? { setByAnotherPerson: true } : {}),
        ...(signal ? { signal } : {}),
        resolveAuthorizationHeaders: (request) => resolveServerRequestHeaders(context, 'session.manager.set', request),
      });
      const committed = await (params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, mutate) : mutate());
      if (!committed.ok || managerSessionId === null) return committed;
      const preparation = await prepareSourceKeyAfterCommit({ effectActionId: 'session.manager.set',
        sourceSessionId: sessionId, destinationSessionId: managerSessionId, context, ...(signal ? { signal } : {}) });
      return projectSessionManagerSourceKeyPreparationV1(committed, preparation);
    },

    sessionOrganizationPinSet: async ({ context, sessionIds, request, serverId, signal }) => {
      const credentials = params.credentials;
      if (!credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      if (params.serverId !== undefined && serverId != null
        && !isSameActionHomeId(serverId)) {
        return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
      }
      const mutate = async () => {
        signal?.throwIfAborted();
        if (request.pinned && request.surface === 'rail') {
          // Re-read on every addition: a cached transport could retain a demoted Bot marker.
          const serverFeaturesSnapshot = await readServerFeaturesSnapshot();
          const { resolveSessionTransportContext } = await import("@/session/services/resolveSessionTransportContext");
          for (const sessionId of sessionIds) {
            const transport = await resolveSessionTransportContext({ reason: 'session-action', credentials, idOrPrefix: sessionId,
              resolveAuthorizationHeaders: (httpRequest) => resolveServerRequestHeaders(context, 'session.organization.pin.set', httpRequest),
              ...(signal ? { signal } : {}),
              ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}),
            });
            if (!transport.ok) return { ok: false, errorCode: transport.code, error: transport.code };
            const metadata = tryDecryptSessionMetadata({ credentials, rawSession: transport.rawSession });
            if (!metadata) return { ok: false, errorCode: 'session_metadata_unavailable', error: 'session_metadata_unavailable' };
            if (!readSessionBotV1(metadata.bot)) return { ok: false, errorCode: 'session_not_bot', error: 'session_not_bot' };
          }
        }
        signal?.throwIfAborted();
        const { applySessionOrganizationBatch } = await import("@/session/transport/http/sessionsHttp");
        return await applySessionOrganizationBatch({ token: credentials.token, actionId: 'session.organization.pin.set',
          input: { sessionIds, ...request },
          ...(signal ? { signal } : {}),
          resolveAuthorizationHeaders: (httpRequest) => resolveServerRequestHeaders(context, 'session.organization.pin.set', httpRequest),
        });
      };
      return params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, mutate) : mutate();
    },

    sessionAttentionSet: async ({ context, sessionIds, request, serverId, signal }) => {
      if (!params.credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      if (params.serverId !== undefined && serverId != null && !isSameActionHomeId(serverId)) return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
      const credentials = params.credentials;
      const { applySessionOrganizationBatch } = await import("@/session/transport/http/sessionsHttp");
      const mutate = () => applySessionOrganizationBatch({
        token: credentials.token, actionId: 'session.attention.set', input: { sessionIds, ...request },
        ...(signal ? { signal } : {}),
        resolveAuthorizationHeaders: (httpRequest) => resolveServerRequestHeaders(context, 'session.attention.set', httpRequest),
      });
      return params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, mutate) : mutate();
    },

    sessionApprovalReviewerSet: async ({ context, sessionId, enabled, serverId }) => {
      const credentials = params.credentials;
      if (!credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      if (params.serverId !== undefined && serverId != null && !isSameActionHomeId(serverId)) return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
      const { updateSessionMetadataForTarget } = await import("@/session/services/updateSessionMetadataForTarget");
      const mutate = async () => updateSessionMetadataForTarget({
        credentials, idOrPrefix: sessionId,
        serverFeaturesSnapshot: await readServerFeaturesSnapshot(),
        resolveAuthorizationHeaders: (request) => resolveServerRequestHeaders(context, 'session.approval_reviewer.set', request),
        updater: (metadata) => writeSessionApprovalReviewerOverrideV1(metadata, enabled),
      });
      const result = await (params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, mutate) : mutate());
      return result.ok ? { updated: true } : { ok: false, errorCode: result.code, error: result.code };
    },

    prepareSessionStateFieldApproval: async ({ context, actionId, sessionId, serverId, fieldId, expectedMetadataRevision }) => {
      const credentials = params.credentials;
      if (!credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated', effectAttempted: false };
      if (!isSameActionHomeId(serverId)) return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch', effectAttempted: false };
      const transport = await resolveTransportForSession(sessionId, context.signal, { context, actionId }, { sessionId, serverId });
      if (!transport.ok) return isOwnSessionWithoutKey(transport.code, context, sessionId) ? SESSION_FIELD_NOT_SAVED_V1
        : { ok: false, errorCode: transport.code, error: transport.code, effectAttempted: false };
      if (transport.rawSession.metadataVersion !== expectedMetadataRevision) {
        return { ok: false, errorCode: 'conflict', error: 'conflict', effectAttempted: false };
      }
      const metadata = tryDecryptSessionOwnerMetadataView({ credentials,
        accountEncryptionMode: transport.accountEncryptionCurrentness.mode, rawSession: transport.rawSession });
      const basis = metadata && readSessionStateFieldApprovalBasis(metadata, fieldId);
      return basis ?? { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable', effectAttempted: false };
    },

    sessionStateFieldSet: async (write) => {
      const { context, actionId, sessionId, fieldId, value, serverId } = write;
      const botSettingChange = fieldId === 'display.bot' && value && 'settings' in value ? value.settings : null;
      const requester = botSettingChange ? readActionSessionRequester(context) : null;
      if (requester === 'unavailable') {
        return { ok: false, errorCode: 'requester_session_custody_unavailable', error: 'requester_session_custody_unavailable', effectAttempted: false };
      }
      const credentials = requester?.credentials ?? params.credentials;
      if (!credentials) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      if (params.serverId !== undefined && serverId != null && !isSameActionHomeId(serverId))
        return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
      const metadataContext: ActionExecutorContext = context.externalActionExecutionAuthorization
        ? { ...context, externalActionTarget: { kind: 'session', sessionId } }
        : context;
      const resolveAuthorizationHeaders = (request: Readonly<{
        method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown;
      }>) => resolveServerRequestHeaders(metadataContext, actionId, request);
      if (!resolveAuthorizationHeaders({
        method: 'GET', path: '/v1/account/encryption/currentness',
      })) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      // The Home stores this field without knowing what it says, so its switch is asked here.
      const featureId = getActionRequiredServerFeatureId(actionId, context, fieldId === 'display.bot'
        ? { bot: value, expectedBot: write.expectedValue, pausedAt: write.botPausedAt } : undefined);
      if (featureId !== null) {
        const featureDecision = resolveCliFeatureDecision({ featureId, serverSnapshot: await readServerFeaturesSnapshot() });
        if (featureDecision.state !== 'enabled') {
          return { ok: false, errorCode: 'action_disabled', error: 'action_disabled', details: { featureDecision }, effectAttempted: false };
        }
      }
      let contextIntent: Awaited<ReturnType<typeof admitSessionContextIntentV1>> | undefined;
      if (fieldId === 'intent.context') {
        const readerServerId = credentials.requesterSessionCredentialScope?.serverId ?? projectHomeId;
        if (!isSameActionHomeId(readerServerId)) return executionRunActionFailure('server_target_mismatch');
        const { withCliPromptLibraryArtifactReader } = await import("@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks");
        contextIntent = await withCliPromptLibraryArtifactReader(reader => admitSessionContextIntentV1(value, async ref => {
          const local = !ref.serverId || isSameActionHomeId(ref.serverId);
          const artifact = await reader.readArtifactHeader(local ? { ...ref, serverId: readerServerId } : ref);
          return local || !artifact ? artifact : { header: artifact.header };
        }), {
          credentials, serverId: readerServerId, signal: context.signal,
        });
        context.signal?.throwIfAborted();
      }
      if (fieldId === 'intent.voicePreference' && value !== null) {
        // Running hosts consume their admitted lease. Standalone CLI uses the
        // same current manifest projection owner without activating plugins.
        const builtIn = readBuiltInSessionVoiceDeclarationV1(value.providerContributionId);
        const voiceProviders = builtIn ? [] : params.readPluginVoiceProviders
          ? params.readPluginVoiceProviders()
          : (await (await import('@/plugins/projection/registry/createResolvedContributionRegistry'))
            .resolveMergedContributionRegistry({ happyHomeDir: params.happyHomeDir })).voiceProviders;
        context.signal?.throwIfAborted();
        const entry = voiceProviders.find(entry => buildQualifiedPluginContributionKey(entry.identity) === value.providerContributionId);
        const parsed = VoiceProviderContributionSchema.safeParse(entry?.definition);
        const declaration = builtIn ?? (parsed.success ? parsed.data : null);
        if (!declaration) return { ok: false, errorCode: 'override_unsupported', error: 'override_unsupported' };
        const providerConfig = Object.fromEntries((declaration.settings?.fields ?? []).map(field => [field.id, field.default ?? null]));
        const admitted = admitDeclaredSessionVoicePreferenceV1({ providerContributionId: value.providerContributionId,
          declaration, providerConfig, preference: value });
        if (admitted.kind === 'unavailable') return { ok: false, errorCode: admitted.reason, error: admitted.reason };
      }
      const { updateSessionStateFieldForTarget } = await import("@/session/services/updateSessionStateFieldForTarget");
      const binding = context.externalActionExecutionAuthorization?.binding;
      const prepareOwnerCopyWithAccountSignIn = binding !== undefined && 'authentication' in binding
        && binding.authentication.kind === 'terminal'
        && resolveReceivedSessionRequester({ ...context,
          machineAdmission: context.machineAdmission ?? context.admittedHostWorkflowRequester }) === null
        && readAccountIdFromToken(credentials.token) === binding.accountId;
      const mutate = () => updateSessionStateFieldForTarget({
        credentials,
        idOrPrefix: sessionId,
        // The signed Home proof authorizes reads of this Session ID.
        ...(botSettingChange || binding ? { expectedSessionId: sessionId } : {}),
        fieldId,
        value: contextIntent ?? value,
        metadataReason: `cli-${actionId}`,
        // The registered updater checks the caller's read once, then guards
        // its field across retries while preserving unrelated tuple changes.
        expectedMetadataRevision: 'expectedMetadataRevision' in write ? write.expectedMetadataRevision : undefined,
        expectedValue: 'expectedValue' in write ? write.expectedValue : undefined,
        expectedFieldBasis: write.expectedFieldBasis,
        botPausedAt: fieldId === 'display.bot' ? write.botPausedAt : undefined,
        currentness: { signal: context.signal },
        checkMetadata: createSessionAgentTitleWriteGuard(write, () => readAccountSettings?.()),
        ...(prepareOwnerCopyWithAccountSignIn ? { prepareOwnerCopyWithAccountSignIn: true as const } : {}),
        resolveAuthorizationHeaders,
      });
      const res = await (params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, mutate) : mutate())
        .catch((error: unknown) => {
          if (error instanceof SessionAgentTitleUpdateDenied) {
            return { ok: false as const, code: error.code, error: undefined, candidates: undefined };
          }
          throw error;
        });
      if (!res.ok) {
        if (isOwnSessionWithoutKey(res.code, context, sessionId)) return SESSION_FIELD_LEFT_TO_OWN_PROCESS_V1;
        const error = res.error ?? (res.code === 'session_not_found' ? `Could not resolve Session: ${sessionId}` : res.code);
        return { ok: false, errorCode: res.code, error, ...(res.candidates ? { candidates: res.candidates } : {}),
          ...('effectAttempted' in res && res.effectAttempted === false ? { effectAttempted: false } : {}) };
      }
      if (fieldId === 'intent.workCapacityLimit' && write.offerWorkflowWorkCapacity) {
        const requested = readSessionWorkCapacityV1(res.metadata)?.requestedWorkflowShares;
        if (requested) await write.offerWorkflowWorkCapacity(requested);
      }
      const version = res.version;
      return { ok: true, sessionId: res.sessionId, ...(fieldId === 'display.title' ? { title: value }
        : fieldId === 'display.statusReason' ? { reason: value }
        : fieldId === 'display.statusProgress' ? { progress: value === 'clear' ? null : value }
        : fieldId === 'display.bot' ? (botSettingChange ? { updated: true, setting: describeCommittedBotSettingChoice(botSettingChange, res.metadata, version) }
          : { bot: value, ...(write.botPausedAt !== undefined ? { pausedAt: write.botPausedAt } : {}) }) : fieldId === 'display.botFace' ? { face: value }
        : fieldId === 'intent.memoryEnabled' ? { enabled: value }
        : fieldId === 'intent.workCapacityLimit' ? { limit: value }
        : fieldId === 'intent.approvalProfileId' ? { approvalProfileId: res.metadata.approvalProfileId ?? null }
        : fieldId === 'intent.voicePreference' ? { preference: value }
        : fieldId === 'intent.context' ? { work: res.metadata.work } : { toolCalls: value }), version };
    },

    currentSessionPresentationApply: async ({ input, context, signal }) => {
      const sessionId = normalizeStringValue(context.defaultSessionId);
      if (!sessionId) {
        return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
      }
      const operationId = normalizeStringValue(context.actionRequestId);
      if (!operationId) {
        return { ok: false, errorCode: 'action_request_id_required', error: 'action_request_id_required' };
      }
      const [{ resolveCurrentSessionUiBinding }, { projectCurrentSessionPresentationActionResult }] = await Promise.all([import("@/session/presentation/currentSessionUiBindings"), import("@/session/presentation/currentSessionPresentationService")]);
      const presentation = resolveCurrentSessionUiBinding(sessionId)?.presentation;
      if (!presentation) {
        return {
          ok: false,
          errorCode: 'current_session_presentation_unavailable',
          error: 'current_session_presentation_unavailable',
        };
      }

      const result = await presentation.present(
        { operationId, intent: input.intent },
        signal ? { signal } : undefined,
      );
      return projectCurrentSessionPresentationActionResult(result);
    },
  };
}
