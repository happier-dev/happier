import { buildAutomationRunMachineWakeUpdate, emitAutomationRunUpdatedToMachineOnly } from '@/app/automations/automationChangePublisher';
import { automationRunClaimExclusionsCte } from '@/app/automations/automationRunClaimEligibility';
import { RETAINED_AUTOMATION_RUN_EXECUTION_INPUT_V2_JSON_PREFIX } from '@/app/automations/automationStoredContentRead';
import { db } from '@/storage/db';
import type { Prisma } from '@prisma/client';
import { prismaRuntime } from '@/storage/prisma';
import { workflowRunSqlIdentifier } from './workflowRunAttention';
import { afterTx, type Tx } from '@/storage/inTx';
import type { AccountChangePublication } from '@/app/changes/markAccountChanged';
import { publishManagedRunWakeInTx } from '@/app/machines/managed/managedWake';
import type { MachineAdmission } from '@happier-dev/protocol/machines/machineAccessV1';
import type { Socket } from 'socket.io';
import { log } from '@/utils/logging/log';
import { isPressedWorkflowRunAssignment } from './pressedWorkflowRunAdmission';

type AdmittedWorkflowMachineTarget = Pick<Extract<MachineAdmission, { kind: 'admitted' }>, 'machineId' | 'custodianAccountId'>
    & Readonly<{ pressedStart?: boolean }>;
type CurrentWorkflowRunMachineTarget = AdmittedWorkflowMachineTarget & Readonly<{ installationId: string | null }>;
type WorkflowWakeRun = Parameters<typeof emitAutomationRunUpdatedToMachineOnly>[0]['run']
    & Readonly<{ triggerId?: string | null; causeKind?: string | null }>;
type Timestamp = Date | number | bigint;
type WorkflowWakeRow = Readonly<Omit<WorkflowWakeRun, 'scheduledAt' | 'startedAt' | 'finishedAt' | 'updatedAt' | 'state'> & {
    scheduledAt: Timestamp; startedAt: Timestamp | null; finishedAt: Timestamp | null; updatedAt: Timestamp;
    machineId: string;
}>;

function projectQueuedWorkflowWakeRun(row: WorkflowWakeRow): WorkflowWakeRun {
    const timestamp = (value: Timestamp) => value instanceof Date ? value : new Date(Number(value));
    return {
        ...row, state: 'queued', scheduledAt: timestamp(row.scheduledAt), updatedAt: timestamp(row.updatedAt),
        startedAt: row.startedAt === null ? null : timestamp(row.startedAt),
        finishedAt: row.finishedAt === null ? null : timestamp(row.finishedAt),
    };
}

function requesterCustodyWake(
    run: Pick<WorkflowWakeRun, 'id' | 'automationId' | 'causeKind' | 'triggerId'>,
    accountId: string, custodianAccountId: string, pressedStart?: boolean,
): Pick<
    Parameters<typeof emitAutomationRunUpdatedToMachineOnly>[0], 'requesterScope' | 'workflowAutomationRequesterAccountId'
> {
    if (pressedStart || accountId === custodianAccountId) return {};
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
    }, select: { restrictedRunGrant: true, run: { select: {
        id: true, accountId: true, automationId: true, triggerId: true, causeKind: true, state: true,
        scheduledAt: true, startedAt: true, finishedAt: true, updatedAt: true,
        claimedByMachineId: true, attempt: true,
    } } } });
    const cursors = new Map((await db.account.findMany({ where: { id: { in: [...new Set(assignments.map(({ run }) => run.accountId))] } },
        select: { id: true, seq: true } })).map(account => [account.id, account.seq]));
    for (const { run, restrictedRunGrant } of assignments) {
        if (!input.socket.connected) return;
        const cursor = cursors.get(run.accountId);
        if (cursor === undefined) continue;
        if (run.state === 'queued') log({ event: 'workflow_run_phase', runId: run.id, phase: 'dispatch_publication',
            timestamp: new Date().toISOString(), machineId: input.machineId });
        input.socket.emit('update', buildAutomationRunMachineWakeUpdate({ accountId: input.custodianAccountId,
            machineId: input.machineId, run, cursor,
            ...requesterCustodyWake(run, run.accountId, input.custodianAccountId, isPressedWorkflowRunAssignment(restrictedRunGrant)),
        }));
    }
}

/** Immutable admission chooses the executor; grant changes apply to the next admission. */
export async function publishWorkflowRunMachineWakeInTx(tx: Tx, params: Readonly<{
    accountId: string;
    run: WorkflowWakeRun;
    cursor: { resolveCursor(): number };
    workflowControl?: 'cancel_requested' | 'review_resolved';
    stopAgain?: true;
    admittedTargets?: readonly AdmittedWorkflowMachineTarget[];
}>) {
    const targets = params.admittedTargets ?? await readWorkflowRunMachineTargetsInTx(tx, params);
    if (targets.length === 0) return;
    afterTx(tx, () => {
        const cursor = params.cursor.resolveCursor();
        for (const target of targets) {
            if (params.run.state === 'queued' && !params.workflowControl) log({ event: 'workflow_run_phase', runId: params.run.id, phase: 'dispatch_publication',
                timestamp: new Date().toISOString(), machineId: target.machineId });
            emitAutomationRunUpdatedToMachineOnly({ accountId: target.custodianAccountId,
                machineId: target.machineId, run: params.run, cursor,
                ...requesterCustodyWake(params.run, params.accountId, target.custodianAccountId, target.pressedStart),
                ...(params.workflowControl ? { workflowControl: params.workflowControl } : {}),
                ...(params.stopAgain ? { stopAgain: params.stopAgain } : {}),
            });
        }
    });
}

