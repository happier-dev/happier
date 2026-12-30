import { createHash } from 'node:crypto';
import type { z } from 'zod';
import type {
    DeploymentVersionAskInputV1Schema, DeploymentVersionAskResultV1Schema, DeploymentVersionUnreadableItemV1,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { writeAccountNoticeInTx } from '@/app/activity/writeAccountNotice';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { defaultRepeatKeyExpiresAt, fetchRepeatKey, fetchRepeatKeys, lockPostgresRepeatKeyInTx, saveRepeatKey } from '@/storage/queue/repeatKey';

import { canDeployDeploymentEnvironment, deploymentFailure, readDeploymentDeployerCandidatesInTx, selectDeploymentEnvironmentDeployerIds,
    type DeploymentAuthentication, type DeploymentFailure } from './deploymentAdmission';
import { deploymentEnvironmentPrincipalSelect } from './deploymentEnvironmentDeployers';
import { deploymentWriteIsolationLevel, loadDeploymentEnvironmentInTx } from './deploymentEnvironmentService';

const askableRowSelect = { environmentId: true, key: true, revision: true } as const;
type AskableRow = Readonly<{ environmentId: string; key: string; revision: number }>;

function askRepeatKey(accountId: string, row: AskableRow): string {
    const digest = createHash('sha256').update(JSON.stringify([accountId, row.environmentId, row.key, row.revision])).digest('hex');
    return `deployment-version-ask:${digest}`;
}

export async function readAskableDeploymentVersionsInTx(tx: Tx, actor: string,
    closedEnvironmentIds: readonly string[], readableKeys: readonly string[]) {
    const result = new Map<string, NonNullable<DeploymentVersionUnreadableItemV1['askable']>>();
    if (!closedEnvironmentIds.length || !readableKeys.length) return result;
    const keys = [...new Set(readableKeys)];
    const rows: AskableRow[] = [];
    // Reserve room in each query for both IN lists.
    for (const ids of portableQueryChunks({ values: closedEnvironmentIds, bindingsPerValue: 2 })) {
        for (const chunk of portableQueryChunks({ values: keys, bindingsPerValue: 1, fixedBindings: ids.length })) {
            const exactKeys = new Set(chunk);
            const matches = await tx.deploymentVersion.findMany({
                where: { environmentId: { in: [...ids] }, key: { in: [...chunk] } },
                select: askableRowSelect,
            });
            rows.push(...matches.filter(row => exactKeys.has(row.key)));
        }
    }
    const indexed = rows.map(row => ({ row, repeatKey: askRepeatKey(actor, row) }));
    const repeats = await fetchRepeatKeys(tx, indexed.map(item => item.repeatKey));
    indexed.sort((left, right) => left.row.key.localeCompare(right.row.key));
    for (const { row, repeatKey } of indexed) {
        const item = { key: row.key, ...(repeats.has(repeatKey) ? { asked: true as const } : {}) };
        const items = result.get(row.environmentId);
        if (items) items.push(item);
        else result.set(row.environmentId, [item]);
    }
    return result;
}

class DeploymentVersionQuestionDeliveryUnavailable extends Error {}

export async function askDeploymentVersion(actor: string, authentication: DeploymentAuthentication,
    input: z.infer<typeof DeploymentVersionAskInputV1Schema>): Promise<z.infer<typeof DeploymentVersionAskResultV1Schema> | DeploymentFailure> {
    try {
        return await inTx(async tx => {
            const loaded = await loadDeploymentEnvironmentInTx(tx, actor, input.serverId, input.environmentId, authentication);
            if (!loaded.ok || loaded.row.deletedAt || canDeployDeploymentEnvironment(loaded.admission, loaded.row)) {
                return deploymentFailure('deployment_access_denied');
            }
            const { row: environment, admission } = loaded;
            const row = await tx.deploymentVersion.findUnique({
                where: { environmentId_key: { environmentId: environment.id, key: input.key } }, select: askableRowSelect,
            });
            if (!row || row.key !== input.key) return deploymentFailure('deployment_access_denied');
            const siblings = await tx.deploymentVersion.findMany({
                where: { key: row.key, environmentId: { not: environment.id },
                    environment: { projectSourceId: environment.projectSourceId, deletedAt: null } },
                select: { key: true, environment: { select: {
                    deletedAt: true, deployerMode: true, principals: deploymentEnvironmentPrincipalSelect,
                } } },
            });
            if (!siblings.some(sibling => sibling.key === row.key && canDeployDeploymentEnvironment(admission, sibling.environment))) {
                return deploymentFailure('deployment_access_denied');
            }

            const repeatKey = askRepeatKey(actor, row);
            await lockPostgresRepeatKeyInTx(tx, repeatKey);
            const now = new Date();
            if (await fetchRepeatKey(tx, repeatKey, now) !== null) return { status: 'alreadyAsked' };

            const candidates = await readDeploymentDeployerCandidatesInTx(tx, admission.source);
            const recipients = selectDeploymentEnvironmentDeployerIds(candidates, environment);
            if (recipients.length === 0) return deploymentFailure('deployment_content_unavailable');
            for (const accountId of recipients) {
                const artifactId = await writeAccountNoticeInTx(tx, {
                    accountId, title: row.key, logModule: 'deployment-version-question',
                    body: {
                        v: 1, source: { kind: 'host', topic: 'deployment_version_question' }, type: 'decision', resolved: false,
                        page: { kind: 'host', page: 'deployment_version_question', askerAccountId: actor, versionKey: row.key,
                            environment: { serverId: input.serverId, projectSourceId: environment.projectSourceId, environmentId: environment.id } },
                    },
                });
                if (artifactId === null) throw new DeploymentVersionQuestionDeliveryUnavailable();
            }
            await saveRepeatKey(tx, repeatKey, 'asked', defaultRepeatKeyExpiresAt(now));
            return { status: 'asked' };
        }, { isolationLevel: deploymentWriteIsolationLevel(), transactionClass: 'deployment-version-question' });
    } catch (error) {
        if (error instanceof DeploymentVersionQuestionDeliveryUnavailable) return deploymentFailure('deployment_content_unavailable');
        throw error;
    }
}
