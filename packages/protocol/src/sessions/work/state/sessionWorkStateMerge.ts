import type { WorkflowGoalCriterionV1 } from '../../../workflows/workflowGoalConditionsV1.js';
import { pluginJsonValuesEqual } from '../../../plugins/contributions/jsonSchemaValues.js';
import { areSessionGoalConditionsMetV1, hasRemovedSessionGoalCasesV1, matchesSessionGoalRevisionV1, readSessionWorkStatePrimaryGoalV1, removesSessionGoalCasesWithoutReasonV1, resolveSessionWorkStatePrimaryItemId, SESSION_GOAL_CONDITIONS_OPEN, SESSION_GOAL_REVISION_CONFLICT } from './sessionWorkStatePrimary.js';
import type { AdmittedSessionGoalEditV1, SessionGoalSetRequestV1 } from './sessionWorkStateRpc.js';
import {
  readSessionWorkStateV1FromMetadata,
  SessionWorkStateItemV1Schema,
  SessionWorkStateV1Schema,
  writeSessionWorkStateV1ToMetadata,
  type SessionGoalAdmittedPersonAnswerV1,
  type SessionGoalCheckAnswerV1,
  type SessionGoalConditionAnswerV1,
  type SessionGoalConditionHistoryEntryV1,
  type SessionWorkStateItemV1,
  type SessionWorkStateV1,
  type SessionWorkStateWriteItemV1,
  type SessionWorkStateWriteSnapshotV1,
} from './sessionWorkStateV1.js';

type ExistingSessionWorkStateSnapshot = Record<string, unknown> &
  Omit<SessionWorkStateV1, 'items'> &
  Readonly<{ items: readonly unknown[] }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function readItemId(item: unknown): string | null {
  const record = asRecord(item);
  const id = record && typeof record.id === 'string' ? record.id.trim() : '';
  return id || null;
}

function isOwnedItemId(id: string, ownedIds: ReadonlySet<string>, ownedPrefixes: readonly string[]): boolean {
  return ownedIds.has(id) || ownedPrefixes.some((prefix) => id.startsWith(prefix));
}

function normalizeOwnedSourceFamilies(sourceFamilies: readonly string[] | undefined): readonly string[] {
  return (sourceFamilies ?? []).flatMap((sourceFamily) => {
    const normalized = sourceFamily.trim();
    return normalized ? [`${normalized}:`] : [];
  });
}

function readExistingSnapshot(value: unknown): ExistingSessionWorkStateSnapshot | null {
  const record = asRecord(value);
  if (!record) return null;
  if (record.v !== 1 || typeof record.backendId !== 'string' || typeof record.updatedAt !== 'number') return null;
  return {
    ...record,
    v: 1,
    backendId: record.backendId,
    updatedAt: record.updatedAt,
    items: Array.isArray(record.items) ? record.items : [],
  } as ExistingSessionWorkStateSnapshot;
}

function readPrimaryItemId(value: unknown): string | null {
  const id = typeof value === 'string' ? value.trim() : '';
  return id.length > 0 ? id : null;
}