/** Starts the computer of a queued Run if it is off, and tells it to claim the Run. */
export async function publishQueuedRunWakesInTx(tx: Tx, params: Readonly<{ accountId: string; run: WorkflowWakeRun; cursor: AccountChangePublication }>): Promise<void> {
    await publishManagedRunWakeInTx(tx, { accountId: params.accountId, runId: params.run.id, cursor: params.cursor });
    await publishWorkflowRunMachineWakeInTx(tx, params);
}

/** Runs that no longer work leave the computers their preset gave them, or kept for them, to the oldest Run that waits to go on there. */
export async function publishNextRunOfPresetComputerWakesInTx(tx: Tx, params: Readonly<{ accountId: string; runIds: readonly string[]; cursor: AccountChangePublication }>): Promise<void> {
    const runIds = [...params.runIds];
    const oldest = { orderBy: [{ dueAt: 'asc' }, { id: 'asc' }], take: 1,
        select: { id: true, automationId: true, triggerId: true, causeKind: true, scheduledAt: true, startedAt: true,
            finishedAt: true, updatedAt: true, claimedByMachineId: true, attempt: true } } satisfies Prisma.AutomationRunFindManyArgs;
    const computers = await tx.managedMachine.findMany({
        where: { OR: [{ admittedActionRequestId: { in: runIds } }, { birthRuns: { some: { id: { in: runIds } } } }] },
        select: { enrolledMachineId: true, birthRuns: { where: { accountId: params.accountId, state: 'queued' }, ...oldest } },
    });
    const machineIds = computers.flatMap(({ enrolledMachineId }) => enrolledMachineId ?? []);
    // One a person started there isn't bound to the computer.
    const byHand = machineIds.length === 0 ? [] : await tx.automationRun.findMany({ ...oldest, where: { accountId: params.accountId, state: 'queued',
        managedCreationId: null, assignments: { some: { machineId: { in: machineIds } } } } });
    for (const run of [...computers.flatMap(computer => computer.birthRuns), ...byHand]) {
        await publishQueuedRunWakesInTx(tx, { accountId: params.accountId, run: { ...run, state: 'queued' }, cursor: params.cursor });
    }
}

/** Reopen the ordinary worker claim after Account enrollment or its installed Machine's acknowledgement. */
export async function publishRetainedWorkflowRunReadinessWakesInTx(tx: Tx, params: Readonly<{
    accountId: string;
    cursor: { resolveCursor(): number };
    machine?: Readonly<{ machineId: string; installationId: string }>;
}>) {
    const id = workflowRunSqlIdentifier;
    const prefix = RETAINED_AUTOMATION_RUN_EXECUTION_INPUT_V2_JSON_PREFIX;
    const rows = await tx.$queryRaw<WorkflowWakeRow[]>(prismaRuntime.sql`
        WITH ranked AS (
            SELECT r.${id('id')}, r.${id('automationId')}, r.${id('triggerId')}, r.${id('causeKind')},
                r.${id('scheduledAt')}, r.${id('startedAt')}, r.${id('finishedAt')}, r.${id('updatedAt')},
                r.${id('claimedByMachineId')}, r.${id('attempt')}, a.${id('machineId')},
                ROW_NUMBER() OVER (PARTITION BY a.${id('machineId')} ORDER BY r.${id('dueAt')}, r.${id('id')}) AS ordinal
            FROM ${id('AutomationRun')} r
            JOIN ${id('AutomationRunAssignment')} a ON a.${id('runId')} = r.${id('id')}
            JOIN ${id('Machine')} m ON m.${id('id')} = a.${id('machineId')} AND m.${id('accountId')} = r.${id('accountId')}
            WHERE r.${id('accountId')} = ${params.accountId} AND r.${id('originKind')} = 'automation'
                AND r.${id('state')} = 'queued' AND r.${id('attempt')} = 0 AND r.${id('cloudJobKind')} IS NULL
                AND r.${id('workflowCustodyState')} IS NULL AND r.${id('workflowAcceptedSnapshotEnvelope')} IS NULL
                AND (r.${id('causeKind')} = 'manual' OR (r.${id('causeKind')} = 'trigger' AND r.${id('causeTriggerKind')} = 'schedule'))
                AND (r.${id('executionInputEnvelope')} IS NULL OR SUBSTR(r.${id('executionInputEnvelope')}, 1, LENGTH(${prefix})) = ${prefix})
                AND m.${id('installationId')} IS NOT NULL AND m.${id('revokedAt')} IS NULL AND m.${id('replacedByMachineId')} IS NULL
                AND (a.${id('admittedMachineInstallationId')} IS NULL OR a.${id('admittedMachineInstallationId')} = m.${id('installationId')})
                ${params.machine ? prismaRuntime.sql`AND a.${id('machineId')} = ${params.machine.machineId}
                    AND m.${id('installationId')} = ${params.machine.installationId}` : prismaRuntime.empty}
        ) SELECT * FROM ranked WHERE ordinal = 1`);
    for (const row of rows) {
        await publishWorkflowRunMachineWakeInTx(tx, {
            ...params,
            admittedTargets: [{ machineId: row.machineId, custodianAccountId: params.accountId }],
            run: projectQueuedWorkflowWakeRun(row),
        });
    }
}

