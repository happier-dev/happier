import type { ActionRequiredAuthority } from '@happier-dev/protocol/actions/metadata';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, APPROVAL_REQUEST_GET_ACTION_ID_V1, APPROVAL_REQUEST_LIST_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

export type VoiceApprovalGuidance = 'tap_required' | 'spoken_decision';

export type VoiceSpokenTurnOrigin = 'person' | 'synthetic' | 'before_person_input';

export type VoiceSpokenDecisionLedger = Readonly<{
  /** Host-only: advances only when a new person utterance/text turn enters this conversation. */
  beginPersonTurn(): number;
  currentPersonTurnSeq(): number;
  recordRequestPresented(requestKey: string, atTurnSeq?: number, options?: Readonly<{ created?: boolean }>): void;
  canDecide(requestKey: string, turnOrigin: VoiceSpokenTurnOrigin | undefined, personTurnSeq: number | undefined): boolean;
  consumeDecision(requestKey: string, turnOrigin: VoiceSpokenTurnOrigin | undefined, personTurnSeq: number | undefined): boolean;
}>;

export function createVoiceSpokenDecisionLedger(): VoiceSpokenDecisionLedger {
  let currentTurnSeq = 0;
  const presentedAtTurn = new Map<string, number>();
  const consumedTurns = new Set<number>();

  const canDecide = (
    requestKey: string,
    turnOrigin: VoiceSpokenTurnOrigin | undefined,
    personTurnSeq: number | undefined,
  ): boolean => {
    if (!requestKey || turnOrigin !== 'person') return false;
    if (typeof personTurnSeq !== 'number' || !Number.isInteger(personTurnSeq) || personTurnSeq <= 0) return false;
    if (personTurnSeq !== currentTurnSeq) return false;
    if (consumedTurns.has(personTurnSeq)) return false;
    const presentedAt = presentedAtTurn.get(requestKey);
    return presentedAt !== undefined && personTurnSeq > presentedAt;
  };

  return Object.freeze({
    beginPersonTurn() {
      currentTurnSeq += 1;
      return currentTurnSeq;
    },
    currentPersonTurnSeq() {
      return currentTurnSeq;
    },
    recordRequestPresented(requestKey, atTurnSeq, options) {
      if (!requestKey) return;
      const effectiveTurn = typeof atTurnSeq === 'number' && Number.isInteger(atTurnSeq) && atTurnSeq >= 0
        ? atTurnSeq : currentTurnSeq;
      if (options?.created || !presentedAtTurn.has(requestKey)) {
        presentedAtTurn.set(requestKey, effectiveTurn);
      }
    },
    canDecide,
    consumeDecision(requestKey, turnOrigin, personTurnSeq) {
      if (!canDecide(requestKey, turnOrigin, personTurnSeq)) return false;
      consumedTurns.add(personTurnSeq!);
      return true;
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

function readTrimmedId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Canonical request key for Voice approval and Session permission decisions. */
export function resolveVoiceSpokenDecisionRequestKey(actionId: ActionId, input: unknown): string | null {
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
  return null;
}

/** Records newly created or read-out open approval requests at the active turn sequence. */
export function recordVoiceSpokenDecisionRequestsFromResult(
  ledger: VoiceSpokenDecisionLedger,
  actionId: ActionId,
  execution: ActionExecuteResult,
  atTurnSeq?: number,
): void {
  if (!execution.ok) return;
  const result = readRecord(execution.result);
  if (result.kind === 'approval_request_created') {
    const artifactId = readTrimmedId(result.artifactId);
    if (artifactId) ledger.recordRequestPresented(`approval:${artifactId}`, atTurnSeq, { created: true });
    return;
  }
  if (actionId === APPROVAL_REQUEST_GET_ACTION_ID_V1) {
    const request = readRecord(result.request);
    const id = readTrimmedId(result.artifactId) || readTrimmedId(request.artifactId) || readTrimmedId(request.id);
    if (id && request.status === 'open') ledger.recordRequestPresented(`approval:${id}`, atTurnSeq);
    return;
  }
  if (actionId === APPROVAL_REQUEST_LIST_ACTION_ID_V1 && Array.isArray(result.items)) {
    for (const entry of result.items) {
      const request = readRecord(entry);
      const id = readTrimmedId(request.artifactId) || readTrimmedId(request.id);
      if (id && request.status === 'open') ledger.recordRequestPresented(`approval:${id}`, atTurnSeq);
    }
  }
}

export function readVoiceApprovalGuidance(value: unknown): VoiceApprovalGuidance | undefined {
  return value === 'tap_required' || value === 'spoken_decision' ? value : undefined;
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