function mergeGoalItem(
  item: SessionWorkStateItemV1,
  previous: SessionWorkStateItemV1 | undefined,
  conditionChangeReason: string | undefined,
  standing?: GoalStandingWrite,
): SessionWorkStateItemV1 {
  const { revision: _incoming, conditions, conditionAnswers, conditionHistory: _history, ...fields } = item;
  // An Agent that reads its own history again reports each earlier Goal on the way. The later one is current.
  if (standing?.source === 'provider' && conditions === undefined && previous?.createdAt !== undefined
    && previous.title !== item.title && item.createdAt !== undefined && item.createdAt < previous.createdAt) return previous;
  const previousConditions = previous?.conditions ?? [];
  const nextConditions = conditions ?? previous?.conditions;
  const proposed = conditions && new Map(conditions.map(condition => [condition.id, condition]));
  const changed = proposed
    ? previousConditions.filter(condition => !pluginJsonValuesEqual(condition, proposed.get(condition.id)))
    : [];
  const scopeChanged = proposed !== undefined && (changed.length > 0 || proposed.size !== previousConditions.length);
  const revision = previous?.title === item.title && !scopeChanged ? previous.revision : globalThis.crypto.randomUUID();

  const revised = previous !== undefined && previous.revision !== revision;
  // What a person or a check said about a condition nobody touched stays with the Goal under the revision it was
  // given for. It doesn't settle the new revision: only answers of the current one count.
  const untouched = new Set(revised && previous.title === item.title
    ? previousConditions.filter(condition => !changed.includes(condition)).map(condition => condition.id) : []);
  const kept = previous?.conditionAnswers?.filter(answer => untouched.has(answer.conditionId));
  const answers = revised ? kept?.length ? kept : undefined : conditionAnswers ?? previous?.conditionAnswers;
  const history = previous?.conditionHistory ?? [];
  // A Goal with a new sentence ends the previous one when it begins. An Agent reports its own Goal a moment later.
  const began = previous?.title !== item.title && previous?.createdAt !== item.createdAt ? item.createdAt : undefined;
  const endedAt = Math.min(item.updatedAt, began ?? item.updatedAt);
  const archived = revised ? archiveGoalScope(previous, proposed, untouched, endedAt, conditionChangeReason) : [];

  return mergeGoalStanding({
    ...fields,
    ...(revision === undefined ? {} : { revision }),
    ...(nextConditions === undefined ? {} : { conditions: nextConditions }),
    ...(answers === undefined ? {} : { conditionAnswers: answers }),
    ...(archived.length ? { conditionHistory: [...history, ...archived] }
      : previous?.conditionHistory ? { conditionHistory: previous.conditionHistory } : {}),
  }, previous, standing);
}

function reachedGoal(goal: SessionWorkStateItemV1, completedAt: number): SessionWorkStateItemV1 {
  const { statusReason: _reason, ...fields } = goal;
  return { ...fields, status: 'complete', completedAt };
}

type GoalStandingWrite =
  | { source: 'provider' | 'person' }
  | { source: 'rebase'; matchesAdmittedRevision: boolean };

/** Decide standing over the resulting revision, including the answers that survived the merge. */
function mergeGoalStanding(
  goal: SessionWorkStateItemV1,
  previous: SessionWorkStateItemV1 | undefined,
  write?: GoalStandingWrite,
): SessionWorkStateItemV1 {
  const { providerStatus, ...withoutClaim } = goal;
  if (write?.source === 'person') return reachedGoal(withoutClaim, goal.updatedAt);
  const matchesAdmittedRevision = write?.source !== 'rebase' || write.matchesAdmittedRevision;
  const sameScope = matchesAdmittedRevision && (!previous || previous.revision === goal.revision);
  const sameLifecycle = previous?.createdAt === undefined || goal.createdAt === undefined || previous.createdAt === goal.createdAt;
  const providerPublication = write?.source === 'provider';
  const claimed = sameScope && goal.conditions?.length
    && (providerPublication ? goal.status === 'complete' : providerStatus === 'complete');
  const next = claimed ? { ...withoutClaim, providerStatus: 'complete' as const } : withoutClaim;

  // A refresh can retain a person's Finish for the same scope. An old completion
  // has no authority over a new sentence, revised conditions or a new lifecycle.
  if (sameScope && sameLifecycle && previous?.status === 'complete' && previous.conditions?.length
    && (goal.status === 'complete' || (providerPublication && goal.status === 'active'))
    && ((providerPublication && previous.providerStatus === undefined) || !areSessionGoalConditionsMetV1(previous))) {
    return reachedGoal(withoutClaim, previous.completedAt ?? goal.updatedAt);
  }

  if (goal.status !== 'complete' && !claimed) return next;
  if (matchesAdmittedRevision && areSessionGoalConditionsMetV1(goal)
    && (sameScope || previous?.status !== 'complete' || (providerPublication && !goal.conditions?.length))) {
    if (!claimed) return next;
    const retainedCompletion = sameLifecycle && previous?.status === 'complete' ? previous.completedAt : undefined;
    return reachedGoal(next, retainedCompletion ?? goal.completedAt ?? goal.updatedAt);
  }
  if (goal.status !== 'complete') return next;

  const { completedAt: _completedAt, statusReason: _reason, ...held } = next;
  const priorStanding = sameLifecycle && previous?.status !== 'complete' ? previous : undefined;
  return { ...held, status: priorStanding?.status ?? 'active',
    ...(priorStanding?.statusReason === undefined ? {} : { statusReason: priorStanding.statusReason }) };
}

