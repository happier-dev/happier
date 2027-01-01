import { isNonSteerablePromptPayload } from '@/cli/parsers/specialCommands';
import type { UsageLimitRecoveryAdmissionV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { SessionReviewInput } from '@/agent/reviews/normalize/sessionReviewAnswer';
import { claimedPendingInputOriginal, nativePendingVerifiedPresentWriter, type ClaimedPendingInputOriginal, type NativePendingPresentWriter, type PermissionMode } from '@/api/types';
import { readSessionFollowWakeCoalescingSourceV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import type {
  SessionModelRef,
  CallerInputConstraintsV1,
  SessionInputCausalPermissionAuthorityV1,
  SessionMediaItemV1,
  WorkerUpdateV1,
  SessionMessageProvenance,
} from '@happier-dev/protocol';
import type { HappierStructuredInputV1 } from '@happier-dev/protocol/runtime';
import type { SessionFollowQueuedDelivery, SessionFollowReconciledContext } from '@/agent/runtime/session/follow/sessionFollowContextReconciler';
import type { WorkflowInvocationIdentity } from '@/agent/runtime/session/contextOnly/hostContextOnlyInput';
import type { WorkflowStepWithdrawal } from '@/agent/runtime/session/contextOnly/workflowStepWithdrawal';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { SessionInputReturnedAnswerV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SessionInputForgeEvidenceV1 } from '@happier-dev/protocol/sessions/messages/sessionInputForgeEvidenceV1';
import type { DiscussionAddressingV1 } from '@happier-dev/protocol/discussions/participants';
import type { FileReviewNoteV1 } from '@happier-dev/protocol/messages/structured/fileReviewNoteV1';
import type { SessionAttachmentDescriptorV1 } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';

export type HostContextOnlyInput = (
  | Readonly<{ kind: 'session_follow'; prepared: SessionFollowReconciledContext }>
  | Readonly<{
      kind: 'worker_update'; update: WorkerUpdateV1;
      requestLocalId?: string;
      recheckAdmission: (signal: AbortSignal) => Promise<boolean>;
      acknowledgeAccepted: () => void;
    }>
  | Readonly<{
      kind: 'workflow_step'; localInputId: string; text: string;
      workflowInvocation: WorkflowInvocationIdentity;
      workDepth: number;
      isWorkflowStepDeliverable: (input: Readonly<{ localInputId: string }>) => Promise<boolean>;
      withdrawal: WorkflowStepWithdrawal;
      acknowledgeAccepted: () => void;
    }>
) & Readonly<{ commitHostEvent: (workerEvents?: readonly Readonly<{ localId: string; update: WorkerUpdateV1 }>[]) => Promise<void> }>;

export type PermissionModeQueuedPromptMode = Readonly<{
  workStartPlanModeUpdatedAt?: number;
  workStartPreferencesV1?: import('@happier-dev/protocol/sessions/workStartPreferencesV1').WorkStartPreferencesV1;
  discussionAddressing?: DiscussionAddressingV1;
  actionRequestAttributionV1?: ActionRequestAttributionV1;
  callerInputConstraints?: CallerInputConstraintsV1;
  permissionMode: PermissionMode;
  admittedUsageLimitRecoveryPreference?: UsageLimitRecoveryAdmissionV1;
  appendSystemPrompt?: string | null;
  modelSelection?: SessionModelRef;
  suppressUserEcho?: boolean;
  /** Set by the host for prepared prompts. In the queue only, reuses the originating turn's admission. */
  providerPromptAlreadyResolved?: boolean;
  /** Exact admitted-input authority; this is part of the batching identity. */
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  /** Host-rendered descriptive block; exact bytes are part of batching identity. */
  inputContextBlock?: string;
  /** Protected admission provenance retained as data for host turn stamping. */
  inputProvenance?: SessionMessageProvenance;
  returnedAnswer?: SessionInputReturnedAnswerV1;
}>;

export type PermissionModeQueuedPrompt = Readonly<{
  [claimedPendingInputOriginal]?: readonly ClaimedPendingInputOriginal[];
  /** Validated descriptive note backed by the original informational admission receipt. */
  fileReviewNote?: FileReviewNoteV1;
  fileReviewNoteContext?: readonly Readonly<{ note: FileReviewNoteV1; localId: string | null; userMessageSeq: number | null }>[];
  workStartPlanModeUpdatedAt?: number;
  workStartPreferencesV1?: import('@happier-dev/protocol/sessions/workStartPreferencesV1').WorkStartPreferencesV1;
  discussionAddressing?: DiscussionAddressingV1;
  actionRequestAttributionV1?: ActionRequestAttributionV1;
  /** The sender's Git name, sealed for the daemon that admits this turn (`sessionGitIdentityV1.ts`). */
  sealedGitIdentityV1?: string;
  /** A schedule, a followed Session, an Automation, another Session's Agent or an answer brought it (`turnRequester.ts`). */
  nobodyTyped?: true;
  followsSessionPolicy?: true;
  text: string;
  /** Original user text when the Agent receives a rendered prompt. */
  displayText?: string;
  localId: string | null;
  opensPendingDrain?: true;
  pendingSessionMessageCollection?: true;
  /** Home's exact claim timestamp, used when a collected report is returned to Pending. */
  pendingClaimUpdatedAt?: number;
  localIds?: readonly string[];
  structuredInput?: HappierStructuredInputV1;
  forgeEvidence?: SessionInputForgeEvidenceV1;
  /** Upload descriptors from this message's canonical attachments.v1 metadata. */
  attachments?: readonly SessionAttachmentDescriptorV1[];
  /** Exact durable items matched to the admitted Composer SessionMedia refs. */
  sessionMedia?: readonly SessionMediaItemV1[];
  /** Exact transcript rows used only to suppress replay of host-consumed local commands. */
  userMessageSeq?: number | null;
  userMessageSeqs?: readonly number[];
  /** Choice delivered by the verified starter of this job. */
  admittedUsageLimitRecoveryPreference?: UsageLimitRecoveryAdmissionV1;
  /** Immutable authority for the exact admitted input(s) in this queue batch. */
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  /** Host-rendered descriptive block applied only at the provider boundary. */
  inputContextBlock?: string;
  inputProvenance?: SessionMessageProvenance;
  /** The Review this input asks the Session to answer; its own Workflow invocation keeps it unbatched. */
  reviewInput?: SessionReviewInput;
  returnedAnswer?: SessionInputReturnedAnswerV1;
  /** Waiting turn named by the Session's own queued question response. */
  continuesTurnId?: string;
  /** Retained information joins this real input without adopting its authority. */
  returnedAnswerContext?: readonly Readonly<{
    reply: SessionInputReturnedAnswerV1; text: string;
    localId: string | null; userMessageSeq: number | null;
  }>[];
  /** Each original retains its own protected source description and prose. */
  collectedSessionMessages?: readonly (Readonly<{ localId: string; userMessageSeq: number | null; claimUpdatedAt?: number }> & (
    | Readonly<{ kind: 'message'; text: string; inputContextBlock?: string; inputProvenance?: SessionMessageProvenance }>
    | Readonly<{ kind: 'follow' }>
  ))[];
  /** Public receipt-bound originals retain their own identity when joining another turn. */
  followDeliveries?: readonly SessionFollowQueuedDelivery[];
  /** Trusted host-only turn input. It is never inserted into MessageQueue/Pending/transcript. */
  hostContextOnly?: HostContextOnlyInput;
}> & NativePendingPresentWriter;

function appendUniqueString(target: string[], value: unknown): void {
  if (typeof value !== 'string' || value.trim().length === 0 || target.includes(value)) return;
  target.push(value);
}

function appendUniqueSeq(target: number[], value: unknown): void {
  if (!Number.isSafeInteger(value) || (value as number) < 0) return;
  if (target.includes(value as number)) return;
  target.push(value as number);
}

export function normalizePermissionModeQueuedPromptLocalIds(
  prompt: PermissionModeQueuedPrompt,
): string[] {
  const localIds: string[] = [];
  appendUniqueString(localIds, prompt.localId);
  for (const localId of prompt.localIds ?? []) {
    appendUniqueString(localIds, localId);
  }
  return localIds;
}

export function normalizePermissionModeQueuedPromptUserMessageSeqs(
  prompt: PermissionModeQueuedPrompt,
): number[] {
  const seqs: number[] = [];
  for (const seq of prompt.userMessageSeqs ?? []) {
    appendUniqueSeq(seqs, seq);
  }
  appendUniqueSeq(seqs, prompt.userMessageSeq);
  return seqs;
}

export function readHighestPermissionModeQueuedPromptUserMessageSeq(
  prompt: PermissionModeQueuedPrompt,
): number | null {
  const seqs = normalizePermissionModeQueuedPromptUserMessageSeqs(prompt);
  return seqs.length === 0 ? null : Math.max(...seqs);
}

export function combinePermissionModeQueuedPrompts(
  prompts: readonly PermissionModeQueuedPrompt[],
): PermissionModeQueuedPrompt {
  if (prompts.some((prompt) => prompt.hostContextOnly)) {
    throw new Error('Host context-only prompts cannot be queued or batched');
  }
  if (prompts.length > 1 && prompts.some((prompt) => prompt.structuredInput || prompt.forgeEvidence || prompt.attachments?.length)) {
    // Structured input carries one message's fresh dispatch-time context. Queue insertion must
    // isolate it, so reaching the prose batcher would either merge incompatible context or drop
    // a later structured entry.
    throw new Error('Cannot combine multiple structured prompts');
  }
  const [first] = prompts;
  if (prompts.some(prompt => !sameStrictJsonValue(prompt.discussionAddressing ?? null, first?.discussionAddressing ?? null))) {
    throw new Error('Cannot combine distinct Discussion question cutoffs');
  }
  if (prompts.some(prompt => !sameStrictJsonValue(
    prompt.actionRequestAttributionV1 ?? null, first?.actionRequestAttributionV1 ?? null,
  ))) {
    throw new Error('Cannot combine distinct admitted request causes');
  }
  const localIds: string[] = [];
  const userMessageSeqs: number[] = [];
  for (const prompt of prompts) {
    for (const localId of normalizePermissionModeQueuedPromptLocalIds(prompt)) {
      appendUniqueString(localIds, localId);
    }
    for (const seq of normalizePermissionModeQueuedPromptUserMessageSeqs(prompt)) {
      appendUniqueSeq(userMessageSeqs, seq);
    }
  }
  const claimedOriginals = prompts.flatMap(prompt => prompt[claimedPendingInputOriginal] ?? []);
  const maxUserMessageSeq = userMessageSeqs.length === 0 ? null : Math.max(...userMessageSeqs);
  return {
    ...(first?.workStartPreferencesV1 ? { workStartPreferencesV1: first.workStartPreferencesV1 } : {}),
    ...(first?.workStartPlanModeUpdatedAt !== undefined ? { workStartPlanModeUpdatedAt: first.workStartPlanModeUpdatedAt } : {}),
    ...(first?.discussionAddressing ? { discussionAddressing: first.discussionAddressing } : {}),
    text: prompts.map((prompt) => prompt.text).join('\n'),
    ...(claimedOriginals.length ? { [claimedPendingInputOriginal]: claimedOriginals } : {}),
    ...(prompts.some(prompt => prompt.displayText !== undefined)
      ? { displayText: prompts.map(prompt => prompt.displayText ?? prompt.text).join('\n') } : {}),
    localId: first?.localId ?? null,
    ...(prompts.length === 1 && first?.opensPendingDrain ? { opensPendingDrain: true as const } : {}),
    ...(prompts.length === 1 && first?.pendingSessionMessageCollection ? { pendingSessionMessageCollection: true as const } : {}),
    ...(first?.actionRequestAttributionV1 ? { actionRequestAttributionV1: first.actionRequestAttributionV1 } : {}),
    ...(prompts.length > 0 && prompts.every(prompt => prompt.followsSessionPolicy) ? { followsSessionPolicy: true as const } : {}),
    ...(prompts.length > 0 && prompts.every(prompt => prompt.nobodyTyped) ? { nobodyTyped: true as const } : {}),
    ...(first?.structuredInput ? { structuredInput: first.structuredInput } : {}),
    ...(first?.forgeEvidence ? { forgeEvidence: first.forgeEvidence } : {}),
    ...(first?.attachments ? { attachments: first.attachments } : {}),
    ...(first?.sessionMedia ? { sessionMedia: first.sessionMedia } : {}),
    ...(localIds.length === 0 ? {} : { localIds }),
    ...(maxUserMessageSeq === null ? {} : { userMessageSeq: maxUserMessageSeq }),
    ...(userMessageSeqs.length === 0 ? {} : { userMessageSeqs }),
    ...(prompts.length === 1 && first?.sealedGitIdentityV1 ? { sealedGitIdentityV1: first.sealedGitIdentityV1 } : {}),
    ...(prompts.length === 1 && first?.[nativePendingVerifiedPresentWriter]
      ? { [nativePendingVerifiedPresentWriter]: first[nativePendingVerifiedPresentWriter] } : {}),
    ...(first?.causalPermissionAuthority
      ? { causalPermissionAuthority: first.causalPermissionAuthority }
      : {}),
    ...(first?.inputContextBlock
      ? { inputContextBlock: first.inputContextBlock }
      : {}),
    ...(first?.inputProvenance ? { inputProvenance: first.inputProvenance } : {}),
    ...(first?.admittedUsageLimitRecoveryPreference
      ? { admittedUsageLimitRecoveryPreference: first.admittedUsageLimitRecoveryPreference }
      : {}),
    ...(first?.reviewInput ? { reviewInput: first.reviewInput } : {}),
    ...(first?.returnedAnswer ? { returnedAnswer: first.returnedAnswer } : {}),
    ...(first?.continuesTurnId ? { continuesTurnId: first.continuesTurnId } : {}),
    ...(first?.fileReviewNote ? { fileReviewNote: first.fileReviewNote } : {}),
    ...(prompts.some(prompt => prompt.fileReviewNoteContext?.length)
      ? { fileReviewNoteContext: prompts.flatMap(prompt => prompt.fileReviewNoteContext ?? []) } : {}),
    ...(prompts.some(prompt => prompt.returnedAnswerContext?.length)
      ? { returnedAnswerContext: prompts.flatMap(prompt => prompt.returnedAnswerContext ?? []) } : {}),
    ...(prompts.some(prompt => prompt.followDeliveries?.length)
      ? { followDeliveries: prompts.flatMap(prompt => prompt.followDeliveries ?? []) } : {}),
  };
}

/** Preserve queue order and leave every companion in custody until native representation. */
export function readFollowWakeQueuePrefix(
  queued: Iterable<PermissionModeQueuedPrompt>,
  primary?: PermissionModeQueuedPrompt,
): readonly SessionFollowQueuedDelivery[] {
  const original = (prompt: PermissionModeQueuedPrompt) =>
    prompt.followDeliveries?.find(follow => follow.localInputId === prompt.localId);
  const iterator = queued[Symbol.iterator]();
  const first = primary ?? iterator.next().value;
  if (!first || first.pendingSessionMessageCollection) return [];
  const firstFollow = original(first);
  const source = firstFollow?.quietFollowReport ? undefined : readSessionFollowWakeCoalescingSourceV1(firstFollow?.delivery, 'held_wake');
  if (source === undefined || firstFollow === undefined) return [];
  const prefix = primary ? [] : [firstFollow];
  for (let next = iterator.next(); !next.done; next = iterator.next()) {
    if (next.value.pendingSessionMessageCollection) break;
    const follow = original(next.value);
    if (follow === undefined || readSessionFollowWakeCoalescingSourceV1(follow.delivery) !== source) break;
    prefix.push(follow);
  }
  return prefix;
}

export function isNextTurnContextQueuedPrompt(prompt: PermissionModeQueuedPrompt): boolean {
  return prompt.fileReviewNote !== undefined || prompt.returnedAnswer?.delivery === 'next_turn'
    || Boolean(prompt.followDeliveries?.length && prompt.followDeliveries.every(({ delivery, quietFollowReport }) =>
      quietFollowReport || delivery.delivery === 'next_turn'));
}

export function canRetainCollectedSessionMessage(
  current: Readonly<{ message: PermissionModeQueuedPrompt; mode: PermissionModeQueuedPromptMode }>,
  next: Readonly<{ message: PermissionModeQueuedPrompt; mode: PermissionModeQueuedPromptMode }>,
  /** Everything already joined, ending with `current`: a report between two people names nobody. */
  chain: readonly Readonly<{ message: PermissionModeQueuedPrompt; mode: PermissionModeQueuedPromptMode }>[],
): boolean {
  const original = current.message;
  const opener = next.message;
  const readCause = (item: Readonly<{ message: PermissionModeQueuedPrompt; mode: PermissionModeQueuedPromptMode }>) =>
    item.mode.actionRequestAttributionV1 ?? item.message.actionRequestAttributionV1;
  // An ordinary message without an admitted cause may be another person's.
  if ([current, next].some(item => !readCause(item) && !item.message.followDeliveries?.length)) return false;
  const nextCause = readCause(next);
  for (const item of chain) {
    const cause = readCause(item);
    if (cause?.requester && nextCause?.requester && cause.requester.accountId !== nextCause.requester.accountId) return false;
    if (cause?.fromAnotherPerson && (nextCause?.requester || nextCause?.fromAnotherPerson)
      || nextCause?.fromAnotherPerson && cause?.requester) return false;
  }
  // Home owns account, admitted target, caller constraints and exact FIFO membership.
  // The host alone resolves the provider's effective mode and protected prompt kind.
  return original.localId !== null && opener.localId !== null
    && Boolean(original[claimedPendingInputOriginal]?.length && opener[claimedPendingInputOriginal]?.length)
    && current.mode.permissionMode === next.mode.permissionMode
    && (current.mode.causalPermissionAuthority?.admittedPermissionCeiling ?? current.mode.permissionMode)
      === (next.mode.causalPermissionAuthority?.admittedPermissionCeiling ?? next.mode.permissionMode)
    && !original.structuredInput && !original.forgeEvidence && !original.attachments?.length
    && !original.reviewInput && !original.returnedAnswer && !original.continuesTurnId && !original.discussionAddressing
    && !opener.discussionAddressing && !current.mode.causalPermissionAuthority?.reviewVerification
    && (current.mode.appendSystemPrompt === undefined || current.mode.appendSystemPrompt === next.mode.appendSystemPrompt)
    && (current.mode.modelSelection === undefined || sameStrictJsonValue(current.mode.modelSelection, next.mode.modelSelection ?? null))
    && !isNonSteerablePromptPayload(original.text) && !isNonSteerablePromptPayload(opener.text);
}

export function appendNextTurnContextToQueuedPrompt(
  prompt: PermissionModeQueuedPrompt,
  context: readonly PermissionModeQueuedPrompt[],
  collected: readonly PermissionModeQueuedPrompt[] = [],
): PermissionModeQueuedPrompt {
  const localIds: string[] = [];
  const userMessageSeqs: number[] = [];
  const originals: ClaimedPendingInputOriginal[] = [];
  for (const item of [...collected, prompt]) {
    for (const localId of normalizePermissionModeQueuedPromptLocalIds(item)) appendUniqueString(localIds, localId);
    for (const seq of normalizePermissionModeQueuedPromptUserMessageSeqs(item)) appendUniqueSeq(userMessageSeqs, seq);
    originals.push(...item[claimedPendingInputOriginal] ?? []);
  }
  const collectedSessionMessages = collected.map(item => {
    if (item.localId === null) throw new Error('A collected message requires its original identity');
    const identity = { localId: item.localId, userMessageSeq: item.userMessageSeq ?? null,
      ...(typeof item.pendingClaimUpdatedAt === 'number' ? { claimUpdatedAt: item.pendingClaimUpdatedAt } : {}) };
    return item.followDeliveries?.length ? { ...identity, kind: 'follow' as const }
      : { ...identity, kind: 'message' as const, text: item.text,
        ...(item.inputContextBlock ? { inputContextBlock: item.inputContextBlock } : {}),
        ...(item.inputProvenance ? { inputProvenance: item.inputProvenance } : {}) };
  });
  const answers = [...prompt.returnedAnswerContext ?? []];
  const followDeliveries = [...collected.flatMap(item => (item.followDeliveries ?? [])
    .map(follow => ({ ...follow, collectedSessionMessage: true as const }))), ...prompt.followDeliveries ?? []];
  const fileReviewNotes = [...prompt.fileReviewNoteContext ?? []];
  for (const item of context) {
    if (!isNextTurnContextQueuedPrompt(item)) throw new Error('Only protected next-turn information can join an input');
    if (item.returnedAnswer) answers.push({ reply: item.returnedAnswer, text: item.text,
      localId: item.localId, userMessageSeq: item.userMessageSeq ?? null });
    if (item.fileReviewNote && !(item.localId !== null && fileReviewNotes.some(note => note.localId === item.localId))) {
      fileReviewNotes.push({ note: item.fileReviewNote, localId: item.localId, userMessageSeq: item.userMessageSeq ?? null });
    }
    followDeliveries.push(...item.followDeliveries ?? []);
    // Retained information is represented context, not another native primary
    // input or permission witness. Its exact identity travels with that context.
  }
  // Without this, a guest's text before an unnamed report would run for whoever typed last.
  const namesPerson = (item: PermissionModeQueuedPrompt) =>
    Boolean(item.actionRequestAttributionV1?.requester || item.actionRequestAttributionV1?.fromAnotherPerson);
  const sender = namesPerson(prompt) ? undefined : collected.find(namesPerson)?.actionRequestAttributionV1;
  return { ...prompt,
    ...(sender ? { actionRequestAttributionV1: sender } : {}),
    ...(originals.length ? { [claimedPendingInputOriginal]: originals } : {}),
    ...(collectedSessionMessages.length ? { collectedSessionMessages } : {}),
    ...(fileReviewNotes.length ? { fileReviewNoteContext: fileReviewNotes } : {}),
    localIds, ...(userMessageSeqs.length ? { userMessageSeqs } : {}),
    ...(answers.length ? { returnedAnswerContext: answers } : {}),
    ...(followDeliveries.length ? { followDeliveries } : {}) };
}
