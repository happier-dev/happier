import { resolveSessionSpawnCreationIdentity, type ActionAutomationRunCaller, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { AutomationComposerPayloadV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { applyFirstMessageTitle, hasSessionSpawnFirstInputV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import {
  isSessionStartOutcomeUnknownV1,
  SessionSpawnNewActionResultV1Schema,
} from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { TransferSessionStore } from '@happier-dev/transfers/node';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { materializeSessionAttachments } from '@/session/attachments/materializeSessionAttachments';
import { registerTransferUploadRpcHandlers } from '@/transfers/rpc/registerTransferUploadRpcHandlers';
import type { ComposerMediaStageStore } from '@/transfers/staging/composerMediaStageStore';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readPendingQueueV2MessageByLocalIdFromServer } from '@/api/session/pendingQueueV2Transport';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import { sendSessionMessage } from '@/session/services/sendSessionMessage';
import { lookupSessionsByTags } from '@/session/transport/http/sessionsHttp';
import { resolveSessionMessageAdmissionTimeoutMs } from '@/session/transport/shared/sessionTimeouts';
import type { executeClaimedRun } from './automationRunExecutor';

type RunExecution = Parameters<typeof executeClaimedRun>[0];

export type ScheduledComposerAttachments = Readonly<{
  stages: ComposerMediaStageStore;
  resolveHostedSessionWorkingDirectory: (sessionId: string, credentials: StoredCredentials, signal: AbortSignal) => Promise<string | null>;
}>;

type ComposerDelivery =
  | { kind: 'accepted'; producedSessionId?: string }
  | { kind: 'refused'; code: string; producedSessionId?: string; unavailableAttachmentName?: string }
  | { kind: 'unconfirmed' };

export async function deliverAutomationComposerRun(params: {
  composer: AutomationComposerPayloadV1;
  caller: ActionAutomationRunCaller;
  attempt: number;
  scheduledFor?: number;
  birthRecoveryOnly?: true;
  credentials: NonNullable<RunExecution['credentials']>;
  actionExecutor: RunExecution['actionExecutor'];
  scheduledAttachments?: ScheduledComposerAttachments;
  signal: AbortSignal;
}): Promise<ComposerDelivery> {
  const { composer, caller, attempt, credentials, signal } = params;
  const deliveryId = `automation-run:${caller.runId}`;
  const stages = composer.stagedAttachments;

  async function send(sessionId: string, text: string, meta: Record<string, unknown>): Promise<ComposerDelivery> {
    if (attempt > 1) {
      // Home moves an input from Pending to the transcript. Read in that order.
      const lookup = { token: credentials.token, sessionId, localId: deliveryId, signal };
      if (await readPendingQueueV2MessageByLocalIdFromServer(lookup)) return { kind: 'accepted' };
      if (signal.aborted) return { kind: 'unconfirmed' };
      const transcript = await findTranscriptEncryptedMessageByLocalIdV2({
        ...lookup, serverUrl: resolveServerHttpBaseUrl(), includeRetainedInput: true,
      });
      if (transcript.type === 'found') return { kind: 'accepted' };
      if (transcript.type !== 'not_found') return { kind: 'unconfirmed' };
      if (transcript.inputDisposition) return { kind: 'refused', code: transcript.inputDisposition.code };
    }
    if (signal.aborted) return { kind: 'unconfirmed' };
    let messageMeta = meta;
    if (stages?.length) {
      const accountId = readAccountIdFromToken(credentials.token);
      const automationId = caller.automationId;
      const attachments = params.scheduledAttachments;
      const unavailable = { kind: 'refused', code: 'scheduled_attachment_unavailable' } as const;
      if (!attachments || !accountId || !automationId) return unavailable;
      try {
        const workingDirectory = await attachments.resolveHostedSessionWorkingDirectory(sessionId, credentials, signal);
        if (!workingDirectory) return unavailable;
        const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs, expiryTrigger: 'owner' });
        try {
          const rpc = registerTransferUploadRpcHandlers({ registerHandler: () => {} }, {
            workingDirectory, store, sessionAttachment: { sessionId },
            attachmentUpload: { resolveSessionWorkingDirectory: async requested => requested === sessionId ? workingDirectory : null },
          });
          const prepared = await materializeSessionAttachments({
            stages: attachments.stages, claimant: { accountId, automationId }, stagedAttachments: stages,
            rpc, resolveSessionAttachment: handle => store.getIssuedAttachment(handle),
            sessionId, messageLocalId: deliveryId, text, meta, signal,
          });
          if (!prepared.success) return { kind: 'refused', code: prepared.code, unavailableAttachmentName: prepared.name };
          messageMeta = prepared.value.meta;
        } finally {
          await store.dispose();
        }
      } catch {
        if (signal.aborted) return { kind: 'unconfirmed' };
        return unavailable;
      }
    }
    const result = await sendSessionMessage({
      credentials, idOrPrefix: sessionId, message: text, messageMeta,
      preserveComposerMeta: true, exactSessionId: true, localId: deliveryId,
      executionAuthority: 'account_automation', signal, wait: false,
      timeoutMs: resolveSessionMessageAdmissionTimeoutMs(),
      requestedAction: { v: 1, kind: 'enqueue' },
    });
    const admission = result.admissionResult;
    if (admission?.status === 'rejected') return { kind: 'refused', code: admission.code };
    if (admission?.status === 'accepted' || admission?.status === 'alreadyAccepted') {
      return admission.localId === deliveryId && !(result.ok && result.suppressed)
        ? { kind: 'accepted' }
        : { kind: 'unconfirmed' };
    }
    if (admission?.status === 'outcomeUnknown' || result.ok) return { kind: 'unconfirmed' };
    if (result.code === 'timeout' || result.code === 'cancelled') return { kind: 'unconfirmed' };
    return { kind: 'refused', code: result.code === 'session_archived' ? 'session_input_archived' : result.code };
  }

  if (composer.kind === 'message') {
    const { sessionId, text, meta } = composer;
    const messageMeta = meta.scheduledSend && params.scheduledFor !== undefined
      ? { ...meta, scheduledSend: { ...meta.scheduledSend, scheduledAt: params.scheduledFor } }
      : meta;
    return await send(sessionId, text, messageMeta);
  }

  const authored = { ...composer.input, creationKey: SessionCreationKeyV1Schema.parse(deliveryId) };
  const withStagedFirstInput = stages?.length ? applyFirstMessageTitle(authored, stages.length) : undefined;
  const input = withStagedFirstInput ? { ...withStagedFirstInput, initialInput: undefined } : authored;
  // A person scheduled this start and its files, which is their yes. An Agent's start would need the Session of the
  // Agent that asks for it.
  const context: ActionExecutorContext = {
    surface: 'cli', authority: 'account_automation', bypassApprovals: true,
    actionCaller: caller, actionRequestId: deliveryId, signal,
  };

  let bornSessionId: string | undefined;
  if (attempt > 1) {
    const identity = resolveSessionSpawnCreationIdentity(input, context);
    if (!identity) return { kind: 'unconfirmed' };
    try {
      const lookup = await lookupSessionsByTags({ token: credentials.token, tags: [identity.sessionCreationTag], signal });
      if (lookup.state !== 'available' || lookup.sessions.length > 1) return { kind: 'unconfirmed' };
      const [session] = lookup.sessions;
      if (session && session.tag !== identity.sessionCreationTag) return { kind: 'unconfirmed' };
      bornSessionId = session?.id;
    } catch {
      return { kind: 'unconfirmed' };
    }
  }
  if (signal.aborted) return { kind: 'unconfirmed' };
  if (bornSessionId && withStagedFirstInput) return await sendStagedFirstInput(bornSessionId, withStagedFirstInput.initialInput);
  if (!bornSessionId) {
    if (params.birthRecoveryOnly) return { kind: 'refused', code: 'schedule_time_passed' };
    if (stages?.length) {
      const accountId = readAccountIdFromToken(credentials.token);
      const automationId = caller.automationId;
      const store = params.scheduledAttachments?.stages;
      const unavailable = { kind: 'refused', code: 'scheduled_attachment_unavailable' } as const;
      for (const handle of stages) {
        if (signal.aborted) return { kind: 'unconfirmed' };
        if (!accountId || !automationId || !store) return { ...unavailable, unavailableAttachmentName: handle.name };
        const stage = await store.readAttachment({ handle, claimant: { accountId, automationId } });
        if (stage.status !== 'ready') return { ...unavailable, unavailableAttachmentName: stage.name };
      }
    }
  }
  if (signal.aborted) return { kind: 'unconfirmed' };
  if (!params.actionExecutor) return refuseStart('target_unavailable');
  const result = await params.actionExecutor.execute(SESSION_SPAWN_NEW_ACTION_ID_V1, input,
    bornSessionId ? { ...context, resumeActionRequest: true } : context);
  if (!result.ok) return isSessionStartOutcomeUnknownV1(result.errorCode)
    ? { kind: 'unconfirmed' }
    : refuseStart(result.errorCode);
  if (ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) {
    return refuseStart('approval_required');
  }
  const parsed = SessionSpawnNewActionResultV1Schema.safeParse(result.result);
  if (!parsed.success || parsed.data.type === 'pending') return { kind: 'unconfirmed' };
  const started = parsed.data;
  if (started.type === 'error') {
    return isSessionStartOutcomeUnknownV1(started.code)
      ? { kind: 'unconfirmed' }
      : refuseStart(started.code, 'sessionId' in started ? started.sessionId : undefined);
  }
  if (started.initialInput.status === 'rejected') {
    return refuseStart(started.initialInput.code, started.sessionId);
  }
  if (started.initialInput.status === 'outcomeUnknown'
    || (started.initialInput.status === 'notRequested' && hasSessionSpawnFirstInputV1(input))) {
    return { kind: 'unconfirmed' };
  }
  if (withStagedFirstInput) return await sendStagedFirstInput(started.sessionId, withStagedFirstInput.initialInput);
  return { kind: 'accepted', producedSessionId: started.sessionId };

  function refuseStart(code: string, producedSessionId = bornSessionId): ComposerDelivery {
    return { kind: 'refused', code, producedSessionId };
  }

  async function sendStagedFirstInput(sessionId: string, first: typeof authored.initialInput): Promise<ComposerDelivery> {
    const meta = {
      ...(first?.structuredInput ? { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: first.structuredInput } : {}),
      ...(first?.workStartPreferencesV1 ? { workStartPreferencesV1: first.workStartPreferencesV1 } : {}),
      ...(first?.reviewComments ? {
        displayText: first.reviewComments.displayText,
        happier: { kind: 'review_comments.v1', payload: { sessionId, comments: first.reviewComments.comments } },
      } : {}),
    };
    const delivery = await send(sessionId, first?.text ?? '', meta);
    return delivery.kind === 'unconfirmed' ? delivery : { ...delivery, producedSessionId: sessionId };
  }
}