/** A delayed native publication carries provider facts while the current Goal owns its conditions. */
export function rebaseSessionWorkStateGoalConditionsV1(
  candidate: SessionWorkStateV1,
  current: SessionWorkStateV1 | null,
  compound?: { edit?: AdmittedSessionGoalEditV1 },
): SessionWorkStateV1 {
  const target = compound?.edit ? readSessionWorkStatePrimaryGoalV1(candidate) : null;
  const previousGoals = new Map(current?.items.filter(item => item.kind === 'goal').map(item => [item.id, item]));
  return {
    ...candidate,
    items: candidate.items.map(item => {
      if (item.kind !== 'goal') return item;
      const previous = previousGoals.get(item.id);
      if (!compound && (!previous || [previous, item].every(goal => goal.conditions === undefined
        && goal.conditionAnswers === undefined && goal.conditionHistory === undefined))) {
        return mergeGoalStanding(item, previous, { source: 'rebase', matchesAdmittedRevision: true });
      }
      const { conditions: _conditions, conditionAnswers: _answers, conditionHistory: _history, ...native } = item;
      const edit = target?.id === item.id ? compound?.edit : undefined;
      return mergeGoalItem(edit ? { ...native, conditions: edit.conditions } : native, previous, edit?.conditionChangeReason, {
        source: 'rebase', matchesAdmittedRevision: !previous || item.revision === previous.revision,
      });
    }),
  };
}

export function mergeSessionWorkStateV1(params: Readonly<{
  existing: unknown;
  nextOwned: SessionWorkStateV1;
  ownedItemIds?: readonly string[];
  ownedItemIdPrefixes?: readonly string[];
  ownedSourceFamilies?: readonly string[];
  conditionChangeReason?: string;
  nativeGoalPublication?: boolean;
}>): SessionWorkStateWriteSnapshotV1 {
  const nextOwned = SessionWorkStateV1Schema.parse(params.nextOwned);
  const existing = readExistingSnapshot(params.existing);
  const nextItems = nextOwned.items.map(item => {
    if (item.kind !== 'goal') return item;
    const previous = existing?.items.find(candidate => {
      const record = asRecord(candidate);
      return record?.id === item.id && record.kind === 'goal';
    });
    const parsedPrevious = SessionWorkStateItemV1Schema.safeParse(previous);
    const prior = parsedPrevious.success ? parsedPrevious.data : undefined;
    const providerPublication = params.nativeGoalPublication ?? item.origin === 'vendor';
    return mergeGoalItem(item, prior, params.conditionChangeReason, providerPublication ? { source: 'provider' } : undefined);
  });
  const preferItemIds = nextOwned.primaryItemId
    ? [nextOwned.primaryItemId]
    : nextOwned.items.map((item) => item.id);
  if (!existing) {
    // Even the first publish must not force a source-local primary; resolve it
    // canonically so a goal-only vs task-only snapshot agree with the merged rule.
    return {
      ...nextOwned,
      items: nextItems,
      primaryItemId: resolveSessionWorkStatePrimaryItemId(
        nextItems,
        readPrimaryItemId(nextOwned.primaryItemId),
        { preferItemIds },
      ),
    };
  }

  const nextOwnedIds = new Set(nextOwned.items.map((item) => item.id));
  const ownedIds = new Set([...(params.ownedItemIds ?? []), ...nextOwnedIds]);
  const ownedPrefixes = [
    ...(params.ownedItemIdPrefixes ?? []),
    ...normalizeOwnedSourceFamilies(params.ownedSourceFamilies),
  ];

  const preservedItems: SessionWorkStateWriteItemV1[] = existing.items
    .filter((item) => {
      const id = readItemId(item);
      return !id || !isOwnedItemId(id, ownedIds, ownedPrefixes);
    })
    .flatMap((item): SessionWorkStateWriteItemV1[] => isRecord(item) ? [item] : []);

  const mergedItems = [...preservedItems, ...nextItems];

  // MED-2: resolve the primary ONCE over the MERGED item set using ONE canonical
  // rule, instead of letting whichever source published last (`nextOwned`) force
  // its own `primaryItemId`. The previous snapshot's primary is passed for
  // stability (keep an active task/todo primary across updates), and the items the
  // current publish wrote are passed as a recency tie-break (the goal you just set
  // beats a stale goal of the same status) — without ever overriding priority.
  // A publication that carries the per-source totals also decides the combined one, even by omitting it.
  const { truncated: previousTruncation, ...keptExisting } = existing;
  return {
    ...keptExisting,
    ...(previousTruncation && !nextOwned.sourceTruncations ? { truncated: previousTruncation } : {}),
    ...nextOwned,
    items: mergedItems,
    primaryItemId: resolveSessionWorkStatePrimaryItemId(
      mergedItems,
      readPrimaryItemId(existing.primaryItemId),
      { preferItemIds },
    ),
  };
}

