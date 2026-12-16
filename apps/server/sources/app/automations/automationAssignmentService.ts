import { decodeMachineStoredContent, withMachineContentSelect } from '@/storage/sessionMachineStoredContent';
import { persistentMachineWhere } from "@/app/machines/machineSelection";
import { afterTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { beforeAccountChangePublication, markAccountProjectionChanges } from "@/app/changes/markAccountChanged";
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
import { MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { admitAutomationDeploymentAssignmentsInTx } from './automationDeploymentEnvironment';
import type { DeploymentAuthentication } from '@/app/deployments/deploymentAdmission';
import { readAutomationRunClaimEligibilityWhereInTx } from './automationRunClaimEligibility';
import { resolveAutomationRecipeFeaturePolicy, type AutomationRecipeFeaturePolicy } from './automationRecipeFeaturePolicy';
import { buildMachineAdmissionFactsSelect, resolveMachineAdmissionsFromFactsInTx } from '@/app/machines/machineAccess';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { runnableAutomationScheduleWhere } from './automationSchedulingService';
import { listAccountEnvironmentControllersInTx } from '@/app/deployments/deploymentAdmission';
import { emitAutomationAssignmentUpdated, publishAutomationAssignmentResidencyChangesInTx, readAutomationAssignmentResidencyChangesInTx, type AutomationAssignmentResidencyTarget } from './automationChangePublisher';
import { listAssignedAutomationSourceMachinesForAccount, listAssignedAutomationSourceOwnerIds } from './automationEventStoredDefinitionService';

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

const automationDaemonWakeAutomationScalarSelect = {
    id: true,
    name: true,
    enabled: true,
    targetType: true,
    templateCiphertext: true,
    templateVersion: true,
    updatedAt: true,
} satisfies Prisma.AutomationSelect;

/**
 * Shallow discriminator for `executionRecipeVersion: 2 | null` on worker
 * assignment projections. Preserves V2 plain/encrypted envelope and UTF-8
 * byte-limit semantics without full Zod schema validation or canonical JSON
 * re-serialization per daemon poll.
 */
export function readAutomationExecutionRecipeVersion(templateCiphertext: unknown): 2 | null {
    if (typeof templateCiphertext !== "string" || templateCiphertext.length === 0) return null;
    if (
        templateCiphertext.length * 3 > MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES
        && Buffer.byteLength(templateCiphertext, "utf8") > MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES
    ) {
        return null;
    }
    if (!templateCiphertext.includes('"v"') || !templateCiphertext.includes('"workflow"')) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(templateCiphertext);
    } catch {
        return null;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (
        record.v !== 2
        || typeof record.templateVersion !== "number"
        || !Number.isInteger(record.templateVersion)
        || record.templateVersion < 0
        || record.triggerEvidence !== null
    ) {
        return null;
    }
    const workflow = record.workflow;
    if (workflow === null || typeof workflow !== "object" || Array.isArray(workflow)) return null;
    const envelope = workflow as Record<string, unknown>;
    if (envelope.t === "plain") {
        return envelope.v !== null && typeof envelope.v === "object" && !Array.isArray(envelope.v)
            ? 2
            : null;
    }
    if (envelope.t === "encrypted") {
        return typeof envelope.c === "string" && envelope.c.length > 0 ? 2 : null;
    }
    return null;
}

function earlierDate(left: Date | null, right: Date | null): Date | null {
    if (left === null) return right;
    if (right === null) return left;
    return left.getTime() < right.getTime() ? left : right;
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
    hasPresetTarget?: boolean;
}>): void {
    if (params.observationOnly) {
        if (params.assignments.length > 0) throw new AutomationValidationError("Observation-only Automations have no execution assignments");
        return;
    }
    if (params.consentOnly) {
        if (params.assignments.length > 0) throw new AutomationValidationError("Consent definitions have no execution assignments");
        return;
    }
    if (!params.enabled || params.hasPresetTarget) return;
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

/** Only owners with current access can make this Machine resident through an assignment. */
export async function hasAdmittedAdditionalAutomationAssignmentInTx(
    tx: Tx,
    target: Readonly<{ machineId: string; machineInstallationId: string; installedAccountId: string }>,
): Promise<boolean> {
    const { machineId, installedAccountId } = target;
    const [watcherOwners, schedules] = await Promise.all([
        listAssignedAutomationSourceOwnerIds(tx, target),
        tx.automationAssignment.findMany({
            where: { machineId, enabled: true, automation: {
                accountId: { not: installedAccountId }, enabled: true, deletedAt: null,
                triggers: { some: runnableAutomationScheduleWhere },
            } },
            select: { automation: { select: { accountId: true } } },
        }),
    ]);
    const owners = new Set([...watcherOwners, ...schedules.map(({ automation }) => automation.accountId)]);
    for (const actorAccountId of owners) {
        const rows = await tx.machine.findMany({
            where: { id: machineId, ...persistentMachineWhere },
            select: withMachineContentSelect(buildMachineAdmissionFactsSelect(actorAccountId)),
        }).then(decodeMachineStoredContent);
        const admitted = await resolveMachineAdmissionsFromFactsInTx(tx, rows, {
            actorAccountId, machineIds: [machineId], purpose: 'workflow',
        });
        if (admitted.get(machineId)?.kind === 'admitted') return true;
    }
    return false;
}

/** Read only the installed-worker publication audience for an Account's retained assignments. */
export async function readAccountAssignmentResidencyChangesInTx(tx: Tx, accountId: string,
    options: Readonly<{ environmentControllerIds?: readonly string[] }> = {},
) {
    const [watcherMachineIds, schedules, environmentControllers] = await Promise.all([
        listAssignedAutomationSourceMachinesForAccount(tx, accountId),
        tx.automationAssignment.findMany({
            where: { enabled: true, automation: {
                accountId, enabled: true, deletedAt: null, triggers: { some: runnableAutomationScheduleWhere },
            } },
            select: { machineId: true },
            distinct: ["machineId"],
        }),
        options.environmentControllerIds ?? listAccountEnvironmentControllersInTx(tx, accountId),
    ]);
    return readAutomationAssignmentResidencyChangesInTx(
        tx,
        [...watcherMachineIds, ...schedules.map(schedule => schedule.machineId), ...environmentControllers]
            .map(machineId => ({ machineId, excludingAccountId: accountId })),
    );
}

/** Only the final remaining schedule changes this Automation's Machine residency. */
export async function publishSpentScheduleAssignmentChangesInTx(
    tx: Tx,
    automationIds: ReadonlySet<string>,
    updatedAt: Date,
): Promise<void> {
    const chunks = portableQueryChunks({ values: [...automationIds], bindingsPerValue: 1, fixedBindings: 9 });
    const batches = await Promise.all(chunks.map(ids => tx.automation.findMany({
        where: { id: { in: [...ids] }, enabled: true, deletedAt: null,
            triggers: { none: runnableAutomationScheduleWhere }, assignments: { some: { enabled: true } } },
        select: { id: true, accountId: true, assignments: { where: { enabled: true }, select: { machineId: true } } },
    })));
    const spent = new Map(batches.flat().map(automation => [automation.id, automation]));
    if (spent.size === 0) return;

    const sortedIds = [...spent.keys()].sort();
    const cursors = await markAccountProjectionChanges(tx, "automation", new Map(
        sortedIds.map(id => [id, [spent.get(id)!.accountId]]),
    ));
    afterTx(tx, () => {
        sortedIds.forEach((automationId, index) => {
            const { accountId, assignments } = spent.get(automationId)!;
            const cursor = cursors[index]!.resolveCursor();
            for (const { machineId } of assignments) {
                emitAutomationAssignmentUpdated({ accountId, machineId, automationId, enabled: true, cursor, updatedAt });
            }
        });
    });
    await publishAutomationAssignmentResidencyChangesInTx(tx, [...spent.values()].flatMap(({ accountId, assignments }) =>
        assignments.map(({ machineId }) => ({ machineId, excludingAccountId: accountId })),
    ));
}

export async function listDaemonAssignments(params: {
    accountId: string;
    machineId: string;
    automationId?: string;
    expectedTriggerKind?: AutomationTriggerKind;
    scope?: 'session_scoped' | 'workflow' | 'execution';
    recipeFeaturePolicy?: AutomationRecipeFeaturePolicy;
    includeAssignmentResidency?: boolean;
}) {
    const recipeFeaturePolicy = params.recipeFeaturePolicy ?? await resolveAutomationRecipeFeaturePolicy();
    const claimEligibility = await readAutomationRunClaimEligibilityWhereInTx(db, { ...params, recipeFeaturePolicy });
    const baseEligibleRunWhere: Prisma.AutomationRunWhereInput | null = claimEligibility === null
        ? null
        : {
            ...claimEligibility,
            originKind: "automation",
            automationId: params.automationId ?? { not: null },
            causeKind: { not: null },
            accountId: params.accountId,
            assignments: { some: { machineId: params.machineId } },
        };

    const [rows, queuedRunAggregates, leasedRunAggregates] = await Promise.all([
        db.automationAssignment.findMany({
            where: {
                machineId: params.machineId,
                ...(params.automationId === undefined ? {} : { automationId: params.automationId }),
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
                    select: { ...automationDaemonWakeAutomationScalarSelect,
                        ...(params.includeAssignmentResidency ? { triggers: { where: runnableAutomationScheduleWhere,
                            take: 1, select: { id: true } } } : {}) },
                },
            },
            orderBy: [{ priority: "desc" }, { updatedAt: "desc" }],
        }),
        baseEligibleRunWhere === null
            ? Promise.resolve([])
            : db.automationRun.groupBy({
                by: ["automationId"],
                where: {
                    AND: [
                        baseEligibleRunWhere,
                        { state: "queued" },
                    ],
                },
                _min: { dueAt: true },
            }),
        baseEligibleRunWhere === null
            ? Promise.resolve([])
            : db.automationRun.groupBy({
                by: ["automationId"],
                where: {
                    AND: [
                        baseEligibleRunWhere,
                        { state: { in: ["claimed", "running"] }, leaseExpiresAt: { not: null } },
                    ],
                },
                _min: { leaseExpiresAt: true },
            }),
    ]);

    const nextClaimAtByAutomationId = new Map<string, Date | null>();
    const eligibleRunAutomationIds = new Set<string>();
    for (const group of queuedRunAggregates) {
        if (group.automationId === null) continue;
        eligibleRunAutomationIds.add(group.automationId);
        nextClaimAtByAutomationId.set(
            group.automationId,
            earlierDate(nextClaimAtByAutomationId.get(group.automationId) ?? null, group._min.dueAt ?? null),
        );
    }
    for (const group of leasedRunAggregates) {
        if (group.automationId === null) continue;
        eligibleRunAutomationIds.add(group.automationId);
        nextClaimAtByAutomationId.set(
            group.automationId,
            earlierDate(nextClaimAtByAutomationId.get(group.automationId) ?? null, group._min.leaseExpiresAt ?? null),
        );
    }

    const activeAssignments = rows.map((row) => {
        const { triggers, ...automation } = row.automation;
        return { ...row, automation, nextClaimAt: nextClaimAtByAutomationId.get(automation.id) ?? null,
            keepsMachineInUse: params.includeAssignmentResidency ? (triggers?.length ?? 0) > 0 : undefined };
    });

    const activeDefinitionIds = new Set(activeAssignments.map((row) => row.automation.id));
    const frozenAutomationIds = [...eligibleRunAutomationIds].filter((id) => !activeDefinitionIds.has(id));

    // Frozen Run assignments survive definition disable/delete/reassignment.
    // Fetch each remaining Automation scalar projection once plus a single
    // representative run assignment per frozen Automation (never O(runs)).
    const frozenAutomations = frozenAutomationIds.length === 0
        ? []
        : (await Promise.all(
            portableQueryChunks({ values: frozenAutomationIds, bindingsPerValue: 1, fixedBindings: 1 }).map((ids) =>
                db.automation.findMany({
                    where: {
                        id: { in: [...ids] },
                        accountId: params.accountId,
                    },
                    select: automationDaemonWakeAutomationScalarSelect,
                }),
            ),
        )).flat();

    const frozenRepresentatives = frozenAutomations.length === 0 || baseEligibleRunWhere === null
        ? []
        : await Promise.all(frozenAutomations.map(async (automation) => ({
            automation,
            representative: await db.automationRunAssignment.findFirst({
                where: {
                    machineId: params.machineId,
                    run: {
                        AND: [
                            baseEligibleRunWhere,
                            { automationId: automation.id },
                        ],
                    },
                },
                select: {
                    machineId: true,
                    priority: true,
                    run: {
                        select: {
                            id: true,
                            automationId: true,
                            updatedAt: true,
                        },
                    },
                },
                orderBy: [{ priority: "desc" }, { run: { updatedAt: "desc" } }, { runId: "asc" }],
            }),
        })));

    const admittedRunWakes: Array<(typeof activeAssignments)[number]> = [];
    for (const { automation, representative } of frozenRepresentatives) {
        if (!representative) continue;
        admittedRunWakes.push({
            id: representative.run.id,
            machineId: representative.machineId,
            enabled: true,
            priority: representative.priority,
            updatedAt: representative.run.updatedAt,
            automation,
            nextClaimAt: nextClaimAtByAutomationId.get(automation.id) ?? null,
            keepsMachineInUse: params.includeAssignmentResidency ? false : undefined,
        });
    }

    const assignments = [...activeAssignments, ...admittedRunWakes].sort((left, right) => (
        right.priority - left.priority
        || right.updatedAt.getTime() - left.updatedAt.getTime()
        || left.id.localeCompare(right.id)
    ));

    const recipeVersionByAutomationId = new Map<string, 2 | null>();
    const scheduleCandidateAutomationIds: string[] = [];
    for (const assignment of assignments) {
        const automationId = assignment.automation.id;
        if (!recipeVersionByAutomationId.has(automationId)) {
            const version = readAutomationExecutionRecipeVersion(assignment.automation.templateCiphertext);
            recipeVersionByAutomationId.set(automationId, version);
            if (assignment.automation.enabled && version === 2) {
                scheduleCandidateAutomationIds.push(automationId);
            }
        }
    }

    const scheduleTriggerAutomationIds = new Set<string>();
    if (scheduleCandidateAutomationIds.length > 0) {
        const triggerRows = (await Promise.all(
            portableQueryChunks({ values: scheduleCandidateAutomationIds, bindingsPerValue: 1, fixedBindings: 3 }).map((ids) =>
                db.automationTrigger.findMany({
                    where: {
                        automationId: { in: [...ids] },
                        kind: "schedule",
                        enabled: true,
                        deletedAt: null,
                    },
                    select: { automationId: true },
                    distinct: ["automationId"],
                }),
            ),
        )).flat();
        for (const trigger of triggerRows) {
            scheduleTriggerAutomationIds.add(trigger.automationId);
        }
    }

    return assignments.map((assignment) => {
        const executionRecipeVersion = recipeVersionByAutomationId.get(assignment.automation.id) ?? null;
        return {
            ...assignment,
            executionRecipeVersion,
            hasBackupFreshnessTrigger: assignment.automation.enabled
                && executionRecipeVersion === 2
                && scheduleTriggerAutomationIds.has(assignment.automation.id),
        };
    });
}
