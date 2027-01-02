import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { ActionRequiredAuthority } from '@happier-dev/protocol/actions/metadata';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import {
  APPROVAL_REQUEST_DECIDE_ACTION_ID_V1,
  APPROVAL_REQUEST_GET_ACTION_ID_V1,
  APPROVAL_REQUEST_LIST_ACTION_ID_V1,
  SESSION_USER_ACTION_ANSWER_ACTION_ID_V1,
  type ActionId,
} from '@happier-dev/protocol/actions/actionIds';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { asksDespiteTypedCommandV1 } from '@happier-dev/protocol/actions/typedCommandActionIds';
import { type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ApprovalRequestDecideInputSchema } from '@happier-dev/protocol/actions/specs/approvals';
import type { z } from 'zod';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { createVoiceSendRecipientRepair, type VoiceSendRecipientRepair } from '@happier-dev/protocol/voice/actions';
import { isSameAskedWork, readAnsweredWork, type ShownApprovalRequest } from './targetActionApprovalReplay';

export type VoiceApprovalGuidance = 'tap_required' | 'spoken_decision';
export const VOICE_SHARE_USE_APPROVAL_PREFIX = 'voice-share-use:';
export const isVoiceShareUseApprovalId = (id: unknown): id is string =>
  typeof id === 'string' && id.startsWith(VOICE_SHARE_USE_APPROVAL_PREFIX);

/** Beside an Action's result while its request is open: who decides it, and what Voice asks aloud. */
export type VoiceApprovalAsk = Readonly<{ voiceApprovalGuidance?: VoiceApprovalGuidance; voiceApprovalQuestion?: string; voiceApprovalFormOnCard?: true }>;

export type VoiceSpokenTurnOrigin = 'person' | 'synthetic' | 'before_person_input';

/** `requiresCompletion`: a yes counts only once the question was heard to its end, not from its first word. */
type VoiceRequestObservation = Readonly<{ created?: boolean; requiresCompletion?: boolean; shownApprovalRequest?: ShownApprovalRequest }>;
type VoiceReadoutEntry = Readonly<{ lookup?: true; shownApprovalRequest?: ShownApprovalRequest }>;
type VoiceReadout = Readonly<{ turn: number; entry: VoiceReadoutEntry }>;
export type VoiceReadoutSnapshot = ReadonlyMap<string, VoiceReadoutEntry>;
type VoiceSendRecipientQuestion = Readonly<{ personTurnSeq: number; sessionTitle?: string }>;

export type SpokenApprovalDecisionResult = Promise<ActionExecuteResult & VoiceApprovalAsk>;
type SpokenApprovalDecisionChoice = z.infer<typeof ApprovalRequestDecideInputSchema>['decision'];
type SpokenApprovalDecision = Readonly<{
  key: string;
  decision: SpokenApprovalDecisionChoice;
  result: SpokenApprovalDecisionResult;
}>;

