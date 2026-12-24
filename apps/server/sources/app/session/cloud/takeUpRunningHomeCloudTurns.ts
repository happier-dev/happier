import { randomUUID } from 'node:crypto';

import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { resolveSessionAccessForOperation } from '@/app/session/access/sessionAccess';
import { readStoredCommittedSessionInputMachineTarget } from '@/app/session/messages/sessionInputAdmission';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';

import { readAdmittedHomeCloudOwnerMetadata } from './homeCloudOwnerMetadata';
import type { HomeCloudRequester } from './homeCloudRequester';
import { prepareAdmittedHomeCloudRuntime, readRetainedHomeCloudSelection } from './prepareAdmittedHomeCloudRuntime';
import type { OpenHomeCloudPublisher } from './registerAdmittedHomeCloudPublisher';

const storedReceipt = createStoredReadSchema(SessionInputAdmissionReceiptV1Schema);

type Reopening = Readonly<{
    openPublisher: OpenHomeCloudPublisher;
    signal: AbortSignal;
    reportCleanupFailure(error: unknown): void;
}>;

/**
 * Reads on, for turns that still ran at their vendor when a Home process ended. Named Sessions limit it to those.
 * Another process of this Home may do the same: the publisher generation lets only one open the Session.
 */
export async function takeUpRunningHomeCloudTurns(params: Reopening & Readonly<{ sessionIds?: readonly string[] }>): Promise<void> {
    const rows = await db.session.findMany({
        where: {
            ...(params.sessionIds ? { id: { in: [...params.sessionIds] } } : {}),
            latestTurnStatus: 'in_progress', active: false, archivedAt: null, encryptionMode: 'plain',
        },
        select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true, latestTurnId: true },
    });
    for (const row of rows) {
        if (params.signal.aborted) return;
        await takeUp(row, params).catch(params.reportCleanupFailure);
    }
}

async function takeUp(
    row: Parameters<typeof readStoredCommittedSessionInputMachineTarget>[0] & Readonly<{ id: string; accountId: string; latestTurnId: string | null }>,
    { openPublisher, signal, reportCleanupFailure }: Reopening,
): Promise<void> {
    const { id: sessionId, accountId: ownerAccountId, latestTurnId: turnId } = row;
    const placement = readStoredCommittedSessionInputMachineTarget(row);
    if (!turnId || !placement || 'machineId' in placement || placement.homeId !== await readCurrentServerIdentityId()) return;
    const turn = await db.sessionTurn.findUnique({ where: { sessionId_turnId: { sessionId, turnId } }, select: { agentTurnId: true } });
    const requester = turn?.agentTurnId ? await readTurnSender(sessionId, turnId) : null;
    if (!turn?.agentTurnId || !requester) return;

    const metadata = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId });
    // A Session somebody stopped stays stopped.
    if (metadata.active || resolveSessionAutoResumeAdmissionV1({
        metadata: metadata.ownerEnvelope.v.runtime ?? {}, machineAvailable: true, authorityAvailable: true,
    }) !== 'eligible') return;
    const selection = readRetainedHomeCloudSelection(metadata.ownerEnvelope.v, metadata.hasTurn);
    if (!selection) return;
    const prepared = await prepareAdmittedHomeCloudRuntime({ ...selection, ownerAccountId, signal, reportCleanupFailure });
    await openPublisher({
        placement, expectedPublisherGeneration: metadata.publisherGeneration, prepared, metadata, requester, openSignal: signal,
        runningTurn: { turnId, agentTurnId: turn.agentTurnId },
    });
}

/** Whoever sent the message that started this turn, with no more than an unattended request of theirs may do. Null once they lost access. */
async function readTurnSender(sessionId: string, turnId: string): Promise<HomeCloudRequester | null> {
    return await inReadSnapshot(async tx => {
        const message = await tx.sessionMessage.findFirst({
            where: { sessionId, acceptedTurnId: turnId, acceptedTurnKind: 'newTurn' }, select: { inputAdmissionReceipt: true },
        });
        const receipt = storedReceipt.safeParse(message?.inputAdmissionReceipt).data;
        if (receipt?.issuer !== 'authenticatedAccount') return null;
        const requester: HomeCloudRequester = {
            accountId: receipt.actorAccountId,
            requestId: randomUUID(),
            authentication: {
                env: process.env, authority: 'account_automation', authenticationEvidence: undefined,
                ...(receipt.callerInputConstraints ? { callerInputConstraints: receipt.callerInputConstraints } : {}),
            },
        };
        const access = await resolveSessionAccessForOperation(tx, {
            sessionId, accountId: requester.accountId, authentication: requester.authentication, capability: 'submitAgentInput',
        });
        return access.status === 'allowed' ? requester : null;
    }, { transactionClass: 'home-cloud-running-turn-sender' });
}
