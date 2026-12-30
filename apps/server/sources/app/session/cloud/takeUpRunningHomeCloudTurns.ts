import { randomUUID } from 'node:crypto';

import { resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { resolveSessionAccessForOperation } from '@/app/session/access/sessionAccess';
import {
    readStoredCommittedSessionInputMachineTarget,
    readStoredSessionInputAdmissionReceipt,
    type HomeSessionRuntimePlacement,
} from '@/app/session/messages/sessionInputAdmission';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { readAdmittedHomeCloudOwnerMetadata } from './homeCloudOwnerMetadata';
import type { HomeCloudRequester } from './homeCloudRequester';
import { readHomeCloudRunningTurns } from './homeCloudTurnPort';
import { prepareAdmittedHomeCloudRuntime, readRetainedHomeCloudSelection } from './prepareAdmittedHomeCloudRuntime';
import type { OpenHomeCloudPublisher } from './registerAdmittedHomeCloudPublisher';

type RecoveryCandidate = Readonly<{ placement: HomeSessionRuntimePlacement; turnId: string }>;
type RetainedTurn = RecoveryCandidate & Readonly<{ agentTurnId: string; receipt: unknown }>;

type Reopening = Readonly<{
    openPublisher: OpenHomeCloudPublisher;
    signal: AbortSignal;
    reportCleanupFailure(error: unknown): void;
    /** An admitted Stop of these Sessions. It reads on as itself, also where nobody may continue the turn by itself. */
    stopRequester?: HomeCloudRequester;
}>;

/**
 * Reads on, for turns that still ran at their vendor when a Home process ended. Named Sessions limit it to those.
 * Another process of this Home may do the same: the publisher generation lets only one open the Session.
 */
export async function takeUpRunningHomeCloudTurns(params: Reopening & Readonly<{ sessionIds?: readonly string[] }>): Promise<void> {
    if (params.signal.aborted) return;
    const findSessions = (sessionIds?: readonly string[]) => db.session.findMany({
        where: {
            ...(sessionIds ? { id: { in: [...sessionIds] } } : {}),
            latestTurnStatus: 'in_progress', active: false, archivedAt: null, encryptionMode: 'plain',
        },
        select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true, latestTurnId: true },
    });
    const rows = params.sessionIds
        ? (await Promise.all(portableQueryChunks({
            values: [...new Set(params.sessionIds)], bindingsPerValue: 1, fixedBindings: 3,
        }).map(ids => findSessions(ids)))).flat()
        : await findSessions();
    const candidates = rows.flatMap(row => {
        const placement = readStoredCommittedSessionInputMachineTarget(row);
        if (!row.latestTurnId || !placement || 'machineId' in placement) return [];
        return [{ placement, turnId: row.latestTurnId }];
    });
    if (params.signal.aborted || candidates.length === 0) return;
    const homeId = await readCurrentServerIdentityId();
    const retained = await readRetainedTurns(candidates.filter(({ placement }) => placement.homeId === homeId), params.signal);
    await Promise.all(retained.map(turn => takeUp(turn, params).catch(params.reportCleanupFailure)));
}

async function readRetainedTurns(candidates: readonly RecoveryCandidate[], signal: AbortSignal): Promise<RetainedTurn[]> {
    const retained: RetainedTurn[] = [];
    // Each Session contributes its one latest turn, so results can be joined by Session after the exact pair queries.
    for (const chunk of portableQueryChunks({ values: candidates, bindingsPerValue: 2, fixedBindings: 1 })) {
        if (signal.aborted) break;
        const vendorTurns = await readHomeCloudRunningTurns(chunk.map(({ placement, turnId }) => ({
            sessionId: placement.sessionId, turnId,
        })));
        if (vendorTurns.length === 0 || signal.aborted) continue;
        const messages = await db.sessionMessage.findMany({
            where: { acceptedTurnKind: 'newTurn', OR: vendorTurns.map(({ sessionId, turnId }) => ({ sessionId, acceptedTurnId: turnId })) },
            orderBy: { seq: 'asc' },
            select: { sessionId: true, inputAdmissionReceipt: true },
        });
        const receipts = new Map<string, unknown>();
        for (const message of messages) {
            if (!receipts.has(message.sessionId)) receipts.set(message.sessionId, message.inputAdmissionReceipt);
        }
        const vendorIds = new Map(vendorTurns.map(turn => [turn.sessionId, turn.agentTurnId]));
        for (const candidate of chunk) {
            const sessionId = candidate.placement.sessionId;
            const agentTurnId = vendorIds.get(sessionId);
            if (agentTurnId && receipts.has(sessionId)) {
                retained.push({ ...candidate, agentTurnId, receipt: receipts.get(sessionId) });
            }
        }
    }
    return retained;
}

async function takeUp(
    { placement, turnId, agentTurnId, receipt }: RetainedTurn,
    { openPublisher, signal, reportCleanupFailure, stopRequester }: Reopening,
): Promise<void> {
    if (signal.aborted) return;
    const { sessionId, accountId: ownerAccountId } = placement;
    const requester = stopRequester ?? await admitTurnSender(sessionId, receipt, signal);
    if (!requester || signal.aborted) return;

    const metadata = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId });
    // A Session somebody stopped stays stopped.
    if (metadata.active || metadata.runningTurnId !== turnId || (!stopRequester && resolveSessionAutoResumeAdmissionV1({
        metadata: metadata.ownerEnvelope.v.runtime ?? {}, machineAvailable: true, authorityAvailable: true,
    }) !== 'eligible')) return;
    const selection = readRetainedHomeCloudSelection(metadata.ownerEnvelope.v, metadata.hasTurn);
    if (!selection) return;
    const prepared = await prepareAdmittedHomeCloudRuntime({
        ...selection, ownerAccountId, signal, reportCleanupFailure, continuingAdmittedBrokerWork: true,
    });
    await openPublisher({
        placement, expectedPublisherGeneration: metadata.publisherGeneration, prepared, metadata, requester, openSignal: signal,
        runningTurn: { turnId, agentTurnId, ...(stopRequester ? { onlyToStop: true } : {}) },
    });
}

/** Whoever sent the message that started this turn, with no more than an unattended request of theirs may do. Null once they lost access. */
async function admitTurnSender(sessionId: string, stored: unknown, signal: AbortSignal): Promise<HomeCloudRequester | null> {
    const receipt = readStoredSessionInputAdmissionReceipt(stored);
    if (receipt?.issuer !== 'authenticatedAccount') return null;
    const requester: HomeCloudRequester = {
        accountId: receipt.actorAccountId,
        requestId: randomUUID(),
        authentication: {
            env: process.env, authority: 'account_automation', authenticationEvidence: undefined,
            ...(receipt.callerInputConstraints ? { callerInputConstraints: receipt.callerInputConstraints } : {}),
        },
    };
    return await inReadSnapshot(async tx => {
        const access = await resolveSessionAccessForOperation(tx, {
            sessionId, accountId: requester.accountId, authentication: requester.authentication, capability: 'submitAgentInput',
        });
        return access.status === 'allowed' ? requester : null;
    }, { signal, transactionClass: 'home-cloud-running-turn-sender' });
}