export type VoiceSpokenDecisionLedger = Readonly<{
  /** Host-only: advances only when a new person utterance/text turn enters this conversation. */
  beginPersonTurn(): number;
  currentPersonTurnSeq(): number;
  /** The person turn in which Voice had to ask who a message is for, until a message has its recipient. */
  readSendRecipientAskedTurn(): VoiceSendRecipientQuestion | undefined;
  recordSendRecipientAskedTurn(question: VoiceSendRecipientQuestion | undefined): void;
  readSendRecipientRepair(personTurnSeq: number | undefined): VoiceSendRecipientRepair | undefined;
  /** Records a request observed by Voice at the current turn; still unanswerable until it is read out. */
  recordRequestObserved(requestKey: string, options?: VoiceRequestObservation): void;
  /** Only a lookup that returns one open request can nominate it for the next reply. */
  recordApprovalLookup(requestKey: string | undefined, shownApprovalRequest?: ShownApprovalRequest, announcedApprovalRequest?: ShownApprovalRequest): void;
  /** A fetched question still needs its own readout before it can replace the original announcement. */
  needsFetchedApprovalReadout(requestKey: string): boolean;
  readShownApprovalRequest(requestKey: string): ShownApprovalRequest | undefined;
  /** Reserves the read-out for host playback, outside ordinary model replies. */
  reserveReadout(requestKey: string, requiresCompletion?: true): () => void;
  /** Host-only: captures which pending requests exist when a spoken reply starts. */
  snapshotPendingReadout(): VoiceReadoutSnapshot;
  /** App-owned words can read out the App's announcements. Model lookups need their own reply. */
  snapshotAppReadout(snapshot?: VoiceReadoutSnapshot): VoiceReadoutSnapshot;
  /** Host-only: the spoken reply that reads these out can be heard now. */
  markReadoutBegun(snapshot?: VoiceReadoutSnapshot): void;
  /** Host-only: the reply that reads these out was heard to its end, or shows them in full as text. */
  markReadoutFinished(snapshot?: VoiceReadoutSnapshot): void;
  /** Host-only: that end was none. `goesOn`: the reply is heard again, so a turn that came in between keeps its answer. */
  takeBackReadoutFinished(snapshot: VoiceReadoutSnapshot, goesOn?: true): void;
  hasObservedRequest(requestKey: string): boolean;
  heardOnlyAnother(requestKey: string, family: string): boolean;
  canAnswerPresentedRequest: (personTurnSeq: number | undefined) => boolean;
  /** A bare answer can be routed directly only to the sole question heard on the preceding turn. */
  canAnswerOnlyQuestionJustHeard(requestKey: string, personTurnSeq: number): boolean;
  canDecide(requestKey: string, turnOrigin: VoiceSpokenTurnOrigin | undefined, personTurnSeq: number | undefined): boolean;
  consumeDecision(requestKey: string, turnOrigin: VoiceSpokenTurnOrigin | undefined, personTurnSeq: number | undefined): boolean;
  /** Shares the admitted decision with another caller for the same question and person turn. */
  takeApprovalDecision(requestKey: string, turnOrigin: VoiceSpokenTurnOrigin | undefined, personTurnSeq: number | undefined,
    decision: SpokenApprovalDecisionChoice, run: () => SpokenApprovalDecisionResult):
    | Readonly<{ kind: 'new' | 'repeat'; result: SpokenApprovalDecisionResult }>
    | Readonly<{ kind: 'conflict' }>
    | null;
}>;

