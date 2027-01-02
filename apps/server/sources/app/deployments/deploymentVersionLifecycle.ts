import { DeploymentVersionServingV1Schema, DeploymentVersionStoredStepsV1Schema, type DeploymentVersionServingV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { copyPublishedDeploymentPageFiles, type DeploymentWriteEffect } from './deploymentPagePublication';
import { TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { storageSql } from '@/storage/storageSql';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { cancelHostedDeploymentVersionCloseInTx } from '@/app/automations/deploymentVersionCloseOccurrence';

export const deploymentVersionObservationReset = { lastAskedOnDay: null, askedByMask: 0 } as const;

/** Carry known labels without replacing labels already observed by the destination. */
export async function copyDeploymentVersionAudienceGroupsInTx(tx: Tx, sourceEnvironmentId: string,
    environmentId: string, groupIds?: readonly string[]): Promise<void> {
    const { sql, identifier, mysql } = storageSql();
    const [table, environment, id, name] = ['DeploymentVersionAudienceGroup', 'environmentId', 'id', 'name'].map(identifier);
    const conflict = mysql ? sql.sql`ON DUPLICATE KEY UPDATE ${name} = ${table}.${name}`
        : sql.sql`ON CONFLICT (${environment}, ${id}) DO NOTHING`;
    const batches = groupIds ? portableQueryChunks({ values: groupIds, bindingsPerValue: 1, fixedBindings: 2 }) : [undefined];
    for (const batch of batches) {
        const scope = batch ? sql.sql`AND prior_group.${id} IN (${sql.join([...batch])})` : sql.empty;
        await tx.$executeRaw(sql.sql`INSERT INTO ${table} (${environment}, ${id}, ${name})
            SELECT ${environmentId}, prior_group.${id}, prior_group.${name}
            FROM ${table} AS prior_group WHERE prior_group.${environment} = ${sourceEnvironmentId} ${scope}
            ${conflict}`);
    }
}

export async function copyDeploymentVersionsInTx(tx: Tx, input: Readonly<{
    sourceEnvironmentId: string; environmentId: string; actorAccountId: string; preview: boolean; now: Date;
    pageFiles: DeploymentWriteEffect<Map<string, string>>;
}>): Promise<boolean> {
    const { sourceEnvironmentId, environmentId, actorAccountId, preview, now, pageFiles } = input;
    const source = await tx.deploymentVersion.findMany({ where: { environmentId: sourceEnvironmentId } });
    const selected = source.flatMap(row => {
        const parsed = DeploymentVersionServingV1Schema.safeParse(row.serving);
        if (!parsed.success && (preview || row.serving !== null)) return [];
        const serving = parsed.success ? { ...parsed.data, test: null, allowedOrigins: [],
            ...(preview ? { rules: [], versions: parsed.data.versions.filter(version =>
                version.id === parsed.data.originalVersionId) } : {}) } : undefined;
        return [{ row, serving }];
    });
    const addresses = [...new Set(selected.flatMap(({ serving }) => serving?.versions.flatMap(({ value }) =>
        value.kind === 'page' ? [value.address] : []) ?? []))].sort();
    const copied = addresses.length ? pageFiles.read(JSON.stringify([sourceEnvironmentId, environmentId, addresses]),
        () => copyPublishedDeploymentPageFiles(sourceEnvironmentId, environmentId, addresses)) : undefined;
    for (const { row, serving } of selected) {
        if (serving && copied) {
            serving.versions = serving.versions.map(version => {
                if (version.value.kind !== 'page') return version;
                const address = copied.get(version.value.address);
                return address ? { ...version, value: { ...version.value, address } } : version;
            });
        }
        await tx.deploymentVersion.create({ data: {
            environmentId, key: row.key, serving, createdByAccountId: actorAccountId,
            ...(!preview ? { contentArtifactId: row.contentArtifactId, contentHeaderVersion: row.contentHeaderVersion,
                contentBodyVersion: row.contentBodyVersion, keptOnPurpose: row.keptOnPurpose } : {}),
            ...(serving ? { history: { create: { revision: 1, actorAccountId, createdAt: now, kind: 'created' } } } : {}),
        } });
    }
    const pageFilesKeptFromSource = (copied?.size ?? 0) < addresses.length;
    if (preview || !source.length) return pageFilesKeptFromSource;
    await copyDeploymentVersionAudienceGroupsInTx(tx, sourceEnvironmentId, environmentId);
    return pageFilesKeptFromSource;
}

export function activeDeploymentVersionTest(test: DeploymentVersionServingV1['test']) {
    return test?.state === 'running' || test?.state === 'finished' ? test : null;
}

export function turnOffDeploymentVersionServing(
    serving: DeploymentVersionServingV1, nowMs: number, scope: 'tested' | 'all',
): DeploymentVersionServingV1 {
    const active = activeDeploymentVersionTest(serving.test);
    const rules = serving.rules.map(rule => {
        if (scope !== 'all' && active && rule.id !== active.ruleId && rule.id !== active.continuedShareRuleId) return rule;
        const { kept: _kept, ...ordinary } = rule;
        return { ...ordinary, off: true };
    });
    return stopDeploymentVersionTest({ ...serving, rules }, nowMs);
}

export function stopDeploymentVersionTest(serving: DeploymentVersionServingV1, nowMs: number): DeploymentVersionServingV1 {
    const active = activeDeploymentVersionTest(serving.test);
    if (!active) return serving;
    const { enrollmentPaused: _previousPause, continuedShareRuleId: _continuedShareRuleId, ...stopped } = active;
    return { ...serving, test: { ...stopped, state: 'stopped', endedAtMs: nowMs, keptVersionId: null } };
}

/** Removing the runtime turns off every audience and ends its running test. */
export async function endDeploymentVersionsInTx(tx: Tx, environmentId: string, actorAccountId: string, now: Date): Promise<void> {
    const rows = await tx.deploymentVersion.findMany({
        where: { environmentId }, select: { id: true, key: true, revision: true, serving: true, countedPlan: true, steps: true },
    });
    for (const row of rows) {
        const parsed = DeploymentVersionServingV1Schema.safeParse(row.serving);
        if (!parsed.success) continue;
        const serving = turnOffDeploymentVersionServing(parsed.data, now.getTime(), 'all');
        const test = parsed.data.test;
        if (row.steps === null && serving.test === test && parsed.data.rules.every(rule => rule.off)) continue;
        const revision = row.revision + 1;
        const write = await tx.deploymentVersion.updateMany({ where: { id: row.id, revision: row.revision },
            data: { serving, revision, ...deploymentVersionObservationReset, countedPlan: prismaRuntime.DbNull, steps: prismaRuntime.DbNull } });
        if (write.count !== 1) throw new TransactionReplayRequiredError('deployment-version-revision-changed');
        if (row.countedPlan !== null && test) {
            await cancelHostedDeploymentVersionCloseInTx(tx, { environmentId, key: row.key,
                allocationRevision: test.allocationRevision });
        }
        const look = row.steps === null ? undefined : DeploymentVersionStoredStepsV1Schema.parse(row.steps).look;
        if (look?.nextLookAtMs != null) {
            await cancelHostedDeploymentVersionCloseInTx(tx, { environmentId, key: row.key,
                allocationRevision: look.publishedRevision }, 'step');
        }
        await tx.deploymentVersionHistory.create({ data: {
            versionId: row.id, revision, actorAccountId, createdAt: now, kind: 'turnedOff',
        } });
    }
}
