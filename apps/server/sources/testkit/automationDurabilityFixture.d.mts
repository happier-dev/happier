import type { AutomationV3WorkerSucceedRequest } from '@happier-dev/protocol/automations/automationApiV3';
import type { AutomationRunReplyHandoffStateV1 } from '@happier-dev/protocol/automations/automationEventV1';

export type ScheduleTriggerIdentity = Readonly<{ automationId: string; triggerId: string }>;

export interface AutomationDurabilityFixture {
    startReplyRun(input: Readonly<{ accountId: string; machineId: string; installationId: string }>): Promise<Readonly<{
        runId: string;
        handoffId: string;
        occurredAt: number;
        body: AutomationV3WorkerSucceedRequest;
    }>>;
    disconnect(): Promise<void>;
    readMachinePresence(
        paths: readonly string[],
        timeoutMs: number,
        input: Readonly<{ accountId: string; machineIds: readonly string[] }>,
    ): Promise<Readonly<{ state: string; machineIds?: ReadonlySet<string> }>>;
    countVoiceLeases(accountId: string): Promise<number>;
    readVoiceClaim(leaseId: string): Promise<Readonly<{ claimedAt: Date | null; providerConversationId: string | null }> | null>;
    withScheduleTriggerWriteBlocked(run: (isBlocked: () => Promise<boolean>) => Promise<void>): Promise<void>;
    countScheduleRuns(trigger: ScheduleTriggerIdentity): Promise<number>;
    readScheduleRuns(trigger: ScheduleTriggerIdentity): Promise<readonly Readonly<{
        causeKind: string | null;
        causeTriggerKind: string | null;
    }>[]>;
    readReplyHandoff(runId: string): Promise<Readonly<{
        replyHandoffState: AutomationRunReplyHandoffStateV1;
        replyHandoffAttempt: number;
    }> | null>;
    readLatestBlockedReplyEvent(runId: string): Promise<Readonly<{ payload: unknown }> | null>;
}

export function openAutomationDurabilityFixture(databaseUrl: string, masterSecret: string): Promise<AutomationDurabilityFixture>;
