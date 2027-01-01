import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomUUID } from 'node:crypto';
import nacl from 'tweetnacl';
import { createArtifact, updateArtifact } from '@/app/artifacts/artifactWriteService';
import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';
import { deploymentDomainProviderObservationProofPayloadV1 } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { expect, it, vi } from 'vitest';
import { sealArtifactPrivateRevisionMetadata } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { PROJECT_SETUP_ARTIFACT_KIND_V1, PROJECT_SETUP_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/projects/projectSetupV1';
import { sealAccountRecipientDataKey, sealResourceRecipientKeyEnvelopesV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import * as privacyKit from 'privacy-kit';
import { db } from '@/storage/db';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountErasureRoute } from '@/app/api/routes/auth/registerAccountErasureRoute';
import { homeGovernanceRoutes } from '@/app/api/routes/home/homeGovernanceRoutes';
import { HomeGovernanceErrorV1Schema } from '@happier-dev/protocol/home/governance';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, AccountErasurePreviewResponseV1Schema } from '@happier-dev/protocol/auth/accountErasureReview';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { readArtifactRecipientCensusInTx, commitArtifactRecipientKeyEnvelopesInTx, readArtifactForCallerInTx, setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { deleteDeploymentEnvironmentInTx, removeAdmittedDeploymentEnvironmentInTx, unlinkDeploymentTargetInTx } from './deploymentDispositionService';
import { deleteAutomation } from '@/app/automations/automationCrudService';
import { deleteProjectSourceInTx, readProjectSourceInTx, sourceFromRow, updateProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { readProjectDeploymentDefaultsInTx, setProjectDeploymentDefaultsInTx } from '@/app/projects/projectDeploymentDefaultsService';
import { PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_KIND_V1, PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { linkDeploymentTargetInTx, readDeploymentTargetInTx } from './deploymentTargetLinkService';
import { purgeRetiredAccountDeploymentGraphInTx } from './deploymentAccountPurge';
import * as blobFiles from '@/storage/blob/files';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createDeploymentAcceptedExecution, deploymentAcceptedExecutionColumns } from './deploymentAcceptedExecution';
import { projectDeploymentReceiptHeader } from './deploymentService';
import { listDeploymentReceiptsInTx, readDeploymentEnvironmentInTx, readDeploymentReceiptInTx } from './deploymentReadService';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, buildDeploymentAccountChangeV1, DeploymentEnvironmentGetResultV1Schema,
    DeploymentEnvironmentListWithArtifactsResultV1Schema, DeploymentEnvironmentGetWithArtifactsResultV1Schema,
    DeploymentTeardownProofV1Schema,
    DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
    encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { createDeploymentEnvironmentInTx, updateDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { createDeploymentDomainInTx, readDeploymentDomainInTx, removeDeploymentDomainInTx,
    transitionDeploymentDomainInTx } from './deploymentDomainService';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';

function teardownProof(machine: { id: string; installationId: string | null }, retainedProviderResource: boolean) {
    return DeploymentTeardownProofV1Schema.parse({ targetLinkRevision: 1,
        machines: [{ machineId: machine.id, installationId: machine.installationId! }], workloadAbsent: true,
        retainedProviderResource,
        steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain', 'removeRelease', 'withdrawBindings', 'verify'] });
}

/** What the person is told stays outside, from the same read-only decision the preview and the deletion use. */
async function readRemaining(accountId: string) {
    const decision = await inTx(tx => purgeRetiredAccountDeploymentGraphInTx(tx, { accountId, preflight: true }));
    if (decision.status !== 'ok') throw new Error(`Expected admitted erasure ${JSON.stringify(decision)}`);
    return decision.remainingDeployments.map(({ environmentId, place }) => ({ environmentId, place }));
}

/** Real retained graph: the public disposition leaves these Restrict references behind. */
async function fixture(retired: boolean, encryptionMode: 'plain' | 'e2ee' = 'plain', sharedSourceId?: string) {
    const account = await db.account.create({ data: {
        encryptionMode, ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : {}),
    } });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}', installationId: randomUUID() } });
    const source = sharedSourceId
        ? await db.projectSource.findUniqueOrThrow({ where: { id: sharedSourceId } })
        : await db.projectSource.create({ data: {
            createdByAccountId: account.id,
            owner: { kind: 'account', accountId: account.id },
            name: 'Purge',
            audience: [],
            attachments: [],
        } });
    const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: account.id,
        header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
    const content = { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
    const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.id,
        createdByAccountId: account.id, controllerMachineId: machine.id, protection: 'nonProduction',
        purpose: 'standard', deployerMode: 'managers', deletedAt: retired ? new Date() : null, ...content } });
    const link = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
        createdByAccountId: account.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer',
        state: 'configured', revision: retired ? 3 : 1, deletedAt: retired ? new Date() : null,
        machines: { create: [{ machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' }] }, ...content } });
    const requestedAt = new Date();
    const receipt = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
        operation: 'teardown', state: retired ? 'succeeded' : 'running', requestKey: randomUUID(),
        requestedByAccountId: account.id, actionOperationId: randomUUID(), requestedAt, settledAt: retired ? requestedAt : null, ...content,
        ...deploymentAcceptedExecutionColumns(createDeploymentAcceptedExecution({ controller: {
            machineId: machine.id, installationId: machine.installationId! } })),
        ...(retired ? { teardownProof: teardownProof(machine, false) } : {}) } });
    if (!sharedSourceId) await db.projectDeploymentDefaults.create({ data: { projectSourceId: source.id, ...content } });
    await db.deploymentEnvironmentDeployer.create({ data: { environmentId: environment.id, purpose: 'deploy',
        principalKind: 'account', principalId: account.id, createdByAccountId: account.id } });
    if (retired) await db.deploymentDomain.create({ data: { environmentId: environment.id, targetLinkId: link.id,
        createdByAccountId: account.id, state: 'removing', deletedAt: new Date(), ...content } });
    return { account, machine, source, artifact, environment, link, receipt };
}

async function sharedTeamFixture() {
    const owner = await fixture(true);
    const admin = await fixture(true, 'plain', owner.source.id);
    const team = await db.team.create({ data: { name: 'Retired Team', archivedAt: new Date(), memberships: { create: [
        { accountId: owner.account.id, role: 'owner' },
        { accountId: admin.account.id, role: 'admin' },
    ] } } });
    await db.projectSource.update({ where: { id: owner.source.id }, data: {
        owner: { kind: 'team', teamId: team.id }, deletedAt: new Date(),
    } });
    return { owner, admin, team };
}

async function liveTeamDeploymentFixture(otherRole: 'owner' | 'member', contentOwner: 'account' | 'team' = 'team') {
    const author = await db.account.create({ data: { encryptionMode: 'plain' } });
    const colleague = await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'Deployment team', memberships: { create: [
        { accountId: author.id, role: otherRole === 'owner' ? 'admin' : 'owner' },
        { accountId: colleague.id, role: otherRole },
    ] } } });
    const source = await db.projectSource.create({ data: {
        createdByAccountId: author.id, name: 'Deployment source', audience: [], attachments: [],
        owner: { kind: 'team', teamId: team.id },
    } });
    const machine = await db.machine.create({ data: {
        id: randomUUID(), accountId: colleague.id, active: true, installationId: randomUUID(),
        installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
        metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
        dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
    } });
    const adminGrant = teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin', createdByAccountId: author.id });
    await db.machineGrant.create({ data: { machineId: machine.id, ...adminGrant, createdByAccountId: colleague.id } });
    await db.machineGrant.create({ data: { machineId: machine.id, principalKind: 'account', accountId: author.id,
        accessLevel: 'admin', createdByAccountId: colleague.id } });
    const serverId = await getOrCreateServerIdentityId();
    async function saveContent(storedKind: string, kind: string, body: unknown) {
        const created = await createArtifact({ actorUserId: author.id, artifactId: randomUUID(), kind: storedKind,
            ...(contentOwner === 'team' ? { owner: { kind: 'team', teamId: team.id } as const } : {}),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Team deployment' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(body) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!created.ok) throw new Error(created.error);
        await db.artifactGrant.create({ data: { artifactId: created.artifact.id, ...adminGrant } });
        return { contentArtifactId: created.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
    }
    const content = await saveContent(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'deployment-environment.v1',
        { name: 'Environment', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' }, bindings: [] });
    const targetContent = await saveContent(DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'deployment-target-link.v1', {});
    const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, author.id, {
        ...content, serverId, projectSourceId: source.id, protection: 'nonProduction', purpose: 'standard',
        requestKey: randomUUID(), deployerMode: 'managers', controllerMachineId: machine.id,
        firstTargetLink: { ...targetContent,
            machines: [{ machineId: machine.id, installationId: machine.installationId! }] },
    }));
    if (!created.ok || !created.runtimeTargetLinkId) throw new Error(JSON.stringify(created));
    const { environmentId, runtimeTargetLinkId: targetLinkId } = created;
    function createReceipt(state: 'running' | 'succeeded', receiptContent?: typeof content) {
        return db.deployment.create({ data: {
            environmentId, targetLinkId, operation: 'deploy', state,
            requestKey: randomUUID(), actionOperationId: randomUUID(), requestedByAccountId: author.id, requestedAt: new Date(),
            settledAt: state === 'succeeded' ? new Date() : null,
            contentHeaderVersion: 0, contentBodyVersion: 0, ...receiptContent,
            ...deploymentAcceptedExecutionColumns(createDeploymentAcceptedExecution({ controller: {
                machineId: machine.id, installationId: machine.installationId!,
            } })),
        } });
    }
    return { author, colleague, team, source, environmentId, targetLinkId, content, targetContent, serverId, createReceipt, saveContent };
}

export function deploymentAccountPurgeCases() {
    it.each(['admin', 'member'] as const)('erases a Team %s, keeping items another member can open and retiring the rest', async departingRole => {
        const f = await liveTeamDeploymentFixture('owner');
        const { accountId } = await createRotatedE2eeAccount();
        const { accountId: continuingMemberId } = await createRotatedE2eeAccount();
        const { accountId: externalGuestId } = await createRotatedE2eeAccount();
        await makeShareEligibleForTest(accountId, externalGuestId);
        const departingMembership = await db.teamMembership.create({ data: {
            teamId: f.team.id, accountId, role: 'admin',
        } });
        await db.teamMembership.create({ data: {
            teamId: f.team.id, accountId: continuingMemberId, role: 'member',
        } });
        const recipients = await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId, continuingMemberId, externalGuestId]));
        const authentication = createPresentUserSessionAccessAuthentication();
        const seal = (id: string, key: Uint8Array, purpose: 'artifact' | 'artifact-provenance' = 'artifact') => sealAccountRecipientDataKey({
            recipient: { kind: 'other', recipient: recipients.get(id)!.recipient },
            purpose, dataKey: key, randomBytes: nacl.randomBytes,
        });
        async function createTeamItem(kind?: string, share?: 'member' | 'guest') {
            const id = randomUUID();
            const key = nacl.randomBytes(32);
            const provenanceKey = nacl.randomBytes(32);
            const wrap = await seal(accountId, key);
            const provenanceWrap = await seal(accountId, provenanceKey, 'artifact-provenance');
            const provenance = await sealArtifactPrivateRevisionMetadata({
                artifactId: id, bodyVersion: 1, mode: 'e2ee',
                provenance: { savedBy: { kind: 'agent', accountId, sessionId: 'creating-session' } },
                sealReaders: async value => privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, key))),
                sealManagers: async value => privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, provenanceKey))),
            });
            if (provenance === null) throw new Error('Expected encrypted Team item revision details');
            expect(await createArtifact({ actorUserId: accountId, artifactId: id, kind,
                owner: { kind: 'team', teamId: f.team.id },
                header: new Uint8Array([1]), body: new Uint8Array([2]),
                dataEncryptionKey: privacyKit.decodeBase64(wrap.encryptedDataKey),
                provenance: privacyKit.decodeBase64(provenance),
                provenanceDataEncryptionKey: privacyKit.decodeBase64(provenanceWrap.encryptedDataKey),
                expectedOwnerContentPublicKeyFingerprint: wrap.recipientContentPublicKeyFingerprint,
                recipientKeyEnvelopes: share === 'member' ? [await seal(continuingMemberId, key)] : [],
                authentication,
            })).toMatchObject({ ok: true });
            if (share === 'guest') {
                const access = { artifactId: id, actorAccountId: accountId, authentication };
                await expect(inTx(tx => setArtifactAccessGrantInTx(tx, { ...access, accessLevel: 'view',
                    principal: { kind: 'account', accountId: externalGuestId },
                }))).resolves.toMatchObject({ ok: true });
                const guestEnvelope = await seal(externalGuestId, key);
                await expect(inTx(tx => commitArtifactRecipientKeyEnvelopesInTx(tx, { ...access,
                    expectedDataEncryptionKey: wrap.encryptedDataKey, recipientKeyEnvelopes: [guestEnvelope],
                }))).resolves.toMatchObject({ ok: true, value: { appliedRecipientAccountIds: [externalGuestId] } });
            }
            return id;
        }
        const settingsId = await createTeamItem(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1);
        const itemId = await createTeamItem();
        const sharedItemId = await createTeamItem(undefined, 'member');
        const guestItemId = await createTeamItem(undefined, 'guest');
        const settings = { contentArtifactId: settingsId, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const before = await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: settings });
        const readItem = (actorAccountId: string, artifactId: string) =>
            inTx(tx => readArtifactForCallerInTx(tx, { actorAccountId, artifactId, authentication }));
        // Only managers can create Team Artifacts. Use the requested role for erasure.
        await db.teamMembership.update({ where: { id: departingMembership.id }, data: { role: departingRole } });
        await expect(readItem(accountId, itemId)).resolves.toMatchObject({ ok: true });
        await expect(readItem(continuingMemberId, sharedItemId)).resolves.toMatchObject({ ok: true });
        await expect(readItem(externalGuestId, guestItemId)).resolves.toMatchObject({ ok: true });
        const homeOwner = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
        let newItemId: string | undefined;
        await withAuthenticatedTestApp(app => {
            registerAccountErasureRoute(app);
            homeGovernanceRoutes(app);
        }, async app => {
            const headers = { 'x-test-user-id': accountId };
            const adminDelete = (reviewedTeamArtifactIds?: string[]) => app.inject({
                method: 'POST', url: '/v1/home/accounts/delete', headers: { 'x-test-user-id': homeOwner.id },
                payload: { accountId, ...(reviewedTeamArtifactIds ? { reviewedTeamArtifactIds } : {}) },
            });
            const selfDelete = (reviewedTeamArtifactIds: string[]) => app.inject({
                method: 'POST', url: ACCOUNT_ERASURE_HTTP_PATH_V1, headers,
                payload: { confirmation: 'DELETE', reviewedTeamArtifactIds },
            });
            const expectReviewRequired = (response: Awaited<ReturnType<typeof adminDelete>>, ids: string[]) => {
                expect(response.statusCode, response.body).toBe(409);
                expect(HomeGovernanceErrorV1Schema.parse(response.json())).toMatchObject({
                    error: 'artifact_key_handoff_required',
                    items: expect.arrayContaining(ids.map(artifactId => ({ artifactId, teamId: f.team.id, kind: expect.anything() }))),
                });
            };
            expectReviewRequired(await adminDelete(), [settingsId]);
            await expect(db.account.findUnique({ where: { id: accountId } })).resolves.toMatchObject({ status: 'active' });
            await expect(db.artifact.findUnique({ where: { id: itemId } })).resolves.toMatchObject({ deletedAt: null });
            const preview = await app.inject({ method: 'GET', url: `${ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1}?teamContentLoss=v1&teamContentItems=v1`, headers });
            expect(preview.statusCode, preview.body).toBe(200);
            const review = AccountErasurePreviewResponseV1Schema.parse(preview.json());
            expect.soft(review.erasureBlocked).toBe(false);
            expect.soft(review.teamEnvironmentsLosingContent).toEqual(expect.arrayContaining([
                { environmentId: f.environmentId, environmentRemoved: true, projectName: f.source.name, environmentContent: settings },
                { artifactId: itemId, teamName: f.team.name },
                { artifactId: settingsId, teamName: f.team.name },
            ]));
            const warned = review.teamEnvironmentsLosingContent ?? [];
            expect.soft(warned).not.toContainEqual({ artifactId: sharedItemId, teamName: f.team.name });
            expect.soft(warned).not.toContainEqual({ artifactId: guestItemId, teamName: f.team.name });
            const legacy = await app.inject({ method: 'GET', url: `${ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1}?teamContentLoss=v1`, headers });
            expect(legacy.statusCode, legacy.body).toBe(200);
            expect.soft(legacy.json().teamEnvironmentsLosingContent).toEqual([
                { environmentId: f.environmentId, environmentRemoved: true, projectName: f.source.name, environmentContent: settings },
            ]);
            // The account can still create an item between preview and confirmation. A Team
            // admin is used to write it, then the original departure role is restored.
            await db.teamMembership.update({ where: { id: departingMembership.id }, data: { role: 'admin' } });
            newItemId = await createTeamItem(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1);
            await db.teamMembership.update({ where: { id: departingMembership.id }, data: { role: departingRole } });
            const reviewed = warned.flatMap(item => 'artifactId' in item ? [item.artifactId] : []);
            expectReviewRequired(await selfDelete(reviewed), [newItemId]);
            await expect(db.account.findUnique({ where: { id: accountId } })).resolves.toMatchObject({ status: 'active' });
            const accepted = [...reviewed, newItemId];
            const deleted = departingRole === 'admin' ? await adminDelete(accepted) : await selfDelete(accepted);
            expect(deleted.statusCode, deleted.body).toBe(200);
            expect(deleted.json()).toMatchObject({ status: 'deleted' });
        });
        await expect(db.account.findUnique({ where: { id: accountId } })).resolves.toBeNull();
        await expect.soft(db.artifact.count({ where: { id: { in: [settingsId, itemId, newItemId!] } } })).resolves.toBe(0);
        await expect(db.deploymentEnvironment.findUnique({ where: { id: f.environmentId } })).resolves.toMatchObject({
            deletedAt: expect.any(Date), revision: before.revision + 1, contentArtifactId: null,
        });
        await expect(db.deploymentTargetLink.findUnique({ where: { id: f.targetLinkId } })).resolves.toMatchObject({
            deletedAt: expect.any(Date), ...f.targetContent,
        });
        await expect(db.artifact.findUnique({ where: { id: sharedItemId } })).resolves.toMatchObject({
            accountId: null, ownerTeamId: f.team.id, deletedAt: null, bodyVersion: 1,
        });
        await expect(readItem(continuingMemberId, sharedItemId)).resolves.toMatchObject({ ok: true });
        await expect(readItem(externalGuestId, guestItemId)).resolves.toMatchObject({ ok: true });
        await expect(db.artifactGrant.findUnique({ where: { artifactId_accountId: {
            artifactId: guestItemId, accountId: externalGuestId,
        } } })).resolves.toMatchObject({ createdByAccountId: null, accessLevel: 'view' });
    });

    it('erases a Team Environment author and preserves Team-owned content for its other manager', async () => {
        const f = await liveTeamDeploymentFixture('owner');
        const receipt = await f.createReceipt('succeeded');
        const read = () => readDeploymentEnvironmentInTx(db, f.colleague.id, { serverId: f.serverId, environmentId: f.environmentId });
        const readContent = (artifactId: string) => inTx(tx => readArtifactForCallerInTx(tx, { actorAccountId: f.colleague.id, artifactId }));
        const retained = { ok: true, environment: { id: f.environmentId, ...f.content },
            targetLinks: [expect.objectContaining({ id: f.targetLinkId })] };
        await expect(read()).resolves.toMatchObject(retained);
        await expect(readContent(f.content.contentArtifactId)).resolves.toMatchObject({ ok: true });
        await expect(readContent(f.targetContent.contentArtifactId)).resolves.toMatchObject({ ok: true });
        const outcome = await deleteAccountForErasure({ accountId: f.author.id });
        expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'deleted' });
        await expect(db.account.findUnique({ where: { id: f.author.id } })).resolves.toBeNull();
        await expect(db.projectSource.findUnique({ where: { id: f.source.id }, select: { createdByAccountId: true, owner: true } }))
            .resolves.toMatchObject({ createdByAccountId: null, owner: { kind: 'team' } });
        await expect(read()).resolves.toMatchObject({
            ...retained, environment: { ...retained.environment, createdByAccountId: null },
            targetLinks: [expect.objectContaining({ id: f.targetLinkId, createdByAccountId: null })],
        });
        await expect(readContent(f.content.contentArtifactId)).resolves.toMatchObject({ ok: true });
        await expect(readContent(f.targetContent.contentArtifactId)).resolves.toMatchObject({ ok: true });
        await expect(db.deployment.findUnique({ where: { id: receipt.id }, select: { requestedByAccountId: true, state: true } }))
            .resolves.toEqual({ requestedByAccountId: null, state: 'succeeded' });
    });

    it('transfers plain Deployment content written on a Team Source, keeping IDs and grants', async () => {
        const f = await liveTeamDeploymentFixture('owner', 'account');
        const receiptContent = await f.saveContent(DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, {});
        const receipt = await f.createReceipt('succeeded', receiptContent);
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.artifactGrant.create({ data: { artifactId: f.targetContent.contentArtifactId, principalKind: 'account',
            accountId: reader.id, createdByAccountId: f.author.id, accessLevel: 'view' } });
        const readReceipt = () => readDeploymentReceiptInTx(db, reader.id, {
            serverId: f.serverId, environmentId: f.environmentId, deploymentId: receipt.id,
        });
        const ids = [f.content.contentArtifactId, f.targetContent.contentArtifactId, receiptContent.contentArtifactId];
        const read = (artifactId: string) => inTx(tx => readArtifactForCallerInTx(tx, {
            actorAccountId: f.colleague.id, artifactId, projectSourceId: f.source.id,
        }));
        const grants = await db.artifactGrant.findMany({ where: { artifactId: { in: ids } }, orderBy: { id: 'asc' } });
        expect(grants).toHaveLength(4);
        await expect(readReceipt()).resolves.toMatchObject({ ok: true, deployment: { id: receipt.id } });
        for (const id of ids) await expect(read(id)).resolves.toMatchObject({ ok: true });

        await expect(deleteAccountForErasure({ accountId: f.author.id })).resolves.toMatchObject({ status: 'deleted' });
        for (const id of ids) {
            await expect(db.artifact.findUnique({ where: { id } })).resolves.toMatchObject({
                id, accountId: null, ownerTeamId: f.team.id, teamEncryptionMode: 'plain', bodyVersion: 1, headerVersion: 1,
            });
            await expect(read(id)).resolves.toMatchObject({ ok: true });
        }
        await expect(db.artifactGrant.findMany({ where: { artifactId: { in: ids } }, orderBy: { id: 'asc' } }))
            .resolves.toEqual(grants.map(grant => ({ ...grant, createdByAccountId: null })));
        await expect(readReceipt()).resolves.toMatchObject({ ok: true, deployment: { id: receipt.id, ...receiptContent } });
    });

    it('transfers content to the lowest Source id and preserves both Teams’ grants', async () => {
        const firstCreated = await liveTeamDeploymentFixture('owner', 'account');
        const other = await liveTeamDeploymentFixture('owner');
        const artifactId = firstCreated.content.contentArtifactId;
        await db.artifactGrant.create({ data: { artifactId,
            ...teamResourceGrantFixture({ teamId: other.team.id, accessLevel: 'admin', createdByAccountId: firstCreated.author.id }) } });
        await db.deploymentEnvironment.update({ where: { id: other.environmentId }, data: firstCreated.content });
        const ownerTeamId = firstCreated.source.id < other.source.id ? firstCreated.team.id : other.team.id;

        await expect(deleteAccountForErasure({ accountId: firstCreated.author.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.artifact.findUnique({ where: { id: artifactId } })).resolves.toMatchObject({ ownerTeamId, accountId: null });
        await expect(db.artifactGrant.findMany({ where: { artifactId }, select: { teamId: true, accessLevel: true } }))
            .resolves.toEqual(expect.arrayContaining([firstCreated.team.id, other.team.id].map(teamId => ({ teamId, accessLevel: 'admin' }))));
        for (const { colleague, source } of [firstCreated, other]) {
            await expect(inTx(tx => readArtifactForCallerInTx(tx, { actorAccountId: colleague.id, artifactId, projectSourceId: source.id })))
                .resolves.toMatchObject({ ok: true, artifact: { id: artifactId } });
        }
    });

    it.each(['historical', 'referenced'] as const)('erases an Account-private %s blob revision', async placement => {
        const fixture = await liveTeamDeploymentFixture('owner', 'account');
        const before = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: fixture.environmentId }, select: { revision: true } });
        const id = fixture.content.contentArtifactId;
        const row = await db.artifact.findUniqueOrThrow({ where: { id } });
        const blob = await db.artifactBlob.create({ data: { id: randomUUID(), artifactId: id,
            storageKey: randomUUID(), encryptionMode: 'plain', storedSizeBytes: 12n } });
        await db.artifactRevision.create({ data: { artifactId: id, bodyVersion: 1, body: row.body, blobId: blob.id } });
        await db.artifact.update({ where: { id }, data: { bodyVersion: 2 } });
        if (placement === 'historical') {
            await db.deploymentEnvironment.update({ where: { id: fixture.environmentId }, data: { contentBodyVersion: 2 } });
        }
        const checked = await inTx(tx => purgeRetiredAccountDeploymentGraphInTx(tx, {
            accountId: fixture.author.id, preflight: true, previewSharedEnvironments: 'counts', previewTeamContentLoss: true, previewTeamComputerLoss: true,
        }));
        expect(checked).toMatchObject({ status: 'ok', teamEnvironmentsLosingOwnComputer: [], teamEnvironmentsLosingContent: placement === 'referenced'
            ? [expect.objectContaining({ environmentId: fixture.environmentId })] : [] });
        const deletePrivateFile = vi.spyOn(blobFiles, 'deletePrivateFile').mockResolvedValue();
        try {
            await expect(deleteAccountForErasure({ accountId: fixture.author.id })).resolves.toMatchObject({ status: 'deleted' });
            expect(deletePrivateFile).toHaveBeenCalledWith(blob.storageKey);
        } finally {
            deletePrivateFile.mockRestore();
        }
        await expect(db.artifactBlob.findUnique({ where: { id: blob.id } })).resolves.toBeNull();
        await expect(db.artifactRevision.findUnique({ where: { artifactId_bodyVersion: { artifactId: id, bodyVersion: 1 } } })).resolves.toBeNull();
        if (placement === 'historical') {
            await expect(db.artifact.findUnique({ where: { id } })).resolves.toMatchObject({ ownerTeamId: fixture.team.id, bodyVersion: 2 });
        }
        await expect(db.deploymentEnvironment.findUnique({ where: { id: fixture.environmentId } })).resolves.toMatchObject({
            contentArtifactId: placement === 'historical' ? id : null,
            revision: placement === 'historical' ? before.revision : before.revision + 1,
        });
    });

    it.each(['environment', 'runtime', 'link', 'domain', 'receipt'] as const)(
        'keeps the Team Project readable after erasing unavailable %s content', async loss => {
            const f = await liveTeamDeploymentFixture('owner', 'account');
            const receiptContent = await f.saveContent(DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, {});
            const receipt = await f.createReceipt('succeeded', receiptContent);
            await db.deploymentTargetLink.update({ where: { id: f.targetLinkId }, data: { activeDeploymentId: receipt.id } });
            const before = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environmentId } });
            const domainContent = await f.saveContent(DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, 'deployment-domain.v1', {});
            const domain = await db.deploymentDomain.create({ data: { environmentId: f.environmentId, targetLinkId: f.targetLinkId,
                createdByAccountId: f.author.id, state: 'active', ...domainContent } });
            const childContent = await f.saveContent(DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'deployment-target-link.v1', {});
            const child = await db.deploymentTargetLink.create({ data: { environmentId: f.environmentId, createdByAccountId: f.author.id,
                role: 'data', sourceKind: 'plugin', pluginId: 'example.deploy', contributionLocalId: 'database',
                targetKind: 'database', state: 'configured', ...childContent } });
            const healthyContent = await f.saveContent(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'deployment-environment.v1',
                { name: 'Healthy', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' }, bindings: [] });
            const healthy = await db.deploymentEnvironment.create({ data: { projectSourceId: f.source.id,
                createdByAccountId: f.colleague.id, purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', ...healthyContent } });
            const automation = await db.automation.create({ data: { accountId: f.colleague.id, name: 'Team schedule',
                enabled: true, deploymentEnvironmentId: f.environmentId, templateCiphertext: '{}' } });
            const affected = { environment: [f.content], runtime: [f.targetContent], link: [childContent], domain: [domainContent],
                receipt: [receiptContent] }[loss];
            for (const { contentArtifactId } of affected) {
                const artifact = await db.artifact.findUniqueOrThrow({ where: { id: contentArtifactId } });
                const blob = await db.artifactBlob.create({ data: { id: randomUUID(), artifactId: contentArtifactId,
                    storageKey: randomUUID(), encryptionMode: 'plain', storedSizeBytes: 12n } });
                await db.artifactRevision.create({ data: { artifactId: contentArtifactId, bodyVersion: 1, body: artifact.body, blobId: blob.id } });
                await db.artifact.update({ where: { id: contentArtifactId }, data: { bodyVersion: 2 } });
            }
            const ends = loss === 'environment' || loss === 'runtime';
            const preview = await inTx(tx => purgeRetiredAccountDeploymentGraphInTx(tx, {
                accountId: f.author.id, preflight: true, previewSharedEnvironments: 'counts', previewTeamContentLoss: true,
            }));
            expect(preview).toMatchObject({ status: 'ok', teamEnvironmentsLosingContent: [{ environmentId: f.environmentId }] });
            if (preview.status !== 'ok') throw new Error('Expected erasure preview');
            expect(preview.teamEnvironmentsLosingContent?.[0]?.environmentRemoved).toBe(ends ? true : undefined);
            const removeFile = vi.spyOn(blobFiles, 'deletePrivateFile').mockResolvedValue();
            try {
                await expect(deleteAccountForErasure({ accountId: f.author.id })).resolves.toMatchObject({ status: 'deleted' });
            } finally { removeFile.mockRestore(); }

            await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
                const query = new URLSearchParams({ serverId: f.serverId, includeArtifacts: 'true' });
                const listQuery = new URLSearchParams(query);
                listQuery.set('projectSourceId', f.source.id);
                const headers = { 'x-test-user-id': f.colleague.id };
                const [list, archivedList, affectedDetail, healthyDetail] = await Promise.all([
                    app.inject({ method: 'GET', url: `/v1/deployments/environments?${listQuery}`, headers }),
                    app.inject({ method: 'GET', url: `/v1/deployments/environments?${listQuery}&includeDeleted=true`, headers }),
                    app.inject({ method: 'GET', url: `/v1/deployments/environments/${f.environmentId}?${query}`, headers }),
                    app.inject({ method: 'GET', url: `/v1/deployments/environments/${healthy.id}?${query}`, headers }),
                ]);
                expect(list.statusCode, list.body).toBe(200);
                const active = DeploymentEnvironmentListWithArtifactsResultV1Schema.parse(list.json());
                expect(active).toMatchObject({ ok: true });
                if (!active.ok) throw new Error('Expected readable active list');
                expect(active.items.map(row => row.id).sort()).toEqual((ends ? [healthy.id] : [healthy.id, f.environmentId]).sort());
                expect(archivedList.statusCode, archivedList.body).toBe(200);
                expect(DeploymentEnvironmentListWithArtifactsResultV1Schema.parse(archivedList.json())).toMatchObject({
                    ok: true, items: expect.arrayContaining([expect.objectContaining({ id: f.environmentId,
                        ...(ends ? { deletedAtMs: expect.any(Number) } : {}) }), expect.objectContaining({ id: healthy.id, ...healthyContent })]),
                });
                expect(affectedDetail.statusCode, affectedDetail.body).toBe(200);
                const detail = DeploymentEnvironmentGetWithArtifactsResultV1Schema.parse(affectedDetail.json());
                expect(detail).toMatchObject({ ok: true, environment: { id: f.environmentId } });
                if (!detail.ok) throw new Error('Expected readable retained detail');
                expect(detail.environment.deletedAtMs).toEqual(ends ? expect.any(Number) : undefined);
                expect(healthyDetail.statusCode, healthyDetail.body).toBe(200);
                expect(DeploymentEnvironmentGetWithArtifactsResultV1Schema.parse(healthyDetail.json())).toMatchObject({
                    ok: true, environment: { id: healthy.id, ...healthyContent },
                    artifacts: [expect.objectContaining({ id: healthyContent.contentArtifactId })],
                });
            });
            await expect(db.deploymentEnvironment.findUnique({ where: { id: f.environmentId } })).resolves.toMatchObject({
                deletedAt: ends ? expect.any(Date) : null, runtimeTargetLinkId: ends ? null : f.targetLinkId, revision: before.revision + 1,
            });
            const change = buildDeploymentAccountChangeV1({
                projectSourceId: f.source.id, environmentId: f.environmentId, revision: before.revision + 1,
            });
            await expect(db.accountChange.findUnique({ where: { accountId_kind_entityId: {
                accountId: f.colleague.id, kind: 'account', entityId: change.entityId,
            } }, select: { hint: true } })).resolves.toEqual({ hint: change.hint });
            await expect(db.deploymentTargetLink.findUnique({ where: { id: f.targetLinkId } })).resolves.toMatchObject({
                deletedAt: ends ? expect.any(Date) : null, detachedAt: ends ? expect.any(Date) : null,
                activeDeploymentId: receipt.id, contentArtifactId: loss === 'runtime' ? null : f.targetContent.contentArtifactId,
            });
            await expect(db.deploymentTargetLink.findUnique({ where: { id: child.id } })).resolves.toMatchObject({
                deletedAt: ends || loss === 'link' ? expect.any(Date) : null,
                contentArtifactId: loss === 'link' ? null : childContent.contentArtifactId,
            });
            await expect(db.deploymentDomain.findUnique({ where: { id: domain.id } })).resolves.toMatchObject({
                deletedAt: ends || loss === 'domain' ? expect.any(Date) : null,
                contentArtifactId: loss === 'domain' ? null : domainContent.contentArtifactId,
            });
            await expect(readDeploymentReceiptInTx(db, f.colleague.id, { serverId: f.serverId,
                environmentId: f.environmentId, deploymentId: receipt.id })).resolves.toMatchObject({
                ok: true, deployment: { id: receipt.id, contentArtifactId: loss === 'receipt' ? null : receiptContent.contentArtifactId },
            });
            await expect(db.automation.findUnique({ where: { id: automation.id } })).resolves.toMatchObject({ enabled: !ends });
        },
    );

    it('retires unattended Deploy with its Account and lets a continuing member enable their own', async () => {
        const f = await liveTeamDeploymentFixture('owner', 'account');
        const create = (accountId: string) => db.automation.create({ data: { accountId,
            name: 'Scheduled Deploy', enabled: true, deploymentEnvironmentId: f.environmentId, templateCiphertext: '{}' } });
        const automation = await create(f.author.id);
        await expect(deleteAccountForErasure({ accountId: f.author.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.automation.findMany({ where: { deploymentEnvironmentId: f.environmentId, enabled: true } })).resolves.toEqual([]);
        await expect(db.automation.findUnique({ where: { id: automation.id } })).resolves.toBeNull();
        const enabled = await create(f.colleague.id);
        await expect(db.automation.findMany({ where: { deploymentEnvironmentId: f.environmentId, enabled: true } })).resolves.toEqual([enabled]);
    });

    it('preserves a retired Environment on a continuing Team without its creator', async () => {
        const f = await liveTeamDeploymentFixture('owner');
        const receipt = await f.createReceipt('succeeded');
        const deletedAt = new Date();
        await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: { deletedAt } });
        await db.deploymentTargetLink.update({ where: { id: f.targetLinkId }, data: { deletedAt } });

        await expect(deleteAccountForErasure({ accountId: f.author.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.deploymentEnvironment.findUnique({ where: { id: f.environmentId } })).resolves.toMatchObject({
            ...f.content, createdByAccountId: null, deletedAt,
        });
        await expect(db.deploymentTargetLink.findUnique({ where: { id: f.targetLinkId } })).resolves.toMatchObject({
            ...f.targetContent, createdByAccountId: null, deletedAt,
        });
        await expect(db.deployment.findUnique({ where: { id: receipt.id } })).resolves.toMatchObject({
            environmentId: f.environmentId, requestedByAccountId: null, state: 'succeeded',
        });
    });

    it('withdraws the departing computer from a live Team Environment and preserves the settled receipt', async () => {
        const f = await liveTeamDeploymentFixture('owner');
        const departing = await db.machine.create({ data: {
            id: randomUUID(), accountId: f.author.id, metadata: '{}', installationId: randomUUID(),
        } });
        const where = { id: f.environmentId };
        await db.deploymentEnvironment.update({ where, data: { controllerMachineId: departing.id, buildMachineId: departing.id,
            edgeMachineId: departing.id, telemetryMachineId: departing.id, telemetryEventsEnabled: true } });
        await db.deploymentTargetLinkMachine.updateMany({ where: { targetLinkId: f.targetLinkId }, data: {
            machineId: departing.id, installationId: departing.installationId!,
        } });
        const pluginContent = await f.saveContent(DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'deployment-target-link.v1', {});
        const plugin = await db.deploymentTargetLink.create({ data: {
            environmentId: f.environmentId, createdByAccountId: f.author.id, sourceKind: 'plugin',
            pluginId: 'target-plugin', contributionLocalId: 'data', targetKind: 'postgres', role: 'data', state: 'configured',
            machineId: departing.id, installationId: departing.installationId, ...pluginContent,
        } });
        const receipt = await f.createReceipt('succeeded');

        await expect(deleteAccountForErasure({ accountId: f.author.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.machine.findUnique({ where: { id: departing.id } })).resolves.toBeNull();
        await expect(db.deploymentEnvironment.findUnique({ where })).resolves.toMatchObject({
            ...f.content, deletedAt: null, controllerMachineId: null, buildMachineId: null, edgeMachineId: null,
            telemetryMachineId: null, telemetryEventsEnabled: false,
        });
        await expect(db.deploymentTargetLink.findUnique({ where: { id: f.targetLinkId }, include: { machines: true } }))
            .resolves.toMatchObject({ ...f.targetContent, deletedAt: null, machines: [] });
        await expect(db.deploymentTargetLink.findUnique({ where: { id: plugin.id } })).resolves.toMatchObject({
            ...pluginContent, deletedAt: null, machineId: null, installationId: null, state: 'none',
        });
        await expect(db.deployment.findUnique({ where: { id: receipt.id } })).resolves.toMatchObject({
            environmentId: f.environmentId, targetLinkId: f.targetLinkId, state: 'succeeded',
        });
        await expect(readDeploymentEnvironmentInTx(db, f.colleague.id, {
            serverId: f.serverId, environmentId: f.environmentId,
        })).resolves.toMatchObject({ ok: true });
    });

    it.each(['deployed', 'linked', 'added a Domain'] as const)('erases a Team member who only %s', async role => {
        const f = await liveTeamDeploymentFixture('owner');
        const contributor = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: f.team.id, accountId: contributor.id, role: 'member' } });
        const receipt = await f.createReceipt('succeeded');
        if (role === 'deployed') {
            await db.deployment.update({ where: { id: receipt.id }, data: { requestedByAccountId: contributor.id } });
        }
        if (role === 'linked') {
            await db.deploymentTargetLink.update({ where: { id: f.targetLinkId }, data: { createdByAccountId: contributor.id } });
        }
        const domain = await db.deploymentDomain.create({ data: { environmentId: f.environmentId, targetLinkId: f.targetLinkId,
            state: 'pending', ...f.targetContent, createdByAccountId: role === 'added a Domain' ? contributor.id : f.author.id } });
        await expect(deleteAccountForErasure({ accountId: contributor.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.deployment.findUnique({ where: { id: receipt.id } })).resolves.toMatchObject({
            requestedByAccountId: role === 'deployed' ? null : f.author.id, state: 'succeeded',
        });
        await expect(db.deploymentTargetLink.findUnique({ where: { id: f.targetLinkId } })).resolves.toMatchObject({
            createdByAccountId: role === 'linked' ? null : f.author.id, contentArtifactId: f.targetContent.contentArtifactId,
        });
        await expect(db.deploymentDomain.findUnique({ where: { id: domain.id } })).resolves.toMatchObject({
            createdByAccountId: role === 'added a Domain' ? null : f.author.id, targetLinkId: f.targetLinkId,
        });
    });

    it('requires an ownership transfer when the last owner of a staffed Team erases their Account', async () => {
        const f = await liveTeamDeploymentFixture('member');
        await expect(deleteAccountForErasure({ accountId: f.author.id }))
            .resolves.toMatchObject({ status: 'failed', code: 'team_owner_transfer_required' });
        await expect(db.account.findUnique({ where: { id: f.author.id }, select: { status: true } }))
            .resolves.toEqual({ status: 'active' });
    });

    it('reports the author’s running Team deploy before reaching the Environment sharing check', async () => {
        const f = await liveTeamDeploymentFixture('owner');
        const receipt = await f.createReceipt('running');
        await expect(deleteAccountForErasure({ accountId: f.author.id })).resolves.toMatchObject({
            status: 'failed', code: 'account_erasure_deployment_cleanup_required',
            blocker: { reason: 'running_work', deploymentId: receipt.id },
        });
        await expect(db.deployment.findUnique({ where: { id: receipt.id }, select: { state: true } }))
            .resolves.toEqual({ state: 'running' });
    });

    it('erases the author of removed Target and Domain content while preserving the colleague’s history', async () => {
        const owner = await fixture(true);
        const author = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Shared deployment', memberships: { create: [
            { accountId: owner.account.id, role: 'owner' }, { accountId: author.id, role: 'admin' },
        ] } } });
        const grant = (createdByAccountId: string) => teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin', createdByAccountId });
        await db.projectSource.update({ where: { id: owner.source.id }, data: { owner: { kind: 'team', teamId: team.id } } });
        const environment = await db.deploymentEnvironment.update({ where: { id: owner.environment.id }, data: { deletedAt: null } });
        const key = installationKeyPairFixture();
        const machineMetadata = {
            active: true,
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
        };
        await db.machine.update({ where: { id: owner.machine.id }, data: { ...machineMetadata, installationMlDsa65PublicKey: new Uint8Array(key.publicKey) } });
        const authorMachine = await db.machine.create({ data: { ...machineMetadata, id: randomUUID(), accountId: author.id,
            installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
        await db.machineGrant.create({ data: { machineId: authorMachine.id, ...grant(author.id) } });
        await db.machineGrant.create({ data: { machineId: owner.machine.id, ...grant(owner.account.id) } });
        await db.machineGrant.create({ data: { machineId: owner.machine.id, principalKind: 'account',
            accountId: author.id, accessLevel: 'admin', createdByAccountId: owner.account.id } });
        const content = async (accountId: string, storedKind: string, kind: string, value: unknown = {}) => {
            const saved = await createArtifact({ actorUserId: accountId, artifactId: randomUUID(), kind: storedKind,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Private deployment content' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(value) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!saved.ok) throw new Error(saved.error);
            await db.artifactGrant.create({ data: { artifactId: saved.artifact.id, ...grant(accountId) } });
            return { contentArtifactId: saved.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const targetContent = await content(author.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'deployment-target-link.v1');
        const domainContent = await content(author.id, DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, 'deployment-domain.v1');
        const ownerContent = await content(owner.account.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
            'deployment-environment.v1', { name: 'Shared Environment', retainPreviousDeployments: 1,
                definition: { kind: 'repository', ref: 'main' }, bindings: [] });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: ownerContent });
        const olderTargetContent = await content(owner.account.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
            'deployment-target-link.v1');
        const ownerDomainContent = await content(owner.account.id, DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, 'deployment-domain.v1');
        await db.deploymentTargetLink.update({ where: { id: owner.link.id }, data: olderTargetContent });
        await db.deployment.update({ where: { id: owner.receipt.id }, data: { contentArtifactId: null } });
        const input = { serverId: await getOrCreateServerIdentityId(), environmentId: environment.id };
        const workload = { machineId: authorMachine.id, installationId: authorMachine.installationId! };
        const replacementWorkload = { machineId: owner.machine.id, installationId: owner.machine.installationId! };
        const missingTarget = { ...input, ...targetContent, contentArtifactId: null, expectedRevision: environment.revision,
            requestKey: randomUUID(), targetId: 'own-server', role: 'runtime' as const, machines: [workload] };
        // @ts-expect-error Exercise an invalid input at the runtime write boundary.
        await expect(inTx(tx => linkDeploymentTargetInTx(tx, author.id, missingTarget))).resolves.toMatchObject({ ok: false, error: 'deployment_content_unavailable' });
        const linked = await inTx(tx => linkDeploymentTargetInTx(tx, author.id, { ...input, ...targetContent,
            expectedRevision: environment.revision, requestKey: randomUUID(), targetId: 'own-server', role: 'runtime', machines: [workload] }));
        if (!linked.ok) throw new Error(JSON.stringify(linked));
        // The native Machine has joined. Model that external effect before admitting its Domain.
        await db.deploymentTargetLinkMachine.update({ where: { targetLinkId_machineId: { targetLinkId: linked.targetLinkId,
            machineId: workload.machineId } }, data: { state: 'active' } });
        const domainInput = { ...input, domainId: randomUUID() };
        const operation = () => ({ requestId: randomUUID(), actionOperationId: randomUUID(), requestKey: randomUUID() });
        const missingDomain = { ...domainInput, ...domainContent, ...operation(), contentArtifactId: null,
            targetLinkId: linked.targetLinkId, expectedRevision: linked.revision, expectedTargetLinkRevision: linked.targetLinkRevision,
            provider: true, placements: [], temporaryOrigin: workload };
        // @ts-expect-error Exercise an invalid input at the runtime write boundary.
        await expect(inTx(tx => createDeploymentDomainInTx(tx, author.id, missingDomain))).resolves.toMatchObject({ ok: false, error: 'deployment_content_unavailable' });
        const added = await inTx(tx => createDeploymentDomainInTx(tx, author.id, {
            ...domainInput, ...domainContent, ...operation(), targetLinkId: linked.targetLinkId,
            expectedRevision: linked.revision, expectedTargetLinkRevision: linked.targetLinkRevision,
            provider: true, placements: [], temporaryOrigin: workload,
        }));
        if (!added.ok) throw new Error(JSON.stringify(added));
        const erase = () => deleteAccountForErasure({ accountId: author.id });

        const removing = await inTx(tx => removeDeploymentDomainInTx(tx, author.id, { ...domainInput, ...operation(),
            expectedRevision: added.revision, expectedDomainRevision: added.domain.revision }));
        if (!removing.ok || !removing.domain.providerPlacement) throw new Error(JSON.stringify(removing));
        const observation = { state: 'removed' as const, placement: removing.domain.providerPlacement };
        const expectedDomainRevision = removing.domain.revision;
        const removed = await inTx(tx => transitionDeploymentDomainInTx(tx, {
            ...domainInput, expectedDomainRevision, observations: [],
            providerObservation: { ...observation, proof: signMachineInstallationProof({ privateKey: key.secretKey,
                payload: deploymentDomainProviderObservationProofPayloadV1({ expectedDomainRevision, observation }) }) },
        }));
        if (!removed.ok) throw new Error(JSON.stringify(removed));
        expect(removed.domain.deletedAtMs).toEqual(expect.any(Number));
        const unlinked = await inTx(tx => unlinkDeploymentTargetInTx(tx, author.id, { ...input, targetLinkId: linked.targetLinkId,
            expectedRevision: removed.revision, expectedTargetLinkRevision: linked.targetLinkRevision, requestKey: randomUUID(), detachKeepRunning: true }));
        if (!unlinked.ok) throw new Error(JSON.stringify(unlinked));

        await db.deployment.update({ where: { id: owner.receipt.id }, data: { targetLinkId: linked.targetLinkId } });
        await expect(erase()).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.machine.findUnique({ where: { id: authorMachine.id } })).resolves.toBeNull();
        await expect(db.account.findUnique({ where: { id: author.id } })).resolves.toBeNull();
        await expect(db.artifact.count({ where: { ownerTeamId: team.id, id: { in: [targetContent.contentArtifactId, domainContent.contentArtifactId] } } })).resolves.toBe(2);
        await expect(db.deploymentTargetLink.findUniqueOrThrow({ where: { id: linked.targetLinkId } })).resolves.toMatchObject({
            createdByAccountId: null, ...targetContent, deletedAt: expect.any(Date),
        });
        await expect(readDeploymentDomainInTx(db, owner.account.id, domainInput)).resolves.toMatchObject({ ok: true,
            domain: { id: domainInput.domainId, targetLinkId: linked.targetLinkId, ...domainContent, deletedAtMs: expect.any(Number) } });
        await expect(db.deploymentDomain.findUniqueOrThrow({ where: { id: domainInput.domainId } })).resolves.toMatchObject({
            createdByAccountId: null, ...domainContent,
        });
        const history = DeploymentEnvironmentGetResultV1Schema.parse(await readDeploymentEnvironmentInTx(db, owner.account.id, input));
        expect(history).toMatchObject({ ok: true, targetLinks: expect.arrayContaining([expect.objectContaining({
            id: linked.targetLinkId, ...targetContent, machines: [], members: [], deletedAtMs: expect.any(Number),
        })]) });
        if (!history.ok) throw new Error(history.error);
        await expect(listDeploymentReceiptsInTx(db, owner.account.id, input)).resolves.toMatchObject({ ok: true,
            items: [expect.objectContaining({ id: owner.receipt.id, targetLinkId: linked.targetLinkId, state: 'succeeded' })] });
        await expect(inTx(tx => createDeploymentDomainInTx(tx, owner.account.id, {
            ...domainInput, ...ownerDomainContent, ...operation(), targetLinkId: linked.targetLinkId,
            expectedRevision: unlinked.revision, expectedTargetLinkRevision: linked.targetLinkRevision,
            provider: true, placements: [], temporaryOrigin: replacementWorkload,
        }))).resolves.toMatchObject({ ok: false, error: 'deployment_conflict' });
        const replacement = await inTx(tx => linkDeploymentTargetInTx(tx, owner.account.id, { ...input, ...olderTargetContent,
            expectedRevision: unlinked.revision, requestKey: randomUUID(), targetId: 'own-server', role: 'runtime', machines: [replacementWorkload] }));
        expect(replacement).toMatchObject({ ok: true });
        if (!replacement.ok) throw new Error(replacement.error);
        await expect(db.deploymentTargetLink.findUniqueOrThrow({ where: { id: replacement.targetLinkId } })).resolves.toMatchObject({
            predecessorTargetLinkId: linked.targetLinkId, contentArtifactId: olderTargetContent.contentArtifactId,
        });
    });

    it('erases the author of the last definition of a colleague’s live Environment', async () => {
        const owner = await fixture(true);
        const author = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Shared Environment', memberships: { create: [
            { accountId: owner.account.id, role: 'owner' }, { accountId: author.id, role: 'admin' },
        ] } } });
        await db.projectSource.update({ where: { id: owner.source.id }, data: { owner: { kind: 'team', teamId: team.id } } });
        const name = 'Colleague Environment';
        const definition = { name, retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' }, bindings: [] };
        async function storeDefinition(accountId: string) {
            const saved = await createArtifact({ actorUserId: accountId, artifactId: randomUUID(),
                kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: name })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(definition) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!saved.ok) throw new Error(saved.error);
            await db.artifactGrant.create({ data: { artifactId: saved.artifact.id,
                ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin', createdByAccountId: accountId }) } });
            return { contentArtifactId: saved.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        }
        const original = await storeDefinition(owner.account.id);
        const replacement = await storeDefinition(author.id);
        const environment = await db.deploymentEnvironment.update({ where: { id: owner.environment.id },
            data: { ...original, deletedAt: null, controllerMachineId: null } });
        const input = { serverId: await getOrCreateServerIdentityId(), environmentId: environment.id };
        const written = await inTx(tx => updateDeploymentEnvironmentInTx(tx, author.id,
            { ...input, ...replacement, expectedRevision: environment.revision }));
        if (!written.ok) throw new Error(JSON.stringify(written));
        const erase = () => deleteAccountForErasure({ accountId: author.id });
        await db.deployment.update({ where: { id: owner.receipt.id }, data: { contentArtifactId: null } });
        await expect(erase()).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.id } })).resolves.toMatchObject({
            createdByAccountId: owner.account.id, ...replacement, deletedAt: null,
        });
        await expect(readDeploymentReceiptInTx(db, owner.account.id, { ...input, deploymentId: owner.receipt.id })).resolves.toMatchObject({
            ok: true, deployment: { id: owner.receipt.id },
        });
    });

    it.each(['current manager', 'current member', 'stale manager', 'no envelope'] as const)('settles encrypted Team setup custody with %s', async holder => {
        const admin = await fixture(false, 'e2ee');
        const leaving = await fixture(true, 'e2ee', admin.source.id);
        const { accountId: readerId } = await createRotatedE2eeAccount();
        await makeShareEligibleForTest(leaving.account.id, readerId);
        const { accountId: newRecipientId } = await createRotatedE2eeAccount();
        const team = await db.team.create({ data: { name: 'Shared setup', memberships: { create: [
            { accountId: admin.account.id, role: 'owner' },
            { accountId: leaving.account.id, role: 'admin' },
            { accountId: readerId, role: holder === 'current member' ? 'member' : 'admin' },
            { accountId: newRecipientId, role: 'member' },
        ] } } });
        const source = await db.projectSource.update({ where: { id: admin.source.id }, data: { owner: { kind: 'team', teamId: team.id } } });
        const serverId = await getOrCreateServerIdentityId();

        async function saveSetup(publisher: typeof leaving.account, expectedRevision: number, recipientId?: string, body = 2) {
            const dataKey = new Uint8Array(32).fill(42);
            const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
            const ownerKey = new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy',
                dataKey, recipientPublicKey: publisher.contentPublicKey!, randomBytes }));
            const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: publisher.id,
                kind: PROJECT_SETUP_ARTIFACT_STORED_KIND_V1, header: new Uint8Array([1]), body: new Uint8Array([body]),
                dataEncryptionKey: ownerKey, headerVersion: 1, bodyVersion: 1 } });
            const context = { actorAccountId: publisher.id, artifactId: artifact.id, projectSourceId: source.id };
            const census = await inTx(tx => readArtifactRecipientCensusInTx(tx, context));
            if (!census.ok) throw new Error(census.error);
            const recipientKeyEnvelopes = await sealResourceRecipientKeyEnvelopesV1({
                recipients: census.value.recipients.filter(recipient => recipient.recipientAccountId === recipientId),
                actor: { accountId: publisher.id }, admits: () => true,
                dataKey, purpose: 'artifact', homeId: serverId, randomBytes,
            });
            await expect(inTx(tx => commitArtifactRecipientKeyEnvelopesInTx(tx, { ...context,
                expectedDataEncryptionKey: privacyKit.encodeBase64(ownerKey), recipientKeyEnvelopes }))).resolves.toMatchObject({
                ok: true, value: { appliedRecipientAccountIds: recipientId ? [recipientId] : [] },
            });
            const saved = await inTx(tx => updateProjectSourceInTx(tx, publisher.id, { serverId, sourceId: source.id,
                expectedRevision, patch: { attachment: { kind: 'attach', attachment: {
                    purpose: 'setup', ref: { kind: 'doc', artifactId: artifact.id },
                    contentRevision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion },
                } } } }));
            if (!saved.ok) throw new Error(saved.error);
            return { artifactId: artifact.id, revision: saved.source.revision };
        }

        const readSetup = (artifactId: string) => inTx(tx => readArtifactForCallerInTx(tx, {
            actorAccountId: readerId, artifactId, projectSourceId: source.id,
        }));
        const original = await saveSetup(leaving.account, source.revision, holder === 'no envelope' ? undefined : readerId);
        if (holder !== 'no envelope') {
            await expect(readSetup(original.artifactId)).resolves.toMatchObject({ ok: true });
        }
        if (holder === 'stale manager') {
            await db.artifactKeyEnvelope.updateMany({ where: { artifactId: original.artifactId, recipientAccountId: readerId },
                data: { recipientContentPublicKeyFingerprint: 'stale-recipient-key' } });
        }
        await withAuthenticatedTestApp(registerAccountErasureRoute, async app => {
            const response = await app.inject({
                method: 'POST', url: ACCOUNT_ERASURE_HTTP_PATH_V1, headers: { 'x-test-user-id': leaving.account.id },
                payload: { confirmation: 'DELETE' },
            });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ status: 'deleted' });
        });
        if (holder === 'current member') {
            await expect(readSetup(original.artifactId)).resolves.toMatchObject({
                ok: true, artifact: { id: original.artifactId, bodyVersion: 1 },
            });
            await expect(db.projectSource.findUnique({ where: { id: source.id }, select: { attachments: true } }))
                .resolves.toMatchObject({ attachments: [expect.objectContaining({ ref: { kind: 'doc', artifactId: original.artifactId } })] });
            return;
        }
        const row = await db.artifact.findUnique({ where: { id: original.artifactId } });
        if (holder === 'current manager') {
            expect(row).toMatchObject({ accountId: null, ownerTeamId: team.id, teamEncryptionMode: 'e2ee' });
            const context = { actorAccountId: readerId, artifactId: original.artifactId, projectSourceId: source.id };
            const heldEnvelope = await db.artifactKeyEnvelope.findUniqueOrThrow({ where: {
                artifactId_recipientAccountId: { artifactId: original.artifactId, recipientAccountId: readerId },
            } });
            const heldKey = privacyKit.encodeBase64(heldEnvelope.encryptedDataKey);
            expect(row?.dataEncryptionKey).toHaveLength(0);
            await expect(readSetup(original.artifactId)).resolves.toMatchObject({ ok: true, artifact: { dataEncryptionKey: Uint8Array.from(heldEnvelope.encryptedDataKey) } });
            const census = await inTx(tx => readArtifactRecipientCensusInTx(tx, context));
            if (!census.ok) throw new Error(census.error);
            const recipientKeyEnvelopes = await sealResourceRecipientKeyEnvelopesV1({
                recipients: census.value.recipients.filter(recipient => recipient.recipientAccountId === newRecipientId),
                actor: { accountId: readerId }, admits: () => true,
                dataKey: new Uint8Array(32).fill(42), purpose: 'artifact', homeId: serverId,
                randomBytes: size => crypto.getRandomValues(new Uint8Array(size)),
            });
            const reshared = await inTx(tx => commitArtifactRecipientKeyEnvelopesInTx(tx, { ...context,
                expectedDataEncryptionKey: heldKey, recipientKeyEnvelopes }));
            expect(reshared, JSON.stringify(reshared)).toMatchObject({
                ok: true, value: { appliedRecipientAccountIds: [newRecipientId] },
            });
            const readAsMember = (artifactId: string) => inTx(tx => readArtifactForCallerInTx(tx, {
                ...context, artifactId, actorAccountId: newRecipientId,
            }));
            await expect(readAsMember(original.artifactId)).resolves.toMatchObject({
                ok: true, artifact: { body: new Uint8Array([2]), bodyVersion: 1 },
            });
            const updated = await updateArtifact({ actorUserId: readerId, artifactId: original.artifactId,
                body: { expectedVersion: 1, bytes: new Uint8Array([7, 8]) },
                authentication: createPresentUserSessionAccessAuthentication() });
            expect(updated).toMatchObject({ ok: true, body: { version: 2 } });
            await expect(inTx(tx => readArtifactForCallerInTx(tx, {
                actorAccountId: readerId, artifactId: original.artifactId,
            }))).resolves.toMatchObject({
                ok: true, artifact: { id: original.artifactId, body: new Uint8Array([7, 8]), bodyVersion: 2,
                    dataEncryptionKey: Uint8Array.from(heldEnvelope.encryptedDataKey) },
            });
            const publisher = await db.account.findUniqueOrThrow({ where: { id: readerId } });
            const latestSource = await db.projectSource.findUniqueOrThrow({ where: { id: source.id } });
            const replacement = await saveSetup(publisher, latestSource.revision, newRecipientId, 3);
            await expect(readAsMember(replacement.artifactId)).resolves.toMatchObject({
                ok: true, artifact: { body: new Uint8Array([3]), bodyVersion: 1 },
            });
        } else {
            expect(row).toBeNull();
        }
    });

    it.each([false, true])('preserves a colleague’s Target, Domain and receipt history (live Environment: %s)', async live => {
        const owner = await fixture(true);
        const leaving = await fixture(true, 'plain', owner.source.id);
        const { environment, link, receipt, artifact } = owner;
        const team = await db.team.create({ data: { name: 'Shared Target', memberships: { create: [
            { accountId: owner.account.id, role: 'owner' }, { accountId: leaving.account.id, role: 'admin' },
        ] } } });
        await db.projectSource.update({ where: { id: owner.source.id }, data: { owner: { kind: 'team', teamId: team.id } } });
        const successor = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
            createdByAccountId: owner.account.id, predecessorTargetLinkId: link.id, role: 'runtime',
            sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
            contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
            deletedAt: live ? null : new Date(),
            machines: { create: [{ machineId: owner.machine.id, installationId: owner.machine.installationId!, position: 0, state: 'active' }] } } });
        if (live) await db.deploymentEnvironment.update({ where: { id: environment.id },
            data: { deletedAt: null, runtimeTargetLinkId: successor.id } });
        await db.deploymentTargetLink.update({ where: { id: link.id }, data: {
            createdByAccountId: leaving.account.id, activeDeploymentId: receipt.id, deletedAt: live ? null : link.deletedAt,
        } });
        const domain = await db.deploymentDomain.findFirstOrThrow({ where: { targetLinkId: link.id } });
        await db.deploymentDomain.update({ where: { id: domain.id }, data: { createdByAccountId: leaving.account.id } });
        const scope = { accountId: leaving.account.id };
        await db.deployment.update({ where: { id: receipt.id }, data: { contentArtifactId: null } });
        const input = { serverId: await getOrCreateServerIdentityId(), environmentId: environment.id };
        const before = live && await listDeploymentReceiptsInTx(db, owner.account.id, input);
        if (live) expect(before).toMatchObject({ ok: true, items: [expect.objectContaining({ id: receipt.id, state: 'succeeded' })] });

        await expect(deleteAccountForErasure(scope)).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.deploymentEnvironment.findUnique({ where: { id: leaving.environment.id } })).resolves.toMatchObject({
            createdByAccountId: null, contentArtifactId: null, deletedAt: leaving.environment.deletedAt,
        });
        await expect(db.deploymentTargetLink.findUnique({ where: { id: link.id } })).resolves.toMatchObject({
            createdByAccountId: null, deletedAt: live ? null : expect.any(Date), activeDeploymentId: receipt.id,
        });
        await expect(readDeploymentTargetInTx(db, environment.id, successor.id)).resolves.toMatchObject({
            id: successor.id, predecessorTargetLinkId: link.id,
        });
        await expect(db.deploymentDomain.findUnique({ where: { id: domain.id } })).resolves.toMatchObject({
            createdByAccountId: null, contentArtifactId: artifact.id, targetLinkId: link.id,
        });
        await expect(db.deployment.findUnique({ where: { id: receipt.id } })).resolves.toEqual({ ...receipt, contentArtifactId: null });
        if (live) await expect(listDeploymentReceiptsInTx(db, owner.account.id, input)).resolves.toEqual(before);
    });

    it.each(['owner', 'admin'] as const)('preserves crossed chosen deployers with the %s erasing first', async first => {
        const graph = await sharedTeamFixture();
        const eraser = graph[first];
        const other = first === 'owner' ? graph.admin : graph.owner;
        const principal = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: graph.team.id, accountId: principal.id, role: 'member' } });
        for (const [environment, editor] of [[eraser, other], [other, eraser]]) {
            await db.deploymentEnvironment.update({ where: { id: environment.environment.id },
                data: { deployerMode: 'chosen', deletedAt: first === 'admin' && environment === other ? null : new Date() } });
            await db.deploymentEnvironmentDeployer.create({ data: { environmentId: environment.environment.id,
                purpose: 'deploy', principalKind: 'account', principalId: principal.id, createdByAccountId: editor.account.id } });
        }
        const where = { environmentId: other.environment.id, principalId: principal.id };
        const selection = await db.deploymentEnvironmentDeployer.findFirstOrThrow({ where });

        await expect(deleteAccountForErasure({ accountId: eraser.account.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.deploymentEnvironmentDeployer.findFirst({ where })).resolves.toEqual({
            ...selection, createdByAccountId: null,
        });
        await db.deploymentEnvironment.update({ where: { id: other.environment.id }, data: { deletedAt: new Date() } });
        await expect(deleteAccountForErasure({ accountId: other.account.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.account.findUnique({ where: { id: principal.id }, select: { status: true } })).resolves.toEqual({ status: 'active' });
    });

    it('retains a former member’s retired Environment while the Team keeps using the Source', async () => {
        const maintainer = await fixture(false);
        const f = await fixture(true, 'plain', maintainer.source.id);
        const team = await db.team.create({ data: { name: 'Active Team', memberships: { create: [
            { accountId: maintainer.account.id, role: 'owner' },
        ] } } });
        const source = await db.projectSource.update({ where: { id: f.source.id }, data: {
            owner: { kind: 'team', teamId: team.id },
        } });
        const defaults = await db.projectDeploymentDefaults.findUniqueOrThrow({ where: { projectSourceId: source.id } });

        await expect(inTx(tx => purgeRetiredAccountDeploymentGraphInTx(tx, { accountId: f.account.id, preflight: true })))
            .resolves.toMatchObject({ status: 'ok', retiringEnvironments: [] });
        await expect(deleteAccountForErasure({ accountId: f.account.id })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });

        await expect(db.account.findUnique({ where: { id: f.account.id } })).resolves.toBeNull();
        await expect(db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).resolves.toMatchObject({
            createdByAccountId: null, contentArtifactId: null, deletedAt: f.environment.deletedAt,
        });
        await expect(db.deploymentTargetLink.findUnique({ where: { id: f.link.id } })).resolves.toMatchObject({
            createdByAccountId: null, contentArtifactId: null, deletedAt: f.link.deletedAt,
        });
        await expect(db.deployment.findUnique({ where: { id: f.receipt.id } })).resolves.toMatchObject({
            requestedByAccountId: null, contentArtifactId: null, state: f.receipt.state,
        });
        await expect(db.deploymentDomain.count({ where: { environmentId: f.environment.id } })).resolves.toBe(1);
        await expect(db.projectSource.findUnique({ where: { id: source.id } })).resolves.toEqual(source);
        await expect(db.projectDeploymentDefaults.findUnique({ where: { projectSourceId: source.id } })).resolves.toEqual(defaults);
        await expect(db.deploymentEnvironment.findUnique({ where: { id: maintainer.environment.id } })).resolves.toEqual(maintainer.environment);
        await expect(db.deploymentTargetLink.findUnique({ where: { id: maintainer.link.id } })).resolves.toEqual(maintainer.link);
        await expect(db.deployment.findUnique({ where: { id: maintainer.receipt.id } })).resolves.toEqual(maintainer.receipt);
        await expect(db.account.findUnique({ where: { id: maintainer.account.id }, select: { status: true } })).resolves.toEqual({ status: 'active' });
        await expect(db.artifact.findUnique({ where: { id: maintainer.artifact.id } })).resolves.toEqual(maintainer.artifact);
        await expect(db.machine.findUnique({ where: { id: maintainer.machine.id } })).resolves.toEqual(maintainer.machine);
        await expect(db.team.findUnique({ where: { id: team.id } })).resolves.toEqual(team);
        await expect(db.teamMembership.findFirst({ where: { teamId: team.id, accountId: maintainer.account.id }, select: { role: true } }))
            .resolves.toEqual({ role: 'owner' });
    });

    it('keeps a colleague’s Domain on the erasing author’s retired Team Environment', async () => {
        const maintainer = await fixture(false);
        const leaving = await fixture(true, 'plain', maintainer.source.id);
        const team = await db.team.create({ data: { name: 'Team Domain', memberships: { create: [
            { accountId: maintainer.account.id, role: 'owner' },
        ] } } });
        await db.projectSource.update({ where: { id: maintainer.source.id }, data: { owner: { kind: 'team', teamId: team.id } } });
        const domain = await db.deploymentDomain.create({ data: { environmentId: leaving.environment.id, targetLinkId: leaving.link.id,
            createdByAccountId: maintainer.account.id, state: 'active', contentArtifactId: maintainer.artifact.id,
            contentHeaderVersion: 1, contentBodyVersion: 1 } });


        await expect(deleteAccountForErasure({ accountId: leaving.account.id })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        await expect(db.deploymentEnvironment.findUnique({ where: { id: leaving.environment.id } })).resolves.toMatchObject({
            createdByAccountId: null, deletedAt: leaving.environment.deletedAt,
        });
        await expect(db.deploymentDomain.findUnique({ where: { id: domain.id } })).resolves.toEqual(domain);
        await expect(db.artifact.findUnique({ where: { id: maintainer.artifact.id } })).resolves.toEqual(maintainer.artifact);
    });

    it('clears only departing Machine placement from live and retired Targets and preserves receipts', async () => {
        const owner = await fixture(true);
        const leaving = await fixture(true, 'plain', owner.source.id);
        const team = await db.team.create({ data: { name: 'Shared deployments', memberships: { create: [
            { accountId: owner.account.id, role: 'owner' }, { accountId: leaving.account.id, role: 'admin' },
        ] } } });
        await db.projectSource.update({ where: { id: owner.source.id }, data: { owner: { kind: 'team', teamId: team.id } } });
        await db.deploymentEnvironment.update({ where: { id: owner.environment.id }, data: { deletedAt: null } });
        const linkWhere = { id: owner.link.id };
        const targetLinkId = owner.link.id;
        const survivor = await db.deploymentTargetLinkMachine.findFirstOrThrow({ where: { targetLinkId } });
        await db.deploymentTargetLinkMachine.create({ data: { targetLinkId,
            machineId: leaving.machine.id, installationId: leaving.machine.installationId!, position: 1, state: 'active' } });
        const live = await db.deploymentTargetLink.update({ where: linkWhere, data: { deletedAt: null } });
        const legacy = await db.deploymentTargetLink.create({ data: {
            environmentId: owner.environment.id, createdByAccountId: owner.account.id, role: 'runtime',
            sourceKind: 'plugin', pluginId: 'legacy', contributionLocalId: 'target', targetKind: 'legacy', state: 'configured',
            machineId: leaving.machine.id, installationId: leaving.machine.installationId,
            contentArtifactId: owner.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1, deletedAt: new Date(),
        } });
        const erase = () => deleteAccountForErasure({ accountId: leaving.account.id });
        await expect(erase()).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.deploymentTargetLink.findUnique({ where: linkWhere })).resolves.toMatchObject({
            deletedAt: null, revision: live.revision + 1,
        });
        await expect(db.deploymentTargetLinkMachine.findMany({ where: { targetLinkId } })).resolves.toEqual([survivor]);
        await expect(db.deploymentTargetLink.findUnique({ where: { id: legacy.id } })).resolves.toMatchObject({
            machineId: null, installationId: null, deletedAt: legacy.deletedAt,
        });
        await expect(db.deployment.findUnique({ where: { id: owner.receipt.id } })).resolves.toEqual(owner.receipt);
        await expect(db.deploymentDomain.count({ where: { targetLinkId } })).resolves.toBe(1);
    });

    it.each(['owner', 'admin'] as const)('erases both authors of a retired Team graph with the %s first', async first => {
        const graph = await sharedTeamFixture();
        const eraser = graph[first];
        const other = first === 'owner' ? graph.admin : graph.owner;

        expect(await deleteAccountForErasure({ accountId: eraser.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: eraser.account.id } })).toBeNull();
        expect(await db.account.findUnique({ where: { id: other.account.id }, select: { status: true } })).toEqual({ status: 'active' });
        expect(await db.artifact.findUnique({ where: { id: other.artifact.id } })).toEqual(other.artifact);
        expect(await db.machine.findUnique({ where: { id: other.machine.id } })).toEqual(other.machine);
        expect(await db.deploymentEnvironment.findUnique({ where: { id: eraser.environment.id } })).toMatchObject({
            createdByAccountId: null, contentArtifactId: null, deletedAt: eraser.environment.deletedAt,
        });
        expect(await db.deploymentEnvironment.findUnique({ where: { id: other.environment.id } })).toEqual(other.environment);
        expect(await db.deployment.findUnique({ where: { id: eraser.receipt.id } })).toMatchObject({
            requestedByAccountId: null, contentArtifactId: null, state: eraser.receipt.state,
        });
        expect(await db.deployment.findUnique({ where: { id: other.receipt.id } })).toEqual(other.receipt);
        expect(await db.projectSource.findUnique({ where: { id: graph.owner.source.id }, select: {
            owner: true, createdByAccountId: true, deletedAt: true,
        } })).toEqual({
            owner: { kind: 'team', teamId: graph.team.id },
            createdByAccountId: first === 'owner' ? null : other.account.id,
            deletedAt: expect.any(Date),
        });

        if (first === 'admin') {
            await expect(db.projectDeploymentDefaults.findUnique({ where: { projectSourceId: graph.owner.source.id } }))
                .resolves.toMatchObject({ contentArtifactId: other.artifact.id });
        }
        expect(await deleteAccountForErasure({ accountId: other.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: other.account.id } })).toBeNull();
        expect(await db.deploymentEnvironment.findUnique({ where: { id: eraser.environment.id } })).toBeNull();
        // Nobody could open a Team without members again (3da81828191); its Source goes with it.
        expect(await db.projectSource.findUnique({ where: { id: graph.owner.source.id } })).toBeNull();
        expect(await db.team.findUnique({ where: { id: graph.team.id } })).toBeNull();
    });

    it('preserves a former admin’s setup and defaults while the Team can use them', async () => {
        const maintainer = await fixture(false);
        const author = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Deployment defaults Team', memberships: { create: [
            { accountId: maintainer.account.id, role: 'owner' },
            { accountId: author.id, role: 'admin' },
        ] } } });
        const owner = { kind: 'team' as const, teamId: team.id };
        const source = await db.projectSource.update({ where: { id: maintainer.source.id }, data: { owner } });
        const serverId = await getOrCreateServerIdentityId();
        const address = { serverId, sourceId: source.id };
        const readSource = () => inTx(tx => readProjectSourceInTx(tx, maintainer.account.id, address));

        async function createContent(accountId: string, storedKind: string, kind: string, body: unknown) {
            const artifact = await createArtifact({ actorUserId: accountId, artifactId: randomUUID(), kind: storedKind,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Private deployment content' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(body) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!artifact.ok) throw new Error(artifact.error);
            return artifact.artifact;
        }

        async function publishSetup(accountId: string, expectedRevision: number) {
            const setup = await createContent(accountId, PROJECT_SETUP_ARTIFACT_STORED_KIND_V1, PROJECT_SETUP_ARTIFACT_KIND_V1,
                { kind: PROJECT_SETUP_ARTIFACT_KIND_V1, manifest: { version: 1 } });
            const saved = await inTx(tx => updateProjectSourceInTx(tx, accountId, { ...address, expectedRevision,
                patch: { attachment: { kind: 'attach', attachment: {
                    purpose: 'setup', ref: { kind: 'doc', artifactId: setup.id },
                    contentRevision: { headerVersion: setup.headerVersion, bodyVersion: setup.bodyVersion },
                } } },
            }));
            if (!saved.ok) throw new Error(saved.error);
            return { artifactId: setup.id, revision: saved.source.revision };
        }

        const original = await publishSetup(author.id, source.revision);
        const defaults = await createContent(author.id, PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1,
            PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_KIND_V1, { projectSourceId: source.id, deploymentDefaults: { retainPreviousDeployments: 0 } });
        await db.artifactGrant.create({ data: { artifactId: defaults.id,
            ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'view', createdByAccountId: author.id }),
        } });
        await db.projectDeploymentDefaults.delete({ where: { projectSourceId: source.id } });
        const defaultsAddress = { serverId, projectSourceId: source.id };
        const content = { contentArtifactId: defaults.id, contentHeaderVersion: defaults.headerVersion, contentBodyVersion: defaults.bodyVersion };
        const readDefaults = () => inTx(tx => readProjectDeploymentDefaultsInTx(tx, maintainer.account.id, defaultsAddress));
        await expect(inTx(tx => setProjectDeploymentDefaultsInTx(tx, author.id, { ...defaultsAddress,
            expectedSourceRevision: original.revision, expectedRevision: 0, content,
        }))).resolves.toMatchObject({ ok: true, content });
        await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: author.id } });

        const readSetup = (artifactId: string) => inTx(tx => readArtifactForCallerInTx(tx, {
            actorAccountId: maintainer.account.id, artifactId, projectSourceId: source.id,
        }));
        await expect(readSetup(original.artifactId)).resolves.toMatchObject({ ok: true });
        await expect(readDefaults()).resolves.toMatchObject({ ok: true, content });
        await expect(deleteAccountForErasure({ accountId: author.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(readSetup(original.artifactId)).resolves.toMatchObject({ ok: true });
        await expect(readDefaults()).resolves.toMatchObject({ ok: true, content, revision: 1 });
        await expect(db.account.findUnique({ where: { id: author.id } })).resolves.toBeNull();
        await expect(db.artifact.count({ where: {
            id: { in: [original.artifactId, defaults.id] }, accountId: null, ownerTeamId: team.id,
        } })).resolves.toBe(2);
        await expect(readSource()).resolves.toMatchObject({ canManage: true, source: { id: source.id, owner, attachments: [
            { purpose: 'setup', ref: { artifactId: original.artifactId } },
        ] } });
        await expect(db.deploymentEnvironment.findUnique({ where: { id: maintainer.environment.id } })).resolves.toEqual(maintainer.environment);
        await expect(db.deploymentTargetLink.findUnique({ where: { id: maintainer.link.id } })).resolves.toEqual(maintainer.link);
        await expect(db.deployment.findUnique({ where: { id: maintainer.receipt.id } })).resolves.toEqual(maintainer.receipt);
    });

    it('does not make the deleted Team Source’s Setup readable again when its author leaves', async () => {
        const [owner, author] = await Promise.all([db.account.create({ data: { encryptionMode: 'plain' } }),
            db.account.create({ data: { encryptionMode: 'plain' } })]);
        const team = await db.team.create({ data: { name: 'Team with a deleted Source', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: author.id, role: 'admin' },
        ] } } });
        const source = await db.projectSource.create({ data: { name: 'Deleted Source', createdByAccountId: author.id,
            owner: { kind: 'team', teamId: team.id }, attachments: [], audience: [],
        } });
        const artifact = await createArtifact({ actorUserId: author.id, artifactId: randomUUID(),
            kind: PROJECT_SETUP_ARTIFACT_STORED_KIND_V1,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1, title: 'Private setup' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify({
                kind: PROJECT_SETUP_ARTIFACT_KIND_V1, manifest: { version: 1 },
            }) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!artifact.ok) throw new Error(artifact.error);
        const { id, headerVersion, bodyVersion } = artifact.artifact;
        const address = { serverId: await getOrCreateServerIdentityId(), sourceId: source.id };
        const published = await inTx(tx => updateProjectSourceInTx(tx, author.id, {
            ...address, expectedRevision: source.revision, patch: { attachment: { kind: 'attach', attachment: {
                purpose: 'setup', ref: { kind: 'doc', artifactId: id }, contentRevision: { headerVersion, bodyVersion },
            } } },
        }));
        if (!published.ok) throw new Error(published.error);
        const read = () => inTx(tx => readArtifactForCallerInTx(tx, { actorAccountId: owner.id, artifactId: id }));
        await expect(inTx(tx => readProjectSourceInTx(tx, owner.id, address))).resolves.toMatchObject({
            ok: true, source: { attachments: [{ ref: { artifactId: id } }] },
        });
        await expect(inTx(tx => deleteProjectSourceInTx(tx, owner.id,
            { ...address, expectedRevision: published.source.revision }))).resolves.toMatchObject({ ok: true });
        await expect(read()).resolves.toMatchObject({ ok: false });
        await expect(deleteAccountForErasure({ accountId: author.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(read()).resolves.toMatchObject({ ok: false });
        await expect(db.artifact.findUnique({ where: { id } })).resolves.toBeNull();
    });

    it.each(['setup', 'defaults'] as const)('retires %s published by a former Team admin on another person’s Project', async kind => {
        const [owner, author] = await Promise.all([db.account.create({ data: { encryptionMode: 'plain' } }),
            db.account.create({ data: { encryptionMode: 'plain' } })]);
        const team = await db.team.create({ data: { name: 'Project collaborators', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: author.id, role: 'admin' },
        ] } } });
        const ownership = { kind: 'account' as const, accountId: owner.id };
        const source = await db.projectSource.create({ data: { name: 'Personal Project', createdByAccountId: owner.id,
            owner: ownership, attachments: [], audience: [
                { principal: { kind: 'team', teamId: team.id }, level: 'view' },
            ],
        } });
        const serverId = await getOrCreateServerIdentityId();
        const kindHint = kind === 'setup' ? PROJECT_SETUP_ARTIFACT_KIND_V1 : PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_KIND_V1;
        const artifact = await createArtifact({ actorUserId: author.id, artifactId: randomUUID(),
            kind: kind === 'setup' ? PROJECT_SETUP_ARTIFACT_STORED_KIND_V1 : PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: kindHint, title: 'Deployment content' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(kind === 'setup'
                ? { kind: kindHint, manifest: { version: 1 } }
                : { projectSourceId: source.id, deploymentDefaults: { retainPreviousDeployments: 0 } }) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!artifact.ok) throw new Error(artifact.error);
        const { id, headerVersion, bodyVersion } = artifact.artifact;
        const defaultsAddress = { serverId, projectSourceId: source.id };
        if (kind === 'setup') {
            await expect(inTx(tx => updateProjectSourceInTx(tx, author.id, { serverId, sourceId: source.id,
                expectedRevision: source.revision, patch: { attachment: { kind: 'attach', attachment: {
                    purpose: 'setup', ref: { kind: 'doc', artifactId: id }, contentRevision: { headerVersion, bodyVersion },
                } } },
            }))).resolves.toMatchObject({ ok: true, source: { attachments: [{ ref: { artifactId: id } }] } });
        } else {
            const content = { contentArtifactId: id, contentHeaderVersion: headerVersion, contentBodyVersion: bodyVersion };
            await expect(inTx(tx => setProjectDeploymentDefaultsInTx(tx, author.id, { ...defaultsAddress,
                expectedSourceRevision: source.revision, expectedRevision: 0, content,
            }))).resolves.toMatchObject({ ok: true, content, revision: 1 });
        }
        await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: author.id } });

        await expect(deleteAccountForErasure({ accountId: author.id })).resolves.toEqual({
            status: 'deleted', unconfirmedExternalSteps: [],
        });
        await expect(db.artifact.findUnique({ where: { id } })).resolves.toBeNull();
        await expect(inTx(tx => readProjectSourceInTx(tx, owner.id, { serverId, sourceId: source.id })))
            .resolves.toMatchObject({ ok: true, source: { id: source.id, owner: ownership, attachments: [] } });
        if (kind === 'defaults') {
            await expect(inTx(tx => readProjectDeploymentDefaultsInTx(tx, owner.id, defaultsAddress)))
                .resolves.toMatchObject({ ok: true, content: null, revision: 2 });
            await expect(inTx(tx => setProjectDeploymentDefaultsInTx(tx, owner.id, { ...defaultsAddress,
                expectedSourceRevision: source.revision, expectedRevision: 1, content: null,
            }))).resolves.toEqual({ ok: false, error: 'project_defaults_conflict' });
        }
    });

    it('keeps defaults replaced after erasure inventories the original Artifact', async () => {
        const [owner, author] = await Promise.all([db.account.create({ data: { encryptionMode: 'plain' } }),
            db.account.create({ data: { encryptionMode: 'plain' } })]);
        const team = await db.team.create({ data: { name: 'Defaults maintainers', memberships: { create: [
            { accountId: owner.id, role: 'owner' },
        ] } } });
        const source = await db.projectSource.create({ data: { name: 'Shared defaults', createdByAccountId: owner.id,
            owner: { kind: 'team', teamId: team.id }, attachments: [], audience: [],
        } });
        const versions = { contentHeaderVersion: 1, contentBodyVersion: 1 };
        const [original, replacement] = await Promise.all([author, owner].map(account => db.artifact.create({
            data: { id: randomUUID(), accountId: account.id, header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() },
        })));
        await db.projectDeploymentDefaults.create({ data: { projectSourceId: source.id, contentArtifactId: original.id, ...versions } });

        await inTx(async tx => {
            const delegate = tx.projectDeploymentDefaults;
            const txWithReplacement = new Proxy(tx, {
                get(target, property, receiver) {
                    if (property !== 'projectDeploymentDefaults') return Reflect.get(target, property, receiver);
                    return new Proxy(delegate, {
                        get(defaults, operation, defaultsReceiver) {
                            if (operation !== 'findMany') return Reflect.get(defaults, operation, defaultsReceiver);
                            return async (...args: Parameters<typeof defaults.findMany>) => {
                                const inventoried = await defaults.findMany(...args);
                                // The same real database transaction models the replacement already visible at the erase write.
                                await defaults.update({ where: { projectSourceId: source.id },
                                    data: { contentArtifactId: replacement.id, revision: { increment: 1 } } });
                                return inventoried;
                            };
                        },
                    });
                },
            });
            await expect(purgeRetiredAccountDeploymentGraphInTx(txWithReplacement, { accountId: author.id }))
                .resolves.toMatchObject({ status: 'ok' });
        });
        await expect(db.projectDeploymentDefaults.findUnique({ where: { projectSourceId: source.id } }))
            .resolves.toMatchObject({ contentArtifactId: replacement.id, revision: 2 });
    });

    it.each(['deleted Source', 'archived Team', 'archived Team with direct reader'] as const)(
        'isolates a defaults-only erasure from another author’s retired Environment (%s)', async (state) => {
            const other = await fixture(true);
            const eraser = await db.account.create({ data: { encryptionMode: 'plain' } });
            const archived = state !== 'deleted Source';
            const directReader = state === 'archived Team with direct reader';
            const team = await db.team.create({ data: { name: 'Team with a foreign Environment',
                archivedAt: archived ? new Date() : null, memberships: { create: [
                    { accountId: other.account.id, role: 'owner' }, { accountId: eraser.id, role: 'admin' },
                ] } } });
            const source = await db.projectSource.update({ where: { id: other.source.id }, data: {
                owner: { kind: 'team', teamId: team.id }, deletedAt: archived ? null : new Date(),
                audience: directReader ? [{ principal: { kind: 'account', accountId: other.account.id }, level: 'view' }] : [],
            } });
            const defaultsContent = await db.artifact.create({ data: { id: randomUUID(), accountId: eraser.id,
                header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
            await db.projectDeploymentDefaults.update({ where: { projectSourceId: source.id }, data: { contentArtifactId: defaultsContent.id } });
            const preview = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.id, createdByAccountId: other.account.id,
                controllerMachineId: other.machine.id, protection: 'nonProduction', deployerMode: 'managers',
                contentArtifactId: other.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
                purpose: 'preview', previewTemplateEnvironmentId: other.environment.id,
                previewRepositoryId: source.id, previewPullRequestId: '4', previewTargetLinkId: other.link.id,
                deletedAt: new Date(),
            } });

            const result = await deleteAccountForErasure({ accountId: eraser.id });
            const account = await db.account.findUnique({ where: { id: eraser.id } });
            const defaults = await db.projectDeploymentDefaults.findUnique({ where: { projectSourceId: source.id } });
            expect(result).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
            expect(account).toBeNull();
            expect(defaults).toMatchObject({ contentArtifactId: null, contentHeaderVersion: null, contentBodyVersion: null });
            await expect(db.projectSource.findUnique({ where: { id: source.id } })).resolves.toEqual(source);
            await expect(db.deploymentEnvironment.findUnique({ where: { id: other.environment.id } })).resolves.toEqual(other.environment);
            await expect(db.deploymentEnvironment.findUnique({ where: { id: preview.id } })).resolves.toEqual(preview);
            await expect(db.deploymentTargetLink.findUnique({ where: { id: other.link.id } })).resolves.toEqual(other.link);
            await expect(db.deployment.findUnique({ where: { id: other.receipt.id } })).resolves.toEqual(other.receipt);
        },
    );

    it('deletes a Team-owned Source with its Team once all retiring Environments are deleted', async () => {
        const f = await fixture(true);
        const team = await db.team.create({ data: {
            name: 'Archived Team With Undeleted Source',
            archivedAt: new Date(),
            memberships: { create: [{ accountId: f.account.id, role: 'owner' }] },
        } });
        await db.projectSource.update({ where: { id: f.source.id }, data: {
            owner: { kind: 'team', teamId: team.id },
            deletedAt: null,
        } });
        await db.projectDeploymentDefaults.update({ where: { projectSourceId: f.source.id }, data: {
            contentArtifactId: null, contentHeaderVersion: null, contentBodyVersion: null,
        } });
        await db.projectSourceSessionDefaults.create({ data: {
            sourceId: f.source.id,
            defaults: { engine: 'fixture' },
        } });

        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: f.account.id } })).toBeNull();
        // Without the Team nobody could open or delete it.
        expect(await db.projectSource.findUnique({ where: { id: f.source.id } })).toBeNull();
        expect(await db.projectSourceSessionDefaults.count({ where: { sourceId: f.source.id } })).toBe(0);
        expect(await db.projectDeploymentDefaults.count({ where: { projectSourceId: f.source.id } })).toBe(0);
        expect(await db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).toBeNull();
        expect(await db.team.findUnique({ where: { id: team.id } })).toBeNull();
    });

    it('erases a personal Source by persisted owner rather than creator attribution', async () => {
        const f = await fixture(true);
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.projectSource.update({ where: { id: f.source.id }, data: { createdByAccountId: creator.id } });

        const receiptFieldCounts: number[] = [];
        const stopObserving = observePrismaRequests(db, { after({ model, action }, result) {
            if (model !== 'ProjectSource' || action !== 'findMany' || !Array.isArray(result)) return;
            const source = result.find(row => isRecord(row) && row.id === f.source.id);
            if (!isRecord(source) || !Array.isArray(source.deploymentEnvironments)) return;
            const environment = source.deploymentEnvironments.find(row => isRecord(row) && row.id === f.environment.id);
            if (!isRecord(environment) || !Array.isArray(environment.deployments)) return;
            const receipt = environment.deployments.find(row => isRecord(row) && row.id === f.receipt.id);
            if (isRecord(receipt)) receiptFieldCounts.push(Object.keys(receipt).length);
        } });
        const erased = await deleteAccountForErasure({ accountId: f.account.id }).finally(stopObserving);
        expect(erased).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.projectSource.findUnique({ where: { id: f.source.id } })).toBeNull();
        expect(await db.account.findUnique({ where: { id: creator.id } })).not.toBeNull();
        // Observe what the database actually returned through Prisma for both phases of erasure.
        expect(receiptFieldCounts).toEqual([13, 13]);
    });

    it.each([false, true])('keeps a readable authored Team Environment live when the Account is deleted (archived: %s)', async archived => {
        const { owner, admin, team } = await sharedTeamFixture();
        if (!archived) await db.team.update({ where: { id: team.id }, data: { archivedAt: null } });
        await db.projectSource.update({ where: { id: owner.source.id }, data: { deletedAt: null } });
        const content = await db.artifact.create({ data: { id: randomUUID(), ownerTeamId: team.id, teamEncryptionMode: 'plain',
            kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Team Environment' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        } });
        const environment = await db.deploymentEnvironment.update({ where: { id: admin.environment.id },
            data: { deletedAt: null, contentArtifactId: content.id } });

        await expect(deleteAccountForErasure({ accountId: admin.account.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.account.findUnique({ where: { id: admin.account.id } })).resolves.toBeNull();
        await expect(db.deploymentEnvironment.findUnique({ where: { id: environment.id } })).resolves.toMatchObject({
            id: environment.id, deletedAt: null, createdByAccountId: null,
        });
    });

    it('preserves a live foreign-authored Environment on an Account Source', async () => {
        const owner = await fixture(true);
        const foreign = await fixture(true, 'plain', owner.source.id);
        const environment = await db.deploymentEnvironment.update({ where: { id: foreign.environment.id }, data: { deletedAt: null } });

        expect(await deleteAccountForErasure({ accountId: owner.account.id })).toEqual({
            status: 'failed', code: 'account_erasure_deployment_cleanup_required',
            blocker: { reason: 'graph_dependencies', projectSourceId: owner.source.id },
        });
        expect(await db.account.findUnique({ where: { id: owner.account.id }, select: { status: true } })).toEqual({ status: 'active' });
        expect(await db.deploymentEnvironment.findUnique({ where: { id: environment.id } })).toEqual(environment);
    });

    it('clears departing Machine roles from a colleague’s removed Environment', async () => {
        const { owner, admin } = await sharedTeamFixture();
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: outsider.id, metadata: '{}' } });
        const where = { id: admin.environment.id };
        const removed = await db.deploymentEnvironment.update({ where, data: {
            controllerMachineId: machine.id, buildMachineId: machine.id,
            edgeMachineId: machine.id, telemetryMachineId: machine.id } });
        const erase = () => deleteAccountForErasure({ accountId: outsider.id });

        await expect(erase()).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.machine.findUnique({ where: { id: machine.id } })).resolves.toBeNull();
        await expect(db.deploymentEnvironment.findUnique({ where })).resolves.toMatchObject({
            deletedAt: removed.deletedAt, controllerMachineId: null, buildMachineId: null, edgeMachineId: null, telemetryMachineId: null,
        });
        await expect(db.deploymentEnvironment.findUnique({ where: { id: owner.environment.id } })).resolves.toEqual(owner.environment);
        await expect(db.deployment.findUnique({ where: { id: admin.receipt.id } })).resolves.toEqual(admin.receipt);
    });

    it('erases the author even when another author’s retired Environment retains a provider resource', async () => {
        const { owner, admin } = await sharedTeamFixture();
        const link = await db.deploymentTargetLink.update({ where: { id: owner.link.id }, data: { state: 'provisioned' } });

        expect(await deleteAccountForErasure({ accountId: admin.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.deploymentEnvironment.findUnique({ where: { id: admin.environment.id } })).toMatchObject({
            createdByAccountId: null, contentArtifactId: null, deletedAt: admin.environment.deletedAt,
        });
        expect(await db.deploymentTargetLink.findUnique({ where: { id: link.id } })).toEqual(link);
    });

    it('erases native-removed and Action-removed Environments, a deployed PR preview and an unknown Deploy', async () => {
        const f = await fixture(true);
        const removedAt = new Date();
        const content = { contentArtifactId: f.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const environment = { projectSourceId: f.source.id, createdByAccountId: f.account.id,
            controllerMachineId: f.machine.id, protection: 'nonProduction', deployerMode: 'managers', ...content };
        const preview = await db.deploymentEnvironment.create({ data: {
            ...environment, purpose: 'preview', previewTemplateEnvironmentId: f.environment.id,
            previewRepositoryId: f.source.id, previewPullRequestId: '4', previewTargetLinkId: f.link.id,
        } });
        const companion = await db.deploymentEnvironment.create({ data: {
            ...environment, purpose: 'standard', previewCompanionOfEnvironmentId: preview.id,
        } });
        const previewLink = await db.deploymentTargetLink.create({ data: {
            environmentId: preview.id, createdByAccountId: f.account.id, role: 'runtime', sourceKind: 'host',
            hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured', revision: 2,
            machines: { create: [{ machineId: f.machine.id, installationId: f.machine.installationId!,
                position: 0, state: 'active' }] }, ...content,
        } });
        const release = await db.deployment.create({ data: {
            environmentId: preview.id, targetLinkId: previewLink.id, operation: 'deploy', state: 'succeeded',
            requestKey: randomUUID(), actionOperationId: randomUUID(), requestedByAccountId: f.account.id,
            requestedAt: new Date(1), settledAt: new Date(2), ...content,
        } });
        // Persist native teardown settlement before applying the Action's Environment removal.
        const teardown = await db.deployment.create({ data: {
            environmentId: preview.id, targetLinkId: previewLink.id, operation: 'teardown', state: 'succeeded',
            requestKey: randomUUID(), actionOperationId: randomUUID(), requestedByAccountId: f.account.id,
            predecessorDeploymentId: release.id, requestedAt: new Date(3), settledAt: removedAt,
            teardownProof: teardownProof(f.machine, false),
            ...deploymentAcceptedExecutionColumns(createDeploymentAcceptedExecution({ controller: {
                machineId: f.machine.id, installationId: f.machine.installationId! } })),
            ...content,
        } });
        const source = sourceFromRow(f.source);
        if (!source.success) throw source.error;
        await inTx(async tx => {
            await removeAdmittedDeploymentEnvironmentInTx(tx, { environment: preview, source: source.data, now: removedAt });
            await removeAdmittedDeploymentEnvironmentInTx(tx, { environment: companion, source: source.data, now: removedAt });
        });
        const unknown = await db.deployment.create({ data: { environmentId: f.environment.id, targetLinkId: f.link.id,
            state: 'outcome_unknown', operation: 'deploy', requestKey: randomUUID(), actionOperationId: randomUUID(),
            requestedAt: new Date(1), startedAt: new Date(2), settledAt: removedAt,
            requestedByAccountId: f.account.id, ...content } });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: f.account.id } })).toBeNull();
        expect(await db.deploymentEnvironment.count({ where: { projectSourceId: f.source.id } })).toBe(0);
        expect(await db.deploymentTargetLink.count({ where: { id: { in: [f.link.id, previewLink.id] } } })).toBe(0);
        expect(await db.deployment.count({ where: { id: { in: [f.receipt.id, release.id, teardown.id, unknown.id] } } })).toBe(0);
        expect(await db.artifact.findUnique({ where: { id: f.artifact.id } })).toBeNull();
    });

    it.each([
        { first: 'grantee', separateReceiptArtifact: false, platformState: null },
        { first: 'owner', separateReceiptArtifact: false, platformState: null },
        { first: 'owner', separateReceiptArtifact: true, platformState: null },
        { first: 'grantee', separateReceiptArtifact: true, platformState: 'current' },
        { first: 'grantee', separateReceiptArtifact: true, platformState: 'legacy' },
    ] as const)('erases $first first after Rollback and teardown (grantee owns Artifact: $separateReceiptArtifact, detach: $platformState)', async ({ first, separateReceiptArtifact, platformState }) => {
        const f = await fixture(false);
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.projectSource.update({ where: { id: f.source.id }, data: { audience: [
            { principal: { kind: 'account', accountId: grantee.id }, level: 'view' },
        ] } });
        await db.deploymentEnvironmentDeployer.create({ data: { environmentId: f.environment.id,
            purpose: 'deploy', principalKind: 'account', principalId: grantee.id, createdByAccountId: f.account.id } });
        await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { deployerMode: 'chosen' } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: {
            operation: 'deploy', state: 'succeeded', requestedAt: new Date(0), settledAt: new Date(0),
        } });
        const settledAt = new Date();
        const rollbackRequestedAt = new Date(settledAt.getTime() - 1_000);
        const content = { contentArtifactId: f.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const deployed = await db.deployment.create({ data: { environmentId: f.environment.id, targetLinkId: f.link.id,
            operation: 'deploy', state: 'succeeded', requestKey: randomUUID(), requestedByAccountId: f.account.id,
            actionOperationId: randomUUID(), requestedAt: new Date(settledAt.getTime() - 2_000), settledAt, ...content } });
        const privateNote = 'Private grantee Rollback note that must be erased';
        const receiptArtifact = separateReceiptArtifact ? await db.artifact.create({ data: { id: randomUUID(), accountId: grantee.id,
            header: new Uint8Array(), body: new TextEncoder().encode(privateNote), dataEncryptionKey: new Uint8Array(),
            grants: { create: { principalKind: 'account', accountId: f.account.id, accessLevel: 'admin', createdByAccountId: grantee.id } } },
        }) : f.artifact;
        const rollback = await db.deployment.create({ data: { environmentId: f.environment.id, targetLinkId: f.link.id,
            operation: 'rollback', state: 'succeeded', requestKey: randomUUID(), requestedByAccountId: grantee.id,
            actionOperationId: randomUUID(), predecessorDeploymentId: deployed.id, rollbackOfDeploymentId: deployed.id,
            requestedAt: rollbackRequestedAt, settledAt, ...content, contentArtifactId: receiptArtifact.id } });
        const source = sourceFromRow(f.source);
        if (!source.success) throw source.error;
        const sourceData = source.data;
        async function retireOwnServer() {
            // Native settlement records absence; Environment deletion spends that proof.
            const now = new Date(Math.max(Date.now(), settledAt.getTime() + 1));
            await db.deployment.update({ where: { id: f.receipt.id }, data: {
                operation: 'teardown', state: 'succeeded', requestedAt: now, settledAt: now, predecessorDeploymentId: rollback.id,
                teardownProof: teardownProof(f.machine, false),
            } });
            await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { activeDeploymentId: null, revision: 2 } });
            await inTx(tx => removeAdmittedDeploymentEnvironmentInTx(tx, {
                environment: f.environment, source: sourceData, now,
            }));
            await db.projectSource.update({ where: { id: f.source.id }, data: { audience: [], deletedAt: now } });
        }
        // The sweep withdrew the Deploy grant before either Account erased.
        await db.deploymentEnvironmentDeployer.deleteMany({ where: { environmentId: f.environment.id,
            purpose: 'deploy', principalKind: 'account', principalId: grantee.id } });
        await db.projectSource.update({ where: { id: f.source.id }, data: { audience: [] } });
        if (first === 'owner') await retireOwnServer();

        const platform = platformState ? await (async () => {
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: f.source.id, createdByAccountId: f.account.id, controllerMachineId: f.machine.id,
                protection: 'production', purpose: 'standard', deployerMode: 'managers', ...content,
            } });
            const link = await db.deploymentTargetLink.create({ data: {
                environmentId: environment.id, createdByAccountId: f.account.id, role: 'runtime', sourceKind: 'plugin',
                pluginId: 'happier.deploy.vercel', contributionLocalId: 'runtime', targetKind: 'vercel', state: 'deployed', ...content,
            } });
            const release = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
                operation: 'rollback', state: 'succeeded', requestKey: randomUUID(), requestedByAccountId: f.account.id,
                actionOperationId: randomUUID(), settledAt, ...content } });
            await db.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: release.id } });
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
            await inTx(tx => removeAdmittedDeploymentEnvironmentInTx(tx, {
                environment, source: source.data, now: new Date(), detachKeepRunning: true,
            }));
            if (platformState === 'legacy') {
                // Existing rows recorded the same disposition timestamp but retained their old state.
                await db.deploymentTargetLink.update({ where: { id: link.id }, data: { state: 'deployed' } });
            }
            return { environment, link, release };
        })() : null;

        if (first === 'grantee' && separateReceiptArtifact) {
            // The incumbent erasure owner must keep custody and report pending
            // if the private object store cannot delete the Receipt's bytes.
            const blobId = randomUUID();
            const storageKey = `artifacts/${receiptArtifact.id}/${blobId}`;
            await db.artifactBlob.create({ data: { id: blobId, artifactId: receiptArtifact.id, storageKey,
                encryptionMode: 'plain', storedSizeBytes: 1n } });
            const removePrivate = vi.spyOn(blobFiles, 'deletePrivateFile')
                .mockRejectedValueOnce(new Error('private store unavailable')).mockResolvedValueOnce(undefined);
            try {
                expect(await deleteAccountForErasure({ accountId: grantee.id })).toEqual({ status: 'disabled_pending_completion' });
                expect(await db.artifactBlob.findUnique({ where: { id: blobId } })).not.toBeNull();
                expect(await db.deployment.findUnique({ where: { id: rollback.id } })).toEqual(rollback);
                expect(await deleteAccountForErasure({ accountId: grantee.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
                expect(removePrivate.mock.calls).toEqual([[storageKey], [storageKey]]);
                expect(await db.artifactBlob.findUnique({ where: { id: blobId } })).toBeNull();
            } finally {
                removePrivate.mockRestore();
            }
        }
        const accountOrder = first === 'grantee' ? [grantee.id, f.account.id] : [f.account.id, grantee.id];
        if (!(first === 'grantee' && separateReceiptArtifact)) {
            expect(await deleteAccountForErasure({ accountId: accountOrder[0] })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        }
        expect(await db.account.findUnique({ where: { id: accountOrder[0] } })).toBeNull();
        const detached = platform && await readDeploymentTargetInTx(db, platform.environment.id, platform.link.id);
        if (first === 'grantee') {
            const retained = await db.deployment.findUniqueOrThrow({ where: { id: rollback.id } });
            const contentArtifactId = separateReceiptArtifact ? null : receiptArtifact.id;
            expect(retained).toEqual({ ...rollback, requestedByAccountId: null, contentArtifactId });
            expect(projectDeploymentReceiptHeader(retained)).toMatchObject({
                id: rollback.id, operation: 'rollback', state: 'succeeded', settledAtMs: settledAt.getTime(),
                requestedByAccountId: null, contentArtifactId,
            });
            expect(await db.account.findUnique({ where: { id: f.account.id }, select: { status: true } })).toEqual({ status: 'active' });
            if (separateReceiptArtifact) {
                expect(await db.artifact.findUnique({ where: { id: receiptArtifact.id } })).toBeNull();
                const serverId = await getOrCreateServerIdentityId();
                const input = { serverId, environmentId: f.environment.id };
                const expected = { ...projectDeploymentReceiptHeader(rollback), requestedByAccountId: null, contentArtifactId: null };
                expect(await readDeploymentReceiptInTx(db, f.account.id, { ...input, deploymentId: rollback.id }))
                    .toEqual({ ok: true, deployment: expected, cancellable: false });
                const history = await listDeploymentReceiptsInTx(db, f.account.id, input);
                expect(history).toMatchObject({ ok: true, items: expect.arrayContaining([expected]) });
                expect(JSON.stringify(history)).not.toContain(grantee.id);
                expect(JSON.stringify(history)).not.toContain(privateNote);
                expect(JSON.stringify(history)).not.toContain(receiptArtifact.id);
            }
            expect(await db.artifact.findUnique({ where: { id: f.artifact.id } })).toEqual(f.artifact);
            await retireOwnServer();
            expect(await deleteAccountForErasure({ accountId: accountOrder[1] })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
            if (platform) {
                expect(detached).toMatchObject({ state: 'detached', detachedAtMs: expect.any(Number) });
                expect(detached?.activeDeploymentId).toBe(platform.release.id);
                expect(await db.deploymentTargetLink.findUnique({ where: { id: platform.link.id } })).toBeNull();
                expect(await db.deployment.findUnique({ where: { id: platform.release.id } })).toBeNull();
            }
        } else {
            expect(await db.deployment.findUnique({ where: { id: rollback.id } })).toBeNull();
            expect(await db.account.findUnique({ where: { id: grantee.id }, select: { status: true } })).toEqual({ status: 'active' });
            if (separateReceiptArtifact) expect(await db.artifact.findUnique({ where: { id: receiptArtifact.id } })).toEqual(receiptArtifact);
        }
        if (first === 'owner') expect(await deleteAccountForErasure({ accountId: accountOrder[1] })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: accountOrder[1] } })).toBeNull();
        expect(await db.deployment.count({ where: { environmentId: f.environment.id } })).toBe(0);
        expect(await db.artifact.findUnique({ where: { id: f.artifact.id } })).toBeNull();
        if (separateReceiptArtifact) expect(await db.artifact.findUnique({ where: { id: receiptArtifact.id } })).toBeNull();
    });

    it.each(['queued', 'running'] as const)('refuses a %s deployment before retirement or partial graph deletion', async (state) => {
        const f = await fixture(false);
        await db.deployment.update({ where: { id: f.receipt.id }, data: { state } });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toMatchObject({ status: 'failed', code: 'account_erasure_deployment_cleanup_required', blocker: { reason: 'running_work', deploymentId: f.receipt.id } });
        expect(await db.account.findUnique({ where: { id: f.account.id }, select: { status: true } })).toEqual({ status: 'active' });
        expect(await db.deployment.count({ where: { id: f.receipt.id } })).toBe(1);
    });

    it('refuses a grantee erasure while their Rollback is still running', async () => {
        const f = await fixture(false);
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: { operation: 'rollback', requestedByAccountId: grantee.id } });
        expect(await deleteAccountForErasure({ accountId: grantee.id })).toMatchObject({ status: 'failed', code: 'account_erasure_deployment_cleanup_required', blocker: { reason: 'running_work', deploymentId: f.receipt.id } });
        expect(await db.account.findUnique({ where: { id: grantee.id }, select: { status: true } })).toEqual({ status: 'active' });
    });

    it('refuses erasure while the grantee’s private Receipt Artifact is used by running work on another Account', async () => {
        const f = await fixture(false);
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: grantee.id,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: { contentArtifactId: artifact.id } });
        expect(await deleteAccountForErasure({ accountId: grantee.id }))
            .toMatchObject({ status: 'failed', code: 'account_erasure_deployment_cleanup_required', blocker: { reason: 'running_work', artifactId: artifact.id } });
        expect(await db.artifact.findUnique({ where: { id: artifact.id } })).toEqual(artifact);
    });

    it('erases a disposed Own-server Link after its proved installation was replaced', async () => {
        const f = await fixture(true);
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { revision: 4 } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: {
            teardownProof: { ...teardownProof(f.machine, false), targetLinkRevision: 2 },
        } });
        await db.machine.update({ where: { id: f.machine.id }, data: { installationId: randomUUID() } });
        const remaining = [{ environmentId: f.environment.id, place: 'computer' }];
        const domain = await db.deploymentDomain.findFirstOrThrow({ where: { targetLinkId: f.link.id } });
        await db.deploymentDomain.update({ where: { id: domain.id }, data: { deletedAt: null, state: 'active' } });
        expect(await readRemaining(f.account.id)).toEqual(remaining);
        await db.deploymentDomain.update({ where: { id: domain.id }, data: { deletedAt: new Date() } });

        // A tombstone is insufficient without exact proof for its own placement.
        await db.deployment.update({ where: { id: f.receipt.id }, data: {
            teardownProof: { ...teardownProof(f.machine, false), targetLinkRevision: 1 },
        } });
        expect(await readRemaining(f.account.id)).toEqual(remaining);
        await db.deployment.update({ where: { id: f.receipt.id }, data: {
            teardownProof: { ...teardownProof(f.machine, false), targetLinkRevision: 2 },
        } });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.deploymentTargetLink.findUnique({ where: { id: f.link.id } })).toBeNull();
    });

    it('erases an undeleted Link after completed provider-absent teardown even when its controller installation changed', async () => {
        const f = await fixture(false);
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: {
            sourceKind: 'plugin', hostTargetId: null, pluginId: 'happier.deploy.vercel', contributionLocalId: 'vercel',
            targetKind: 'vercel', state: 'configured', revision: 2, deletedAt: null, detachedAt: null,
            machineId: f.machine.id, installationId: f.machine.installationId!,
            machines: { deleteMany: {} },
        } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: {
            operation: 'teardown', state: 'succeeded', settledAt: new Date(),
            teardownProof: teardownProof(f.machine, false),
        } });
        await db.machine.update({ where: { id: f.machine.id }, data: { installationId: randomUUID() } });

        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: f.account.id } })).toBeNull();
        expect(await db.deploymentTargetLink.findUnique({ where: { id: f.link.id } })).toBeNull();
    });

    it('erases a retired graph and reports the platform resource its teardown retained', async () => {
        const f = await fixture(true);
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: {
            sourceKind: 'plugin', hostTargetId: null,
            pluginId: 'example.platform', contributionLocalId: 'runtime', targetKind: 'platform', state: 'provisioned',
            machineId: f.machine.id, installationId: f.machine.installationId!,
            machines: { deleteMany: {} },
        } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: { teardownProof: teardownProof(f.machine, true) } });
        expect(await readRemaining(f.account.id)).toEqual([{ environmentId: f.environment.id, place: 'platform' }]);
        expect(await deleteAccountForErasure({ accountId: f.account.id }))
            .toEqual({ status: 'deleted', unconfirmedExternalSteps: [], deploymentsMayRemain: true });
        expect(await db.account.findUnique({ where: { id: f.account.id } })).toBeNull();
    });

    it('retains the Environment and receipt history after settings loss even if its Source is deleted', async () => {
        const f = await fixture(true);
        const team = await db.team.create({ data: { name: 'Retained Team' } });
        await db.projectSource.update({ where: { id: f.source.id }, data: {
            owner: { kind: 'team', teamId: team.id }, deletedAt: new Date(),
        } });
        const environment = await db.deploymentEnvironment.update({ where: { id: f.environment.id },
            data: { deletedAt: null } });
        await expect(deleteAccountForErasure({ accountId: f.account.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.deploymentEnvironment.findUnique({ where: { id: environment.id } })).resolves.toMatchObject({
            id: environment.id, deletedAt: expect.any(Date), createdByAccountId: null, contentArtifactId: null,
        });
        await expect(db.deployment.findUnique({ where: { id: f.receipt.id } })).resolves.toMatchObject({
            id: f.receipt.id, requestedByAccountId: null, state: f.receipt.state,
        });
    });

    it('erases an E2EE Account after its Team Source and Environment were retired', async () => {
        const f = await fixture(true, 'e2ee');
        const team = await db.team.create({ data: { name: 'Retiring Team' } });
        const member = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'owner' } });
        await db.projectSource.update({ where: { id: f.source.id }, data: {
            owner: { kind: 'team', teamId: team.id }, deletedAt: new Date(),
        } });

        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: f.account.id } })).toBeNull();
        expect(await db.projectSource.findUnique({ where: { id: f.source.id }, select: {
            owner: true, createdByAccountId: true, deletedAt: true,
        } })).toEqual({ owner: { kind: 'team', teamId: team.id }, createdByAccountId: null, deletedAt: expect.any(Date) });
        await expect(db.projectDeploymentDefaults.findUnique({ where: { projectSourceId: f.source.id } }))
            .resolves.toMatchObject({ contentArtifactId: null, contentHeaderVersion: null, contentBodyVersion: null, revision: 2 });
        expect(await db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).toMatchObject({
            createdByAccountId: null, contentArtifactId: null, deletedAt: f.environment.deletedAt,
        });
        expect(await db.deploymentTargetLink.findUnique({ where: { id: f.link.id } })).toMatchObject({
            createdByAccountId: null, contentArtifactId: null, deletedAt: f.link.deletedAt,
        });
        expect(await db.deployment.count({ where: { environmentId: f.environment.id } })).toBe(1);
        expect(await db.deploymentDomain.count({ where: { environmentId: f.environment.id } })).toBe(1);
        expect(await db.team.findUnique({ where: { id: team.id } })).toEqual(team);
        expect(await db.teamMembership.findUnique({ where: { id: membership.id } })).toEqual(membership);
    });

    it('erases an Own-server Environment after successful teardown, with a revoked Machine and the erased grantee’s grant', async () => {
        const f = await fixture(true);
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.deploymentEnvironmentDeployer.create({ data: {
            environmentId: f.environment.id, purpose: 'deploy', principalKind: 'account',
            principalId: grantee.id, createdByAccountId: f.account.id,
        } });
        expect(await deleteAccountForErasure({ accountId: grantee.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        await db.machine.update({ where: { id: f.machine.id }, data: { revokedAt: new Date() } });
        await db.projectSource.update({ where: { id: f.source.id }, data: { deletedAt: new Date() } });
        await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: {
            buildMachineId: f.machine.id, deployerMode: 'chosen',
        } });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).toBeNull();
        expect(await db.machine.findUnique({ where: { id: f.machine.id } })).toBeNull();
    });

    it('reports the managed Worker until Detach and erases when its provider credential is absent', async () => {
        const f = await fixture(false);
        await db.machine.update({ where: { id: f.machine.id }, data: {
            metadata: encodePlainMachineStoredContent({ host: 'Purge', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: { operation: 'deploy', state: 'succeeded', settledAt: new Date() } });
        // Persist the Worker as provisioned without a connected Account, as after credential withdrawal.
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: {
            sourceKind: 'plugin', hostTargetId: null, pluginId: 'cloudflare', contributionLocalId: 'workers',
            targetKind: 'cloudflare-workers', state: 'provisioned',
            machineId: f.machine.id, installationId: f.machine.installationId!,
            machines: { deleteMany: {} },
        } });
        await db.deploymentDomain.create({ data: {
            targetLinkId: f.link.id, environmentId: f.environment.id, createdByAccountId: f.account.id,
            state: 'active', contentArtifactId: f.artifact.id, contentBodyVersion: 1, contentHeaderVersion: 1,
        } });
        await db.automation.create({ data: {
            accountId: f.account.id, name: 'Worker cleanup', enabled: true, deploymentEnvironmentId: f.environment.id, templateCiphertext: '{}',
        } });
        expect(await readRemaining(f.account.id)).toEqual([{ environmentId: f.environment.id, place: 'platform' }]);
        const serverId = await getOrCreateServerIdentityId();
        expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.account.id, {
            serverId, environmentId: f.environment.id, expectedRevision: f.environment.revision,
            requestKey: randomUUID(), detachKeepRunning: true,
        }))).toMatchObject({ ok: true, detached: true });
        expect(await db.deploymentTargetLink.findUnique({ where: { id: f.link.id } })).toMatchObject({ state: 'detached' });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.deploymentDomain.count({ where: { targetLinkId: f.link.id } })).toBe(0);
    });

    it.each(['offline', 'revoked', 'offline with a waiting deploy', 'offline after a failed removal'] as const)(
        'erases an Account whose app runs on a computer Happier cannot reach (%s)', async state => {
            const f = await fixture(false);
            const other = await fixture(false);
            await db.deployment.updateMany({ where: { id: { in: [f.receipt.id, other.receipt.id] } }, data: {
                operation: 'deploy', state: 'succeeded', requestedAt: new Date(1), settledAt: new Date(1),
            } });
            for (const { link, receipt, environment } of [f, other]) {
                await db.deploymentTargetLink.update({ where: { id: link.id }, data: { state: 'deployed', activeDeploymentId: receipt.id } });
                await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
            }
            await db.machine.update({ where: { id: f.machine.id }, data: { active: false,
                revokedAt: state === 'revoked' ? new Date() : null } });
            if (state === 'offline with a waiting deploy') {
                await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: {
                    pendingDeployContent: { pendingDeploy: { t: 'encrypted', c: 'waiting' } },
                } });
            }
            if (state === 'offline after a failed removal') {
                await db.deployment.create({ data: {
                    environmentId: f.environment.id, targetLinkId: f.link.id, operation: 'teardown', state: 'outcome_unknown',
                    requestKey: randomUUID(), actionOperationId: randomUUID(), requestedByAccountId: f.account.id,
                    requestedAt: new Date(2), startedAt: new Date(3), settledAt: new Date(4),
                    contentArtifactId: f.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
                } });
            }
            const otherGraph = () => Promise.all([
                db.deploymentEnvironment.findUnique({ where: { id: other.environment.id } }),
                db.deploymentTargetLink.findUnique({ where: { id: other.link.id }, include: { machines: true } }),
                db.deployment.findUnique({ where: { id: other.receipt.id } }),
                db.machine.findUnique({ where: { id: other.machine.id } }),
            ]);
            const untouched = await otherGraph();

            expect(await readRemaining(f.account.id)).toEqual([{ environmentId: f.environment.id, place: 'computer' }]);
            expect(await deleteAccountForErasure({ accountId: f.account.id }))
                .toEqual({ status: 'deleted', unconfirmedExternalSteps: [], deploymentsMayRemain: true });
            expect(await db.account.findUnique({ where: { id: f.account.id } })).toBeNull();
            expect(await db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).toBeNull();
            expect(await db.machine.findUnique({ where: { id: f.machine.id } })).toBeNull();
            expect(await db.artifact.findUnique({ where: { id: f.artifact.id } })).toBeNull();
            expect(await otherGraph()).toEqual(untouched);
        });

    it('reports every target on its own, with what tells same-named apps apart', async () => {
        const f = await fixture(false);
        await db.deployment.update({ where: { id: f.receipt.id }, data: { operation: 'deploy', state: 'succeeded', settledAt: new Date() } });
        await db.projectSource.update({ where: { id: f.source.id }, data: { name: 'Shop' } });
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { state: 'deployed' } });
        const content = { contentArtifactId: f.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const blog = await db.projectSource.create({ data: { createdByAccountId: f.account.id,
            owner: { kind: 'account', accountId: f.account.id }, name: 'Blog', audience: [], attachments: [] } });
        const blogEnvironment = await db.deploymentEnvironment.create({ data: { projectSourceId: blog.id,
            createdByAccountId: f.account.id, controllerMachineId: f.machine.id, protection: 'nonProduction',
            purpose: 'standard', deployerMode: 'managers', ...content } });
        const platform = (targetKind: string, role: string) => db.deploymentTargetLink.create({ data: { environmentId: blogEnvironment.id,
            createdByAccountId: f.account.id, role, sourceKind: 'plugin', pluginId: `happier.${targetKind}`, contributionLocalId: role,
            targetKind, state: 'provisioned', ...content } });
        const [vercel, neon] = [await platform('vercel', 'runtime'), await platform('neon', 'data')];
        const decision = await inTx(tx => purgeRetiredAccountDeploymentGraphInTx(tx, { accountId: f.account.id, preflight: true }));
        if (decision.status !== 'ok') throw new Error(JSON.stringify(decision));
        const shared = { environmentContent: content, targetContent: content };
        expect(decision.remainingDeployments).toHaveLength(3);
        expect(decision.remainingDeployments).toEqual(expect.arrayContaining([
            { environmentId: f.environment.id, targetLinkId: f.link.id, targetKind: 'ownServer', place: 'computer',
                machineIds: [f.machine.id], projectName: 'Shop', ...shared },
            { environmentId: blogEnvironment.id, targetLinkId: vercel.id, targetKind: 'vercel', place: 'platform', projectName: 'Blog', ...shared },
            { environmentId: blogEnvironment.id, targetLinkId: neon.id, targetKind: 'neon', place: 'platform', projectName: 'Blog', ...shared },
        ]));

        await db.deploymentEnvironment.update({ where: { id: blogEnvironment.id }, data: {
            deletedAt: new Date(), contentArtifactId: null,
        } });
        expect(await readRemaining(f.account.id)).toEqual([{ environmentId: f.environment.id, place: 'computer' }]);
    });

    it.each([false, true])('reports a managed deployment until explicit detach after failed teardown (revoked Machine: %s)', async revoked => {
        const f = await fixture(false);
        await db.machine.update({ where: { id: f.machine.id }, data: {
            metadata: encodePlainMachineStoredContent({ host: 'Purge', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: {
            operation: 'deploy', state: 'succeeded', requestedAt: new Date(1), settledAt: new Date(1),
        } });
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: {
            state: 'deployed', activeDeploymentId: f.receipt.id,
        } });
        await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { runtimeTargetLinkId: f.link.id } });
        const remaining = [{ environmentId: f.environment.id, place: 'computer' }];
        expect(await readRemaining(f.account.id)).toEqual(remaining);
        await db.deployment.create({ data: {
            environmentId: f.environment.id, targetLinkId: f.link.id, operation: 'teardown', state: 'failed',
            requestKey: randomUUID(), actionOperationId: randomUUID(), requestedByAccountId: f.account.id,
            predecessorDeploymentId: f.receipt.id, requestedAt: new Date(2), startedAt: new Date(3), settledAt: new Date(4),
            contentArtifactId: f.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        } });
        if (revoked) await db.machine.update({ where: { id: f.machine.id }, data: { revokedAt: new Date(), active: false } });
        expect(await readRemaining(f.account.id)).toEqual(remaining);
        const serverId = await getOrCreateServerIdentityId();
        const disposition = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.account.id, {
            serverId, environmentId: f.environment.id, expectedRevision: f.environment.revision,
            requestKey: randomUUID(), detachKeepRunning: true,
        }));
        expect(disposition.ok, JSON.stringify(disposition)).toBe(true);
        expect(disposition).toMatchObject({ detached: true });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).toBeNull();
    });

    it('clears erased receipt pointers and keeps the surviving promotion readable', async () => {
        const own = await fixture(true);
        const foreign = await fixture(true);
        await db.deployment.update({ where: { id: foreign.receipt.id }, data: { operation: 'promote', contentArtifactId: null,
            predecessorDeploymentId: own.receipt.id, promotedFromDeploymentId: own.receipt.id } });
        await expect(deleteAccountForErasure({ accountId: own.account.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.deployment.findUnique({ where: { id: own.receipt.id } })).resolves.toBeNull();
        await expect(db.deployment.findUnique({ where: { id: foreign.receipt.id } })).resolves.toMatchObject({
            predecessorDeploymentId: null, promotedFromDeploymentId: null,
        });
        await expect(readDeploymentReceiptInTx(db, foreign.account.id, {
            serverId: await getOrCreateServerIdentityId(), deploymentId: foreign.receipt.id,
        })).resolves.toMatchObject({ ok: true, deployment: { id: foreign.receipt.id, operation: 'promote', state: 'succeeded' } });
    });

    it('clears a retired preview’s references and keeps its receipt readable', async () => {
        const own = await fixture(true);
        const foreign = await fixture(true);
        const preview = await db.deploymentEnvironment.update({ where: { id: foreign.environment.id }, data: {
            purpose: 'preview', previewTemplateEnvironmentId: own.environment.id, previewRepositoryId: own.source.id,
            previewPullRequestId: '4', previewTargetLinkId: own.link.id, deletedAt: null,
        } });
        await db.deployment.update({ where: { id: foreign.receipt.id }, data: { contentArtifactId: null } });
        await expect(deleteAccountForErasure({ accountId: own.account.id })).resolves.toMatchObject({
            status: 'failed', blocker: { reason: 'graph_dependencies' },
        });
        await db.deploymentEnvironment.update({ where: { id: preview.id }, data: { deletedAt: foreign.environment.deletedAt } });
        await expect(deleteAccountForErasure({ accountId: own.account.id })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.deploymentEnvironment.findUnique({ where: { id: preview.id } })).resolves.toMatchObject({
            purpose: 'standard', deletedAt: foreign.environment.deletedAt, contentArtifactId: foreign.artifact.id,
            previewTemplateEnvironmentId: null, previewRepositoryId: null, previewPullRequestId: null, previewTargetLinkId: null,
        });
        await expect(readDeploymentReceiptInTx(db, foreign.account.id, {
            serverId: await getOrCreateServerIdentityId(), deploymentId: foreign.receipt.id,
        })).resolves.toMatchObject({ ok: true, deployment: { id: foreign.receipt.id, state: 'succeeded' } });
    });

    it('erases a retired graph with its disabled retained Automation', async () => {
        const f = await fixture(true);
        await db.automation.create({ data: { accountId: f.account.id, name: 'Retired deployment', enabled: false,
            deploymentEnvironmentId: f.environment.id, templateCiphertext: '{}' } });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
    });

    it('publishes the erased Environment change to Source and target Link guests', async () => {
        const f = await fixture(false);
        const sourceGuest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const linkGuest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const unrelated = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.projectSource.update({ where: { id: f.source.id }, data: {
            audience: [{ level: 'view', principal: { kind: 'account', accountId: sourceGuest.id } }],
        } });
        const linkArtifact = await db.artifact.create({ data: { id: randomUUID(), accountId: f.account.id,
            kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { contentArtifactId: linkArtifact.id } });
        await db.artifactGrant.create({ data: { artifactId: linkArtifact.id, principalKind: 'account', accountId: linkGuest.id,
            accessLevel: 'view', createdByAccountId: f.account.id } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: {
            state: 'succeeded', settledAt: new Date(), teardownProof: teardownProof(f.machine, false),
        } });

        await withAuthenticatedTestApp(registerAccountErasureRoute, async app => {
            const headers = { 'x-test-user-id': f.account.id };
            const preview = await app.inject({ method: 'GET', url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, headers });
            expect(preview.statusCode, preview.body).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(preview.json()).sharedEnvironments).toMatchObject([
                { environmentId: f.environment.id, memberCount: 2 },
            ]);
            const result = await app.inject({ method: 'POST', url: ACCOUNT_ERASURE_HTTP_PATH_V1,
                headers, payload: { confirmation: 'DELETE' } });
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ status: 'deleted' });
        });
        await expect(db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).resolves.toBeNull();
        const change = buildDeploymentAccountChangeV1({
            projectSourceId: f.source.id, environmentId: f.environment.id, revision: f.environment.revision + 1,
        });
        const changes = await db.accountChange.findMany({
            where: { kind: 'account', entityId: change.entityId },
            select: { accountId: true, hint: true },
        });
        expect(changes).toHaveLength(2);
        expect(changes).toEqual(expect.arrayContaining([
            { accountId: sourceGuest.id, hint: change.hint },
            { accountId: linkGuest.id, hint: change.hint },
        ]));
        expect(changes.some(({ accountId }) => accountId === unrelated.id)).toBe(false);
    });

    it('keeps a colleague’s Automation after its shared Environment is erased', async () => {
        const own = await fixture(true);
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const automation = await db.automation.create({ data: { accountId: other.id, name: 'Shared Environment',
            enabled: true, deploymentEnvironmentId: own.environment.id, templateCiphertext: '{}' } });
        expect(await deleteAccountForErasure({ accountId: own.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.automation.findUnique({ where: { id: automation.id } })).toMatchObject({
            accountId: other.id, deploymentEnvironmentId: null, name: automation.name, enabled: false, deletedAt: null,
        });
    });

    it('scrubs erased Environment IDs from surviving Account change hints while preserving coarse invalidation', async () => {
        const own = await fixture(true);
        const retained = await fixture(false);
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const erasedAutomation = await db.automation.create({ data: { accountId: other.id, name: 'Erased Environment',
            enabled: false, deploymentEnvironmentId: own.environment.id, templateCiphertext: '{}' } });
        const retainedAutomation = await db.automation.create({ data: { accountId: other.id, name: 'Retained Environment',
            enabled: false, deploymentEnvironmentId: retained.environment.id, templateCiphertext: '{}' } });

        expect(await deleteAutomation({ accountId: other.id, automationId: erasedAutomation.id })).toBeTruthy();
        expect(await deleteAutomation({ accountId: other.id, automationId: retainedAutomation.id })).toBeTruthy();

        const beforeErasedChange = await db.accountChange.findUniqueOrThrow({
            where: { accountId_kind_entityId: { accountId: other.id, kind: 'automation', entityId: erasedAutomation.id } },
            select: { cursor: true, hint: true },
        });
        expect(beforeErasedChange.hint).toEqual({ deploymentSavedCheckEnvironmentId: own.environment.id });

        expect(await deleteAccountForErasure({ accountId: own.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });

        const afterErasedChange = await db.accountChange.findUnique({
            where: { accountId_kind_entityId: { accountId: other.id, kind: 'automation', entityId: erasedAutomation.id } },
            select: { cursor: true, hint: true },
        });
        expect(afterErasedChange).toEqual({ cursor: beforeErasedChange.cursor, hint: null });

        const afterRetainedChange = await db.accountChange.findUnique({
            where: { accountId_kind_entityId: { accountId: other.id, kind: 'automation', entityId: retainedAutomation.id } },
            select: { hint: true },
        });
        expect(afterRetainedChange?.hint).toEqual({ deploymentSavedCheckEnvironmentId: retained.environment.id });
    });

    it.each(['machine', 'target lineage', 'definition Artifact'] as const)('erases owned history with an outgoing foreign %s reference', async (dependency) => {
        const own = await fixture(true);
        const foreign = await fixture(true);
        if (dependency === 'machine') {
            await db.deploymentEnvironment.update({ where: { id: own.environment.id }, data: { buildMachineId: foreign.machine.id } });
        } else if (dependency === 'target lineage') {
            await db.deploymentTargetLink.update({ where: { id: own.link.id }, data: { predecessorTargetLinkId: foreign.link.id } });
        } else {
            await db.deploymentEnvironment.update({ where: { id: own.environment.id }, data: { contentArtifactId: foreign.artifact.id } });
        }
        expect(await deleteAccountForErasure({ accountId: own.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.deployment.findUnique({ where: { id: own.receipt.id } })).toBeNull();
        expect(await db.deployment.findUnique({ where: { id: foreign.receipt.id } })).toEqual(foreign.receipt);
        expect(await db.machine.findUnique({ where: { id: foreign.machine.id } })).toEqual(foreign.machine);
        expect(await db.artifact.findUnique({ where: { id: foreign.artifact.id } })).toEqual(foreign.artifact);
    });
}
