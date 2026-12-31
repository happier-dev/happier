import { createHash } from 'node:crypto';
import type { z } from 'zod';
import type {
    DeploymentVersionAskInputV1Schema, DeploymentVersionAskResultV1Schema, DeploymentVersionUnreadableItemV1,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { writeAccountNoticeInTx } from '@/app/activity/writeAccountNotice';
import { resolveProjectSourceAccessInTx } from '@/app/projects/sources/projectSourceService';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { defaultRepeatKeyExpiresAt, fetchRepeatKey, fetchRepeatKeys, saveRepeatKey } from '@/storage/queue/repeatKey';

import { canDeployDeploymentEnvironment, deploymentFailure, projectDeploymentSourceAdmission, readDeploymentDeployerCandidatesInTx, selectDeploymentEnvironmentDeployerIds,
    type DeploymentAuthentication, type DeploymentFailure } from './deploymentAdmission';
import { deploymentEnvironmentPrincipalSelect } from './deploymentEnvironmentDeployers';
import { deploymentWriteIsolationLevel, loadDeploymentEnvironmentInTx, lockDeploymentEnvironmentInTx } from './deploymentEnvironmentService';

const askableRowSelect = { environmentId: true, key: true } as const;
type AskableRow = Readonly<{ environmentId: string; key: string }>;

// The question occupies a fixed-width prefix even when its version key fills the MySQL column.
function questionRepeatPrefix(row: AskableRow): string {
    const digest = createHash('sha256').update(JSON.stringify([row.environmentId, row.key])).digest('hex');
    return `deployment-version-ask:${digest}`;
}

function askRepeatKey(accountId: string, row: AskableRow): string {
    return `${questionRepeatPrefix(row)}0${accountId}`;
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
    const indexed = rows.map(row => ({ row, key: askRepeatKey(actor, row) }));
    const repeats = await fetchRepeatKeys(tx, indexed.map(item => item.key));
    indexed.sort((left, right) => left.row.key.localeCompare(right.row.key));
    for (const { row, key } of indexed) {
        const item = { key: row.key, ...(repeats.get(key) === 'asked' ? { asked: true as const } : {}) };
        const items = result.get(row.environmentId);
        if (items) items.push(item);
        else result.set(row.environmentId, [item]);
    }
    return result;
}

class DeploymentVersionQuestionDeliveryUnavailable extends Error {}

async function readQuestionSiblingsInTx(tx: Tx, row: AskableRow, projectSourceId: string) {
    const siblings = await tx.deploymentVersion.findMany({
        where: { key: row.key, environmentId: { not: row.environmentId },
            environment: { projectSourceId, deletedAt: null } },
        orderBy: { environmentId: 'asc' },
        select: { key: true, environment: { select: {
            id: true, deletedAt: true, deployerMode: true, principals: deploymentEnvironmentPrincipalSelect,
        } } },
    });
    return siblings.filter(sibling => sibling.key === row.key).map(sibling => sibling.environment);
}

export async function writeDeploymentVersionAnswersInTx(tx: Tx, deciderAccountId: string,
    address: AskableRow & Readonly<{ serverId: string; projectSourceId: string }>) {
    const { serverId, projectSourceId, key } = address;
    const prefix = questionRepeatPrefix(address);
    const lower = `${prefix}0`;
    // A range on the full primary key uses the database's native collation on all three providers.
    const questions = await tx.repeatKey.findMany({
        where: { key: { gte: lower, lt: `${prefix}1` }, expiresAt: { gt: new Date() } },
        select: { key: true, value: true },
    });
    if (!questions.length) return;
    const siblings = await readQuestionSiblingsInTx(tx, address, projectSourceId);
    const answeredKeys: string[] = [];
    for (const question of questions) {
        if (!question.key.startsWith(lower) || question.value !== 'asked') continue;
        const accountId = question.key.slice(lower.length);
        if (!accountId || accountId === deciderAccountId) continue;
        const access = await resolveProjectSourceAccessInTx(tx, accountId, projectSourceId);
        if (!access.ok) continue;
        const admission = projectDeploymentSourceAdmission(access);
        const ownEnvironment = siblings.find(sibling => canDeployDeploymentEnvironment(admission, sibling));
        if (!ownEnvironment) continue;
        const artifactId = await writeAccountNoticeInTx(tx, {
            accountId, title: key, logModule: 'deployment-version-answer',
            body: {
                v: 1, source: { kind: 'host', topic: 'deployment_version_answer' }, type: 'update', resolved: false,
                page: { kind: 'host', page: 'deployment_version_answer', versionKey: key, deciderAccountId,
                    environment: { serverId, projectSourceId, environmentId: ownEnvironment.id } },
            },
        });
        if (artifactId !== null) answeredKeys.push(question.key);
    }
    for (const keys of portableQueryChunks({ values: answeredKeys, bindingsPerValue: 1 })) {
        await tx.repeatKey.deleteMany({ where: { key: { in: [...keys] } } });
    }
}

export async function askDeploymentVersion(actor: string, authentication: DeploymentAuthentication,
    input: z.infer<typeof DeploymentVersionAskInputV1Schema>): Promise<z.infer<typeof DeploymentVersionAskResultV1Schema> | DeploymentFailure> {
    try {
        return await inTx(async tx => {
            const loaded = await loadDeploymentEnvironmentInTx(tx, actor, input.serverId, input.environmentId, authentication);
            if (!loaded.ok || loaded.row.deletedAt || canDeployDeploymentEnvironment(loaded.admission, loaded.row)) {
                return deploymentFailure('deployment_access_denied');
            }
            const { row: environment, admission } = loaded;
            await lockDeploymentEnvironmentInTx(tx, environment.id);
            const row = await tx.deploymentVersion.findUnique({
                where: { environmentId_key: { environmentId: environment.id, key: input.key } }, select: askableRowSelect,
            });
            if (!row || row.key !== input.key) return deploymentFailure('deployment_access_denied');
            const siblings = await readQuestionSiblingsInTx(tx, row, environment.projectSourceId);
            if (!siblings.some(sibling => canDeployDeploymentEnvironment(admission, sibling))) {
                return deploymentFailure('deployment_access_denied');
            }

            const repeatKey = askRepeatKey(actor, row);
            const now = new Date();
            if (await fetchRepeatKey(tx, repeatKey, now) === 'asked') return { status: 'alreadyAsked' };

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
