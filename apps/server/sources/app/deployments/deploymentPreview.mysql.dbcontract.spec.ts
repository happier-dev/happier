import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDbMysql } from '@/storage/db';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import * as privacyKit from 'privacy-kit';
import { initEncrypt } from '@/modules/encrypt';
import { SERVER_IDENTITY_CACHE_KEY } from '@/app/serverIdentity/serverIdentity';
import { listDeploymentDomainPageInTx } from './deploymentAccountPageReadService';

const provider = String(process.env.HAPPIER_DB_PROVIDER ?? process.env.HAPPY_DB_PROVIDER ?? '').trim().toLowerCase();

async function createStoredTemplateFixture() {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const source = await db.projectSource.create({ data: { createdByAccountId: account.id,
        owner: { kind: 'account', accountId: account.id }, name: 'Preview storage contract', audience: [], attachments: [] } });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id,
        metadata: '{}', installationId: randomUUID() } });
    const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: account.id,
        header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
        headerVersion: 1, bodyVersion: 1 } });
    const common = { projectSourceId: source.id, createdByAccountId: account.id,
        protection: 'nonProduction', deployerMode: 'managers', controllerMachineId: machine.id,
        contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
    const template = await db.deploymentEnvironment.create({ data: { ...common, purpose: 'standard' } });
    return { account, source, artifact, common, template };
}

