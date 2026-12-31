import * as React from 'react';
import { readSessionRuntimeIssueNativeAuthAgentId, runtimeFailureDiagnosticLocalId } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import {
  buildRuntimeAuthRecoveryAttemptId,
  buildRuntimeAuthRecoveryAttemptTransitionLocalId,
  buildRuntimeAuthSignInRecoveredLocalId,
  buildRuntimeAuthSignInReportId,
} from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { readHostFollowInput, type Message } from '@happier-dev/session-core/messages';
import { isPersonWroteFollowInput } from '@/sync/domains/session/input/hostAuthoredInput';
import { isWithdrawnAssistantRow } from '@/sync/domains/messages/isWithdrawnAssistantRow';
import type { TranscriptWorkflowRunStarts } from '@/sync/store/latestWorkerUpdates';
import { isWorkflowRunNoticeRepresentedByStart } from '../turnGrouping/workflowTranscriptTurns';

import {
  filterVisibleContextCompactionLifecycleMessageIds,
  readContextCompactionLifecycleId,
} from './contextCompactionLifecycleProjection';
import {
  isRuntimeIssueMessageMeta,
  readRuntimeIssueMessageMeta,
} from './runtimeIssueMessage';
import { createSpokenTurnRepeatReader } from './spokenTurnRepeat';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { isUsageLimitedRuntimeIssue } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { endsUsageLimitWait, filterVisitorTranscriptMessageIds, isExhaustedPoolRetryEvent, isUsageLimitRetryEvent, isUsageLimitWaitEvent } from './visitorTranscriptRows';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { pendingDeliveryWaitsForOwnerInEmbed } from '@/components/sessions/pending/pendingMessageVisualState';

export type TranscriptRuntimeIssueRepeatCountByMessageId = Readonly<
  Record<string, number>
>;

const EMPTY_REPEAT_COUNTS: TranscriptRuntimeIssueRepeatCountByMessageId =
  Object.freeze({});

type CachedTranscriptVisibilityProjection = Readonly<{
  messageIdsOldestFirst: readonly string[];
  workflowRunStarts: TranscriptWorkflowRunStarts | undefined;
  pendingMessages: readonly PendingMessage[] | undefined;
  ownerAccountId: string | undefined;
  visible: string[];
  counts: TranscriptRuntimeIssueRepeatCountByMessageId;
}>;

const visibilityProjectionCacheByMessages = new WeakMap<
  Readonly<Record<string, Message>>,
  CachedTranscriptVisibilityProjection
>();

function readTextRuntimeIssue(message: Message | undefined) {
  return message?.kind === 'agent-text' && message.isThinking !== true
    ? readRuntimeIssueMessageMeta(message.meta)
    : null;
}

type TextRuntimeIssue = ReturnType<typeof readTextRuntimeIssue>;

function connectedAccountKey(account: Readonly<{ serviceId: string; profileId?: string | null; groupId?: string | null }>): string {
  return JSON.stringify([account.serviceId, account.profileId ?? null, account.groupId ?? null]);
}

/** Two failure rows repeat each other when they say the same thing for the same typed cause. */
function readRuntimeIssueRepeatKey(
  message: Message | undefined,
  issue: TextRuntimeIssue,
  isSignIn: boolean,
  accountKey: string | null,
): string | null {
  if (
    message?.kind !== 'agent-text' ||
    message.isThinking === true ||
    (isSignIn && accountKey === null) ||
    (!issue && !isRuntimeIssueMessageMeta(message.meta))
  )
    return null;
  return JSON.stringify([
    issue?.code ?? message.meta?.runtimeIssueCode ?? null,
    issue?.source ?? null,
    message.text,
    accountKey,
  ]);
}

function isPersonWroteNotice(message: Message | undefined, ownerAccountId: string | undefined): boolean {
  return message?.kind === 'user-text' && isPersonWroteFollowInput(readHostFollowInput(message, undefined, ownerAccountId));
}

/** The limit's own line and the card above the composer say that the Session waits, and until when. An embed has no card. */
function isUsageLimitRetryToldElsewhere(message: Message | undefined): boolean {
  return message?.kind === 'agent-event' && isUsageLimitRetryEvent(message.event) && !isExhaustedPoolRetryEvent(message.event);
}