export function createVoiceSpokenDecisionLedger(): VoiceSpokenDecisionLedger {
  let currentTurnSeq = 0;
  let sendRecipientAskedTurn: VoiceSendRecipientQuestion | undefined;
  const sendRecipientRepair = createVoiceSendRecipientRepair();
  let lookupReadout: Readonly<{ key: string; turn: number }> | undefined;
  /** Waits for the next spoken reply (the person turn it came in), or for host playback. */
  const pendingReadout = new Map<string, VoiceReadout | (() => void)>();
  const presentedAtTurn = new Map<string, VoiceReadout>();
  /** From before a newer request: a yes now is for the newer one, until this one is asked again. */
  const superseded = new Map<string, VoiceReadout>();
  const heardToTheEnd = new Set<string>();
  let consumedTurn: { seq: number; approval?: SpokenApprovalDecision } | undefined;
  /** Requests of the same reply (`together`) stay answerable beside each other. */
  const supersedeReadOut = (together?: VoiceReadoutSnapshot) => {
    for (const [key, request] of presentedAtTurn) {
      if (together?.get(key) === request.entry) continue;
      superseded.set(key, request);
      presentedAtTurn.delete(key);
    }
  };
  const snapshotPendingReadout = (): VoiceReadoutSnapshot => {
    const snapshot = new Map<string, VoiceReadoutEntry>();
    for (const [key, request] of pendingReadout) {
      if (typeof request === 'function') continue;
      // A reply to a later person turn cannot finish an earlier lookup's readout.
      if (request.entry.lookup && (key !== lookupReadout?.key || lookupReadout.turn !== currentTurnSeq)) continue;
      snapshot.set(key, request.entry);
    }
    return snapshot;
  };

  const markReadOut = (snapshot: VoiceReadoutSnapshot = snapshotPendingReadout(), finished: boolean) => {
    const targets = new Map<string, VoiceReadout>();
    for (const [key, entry] of snapshot) {
      const request = pendingReadout.get(key);
      if (!request || typeof request === 'function' || request.entry !== entry) continue;
      if (!finished && (entry.lookup || heardToTheEnd.has(key))) continue;
      targets.set(key, request);
    }
    if (targets.size === 0) return;
    supersedeReadOut(snapshot);
    for (const [key, request] of targets) {
      presentedAtTurn.set(key, { ...request, turn: currentTurnSeq });
      pendingReadout.delete(key);
    }
  };

  const hasObservedRequest = (requestKey: string) => pendingReadout.has(requestKey) || presentedAtTurn.has(requestKey) || superseded.has(requestKey);

  const isCurrentPersonTurn = (
    origin: VoiceSpokenTurnOrigin | undefined,
    seq: number | undefined,
  ): seq is number => origin === 'person' && seq === currentTurnSeq && currentTurnSeq > 0;

  const canDecide = (
    requestKey: string,
    turnOrigin: VoiceSpokenTurnOrigin | undefined,
    personTurnSeq: number | undefined,
  ): boolean => {
    if (!requestKey || !isCurrentPersonTurn(turnOrigin, personTurnSeq)) return false;
    if (consumedTurn?.seq === personTurnSeq) return false;
    if (pendingReadout.has(requestKey)) return false;
    const presentedAt = presentedAtTurn.get(requestKey);
    return presentedAt !== undefined && personTurnSeq > presentedAt.turn;
  };

  const consumeDecision: VoiceSpokenDecisionLedger['consumeDecision'] = (requestKey, turnOrigin, personTurnSeq) => {
    if (!canDecide(requestKey, turnOrigin, personTurnSeq)) {
      // A bare refusal supplies no question. Questions created in Voice can still be asked again.
      const supersededReadout = superseded.get(requestKey);
      if (supersededReadout && !supersededReadout.entry.lookup) {
        superseded.delete(requestKey);
        pendingReadout.set(requestKey, { ...supersededReadout, turn: currentTurnSeq });
      }
      return false;
    }
    consumedTurn = { seq: currentTurnSeq };
    return true;
  };

  return Object.freeze<VoiceSpokenDecisionLedger>({
    beginPersonTurn() {
      sendRecipientRepair.complete();
      currentTurnSeq += 1;
      consumedTurn = undefined;
      return currentTurnSeq;
    },
    currentPersonTurnSeq() {
      return currentTurnSeq;
    },
    readSendRecipientAskedTurn() {
      return sendRecipientAskedTurn;
    },
    recordSendRecipientAskedTurn(question) {
      sendRecipientAskedTurn = question;
    },
    readSendRecipientRepair(personTurnSeq) {
      return personTurnSeq === currentTurnSeq ? sendRecipientRepair : undefined;
    },
    recordRequestObserved(requestKey, options) {
      if (!requestKey) return;
      if (options?.requiresCompletion) heardToTheEnd.add(requestKey);
      if (options?.created) {
        superseded.delete(requestKey);
        presentedAtTurn.delete(requestKey);
        supersedeReadOut();
        // Cut off before any sound; requests of one sentence stay together.
        for (const [key, turn] of pendingReadout) {
          if (typeof turn === 'function' || turn.turn >= currentTurnSeq) continue;
          pendingReadout.delete(key);
          superseded.set(key, turn);
        }
        pendingReadout.set(requestKey, { turn: currentTurnSeq, entry: { shownApprovalRequest: options.shownApprovalRequest } });
      } else if (!hasObservedRequest(requestKey)) {
        pendingReadout.set(requestKey, { turn: currentTurnSeq, entry: { shownApprovalRequest: options?.shownApprovalRequest } });
      } else if (options?.shownApprovalRequest) {
        const pending = pendingReadout.get(requestKey);
        if (pending && typeof pending !== 'function' && !pending.entry.lookup && !pending.entry.shownApprovalRequest) {
          pendingReadout.set(requestKey, { ...pending, entry: { shownApprovalRequest: options.shownApprovalRequest } });
        }
      }
    },
    recordApprovalLookup(requestKey, shownApprovalRequest, announcedApprovalRequest) {
      lookupReadout = requestKey ? { key: requestKey, turn: currentTurnSeq } : undefined;
      if (!requestKey) return;
      const presented = presentedAtTurn.get(requestKey);
      const pending = pendingReadout.get(requestKey);
      const previous = superseded.get(requestKey);
      if (!shownApprovalRequest) {
        if (presented || pending || (previous && !previous.entry.lookup)) return;
      } else {
        const held = presented ?? (typeof pending === 'function' ? undefined : pending);
        const shown = held && (held.entry.shownApprovalRequest ?? announcedApprovalRequest);
        if (shown && isSameAskedWork(
          readAnsweredWork(shown.artifactId, shown.request),
          readAnsweredWork(shownApprovalRequest.artifactId, shownApprovalRequest.request),
        )) return;
        // A bodyless readout cannot establish which work was heard.
        presentedAtTurn.delete(requestKey);
      }
      superseded.delete(requestKey);
      pendingReadout.set(requestKey, { turn: currentTurnSeq, entry: { lookup: true, shownApprovalRequest } });
    },
    needsFetchedApprovalReadout(requestKey) {
      const readout = pendingReadout.get(requestKey) ?? superseded.get(requestKey);
      return typeof readout !== 'function' && readout?.entry.lookup === true && readout.entry.shownApprovalRequest !== undefined;
    },
    readShownApprovalRequest: requestKey => presentedAtTurn.get(requestKey)?.entry.shownApprovalRequest,
    reserveReadout(requestKey, requiresCompletion) {
      if (requiresCompletion) heardToTheEnd.add(requestKey);
      presentedAtTurn.delete(requestKey);
      superseded.delete(requestKey);
      const heard = () => {
        if (pendingReadout.get(requestKey) !== heard) return;
        supersedeReadOut();
        presentedAtTurn.set(requestKey, { turn: currentTurnSeq, entry: {} });
        pendingReadout.delete(requestKey);
      };
      pendingReadout.set(requestKey, heard);
      return heard;
    },
    snapshotPendingReadout,
    snapshotAppReadout: (snapshot = snapshotPendingReadout()) =>
      new Map([...snapshot].filter(([, entry]) => !entry.lookup)),
    hasObservedRequest,
    heardOnlyAnother: (requestKey, family) => !presentedAtTurn.has(requestKey) && !superseded.has(requestKey)
      && [...presentedAtTurn.keys(), ...superseded.keys()].some(key => key.startsWith(family)),
    markReadoutBegun: snapshot => markReadOut(snapshot, false),
    markReadoutFinished: snapshot => markReadOut(snapshot, true),
    takeBackReadoutFinished(snapshot, goesOn) {
      for (const [key, entry] of snapshot) {
        const request = presentedAtTurn.get(key);
        if (!request || request.entry !== entry || (!heardToTheEnd.has(key) && !entry.lookup)) continue;
        if (goesOn && request.turn !== currentTurnSeq) continue;
        presentedAtTurn.delete(key);
        pendingReadout.set(key, { ...request, turn: currentTurnSeq });
      }
    },
    canAnswerPresentedRequest: personTurnSeq => {
      for (const key of presentedAtTurn.keys()) {
        if (canDecide(key, 'person', personTurnSeq)) return true;
      }
      // A question that must be heard to its end is still pending while it is read, and a no counts already.
      for (const [key, observed] of pendingReadout) {
        const needsEnd = heardToTheEnd.has(key) || (typeof observed !== 'function' && observed.entry.lookup && key === lookupReadout?.key);
        if (needsEnd && (typeof observed === 'function' || observed.turn < (personTurnSeq ?? 0))) return true;
      }
      return false;
    },
    canAnswerOnlyQuestionJustHeard: (requestKey, personTurnSeq) => presentedAtTurn.size === 1
      && presentedAtTurn.get(requestKey)?.turn === personTurnSeq - 1
      && canDecide(requestKey, 'person', personTurnSeq),
    canDecide,
    consumeDecision,
    takeApprovalDecision(requestKey, turnOrigin, personTurnSeq, decision, run) {
      if (!isCurrentPersonTurn(turnOrigin, personTurnSeq)) return null;
      const previous = consumedTurn?.approval;
      if (consumedTurn?.seq === personTurnSeq && previous?.key === requestKey) {
        return previous.decision === decision ? { kind: 'repeat', result: previous.result } : { kind: 'conflict' };
      }
      if (!consumeDecision(requestKey, turnOrigin, personTurnSeq)) return null;
      const result = Promise.resolve().then(run);
      consumedTurn = { seq: personTurnSeq, approval: { key: requestKey, decision, result } };
      return { kind: 'new', result };
    },
  });
}

