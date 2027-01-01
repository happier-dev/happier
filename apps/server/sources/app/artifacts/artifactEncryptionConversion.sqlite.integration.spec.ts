import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent, openEncryptedDataKeyEnvelopeV1,
    openSessionDataKeyBundleV0, sealEncryptedDataKeyEnvelopeV1, sealSessionDataKeyBundleV0,
    type AccountEncryptionMigrateArtifactsDirective } from '@happier-dev/protocol';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey, type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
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
import { acceptArtifactBodyRevision, listArtifactBodyRevisions } from './artifactRevisionService';
import { createArtifact, migrateArtifactAccountEncryptionInTx, matchArtifactAccountEncryptionMigrationPostStateInTx, deleteArtifact, updateArtifact } from './artifactWriteService';
import { deleteArtifactDesignBuild } from './artifactDesignBuildDelete';
import { readArtifactStoredSizesInTx } from './artifactStorageService';
import { readArtifactAccountEncryptionMigrationInventoryInTx } from './artifactAccountEncryptionMigrationInventory';
import { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';

describe('Artifact private-byte Account conversion (real SQLite and private storage)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-artifact-conversion-', initEncrypt: true, initFiles: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: 'server_sealed', HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '1' } }); }, 180_000);
    beforeEach(() => harness.resetEnv());
    afterAll(async () => { if (harness) await harness.close(); });
    const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    /** The Artifact key envelope today's App and CLI write: sealed to the Account's current recipient. */
    const sealArtifactKey = async (recipient: VerifiedOtherResourceRecipientV1) => (await sealAccountRecipientDataKey({
        recipient: { kind: 'other', recipient }, purpose: 'artifact', dataKey: randomBytes(32), randomBytes })).encryptedDataKey;

    it.each([
        { fromMode: 'plain', toMode: 'e2ee', marker: 81 },
        { fromMode: 'e2ee', toMode: 'plain', marker: 82 },
    ] as const)('preserves acceptance on the newest version across $fromMode to $toMode conversion', async ({ fromMode, toMode, marker }) => {
        const owner = await createAccountPqMigrationRecipient(fromMode, marker);
        const binding = await inTx(tx => readAccountPqModeConversionBindingInTx(tx, owner.id, owner.enrollment));
        if (!binding) throw new Error('Missing conversion recipient');
        const targetRecipient = projectVerifiedOtherResourceRecipientV1(binding.binding);
        const artifactId = randomUUID();
        const header = { title: 'Returned document' };
        const firstBody = { body: 'First draft' };
        const headBody = { body: 'Final draft' };
        const dataKey = randomBytes(32);
        const wrapped = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: targetRecipient },
            purpose: 'artifact', dataKey, randomBytes });
        const plainBytes = (content: object) => Buffer.from(encodePlainArtifactStoredContent(content), 'base64');
        const encryptedBytes = async (content: object) => Buffer.from(await sealSessionDataKeyBundleV0(content, dataKey));
        const encodeSource = fromMode === 'plain' ? plainBytes : encryptedBytes;
        const encodeTarget = toMode === 'plain' ? plainBytes : encryptedBytes;
        const sourceKey = fromMode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : wrapped.encryptedDataKey;
        const targetKey = toMode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : wrapped.encryptedDataKey;
        const sourceFirstBody = await encodeSource(firstBody);
        const sourceHeadBody = await encodeSource(headBody);
        const artifact = { actorUserId: owner.id, artifactId };
        expect(await createArtifact({ ...artifact, header: await encodeSource(header), body: sourceFirstBody,
            dataEncryptionKey: Buffer.from(sourceKey, 'base64'),
            ...(fromMode === 'e2ee' ? { expectedOwnerContentPublicKeyFingerprint: targetRecipient.bindingFingerprint } : {}),
        })).toMatchObject({ ok: true });

        const actor = { kind: 'workflowRun', runId: randomUUID() } as const;
        const accept = (bodyVersion: number) => acceptArtifactBodyRevision({ actorAccountId: owner.id, artifactId, bodyVersion, actor });
        const open = (bodyVersion: number) => listArtifactBodyRevisions({ actorAccountId: owner.id, artifactId, bodyVersion, includeAcceptance: true });
        const first = await accept(1);
        expect(first).toMatchObject({ ok: true });
        expect(await updateArtifact({ ...artifact, expectedHeaderVersion: 1, body: { expectedVersion: 1, bytes: sourceHeadBody },
            }))
            .toMatchObject({ ok: true, body: { version: 2 } });
        expect(await open(2)).toMatchObject({ ok: true, revisions: [{ bodyVersion: 2, acceptance: null }] });
        const head = await accept(2);
        if (!first.ok || !head.ok) throw new Error('Could not record acceptance for the retained revision and the head');
        const storedAcceptances = () => db.artifactRevisionAcceptance.findMany({ where: { artifactId }, orderBy: { bodyVersion: 'asc' } });
        const before = await storedAcceptances();
        expect(before).toMatchObject([1, 2].map(bodyVersion => ({
            bodyVersion, acceptedBy: owner.id, actorKind: actor.kind, actorId: actor.runId,
        })));

        const directive: AccountEncryptionMigrateArtifactsDirective = { action: 'migrate', items: [{
            artifactId, expectedHeaderVersion: 1, expectedBodyVersion: 2, expectedDataEncryptionKey: sourceKey,
            header: (await encodeTarget(header)).toString('base64'), body: (await encodeTarget(headBody)).toString('base64'),
            dataEncryptionKey: targetKey, recipientKeyEnvelopes: [], blobs: [], revisions: [{ bodyVersion: 1,
                expectedBody: sourceFirstBody.toString('base64'), body: (await encodeTarget(firstBody)).toString('base64') }],
        }] };
        await inTx(async tx => {
            expect(await migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.id, fromMode, toMode, directive, targetRecipient }))
                .toEqual({ status: 'applied' });
            await tx.account.update({ where: { id: owner.id }, data: { encryptionMode: toMode } });
        });
        expect(await inTx(tx => matchArtifactAccountEncryptionMigrationPostStateInTx({ tx, accountId: owner.id, toMode, directive })))
            .toEqual({ status: 'matched' });
        expect(await storedAcceptances()).toEqual(before);
        expect(await open(1)).toMatchObject({ ok: true, revisions: [{ bodyVersion: 1, acceptance: first.acceptance }] });
        expect(await open(2)).toMatchObject({ ok: true, revisions: [{ bodyVersion: 2, acceptance: head.acceptance }] });
    });

    it('saves a Version under its author’s Account and retains the other Project’s reference after losing access', async () => {
        const author = await createAccountPqMigrationRecipient('e2ee', 71);
        const projectOwner = await createAccountPqMigrationRecipient('e2ee', 72);
        await makeShareEligibleForTest(projectOwner.id, author.id);
        await makeShareEligibleForTest(author.id, projectOwner.id);
        const serverId = await getOrCreateServerIdentityId();
        const headers = (accountId: string) => ({ 'x-test-user-id': accountId,
            'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) });

        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); projectSourceRoutes(app); artifactsRoutes(app); }, async app => {
            const project = await app.inject({ method: 'POST', url: '/v1/projects/sources', headers: headers(projectOwner.id),
                payload: { serverId, requestKey: randomUUID(), name: 'Shared Version Project',
                    audience: [{ principal: { kind: 'account', accountId: author.id }, level: 'view' }] } });
            expect(project.statusCode, project.body).toBe(200);
            const source = project.json().source;
            const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.id,
                createdByAccountId: projectOwner.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'members',
                contentHeaderVersion: 1, contentBodyVersion: 1 } });
            const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [author.id]))).get(author.id)?.recipient;
            if (!recipient) throw new Error('Missing author key');
            const artifactId = randomUUID();
            const artifactUrl = `/v1/artifacts/${artifactId}`;
            const dataKey = randomBytes(32);
            const { encryptedDataKey } = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient },
                purpose: 'artifact', dataKey, randomBytes });
            const header = { kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, environmentId: environment.id, title: 'Private Version' };
            const draft = { title: header.title, sentence: null, choices: [] };
            const staged = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(author.id),
                payload: { id: artifactId, kind: DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1, dataEncryptionKey: encryptedDataKey, expectedOwnerContentPublicKeyFingerprint: recipient.bindingFingerprint,
                    header: Buffer.from(await sealSessionDataKeyBundleV0(header, dataKey)).toString('base64'),
                    body: Buffer.from(await sealSessionDataKeyBundleV0({ body: JSON.stringify(draft) }, dataKey)).toString('base64') } });
            expect(staged.statusCode, staged.body).toBe(200);
            const grant = await app.inject({ method: 'PUT', url: `${artifactUrl}/access/grants`, headers: headers(author.id),
                payload: { artifactId, principal: { kind: 'account', accountId: projectOwner.id }, accessLevel: 'admin' } });
            expect(grant.statusCode, grant.body).toBe(200);

            const key = 'private-version';
            const save = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                serverId, environmentId: environment.id, key, expectedRevision: null,
                content: { artifactId, headerVersion: staged.json().headerVersion, bodyVersion: staged.json().bodyVersion },
            });
            const saved = await app.inject({ method: 'POST', url: save.path, headers: headers(author.id), payload: save.body as object });
            expect(saved.statusCode, saved.body).toBe(200);
            const readAsAuthor = () => app.inject({ method: 'GET', url: artifactUrl, headers: headers(author.id) });
            const before = await readAsAuthor();
            expect(before.statusCode, before.body).toBe(200);
            const revoked = await app.inject({ method: 'PATCH', url: `/v1/projects/sources/${source.id}`,
                headers: headers(projectOwner.id), payload: { serverId, sourceId: source.id,
                    expectedRevision: source.revision, patch: { audience: [] } } });
            expect(revoked.statusCode, revoked.body).toBe(200);
            const after = await readAsAuthor();
            expect(after.statusCode, after.body).toBe(404);

            const version = await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: {
                environmentId: environment.id, key,
            } }, include: { environment: true } });
            expect(version).toMatchObject({ createdByAccountId: author.id, contentArtifactId: artifactId,
                environment: { projectSourceId: source.id, createdByAccountId: projectOwner.id } });
            expect(await db.artifact.findUniqueOrThrow({ where: { id: artifactId } })).toMatchObject({
                accountId: author.id, ownerTeamId: null, kind: DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1,
            });
            expect(await db.artifactGrant.findFirst({ where: { artifactId, accountId: projectOwner.id } }))
                .toMatchObject({ accessLevel: 'admin' });
        });
    });

    it.each(['account', 'team', 'other account', 'other account with deploy access', 'other account with only Source access', 'other account with deleted Environment'] as const)('keeps %s deployment content readable across both Account encryption switches and preserves older receipts', async scope => {
        const owner = await createAccountPqMigrationRecipient('e2ee', { account: 47, team: 48, 'other account': 49,
            'other account with deploy access': 51, 'other account with only Source access': 55, 'other account with deleted Environment': 52 }[scope]);
        const team = scope === 'team' ? await db.team.create({ data: { name: 'Deployment conversion Team' } }) : null;
        const foreignMarker = { 'other account': 50, 'other account with deploy access': 53,
            'other account with only Source access': 56, 'other account with deleted Environment': 54 }[scope as
                'other account' | 'other account with deploy access' | 'other account with only Source access' | 'other account with deleted Environment'];
        const foreignOwner = foreignMarker ? await createAccountPqMigrationRecipient('e2ee', foreignMarker) : null;
        const authorCanDeploy = scope === 'other account with deploy access';
        const authorHasSource = authorCanDeploy || scope === 'other account with only Source access';
        const deletedEnvironment = scope === 'other account with deleted Environment';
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
        if (authorHasSource) await makeShareEligibleForTest(projectOwner.id, owner.id);
        const source = await inTx(tx => createProjectSourceInTx(tx, projectOwner.id,
            { serverId, requestKey: randomUUID(), name: 'Deployment conversion', audience: authorHasSource
                ? [{ principal: { kind: 'account', accountId: owner.id }, level: 'view' }] : [],
                ...(team ? { owner: { kind: 'team', teamId: team.id } } : {}) }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: projectOwner.id, metadata: '{}', installationId: randomUUID() } });
        type Items = Extract<AccountEncryptionMigrateArtifactsDirective, { action: 'migrate' }>['items'];
        const items: Items = [];
        const returnItems: Items = [];
        async function content(kind: string, authorStored = false) {
            const artifactOwner = authorStored ? owner : projectOwner;
            const recipient = !authorStored && foreignRecipient ? foreignRecipient : targetRecipient;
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
            if (authorStored && foreignOwner && foreignRecipient) {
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
                returnItems.push({ ...common, recipientKeyEnvelopes: deletedEnvironment && kind === DEPLOYMENT_VERSION_ARTIFACT_KIND_V1
                    ? [] : recipientKeyEnvelopes, expectedHeaderVersion: 3, expectedBodyVersion: 3, expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    header: encryptedHeader.toString('base64'), body: encryptedBody.toString('base64'), dataEncryptionKey: encryptedDataKey });
            }
            return { contentArtifactId: artifact.id, contentHeaderVersion: 2, contentBodyVersion: 3 };
        }

        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
            createdByAccountId: projectOwner.id, protection: 'nonProduction', purpose: 'standard',
            deployerMode: authorCanDeploy ? 'members' : 'managers', controllerMachineId: machine.id, ...await content('deployment-environment.v1') } });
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
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); projectSourceRoutes(app); artifactsRoutes(app); }, async app => {
            const artifactUrl = `/v1/artifacts/${versionContent.contentArtifactId}`;
            const inventoryUrl = '/v1/account/encryption/artifacts';
            const protocolHeaders = { 'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) };
            const asAuthor = { ...protocolHeaders, 'x-test-user-id': owner.id };
            const expectProjectOwnerCanOpenVersion = async (mode: 'plain' | 'e2ee') => {
                if (!foreignOwner) return;
                const read = await app.inject({ method: 'GET', url: artifactUrl,
                    headers: { ...protocolHeaders, 'x-test-user-id': foreignOwner.id } });
                expect(read.statusCode, read.body).toBe(200);
                const wire = read.json();
                if (mode === 'plain') {
                    expect(decodePlainArtifactStoredContent(wire.body)).toEqual({ body: '{}' });
                } else {
                    const localRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(
                        deriveAccountContentRootV2(foreignOwner.recoverySecret)));
                    const dataKey = openEncryptedDataKeyEnvelopeV1({ envelope: Buffer.from(wire.dataEncryptionKey, 'base64'),
                        recipient: localRecipient, purpose: 'artifact', kem: await loadXWingDraft11() });
                    if (!dataKey) throw new Error('Project owner could not open the Version key');
                    expect(await openSessionDataKeyBundleV0(Buffer.from(wire.body, 'base64'), dataKey))
                        .toEqual({ status: 'authenticated', value: { body: '{}' } });
                }
            };
            const expectOrdinaryAuthorAccess = async () => {
                if (!foreignOwner) return;
                const read = await app.inject({ method: 'GET', url: artifactUrl, headers: asAuthor });
                expect(read.statusCode, read.body).toBe(authorCanDeploy ? 200 : 404);
                if (!authorCanDeploy) {
                    const census = await app.inject({ method: 'GET', url: `${artifactUrl}/access/recipients`, headers: asAuthor });
                    expect(census.statusCode, census.body).toBe(404);
                }
            };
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
                await expectRead(url, { environment: { id: environment.id, ...projectHead,
                    revision: environment.revision + projectHead.contentHeaderVersion - 2 } });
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
            await expectProjectOwnerCanOpenVersion('e2ee');
            if (deletedEnvironment) {
                await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { deletedAt: new Date() } });
            }
            await expectOrdinaryAuthorAccess();
            const initialWake = await viewerWake();
            await convert('e2ee', 'plain', items);
            if (!deletedEnvironment) {
                await expectDeploymentReads(3, 3);
                await expectProjectOwnerCanOpenVersion('plain');
            }
            await expectOrdinaryAuthorAccess();
            const plainWake = await viewerWake();
            const inventory = await app.inject({ method: 'GET', url: inventoryUrl,
                headers: asAuthor });
            expect(inventory.statusCode, inventory.body).toBe(200);
            const versionRow = inventory.json().items.find((row: { id: string }) => row.id === versionContent.contentArtifactId);
            expect(versionRow.kindHint).toBe(DEPLOYMENT_VERSION_ARTIFACT_KIND_V1);
            expect(versionRow.migrationRecipients.map((row: { recipientAccountId: string }) => row.recipientAccountId).sort())
                .toEqual((deletedEnvironment ? [] : [projectOwner.id, ...(authorHasSource ? [owner.id] : []), ...(team && viewer ? [viewer.id] : [])]).sort());
            if (foreignOwner) {
                const otherInventory = await app.inject({ method: 'GET', url: inventoryUrl,
                    headers: { 'x-test-user-id': foreignOwner.id } });
                expect(otherInventory.statusCode, otherInventory.body).toBe(200);
                expect(otherInventory.json().items).not.toContainEqual(expect.objectContaining({ id: versionContent.contentArtifactId }));
            }
            await convert('plain', 'e2ee', returnItems);
            if (!deletedEnvironment) {
                await expectDeploymentReads(4, 3);
                await expectProjectOwnerCanOpenVersion('e2ee');
            }
            await expectOrdinaryAuthorAccess();
            if (scope === 'account') {
                const lateHostedEventsWrite = await app.inject({ method: 'POST', url: `${url}/telemetry`,
                    headers: { 'x-test-user-id': projectOwner.id },
                    payload: { serverId, environmentId: environment.id, expectedRevision: environment.revision,
                        hostedEvents: false, sealedContent: { body: returnItems[0]!.body } } });
                expect(lateHostedEventsWrite.statusCode, lateHostedEventsWrite.body).toBe(409);
                expect(lateHostedEventsWrite.json()).toMatchObject({ ok: false, error: 'deployment_conflict' });
            }
            if (viewer && !deletedEnvironment) {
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
        expect(await convert()).toMatchObject({ status: 'migration_incomplete' });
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
            .toMatchObject({ bodyVersion: 1, lastUpdateOperation: null, bodyWrittenBy: 'somebody-else' });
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
        expect(await convert(directive)).toMatchObject({ status: 'migration_incomplete' });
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
        expect(await convert({ ...item, designBuilds: buildTransfers.slice(0, 1) }, 'e2ee', 'plain')).toMatchObject({ status: 'migration_incomplete' });
        const staleDecisionTransfers = buildTransfers.map(build => build.decisions ? { ...build, decisions: {
            ...build.decisions, expected: { t: 'encrypted' as const, c: 'AgQ=' },
        } } : build);
        expect(await convert({ ...item, designBuilds: staleDecisionTransfers }, 'e2ee', 'plain'))
            .toMatchObject({ status: 'migration_incomplete' });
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
        expect(await convert({ ...item, expectedHeaderVersion: 2, expectedBodyVersion: 2,
            expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, dataEncryptionKey: item.expectedDataEncryptionKey,
            header: 'AgQ=', body: 'AgU=',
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

    it('preserves the head edition and atomically converts each blob once even when history is full', async ({ onTestFinished }) => {
        vi.stubEnv('HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT', '1');
        onTestFinished(() => { vi.unstubAllEnvs(); });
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
            directive: substituted, preparedBlobs: foreignStages }))).resolves.toMatchObject({ status: 'migration_incomplete' });
        expect((await db.artifact.findUniqueOrThrow({ where: { id: other.artifact.id } })).bodyVersion).toBe(2);
        const preparedBlobs = await prepareArtifactAccountEncryptionConversionBlobs({ accountId: owner.id, directive });
        const migrate = (directive: AccountEncryptionMigrateArtifactsDirective) => inTx(tx => migrateArtifactAccountEncryptionInTx({ tx,
            accountId: owner.id, fromMode: 'e2ee', toMode: 'plain', directive, preparedBlobs }));
        await expect(migrate({ action: 'migrate', items: [{ ...item, blobs: item.blobs.slice(0, 1) }] })).resolves.toMatchObject({ status: 'migration_incomplete' });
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
        ]);
        const plainHead = await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } });
        expect(plainHead).toMatchObject({
            bodyVersion: 2, headerVersion: 2, bodyWrittenBy: owner.id, updatedAt: artifact.updatedAt,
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
            expectedHeaderVersion: 2, expectedBodyVersion: 2, expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            dataEncryptionKey: await sealArtifactKey(targetRecipient),
            header: Buffer.from([2, 4]).toString('base64'), body: Buffer.from([2, 5]).toString('base64'),
            revisions: (await retained()).map(revision => ({
                bodyVersion: revision.bodyVersion, expectedBody: body(1),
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
        expect(encryptedHead).toMatchObject({
            bodyVersion: 2, headerVersion: 3, bodyWrittenBy: owner.id, updatedAt: artifact.updatedAt,
        });
        expect(encryptedHead.dataEncryptionKey).not.toEqual(artifact.dataEncryptionKey);
        for (const edit of [
            { header: { bytes: artifact.header, expectedVersion: artifact.headerVersion } },
            { body: { bytes: artifact.body, expectedVersion: artifact.bodyVersion } },
        ]) {
            await expect(updateArtifact({ actorUserId: owner.id, artifactId: artifact.id, ...edit }))
                .resolves.toMatchObject({ ok: false, error: 'version-mismatch', current: { headerVersion: 3, bodyVersion: 2 } });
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