/**
 * One wait for a limit is one line, however many rows the computer wrote about it: the refused message's own line, or
 * the latest wait where nothing was refused. The card above the composer says the rest. Returns the row that line replaces.
 */
function createUsageLimitLineReader() {
  let line: Readonly<{ id: string; refused: boolean }> | null = null;
  return (id: string, message: Message | undefined): string | null => {
    if (!message) return null;
    const refused = isUsageLimitedRuntimeIssue(readTextRuntimeIssue(message));
    if (refused || (message.kind === 'agent-event' && isUsageLimitWaitEvent(message.event))) {
      if (line?.refused && !refused) return id;
      const replaced = line && !line.refused ? line.id : null;
      line = { id, refused };
      return replaced;
    }
    if (message.kind !== 'agent-event' || endsUsageLimitWait(message.event)) line = null;
    return null;
  };
}

function createRuntimeIssueRowReader() {
  const questionsByRecoveryId = new Map<string, string>();
  const questionsByAccount = new Map<string, string>();
  const reconnectNoticeIds = new Set<string>();
  return (message: Message | undefined): Readonly<{ repeatKey: string | null; replacedRow?: string }> => {
    // The failed message's own row already names this account and leads to its sign-in.
    if (message?.kind === 'agent-event' && message.event.type === 'connected-service-runtime-auth-recovery'
      && message.event.status === 'cancelled'
      && message.event.reason === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired
      && message.localId && reconnectNoticeIds.has(message.localId)) return { repeatKey: null, replacedRow: message.id };
    if (message?.kind === 'agent-event' && message.event.type === 'connected-service-runtime-auth-recovery'
      && message.event.status === 'recovered' && message.event.reason === 'sign_in_recovery_succeeded') {
      const accountKey = message.event.profileId ? connectedAccountKey(message.event) : null;
      const exact = message.localId ? questionsByRecoveryId.get(message.localId) : undefined;
      const replacedRow = exact ?? (accountKey ? questionsByAccount.get(accountKey) : undefined);
      if (message.localId) questionsByRecoveryId.delete(message.localId);
      if (accountKey) questionsByAccount.delete(accountKey);
      return { repeatKey: null, replacedRow };
    }

    const issue = readTextRuntimeIssue(message);
    const isSignIn = readSessionRuntimeIssueNativeAuthAgentId(issue) !== null;
    const account = issue?.usageLimit?.connectedService;
    const accountKey = isSignIn && account?.profileId ? connectedAccountKey(account) : null;
    if (message && isSignIn) {
      if (message.localId) questionsByRecoveryId.set(buildRuntimeAuthSignInRecoveredLocalId(message.localId), message.id);
      if (message.localId && account) reconnectNoticeIds.add(buildRuntimeAuthRecoveryAttemptTransitionLocalId({
        attemptId: buildRuntimeAuthRecoveryAttemptId(buildRuntimeAuthSignInReportId(message.localId)), transition: 'terminal',
      }));
      if (accountKey) questionsByAccount.set(accountKey, message.id);
    }
    return { repeatKey: readRuntimeIssueRepeatKey(message, issue, isSignIn, accountKey) };
  };
}

/**
 * A run of identical runtime failure rows with nothing visible between them (a Session that failed the
 * same way turn after turn) reads as one row: the latest, carrying the run's size. The persisted rows
 * are untouched; only which of them is drawn is decided here.
 */