export function mergeSessionWorkStateMetadataV1(params: Readonly<{
  metadata: unknown;
  nextOwned: SessionWorkStateV1;
  ownedItemIds?: readonly string[];
  ownedItemIdPrefixes?: readonly string[];
  ownedSourceFamilies?: readonly string[];
  conditionChangeReason?: string;
}>): Record<string, unknown> & Readonly<{ sessionWorkStateV1: SessionWorkStateWriteSnapshotV1 }> {
  const metadata = asRecord(params.metadata) ?? {};
  const nextWorkState = mergeSessionWorkStateV1({
    existing: metadata.sessionWorkStateV1,
    nextOwned: params.nextOwned,
    ...(params.ownedItemIds ? { ownedItemIds: params.ownedItemIds } : {}),
    ...(params.ownedItemIdPrefixes ? { ownedItemIdPrefixes: params.ownedItemIdPrefixes } : {}),
    ...(params.ownedSourceFamilies ? { ownedSourceFamilies: params.ownedSourceFamilies } : {}),
    ...(params.conditionChangeReason === undefined ? {} : { conditionChangeReason: params.conditionChangeReason }),
  });

  return {
    ...metadata,
    sessionWorkStateV1: nextWorkState,
  };
}

function replaceGoalInSnapshot(metadata: Record<string, unknown>, previous: SessionWorkStateItemV1, goal: SessionWorkStateItemV1) {
  // Keep the other producers' items, including shapes this reader does not recognize.
  const snapshot = readExistingSnapshot(metadata.sessionWorkStateV1)!;
  const items = snapshot.items.map(item => readItemId(item) === goal.id ? goal : item);
  const next = {
    ...metadata,
    sessionWorkStateV1: {
      ...snapshot, updatedAt: goal.updatedAt, items,
      ...(goal.status === previous.status ? {} : {
        primaryItemId: resolveSessionWorkStatePrimaryItemId(items, readPrimaryItemId(snapshot.primaryItemId)),
      }),
    },
  };
  return { metadata: next, workState: readSessionWorkStateV1FromMetadata(next) };
}

/** Applies the explicit standing selected by a present person, after the caller authorizes the operation. */
export function completeSessionGoalByPersonV1(
  metadata: Record<string, unknown>, expectedRevision: string | null, now: number,
) {
  return finishSessionGoal(metadata, expectedRevision, now);
}

/** Finishes a Goal whose saved answers hold together with the Review conditions the caller has just read as met. */
export function completeSessionGoalWithReviewsV1(
  metadata: Record<string, unknown>, expectedRevision: string | null, metReviewConditionIds: readonly string[], now: number,
) {
  return finishSessionGoal(metadata, expectedRevision, now, metReviewConditionIds);
}

function finishSessionGoal(
  metadata: Record<string, unknown>, expectedRevision: string | null, now: number, metReviewConditionIds?: readonly string[],
) {
  const workState = readSessionWorkStateV1FromMetadata(metadata);
  if (!matchesSessionGoalRevisionV1(workState, expectedRevision)) {
    return { ok: false as const, errorCode: SESSION_GOAL_REVISION_CONFLICT };
  }
  const goal = readSessionWorkStatePrimaryGoalV1(workState);
  if (!workState || !goal) return { ok: false as const, errorCode: 'goal_objective_required' as const };
  if (goal.status === 'complete') return { ok: true as const, metadata, workState };
  if (metReviewConditionIds && !areSessionGoalConditionsMetV1(goal, metReviewConditionIds)) {
    return { ok: false as const, errorCode: SESSION_GOAL_CONDITIONS_OPEN };
  }
  const finished = mergeGoalStanding({ ...goal, updatedAt: now }, goal, { source: 'person' });
  return { ok: true as const, ...replaceGoalInSnapshot(metadata, goal, finished) };
}

