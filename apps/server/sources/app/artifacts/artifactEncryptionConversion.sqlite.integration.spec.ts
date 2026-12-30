import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, sealEncryptedDataKeyEnvelopeV1, sealSessionDataKeyBundleV0,
    type AccountEncryptionMigrateArtifactsDirective } from '@happier-dev/protocol';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey, type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import * as files from '@/storage/blob/files';
import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAccountPqMigrationRecipient, createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { readAccountPqModeConversionBindingInTx, readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { prepareArtifactBlobWrite, completeArtifactBlobCandidateCustodyInTx, readArtifactBlob, cleanupRejectedArtifactBlobUploads, cleanupArtifactOrphanBlobs } from './artifactBlobService';
import { artifactConversionBlobKey, stageArtifactBlobAccountEncryptionConversion, prepareArtifactAccountEncryptionConversionBlobs, cancelArtifactBlobAccountEncryptionConversion } from './artifactEncryptionConversionBlobService';
import { migrateArtifactAccountEncryptionInTx, matchArtifactAccountEncryptionMigrationPostStateInTx, deleteArtifact, updateArtifact } from './artifactWriteService';
import { deleteArtifactDesignBuild } from './artifactDesignBuildDelete';
import { readArtifactStoredSizesInTx } from './artifactStorageService';
import { readArtifactAccountEncryptionMigrationInventoryInTx } from './artifactAccountEncryptionMigrationInventory';

describe('Artifact private-byte Account conversion (real SQLite and private storage)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-artifact-conversion-', initEncrypt: true, initFiles: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: 'server_sealed' } }); }, 180_000);
    beforeEach(() => harness.resetEnv());
    afterAll(async () => { if (harness) await harness.close(); });
    const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    /** The Artifact key envelope today's App and CLI write: sealed to the Account's current recipient. */
    const sealArtifactKey = async (recipient: VerifiedOtherResourceRecipientV1) => (await sealAccountRecipientDataKey({
        recipient: { kind: 'other', recipient }, purpose: 'artifact', dataKey: randomBytes(32), randomBytes })).encryptedDataKey;

    it.each(['account', 'team', 'other account'] as const)('keeps %s deployment content readable across both Account encryption switches and preserves older receipts', async scope => {
        const owner = await createAccountPqMigrationRecipient('e2ee', { account: 47, team: 48, 'other account': 49 }[scope]);
        const team = scope === 'team' ? await db.team.create({ data: { name: 'Deployment conversion Team' } }) : null;
        const foreignOwner = scope === 'other account' ? await createAccountPqMigrationRecipient('e2ee', 50) : null;
        const viewer = foreignOwner ?? (team ? await db.account.create({ data: { encryptionMode: 'plain' } }) : null);
        const projectOwner = foreignOwner ?? owner;
        if (team && viewer) await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: viewer.id, role: 'member' },
        ] });
        const binding = await inTx(tx => readAccountPqModeConversionBindingInTx(tx, owner.id, owner.enrollment));
        if (!binding) throw new Error('Missing conversion recipient');
        const targetRecipient = projectVerifiedOtherResourceRecipientV1(binding.binding);
        const serverId = await getOrCreateServerIdentityId();
        const foreignRecipient = foreignOwner
            ? (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [foreignOwner.id]))).get(foreignOwner.id)?.recipient : undefined;
        if (foreignOwner && !foreignRecipient) throw new Error('Missing receipt recipient');
        const source = await inTx(tx => createProjectSourceInTx(tx, projectOwner.id,
            { serverId, requestKey: randomUUID(), name: 'Deployment conversion', audience: [],
                ...(team ? { owner: { kind: 'team', teamId: team.id } } : {}) }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: projectOwner.id, metadata: '{}', installationId: randomUUID() } });
        type Items = Extract<AccountEncryptionMigrateArtifactsDirective, { action: 'migrate' }>['items'];
        const items: Items = [];
        const returnItems: Items = [];
        async function content(kind: string, receipt = false) {
            const artifactOwner = receipt ? owner : projectOwner;
            const recipient = !receipt && foreignRecipient ? foreignRecipient : targetRecipient;
            const header = { kind, title: 'Deployment conversion' };
            const body = { body: '{}' };
            const key = randomBytes(32);
            const { encryptedDataKey } = await sealAccountRecipientDataKey({
                recipient: { kind: 'other', recipient }, purpose: 'artifact', dataKey: key, randomBytes,
            });
            const encryptedHeader = Buffer.from(await sealSessionDataKeyBundleV0(header, key));
            const encryptedBody = Buffer.from(await sealSessionDataKeyBundleV0(body, key));
            const artifact = await db.artifact.create({ data: {
                id: randomUUID(), accountId: artifactOwner.id, kind: deriveArtifactStoredKindV1(header), headerVersion: 2, bodyVersion: 3,
                header: encryptedHeader, body: encryptedBody, dataEncryptionKey: Buffer.from(encryptedDataKey, 'base64'),
            } });
            if (team) await db.artifactGrant.create({ data: { artifactId: artifact.id,
                ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id }) } });
            const recipientKeyEnvelopes: Items[number]['recipientKeyEnvelopes'] = [];
            if (receipt && foreignOwner && foreignRecipient) {
                await db.artifactGrant.create({ data: { artifactId: artifact.id, principalKind: 'account', accountId: foreignOwner.id,
                    accessLevel: 'admin', createdByAccountId: owner.id } });
                const wrapped = await sealAccountRecipientDataKey({
                    recipient: { kind: 'other', recipient: foreignRecipient }, purpose: 'artifact', dataKey: key, randomBytes,
                });
                const envelope = { recipientAccountId: foreignOwner.id, encryptedDataKey: wrapped.encryptedDataKey,
                    recipientContentPublicKeyFingerprint: foreignRecipient.bindingFingerprint };
                recipientKeyEnvelopes.push(envelope);
                await db.artifactKeyEnvelope.create({ data: { ...envelope, artifactId: artifact.id,
                    encryptedDataKey: Buffer.from(envelope.encryptedDataKey, 'base64') } });
            }
            if (artifactOwner.id === owner.id) {
                const common = { artifactId: artifact.id, revisions: [], blobs: [] };
                items.push({ ...common, recipientKeyEnvelopes: [], expectedHeaderVersion: 2, expectedBodyVersion: 3, expectedDataEncryptionKey: encryptedDataKey,
                    header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent(body),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER });
                returnItems.push({ ...common, recipientKeyEnvelopes, expectedHeaderVersion: 3, expectedBodyVersion: 4, expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    header: encryptedHeader.toString('base64'), body: encryptedBody.toString('base64'), dataEncryptionKey: encryptedDataKey,
                    revisions: [{ bodyVersion: 3, expectedBody: encodePlainArtifactStoredContent(body), body: encryptedBody.toString('base64') }] });
            }
            return { contentArtifactId: artifact.id, contentHeaderVersion: 2, contentBodyVersion: 3 };
        }

        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
            createdByAccountId: projectOwner.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: machine.id, ...await content('deployment-environment.v1') } });
        const link = await db.deploymentTargetLink.create({ data: { environmentId: environment.id, createdByAccountId: projectOwner.id,
            role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'deployed',
            ...await content('deployment-target-link.v1'),
            machines: { create: { machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' } } } });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
        const domain = await db.deploymentDomain.create({ data: { environmentId: environment.id, targetLinkId: link.id,
            createdByAccountId: projectOwner.id, state: 'active', ...await content('deployment-domain.v1') } });
        const versionContent = await content(DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, true);
        await db.deploymentVersion.create({ data: {
            environmentId: environment.id, key: 'trial', revision: 1, createdByAccountId: owner.id,
            serving: { versions: [{ id: 'original', value: { kind: 'text', text: 'Public original' } }],
                originalVersionId: 'original', allowedOrigins: [], rules: [], test: null },
            ...versionContent,
        } });
        const receiptContent = await content('deployment-receipt.v1', true);
        const receiptData = { environmentId: environment.id, targetLinkId: link.id, operation: 'deploy', state: 'succeeded',
            requestedByAccountId: owner.id, ...receiptContent };
        const historical = await db.deployment.create({ data: { ...receiptData, contentHeaderVersion: 1,
            requestKey: randomUUID(), actionOperationId: randomUUID(), requestedAt: new Date(1000) } });
        const receipt = await db.deployment.create({ data: { ...receiptData,
            requestKey: randomUUID(), actionOperationId: randomUUID(), requestedAt: new Date(2000) } });
        await db.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: receipt.id } });
        await db.projectDeploymentDefaults.create({ data: { projectSourceId: source.source.id,
            ...await content('project-deployment-defaults.v1') } });

        const convert = (fromMode: 'e2ee' | 'plain', toMode: 'e2ee' | 'plain', items: Items) =>
            inTx(async tx => {
                expect(await migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id, fromMode, toMode,
                    directive: { action: 'migrate', items }, targetRecipient })).toEqual({ status: 'applied' });
                await tx.account.update({ where: { id: owner.id }, data: { encryptionMode: toMode } });
            });
        const viewerWake = async () => viewer
            ? (await db.accountChange.findUnique({ where: { accountId_kind_entityId: { accountId: viewer.id, kind: 'account',
                entityId: PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 } } }))?.cursor ?? 0 : 0;
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); projectSourceRoutes(app); }, async app => {
            const root = '/v1/deployments/environments';
            const url = `${root}/${environment.id}`;
            const expectRead = async (path: string, match: object) => {
                const response = await app.inject({ method: 'GET', url: `${path}?serverId=${serverId}`, headers: { 'x-test-user-id': projectOwner.id } });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ ok: true, ...match });
            };
            const expectDeploymentReads = async (headerVersion: number, bodyVersion: number) => {
                const head = { contentHeaderVersion: headerVersion, contentBodyVersion: bodyVersion };
                const projectHead = foreignOwner ? { contentHeaderVersion: 2, contentBodyVersion: 3 } : head;
                await expectRead(root, { items: [{ id: environment.id, ...projectHead }], runtimeTargetLinks: [{ id: link.id, ...projectHead }],
                    liveAddressDomains: [{ id: domain.id, ...projectHead }], servingDeployments: [{ id: receipt.id, ...head }] });
                await expectRead(url, { environment: { id: environment.id, ...projectHead } });
                await expectRead(`${url}/domains`, { domains: [{ id: domain.id, ...projectHead }] });
                await expectRead(`${url}/deployments/${receipt.id}`, { deployment: { id: receipt.id, ...head } });
                await expectRead(`/v1/projects/${source.source.id}/deployment-defaults`, { content: projectHead, revision: 1 });
                const versions = await app.inject({ method: 'POST', url: '/v1/deployments/versions/list',
                    headers: { 'x-test-user-id': projectOwner.id }, payload: { serverId, projectSourceId: source.source.id } });
                expect(versions.statusCode, versions.body).toBe(200);
                expect(versions.json()).toMatchObject({ items: [{
                    key: 'trial', revision: 1, serving: { originalVersionId: 'original' },
                    content: { artifactId: versionContent.contentArtifactId, headerVersion, bodyVersion },
                }] });
                expect(await db.deployment.findUniqueOrThrow({ where: { id: historical.id } })).toMatchObject({
                    contentArtifactId: receiptContent.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 3,
                });
            };
            await expectDeploymentReads(2, 3);
            const initialWake = await viewerWake();
            await convert('e2ee', 'plain', items);
            await expectDeploymentReads(3, 4);
            const plainWake = await viewerWake();
            await convert('plain', 'e2ee', returnItems);
            await expectDeploymentReads(4, 5);
            if (viewer) {
                expect(plainWake).toBeGreaterThan(initialWake);
                expect(await viewerWake()).toBeGreaterThan(plainWake);
            }
        });
    });

    it.each(['anonymous', 'signed_in'] as const)('retains %s links without mutation when conversion cannot rewrap them, then converts after revocation', async audience => {
        const owner = await createAccountPqMigrationRecipient('plain', audience === 'anonymous' ? 41 : 43);
        const target = await inTx(tx => readAccountPqModeConversionBindingInTx(tx, owner.id, owner.enrollment));
        if (!target) throw new Error('Missing admitted target Account');
        const targetRecipient = projectVerifiedOtherResourceRecipientV1(target.binding);
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
            lastUpdateOperation: 'previous-accepted-operation', bodyWrittenBy: 'somebody-else',
            header: Buffer.from(encodePlainArtifactStoredContent({ title: 'Linked' }), 'base64'),
            body: Buffer.from(encodePlainArtifactStoredContent({ body: 'Released content' }), 'base64'),
            dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'), headerVersion: 1, bodyVersion: 1 } });
        const tokenHash = createHash('sha256').update(randomUUID()).digest();
        if (audience === 'signed_in') await db.artifactSignedInLink.create({ data: {
            artifactId: artifact.id, tokenHash, createdByUserId: owner.id,
        } });
        else await db.publicSessionShare.create({ data: { artifactId: artifact.id, tokenHash, createdByUserId: owner.id } });
        const directive: AccountEncryptionMigrateArtifactsDirective = { action: 'migrate', items: [{
            artifactId: artifact.id, expectedHeaderVersion: 1, expectedBodyVersion: 1,
            expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: Buffer.from([2, 1]).toString('base64'), body: Buffer.from([2, 2]).toString('base64'),
            dataEncryptionKey: await sealArtifactKey(targetRecipient), recipientKeyEnvelopes: [], revisions: [], blobs: [],
        }] };
        const inventory = () => inTx(tx => readArtifactAccountEncryptionMigrationInventoryInTx({ tx, accountId: owner.id, limit: 10 }));
        const convert = () => inTx(async tx => {
            const result = await migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id,
                fromMode: 'plain', toMode: 'e2ee', directive, targetRecipient });
            if (result.status === 'applied') await tx.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee' } });
            return result;
        });
        expect(await convert()).toEqual({ status: 'migration_incomplete' });
        expect((await inventory())?.items).toMatchObject([{ id: artifact.id, publicAudience: 'retained' }]);
        expect(await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } })).toEqual(artifact);
        expect((await db.account.findUniqueOrThrow({ where: { id: owner.id } })).encryptionMode).toBe('plain');
        if (audience === 'signed_in') {
            expect(await db.artifactSignedInLink.findUnique({ where: { artifactId: artifact.id } }))
                .toMatchObject({ tokenHash: new Uint8Array(tokenHash), encryptedDataKey: null });
            await db.artifactSignedInLink.delete({ where: { artifactId: artifact.id } });
        } else {
            expect(await db.publicSessionShare.findUnique({ where: { artifactId: artifact.id } }))
                .toMatchObject({ tokenHash: new Uint8Array(tokenHash), encryptedDataKey: null });
            await db.publicSessionShare.delete({ where: { artifactId: artifact.id } });
        }
        expect((await inventory())?.items).toMatchObject([{ id: artifact.id, publicAudience: 'none' }]);
        expect(await convert()).toEqual({ status: 'applied' });
        // Sealing the content again is no new writing.
        expect(await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } }))
            .toMatchObject({ bodyVersion: 2, lastUpdateOperation: null, bodyWrittenBy: 'somebody-else' });
    });

    it('keeps an expired Cloud Design publication encrypted until the owner revokes it', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
        const dataKey = randomBytes(32);
        const dataEncryptionKey = sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy',
            dataKey, recipientPublicKey: owner.contentPublicKey!, randomBytes });
        const header = { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, title: 'Link ready to renew' };
        const body = { body: 'Frozen' };
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
            kind: deriveArtifactStoredKindV1(header), headerVersion: 1, bodyVersion: 1, dataEncryptionKey,
            header: await sealSessionDataKeyBundleV0(header, dataKey), body: await sealSessionDataKeyBundleV0(body, dataKey),
        } });
        await db.publicSessionShare.create({ data: {
            artifactId: artifact.id, createdByUserId: owner.id, tokenHash: randomBytes(32),
            expiresAt: new Date(0), keyDerivation: 'fragment_v1', encryptedDataKey: randomBytes(48),
            cloudDesignSourceHasContentKey: false,
        } });
        const directive: AccountEncryptionMigrateArtifactsDirective = { action: 'migrate', items: [{
            artifactId: artifact.id, expectedHeaderVersion: 1, expectedBodyVersion: 1,
            expectedDataEncryptionKey: Buffer.from(dataEncryptionKey).toString('base64'),
            header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent(body),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, recipientKeyEnvelopes: [], revisions: [], blobs: [],
        }] };
        const convert = (directive: AccountEncryptionMigrateArtifactsDirective) => inTx(tx =>
            migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id, fromMode: 'e2ee', toMode: 'plain', directive }));
        expect(await convert(directive)).toEqual({ status: 'migration_incomplete' });
        const inventory = await inTx(tx => readArtifactAccountEncryptionMigrationInventoryInTx({ tx, accountId: owner.id, limit: 10 }));
        expect(inventory?.items).toMatchObject([{ id: artifact.id, publicAudience: 'retained' }]);
        expect(await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } })).toEqual(artifact);
        expect(await deleteArtifact({ actorUserId: owner.id, artifactId: artifact.id })).toMatchObject({ ok: true });
        expect(await convert({ action: 'assert_empty' })).toEqual({ status: 'applied' });
    });

    async function sourceFixture() {
        const { id } = await createEnrolledE2eeFixtureAccount();
        const owner = await db.account.findUniqueOrThrow({ where: { id } });
        const targetRecipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [id]))).get(id)?.recipient;
        if (!targetRecipient) throw new Error('Missing current Account recipient');
        const artifactId = randomUUID();
        const blobs = [Uint8Array.of(0, 255, 12), Uint8Array.of(128, 0, 42)].map(bytes => ({ blobId: randomUUID(), bytes }));
        const artifact = await db.artifact.create({ data: { id: artifactId, accountId: owner.id, header: Uint8Array.of(2, 1),
            body: Uint8Array.of(2, 2), dataEncryptionKey: Buffer.from(await sealArtifactKey(targetRecipient), 'base64'), headerVersion: 1, bodyVersion: 2,
            currentBlobId: blobs[0]!.blobId, revisions: { create: { bodyVersion: 1, body: Uint8Array.of(2, 3), blobId: blobs[1]!.blobId } } },
            include: { revisions: true } });
        for (const blob of blobs) {
            const prepared = await prepareArtifactBlobWrite({ accountId: owner.id, artifactId,
                blob: { blobId: blob.blobId, content: { t: 'encrypted', c: Buffer.from(blob.bytes).toString('base64') } } });
            await inTx(async tx => {
                await tx.artifactBlob.create({ data: prepared!.row });
                await completeArtifactBlobCandidateCustodyInTx(tx, prepared!);
            });
        }
        return { owner, artifact, blobs, targetRecipient };
    }

    it('keeps pictures referenced by a Build after revision pruning and collects a picture after its last Build disappears', async () => {
        const { owner, artifact, blobs } = await sourceFixture();
        const picture = blobs[1]!;
        const storedBytes = () => inTx(async tx => (await readArtifactStoredSizesInTx(tx, [artifact.id])).get(artifact.id)!);
        const initialBytes = await storedBytes();
        await db.artifact.update({ where: { id: artifact.id }, data: {
            kind: deriveArtifactStoredKindV1({ kind: DESIGN_WORK_ARTIFACT_KIND_V1 }),
        } });
        const manifest = Buffer.from(JSON.stringify({ t: 'encrypted', c: Buffer.from([2, 1]).toString('base64') }));
        await db.artifactDesignBuild.createMany({ data: [1, 2].map(number => ({
            number, artifactId: artifact.id, requestId: randomUUID(), manifest,
            decisions: manifest, decisionVersion: 1,
            blobIds: [picture.blobId], storedSizeBytes: 2n * BigInt(manifest.byteLength),
        })) });
        expect(await storedBytes()).toBe(initialBytes + 4 * manifest.byteLength);
        await db.artifactRevision.deleteMany({ where: { artifactId: artifact.id } });
        await cleanupArtifactOrphanBlobs(artifact.id);
        const read = () => readArtifactBlob({ actorAccountId: owner.id, artifactId: artifact.id, blobId: picture.blobId });
        const retained = { ok: true, value: { blobId: picture.blobId, content: {
            t: 'encrypted', c: Buffer.from(picture.bytes).toString('base64'),
        } } };
        expect(await read()).toEqual(retained);
        const deleteBuild = (number: number) => deleteArtifactDesignBuild({ actorAccountId: owner.id, artifactId: artifact.id, number });
        const bytesWithBothBuilds = await storedBytes();
        expect(await deleteBuild(1)).toEqual({ ok: true, number: 1 });
        expect(await read()).toEqual(retained);
        expect(await storedBytes()).toBe(bytesWithBothBuilds - 2 * manifest.byteLength);
        expect(await deleteBuild(2)).toEqual({ ok: true, number: 2 });
        expect(await read()).toEqual({ ok: false, error: 'artifact_not_found' });
        expect(await db.artifactBlob.findUnique({ where: { id: picture.blobId } })).toBeNull();
        expect(await storedBytes()).toBe(bytesWithBothBuilds - 4 * manifest.byteLength - picture.bytes.length);
        expect(await db.artifactDesignBuild.findMany({ where: { artifactId: artifact.id }, orderBy: { number: 'asc' } }))
            .toMatchObject([1, 2].map(number => ({ number, deletedAt: expect.any(Date), decisions: null, blobIds: [], storedSizeBytes: 0n })));
        expect(await deleteArtifact({ actorUserId: owner.id, artifactId: artifact.id })).toMatchObject({ ok: true });
        expect(await db.artifactDesignBuild.count({ where: { artifactId: artifact.id } })).toBe(0);
    });

    it('converts Build manifests, decisions, and shared pictures in both Account modes', async () => {
        const { owner, artifact, blobs, targetRecipient } = await sourceFixture();
        const head = blobs[0]!;
        const picture = blobs[1]!;
        await db.artifact.update({ where: { id: artifact.id }, data: {
            kind: deriveArtifactStoredKindV1({ kind: DESIGN_WORK_ARTIFACT_KIND_V1 }),
        } });
        await db.artifactRevision.deleteMany({ where: { artifactId: artifact.id } });
        const descriptor = { blobId: picture.blobId, mime: 'image/png', sizeBytes: picture.bytes.length,
            sha256: hash(picture.bytes), width: 1, height: 1 };
        const encrypted = { t: 'encrypted' as const, c: 'AgE=' };
        const plain = { t: 'plain' as const, v: { views: [{ reference: descriptor, built: descriptor }] } };
        const bytes = Buffer.from(JSON.stringify(encrypted));
        const decisionId = 'distinct-observation-id-retained-on-account-conversion';
        const sourceDecisions = { t: 'encrypted' as const, c: 'AgM=' };
        const targetDecisions = { t: 'plain' as const, v: {
            v: 1, decisions: { [decisionId]: 'accepted' },
            repairs: [{ kind: 'repair', sessionId: 'repair-session', at: 1, observationId: decisionId }],
            failedLook: { kind: 'failedLook', sessionId: 'repair-session', at: 2,
                title: 'No picture', reason: 'The app did not start', viewIds: [] },
        } };
        const decisionBytes = Buffer.from(JSON.stringify(sourceDecisions));
        await db.artifactDesignBuild.createMany({ data: [1, 2].map(number => ({
            number, artifactId: artifact.id, requestId: randomUUID(), manifest: bytes,
            ...(number === 1 ? { decisions: decisionBytes, decisionVersion: 7 } : {}),
            blobIds: [picture.blobId], storedSizeBytes: BigInt(bytes.byteLength + (number === 1 ? decisionBytes.byteLength : 0)),
        })) });
        const buildTransfers = [1, 2].map(number => ({ number, expectedManifest: encrypted, manifest: plain,
            ...(number === 1 ? { decisions: { expected: sourceDecisions, replacement: targetDecisions } } : {}),
        }));
        const inventory = () => inTx(tx => readArtifactAccountEncryptionMigrationInventoryInTx({ tx, accountId: owner.id, limit: 10 }));
        const read = () => readArtifactBlob({ actorAccountId: owner.id, artifactId: artifact.id, blobId: picture.blobId });
        expect((await inventory())?.items).toMatchObject([{ id: artifact.id, designBuilds: [1, 2].map(number => ({
            number, manifest: encrypted, blobIds: [picture.blobId],
            ...(number === 1 ? { decisions: sourceDecisions } : {}),
        })) }]);
        const stages = await Promise.all(blobs.map(blob => stageArtifactBlobAccountEncryptionConversion({ accountId: owner.id,
            artifactId: artifact.id, blobId: blob.blobId, content: { t: 'plain', v: Buffer.from(blob.bytes).toString('base64') } })));
        type Items = Extract<AccountEncryptionMigrateArtifactsDirective, { action: 'migrate' }>['items'];
        const item: Items[number] = { artifactId: artifact.id, expectedHeaderVersion: 1, expectedBodyVersion: 2,
            expectedDataEncryptionKey: Buffer.from(artifact.dataEncryptionKey).toString('base64'), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Estimated' }),
            body: encodePlainArtifactStoredContent({ body: { blobId: head.blobId, mime: 'image/png', sizeBytes: head.bytes.length, sha256: hash(head.bytes) } }),
            recipientKeyEnvelopes: [], revisions: [], designBuilds: buildTransfers,
            blobs: blobs.map((blob, index) => ({ blobId: blob.blobId, expectedContentSha256: hash(blob.bytes), content: stages[index]! })) };
        const convert = async (item: Items[number], fromMode: 'e2ee' | 'plain', toMode: 'e2ee' | 'plain') => {
            const directive: AccountEncryptionMigrateArtifactsDirective = { action: 'migrate', items: [item] };
            const preparedBlobs = await prepareArtifactAccountEncryptionConversionBlobs({ accountId: owner.id, directive });
            return inTx(async tx => {
                const result = await migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id,
                    fromMode, toMode, directive, preparedBlobs, targetRecipient });
                if (result.status === 'applied') await tx.account.update({ where: { id: owner.id }, data: { encryptionMode: toMode } });
                return result;
            });
        };
        expect(await convert({ ...item, designBuilds: buildTransfers.slice(0, 1) }, 'e2ee', 'plain')).toEqual({ status: 'migration_incomplete' });
        const staleDecisionTransfers = buildTransfers.map(build => build.decisions ? { ...build, decisions: {
            ...build.decisions, expected: { t: 'encrypted' as const, c: 'AgQ=' },
        } } : build);
        expect(await convert({ ...item, designBuilds: staleDecisionTransfers }, 'e2ee', 'plain'))
            .toEqual({ status: 'migration_incomplete' });
        expect(await convert(item, 'e2ee', 'plain')).toEqual({ status: 'applied' });
        expect(await read()).toMatchObject({ ok: true, value: { content: { t: 'plain', v: Buffer.from(picture.bytes).toString('base64') } } });
        expect((await inventory())?.items).toMatchObject([{ designBuilds: [
            { number: 1, manifest: plain, decisions: targetDecisions }, { number: 2, manifest: plain },
        ] }]);
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const grant = await db.artifactGrant.create({ data: { artifactId: artifact.id, principalKind: 'account',
            accountId: viewer.id, accessLevel: 'view', createdByAccountId: owner.id } });
        expect(await readArtifactBlob({ actorAccountId: viewer.id, artifactId: artifact.id, blobId: picture.blobId }))
            .toMatchObject({ ok: true, value: { blobId: picture.blobId } });
        expect(await deleteArtifactDesignBuild({ actorAccountId: viewer.id, artifactId: artifact.id, number: 1 }))
            .toEqual({ ok: false, error: 'artifact_not_found' });
        await db.artifactGrant.delete({ where: { id: grant.id } });
        const rows = await db.artifactDesignBuild.findMany({ where: { artifactId: artifact.id } });
        expect(rows.every(row => !Buffer.from(row.manifest).includes(Buffer.from(picture.blobId)))).toBe(true);
        const withDecisions = rows.find(row => row.number === 1)!;
        expect(withDecisions).toMatchObject({
            decisionVersion: 7,
            storedSizeBytes: BigInt(withDecisions.manifest.byteLength + withDecisions.decisions!.byteLength),
        });
        expect(Buffer.from(withDecisions.decisions!).includes(Buffer.from(decisionId))).toBe(false);
        expect(rows.find(row => row.number === 2)).toMatchObject({ decisions: null, decisionVersion: 0 });
        const rekeyed = { t: 'encrypted' as const, c: 'Agk=' };
        const rekeyedDecisions = { t: 'encrypted' as const, c: 'Ago=' };
        const encryptedStages = await Promise.all(blobs.map(blob => stageArtifactBlobAccountEncryptionConversion({ accountId: owner.id,
            artifactId: artifact.id, blobId: blob.blobId, content: { t: 'encrypted', c: Buffer.from(blob.bytes).toString('base64') } })));
        expect(await convert({ ...item, expectedHeaderVersion: 2, expectedBodyVersion: 3,
            expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, dataEncryptionKey: item.expectedDataEncryptionKey,
            header: 'AgQ=', body: 'AgU=',
            revisions: [{ bodyVersion: 2, expectedBody: item.body, body: 'AgU=' }],
            designBuilds: [1, 2].map(number => ({ number, expectedManifest: plain, manifest: rekeyed,
                ...(number === 1 ? { decisions: { expected: targetDecisions, replacement: rekeyedDecisions } } : {}),
            })),
            blobs: blobs.map((blob, index) => ({ blobId: blob.blobId, expectedContentSha256: hash(blob.bytes), content: encryptedStages[index]! })),
        }, 'plain', 'e2ee')).toEqual({ status: 'applied' });
        expect(await read()).toMatchObject({ ok: true, value: { content: { t: 'encrypted', c: Buffer.from(picture.bytes).toString('base64') } } });
        expect((await inventory())?.items).toMatchObject([{ designBuilds: [
            { number: 1, manifest: rekeyed, decisions: rekeyedDecisions }, { number: 2, manifest: rekeyed },
        ] }]);
        const converted = await db.artifactDesignBuild.findUniqueOrThrow({
            where: { artifactId_number: { artifactId: artifact.id, number: 1 } },
        });
        expect(converted).toMatchObject({
            decisionVersion: 7,
            storedSizeBytes: BigInt(converted.manifest.byteLength + converted.decisions!.byteLength),
        });
    });

    it('keeps the former head and atomically converts each blob once even when history is full', async ({ onTestFinished }) => {
        vi.stubEnv('HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT', '1');
        onTestFinished(() => vi.unstubAllEnvs());
        const { owner, artifact, blobs, targetRecipient } = await sourceFixture();
        await db.artifact.update({ where: { id: artifact.id }, data: { bodyWrittenBy: owner.id, updatedAt: artifact.updatedAt } });
        const stages = await Promise.all(blobs.map(blob => stageArtifactBlobAccountEncryptionConversion({ accountId: owner.id,
            artifactId: artifact.id, blobId: blob.blobId, content: { t: 'plain', v: Buffer.from(blob.bytes).toString('base64') } })));
        const body = (index: number) => encodePlainArtifactStoredContent({ body: { blobId: blobs[index]!.blobId,
            mime: 'application/octet-stream', sizeBytes: blobs[index]!.bytes.length, sha256: hash(blobs[index]!.bytes) } });
        const comment = await db.discussion.create({ data: { ownerAccountId: owner.id, createdByAccountId: owner.id, encryptionMode: 'e2ee',
            dataEncryptionKey: Uint8Array.of(1), artifactWrappedKey: Uint8Array.of(2), creationLocalId: randomUUID(), creationEqualityEvidenceV1: {},
            titleContent: {}, lastMessageAt: new Date(), anchorArtifactId: artifact.id } });
        const commentKey = () => db.discussion.findUnique({ where: { id: comment.id }, select: { artifactWrappedKey: true } });
        const item = { artifactId: artifact.id, expectedHeaderVersion: 1, expectedBodyVersion: 2,
            expectedDataEncryptionKey: Buffer.from(artifact.dataEncryptionKey).toString('base64'), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ title: 'Binary' }), body: body(0), recipientKeyEnvelopes: [],
            revisions: [{ bodyVersion: 1, expectedBody: Buffer.from(artifact.revisions[0]!.body).toString('base64'), body: body(1) }],
            blobs: blobs.map((blob, index) => ({ blobId: blob.blobId, expectedContentSha256: hash(blob.bytes), content: stages[index]! })) };
        const directive: AccountEncryptionMigrateArtifactsDirective = { action: 'migrate', items: [item] };
        // Equal payload hashes are not authority: another Account's upload id cannot authorize our source locator.
        const other = await sourceFixture();
        const otherBody = (index: number) => encodePlainArtifactStoredContent({ body: { blobId: other.blobs[index]!.blobId,
            mime: 'application/octet-stream', sizeBytes: other.blobs[index]!.bytes.length, sha256: hash(other.blobs[index]!.bytes) } });
        const substituted: AccountEncryptionMigrateArtifactsDirective = { action: 'migrate', items: [{ ...item,
            artifactId: other.artifact.id, expectedDataEncryptionKey: Buffer.from(other.artifact.dataEncryptionKey).toString('base64'),
            body: otherBody(0), revisions: [{ ...item.revisions[0]!, body: otherBody(1) }],
            blobs: item.blobs.map((blob, index) => ({ ...blob, blobId: other.blobs[index]!.blobId })) }] };
        const foreignStages = await prepareArtifactAccountEncryptionConversionBlobs({ accountId: other.owner.id, directive: substituted });
        await expect(inTx(tx => migrateArtifactAccountEncryptionInTx({ tx, accountId: other.owner.id, fromMode: 'e2ee', toMode: 'plain',
            directive: substituted, preparedBlobs: foreignStages }))).resolves.toEqual({ status: 'migration_incomplete' });
        expect((await db.artifact.findUniqueOrThrow({ where: { id: other.artifact.id } })).bodyVersion).toBe(2);
        const preparedBlobs = await prepareArtifactAccountEncryptionConversionBlobs({ accountId: owner.id, directive });
        const migrate = (directive: AccountEncryptionMigrateArtifactsDirective) => inTx(tx => migrateArtifactAccountEncryptionInTx({ tx,
            accountId: owner.id, fromMode: 'e2ee', toMode: 'plain', directive, preparedBlobs }));
        await expect(migrate({ action: 'migrate', items: [{ ...item, blobs: item.blobs.slice(0, 1) }] })).resolves.toEqual({ status: 'migration_incomplete' });
        expect((await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } })).bodyVersion).toBe(2);
        expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(2);
        expect(await commentKey()).toEqual({ artifactWrappedKey: Uint8Array.of(2) });
        await inTx(async tx => {
            expect(await migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id, fromMode: 'e2ee', toMode: 'plain', directive, preparedBlobs })).toEqual({ status: 'applied' });
            await tx.account.update({ where: { id: owner.id }, data: { encryptionMode: 'plain' } });
        });
        expect(await commentKey()).toEqual({ artifactWrappedKey: null });
        const retained = () => db.artifactRevision.findMany({
            where: { artifactId: artifact.id }, orderBy: { bodyVersion: 'asc' },
        });
        expect((await retained()).map(({ bodyVersion, blobId }) => ({ bodyVersion, blobId }))).toEqual([
            { bodyVersion: 1, blobId: blobs[1]!.blobId },
            { bodyVersion: 2, blobId: blobs[0]!.blobId },
        ]);
        const plainHead = await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } });
        expect((await retained())[1]).toMatchObject({
            body: plainHead.body, bodyWrittenBy: owner.id, createdAt: artifact.updatedAt,
        });
        const storedBlobs = await db.artifactBlob.findMany({ where: { artifactId: artifact.id } });
        expect(storedBlobs).toHaveLength(blobs.length);
        const physicalBytes = storedBlobs.reduce((sum, blob) => sum + Number(blob.storedSizeBytes), 0);
        const revisionBytes = (await retained()).reduce((sum, revision) => sum + revision.body.byteLength, 0);
        expect((await inTx(tx => readArtifactStoredSizesInTx(tx, [artifact.id]))).get(artifact.id))
            .toBe(plainHead.header.byteLength + plainHead.body.byteLength + revisionBytes + physicalBytes);

        for (const [index, blob] of blobs.entries()) {
            await expect(readArtifactBlob({ actorAccountId: owner.id, artifactId: artifact.id, blobId: blob.blobId })).resolves.toMatchObject({ ok: true,
                value: { blobId: blob.blobId, content: { t: 'plain', v: Buffer.from(blob.bytes).toString('base64') } } });
            await cancelArtifactBlobAccountEncryptionConversion({ accountId: owner.id, uploadId: stages[index]!.uploadId });
            await expect(files.readPrivateFile(artifactConversionBlobKey(artifact.id, blob.blobId, stages[index]!.uploadId))).resolves.toBeInstanceOf(Uint8Array);
        }
        const replay = await prepareArtifactAccountEncryptionConversionBlobs({ accountId: owner.id, directive });
        await expect(inTx(tx => matchArtifactAccountEncryptionMigrationPostStateInTx({ tx, accountId: owner.id, toMode: 'plain', directive,
            preparedBlobs: replay }))).resolves.toEqual({ status: 'matched' });
        const tampered: AccountEncryptionMigrateArtifactsDirective = { action: 'migrate', items: [{ ...item,
            blobs: item.blobs.map(blob => ({ ...blob, content: { ...blob.content, contentSha256: '0'.repeat(64) } })) }] };
        const unverified = await prepareArtifactAccountEncryptionConversionBlobs({ accountId: owner.id, directive: tampered });
        await expect(inTx(tx => matchArtifactAccountEncryptionMigrationPostStateInTx({ tx, accountId: owner.id, toMode: 'plain', directive: tampered,
            preparedBlobs: unverified }))).resolves.toEqual({ status: 'mismatch' });
        await cleanupRejectedArtifactBlobUploads(owner.id);
        expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);

        // The same owner performs the reverse transition without requiring a plaintext Account data key.
        const ciphertexts = blobs.map(blob => Uint8Array.of(0, 255, 7, ...blob.bytes));
        const encryptedStages = await Promise.all(blobs.map((blob, index) => stageArtifactBlobAccountEncryptionConversion({ accountId: owner.id,
            artifactId: artifact.id, blobId: blob.blobId, content: { t: 'encrypted', c: Buffer.from(ciphertexts[index]!).toString('base64') } })));
        const reverse: AccountEncryptionMigrateArtifactsDirective = { action: 'migrate', items: [{ ...item,
            expectedHeaderVersion: 2, expectedBodyVersion: 3, expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            dataEncryptionKey: await sealArtifactKey(targetRecipient),
            header: Buffer.from([2, 4]).toString('base64'), body: Buffer.from([2, 5]).toString('base64'),
            revisions: (await retained()).map(revision => ({
                bodyVersion: revision.bodyVersion, expectedBody: body(revision.bodyVersion === 1 ? 1 : 0),
                body: Buffer.from([2, 5 + revision.bodyVersion]).toString('base64'),
            })),
            blobs: blobs.map((blob, index) => ({ blobId: blob.blobId, expectedContentSha256: hash(blob.bytes), content: encryptedStages[index]! })) }] };
        const reversePrepared = await prepareArtifactAccountEncryptionConversionBlobs({ accountId: owner.id, directive: reverse });
        await inTx(async tx => {
            expect(await migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id, fromMode: 'plain', toMode: 'e2ee', directive: reverse,
                preparedBlobs: reversePrepared, targetRecipient })).toEqual({ status: 'applied' });
            await tx.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee' } });
        });
        const encryptedHead = await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } });
        expect(encryptedHead.dataEncryptionKey).not.toEqual(artifact.dataEncryptionKey);
        for (const edit of [
            { header: { bytes: artifact.header, expectedVersion: artifact.headerVersion } },
            { body: { bytes: artifact.body, expectedVersion: artifact.bodyVersion } },
        ]) {
            await expect(updateArtifact({ actorUserId: owner.id, artifactId: artifact.id, ...edit }))
                .resolves.toMatchObject({ ok: false, error: 'version-mismatch', current: { headerVersion: 3, bodyVersion: 4 } });
        }
        expect(await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } })).toEqual(encryptedHead);
        for (const [index, blob] of blobs.entries()) await expect(readArtifactBlob({ actorAccountId: owner.id, artifactId: artifact.id,
            blobId: blob.blobId })).resolves.toMatchObject({ ok: true, value: { blobId: blob.blobId,
                content: { t: 'encrypted', c: Buffer.from(ciphertexts[index]!).toString('base64') } } });
    });

    it('erases live staged private bytes with the Account without treating them as public files', async () => {
        const { owner, artifact, blobs } = await sourceFixture();
        const blob = blobs[0]!;
        const stage = await stageArtifactBlobAccountEncryptionConversion({ accountId: owner.id, artifactId: artifact.id,
            blobId: blob.blobId, content: { t: 'plain', v: Buffer.from(blob.bytes).toString('base64') } });
        const key = artifactConversionBlobKey(artifact.id, blob.blobId, stage.uploadId);
        await expect(files.readPrivateFile(key)).resolves.toBeInstanceOf(Uint8Array);
        await expect(deleteAccountForErasure({ accountId: owner.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(files.readPrivateFile(key)).rejects.toThrow();
        expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
    });

    it('cancels a stage after its Artifact is deleted and retains failed private deletion for retry', async () => {
        const { owner, artifact, blobs } = await sourceFixture();
        const stage = await stageArtifactBlobAccountEncryptionConversion({ accountId: owner.id, artifactId: artifact.id,
            blobId: blobs[0]!.blobId, content: { t: 'plain', v: 'AP8M' } });
        const key = artifactConversionBlobKey(artifact.id, blobs[0]!.blobId, stage.uploadId);
        await expect(deleteArtifact({ actorUserId: owner.id, artifactId: artifact.id })).resolves.toMatchObject({ ok: true });
        expect(await db.artifact.findUnique({ where: { id: artifact.id } })).toBeNull();
        const deletion = vi.spyOn(files, 'deletePrivateFile').mockRejectedValueOnce(new Error('Deletion unavailable'));
        try { await expect(cancelArtifactBlobAccountEncryptionConversion({ accountId: owner.id, uploadId: stage.uploadId })).rejects.toThrow(); }
        finally { deletion.mockRestore(); }
        const custody = await db.uploadedFile.findMany({ where: { accountId: owner.id } });
        expect(custody).toHaveLength(1);
        expect(custody[0]!.reuseKey).toMatch(/^artifact-blob-rejected-v1:/);
        await cleanupRejectedArtifactBlobUploads(owner.id);
        await expect(files.readPrivateFile(key)).rejects.toThrow();
        expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
    });

    it('surrenders failed stage writes to rejected cleanup custody even when private deletion also fails', async () => {
        const { owner, artifact, blobs } = await sourceFixture();
        const write = files.writePrivateFile;
        const upload = vi.spyOn(files, 'writePrivateFile').mockImplementationOnce(async (key, bytes) => { await write(key, bytes); throw new Error('Write acknowledgement lost'); });
        const deletion = vi.spyOn(files, 'deletePrivateFile').mockRejectedValueOnce(new Error('Deletion unavailable'));
        try {
            await expect(stageArtifactBlobAccountEncryptionConversion({ accountId: owner.id, artifactId: artifact.id,
                blobId: blobs[0]!.blobId, content: { t: 'plain', v: 'AP8M' } })).rejects.toThrow('Write acknowledgement lost');
        } finally { upload.mockRestore(); deletion.mockRestore(); }
        const custody = await db.uploadedFile.findMany({ where: { accountId: owner.id } });
        expect(custody).toHaveLength(1);
        expect(custody[0]!.reuseKey).toMatch(/^artifact-blob-rejected-v1:/);
        await expect(files.readPrivateFile(custody[0]!.path)).resolves.toBeInstanceOf(Uint8Array);
        await cleanupRejectedArtifactBlobUploads(owner.id);
        await expect(files.readPrivateFile(custody[0]!.path)).rejects.toThrow();
        expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
    });

    it.each([false, true])('erases the Account during a held conversion write; the late write removes its own file (write fails: %s)', async writeFails => {
        const { owner, artifact, blobs } = await sourceFixture();
        let releaseWrite!: () => void;
        let startedWrite!: () => void;
        const gate = new Promise<void>(resolve => { releaseWrite = resolve; });
        const started = new Promise<void>(resolve => { startedWrite = resolve; });
        const originalWrite = files.writePrivateFile;
        const pendingWrite = vi.spyOn(files, 'writePrivateFile').mockImplementationOnce(async (key, bytes) => {
            startedWrite(); await gate; await originalWrite(key, bytes);
            if (writeFails) throw new Error('Write acknowledgement lost');
        });
        const operation = stageArtifactBlobAccountEncryptionConversion({ accountId: owner.id, artifactId: artifact.id,
            blobId: blobs[0]!.blobId, content: { t: 'plain', v: 'AP8M' } });
        const settled = operation.then(value => ({ value }), error => ({ error: error as unknown }));
        try {
            await started;
            const custody = await db.uploadedFile.findMany({ where: { accountId: owner.id } });
            expect(custody).toHaveLength(1);
            await expect(deleteAccountForErasure({ accountId: owner.id })).resolves.toMatchObject({ status: 'deleted' });
            expect(await db.account.findUnique({ where: { id: owner.id } })).toBeNull();
            releaseWrite();
            expect(await settled).toHaveProperty('error');
            await expect(files.readPrivateFile(custody[0]!.path)).rejects.toThrow();
            expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
        } finally { releaseWrite(); await settled; pendingWrite.mockRestore(); }
    });
});
