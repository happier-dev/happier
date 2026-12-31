import { createHash } from 'node:crypto';
import {
    AutomationCloudDeploymentVersionEffectTargetSchema,
    DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND,
    type AutomationCloudDeploymentVersionEffectTarget,
} from '@happier-dev/protocol/automations/automationApiV3';

import {
    DeploymentVersionCountedCloseRefusalV1Schema,
    DeploymentVersionHostedCountedPlanV1Schema,
    DeploymentVersionStoredStepsV1Schema,
    type DeploymentVersionReadableItemV1,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import type { VersionComparisonInputV1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { lockDeploymentEnvironmentsInTx } from '@/app/deployments/deploymentEnvironmentService';
import { prismaRuntime } from '@/storage/prisma';
import { afterTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { emitAutomationScheduleWake } from './automationScheduleWake';

type Address = Pick<AutomationCloudDeploymentVersionEffectTarget, 'environmentId' | 'key' | 'allocationRevision'>;
type EffectAddress<Kind extends AutomationCloudDeploymentVersionEffectTarget['intent']['kind']> =
    Readonly<AutomationCloudDeploymentVersionEffectTarget & {
        requesterAccountId: string;
        intent: Extract<AutomationCloudDeploymentVersionEffectTarget['intent'], { kind: Kind }>;
    }>;
export type HostedDeploymentVersionCloseAddress = EffectAddress<'close'>;
export type HostedDeploymentVersionStepAddress = EffectAddress<'step'>;
type ClosePlan = Pick<AutomationCloudDeploymentVersionEffectTarget, 'environmentId' | 'key' | 'expectedRevision'>
    & Omit<HostedDeploymentVersionCloseAddress['intent'], 'kind'>;

function closeAutomationId({ environmentId, key, allocationRevision }: Address, kind?: 'step'): string {
    return createHash('sha256').update(JSON.stringify([
        DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND, environmentId, key, allocationRevision, ...(kind ? [kind] : []),
    ])).digest('hex');
}

const morningTriggerSuffix = '_morning';
const morningTriggerId = (address: Address) => closeAutomationId(address) + morningTriggerSuffix;

export function readHostedDeploymentVersionOccurrenceKind(target: AutomationCloudDeploymentVersionEffectTarget,
    triggerId: string, scheduledFor: number): 'morning' | 'close' | 'step' | null {
    if (target.intent.kind === 'step') return triggerId === closeAutomationId(target, 'step')
        && scheduledFor === target.intent.lookAtMs ? 'step' : null;
    if (triggerId === morningTriggerId(target)) return scheduledFor < target.intent.resultOnMs ? 'morning' : null;
    return scheduledFor === target.intent.resultOnMs ? 'close' : null;
}

export async function hasHostedDeploymentVersionOccurrenceInTx(tx: Tx, address: Address): Promise<boolean> {
    return await tx.automation.findFirst({
        where: { id: closeAutomationId(address), enabled: true, deletedAt: null }, select: { id: true },
    }) !== null;
}

/** Only an opted-in, active round has a morning occurrence. A finished check can arm the next morning. */
export async function setHostedDeploymentVersionMorningInTx(tx: Tx, address: Address,
    { enrollmentStartsAt, evidenceEndsAt: resultOnMs }: Pick<VersionComparisonInputV1, 'enrollmentStartsAt' | 'evidenceEndsAt'>,
    nowMs: number, requested: boolean): Promise<void> {
    const id = morningTriggerId(address);
    const morning = new Date(Math.max(nowMs, enrollmentStartsAt));
    morning.setUTCHours(8, 0, 0, 0);
    if (morning.getTime() <= nowMs || morning.getTime() < enrollmentStartsAt) morning.setUTCDate(morning.getUTCDate() + 1);
    const waiting = await tx.automationTrigger.findUnique({ where: { id }, select: { nextRunAt: true } });
    const next = waiting?.nextRunAt?.getTime();
    if (requested && next !== undefined && next >= enrollmentStartsAt && next < resultOnMs) return;
    if (!requested || morning.getTime() >= resultOnMs) {
        const { count } = await tx.automationTrigger.updateMany({
            where: { id, nextRunAt: { not: null } },
            data: { enabled: false, nextRunAt: null, revision: { increment: 1 } },
        });
        if (count) afterTx(tx, emitAutomationScheduleWake);
        return;
    }
    if (!await hasHostedDeploymentVersionOccurrenceInTx(tx, address)) return;
    const automationId = closeAutomationId(address);
    const schedule = { enabled: true, scheduledAt: morning, nextRunAt: morning, remainingOccurrences: 1 };
    await tx.automationTrigger.upsert({
        where: { id },
        create: { id, automationId, kind: 'schedule', scheduleKind: 'once', ...schedule },
        update: { ...schedule, revision: { increment: 1 } },
    });
    afterTx(tx, emitAutomationScheduleWake);
}

type CloseProjection = Pick<DeploymentVersionReadableItemV1, 'countedClosePending' | 'countedCloseUnavailable' | 'countedCloseRefusal'>;

export async function readHostedVersionClosesInTx(tx: Tx,
    addresses: readonly (Address & { id: string; hasPlan: boolean })[]): Promise<ReadonlyMap<string, CloseProjection>> {
    const byAutomation = new Map(addresses.map(address => [closeAutomationId(address), address]));
    const projections = new Map<string, CloseProjection>();
    for (const { id, hasPlan } of addresses) {
        if (hasPlan) projections.set(id, { countedCloseUnavailable: true });
    }
    for (const ids of portableQueryChunks({ values: [...byAutomation.keys()], bindingsPerValue: 1 })) {
        const occurrences = await tx.automation.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, runs: { where: { triggerId: { not: { endsWith: morningTriggerSuffix } } },
                orderBy: { createdAt: 'desc' }, take: 1, select: { state: true, errorCode: true } } },
        });
        for (const occurrence of occurrences) {
            const address = byAutomation.get(occurrence.id);
            if (!address) continue;
            const { id, hasPlan } = address;
            if (!hasPlan) {
                projections.set(id, { countedCloseUnavailable: true, countedCloseRefusal: 'analytics_store_unavailable' });
                continue;
            }
            const run = occurrence.runs[0];
            const pending = !run || run.state === 'queued' || run.state === 'claimed' || run.state === 'running';
            const refusal = DeploymentVersionCountedCloseRefusalV1Schema.safeParse(run?.errorCode);
            projections.set(id, {
                ...(pending ? { countedClosePending: true } : { countedCloseUnavailable: true }),
                ...(refusal.success ? { countedCloseRefusal: refusal.data } : {}),
            });
        }
    }
    return projections;
}