export type SessionGoalConditionFieldsWriteV1 =
  Pick<SessionGoalSetRequestV1, 'conditions' | 'conditionChangeReason' | 'expectedRevision'> & Readonly<{
    conditionAnswer?: SessionGoalAdmittedPersonAnswerV1;
  }>;

export function writeSessionGoalConditionFieldsV1(
  metadata: Record<string, unknown>,
  request: SessionGoalConditionFieldsWriteV1,
  now: number,
) {
  const workState = readSessionWorkStateV1FromMetadata(metadata);
  const goal = readSessionWorkStatePrimaryGoalV1(workState);
  if (request.expectedRevision !== undefined && !matchesSessionGoalRevisionV1(workState, request.expectedRevision)) {
    return { ok: false as const, errorCode: SESSION_GOAL_REVISION_CONFLICT };
  }
  if (!workState || !goal) return { ok: false as const, errorCode: 'goal_objective_required' as const };
  if (removesSessionGoalCasesWithoutReasonV1(goal, request)) return { ok: false as const, errorCode: 'invalid_parameters' as const };
  const input = request.conditionAnswer;
  if (input && input.revision !== goal.revision) {
    return { ok: false as const, errorCode: SESSION_GOAL_REVISION_CONFLICT };
  }
  const conditions = request.conditions ?? goal.conditions;
  if (input) {
    const condition = conditions?.find(item => item.id === input.conditionId);
    if (condition?.proof !== 'person') return { ok: false as const, errorCode: 'invalid_parameters' as const };
    const { conditionId, revision, accountId, answeredAt, answer } = input;
    const saved = publishGoalConditionAnswers(metadata, workState, goal, revision, [{
      conditionId, revision, person: { accountId, answeredAt, answer },
      verdict: answer === 'yes' ? 'met' : 'not_met', condition: snapshotGoalCondition(condition),
    }], now);
    return saved.ok ? { ok: true as const, metadata: saved.metadata, workState: saved.workState } : saved;
  }
  if (conditions === goal.conditions || pluginJsonValuesEqual(conditions, goal.conditions)) {
    return { ok: true as const, metadata, workState };
  }
  const edited = mergeGoalItem({ ...goal, conditions, updatedAt: now }, goal, request.conditionChangeReason);
  return { ok: true as const, ...replaceGoalInSnapshot(metadata, goal, edited) };
}

/** Capture the exact Goal scope that a compound control was admitted against. */
export function admitSessionGoalEditV1(
  workState: SessionWorkStateV1 | null,
  request: SessionGoalSetRequestV1,
): AdmittedSessionGoalEditV1 | undefined {
  if (request.conditions === undefined) return undefined;
  const goal = readSessionWorkStatePrimaryGoalV1(workState);
  const expectedRevision = request.expectedRevision !== undefined
    ? request.expectedRevision : goal ? goal.revision ?? null : undefined;
  return {
    ...(expectedRevision === undefined ? {} : { expectedRevision }),
    conditions: request.conditions,
    ...(request.conditionChangeReason === undefined ? {} : { conditionChangeReason: request.conditionChangeReason }),
  };
}

export function matchesAdmittedSessionGoalEditV1(workState: SessionWorkStateV1 | null, edit: AdmittedSessionGoalEditV1) {
  return edit.expectedRevision === undefined
    ? readSessionWorkStatePrimaryGoalV1(workState) === null
    : matchesSessionGoalRevisionV1(workState, edit.expectedRevision);
}

export type CommittedSessionGoalEditV1 =
  | Readonly<{ ok: true; workState: SessionWorkStateV1 | null }>
  | Readonly<{ ok: false; errorCode: string }>;

