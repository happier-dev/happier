import type { AutomationSessionLifecycleOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { projectUsagePageCost } from '@happier-dev/protocol/usage/usageCostFacts';

import { resolveCurrentSessionRecipientAccountIdsInTx } from '@/app/session/access/sessionRecipients';
import { settleUsageCount } from '@/app/usage/counted/usageCount';
import { queryUsageAnalytics } from '@/app/usage/usageQueryService';
import { inReadSnapshot, inTx } from '@/storage/inTx';

import { rejoinAutomationOccurrenceInsertRace } from './automationOccurrencePersistence';
import { deriveSessionLifecycleOccurrenceKey } from './automationSessionLifecycleCause';
import { decodeAutomationSessionLifecycleConfiguration } from './automationSessionLifecycleConfigurationCodec';
import { admitSessionLifecycleAutomationRunsTx, prepareSessionLifecyclePoolSelections, type SessionLifecyclePoolTransport } from './automationSessionLifecycleAdmission';
import { hasEnabledAutomationSessionLifecycleDemandInTx, readAutomationSessionLifecycleCandidatesInTx } from './automationSessionLifecycleSubjects';

type CostOccurrence = AutomationSessionLifecycleOccurrenceEvidenceV1 & Readonly<{ event: 'costThresholdReached' }>;

function buildCostOccurrence(sessionId: string, turnId?: string, facts?: Readonly<{ costUsd: number }>): CostOccurrence {
    return { v: 1, kind: 'sessionLifecycle', event: 'costThresholdReached', sourceSessionId: sessionId,
        ...(turnId ? { sourceTurnId: turnId } : {}), occurredAt: Date.now(), ...(facts ? { facts } : {}) };
}

/** After newly recorded usage: starts the cost triggers whose amount this Session has now reached. */
export async function admitSessionCostAutomationRuns(
    accountId: string, observation: Readonly<{ sessionId: string; turnId?: string; observedAt?: number }>,
    transport?: SessionLifecyclePoolTransport,
): Promise<void> {
    const { sessionId, turnId, observedAt } = observation;
    const pending = await inReadSnapshot(async tx => {
        if (!await hasEnabledAutomationSessionLifecycleDemandInTx(tx, 'costThresholdReached')) return null;
        const sourceSession = await tx.session.findFirst({
            where: { id: sessionId, accountId },
            select: { id: true, accountId: true, projectKey: true, runtimeMachineTarget: true, launchProfileDigest: true,
                createdAt: true, latestTurnId: true },
        });
        if (!sourceSession) return null;
        const [{ rows }] = await readAutomationSessionLifecycleCandidatesInTx(tx, [sourceSession], ['costThresholdReached']);
        const open = rows.filter(row => row.remainingOccurrences !== 0);
        if (open.length === 0) return null;
        const occurrence = buildCostOccurrence(sessionId);
        const started = await tx.automationRun.count({ where: { OR: open.map(row => ({
            automationId: row.automationId,
            occurrenceKey: deriveSessionLifecycleOccurrenceKey({
                triggerId: row.id, filter: decodeAutomationSessionLifecycleConfiguration(row).definition.filter, occurrence,
            }),
        })) } });
        if (started === open.length) return null;
        let sourceTurnId = turnId;
        if (observedAt !== undefined) {
            const latestTurn = sourceSession.latestTurnId === null ? null : await tx.sessionTurn.findUnique({
                where: { sessionId_turnId: { sessionId, turnId: sourceSession.latestTurnId } },
                select: { turnId: true, startedAt: true, terminalAt: true },
            });
            // A native upload can be a whole computer's history. Only the current Session's work can start anything.
            if (observedAt < (latestTurn ? Number(latestTurn.startedAt) : sourceSession.createdAt.getTime())) return null;
            // Native collectors usually have a reply timestamp, but not a Home turn ID. Use the turn whose recorded
            // interval contains it. A later reply with no exact turn carries no turn evidence.
            if (latestTurn && (turnId === latestTurn.turnId || (turnId === undefined
                && (latestTurn.terminalAt === null || observedAt <= Number(latestTurn.terminalAt))))) sourceTurnId = latestTurn.turnId;
            else sourceTurnId = undefined;
        }
        return { sourceSession, sourceTurnId, recipientAccountIds: await resolveCurrentSessionRecipientAccountIdsInTx(tx, { sessionId }) };
    });
    if (!pending) return;
    await settleUsageCount(accountId, [sessionId]);
    // The same amount the person reads on this Session's usage page.
    const { amountUsd } = projectUsagePageCost(await queryUsageAnalytics(accountId, UsageAnalyticsQueryRequestSchema.parse({
        costMode: 'auto', filters: { sessionIds: [sessionId] }, includeSeries: false,
    }), undefined, false), 'auto');
    if (amountUsd === null) return;
    const presetPoolSelections = transport
        ? await prepareSessionLifecyclePoolSelections({ sessionId, event: 'costThresholdReached', transport }) : undefined;
    await rejoinAutomationOccurrenceInsertRace(() => inTx(tx => admitSessionLifecycleAutomationRunsTx({
        tx, accountId, ...pending, presetPoolSelections, occurrence: buildCostOccurrence(sessionId, pending.sourceTurnId, { costUsd: amountUsd }),
    })));
}