const ownerDecisionLedgers = new WeakMap<object, VoiceSpokenDecisionLedger>();

export function readOrCreateVoiceSpokenDecisionLedger(owner: object): VoiceSpokenDecisionLedger {
  let ledger = ownerDecisionLedgers.get(owner);
  if (!ledger) {
    ledger = createVoiceSpokenDecisionLedger();
    ownerDecisionLedgers.set(owner, ledger);
  }
  return ledger;
}

const activeVoiceDecisionLedgers = new Map<VoiceSpokenDecisionLedger, number>();
let currentLocalVoiceDecisionLedger: VoiceSpokenDecisionLedger | null = null;

export function registerActiveVoiceDecisionLedger(ledger: VoiceSpokenDecisionLedger): () => void {
  activeVoiceDecisionLedgers.set(ledger, (activeVoiceDecisionLedgers.get(ledger) ?? 0) + 1);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const next = (activeVoiceDecisionLedgers.get(ledger) ?? 1) - 1;
    if (next <= 0) activeVoiceDecisionLedgers.delete(ledger);
    else activeVoiceDecisionLedgers.set(ledger, next);
  };
}

/** Starts a fresh decision ledger for a new local Voice conversation and registers it until disposed. */
export function beginLocalVoiceSpokenDecisionLedger(): Readonly<{
  ledger: VoiceSpokenDecisionLedger;
  dispose: () => void;
}> {
  const ledger = createVoiceSpokenDecisionLedger();
  currentLocalVoiceDecisionLedger = ledger;
  const unregister = registerActiveVoiceDecisionLedger(ledger);
  return Object.freeze({
    ledger,
    dispose: () => {
      unregister();
      if (currentLocalVoiceDecisionLedger === ledger) {
        currentLocalVoiceDecisionLedger = null;
      }
    },
  });
}