function collectHiddenTranscriptRows(
  visibleMessageIdsOldestFirst: readonly string[],
  messagesById: Readonly<Record<string, Message>>,
  embed: boolean,
  workflowRunStarts: TranscriptWorkflowRunStarts | undefined,
  ownerAccountId: string | undefined,
): Readonly<{
  hidden: ReadonlySet<string>;
  counts: TranscriptRuntimeIssueRepeatCountByMessageId;
}> | null {
  let hidden: Set<string> | null = null;
  let counts: Record<string, number> | null = null;
  let previousKey: string | null = null;
  let previousId: string | null = null;
  let runLength = 0;
  const readSpokenTurnRepeat = createSpokenTurnRepeatReader();
  const readRuntimeIssueRow = createRuntimeIssueRowReader();
  const readUsageLimitLine = createUsageLimitLineReader();
  for (const messageId of visibleMessageIdsOldestFirst) {
    const message = messagesById[messageId];
    if (!embed && isUsageLimitRetryToldElsewhere(message)) {
      (hidden ??= new Set()).add(messageId);
      continue;
    }
    const replacedLimitLine = embed ? null : readUsageLimitLine(messageId, message);
    if (replacedLimitLine !== null) (hidden ??= new Set()).add(replacedLimitLine);
    if (replacedLimitLine === messageId) continue;
    if (isWithdrawnAssistantRow(message) || isPersonWroteNotice(message, ownerAccountId)
      || isWorkflowRunNoticeRepresentedByStart(message, workflowRunStarts, messagesById)) {
      (hidden ??= new Set()).add(messageId);
    }
    const { repeatKey: key, replacedRow } = readRuntimeIssueRow(message);
    if (replacedRow !== undefined) (hidden ??= new Set()).add(replacedRow);
    const spokenRepeat = readSpokenTurnRepeat(message);
    if (spokenRepeat !== null) (hidden ??= new Set()).add(spokenRepeat);
    if (key !== null && key === previousKey && previousId !== null) {
      (hidden ??= new Set()).add(previousId);
      runLength += 1;
      counts ??= {};
      delete counts[previousId];
      counts[messageId] = runLength;
    } else {
      runLength = 1;
    }
    previousKey = key;
    previousId = messageId;
  }
  return hidden ? { hidden, counts: counts ?? EMPTY_REPEAT_COUNTS } : null;
}

function resolveTranscriptVisibilityProjection(
  messageIdsOldestFirst: readonly string[],
  messagesById: Readonly<Record<string, Message>>,
  workflowRunStarts?: TranscriptWorkflowRunStarts,
  pendingMessages?: readonly PendingMessage[] | null,
  ownerAccountId?: string,
): CachedTranscriptVisibilityProjection {
  const embed = isEmbedWindowContext();
  const visitorPending = embed && pendingMessages?.length ? pendingMessages : undefined;
  const cached = visibilityProjectionCacheByMessages.get(messagesById);
  if (
    cached
    && cached.messageIdsOldestFirst === messageIdsOldestFirst
    && cached.workflowRunStarts === workflowRunStarts
    && cached.pendingMessages === visitorPending
    && cached.ownerAccountId === ownerAccountId
  ) {
    return cached;
  }
  // A visitor's frame starts from the rows a visitor may read.
  const readableIds = embed ? filterVisitorTranscriptMessageIds(messageIdsOldestFirst, messagesById) : messageIdsOldestFirst;
  let waitingDiagnosticLocalIds: Set<string> | undefined;
  for (const pending of visitorPending ?? []) {
    if (pending.localId && pending.pendingDeliveryStatus === 'blocked' && pendingDeliveryWaitsForOwnerInEmbed(pending)) {
      // The runtime failure projector persists input-rejected diagnostics under this input-local ID.
      (waitingDiagnosticLocalIds ??= new Set()).add(runtimeFailureDiagnosticLocalId(pending.localId));
    }
  }
  const candidateIds = waitingDiagnosticLocalIds ? readableIds.filter(id => {
    const message = messagesById[id];
    return message?.kind !== 'agent-text' || !message.localId
      || !waitingDiagnosticLocalIds.has(message.localId)
      || readRuntimeIssueMessageMeta(message.meta)?.inputRejected !== true;
  }) : readableIds;

  let hasContextCompactionLifecycle = false;
  let hidden: Set<string> | null = null;
  let counts: Record<string, number> | null = null;
  let previousKey: string | null = null;
  let previousId: string | null = null;
  let runLength = 0;
  const readSpokenTurnRepeat = createSpokenTurnRepeatReader();
  const readRuntimeIssueRow = createRuntimeIssueRowReader();
  const readUsageLimitLine = createUsageLimitLineReader();

  for (let index = 0; index < candidateIds.length; index += 1) {
    const messageId = candidateIds[index]!;
    const message = messagesById[messageId];
    if (message && readContextCompactionLifecycleId(message) !== null) {
      hasContextCompactionLifecycle = true;
      break;
    }
    if (!embed && isUsageLimitRetryToldElsewhere(message)) {
      (hidden ??= new Set()).add(messageId);
      continue;
    }
    const replacedLimitLine = embed ? null : readUsageLimitLine(messageId, message);
    if (replacedLimitLine !== null) (hidden ??= new Set()).add(replacedLimitLine);
    if (replacedLimitLine === messageId) continue;
    if (isWithdrawnAssistantRow(message) || isPersonWroteNotice(message, ownerAccountId)
      || isWorkflowRunNoticeRepresentedByStart(message, workflowRunStarts, messagesById)) {
      (hidden ??= new Set()).add(messageId);
    }
    const { repeatKey: key, replacedRow } = readRuntimeIssueRow(message);
    if (replacedRow !== undefined) (hidden ??= new Set()).add(replacedRow);
    const spokenRepeat = readSpokenTurnRepeat(message);
    if (spokenRepeat !== null) (hidden ??= new Set()).add(spokenRepeat);
    if (key !== null && key === previousKey && previousId !== null) {
      (hidden ??= new Set()).add(previousId);
      runLength += 1;
      counts ??= {};
      delete counts[previousId];
      counts[messageId] = runLength;
    } else {
      runLength = 1;
    }
    previousKey = key;
    previousId = messageId;
  }

  let visible: string[];
  let resolvedCounts: TranscriptRuntimeIssueRepeatCountByMessageId;
  if (hasContextCompactionLifecycle) {
    const compactionVisible = filterVisibleContextCompactionLifecycleMessageIds(
      candidateIds,
      messagesById,
    );
    const runs = collectHiddenTranscriptRows(compactionVisible, messagesById, embed, workflowRunStarts, ownerAccountId);
    visible = runs
      ? compactionVisible.filter((messageId) => !runs.hidden.has(messageId))
      : compactionVisible;
    resolvedCounts = runs?.counts ?? EMPTY_REPEAT_COUNTS;
  } else {
    visible = hidden
      ? candidateIds.filter((messageId) => !hidden!.has(messageId))
      : candidateIds.slice();
    resolvedCounts = counts ?? EMPTY_REPEAT_COUNTS;
  }

  const projection: CachedTranscriptVisibilityProjection = {
    messageIdsOldestFirst,
    workflowRunStarts,
    pendingMessages: visitorPending,
    ownerAccountId,
    visible,
    counts: resolvedCounts,
  };
  visibilityProjectionCacheByMessages.set(messagesById, projection);
  return projection;
}

