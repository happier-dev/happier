import type { PrepareComposerAttachmentsForDispatch } from '@/sync/ops/pendingMessageComposerAdmission';
import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { parseActionExecuteFailure, readActionErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { hasRawSessionAttachmentSelectionV1, readIngressComposerAttachmentSelectionV1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { SessionInputAdmissionRejectionCodeV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import { readSessionInputHeldCauseV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import type { PendingMessageRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import type { SessionInputAdmissionResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { ParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';

import { areServerAccountScopesEqual, createServerAccountScope, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import type { SessionMessageHostAdmissionOrigin } from '@/sync/domains/session/input/types';
import { loadSessionModelModes, loadSessionModelModeUpdatedAts, loadSessionPermissionModes, loadSessionPermissionModeUpdatedAts } from '@/sync/domains/state/sessionPersistence';
import { resolveSessionInputModes } from '@/sync/store/domains/resolveSessionInputModes';
import { nowServerMs } from '@/sync/runtime/time';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { enqueuePendingMessageV2 } from '@/sync/engine/pending/pendingQueueV2';
import {
  resolvePendingInputServerWireMode,
  shouldSchedulePendingOutboxTransportRetry,
  type PendingInputServerWireMode,
} from '@/sync/engine/pending/pendingInputServerWireContract';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { randomUUID } from '@/platform/randomUUID';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';

import { createServerRequestForResolvedServerScope } from './createServerRequestWithServerScope';
import { normalizeServerScopeId } from './localSessionRouteReadiness';
import type { SessionEncryption } from '@/sync/encryption/sessionEncryption';
import { resolveScopedSessionEncryption } from './resolveScopedSessionDataKey';
import { resolveServerAccountRequestContext } from './resolveServerAccountRequestContext';
import { fetchSessionByIdWithServerScope } from './fetchSessionByIdWithServerScope';
import { DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS } from './serverScopedRpcTypes';

/** The runner that issued these file handles is gone, so nothing can resolve them any more. */
export const STALE_SESSION_ATTACHMENTS = 'session_attachment_upload_checkpoint_stale';

export type ServerScopedSessionSendMessageResult =
  | Readonly<{ ok: true; ack?: unknown }>
  | ActionExecuteFailure;

/** The sender keeps this message and still delivers it; nobody should send it again. */
export const SESSION_INPUT_PENDING_CODE = 'session_input_pending';

/** One Action projection of the Session sender's transport/admission receipt. */
export function projectServerScopedSessionSendMessageResult(
  delivery: ServerScopedSessionSendMessageResult,
): SessionInputAdmissionResultV1 | Extract<ServerScopedSessionSendMessageResult, { ok: false }> {
  if (!delivery.ok) return delivery;
  const ack = delivery.ack && typeof delivery.ack === 'object' && !Array.isArray(delivery.ack)
    ? delivery.ack as Readonly<Record<string, unknown>> : null;
  const localId = typeof ack?.localId === 'string' ? ack.localId.trim() : '';
  if (!localId) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
  return ack?.accepted === true
    ? { status: 'accepted', localId }
    : { status: 'outcomeUnknown', localId, code: SESSION_INPUT_PENDING_CODE };
}

export type ServerScopedSessionSendMessageDeps = Readonly<{
  getSession: (sessionId: string, serverId?: string) => Session | null;
  resolveContext: typeof resolveServerAccountRequestContext;
  getScopedSessionEncryption: (params: Readonly<{
    context: Awaited<ReturnType<typeof resolveServerAccountRequestContext>>;
    sessionId: string;
  }>) => Promise<SessionEncryption>;
  enqueuePendingMessageActive: (
    sessionId: string,
    message: string,
    displayText: string | undefined,
    metaOverrides: Record<string, unknown> | undefined,
    options: Readonly<{ localId: string; requestedAction: PendingMessageRequestedActionV1; recipient?: ParticipantRecipientV1; targetMachineId?: string;
      hostAdmissionOrigin?: SessionMessageHostAdmissionOrigin; resumeWhenAvailable?: boolean; retainForRetry?: true;
      reviewApplyRetrySelection?: string; prepareComposerAttachmentsForDispatch?: PrepareComposerAttachmentsForDispatch; serverId?: string }>,
  ) => Promise<Readonly<{ localId: string; accepted: boolean; cancelled?: true; terminal?: true }>>;
  schedulePendingOutboxRetry: (params: Readonly<{
    sessionId: string;
    localId: string;
    outboxScope: ServerAccountScope;
  }>) => void;
  markSessionLiveTailIntent: (sessionId: string) => void;
}>;

async function defaultGetScopedSessionEncryption(params: Readonly<{
  context: Awaited<ReturnType<typeof resolveServerAccountRequestContext>>;
  sessionId: string;
}>): Promise<SessionEncryption> {
  if (params.context.scope !== 'scoped') throw new Error('Expected scoped context');
  return await resolveScopedSessionEncryption({ context: params.context, sessionId: params.sessionId });
}

function resolveServerScopedPendingRequestedAction(params: Readonly<{
  providerDeliveryIntent: 'immediate' | 'first_turn' | null | undefined;
  serverWireMode: PendingInputServerWireMode | null;
}>): PendingMessageRequestedActionV1 {
  if (
    params.providerDeliveryIntent === 'first_turn'
    && params.serverWireMode !== null
    && params.serverWireMode !== 'pending_input_v1'
  ) {
    return { v: 1, kind: 'enqueue' };
  }
  return {
    v: 1,
    kind: params.providerDeliveryIntent === 'immediate' || params.providerDeliveryIntent === 'first_turn'
      ? 'send_now'
      : 'enqueue',
  };
}

/**
 * The Composer submits its raw pre-admission metadata: a media attachment still carries the
 * transfer-owned staged claim that the daemon's SessionMedia finalizer replaces during
 * admission. Reading it through the admitted-only projection dropped exactly those
 * attachments, so an image- or video-only turn looked blank and was never sent. The
 * canonical ingress-envelope owner answers the question this gate actually asks, and still
 * rejects a selection it cannot read rather than sending an empty turn.
 */
function hasSubmittableAttachmentSelection(
  metaOverrides: Record<string, unknown> | null | undefined,
): boolean {
  return (readIngressComposerAttachmentSelectionV1(metaOverrides) ?? []).length > 0
    || hasRawSessionAttachmentSelectionV1(metaOverrides);
}

export function createServerScopedSessionSendMessage(deps?: Partial<ServerScopedSessionSendMessageDeps>): Readonly<{
  sendSessionMessageWithServerScope: (args: Readonly<{
    sessionId: string;
    message: string;
    serverId?: string | null;
    timeoutMs?: number;
    displayText?: string | null;
    metaOverrides?: Record<string, unknown> | null;
    profileId?: string | null;
    messageLocalId?: string | null;
    providerDeliveryIntent?: 'immediate' | 'first_turn' | null;
    requestedAction?: PendingMessageRequestedActionV1;
    resumeWhenAvailable?: boolean;
    retainForRetry?: true;
    reviewApplyRetrySelection?: string;
    prepareComposerAttachmentsForDispatch?: PrepareComposerAttachmentsForDispatch;
    recipient?: ParticipantRecipientV1;
    targetMachineId?: string;
    hostAdmissionOrigin?: SessionMessageHostAdmissionOrigin;
    requireOwnBoundKey?: true;
    signal?: AbortSignal;
  }>) => Promise<ServerScopedSessionSendMessageResult>;
}> {
  const d: ServerScopedSessionSendMessageDeps = {
    getSession: deps?.getSession ?? ((sessionId, serverId) =>
      selectHomeQualifiedSession(storage.getState(), sessionId, serverId, getActiveServerId())),
    resolveContext: deps?.resolveContext ?? resolveServerAccountRequestContext,
    getScopedSessionEncryption: deps?.getScopedSessionEncryption ?? defaultGetScopedSessionEncryption,
    enqueuePendingMessageActive: deps?.enqueuePendingMessageActive ?? (async (sessionId, message, displayText, metaOverrides, options) =>
      await getSyncSingleton().enqueuePendingMessage(sessionId, message, displayText, metaOverrides, options)),
    schedulePendingOutboxRetry: deps?.schedulePendingOutboxRetry ?? ((params) =>
      getSyncSingleton().schedulePendingOutboxOperationRetry(params)),
    markSessionLiveTailIntent: deps?.markSessionLiveTailIntent ?? ((sessionId) =>
      getSyncSingleton().markSessionLiveTailIntent(sessionId)),
  };

  return {
    async sendSessionMessageWithServerScope(args) {
      const sessionId = normalizeServerScopeId(args.sessionId);
      const serverId = normalizeServerScopeId(args.serverId) || undefined;
      const message = String(args.message ?? '');
      const profileId = normalizeServerScopeId(args.profileId);
      const localId = normalizeServerScopeId(args.messageLocalId) || randomUUID();
      if (
        !sessionId
        || (!message.trim() && !hasSubmittableAttachmentSelection(args.metaOverrides))
      ) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      }
      if (args.signal?.aborted) {
        return { ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' };
      }

      const context = await d.resolveContext({
        serverId: args.serverId,
        // A cold exact target uses the incumbent scoped read/enqueue owner even
        // on the active Home; it must not depend on a mounted Session projection.
        ...(args.requireOwnBoundKey || !d.getSession(sessionId, serverId) ? { preferScoped: true } : {}),
        timeoutMs: typeof args.timeoutMs === 'number' && args.timeoutMs > 0 ? args.timeoutMs : DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS,
        signal: args.signal,
      }).catch((error: unknown) => {
        if (args.signal?.aborted) return null;
        throw error;
      });
      if (!context) return { ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' };
      try {
      if (args.signal?.aborted) {
        return { ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' };
      }
      if (args.requireOwnBoundKey && context.scope !== 'scoped') {
        return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable', effectAttempted: false };
      }
      const displayText = typeof args.displayText === 'string' ? args.displayText : undefined;
      const metaOverrides = { ...(args.metaOverrides ?? {}), ...(profileId ? { profileId } : {}) };

      let requestedAction: PendingMessageRequestedActionV1;
      let result: Readonly<{ localId: string; accepted: boolean; cancelled?: true; terminal?: true }>;
      let outboxScope: ServerAccountScope | null = null;
      if (context.scope === 'active') {
        const session = d.getSession(sessionId, serverId);
        if (!session) return { ok: false, errorCode: 'session_not_found', error: 'session_not_found' };
        const serverWireMode = args.providerDeliveryIntent === 'first_turn' || args.hostAdmissionOrigin === 'file_review_note'
          ? resolvePendingInputServerWireMode(await getServerFeaturesSnapshot({
              serverId: normalizeServerScopeId(session.serverId) || undefined,
            }))
          : null;
        if (args.hostAdmissionOrigin === 'file_review_note' && serverWireMode !== 'pending_input_v5') {
          return { ok: false, errorCode: 'server-upgrade-required', error: 'File review notes require current Pending input support' };
        }
        requestedAction = args.requestedAction ?? resolveServerScopedPendingRequestedAction({
          providerDeliveryIntent: args.providerDeliveryIntent,
          serverWireMode,
        });
        if (args.signal?.aborted) {
          return { ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' };
        }
        result = await d.enqueuePendingMessageActive(
          sessionId,
          message,
          displayText,
          Object.keys(metaOverrides).length > 0 ? metaOverrides : undefined,
          {
            localId,
            requestedAction,
            ...(serverId ? { serverId } : {}),
            ...(args.recipient ? { recipient: args.recipient } : {}),
            ...(args.targetMachineId ? { targetMachineId: args.targetMachineId } : {}),
            ...(args.hostAdmissionOrigin ? { hostAdmissionOrigin: args.hostAdmissionOrigin } : {}),
            ...(args.resumeWhenAvailable !== undefined ? { resumeWhenAvailable: args.resumeWhenAvailable } : {}),
            retainForRetry: args.retainForRetry,
            reviewApplyRetrySelection: args.reviewApplyRetrySelection,
            ...(args.prepareComposerAttachmentsForDispatch ? {
              prepareComposerAttachmentsForDispatch: args.prepareComposerAttachmentsForDispatch,
            } : {}),
          },
        );
      } else {
        outboxScope = createServerAccountScope(context.targetServerId, context.targetAccountId);
        if (!outboxScope) throw new Error('Scoped pending delivery requires a server-account scope');
        if (!context.credentials) throw new Error('Scoped pending delivery requires target Account credentials');
        const request = createServerRequestForResolvedServerScope({
          context,
          activeRequest: async () => { throw new Error('Unexpected active request for scoped provider delivery'); },
        });
        const acquired: Session[] = [];
        const fetched = await fetchSessionByIdWithServerScope({
          sessionId,
          serverId: context.targetServerId,
          activeCredentials: context.credentials,
          sessionDataKeys: new Map(),
          sessionDataKeyEnvelopes: new Map(),
          activeRequest: request,
          authority: { scope: outboxScope, context, request, release: async () => {} },
          applySessions: (sessions) => {
            for (const session of sessions) acquired.push(session);
          },
          log: { log: () => {} },
          timeoutMs: context.timeoutMs,
          signal: args.signal,
          isCurrent: () => args.signal?.aborted !== true,
        }).catch((error: unknown) => {
          if (args.signal?.aborted) return null;
          throw error;
        });
        const acquiredSession = acquired.find((session) => session.id === sessionId && session.serverId === context.targetServerId);
        // Discovery is read-only. Cancellation must stop before this invocation
        // transfers custody to the Pending owner, never after its receipt.
        if (!fetched || args.signal?.aborted) {
          return { ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' };
        }
        if (!fetched.ok) {
          const errorCode = fetched.errorCode ?? 'session_fetch_failed';
          return { ok: false, errorCode, error: errorCode };
        }
        if (!acquiredSession) return { ok: false, errorCode: 'session_not_found', error: 'session_not_found' };
        if (args.requireOwnBoundKey && acquiredSession.encryptionMode !== 'e2ee') {
          return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable', effectAttempted: false };
        }
        const session: Session = {
          ...acquiredSession,
          ...resolveSessionInputModes({
            session: acquiredSession,
            saved: {
              permissionMode: loadSessionPermissionModes(outboxScope)[sessionId],
              permissionModeUpdatedAt: loadSessionPermissionModeUpdatedAts(outboxScope)[sessionId],
              modelMode: loadSessionModelModes(outboxScope)[sessionId],
              modelModeUpdatedAt: loadSessionModelModeUpdatedAts(outboxScope)[sessionId],
            },
            nowMs: nowServerMs(),
          }),
        };
        const serverWireMode = resolvePendingInputServerWireMode(
          await getServerFeaturesSnapshot({ serverId: outboxScope.serverId }),
        );
        requestedAction = args.requestedAction ?? resolveServerScopedPendingRequestedAction({
          providerDeliveryIntent: args.providerDeliveryIntent,
          serverWireMode,
        });
        if (args.signal?.aborted) {
          return { ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' };
        }
        if (areServerAccountScopesEqual(getActiveServerAccountScope(), outboxScope)) d.markSessionLiveTailIntent(sessionId);
        result = await enqueuePendingMessageV2({
          sessionId,
          session,
          ...(args.recipient ? {
            recipient: args.recipient,
            targetMachineId: args.targetMachineId ?? readMachineControlTargetForSession({ sessionId, ...outboxScope })?.machineId
              ?? resolveSessionMachineId(readSessionOwnerMetadataView(session))
              ?? undefined,
          } : {}),
          text: message,
          displayText,
          localId,
          requestedAction,
          ...(args.resumeWhenAvailable !== undefined ? { resumeWhenAvailable: args.resumeWhenAvailable } : {}),
          hostAdmissionOrigin: args.hostAdmissionOrigin,
          retainForRetry: args.retainForRetry,
          reviewApplyRetrySelection: args.reviewApplyRetrySelection,
          prepareComposerAttachmentsForDispatch: args.prepareComposerAttachmentsForDispatch,
          metaOverrides: Object.keys(metaOverrides).length > 0 ? metaOverrides : undefined,
          encryption: {
            getSessionEncryption: async (candidateSessionId) => candidateSessionId === sessionId
              ? args.requireOwnBoundKey
                ? await resolveScopedSessionEncryption({ context, sessionId, requireOwnBoundKey: true, signal: args.signal })
                : await d.getScopedSessionEncryption({ context, sessionId })
              : null,
          },
          outboxScope,
          wakeProofCredentials: context.credentials,
          serverWireMode,
          request,
        });
        if (
          !result.accepted
          && result.cancelled !== true
          && !args.retainForRetry
          && shouldSchedulePendingOutboxTransportRetry(serverWireMode)
        ) {
          d.schedulePendingOutboxRetry({ sessionId, localId: result.localId, outboxScope });
        }
      }

      if (result.cancelled === true) {
        return { ok: false, errorCode: 'PENDING_MESSAGE_CANCELLED', error: 'Pending message was cancelled before delivery' };
      }
      return {
        ok: true,
        ack: {
          ok: true,
          localId: result.localId,
          persistence: result.terminal === true ? 'terminal' : 'pending',
          accepted: result.accepted,
        },
      };
      } catch (error) {
        const errorCode = readActionErrorCodeV1(error);
        if (errorCode === 'content_unavailable' && args.requireOwnBoundKey) {
          return { ok: false, errorCode, error: errorCode, effectAttempted: false };
        }
        // The Session that took the files no longer runs. Nothing was sent, and the sender uploads them again.
        if (errorCode === STALE_SESSION_ATTACHMENTS) {
          return { ok: false, errorCode: STALE_SESSION_ATTACHMENTS, error: STALE_SESSION_ATTACHMENTS };
        }
        const held = readSessionInputHeldCauseV1(errorCode);
        if (held) return { ok: false, errorCode: held, error: held };
        const rejection = SessionInputAdmissionRejectionCodeV1Schema.safeParse(
          error && typeof error === 'object' && 'code' in error
            ? (error as Readonly<{ code?: unknown }>).code
            : undefined,
        );
        if (rejection.success) {
          return parseActionExecuteFailure(error) ?? { ok: false, errorCode: rejection.data, error: rejection.data };
        }
        throw error;
      } finally {
        if (context.scope === 'scoped') await releaseCompletedServerRequest(context);
      }
    },
  };
}

export const { sendSessionMessageWithServerScope } = createServerScopedSessionSendMessage();
