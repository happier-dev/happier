import { z } from 'zod/mini';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import { buildDeterministicSessionWorkStateItemId } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateItemIds';
import { mergeSessionWorkStateMetadataV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { readSessionGoalMutationRefusalV1, readSessionWorkStatePrimaryGoalV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import type { SessionGoalSetRequestV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { readSessionWorkStateV1FromMetadata, SessionGoalApplicationFailureV1Schema, SessionGoalControlFailureV1Schema, SessionWorkStateItemV1Schema, type SessionGoalApplicationFailureV1, type SessionWorkStateItemV1, type SessionWorkStateV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';

const deferredGoalId = buildDeterministicSessionWorkStateItemId({
  kind: 'goal', sourceFamily: 'happier', stableParts: ['deferred-native-goal'],
});

export function readDeferredNativeGoal(workState: SessionWorkStateV1 | null) {
  return workState?.items.find(item => item.kind === 'goal' && item.goalApplication !== undefined);
}

export const DeferredNativeGoalHandoffSchema = z.strictObject({
  id: asHostProtocolZod(SessionWorkStateItemV1Schema.shape.id),
  revision: asHostProtocolZod(SessionWorkStateItemV1Schema.shape.revision),
  objective: asHostProtocolZod(SessionWorkStateItemV1Schema.shape.title),
  tokenBudget: asHostProtocolZod(SessionWorkStateItemV1Schema.shape.tokenBudget),
});

export function readPendingNativeGoalHandoff(metadata: Record<string, unknown> | null) {
  const goal = readDeferredNativeGoal(readSessionWorkStateV1FromMetadata(metadata));
  if (goal?.goalApplication?.status !== 'pending') return undefined;
  return { id: goal.id, revision: goal.revision, objective: goal.title, tokenBudget: goal.tokenBudget };
}

export function readNativeGoalApplicationRefusal(result: unknown): SessionGoalApplicationFailureV1 | undefined {
  if (!result || typeof result !== 'object') return undefined;
  const status = 'status' in result ? result.status : undefined;
  if (!(('ok' in result && result.ok === false)
    || status === 'unavailable' || status === 'unsupported' || status === 'rejected')) return undefined;

  const diagnostic = 'diagnostic' in result ? result.diagnostic : undefined;
  const errorCodeSchema = SessionGoalApplicationFailureV1Schema.shape.errorCode;
  const errorCode = errorCodeSchema.safeParse('errorCode' in result ? result.errorCode : undefined);
  const diagnosticCode = errorCode.success ? undefined : errorCodeSchema.safeParse(
    diagnostic && typeof diagnostic === 'object' && 'code' in diagnostic ? diagnostic.code : undefined,
  );
  const failure = SessionGoalControlFailureV1Schema.safeParse('goalControlFailure' in result ? result.goalControlFailure : undefined);
  return {
    errorCode: errorCode.data ?? diagnosticCode?.data ?? 'session_goal_application_refused',
    ...(failure.success ? { goalControlFailure: failure.data } : {}),
  };
}

export function saveDeferredNativeGoal(
  metadata: Record<string, unknown>, request: SessionGoalSetRequestV1 & { objective: string }, agentId: string, now: number,
) {
  const workState = readSessionWorkStateV1FromMetadata(metadata);
  const refusal = request.expectedRevision === undefined
    ? undefined : readSessionGoalMutationRefusalV1(workState, request.expectedRevision, request);
  if (refusal) return { ok: false as const, errorCode: refusal };
  const existing = readDeferredNativeGoal(workState) ?? readSessionWorkStatePrimaryGoalV1(workState);
  // Giving a refused Goal again begins it anew: its Start is dated by this, and the refused one is already spent.
  const sameGoal = existing?.title === request.objective && existing.goalApplication?.status !== 'refused';
  const goal: SessionWorkStateItemV1 = {
    id: existing?.id ?? deferredGoalId, kind: 'goal', origin: 'happier', status: 'pending', title: request.objective,
    updatedAt: now, createdAt: (sameGoal ? existing.createdAt : undefined) ?? now,
    goalApplication: { status: 'pending' },
    ...(request.conditions === undefined ? {} : { conditions: request.conditions }),
    ...(request.tokenBudget === undefined ? {} : { tokenBudget: request.tokenBudget }),
  };
  const saved = mergeSessionWorkStateMetadataV1({
    metadata, nextOwned: { v: 1, backendId: workState?.backendId ?? agentId, agentId, updatedAt: now, items: [goal] },
    ...(request.conditionChangeReason ? { conditionChangeReason: request.conditionChangeReason } : {}),
  });
  return { ok: true as const, metadata: saved };
}

export function clearDeferredNativeGoal(
  metadata: Record<string, unknown>, now: number,
): Record<string, unknown> {
  const workState = readSessionWorkStateV1FromMetadata(metadata);
  const goal = readDeferredNativeGoal(workState);
  if (!workState || !goal) return metadata;
  return mergeSessionWorkStateMetadataV1({
    metadata, ownedItemIds: [goal.id], nextOwned: {
      v: 1, backendId: workState.backendId, updatedAt: now, items: [],
    },
  });
}

export function refuseDeferredNativeGoal<T extends Record<string, unknown>>(
  metadata: T, fact: Readonly<{ goalId: string; revision?: string; updatedAt: number }> & SessionGoalApplicationFailureV1,
): T {
  const workState = readSessionWorkStateV1FromMetadata(metadata);
  const goal = readDeferredNativeGoal(workState);
  if (!workState || goal?.goalApplication?.status !== 'pending'
    || goal.id !== fact.goalId || goal.revision !== fact.revision) return metadata;
  const refused: SessionWorkStateItemV1 = {
    ...goal, status: 'blocked', updatedAt: fact.updatedAt,
    goalApplication: {
      status: 'refused',
      errorCode: fact.errorCode,
      ...(fact.goalControlFailure ? { goalControlFailure: fact.goalControlFailure } : {}),
    },
  };
  return {
    ...metadata, ...mergeSessionWorkStateMetadataV1({
      metadata, nextOwned: { v: 1, backendId: workState.backendId, updatedAt: fact.updatedAt, items: [refused] },
    }),
  };
}