/** Apply an acknowledged provider publication and the admitted edit in the same metadata CAS. */
export function settleSessionGoalEditV1<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
  edit: AdmittedSessionGoalEditV1,
  mergeNative: (current: SessionWorkStateV1 | null, acceptedEdit: AdmittedSessionGoalEditV1) => SessionWorkStateV1,
): Readonly<{ metadata: TMetadata; result: CommittedSessionGoalEditV1 }> {
  const current = readSessionWorkStateV1FromMetadata(metadata);
  if (!matchesAdmittedSessionGoalEditV1(current, edit)) {
    return { metadata, result: { ok: false, errorCode: SESSION_GOAL_REVISION_CONFLICT } };
  }
  if (removesSessionGoalCasesWithoutReasonV1(readSessionWorkStatePrimaryGoalV1(current), edit)) {
    return { metadata, result: { ok: false, errorCode: 'invalid_parameters' } };
  }
  const merged = mergeNative(current, edit);
  if (!readSessionWorkStatePrimaryGoalV1(merged)) {
    return { metadata, result: { ok: false, errorCode: 'goal_objective_required' } };
  }
  return { metadata: writeSessionWorkStateV1ToMetadata(metadata, merged), result: { ok: true, workState: merged } };
}

type CheckedCondition = WorkflowGoalCriterionV1;
function snapshotGoalCondition(condition: CheckedCondition): SessionGoalConditionAnswerV1['condition'] {
  const { name, caseIds } = condition;
  const scope = { name, ...(caseIds === undefined ? {} : { caseIds }) };
  return condition.kind === 'qualitative'
    ? { kind: condition.kind, ...scope, words: condition.words }
    : { kind: condition.kind, ...scope, unit: condition.unit, comparator: condition.comparator, target: condition.target };
}

export function withCheckedCondition(answer: Omit<SessionGoalCheckAnswerV1, 'condition'>, condition: CheckedCondition): SessionGoalCheckAnswerV1 {
  return { ...answer, condition: snapshotGoalCondition(condition) };
}

function goalConditionReceiptKey(answer: SessionGoalConditionAnswerV1): string {
  const { conditionId, revision } = answer;
  if ('person' in answer) {
    const { accountId, answeredAt, answer: selection } = answer.person;
    return JSON.stringify([conditionId, revision, 'person', accountId, answeredAt, selection]);
  }
  const { runId, invocationRecordId, invocationAttempt } = answer.invocation;
  return JSON.stringify([conditionId, revision, 'check', runId, invocationRecordId, invocationAttempt]);
}

