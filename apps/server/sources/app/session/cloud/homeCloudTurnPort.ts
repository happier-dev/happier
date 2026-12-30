import type { SessionTurnLifecycleMutationPort } from '@happier-dev/agent-session-host/sessionTurnLifecycle';
import { PluginError } from '@happier-dev/plugin-sdk';

import type { SessionLifecyclePoolTransport } from '@/app/automations/automationSessionLifecycleAdmission';
import { readExactCurrentPublisherSessionInTx, type HomeSessionPublisherAuthority } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';
import { applySessionTurnMutation } from '@/app/session/sessionWriteService';
import { publishSessionTurnMutationAfterCommit } from '@/app/session/turns/publishSessionTurnMutationUpdate';
import { parseStoredSessionTurn } from '@/app/session/turns/parseSessionTurnState';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';

import type { HomeCloudRequester } from './homeCloudRequester';

/** Fulfill the shared lifecycle's Turn publication on the active Home generation. */
export function createHomeCloudTurnPort(
    homePublisher: HomeSessionPublisherAuthority,
    readAdmittedRequester: () => HomeCloudRequester | undefined,
    poolTransport?: SessionLifecyclePoolTransport,
) {
    const { sessionId, accountId } = homePublisher;
    return {
        sessionId,
        async enqueueSessionTurnMutation(mutation) {
            const applyStartedAtMs = Date.now();
            const homeTurnRequester = mutation.action === 'begin' ? readAdmittedRequester() : undefined;
            const workflow = homeTurnRequester?.workflowInvocation;
            const result = await applySessionTurnMutation({
                homePublisher, homeTurnRequester, poolTransport,
                mutation: mutation.action === 'begin' && workflow ? {
                    ...mutation, initiator: 'workflow', workDepth: workflow.workDepth,
                    workflowInvocation: {
                        runId: workflow.runId, invocationRecordId: workflow.invocationRecordId,
                        ...(workflow.turnPurpose === undefined ? {} : { turnPurpose: workflow.turnPurpose }),
                    },
                } : mutation,
            });
            if (!result.ok) {
                throw new PluginError({ code: 'code' in result && result.code ? result.code : result.error, effectAttempted: false });
            }
            void publishSessionTurnMutationAfterCommit({
                sessionId, actorUserId: accountId, result, action: mutation.action,
                applyStartedAtMs, committedAtMs: Date.now(),
            });
        },
    } satisfies SessionTurnLifecycleMutationPort;
}

/** Resolve the vendor handles of the exact running turns selected for Home recovery. */
export async function readHomeCloudRunningTurns(candidates: readonly Readonly<{ sessionId: string; turnId: string }>[]) {
    const turns = await db.sessionTurn.findMany({
        where: { status: 'in_progress', OR: candidates.map(({ sessionId, turnId }) => ({ sessionId, turnId })) },
        select: { sessionId: true, turnId: true, agentTurnId: true },
    });
    return turns.flatMap(({ sessionId, turnId, agentTurnId }) =>
        agentTurnId ? [{ sessionId, turnId, agentTurnId }] : []);
}

/** On reopen, load the Session's exact current Turn under the publisher fence. */
export async function readHomeCloudRecoveryTurn(publisher: HomeSessionPublisherAuthority, signal: AbortSignal) {
    const { sessionId, accountId } = publisher;
    return await inReadSnapshot(async tx => {
        if (!await readExactCurrentPublisherSessionInTx(tx, publisher, accountId, sessionId,
            undefined, { admittedWork: true })) return null;
        const session = await tx.session.findUniqueOrThrow({
            where: { id: sessionId }, select: { latestTurnId: true },
        });
        if (!session.latestTurnId) return { turns: [] };
        const latestTurnId = session.latestTurnId;
        const row = await tx.sessionTurn.findUnique({
            where: { sessionId_turnId: { sessionId, turnId: latestTurnId } },
            select: { turnId: true, agentTurnId: true, status: true, startedAt: true, updatedAt: true },
        });
        const turn = row ? parseStoredSessionTurn(row) : null;
        return { latestTurnId, turns: turn ? [turn] : [] };
    }, { signal, transactionClass: 'home-cloud-transcript-recovery-turn' });
}
