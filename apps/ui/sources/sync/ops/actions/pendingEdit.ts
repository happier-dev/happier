import { randomUUID } from '@/platform/randomUUID';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { SessionPendingEditResultV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, type SessionPendingMessageComposerAdmissionPrepareResponseV1 } from '@happier-dev/protocol/sessions/userMessageRpc';
import { readSessionAttachmentDescriptorsV1, sameIssuedSessionAttachmentSelectionV1 } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { prepareHomeCloudSendPress } from '@/sync/api/externalActionAccountTransport';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { readSessionOwnerMetadataView, SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { storage } from '@/sync/domains/state/storage';
import { findCanonicalPendingProjection } from '@/sync/engine/pending/pendingQueueV2';
import { sync } from '@/sync/sync';
import { acceptPendingMessageComposerAdmission, abandonPendingMessageComposerAdmission, decidePendingMessageComposerRotation, preparePendingMessageComposerAdmission, requiresPendingMessageComposerAdmission } from '@/sync/ops/pendingMessageComposerAdmission';
import { HappyError } from '@/utils/errors/errors';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';

export function preparePendingCloudInputPress(params: Readonly<{
  account: LazyActionAccountContext;
  session: Session;
  context: ActionExecutorContext;
  signal?: AbortSignal;
  personAuthoredInApp: boolean;
  isCurrent: () => boolean;
}>): NonNullable<Parameters<typeof sync.updatePendingMessage>[4]>['prepareBrokerPress'] {
  const { account, session, context, signal, personAuthoredInApp, isCurrent } = params;
  const ownerMetadata = session[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadata;
  if (!ownerMetadata?.runtime?.cloudBrokerStartOperationId) return undefined;
  return async (localId, message, homePictureUploadIds) => {
    const sessionId = session.id;
    const result = await prepareHomeCloudSendPress({
      account, sessionId, input: { sessionId, localId, message, ...(homePictureUploadIds ? { homePictureUploadIds } : {}) },
      ownerMetadata, personAuthoredInApp,
      sessionMetadata: readSessionOwnerMetadataView(session), signal, context,
    });
    if (!result.ok) throw createActionExecuteFailureError(result);
    if (!isCurrent()) throw createActionExecuteFailureError({
      ok: false, errorCode: 'pending_message_edit_stale', error: 'pending_message_edit_stale',
    });
    return result.press ? { brokerPress: result.press, sessionSelection: result.sessionSelection } : undefined;
  };
}

/** All ingress shares the existing prepare, Pending content writer and custody settlement owners. */
export function createUiPendingEditAction(account: LazyActionAccountContext, editorCurrent?: () => boolean): NonNullable<ActionExecutorDeps['sessionPendingEdit']> {
  return async ({ input, context }) => withActionAccountRequestSignal(account, context.signal, async signal => {
    const sourceComposerRef = { kind: 'pendingMessage', sessionId: input.sessionId, localId: input.localId } as const;
    const current = () => !signal?.aborted && account.accountLifetime.isCurrent() && editorCurrent?.() !== false;
    const failure = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode });
    account.assertCurrent();
    if (!current()) return failure('pending_message_edit_stale');
    const state = storage.getState();
    const session = state.sessions[input.sessionId];
    // Focus is not mutation authority: the existing writer fences the exact
    // Pending projection against this captured Account, including another Home.
    if (!session || session.serverId !== account.serverId) return failure('pending_message_not_loaded');
    let replacementLocalId = input.replacementLocalId;
    if (!replacementLocalId && !editorCurrent) {
      const selected = input.structuredInput.sessionAttachments ?? [];
      const retained = selected.length === 0 ? [] : readSessionAttachmentDescriptorsV1(
        findCanonicalPendingProjection(input.sessionId, input.localId, account.accountLifetime.scope)?.rawRecord?.meta,
      );
      replacementLocalId = decidePendingMessageComposerRotation({
        pendingId: input.localId, fingerprint: null, exposed: null, allocateLocalId: randomUUID,
        requiresPreparation: (input.structuredInput.composerAttachments?.length ?? 0) > 0
          || (selected.length > 0 && !sameIssuedSessionAttachmentSelectionV1(selected, retained)),
      }).replacementLocalId;
    }
    const localId = replacementLocalId ?? input.localId;
    const options = { serverId: account.serverId, accountLifetime: account.accountLifetime };
    let prepared: Extract<SessionPendingMessageComposerAdmissionPrepareResponseV1, { ok: true }> | undefined;
    let accepted = false;
    let abandoned = false;
    const abandon = async () => {
      if (abandoned || !prepared?.sessionMediaCleanup || !account.accountLifetime.isCurrent()) return;
      await abandonPendingMessageComposerAdmission(input.sessionId, {
        sessionId: input.sessionId, localId, structuredInput: prepared.structuredInput,
        stagedMediaHandles: prepared.stagedMediaHandles,
        ...(prepared.stagedMediaReleaseIntents ? { stagedMediaReleaseIntents: prepared.stagedMediaReleaseIntents } : {}),
        sessionMediaCleanup: prepared.sessionMediaCleanup,
      }, options);
      abandoned = true;
    };
    try {
      if (requiresPendingMessageComposerAdmission({ [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: input.structuredInput })) {
        const preparation = await preparePendingMessageComposerAdmission(input.sessionId, {
          localId, text: input.text, structuredInput: input.structuredInput, sourceComposerRef,
        }, { ...options, targetMachineId: resolveSessionMachineId(readSessionOwnerMetadataView(session)), signal });
        if (!preparation.ok) return failure(preparation.errorCode);
        prepared = preparation;
      }
      if (!current()) { await abandon(); return failure('pending_message_edit_stale'); }
      const admission = await sync.updatePendingMessage(input.sessionId, input.localId, prepared?.text ?? input.text, prepared?.structuredInput ?? input.structuredInput, {
        ...options, session,
        ...(replacementLocalId ? { replacementLocalId } : {}),
        ...(prepared ? { preparedComposerAdmission: prepared } : {}),
        prepareBrokerPress: preparePendingCloudInputPress({
          account, session, context, signal, isCurrent: current,
          personAuthoredInApp: !replacementLocalId && context.surface === 'ui' && isPresentUserHostInvocation(context),
        }),
      });
      if (!admission) throw new Error('Pending edit did not return its Home acceptance');
      accepted = true;
      let settlement: SessionPendingEditResultV1['settlement'] = 'complete';
      try {
        // A durable PATCH stays accepted when its presentation or Account retires.
        if ('stagedMediaHandles' in admission && account.accountLifetime.isCurrent()) {
          await acceptPendingMessageComposerAdmission(input.sessionId, admission, options);
        }
      } catch { settlement = 'failed'; }
      return { status: 'accepted', localId: admission.localId, structuredInput: admission.structuredInput, settlement } satisfies SessionPendingEditResultV1;
    } catch (error) {
      if (!accepted) await abandon().catch(() => undefined);
      // The Pending writer's typed refusal is already the public Action
      // contract. Do not let the generic executor classify it as an unknown
      // exception after this adapter has established no PATCH occurred.
      const refusal = parseActionExecuteFailure(error instanceof HappyError ? error.cause : error);
      if (refusal) return refusal;
      const code = error instanceof HappyError ? error.code : readRpcErrorCode(error);
      if (code) return failure(code);
      throw error;
    }
  });
}