/** The transcript's one row-visibility decision for committed messages, shared by linear and turn grouping. */
export function filterVisibleTranscriptMessageIds(
  messageIdsOldestFirst: readonly string[],
  messagesById: Readonly<Record<string, Message>>,
  workflowRunStarts?: TranscriptWorkflowRunStarts,
  pendingMessages?: readonly PendingMessage[] | null,
  ownerAccountId?: string,
): string[] {
  return resolveTranscriptVisibilityProjection(
    messageIdsOldestFirst,
    messagesById,
    workflowRunStarts,
    pendingMessages,
    ownerAccountId,
  ).visible;
}

/** How many identical failures the drawn row of each repeated run stands for (absent for a single failure). */
export function resolveTranscriptRuntimeIssueRepeatCountByMessageId(
  input: Readonly<{
    messageIdsOldestFirst: readonly string[];
    messagesById: Readonly<Record<string, Message>>;
    workflowRunStarts?: TranscriptWorkflowRunStarts;
    pendingMessages?: readonly PendingMessage[];
    ownerAccountId?: string;
  }>,
): TranscriptRuntimeIssueRepeatCountByMessageId {
  return resolveTranscriptVisibilityProjection(
    input.messageIdsOldestFirst,
    input.messagesById,
    input.workflowRunStarts,
    input.pendingMessages,
    input.ownerAccountId,
  ).counts;
}

/** The transcript root's repeat counts, read only by failure rows. */
export const TranscriptRuntimeIssueRepeatCountsContext = React.createContext<TranscriptRuntimeIssueRepeatCountByMessageId>(EMPTY_REPEAT_COUNTS);

export function useTranscriptRuntimeIssueRepeatCount(messageId: string): number | null {
    const count = React.useContext(TranscriptRuntimeIssueRepeatCountsContext)[messageId];
    return typeof count === 'number' && count > 1 ? count : null;
}
