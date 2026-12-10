import { buildAutomationRunMachineWakeUpdate, emitAutomationRunUpdatedToMachineOnly } from '@/app/automations/automationChangePublisher';
import { automationRunClaimExclusionsCte } from '@/app/automations/automationRunClaimEligibility';
import { db } from '@/storage/db';
import { prismaRuntime } from '@/storage/prisma';
import { workflowRunSqlIdentifier } from './workflowRunAttention';
import { afterTx, type Tx } from '@/storage/inTx';
import { AccountArmedWorkflowGrantV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import type { MachineAdmission } from '@happier-dev/protocol/machines/machineAccessV1';
import type { Socket } from 'socket.io';
import { log } from '@/utils/logging/log';

type AdmittedWorkflowMachineTarget = Pick<Extract<MachineAdmission, { kind: 'admitted' }>, 'machineId' | 'custodianAccountId'>;
type WorkflowWakeRun = Parameters<typeof emitAutomationRunUpdatedToMachineOnly>[0]['run']
    & Readonly<{ triggerId?: string | null; causeKind?: string | null }>;

function isTeamArmedRule(rule: Readonly<{ scopeSessionId: string | null; armedWorkflowGrant: unknown }> | null): boolean {
    if (!rule || rule.scopeSessionId !== null || !rule.armedWorkflowGrant) return false;
    const grant = AccountArmedWorkflowGrantV1Schema.safeParse(rule.armedWorkflowGrant);
    return grant.success && grant.data.issuerMode !== 'hosted_escrow'
        && grant.data.armingDelegation?.delegate.kind === 'teamController';
}

function requesterCustodyWake(
    run: Pick<WorkflowWakeRun, 'id' | 'automationId' | 'state' | 'attempt' | 'causeKind' | 'triggerId'>,
    accountId: string, custodianAccountId: string, teamArmed: boolean,
): Pick<
    Parameters<typeof emitAutomationRunUpdatedToMachineOnly>[0], 'requesterScope' | 'workflowAutomationRequesterAccountId' | 'teamArmedFirstStart'
> {
    if (accountId === custodianAccountId) return {};
    if (teamArmed && run.state === 'queued' && run.attempt === 0) return { teamArmedFirstStart: true };
    // Run now is admitted for the saved Automation, with no individual trigger as its cause.
    return run.automationId && run.causeKind === 'manual' ? { workflowAutomationRequesterAccountId: accountId }
        : { requesterScope: { kind: 'workflow_trigger', id: run.triggerId ?? run.id } };
}

/** The connect owner has already authenticated this exact installed Machine socket. */
export async function replayWorkflowRunMachineWakes(input: Readonly<{
    custodianAccountId: string; machineId: string; installationId: string; socket: Socket;
}>): Promise<void> {
    const assignments = await db.automationRunAssignment.findMany({ where: {
        machineId: input.machineId, admittedMachineInstallationId: input.installationId,
        run: { workflowCustodyState: 'pending' },
    }, select: { run: { select: {
        id: true, accountId: true, automationId: true, triggerId: true, causeKind: true, state: true,
        scheduledAt: true, startedAt: true, finishedAt: true, updatedAt: true,
        claimedByMachineId: true, attempt: true, account: { select: { seq: true } },
        automation: { select: { scopeSessionId: true, armedWorkflowGrant: true } },
    } } } });
    for (const { run } of assignments) {
        if (!input.socket.connected) return;
        if (run.state === 'queued') log({ event: 'workflow_run_phase', runId: run.id, phase: 'dispatch_publication',
            timestamp: new Date().toISOString(), machineId: input.machineId });
        input.socket.emit('update', buildAutomationRunMachineWakeUpdate({ accountId: input.custodianAccountId,
            machineId: input.machineId, run, cursor: run.account.seq,
            ...requesterCustodyWake(run, run.accountId, input.custodianAccountId, isTeamArmedRule(run.automation)),
        }));
    }
}

/** Immutable admission chooses the executor; grant changes apply to the next admission. */
export async function publishWorkflowRunMachineWakeInTx(tx: Tx, params: Readonly<{
    accountId: string;
    run: WorkflowWakeRun;
    cursor: { resolveCursor(): number };
    workflowControl?: 'cancel_requested' | 'review_resolved';
    admittedTargets?: readonly AdmittedWorkflowMachineTarget[];
    teamArmed?: boolean;
}>) {
    const targets = params.admittedTargets ?? await readWorkflowRunMachineTargetsInTx(tx, params);
    if (targets.length === 0) return;
    const teamArmed = params.teamArmed ?? (params.run.state === 'queued' && params.run.attempt === 0
        && params.run.automationId !== null && targets.some(target => target.custodianAccountId !== params.accountId)
        && isTeamArmedRule(await tx.automation.findUnique({ where: { id: params.run.automationId },
            select: { scopeSessionId: true, armedWorkflowGrant: true } })));
    afterTx(tx, () => {
        const cursor = params.cursor.resolveCursor();
        for (const target of targets) {
            if (params.run.state === 'queued' && !params.workflowControl) log({ event: 'workflow_run_phase', runId: params.run.id, phase: 'dispatch_publication',
                timestamp: new Date().toISOString(), machineId: target.machineId });
            emitAutomationRunUpdatedToMachineOnly({ accountId: target.custodianAccountId,
                machineId: target.machineId, run: params.run, cursor,
                ...requesterCustodyWake(params.run, params.accountId, target.custodianAccountId, teamArmed),
                ...(params.workflowControl ? { workflowControl: params.workflowControl } : {}),
            });
        }
    });
}

/** Send one claim hint per frozen route after a rule frees capacity. The worker claim still selects the Run. */
export async function publishQueuedAutomationRuleMachineWakesInTx(tx: Tx, params: Readonly<{
    accountId: string;
    automationId: string;
    cursor: { resolveCursor(): number };
    capRaised?: boolean;
}>) {
    const id = workflowRunSqlIdentifier;
    type Timestamp = Date | number | bigint;
    type WakeRow = Readonly<Omit<WorkflowWakeRun, 'scheduledAt' | 'startedAt' | 'finishedAt' | 'updatedAt' | 'state'> & {
        scheduledAt: Timestamp; startedAt: Timestamp | null; finishedAt: Timestamp | null; updatedAt: Timestamp;
        machineId: string; accountId: string; installationId: string | null; admittedMachineInstallationId: string | null;
    }>;
    const teamArmed = isTeamArmedRule(await tx.automation.findUnique({ where: { id: params.automationId },
        select: { scopeSessionId: true, armedWorkflowGrant: true } }));
    const rows = await tx.$queryRaw<WakeRow[]>(prismaRuntime.sql`
        WITH ${automationRunClaimExclusionsCte(params.accountId, params.automationId)}, ranked AS (
            SELECT r.${id('id')}, r.${id('automationId')}, r.${id('triggerId')}, r.${id('causeKind')},
                r.${id('scheduledAt')}, r.${id('startedAt')}, r.${id('finishedAt')}, r.${id('updatedAt')},
                r.${id('claimedByMachineId')}, r.${id('attempt')}, a.${id('machineId')}, a.${id('admittedMachineInstallationId')},
                m.${id('accountId')}, m.${id('installationId')},
                ROW_NUMBER() OVER (PARTITION BY a.${id('machineId')}, a.${id('admittedMachineInstallationId')},
                    CASE WHEN m.${id('accountId')} = r.${id('accountId')} THEN NULL
                        WHEN ${teamArmed} AND r.${id('attempt')} = 0 THEN r.${id('id')}
                        WHEN r.${id('causeKind')} = 'manual' THEN NULL
                        ELSE COALESCE(r.${id('triggerId')}, r.${id('id')}) END
                    ORDER BY r.${id('id')}) AS ordinal
            FROM ${id('AutomationRun')} r JOIN ${id('AutomationRunAssignment')} a ON a.${id('runId')} = r.${id('id')}
                JOIN ${id('Machine')} m ON m.${id('id')} = a.${id('machineId')}
                JOIN ${id('Automation')} rule ON rule.${id('id')} = r.${id('automationId')}
            WHERE r.${id('accountId')} = ${params.accountId} AND r.${id('automationId')} = ${params.automationId}
                AND r.${id('state')} = 'queued' AND m.${id('revokedAt')} IS NULL AND m.${id('replacedByMachineId')} IS NULL
                ${params.capRaised ? prismaRuntime.empty : prismaRuntime.sql`AND rule.${id('maxConcurrentRuns')} IS NOT NULL`}
                AND NOT EXISTS (SELECT 1 FROM claim_exclusions e WHERE (e.kind = 'rule' AND e.id = r.${id('automationId')})
                    OR (e.kind = 'trigger' AND e.id = r.${id('triggerId')}))
        ) SELECT * FROM ranked WHERE ordinal = 1`);
    const timestamp = (value: Timestamp) => value instanceof Date ? value : new Date(Number(value));
    const emittedRoutes = new Set<string>();
    for (const row of rows) {
        const target = workflowRunAdmittedMachineTarget(params.accountId, row, { ...row, id: row.machineId });
        if (!target) continue;
        const wake = requesterCustodyWake({ ...row, state: 'queued' }, params.accountId, target.custodianAccountId, teamArmed);
        const route = JSON.stringify([target.machineId, wake.teamArmedFirstStart ? row.id : wake]);
        if (emittedRoutes.has(route)) continue;
        emittedRoutes.add(route);
        await publishWorkflowRunMachineWakeInTx(tx, { ...params, teamArmed, admittedTargets: [target], run: {
            ...row, state: 'queued', scheduledAt: timestamp(row.scheduledAt), updatedAt: timestamp(row.updatedAt),
            startedAt: row.startedAt === null ? null : timestamp(row.startedAt),
            finishedAt: row.finishedAt === null ? null : timestamp(row.finishedAt),
        } });
    }
}

function workflowRunAdmittedMachineTarget(accountId: string, assignment: Readonly<{ admittedMachineInstallationId: string | null }>,
    machine: Readonly<{ id: string; accountId: string; installationId: string | null }> | undefined): AdmittedWorkflowMachineTarget | null {
    if (!machine || (assignment.admittedMachineInstallationId === null
        ? machine.accountId !== accountId
        : machine.installationId !== assignment.admittedMachineInstallationId)) return null;
    return { machineId: machine.id, custodianAccountId: machine.accountId };
}

async function readWorkflowRunMachineTargetsInTx(tx: Tx, params: Readonly<{
    accountId: string; run: Readonly<{ id: string }>;
}>): Promise<AdmittedWorkflowMachineTarget[]> {
    const id = workflowRunSqlIdentifier;
    type TargetRow = Readonly<{
        machineId: string;
        admittedMachineInstallationId: string | null;
        accountId: string;
        installationId: string | null;
    }>;
    const rows = await tx.$queryRaw<TargetRow[]>(prismaRuntime.sql`
        SELECT a.${id('machineId')}, a.${id('admittedMachineInstallationId')},
            m.${id('accountId')}, m.${id('installationId')}
        FROM ${id('AutomationRunAssignment')} a
        JOIN ${id('Machine')} m ON m.${id('id')} = a.${id('machineId')}
        WHERE a.${id('runId')} = ${params.run.id}
          AND m.${id('revokedAt')} IS NULL
          AND m.${id('replacedByMachineId')} IS NULL`);
    const targets: AdmittedWorkflowMachineTarget[] = [];
    for (const row of rows) {
        const target = workflowRunAdmittedMachineTarget(
            params.accountId,
            row,
            { id: row.machineId, accountId: row.accountId, installationId: row.installationId },
        );
        if (target) targets.push(target);
    }
    return targets;
}