/** Resolves the active local Voice conversation's ledger (shared across engine, turns, reverse handler, and tools). */
export function readLocalVoiceSpokenDecisionLedger(fallbackOwner?: object): VoiceSpokenDecisionLedger | undefined {
  if (currentLocalVoiceDecisionLedger) return currentLocalVoiceDecisionLedger;
  return fallbackOwner ? readOrCreateVoiceSpokenDecisionLedger(fallbackOwner) : undefined;
}

export function recordActiveVoiceSpokenRequestObserved(requestKey: string, options?: VoiceRequestObservation): void {
  if (!requestKey) return;
  for (const ledger of activeVoiceDecisionLedgers.keys()) {
    ledger.recordRequestObserved(requestKey, options);
  }
}

export function reserveActiveVoiceSpokenRequestReadout(requestKey: string, requiresCompletion?: true): () => void {
  const readouts = [...activeVoiceDecisionLedgers.keys()].map(ledger => ledger.reserveReadout(requestKey, requiresCompletion));
  return () => { for (const heard of readouts) heard(); };
}

function readTrimmedId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** True for every Voice Action that grants human approval or consent. */
export function isVoiceSpokenDecisionAction(actionId: ActionId, input: unknown): boolean {
  if (actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1
    || actionId === 'session.permission.respond'
    || actionId === 'session.permission.remote.respond'
    || actionId === 'execution.run.permission.respond') {
    return true;
  }
  if (actionId === SESSION_USER_ACTION_ANSWER_ACTION_ID_V1) {
    return readRecord(input).decision === 'approve';
  }
  return false;
}