export function hasHostedVersionComparisonFilter({ goal, furtherGoals, limits }:
    Partial<Pick<VersionComparisonInputV1, 'goal' | 'furtherGoals' | 'limits'>>): boolean {
    return Boolean(goal?.step?.propertyFilter || furtherGoals?.some(measure => measure.step?.propertyFilter)
        || limits?.some(({ measure }) => measure.step?.propertyFilter));
}

/** Withdraw authored query operands under the same Account fence as the mode change. */
export async function withdrawAccountFilteredVersionClosesInTx(tx: Tx, accountId: string): Promise<void> {
    const withPlan = { OR: [
        { countedPlan: { not: prismaRuntime.DbNull } }, { steps: { not: prismaRuntime.DbNull } },
    ] };
    const [owned, occurrences] = await Promise.all([
        tx.deploymentEnvironment.findMany({
            where: { projectSource: { owner: { equals: { kind: 'account', accountId } } }, versions: { some: withPlan } },
            select: { id: true },
        }),
        tx.automation.findMany({
            where: { accountId, cloudJobKind: DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND },
            select: { id: true, cloudGrowthTarget: true },
        }),
    ]);
    const ownedIds = new Set(owned.map(({ id }) => id));
    const requestedIds = new Set<string>();
    const environmentIds = new Set(ownedIds);
    for (const occurrence of occurrences) {
        const target = AutomationCloudDeploymentVersionEffectTargetSchema.parse(occurrence.cloudGrowthTarget);
        environmentIds.add(target.environmentId);
        requestedIds.add(occurrence.id);
    }
    await lockDeploymentEnvironmentsInTx(tx, [...environmentIds]);
    for (const ids of portableQueryChunks({ values: [...environmentIds], bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.deploymentVersion.findMany({
            where: { environmentId: { in: [...ids] }, ...withPlan },
            select: { id: true, environmentId: true, key: true, countedPlan: true, steps: true },
        });
        for (const { id, environmentId, key, countedPlan, steps: storedSteps } of rows) {
            const steps = storedSteps === null ? undefined : DeploymentVersionStoredStepsV1Schema.parse(storedSteps);
            if (steps && hasHostedVersionComparisonFilter({ limits: steps.guards ?? [] })) {
                const look = steps.look;
                const address = look && { environmentId, key, allocationRevision: look.publishedRevision };
                if (ownedIds.has(environmentId) || steps.requesterAccountId === accountId
                    || (address && requestedIds.has(closeAutomationId(address, 'step')))) {
                    await tx.deploymentVersion.update({ where: { id }, data: { steps: prismaRuntime.DbNull } });
                    if (address) await cancelHostedDeploymentVersionCloseInTx(tx, address, 'step');
                }
            }
            if (countedPlan === null) continue;
            const { comparison } = DeploymentVersionHostedCountedPlanV1Schema.parse(countedPlan);
            const address = { environmentId, key, allocationRevision: comparison.allocationRevision };
            if ((!ownedIds.has(environmentId) && !requestedIds.has(closeAutomationId(address)))
                || !hasHostedVersionComparisonFilter(comparison)) continue;
            await tx.deploymentVersion.update({ where: { id }, data: { countedPlan: prismaRuntime.DbNull } });
            await cancelHostedDeploymentVersionCloseInTx(tx, address);
        }
    }
}

function closeTarget(input: Readonly<ClosePlan & { allocationRevision: number }>): AutomationCloudDeploymentVersionEffectTarget {
    const { environmentId, key, allocationRevision, expectedRevision, newVisitorsUntilMs, resultOnMs } = input;
    return {
        jobKind: DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND, environmentId, key, allocationRevision, expectedRevision,
        intent: { kind: 'close', newVisitorsUntilMs, resultOnMs },
    };
}

/** Called inside the admitted Start transaction. The first date is answered by the version record. */
export async function scheduleHostedDeploymentVersionCloseInTx(
    tx: Tx,
    input: Readonly<ClosePlan & { requesterAccountId: string }>,
): Promise<void> {
    const target = closeTarget({ ...input, allocationRevision: input.expectedRevision });
    const due = new Date(input.resultOnMs);
    await tx.automation.create({ data: {
        id: closeAutomationId(target),
        accountId: input.requesterAccountId,
        name: DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND,
        templateCiphertext: '',
        cloudJobKind: DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND,
        cloudGrowthTarget: target,
        triggers: { create: { kind: 'schedule', scheduleKind: 'once', scheduledAt: due, nextRunAt: due, remainingOccurrences: 1 } },
    } });
    afterTx(tx, emitAutomationScheduleWake);
}

export async function scheduleHostedDeploymentVersionStepInTx(tx: Tx, input: Readonly<Address & {
    requesterAccountId: string; lookAtMs: number;
}>): Promise<void> {
    const { environmentId, key, allocationRevision, requesterAccountId, lookAtMs } = input;
    const id = closeAutomationId(input, 'step');
    const due = new Date(lookAtMs);
    const target: AutomationCloudDeploymentVersionEffectTarget = {
        jobKind: DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND, environmentId, key, allocationRevision,
        expectedRevision: allocationRevision, intent: { kind: 'step', lookAtMs },
    };
    await tx.automation.upsert({
        where: { id },
        create: { id, accountId: requesterAccountId, name: DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND,
            templateCiphertext: '', cloudJobKind: DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND, cloudGrowthTarget: target },
        update: { cloudGrowthTarget: target },
    });
    const schedule = { enabled: true, scheduledAt: due, nextRunAt: due, remainingOccurrences: 1 };
    await tx.automationTrigger.upsert({
        where: { id }, create: { id, automationId: id, kind: 'schedule', scheduleKind: 'once', ...schedule },
        update: { ...schedule, revision: { increment: 1 } },
    });
    afterTx(tx, emitAutomationScheduleWake);
}

/** Stops future admission for this round. The record's CAS decides whether already-admitted work can close. */
export async function cancelHostedDeploymentVersionCloseInTx(tx: Tx, address: Address, kind?: 'step'): Promise<void> {
    const changed = await tx.automationTrigger.updateMany({
        where: { automationId: closeAutomationId(address, kind), kind: 'schedule', enabled: true, nextRunAt: { not: null } },
        data: { enabled: false, nextRunAt: null, revision: { increment: 1 } },
    });
    if (changed.count > 0) afterTx(tx, emitAutomationScheduleWake);
}

export async function cancelHostedDeploymentVersionStepsForEnvironmentInTx(tx: Tx, environmentId: string): Promise<void> {
    const rows = await tx.deploymentVersion.findMany({ where: { environmentId, steps: { not: prismaRuntime.DbNull } },
        select: { key: true, steps: true } });
    for (const row of rows) {
        const look = DeploymentVersionStoredStepsV1Schema.parse(row.steps).look;
        if (look?.nextLookAtMs != null) {
            await cancelHostedDeploymentVersionCloseInTx(tx, { environmentId, key: row.key,
                allocationRevision: look.publishedRevision }, 'step');
        }
    }
}

/** Edits the existing waiting occurrence. Once admitted, the Run retains the original target. */
export async function retargetHostedDeploymentVersionCloseInTx(tx: Tx, input: Readonly<Address & ClosePlan>): Promise<boolean> {
    const automationId = closeAutomationId(input);
    const due = new Date(input.resultOnMs);
    const changed = await tx.automationTrigger.updateMany({
        where: { automationId, id: { not: morningTriggerId(input) }, kind: 'schedule', enabled: true, nextRunAt: { not: null } },
        data: { scheduledAt: due, nextRunAt: due, revision: { increment: 1 } },
    });
    if (changed.count === 0) return false;
    await tx.automation.update({ where: { id: automationId }, data: { cloudGrowthTarget: closeTarget(input) } });
    afterTx(tx, emitAutomationScheduleWake);
    return true;
}
