import { makeTodoGiveBackTakeKeyV1 } from '@happier-dev/plugin-sdk/protocol';
import type { InternalTaskBaseUnavailableV1, InternalTaskStartAdmissionV1, InternalTaskStartBaseV1 } from '@happier-dev/plugin-sdk/protocol';
import type { SessionId } from '@happier-dev/plugin-sdk/sessions';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageTakeTaskV1, TriageTaskClaimReceiptV1 } from '../actions/taskTakeProtocol.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from './configuration.js';
import { internalTaskLocalRefV1, isInternalTaskReferenceV1 } from './identity.js';
import { transitionInternalTask } from './source.js';

export async function releaseInternalTaskForSession(
    target: TriageEntryRefV1 | NonNullable<TriageTaskClaimReceiptV1['task']>,
    sessionId: SessionId,
    receipt: TriageTaskClaimReceiptV1,
    context: Parameters<typeof transitionInternalTask>[1],
): Promise<{ kind: 'released'; version: number } | { kind: 'failed'; code: string }> {
    if (receipt.attempt.sessionId !== sessionId) return { kind: 'failed', code: 'task_claim_lost' };
    const reference = 'taskId' in target
        ? internalTaskLocalRefV1(target.taskId, target.ownerAccountId)
        : isInternalTaskReferenceV1(target) ? target : undefined;
    if (reference === undefined) return { kind: 'failed', code: 'task_claim_lost' };

    const { entryId, collisionScope, kindId } = reference;
    const result = await transitionInternalTask({
        v: 1, instance: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured, localRef: { entryId, collisionScope, kindId }, transitionId: 'unstarted',
        expectedVersion: receipt.version, claim: { kind: 'release', attemptBinding: receipt.attempt,
            ...(receipt.beforeTake === undefined ? {} : { beforeTake: receipt.beforeTake }) },
    }, context);
    if (result.kind !== 'applied') {
        return { kind: 'failed', code: result.kind === 'refused' ? result.reason : result.failure?.code ?? 'action_failed' };
    }
    const version = result.observation.snapshot.version;
    return version === undefined ? { kind: 'failed', code: 'action_failed' } : { kind: 'released', version };
}

export async function takeInternalTaskForSession(
    entryRef: TriageEntryRefV1,
    sessionId: SessionId,
    take: TriageTakeTaskV1,
    takeKey: string | undefined,
    context: Parameters<typeof transitionInternalTask>[1],
    start?: Readonly<{ kind: 'existing'; admission?: InternalTaskStartAdmissionV1 } | { kind: 'new'; admission: InternalTaskStartAdmissionV1 }>,
): Promise<{ status: 'linked'; taskStartBase?: InternalTaskStartBaseV1; taskClaim: TriageTaskClaimReceiptV1; claimOwnedByCall?: true }
    | { status: 'failed'; takeRefusal?: string; baseUnavailable?: InternalTaskBaseUnavailableV1; failure?: { codes: string[] } }> {
    // The claim names the Session, so it is the relation too: one write, and a refusal sends nothing.
    if (!isInternalTaskReferenceV1(entryRef)) return { status: 'failed' };
    const { source: _source, ...localRef } = entryRef;
    const attempt = { sessionId };
    const taken = await transitionInternalTask({
        v: 1, instance: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured, localRef, transitionId: 'started',
        expectedVersion: take.expectedVersion,
        claim: { kind: 'take', attemptBinding: attempt, ...(takeKey === undefined ? {} : { takeKey: makeTodoGiveBackTakeKeyV1(takeKey) }),
            ...(take.replaceAttempt === undefined ? {} : { replaceAttempt: take.replaceAttempt }),
            ...(take.requestChanges === true ? { requestChanges: true } : {}) },
    }, context, start?.kind === 'new' ? { admission: start.admission }
        : start?.kind === 'existing'
            ? start.admission === undefined ? { choice: take.base === undefined ? {} : { base: take.base } } : { admission: start.admission }
            : undefined);
    if (taken.kind === 'applied') {
        const version = taken.observation.snapshot.version;
        return version === undefined ? { status: 'failed' } : { status: 'linked', taskClaim: { attempt, version,
            ...(taken.beforeTake === undefined ? {} : { beforeTake: taken.beforeTake }) },
            ...(taken.claimOwnedByCall === true ? { claimOwnedByCall: true } : {}),
            ...(taken.taskStartBase === undefined ? {} : { taskStartBase: taken.taskStartBase }) };
    }
    if (taken.kind === 'refused') return { status: 'failed', takeRefusal: taken.reason, failure: { codes: [taken.reason] },
        ...(taken.baseUnavailable === undefined ? {} : { baseUnavailable: taken.baseUnavailable }) };
    // The Task may already be taken: only the same press can tell, so this is never a refusal.
    const code = taken.kind === 'uncertain' ? 'action_outcome_unknown' : taken.failure?.code;
    return { status: 'failed', ...(code === undefined ? {} : { failure: { codes: [code] } }) };
}