/**
 * Canonical request key for Voice approvals, permissions, and question answers.
 * It leaves the Account out: a ledger belongs to one Voice conversation of one Account, and a question can arrive
 * before the voice agent that names the Account exists. The answering Action checks the Account.
 */
export function resolveVoiceSpokenDecisionRequestKey(actionId: ActionId, input: unknown,
  homeId?: string | null,
): string | null {
  const record = readRecord(input);
  if (actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1) {
    const artifactId = readTrimmedId(record.artifactId);
    return artifactId ? `approval:${artifactId}` : null;
  }
  if (actionId === 'session.permission.respond' || actionId === 'session.permission.remote.respond') {
    const sessionId = readTrimmedId(record.sessionId);
    const requestId = readTrimmedId(record.requestId);
    return sessionId && requestId ? `permission:${sessionId}:${requestId}` : null;
  }
  if (actionId === 'execution.run.permission.respond') {
    const runId = readTrimmedId(record.runId);
    const requestId = readTrimmedId(record.requestId);
    return runId && requestId ? `run_permission:${runId}:${requestId}` : null;
  }
  if (actionId === SESSION_USER_ACTION_ANSWER_ACTION_ID_V1) {
    const sessionId = readTrimmedId(record.sessionId);
    const requestId = readTrimmedId(record.requestId);
    if (!sessionId || !requestId) return null;
    const turnId = readTrimmedId(record.turnId) || undefined;
    const requestCreatedAt = typeof record.requestCreatedAt === 'number' && Number.isFinite(record.requestCreatedAt)
      ? record.requestCreatedAt : undefined;
    const serverId = homeId ? getServerProfileById(homeId)?.serverIdentityId ?? homeId : undefined;
    return `user_action:${pendingRequestOccurrenceKey({ serverId, sessionId, requestId, turnId, requestCreatedAt })}`;
  }
  return null;
}

/** Records newly created or observed open approval/permission requests at the current turn. */
export function recordVoiceSpokenDecisionRequestsFromResult(
  ledger: VoiceSpokenDecisionLedger,
  actionId: ActionId,
  execution: ActionExecuteResult,
  shownApprovalRequest?: ShownApprovalRequest,
  announcedApprovalRequest?: ShownApprovalRequest,
): void {
  if (!execution.ok) return;
  const result = readRecord(execution.result);
  if (result.kind === 'approval_request_created') {
    const artifactId = readTrimmedId(result.artifactId);
    if (artifactId) ledger.recordRequestObserved(`approval:${artifactId}`, { created: true, requiresCompletion: requiresCompletedReadout(result) });
    return;
  }
  if (actionId === APPROVAL_REQUEST_GET_ACTION_ID_V1) {
    const request = readRecord(result.request);
    const key = shownApprovalRequest && request.status === 'open' ? `approval:${shownApprovalRequest.artifactId}` : undefined;
    ledger.recordApprovalLookup(key, shownApprovalRequest, announcedApprovalRequest);
    return;
  }
  if (actionId === APPROVAL_REQUEST_LIST_ACTION_ID_V1) {
    ledger.recordApprovalLookup(undefined);
    return;
  }
  if (actionId === 'session.permission.remote.pending.list' && Array.isArray(result.items)) {
    for (const entry of result.items) {
      const item = readRecord(entry);
      const sessionId = readTrimmedId(item.sessionId);
      const requestId = readTrimmedId(item.requestId) || readTrimmedId(item.id);
      if (sessionId && requestId) ledger.recordRequestObserved(`permission:${sessionId}:${requestId}`);
    }
  }
}

