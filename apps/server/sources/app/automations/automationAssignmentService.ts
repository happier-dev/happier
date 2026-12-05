import { decodeMachineStoredContent, withMachineContentSelect } from '@/storage/sessionMachineStoredContent';
import { persistentMachineWhere } from "@/app/machines/machineSelection";
import { TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { beforeAccountChangePublication } from "@/app/changes/markAccountChanged";
import { db } from "@/storage/db";
import type { Prisma } from "@prisma/client";

import {
    projectAutomationRunState,
    isTerminalAutomationRunState,
    type AutomationAssignmentInput,
    type AutomationExecutionDispatchState,
    type AutomationRunState,
    type AutomationTriggerKind,
} from "./automationTypes";
import {
    AutomationValidationError,
    normalizeAutomationAssignments,
} from "./automationValidation";
import { classifyMachineAvailabilityState } from "@/app/machines/machineStateGuards";
import { parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { admitAutomationDeploymentAssignmentsInTx } from './automationDeploymentEnvironment';
import type { DeploymentAuthentication } from '@/app/deployments/deploymentAdmission';
import { readAutomationRunClaimEligibilityWhereInTx } from './automationRunClaimEligibility';
import { resolveAutomationRecipeFeaturePolicy, type AutomationRecipeFeaturePolicy } from './automationRecipeFeaturePolicy';
import { buildMachineAdmissionFactsSelect, resolveMachineAdmissionsFromFactsInTx } from '@/app/machines/machineAccess';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

type AutomationAssignmentWakeRun = Readonly<{
    triggerId: string | null;
    causeKind: "trigger" | "manual" | "conversation";
    causeTriggerKind: AutomationTriggerKind | null;
    state: AutomationRunState;
    dueAt: Date;
    leaseExpiresAt: Date | null;
    executionDispatchState: AutomationExecutionDispatchState | null;
    /** Omitted only by focused helper callers; persisted projections set it explicitly. */
    assignedToMachine?: boolean;
}>;

const automationAssignmentWakeRunSelect = {
    originKind: true,
    automationId: true,
    triggerId: true,
    causeKind: true,
    causeTriggerKind: true,
    state: true,
    dueAt: true,
    leaseExpiresAt: true,
    executionDispatchState: true,
} satisfies Prisma.AutomationRunSelect;

/**
 * The worker wake projection: exactly the scalar facts that decide a wake —
 * open-Run state and recipe version — with no unused trigger joins,
 * assignments, or trigger status state.
 */
function automationDaemonWakeAutomationSelect(
    machineId: string,
    claimEligibility: Prisma.AutomationRunWhereInput | null,
) {
    return {
        id: true, name: true, enabled: true,
        targetType: true, templateCiphertext: true, templateVersion: true,
        updatedAt: true,
        runs: {
            where: {
                ...(claimEligibility ?? { id: { in: [] } }),
                originKind: "automation",
                automationId: { not: null },
                causeKind: { not: null },
            },
            select: {
                ...automationAssignmentWakeRunSelect,
                assignments: {
                    where: { machineId },
                    select: { machineId: true },
                },
            },
        },
    } satisfies Prisma.AutomationSelect;
}

/**
 * Canonical durable worker wake projection. It is a minimum of only facts
 * that can make this assignment claimable without relying on a socket hint.
 */
export function resolveAutomationAssignmentNextClaimAt(params: Readonly<{
    schedules: ReadonlyArray<{ triggerId: string; nextRunAt: Date | null }>;
    runs: ReadonlyArray<AutomationAssignmentWakeRun>;
}>): Date | null {
    const candidates: Date[] = [];
    const openScheduleTriggerIds = new Set<string>();
    for (const run of params.runs) {
        const triggerId = run.triggerId;
        if (
            triggerId !== null
            && run.causeKind === "trigger"
            && run.causeTriggerKind === "schedule"
            && !isTerminalAutomationRunState(run.state)
        ) {
            openScheduleTriggerIds.add(triggerId);
        }
    }
    for (const schedule of params.schedules) {
        if (schedule.nextRunAt === null) continue;
        if (!openScheduleTriggerIds.has(schedule.triggerId)) candidates.push(schedule.nextRunAt);
    }
    for (const run of params.runs) {
        if (run.assignedToMachine === false || isTerminalAutomationRunState(run.state)) {
            continue;
        }
        // Run lifecycle owns wake authority. A queued retry uses its retry dueAt,
        // while a claimed/running Run must remain dormant until lease recovery,
        // regardless of stale dispatch metadata.
        if (run.state === "queued") {
            candidates.push(run.dueAt);
            continue;
        }
        if (
            (run.state === "claimed" || run.state === "running")
            && run.leaseExpiresAt !== null
        ) {
            // Reclaim follows workerLeaseContract (`leaseExpiresAt <= now`).
            candidates.push(run.leaseExpiresAt);
        }
    }
    if (candidates.length === 0) {
        return null;
    }
    return candidates.reduce((earliest, candidate) =>
        candidate.getTime() < earliest.getTime() ? candidate : earliest,
    );
}

async function assertMachineAssignmentsCanBeWritten(params: {
    tx: Tx;
    accountId: string;
    actorAccountId?: string;
    authentication?: DeploymentAuthentication;
    automationId: string;
    templateCiphertext: string;
    machineIds: string[];
    requestedEnabledByMachineId: ReadonlyMap<string, boolean>;
}): Promise<(tx: Tx) => Promise<void>> {
    const assignments = params.machineIds.map(machineId => ({ machineId,
        enabled: params.requestedEnabledByMachineId.get(machineId) ?? true }));
    const derived = await admitAutomationDeploymentAssignmentsInTx(params.tx, {
        accountId: params.accountId, actorAccountId: params.actorAccountId, authentication: params.authentication,
        automationId: params.automationId, assignments,
    });
    if (derived) return async tx => {
        await admitAutomationDeploymentAssignmentsInTx(tx, { accountId: params.accountId, actorAccountId: params.actorAccountId,
            authentication: params.authentication, automationId: params.automationId, assignments });
    };
    if (params.machineIds.length === 0) return async () => {};

    const recipe = parseAutomationStoredWorkflowDefinitionRecipeV2(params.templateCiphertext);
    const readMachines = (tx: Tx) => tx.machine.findMany({
        where: { ...(recipe.kind !== 'available' ? { accountId: params.accountId } : {}),
            id: { in: params.machineIds }, ...persistentMachineWhere },
        select: withMachineContentSelect(buildMachineAdmissionFactsSelect(params.accountId)),
    }).then(decodeMachineStoredContent);
    const rows = await readMachines(params.tx);
    const existingAssignments = await params.tx.automationAssignment.findMany({
        where: {
            automationId: params.automationId,
            machineId: { in: params.machineIds },
        },
        select: { machineId: true, enabled: true },
    });

    const existingByMachineId = new Map(
        existingAssignments.map((assignment) => [assignment.machineId, assignment] as const),
    );
    const assertAvailable = async (machines: typeof rows) => {
        const machinesById = new Map(machines.map((row) => [row.id, row] as const));
        const availableForAdmission: typeof rows = [];
        const availableMachineIds: string[] = [];
        if (recipe.kind === 'available') {
            for (const machineId of params.machineIds) {
                const machine = machinesById.get(machineId) ?? null;
                if (machine && classifyMachineAvailabilityState(machine) === "available") {
                    availableForAdmission.push(machine);
                    availableMachineIds.push(machineId);
                }
            }
        }
        const admissions = availableMachineIds.length > 0
            ? await resolveMachineAdmissionsFromFactsInTx(params.tx, availableForAdmission, {
                actorAccountId: params.accountId,
                machineIds: availableMachineIds,
                purpose: 'workflow',
            })
            : null;
        const unknown: string[] = [];
        const unavailable: string[] = [];
        for (const machineId of params.machineIds) {
            const machine = machinesById.get(machineId) ?? null;
            const availability = classifyMachineAvailabilityState(machine);
            if (availability === "available") {
                if (recipe.kind !== 'available') continue;
                if (admissions?.get(machineId)?.kind === 'admitted') continue;
                unknown.push(machineId);
                continue;
            }
            // Missing/permanently revoked authority keeps the public unknown
            // Machine refusal; reversible replacement remains distinct.
            if (availability !== "replaced") {
                unknown.push(machineId);
                continue;
            }
            // Preserve only a genuinely incumbent assignment. The terminal
            // recheck must not mistake this transaction's new rows for incumbents.
            const existing = existingByMachineId.get(machineId);
            if (machine?.accountId !== params.accountId || !existing || (!existing.enabled && params.requestedEnabledByMachineId.get(machineId) === true)) {
                unavailable.push(machineId);
            }
        }
        if (unknown.length > 0) throw new AutomationValidationError(`Unknown machine assignments: ${unknown.join(", ")}`);
        if (unavailable.length > 0) throw new AutomationValidationError(`Unavailable machine assignments: ${unavailable.join(", ")}`);
    };
    await assertAvailable(rows);
    return async () => {};
}

/**
 * Assignment-liveness invariant, shared by every definition writer. An enabled
 * ordinary Automation owns at least one enabled execution assignment: admission
 * freezes the current enabled-assignment set into the Run, so a Run admitted
 * with zero enabled assignments could never be claimed by any machine. A
 * disabled draft may own zero enabled assignments. Consent definitions instead
 * receive their Machine at invocation admission and own no assignments.
 *
 * Callers pass the exact assignment set their transaction is about to persist
 * (or the loaded persisted set). Canonical normalization prevents a repeated
 * machineId from fabricating a second assignment.
 */
export function assertAutomationAssignmentLiveness(params: Readonly<{
    enabled: boolean;
    assignments: ReadonlyArray<Readonly<{ machineId: string; enabled?: boolean }>>;
    observationOnly?: boolean;
    consentOnly?: boolean;
}>): void {
    if (params.observationOnly) {
        if (params.assignments.length > 0) throw new AutomationValidationError("Observation-only Automations have no execution assignments");
        return;
    }
    if (params.consentOnly) {
        if (params.assignments.length > 0) throw new AutomationValidationError("Consent definitions have no execution assignments");
        return;
    }
    if (!params.enabled) return;
    const normalized = normalizeAutomationAssignments(params.assignments) ?? [];
    const hasEnabledAssignment = normalized.some((assignment) => assignment.enabled ?? true);
    if (!hasEnabledAssignment) {
        throw new AutomationValidationError(
            "An enabled Automation requires at least one enabled execution assignment",
        );
    }
}

function automationAssignmentMatches(
    existing: Readonly<{ enabled: boolean; priority: number }>,
    requested: AutomationAssignmentInput,
): boolean {
    return existing.enabled === (requested.enabled ?? true)
        && existing.priority === (requested.priority ?? 0);
}

/** Compare the persisted set with canonical last-write-wins assignment inputs. */
export function automationAssignmentsMatch(
    existing: ReadonlyArray<Readonly<{ machineId: string; enabled: boolean; priority: number }>>,
    requested: ReadonlyArray<AutomationAssignmentInput> | undefined,
): boolean {
    const normalized = new Map((normalizeAutomationAssignments(requested) ?? [])
        .map(assignment => [assignment.machineId, assignment] as const));
    return existing.length === normalized.size && existing.every(assignment => {
        const expected = normalized.get(assignment.machineId);
        return expected !== undefined && automationAssignmentMatches(assignment, expected);
    });
}

/** Admit the requested set, then persist only its semantic row changes. */
export async function replaceAutomationAssignmentsTx(params: {
    tx: Tx;
    accountId: string;
    actorAccountId?: string;
    authentication?: DeploymentAuthentication;
    automationId: string;
    templateCiphertext: string;
    assignments: ReadonlyArray<AutomationAssignmentInput>;
}): Promise<{
    assignments: Array<{ machineId: string; enabled: boolean; priority: number; updatedAt: Date }>;
    changed: boolean;
}> {
    const normalizedAssignments = normalizeAutomationAssignments(params.assignments) ?? [];
    const recheckAdmission = await assertMachineAssignmentsCanBeWritten({
        tx: params.tx,
        accountId: params.accountId,
        actorAccountId: params.actorAccountId,
        authentication: params.authentication,
        automationId: params.automationId,
        templateCiphertext: params.templateCiphertext,
        machineIds: normalizedAssignments.map((item) => item.machineId),
        requestedEnabledByMachineId: new Map(normalizedAssignments.map((item) => [
            item.machineId,
            item.enabled ?? true,
        ])),
    });
    if (normalizedAssignments.length > 0) {
        beforeAccountChangePublication(params.tx, [params.accountId], async tx => {
            try { await recheckAdmission(tx); }
            catch (error) {
                if (error instanceof AutomationValidationError) {
                    throw new TransactionReplayRequiredError("automation-assignment-admission-changed");
                }
                throw error;
            }
        });
    }

    const readAssignments = () => params.tx.automationAssignment.findMany({
        where: { automationId: params.automationId },
        select: {
            machineId: true,
            enabled: true,
            priority: true,
            updatedAt: true,
        },
        orderBy: [{ priority: "desc" }, { machineId: "asc" }],
    });
    const existing = await readAssignments();
    if (automationAssignmentsMatch(existing, normalizedAssignments)) {
        return { assignments: existing, changed: false };
    }

    const requestedByMachineId = new Map(normalizedAssignments.map(assignment => [assignment.machineId, assignment] as const));
    const existingByMachineId = new Map(existing.map(assignment => [assignment.machineId, assignment] as const));
    const removedMachineIds = existing.filter(assignment => !requestedByMachineId.has(assignment.machineId))
        .map(assignment => assignment.machineId);
    if (removedMachineIds.length > 0) {
        await params.tx.automationAssignment.deleteMany({
            where: { automationId: params.automationId, machineId: { in: removedMachineIds } },
        });
    }
    const added = normalizedAssignments.filter(assignment => !existingByMachineId.has(assignment.machineId));
    if (added.length > 0) {
        await params.tx.automationAssignment.createMany({
            data: added.map(assignment => ({ automationId: params.automationId, machineId: assignment.machineId,
                enabled: assignment.enabled ?? true, priority: assignment.priority ?? 0 })),
        });
    }
    const updatesByPayload = new Map<string, { enabled: boolean; priority: number; machineIds: string[] }>();
    for (const assignment of normalizedAssignments) {
        const previous = existingByMachineId.get(assignment.machineId);
        if (!previous || automationAssignmentMatches(previous, assignment)) continue;
        const enabled = assignment.enabled ?? true;
        const priority = assignment.priority ?? 0;
        const key = `${enabled ? 1 : 0}:${priority}`;
        const group = updatesByPayload.get(key);
        if (group) group.machineIds.push(assignment.machineId);
        else updatesByPayload.set(key, { enabled, priority, machineIds: [assignment.machineId] });
    }
    for (const group of updatesByPayload.values()) {
        for (const ids of portableQueryChunks({ values: group.machineIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            await params.tx.automationAssignment.updateMany({
                where: { automationId: params.automationId, machineId: { in: [...ids] } },
                data: { enabled: group.enabled, priority: group.priority },
            });
        }
    }
    return { assignments: await readAssignments(), changed: true };
}

export async function listDaemonAssignments(params: {
    accountId: string;
    machineId: string;
    automationIds?: readonly string[];
    expectedTriggerKind?: AutomationTriggerKind;
    scope?: 'session_scoped' | 'workflow' | 'execution';
    recipeFeaturePolicy?: AutomationRecipeFeaturePolicy;

}) {
    const recipeFeaturePolicy = params.recipeFeaturePolicy ?? await resolveAutomationRecipeFeaturePolicy();
    const { automationIds } = params;
    const automationId = automationIds === undefined ? undefined : { in: [...automationIds] };
    const claimEligibility = await readAutomationRunClaimEligibilityWhereInTx(db, {
        ...params, automationId: automationIds, recipeFeaturePolicy,
    });
    const [rows, admittedRunAssignments] = await Promise.all([
        db.automationAssignment.findMany({
            where: {
                machineId: params.machineId,
                ...(automationId === undefined ? {} : { automationId }),
                enabled: true,
                automation: {
                    accountId: params.accountId,
                    enabled: true,
                    deletedAt: null,
                },
            },
            select: {
                id: true,
                machineId: true,
                enabled: true,
                priority: true,
                updatedAt: true,
                automation: {
                    select: automationDaemonWakeAutomationSelect(params.machineId, claimEligibility),
                },
            },
            orderBy: [{ priority: "desc" }, { updatedAt: "desc" }],
        }),
        db.automationRunAssignment.findMany({
            where: {
                machineId: params.machineId,
                run: {
                    ...(claimEligibility ?? { id: { in: [] } }),
                    originKind: "automation",
                    automationId: automationId ?? { not: null },
                    causeKind: { not: null },
                    accountId: params.accountId,
                },
            },
            select: {
                machineId: true,
                priority: true,
                run: {
                    select: {
                        ...automationAssignmentWakeRunSelect,
                        id: true,
                        automationId: true,
                        updatedAt: true,
                    },
                },
            },
            orderBy: [{ priority: "desc" }, { runId: "asc" }],
        }),
    ]);

    const activeAssignments = rows
        .map((row) => {
            const runs: AutomationAssignmentWakeRun[] = row.automation.runs.map((run) => {
                const state = projectAutomationRunState(run.state);
                if (run.causeKind === null || state === null) {
                    throw new Error("Stored Automation assignment Run has invalid origin correspondence");
                }
                return {
                    ...run,
                    state,
                    causeKind: run.causeKind,
                    assignedToMachine: run.assignments.length > 0,
                };
            });
            return {
                ...row,
                automation: { ...row.automation, runs },
                nextClaimAt: resolveAutomationAssignmentNextClaimAt({
                    // Schedule cursors belong to server admission. Only its
                    // admitted Run (and queued push) can wake a CLI claim.
                    schedules: [],
                    runs,
                }),
            };
        });

    const activeDefinitionIds = new Set(activeAssignments.map((row) => row.automation.id));
    const frozenByAutomationId = new Map<string, typeof admittedRunAssignments>();
    for (const assignment of admittedRunAssignments) {
        if (
            assignment.run.automationId === null
            || assignment.run.causeKind === null
            || projectAutomationRunState(assignment.run.state) === null
        ) {
            throw new Error("Stored Automation assignment Run has invalid origin correspondence");
        }
        if (activeDefinitionIds.has(assignment.run.automationId)) continue;
        const group = frozenByAutomationId.get(assignment.run.automationId);
        if (group) group.push(assignment);
        else frozenByAutomationId.set(assignment.run.automationId, [assignment]);
    }

    // Frozen Run assignments survive definition disable/delete/reassignment.
    // Fetch each remaining Automation wake projection exactly once; nesting
    // that Automation's complete open-Run set under every assigned Run is
    // O(N²).
    const frozenAutomations = frozenByAutomationId.size === 0
        ? []
        : await db.automation.findMany({
            where: {
                id: { in: [...frozenByAutomationId.keys()] },
                accountId: params.accountId,
            },
            select: {
                id: true, name: true, enabled: true,
                targetType: true, templateCiphertext: true, templateVersion: true,
                updatedAt: true,
            },
        });
    const admittedRunWakes: Array<(typeof activeAssignments)[number]> = [];
    for (const automation of frozenAutomations) {
        const assignments = frozenByAutomationId.get(automation.id) ?? [];
        if (assignments.length === 0) continue;
        const representative = assignments.reduce((best, candidate) => (
            candidate.priority > best.priority
            || (candidate.priority === best.priority
                && candidate.run.updatedAt.getTime() > best.run.updatedAt.getTime())
                ? candidate
                : best
        ));
        const runs: AutomationAssignmentWakeRun[] = assignments.map((assignment) => {
            const state = projectAutomationRunState(assignment.run.state);
            if (assignment.run.causeKind === null || state === null) {
                throw new Error("Stored Automation assignment Run has invalid origin correspondence");
            }
            return {
                ...assignment.run,
                state,
                causeKind: assignment.run.causeKind,
                assignedToMachine: true,
            };
        });
        admittedRunWakes.push({
            id: representative.run.id,
            machineId: representative.machineId,
            enabled: true,
            priority: representative.priority,
            updatedAt: representative.run.updatedAt,
            automation: { ...automation, runs },
            nextClaimAt: resolveAutomationAssignmentNextClaimAt({ schedules: [], runs }),
        });
    }

    const assignments = [...activeAssignments, ...admittedRunWakes].sort((left, right) => (
        right.priority - left.priority
        || right.updatedAt.getTime() - left.updatedAt.getTime()
        || left.id.localeCompare(right.id)
    ));
    return assignments.map((assignment) => ({
        ...assignment,
        executionRecipeVersion: parseAutomationStoredWorkflowDefinitionRecipeV2(assignment.automation.templateCiphertext).kind === "available"
            ? 2 as const : null,
    }));
}
