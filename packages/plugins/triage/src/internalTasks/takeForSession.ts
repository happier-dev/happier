import type { SessionId } from '@happier-dev/plugin-sdk/sessions';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageTakeTaskV1, TriageTaskClaimReceiptV1 } from '../actions/taskTakeProtocol.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from './configuration.js';
import { isInternalTaskReferenceV1 } from './identity.js';
import { transitionInternalTask } from './source.js';

export async function releaseInternalTaskForSession(
    entryRef: TriageEntryRefV1,
    sessionId: SessionId,
    receipt: TriageTaskClaimReceiptV1,
    context: Parameters<typeof transitionInternalTask>[1],
) {
    if (!isInternalTaskReferenceV1(entryRef) || receipt.attempt.sessionId !== sessionId) {
        return { kind: 'refused', reason: 'task_claim_lost' } as const;
    }
    const { source: _source, ...localRef } = entryRef;
    return transitionInternalTask({
        v: 1, instance: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured, localRef, transitionId: 'unstarted',
        expectedVersion: receipt.version, claim: { kind: 'release', attemptBinding: receipt.attempt },
    }, context);
}

export async function takeInternalTaskForSession(
    entryRef: TriageEntryRefV1,
    sessionId: SessionId,
    take: TriageTakeTaskV1,
    takeKey: string | undefined,
    context: Parameters<typeof transitionInternalTask>[1],
): Promise<{ status: 'linked'; taskClaim: TriageTaskClaimReceiptV1 }
    | { status: 'failed'; takeRefusal?: string; failure?: { codes: string[] } }> {
    // The claim names the Session, so it is the relation too: one write, and a refusal sends nothing.
    if (!isInternalTaskReferenceV1(entryRef)) return { status: 'failed' };
    const { source: _source, ...localRef } = entryRef;
    const attempt = { sessionId };
    const taken = await transitionInternalTask({
        v: 1, instance: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured, localRef, transitionId: 'started',
        expectedVersion: take.expectedVersion,
        claim: { kind: 'take', attemptBinding: attempt, ...(takeKey === undefined ? {} : { takeKey }),
            ...(take.replaceAttempt === undefined ? {} : { replaceAttempt: take.replaceAttempt }) },
    }, context);
    if (taken.kind === 'applied') {
        const version = taken.observation.snapshot.version;
        return version === undefined ? { status: 'failed' } : { status: 'linked', taskClaim: { attempt, version } };
    }
    if (taken.kind === 'refused') return { status: 'failed', takeRefusal: taken.reason, failure: { codes: [taken.reason] } };
    const code = taken.failure?.code;
    return { status: 'failed', ...(code === undefined ? {} : { failure: { codes: [code] } }) };
}