describe.skipIf(provider !== 'mysql')('MySQL preview Environment relation contract', () => {
    let connected = false;
    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error('MySQL preview contract requires the disposable database harness');
        await initDbMysql();
        await db.$connect();
        connected = true;
    });
    afterAll(async () => { if (connected) await db.$disconnect(); });

    it('walks an explicit Domain selection in MySQL collation order across the portable bind boundary', async () => {
        const serverId = `srv_${'e'.repeat(32)}`;
        await db.simpleCache.upsert({
            where: { key: SERVER_IDENTITY_CACHE_KEY },
            create: { key: SERVER_IDENTITY_CACHE_KEY, value: serverId },
            update: { value: serverId },
        });
        const previousSecret = process.env.HANDY_MASTER_SECRET;
        try {
            process.env.HANDY_MASTER_SECRET ??= 'deployment-domain-page-test-only';
            await initEncrypt();
        } finally {
            if (previousSecret === undefined) delete process.env.HANDY_MASTER_SECRET;
        }
        const { account, template } = await createStoredTemplateFixture();
        const content = async (kind: string) => {
            const artifact = await db.artifact.create({ data: {
                id: randomUUID(), accountId: account.id, kind: `v1:other:${kind}`,
                headerVersion: 1, bodyVersion: 1,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Domain page fixture' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            } });
            return { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        await db.deploymentEnvironment.update({ where: { id: template.id },
            data: await content('deployment-environment.v1') });
        const link = await db.deploymentTargetLink.create({ data: {
            environmentId: template.id, createdByAccountId: account.id, role: 'runtime',
            sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
            ...await content('deployment-target-link.v1'),
        } });
        const selected = ['Y-domain', 'Z-domain', 'a-domain', 'b-domain'];
        for (const id of selected) {
            await db.deploymentDomain.create({ data: { id, environmentId: template.id, targetLinkId: link.id,
                createdByAccountId: account.id, state: 'pending', ...await content('deployment-domain.v1') } });
        }
        const domainIds = [...selected.slice(0, 2), ...Array.from({ length: 950 }, (_, index) => `missing-${index}`),
            ...selected.slice(2)];
        const expectedOrder = ['a-domain', 'b-domain', 'Y-domain', 'Z-domain'];
        const actual: string[] = [];
        let cursor: string | null = null;
        for (const [index, expected] of expectedOrder.entries()) {
            const page = await db.$transaction(tx => listDeploymentDomainPageInTx(tx, account.id,
                { serverId, domainIds, limit: 1, ...(cursor ? { cursor } : {}) }));
            expect(page).toMatchObject({ ok: true, coverage: 'complete', items: [{ domain: { id: expected } }] });
            if (!page.ok) throw new Error(page.error);
            actual.push(...page.items.map(row => row.domain.id));
            cursor = page.nextCursor;
            if (index < expectedOrder.length - 1) expect(cursor).toEqual(expect.any(String));
        }
        expect(actual).toEqual(expectedOrder);
        expect(cursor).toBeNull();
    });

    it('enforces preview CHECKs, exact case/accent PR identity, full width, live uniqueness and relation FKs', async () => {
        // These structural fixtures exercise the real migrated storage boundary;
        // API admission is covered by deploymentPreview.sqlite.integration.spec.ts.
        const { account, source, artifact, common, template } = await createStoredTemplateFixture();
        const link = await db.deploymentTargetLink.create({ data: { environmentId: template.id,
            createdByAccountId: account.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'configured', contentArtifactId: artifact.id,
            contentHeaderVersion: 1, contentBodyVersion: 1 } });
        const relation = { previewTemplateEnvironmentId: template.id, previewRepositoryId: source.id,
            previewTargetLinkId: link.id };
        const createChild = (previewPullRequestId: string, overrides: Partial<typeof relation> = {}) =>
            db.deploymentEnvironment.create({ data: { ...common, purpose: 'preview', ...relation,
                ...overrides, previewPullRequestId } });
        await expect(db.deploymentEnvironment.create({ data: { ...common, purpose: 'preview' } })).rejects.toThrow();
        await expect(db.deploymentEnvironment.update({ where: { id: template.id },
            data: { previewRepositoryId: source.id } })).rejects.toThrow();
        const automation = await db.automation.create({ data: { accountId: account.id,
            name: 'Preview role storage contract', deploymentEnvironmentId: template.id,
            templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({
                templateVersion: 1, directory: '/workspace/app', prompt: 'Preview',
            })) } });
        for (const deploymentPreviewRole of ['preview_admission', 'preview_cleanup']) {
            expect((await db.automation.update({ where: { id: automation.id }, data: { deploymentPreviewRole } }))
                .deploymentPreviewRole).toBe(deploymentPreviewRole);
        }
        await expect(db.automation.update({ where: { id: automation.id },
            data: { deploymentPreviewRole: 'other' } })).rejects.toThrow();
        for (const previewPullRequestId of ['case-PR', 'case-pr', 'accent-é', 'accent-e']) {
            expect((await createChild(previewPullRequestId)).previewPullRequestId).toBe(previewPullRequestId);
        }
        for (const character of ['a', '🙂']) {
            const id = character.repeat(191);
            const child = await createChild(id);
            expect((await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: child.id } })).previewPullRequestId).toBe(id);
            await expect(createChild(character.repeat(192))).rejects.toMatchObject({ code: 'P2000' });
            await expect(createChild(id)).rejects.toMatchObject({ code: 'P2002' });
            await db.deploymentEnvironment.update({ where: { id: child.id }, data: { deletedAt: new Date() } });
            expect((await createChild(id)).previewPullRequestId).toBe(id);
        }
        for (const field of ['previewTemplateEnvironmentId', 'previewRepositoryId', 'previewTargetLinkId'] as const) {
            await expect(createChild(randomUUID(), { [field]: randomUUID() })).rejects.toMatchObject({ code: 'P2003' });
        }
        const mainPreview = await createChild('companion-pr');
        const companion = await db.deploymentEnvironment.create({ data: { ...common, purpose: 'standard' } });
        const anotherCompanion = await db.deploymentEnvironment.create({ data: { ...common, purpose: 'standard' } });
        const associate = (environmentId: string, previewId: string) => db.$executeRawUnsafe(
            'UPDATE `DeploymentEnvironment` SET `previewCompanionOfEnvironmentId` = ? WHERE `id` = ?', previewId, environmentId);
        await associate(companion.id, mainPreview.id);
        expect(await db.$queryRawUnsafe('SELECT `previewCompanionOfEnvironmentId` FROM `DeploymentEnvironment` WHERE `id` = ?', companion.id))
            .toEqual([{ previewCompanionOfEnvironmentId: mainPreview.id }]);
        await expect(associate(anotherCompanion.id, mainPreview.id)).rejects.toThrow();
        await expect(associate(anotherCompanion.id, randomUUID())).rejects.toThrow();
        await expect(db.deploymentEnvironment.delete({ where: { id: mainPreview.id } })).rejects.toMatchObject({ code: 'P2003' });
    });

    it('rejects differently cased preview roles in the migrated closed role CHECK', async () => {
        const { account, template } = await createStoredTemplateFixture();
        const automation = await db.automation.create({ data: { accountId: account.id,
            name: 'Exact preview role storage contract', deploymentEnvironmentId: template.id,
            deploymentPreviewRole: 'preview_admission',
            templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({
                templateVersion: 1, directory: '/workspace/app', prompt: 'Preview',
            })) } });
        expect(automation.deploymentPreviewRole).toBe('preview_admission');
        await expect(db.automation.update({ where: { id: automation.id },
            data: { deploymentPreviewRole: 'PREVIEW_ADMISSION' } })).rejects.toThrow();
    });
});
