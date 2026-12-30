import { DeploymentVersionServingV1Schema, type DeploymentVersionServingV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { TransactionReplayRequiredError, type Tx } from '@/storage/inTx';

export async function copyDeploymentVersionsInTx(tx: Tx, input: Readonly<{
    sourceEnvironmentId: string; environmentId: string; actorAccountId: string; preview: boolean; now: Date;
}>): Promise<void> {
    const { sourceEnvironmentId, environmentId, actorAccountId, preview, now } = input;
    const source = await tx.deploymentVersion.findMany({ where: { environmentId: sourceEnvironmentId } });
    for (const row of source) {
        const parsed = DeploymentVersionServingV1Schema.safeParse(row.serving);
        if (!parsed.success && (preview || row.serving !== null)) continue;
        const serving = parsed.success ? { ...parsed.data, test: null, allowedOrigins: [],
            ...(preview ? { rules: [], versions: parsed.data.versions.filter(version =>
                version.id === parsed.data.originalVersionId) } : {}) } : undefined;
        await tx.deploymentVersion.create({ data: {
            environmentId, key: row.key, serving, createdByAccountId: actorAccountId,
            ...(!preview ? { contentArtifactId: row.contentArtifactId, contentHeaderVersion: row.contentHeaderVersion,
                contentBodyVersion: row.contentBodyVersion, keptOnPurpose: row.keptOnPurpose } : {}),
            ...(serving ? { history: { create: { revision: 1, actorAccountId, createdAt: now, kind: 'created' } } } : {}),
        } });
    }
    if (preview || !source.length) return;
    const groups = await tx.deploymentVersionAudienceGroup.findMany({
        where: { environmentId: sourceEnvironmentId }, select: { id: true, name: true },
    });
    if (groups.length) await tx.deploymentVersionAudienceGroup.createMany({
        data: groups.map(group => ({ ...group, environmentId })),
    });
}

export function turnOffDeploymentVersionServing(
    serving: DeploymentVersionServingV1, nowMs: number, scope: 'tested' | 'all',
): DeploymentVersionServingV1 {
    const { test } = serving;
    const running = test?.state === 'running' ? test : null;
    return {
        ...serving,
        rules: serving.rules.map(rule => scope === 'all' || !running || rule.id === running.ruleId
            ? { ...rule, off: true } : rule),
        test: running ? { ...running, state: 'stopped', endedAtMs: nowMs, keptVersionId: null } : test,
    };
}

/** Removing the runtime turns off every audience and ends its running test. */
export async function endDeploymentVersionsInTx(tx: Tx, environmentId: string, actorAccountId: string, now: Date): Promise<void> {
    const rows = await tx.deploymentVersion.findMany({ where: { environmentId }, select: { id: true, revision: true, serving: true } });
    for (const row of rows) {
        const parsed = DeploymentVersionServingV1Schema.safeParse(row.serving);
        if (!parsed.success) continue;
        if (parsed.data.rules.every(rule => rule.off) && parsed.data.test?.state !== 'running') continue;
        const serving = turnOffDeploymentVersionServing(parsed.data, now.getTime(), 'all');
        const revision = row.revision + 1;
        const write = await tx.deploymentVersion.updateMany({ where: { id: row.id, revision: row.revision },
            data: { serving, revision, lastAskedOnDay: null } });
        if (write.count !== 1) throw new TransactionReplayRequiredError('deployment-version-revision-changed');
        await tx.deploymentVersionHistory.create({ data: {
            versionId: row.id, revision, actorAccountId, createdAt: now, kind: 'turnedOff',
        } });
    }
}