/** Send one claim hint per frozen route after a rule frees capacity. The worker claim still selects the Run. */
export async function publishQueuedAutomationRuleMachineWakesInTx(tx: Tx, params: Readonly<{
    accountId: string;
    automationId: string;
    cursor: { resolveCursor(): number };
    capRaised?: boolean;
}>) {
    const id = workflowRunSqlIdentifier;
    type WakeRow = WorkflowWakeRow & Readonly<{
        accountId: string; installationId: string | null; admittedMachineInstallationId: string | null;
    }>;
    const rows = await tx.$queryRaw<WakeRow[]>(prismaRuntime.sql`
        WITH ${automationRunClaimExclusionsCte(params.accountId, params.automationId)}, ranked AS (
            SELECT r.${id('id')}, r.${id('automationId')}, r.${id('triggerId')}, r.${id('causeKind')},
                r.${id('scheduledAt')}, r.${id('startedAt')}, r.${id('finishedAt')}, r.${id('updatedAt')},
                r.${id('claimedByMachineId')}, r.${id('attempt')}, a.${id('machineId')}, a.${id('admittedMachineInstallationId')},
                m.${id('accountId')}, m.${id('installationId')},
                ROW_NUMBER() OVER (PARTITION BY a.${id('machineId')}, a.${id('admittedMachineInstallationId')},
                    CASE WHEN m.${id('accountId')} = r.${id('accountId')} THEN NULL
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
                    OR (e.kind = 'trigger' AND e.id = r.${id('triggerId')}) OR (e.kind = 'run' AND e.id = r.${id('id')}))
        ) SELECT * FROM ranked WHERE ordinal = 1`);
    const emittedRoutes = new Set<string>();
    for (const row of rows) {
        const target = workflowRunAdmittedMachineTarget(params.accountId, row, { ...row, id: row.machineId });
        if (!target) continue;
        const wake = requesterCustodyWake(row, params.accountId, target.custodianAccountId);
        const route = JSON.stringify([target.machineId, wake]);
        if (emittedRoutes.has(route)) continue;
        emittedRoutes.add(route);
        await publishWorkflowRunMachineWakeInTx(tx, {
            ...params, admittedTargets: [target], run: projectQueuedWorkflowWakeRun(row),
        });
    }
}

function workflowRunAdmittedMachineTarget(accountId: string, assignment: Readonly<{ admittedMachineInstallationId: string | null }>,
    machine: Readonly<{ id: string; accountId: string; installationId: string | null }> | undefined): CurrentWorkflowRunMachineTarget | null {
    if (!machine || (assignment.admittedMachineInstallationId === null
        ? machine.accountId !== accountId
        : machine.installationId !== assignment.admittedMachineInstallationId)) return null;
    return { machineId: machine.id, custodianAccountId: machine.accountId, installationId: machine.installationId };
}

export async function readWorkflowRunMachineTargetsInTx(tx: Tx, params: Readonly<{
    accountId: string; run: Readonly<{ id: string }>;
}>): Promise<CurrentWorkflowRunMachineTarget[]> {
    const id = workflowRunSqlIdentifier;
    type TargetRow = Readonly<{
        machineId: string;
        admittedMachineInstallationId: string | null;
        restrictedRunGrant: unknown;
        accountId: string;
        installationId: string | null;
    }>;
    const rows = await tx.$queryRaw<TargetRow[]>(prismaRuntime.sql`
        SELECT a.${id('machineId')}, a.${id('admittedMachineInstallationId')}, a.${id('restrictedRunGrant')},
            m.${id('accountId')}, m.${id('installationId')}
        FROM ${id('AutomationRunAssignment')} a
        JOIN ${id('Machine')} m ON m.${id('id')} = a.${id('machineId')}
        WHERE a.${id('runId')} = ${params.run.id}
          AND m.${id('revokedAt')} IS NULL
          AND m.${id('replacedByMachineId')} IS NULL`);
    const targets: CurrentWorkflowRunMachineTarget[] = [];
    for (const row of rows) {
        const target = workflowRunAdmittedMachineTarget(
            params.accountId,
            row,
            { id: row.machineId, accountId: row.accountId, installationId: row.installationId },
        );
        if (target) targets.push({ ...target, pressedStart: isPressedWorkflowRunAssignment(row.restrictedRunGrant) });
    }
    return targets;
}