function takeNewGoalConditionAnswers(
  answers: readonly SessionGoalConditionAnswerV1[],
  current: readonly SessionGoalConditionAnswerV1[],
  history: readonly SessionGoalConditionHistoryEntryV1[],
): readonly SessionGoalConditionAnswerV1[] {
  if (answers.length === 0) return answers;
  const known = new Set(current.map(goalConditionReceiptKey));
  for (const { answer } of history) {
    if (answer) known.add(goalConditionReceiptKey(answer));
  }
  return answers.filter(answer => {
    const key = goalConditionReceiptKey(answer);
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
}

function archiveGoalScope(
  previous: SessionWorkStateItemV1,
  proposed: ReadonlyMap<string, CheckedCondition> | undefined,
  untouched: ReadonlySet<string>,
  changedAt: number,
  reason: string | undefined,
): readonly SessionGoalConditionHistoryEntryV1[] {
  const change = { changedAt, ...(reason === undefined ? {} : { reason }) };
  const answers = previous.conditionAnswers ?? [];
  const archived: SessionGoalConditionHistoryEntryV1[] = takeNewGoalConditionAnswers(
    answers.filter(answer => !untouched.has(answer.conditionId)), [], previous.conditionHistory ?? [],
  ).map(answer => {
    // Older receipts kept the coverage but omitted the case IDs. The old definition still
    // names those cases when this receipt belongs to exactly that scope.
    const definition = answer.revision === previous.revision && answer.condition.caseIds === undefined
      ? previous.conditions?.find(condition => condition.id === answer.conditionId) : undefined;
    const caseIds = definition?.caseIds;
    return { ...change, answer: caseIds === undefined ? answer : { ...answer, condition: { ...answer.condition, caseIds } } };
  });
  if (proposed) {
    const answered = new Set(answers.map(answer => answer.conditionId));
    for (const condition of previous.conditions ?? []) {
      const next = proposed.get(condition.id);
      if (!answered.has(condition.id) && (!next || hasRemovedSessionGoalCasesV1(condition.caseIds, next.caseIds))) {
        archived.push({ ...change, conditionId: condition.id, condition: snapshotGoalCondition(condition) });
      }
    }
  }
  return archived;
}

export type SessionGoalCheckBatchV1 = Readonly<{
  goalId: string;
  revision: string;
  answers: readonly SessionGoalCheckAnswerV1[];
  /** Review conditions the check has just read as met. They settle this write and are not saved as answers. */
  metReviewConditionIds?: readonly string[];
  triggerChanged?: true;
}>;

/** Publishes one admitted check. A late check can only append its retained scope to history. */
export function writeSessionGoalCheckAnswersV1(
  metadata: Record<string, unknown>, batch: SessionGoalCheckBatchV1, now: number,
) {
  const workState = readSessionWorkStateV1FromMetadata(metadata);
  const goal = readSessionWorkStatePrimaryGoalV1(workState);
  if (!workState || !goal || goal.id !== batch.goalId) {
    return { ok: false as const, errorCode: SESSION_GOAL_REVISION_CONFLICT };
  }
  return publishGoalConditionAnswers(metadata, workState, goal, batch.revision, batch.answers, now,
    batch.triggerChanged, batch.metReviewConditionIds);
}

function publishGoalConditionAnswers(
  metadata: Record<string, unknown>, workState: SessionWorkStateV1, goal: SessionWorkStateItemV1,
  revision: string, answers: readonly SessionGoalConditionAnswerV1[], now: number, triggerChanged = false,
  metReviewConditionIds?: readonly string[],
) {
  const current = !triggerChanged && goal.revision === revision;
  const previous = goal.conditionAnswers ?? [];
  const history = goal.conditionHistory ?? [];
  const fresh = takeNewGoalConditionAnswers(answers, previous, history);
  // The Agent already said it is done. Its claim waited only for the conditions, and now they hold.
  const settlesClaim = (candidate: SessionWorkStateItemV1) => current && metReviewConditionIds !== undefined
    && candidate.status !== 'complete' && candidate.providerStatus === 'complete'
    && areSessionGoalConditionsMetV1(candidate, metReviewConditionIds);
  if (!fresh.length) {
    if (!settlesClaim(goal)) return { ok: true as const, current, workState, metadata };
    return { ok: true as const, current, ...replaceGoalInSnapshot(metadata, goal, reachedGoal({ ...goal, updatedAt: now }, now)) };
  }

  const receiptSlot = (answer: SessionGoalConditionAnswerV1) => JSON.stringify([answer.conditionId, 'person' in answer]);
  const published = new Set(fresh.map(receiptSlot));
  const archived = current
    ? previous.filter(answer => ('person' in answer || answer.revision !== revision) && published.has(receiptSlot(answer)))
    : fresh;
  const nextGoal = {
    ...goal,
    updatedAt: now,
    ...(current ? { conditionAnswers: [...previous.filter(answer => !published.has(receiptSlot(answer))), ...fresh] } : {}),
    ...(archived.length ? { conditionHistory: [...history, ...archived.map(answer => ({
      answer, changedAt: now, ...(triggerChanged ? { reason: 'The trigger changed before the check finished.' } : {}),
    }))] } : {}),
  };
  // The person who says the last open condition holds has said that the Goal is reached. Without that, a Goal whose
  // Agent already stopped would wait for one more turn with nothing left to find out.
  const reachedByPerson = nextGoal.status !== 'complete' && nextGoal.providerStatus === undefined
    && fresh.some(answer => 'person' in answer && answer.person.answer === 'yes') && areSessionGoalConditionsMetV1(nextGoal);
  const settled = settlesClaim(nextGoal) ? reachedGoal(nextGoal, now) : current ? mergeGoalStanding(nextGoal, goal, reachedByPerson ? { source: 'person' } : undefined) : nextGoal;
  return { ok: true as const, current, ...replaceGoalInSnapshot(metadata, goal, settled) };
}