/** A form that sends something, an Action that can't be undone, or one whose question says what is lost or allowed. */
function requiresCompletedReadout(request: Readonly<Record<string, unknown>>): boolean {
  const actionId = readTrimmedId(request.actionId);
  return isVoiceShareUseApprovalId(request.artifactId)
    || request.browserForm !== undefined || findActionSpec(actionId)?.irreversible === true || asksDespiteTypedCommandV1(actionId);
}

export function readVoiceApprovalGuidance(value: unknown): VoiceApprovalGuidance | undefined {
  return value === 'tap_required' || value === 'spoken_decision' ? value : undefined;
}

/** Takes the ask off a result, so the rest is the Action's own. */
export function splitVoiceApprovalAsk(result: Readonly<Record<string, unknown>>): Readonly<{ ask: VoiceApprovalAsk; body: Record<string, unknown> }> {
  const { voiceApprovalGuidance: rawGuidance, voiceApprovalQuestion: question, voiceApprovalFormOnCard, ...body } = result;
  const voiceApprovalGuidance = readVoiceApprovalGuidance(rawGuidance);
  return { body, ask: voiceApprovalGuidance ? { voiceApprovalGuidance,
    ...(voiceApprovalFormOnCard === true ? { voiceApprovalFormOnCard } : {}),
    ...(typeof question === 'string' && question ? { voiceApprovalQuestion: question } : {}) } : {} };
}

/** A deferred approval preserves its receipt and pauses dependent effects. */
export function isVoiceActionApprovalPending(value: unknown): boolean {
  if (ActionApprovalRequestCreatedResultAnswerSchema.safeParse(value).success) return true;
  if (!isRecord(value) || value.ok !== true) return false;
  // A tool named directly carries the receipt beside `ok` and its spoken guidance; action_execute nests it.
  const { ok: _ok, ...receipt } = splitVoiceApprovalAsk(value).body;
  return ActionApprovalRequestCreatedResultAnswerSchema.safeParse(value.result ?? receipt).success;
}

export function resolveVoiceApprovalGuidance(
  context: Pick<ActionExecutorContext, 'surface' | 'authority'>,
): VoiceApprovalGuidance | undefined {
  if (context.surface !== 'voice') return undefined;
  return context.authority === 'present_user' ? 'spoken_decision' : 'tap_required';
}

/** A live Voice Run can speak for the person only within its admitted ceiling. */
export function mayVoiceApproveBySpokenConsent(
  currentlyAllowed: boolean,
  admittedAuthority: ActionRequiredAuthority | undefined,
): boolean {
  return currentlyAllowed && admittedAuthority === 'present_user';
}

/** Presentation of already-resolved Voice authority, outside the Action's validated domain payload. */
export function projectVoiceApprovalGuidance(
  context: ActionExecutorContext,
  actionId: ActionId,
  execution: ActionExecuteResult,
): ActionExecuteResult & Readonly<{ voiceApprovalGuidance?: VoiceApprovalGuidance }> {
  const guidance = resolveVoiceApprovalGuidance(context);
  if (!guidance || !execution.ok) return execution;
  const result = readRecord(execution.result);
  const pending = result.kind === 'approval_request_created'
    || (actionId === APPROVAL_REQUEST_GET_ACTION_ID_V1 && readRecord(result.request).status === 'open')
    || (actionId === APPROVAL_REQUEST_LIST_ACTION_ID_V1 && Array.isArray(result.items)
      && result.items.some(item => readRecord(item).status === 'open'));
  return pending ? { ...execution, voiceApprovalGuidance: guidance } : execution;
}
