import { deriveAutomationOccurrenceKeyV1, type AutomationSessionLifecycleOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { projectUsagePageCost } from '@happier-dev/protocol/usage/usageCostFacts';

import { resolveCurrentSessionRecipientAccountIdsInTx } from '@/app/session/access/sessionRecipients';
import { queryUsageAnalytics } from '@/app/usage/usageQueryService';
import { inReadSnapshot, inTx } from '@/storage/inTx';

import { rejoinAutomationOccurrenceInsertRace } from './automationOccurrencePersistence';
import { admitSessionLifecycleAutomationRunsTx, prepareSessionLifecyclePoolSelections, type SessionLifecyclePoolTransport } from './automationSessionLifecycleAdmission';
import { hasEnabledAutomationSessionLifecycleDemandInTx, readAutomationSessionLifecycleCandidatesInTx } from './automationSessionLifecycleSubjects';

type CostOccurrence = Extract<AutomationSessionLifecycleOccurrenceEvidenceV1, { event: 'costThresholdReached' | 'sessionIdle' }>;

/** A Session's cost only grows, so each trigger starts once for it: the occurrence names the Session alone. */
function buildCostOccurrence(sessionId: string, facts?: Readonly<{ costUsd: number }>): CostOccurrence {
    return { v: 1, kind: 'sessionLifecycle', event: 'costThresholdReached', sourceSessionId: sessionId,
        signalId: 'session-cost', occurredAt: Date.now(), ...(facts ? { facts } : {}) };
}

/** After newly recorded usage: starts the cost triggers whose amount this Session has now reached. */
export async function admitSessionCostAutomationRuns(accountId: string, sessionId: string, transport?: SessionLifecyclePoolTransport): Promise<void> {
    const pending = await inReadSnapshot(async tx => {
        if (!await hasEnabledAutomationSessionLifecycleDemandInTx(tx, 'costThresholdReached')) return null;
        const sourceSession = await tx.session.findFirst({
            where: { id: sessionId, accountId },
            select: { id: true, accountId: true, projectKey: true, runtimeMachineTarget: true, launchProfileDigest: true },
        });
        if (!sourceSession) return null;
        const [{ rows }] = await readAutomationSessionLifecycleCandidatesInTx(tx, [sourceSession], ['costThresholdReached']);
        const open = rows.filter(row => row.remainingOccurrences !== 0);
        if (open.length === 0) return null;
        const started = await tx.automationRun.count({ where: { OR: open.map(row => ({
            automationId: row.automationId,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: row.id, evidence: buildCostOccurrence(sessionId) }),
        })) } });
        if (started === open.length) return null;
        return { sourceSession, recipientAccountIds: await resolveCurrentSessionRecipientAccountIdsInTx(tx, { sessionId }) };
    });
    if (!pending) return;
    // The same amount the person reads on this Session's usage page.
    const { amountUsd } = projectUsagePageCost(await queryUsageAnalytics(accountId, UsageAnalyticsQueryRequestSchema.parse({
        costMode: 'auto', filters: { sessionIds: [sessionId] }, includeSeries: false,
    })), 'auto');
    if (amountUsd === null) return;
    const presetPoolSelections = transport
        ? await prepareSessionLifecyclePoolSelections({ sessionId, event: 'costThresholdReached', transport }) : undefined;
    await rejoinAutomationOccurrenceInsertRace(() => inTx(tx => admitSessionLifecycleAutomationRunsTx({
        tx, accountId, ...pending, presetPoolSelections, occurrence: buildCostOccurrence(sessionId, { costUsd: amountUsd }),
    })));
}
