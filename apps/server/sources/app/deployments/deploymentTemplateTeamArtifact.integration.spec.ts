import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import nacl from 'tweetnacl';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    ArtifactAccessRecipientCensusResponseV1Schema,
    ArtifactJsonCreateHttpInputV1Schema,
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    computeMachineOwnerEnvelopeFingerprintV1,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import {
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
    EXTERNAL_ACTION_REVIEWED_CHILD_HEADER,
    createDeploymentEnvironmentContentArtifactIdV1,
    projectDeploymentPreparationAdmissionV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
  encodeReviewedActionChildHttpProofV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    createDeploymentCandidatePublicationV1, createDeploymentPreparationContentArtifactIdV1, type DeploymentPreparationContentSlotV1,
} from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { createDeploymentEnvironmentInTx } from '@/app/deployments/deploymentEnvironmentService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';
import { createEncryptionFixtureAccount, sealEnrolledRecipientKey } from './deploymentAccountRecipient.testkit';

describe('signed deployment preparation for a Team Project Source', () => {
    const serverId = `srv_${'b'.repeat(32)}`;
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-preparation-team-artifact-',
            initAuth: true, initEncrypt: true, env: { HAPPIER_SERVER_IDENTITY_ID: serverId } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    describe.each([DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1])('%s', actionId => {
        it.each(['plain', 'e2ee'] as const)('shares only this invocation’s %s Artifacts through a foreign Team Machine', async encryptionMode => {
            const account = await createEncryptionFixtureAccount(encryptionMode);
            const custodian = await createEncryptionFixtureAccount(encryptionMode);
            const sourceTeam = await db.team.create({ data: { name: 'Project Source Team' } });
            const otherTeam = await db.team.create({ data: { name: 'Other Team' } });
            const teamOwner = { kind: 'team' as const, teamId: sourceTeam.id };
            await db.teamMembership.createMany({ data: [
                { teamId: sourceTeam.id, accountId: account.id, role: 'owner' },
                { teamId: sourceTeam.id, accountId: custodian.id, role: 'member' },
                { teamId: otherTeam.id, accountId: account.id, role: 'owner' },
            ] });
            const installationKey = installationKeyPairFixture();
            const machineId = randomUUID();
            const installationId = randomUUID();
            await db.machine.create({ data: { id: machineId, accountId: custodian.id, installationId,
                installationMlDsa65PublicKey: new Uint8Array(installationKey.publicKey),
                metadata: encodePlainMachineStoredContent({ host: 'Team carrier', platform: 'linux',
                    happyCliVersion: 'test', homeDir: '/tmp', happyHomeDir: '/tmp/happier' }),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
            await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: sourceTeam.id, accessLevel: 'admin',
                createdByAccountId: custodian.id }), accessLevel: 'admin', machineId } });
            const source = await inTx(tx => createProjectSourceInTx(tx, account.id, { serverId, requestKey: randomUUID(),
                name: 'Team destination', owner: teamOwner }));
            if (!source.ok) throw new Error(source.error);

            const publication = async (id: string, kind = DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 as string) => {
                const dataKey = nacl.randomBytes(32);
                const ownerKey = encryptionMode === 'plain' ? null : await sealEnrolledRecipientKey(account.id, dataKey, 'artifact');
                const body = ArtifactJsonCreateHttpInputV1Schema.parse({
                    id, kind,
                    header: encryptionMode === 'plain' ? encodePlainArtifactStoredContent({ kind: kind.slice('v1:other:'.length), title: '' })
                        : privacyKit.encodeBase64(nacl.randomBytes(48)),
                    body: encryptionMode === 'plain' ? encodePlainArtifactStoredContent({ body: '{}' }) : privacyKit.encodeBase64(nacl.randomBytes(48)),
                    dataEncryptionKey: ownerKey?.encryptedDataKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    ...(ownerKey ? { expectedOwnerContentPublicKeyFingerprint: ownerKey.recipientContentPublicKeyFingerprint } : {}),
                });
                const storedBytes = { header: privacyKit.decodeBase64(body.header), body: privacyKit.decodeBase64(body.body),
                    dataEncryptionKey: privacyKit.decodeBase64(body.dataEncryptionKey) };
                return { body, dataKey, storedBytes };
            };
            const unrelated = await publication(randomUUID());
            await db.artifact.create({ data: { ...unrelated.storedBytes, id: unrelated.body.id, accountId: account.id } });

            const slots: DeploymentPreparationContentSlotV1[] = ['environment', 'runtimeLink'];
            const createPreview = async () => {
                const content = await db.artifact.create({ data: { ...unrelated.storedBytes, kind: unrelated.body.kind, accountId: account.id,
                    id: randomUUID() } });
                const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id, createdByAccountId: account.id,
                    protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId,
                    contentArtifactId: content.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
                const createLink = (role: 'runtime' | 'data') => db.deploymentTargetLink.create({ data: {
                    environmentId: environment.id, createdByAccountId: account.id, role, state: 'configured',
                    ...(role === 'runtime' ? { sourceKind: 'host', targetKind: 'ownServer', hostTargetId: 'own-server' }
                        : { sourceKind: 'plugin', targetKind: 'data', pluginId: 'data-plugin', contributionLocalId: 'data' }),
                    contentArtifactId: content.id, contentHeaderVersion: 1, contentBodyVersion: 1,
                } });
                const runtime = await createLink('runtime');
                const data = await createLink('data');
                await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: runtime.id } });
                slots.push({ templateDataTargetLinkId: data.id });
                return { templateEnvironmentId: environment.id, expectedTemplateRevision: environment.revision,
                    runtimeTargetLinkId: runtime.id, pullRequestId: 'preview-pr' };
            };
            const preview = actionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 ? await createPreview() : undefined;
            const target = { kind: 'machine' as const, machineId };
            const environment = { kind: 'create' as const, name: 'Team app', requestKey: randomUUID(), protection: 'nonProduction' as const,
                purpose: 'standard' as const, deployerMode: 'managers' as const, controllerMachineId: machineId };
            const mint = async (mode: 'apply' | 'preview', requestId: string = randomUUID()) => {
                const createInput = (selected: NonNullable<typeof preview>) => ({ mode, serverId, projectSourceId: source.source.id,
                    name: environment.name, requestKey: environment.requestKey, protection: environment.protection, purpose: 'preview' as const,
                    deployerMode: environment.deployerMode, controllerMachineId: machineId, preview: selected,
                    // A prepared Create can carry an existing candidate; that remains a read operand.
                    contentArtifactId: unrelated.body.id, contentHeaderVersion: 1, contentBodyVersion: 1 });
                const templateInput = () => ({ mode, serverId, machineId, projectSourceId: source.source.id,
                    templateRef: { sourceId: 'apps', itemId: 'web', version: '1',
                        ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } },
                    environment, target: { kind: 'new' as const, installationId },
                    destination: { kind: 'stored' as const }, bindings: [] });
                const input = preview ? createInput(preview) : templateInput();
                const authorization = await auth.mintExternalActionExecutionAuthorization({
                    serverIdentityId: serverId, accountId: account.id, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
                    actionId, requestId, target, machineId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
                    deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input),
                }, { input });
                expect(authorization.binding).toMatchObject({ accountId: account.id, custodianAccountId: custodian.id, installationId });
                return authorization;
            };
            const apply = await mint('apply');
            const another = await mint('apply');
            const replay = await mint('apply', apply.binding.requestId);
            const previewOnly = preview ? undefined : await mint('preview');

            await withAuthenticatedTestApp(artifactsRoutes, async app => {
                const request = (method: 'GET' | 'POST' | 'PUT', path: string, body?: object, authorization = apply) =>
                    app.inject({ method, url: path, ...(body === undefined ? {} : { payload: body }),
                        headers: { ...currentAccountStoredContentCompatibilityHeaders,
                            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                                authorizationToken: authorization.token, effectActionId: actionId, target,
                                requestId: authorization.binding.requestId, installationId, method, path, body, privateKey: installationKey.secretKey,
                            }),
                        },
                    });
                const accessPath = (id: string, step: string) => `/v1/artifacts/${id}/access/${step}`;
                const grant = async (artifactId: string, authorization = apply, principal = teamOwner, accessLevel = 'admin') =>
                    request('PUT', accessPath(artifactId, 'grants'), { artifactId, principal, accessLevel }, authorization);
                const envelope = async (artifactId: string, created: Awaited<ReturnType<typeof publication>>, authorization = apply) => request(
                    'POST', accessPath(artifactId, 'key-envelopes'), { artifactId, expectedDataEncryptionKey: created.body.dataEncryptionKey,
                        recipientKeyEnvelopes: [await sealEnrolledRecipientKey(custodian.id, created.dataKey, 'artifact')] },
                    authorization);

                expect((await grant(unrelated.body.id)).statusCode, 'unrelated requester-owned unkinded Artifact').toBe(401);
                if (encryptionMode === 'e2ee') expect((await envelope(unrelated.body.id, unrelated)).statusCode).toBe(401);
                expect(await db.artifactGrant.count({ where: { artifactId: unrelated.body.id } })).toBe(0);

                if (!preview) {
                    expect((await request('GET', `/v1/artifacts/${unrelated.body.id}`)).statusCode, 'requester document outside this job').toBe(401);
                    expect((await request('GET', `/v1/artifacts/${unrelated.body.id}`, undefined, previewOnly)).statusCode).toBe(401);
                }

                const publishedIds = new Set<string>();
                for (const slot of slots) {
                    const artifactId = createDeploymentPreparationContentArtifactIdV1(apply.binding, slot);
                    expect(createDeploymentPreparationContentArtifactIdV1(replay.binding, slot)).toBe(artifactId);
                    expect(publishedIds.has(artifactId)).toBe(false);
                    publishedIds.add(artifactId);
                    const kind = slot === 'environment' ? DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 : DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1;
                    const created = await publication(artifactId, kind);
                    expect((await request('POST', '/v1/artifacts', created.body)).statusCode, 'create this invocation’s Artifact').toBe(200);
                    expect((await request('POST', '/v1/artifacts', (await publication(artifactId, kind)).body, replay)).statusCode, 'retry create').toBe(200);
                    expect((await grant(artifactId, replay)).statusCode, 'grant on this invocation’s Artifact').toBe(200);
                    expect((await grant(artifactId, another)).statusCode).toBe(401);
                    expect((await grant(artifactId, apply, { kind: 'team', teamId: otherTeam.id })).statusCode).toBe(401);
                    expect((await grant(artifactId, apply, teamOwner, 'view')).statusCode).toBe(401);
                    if (previewOnly) expect((await grant(artifactId, previewOnly)).statusCode).toBe(401);
                    expect(await db.artifactGrant.findMany({ where: { artifactId }, select: { teamId: true, accessLevel: true } }))
                        .toEqual([{ teamId: sourceTeam.id, accessLevel: 'admin' }]);

                    if (encryptionMode === 'e2ee') {
                        expect((await request('GET', `/v1/artifacts/${artifactId}`)).statusCode).toBe(200);
                        const census = await request('GET', accessPath(artifactId, 'recipients'));
                        expect(census.statusCode).toBe(200);
                        expect(ArtifactAccessRecipientCensusResponseV1Schema.parse(census.json()).recipients)
                            .toContainEqual(expect.objectContaining({ recipientAccountId: custodian.id }));
                        const response = await envelope(artifactId, created, replay);
                        expect(response.statusCode, 'key envelope on this invocation’s Artifact').toBe(200);
                        expect(response.json()).toEqual({ appliedRecipientAccountIds: [custodian.id], skippedRecipientAccountIds: [] });
                        expect((await envelope(artifactId, created, another)).statusCode).toBe(401);
                    }
                }

                const control = createDeploymentPreparationContentArtifactIdV1(another.binding, 'environment');
                const bytes = (await publication(control)).storedBytes;
                await db.artifact.create({ data: { ...bytes, id: control, accountId: custodian.id, kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } });
                expect((await grant(control, another)).statusCode, 'another Account’s Artifact even at the exact ID').toBe(401);
                await db.artifact.update({ where: { id: control }, data: { accountId: account.id, kind: 'v1:other:note.v1' } });
                expect((await grant(control, another)).statusCode, 'non-deployment kind even at the exact ID').toBe(401);
            }, { authentication: 'real' });
        });
    });

    it.each(['plain', 'e2ee'] as const)('shares the %s Template bindings candidate of this invocation under its root', async encryptionMode => {
        const actionId = DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1;
        const account = await createEncryptionFixtureAccount(encryptionMode);
        const custodian = await createEncryptionFixtureAccount(encryptionMode);
        const team = await db.team.create({ data: { name: 'Bindings Team' } });
        const teamOwner = { kind: 'team' as const, teamId: team.id };
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: account.id, role: 'owner' }, { teamId: team.id, accountId: custodian.id, role: 'member' },
        ] });
        const installationKey = installationKeyPairFixture();
        const machineId = randomUUID();
        const installationId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: custodian.id, installationId,
            installationMlDsa65PublicKey: new Uint8Array(installationKey.publicKey),
            metadata: encodePlainMachineStoredContent({ host: 'Team carrier', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/tmp', happyHomeDir: '/tmp/happier' }),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
        await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin',
            createdByAccountId: custodian.id }), accessLevel: 'admin', machineId } });
        const source = await inTx(tx => createProjectSourceInTx(tx, account.id, { serverId, requestKey: randomUUID(),
            name: 'Team bindings destination', owner: teamOwner }));
        if (!source.ok) throw new Error(source.error);
        const publication = async (id: string) => {
            const dataKey = nacl.randomBytes(32);
            const ownerKey = encryptionMode === 'plain' ? null : await sealEnrolledRecipientKey(account.id, dataKey, 'artifact');
            const body = ArtifactJsonCreateHttpInputV1Schema.parse({ id, kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
                header: encryptionMode === 'plain' ? encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1.slice('v1:other:'.length), title: '' })
                    : privacyKit.encodeBase64(nacl.randomBytes(48)),
                body: encryptionMode === 'plain' ? encodePlainArtifactStoredContent({ body: '{}' }) : privacyKit.encodeBase64(nacl.randomBytes(48)),
                dataEncryptionKey: ownerKey?.encryptedDataKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    ...(ownerKey ? { expectedOwnerContentPublicKeyFingerprint: ownerKey.recipientContentPublicKeyFingerprint } : {}) });
            return { body, dataKey, storedBytes: { header: privacyKit.decodeBase64(body.header), body: privacyKit.decodeBase64(body.body),
                dataEncryptionKey: privacyKit.decodeBase64(body.dataEncryptionKey) } };
        };
        const current = await publication(randomUUID());
        const content = await db.artifact.create({ data: { ...current.storedBytes, id: current.body.id, accountId: account.id,
            kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } });
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id, createdByAccountId: account.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId,
            contentArtifactId: content.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
        const unrelated = await publication(randomUUID());
        await db.artifact.create({ data: { ...unrelated.storedBytes, id: unrelated.body.id, accountId: account.id } });
        const stored = async (kind: string) => db.artifact.create({ data: { ...(await publication(randomUUID())).storedBytes,
            id: randomUUID(), accountId: account.id, kind } });
        const linkContent = await stored(DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1);
        const link = await db.deploymentTargetLink.create({ data: { environmentId: environment.id, createdByAccountId: account.id,
            role: 'data', state: 'configured', sourceKind: 'plugin', targetKind: 'data', pluginId: 'data-plugin', contributionLocalId: 'data',
            contentArtifactId: linkContent.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
        const receiptContent = await stored('v1:other:deployment-receipt.v1');
        const receipt = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id, requestedByAccountId: account.id,
            operation: 'deploy', actionOperationId: randomUUID(), requestKey: randomUUID(), state: 'succeeded', contentArtifactId: receiptContent.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
        const defaults = await stored('v1:other:project-deployment-defaults.v1');
        await db.projectDeploymentDefaults.create({ data: { projectSourceId: source.source.id,
            contentArtifactId: defaults.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
        const foreignContent = await stored(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1);
        await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id, createdByAccountId: account.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId,
            contentArtifactId: foreignContent.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
        const target = { kind: 'machine' as const, machineId };
        const mint = async () => {
            const requestId = randomUUID();
            const input = { mode: 'apply' as const, serverId, machineId, projectSourceId: source.source.id,
                templateRef: { sourceId: 'apps', itemId: 'web', version: '1', ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } },
                environment: { kind: 'existing' as const, environmentId: environment.id, expectedRevision: environment.revision },
                target: { kind: 'new' as const, installationId }, destination: { kind: 'stored' as const }, bindings: [] };
            return auth.mintExternalActionExecutionAuthorization({
                serverIdentityId: serverId, accountId: account.id, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
                actionId, requestId, target, machineId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
                deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input),
            }, { input });
        };
        const apply = await mint();
        const another = await mint();
        const bindingsId = (authorization: typeof apply) => createDeploymentEnvironmentContentArtifactIdV1({ ...authorization.binding,
            actionId: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, environmentId: environment.id });

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            // The bindings child publishes its candidate and shares it under the root's signed carrier.
            const request = (method: 'GET' | 'POST' | 'PUT', path: string, body?: object, authorization = apply) =>
                app.inject({ method, url: path, ...(body === undefined ? {} : { payload: body }),
                    headers: { ...currentAccountStoredContentCompatibilityHeaders,
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                            authorizationToken: authorization.token, effectActionId: actionId, target,
                            requestId: authorization.binding.requestId, installationId, method, path, body, privateKey: installationKey.secretKey,
                        }),
                    } });
            const grant = (artifactId: string, authorization = apply) => request('PUT', `/v1/artifacts/${artifactId}/access/grants`,
                { artifactId, principal: teamOwner, accessLevel: 'admin' }, authorization);
            expect((await grant(unrelated.body.id)).statusCode, 'unrelated requester-owned unkinded Artifact').toBe(401);
            const jobContent = { environment: content.id, link: link.contentArtifactId!, receipt: receipt.contentArtifactId!, defaults: defaults.id };
            for (const [name, id] of Object.entries(jobContent)) {
                const opened = await request('GET', `/v1/artifacts/${id}`);
                expect(opened.statusCode, `${name}: ${opened.body}`).toBe(200);
            }
            expect((await request('GET', `/v1/artifacts/${unrelated.body.id}`)).statusCode, 'requester document outside this job').toBe(401);
            expect((await request('GET', `/v1/artifacts/${foreignContent.id}`)).statusCode, 'another Environment of the same Project').toBe(401);
            const artifactId = bindingsId(apply);
            const created = await publication(artifactId);
            expect((await request('POST', '/v1/artifacts', created.body)).statusCode).toBe(200);
            expect((await request('GET', `/v1/artifacts/${artifactId}`)).statusCode, 'its own bindings candidate').toBe(200);
            expect((await request('GET', `/v1/artifacts/${artifactId}`, undefined, another)).statusCode, 'another invocation’s candidate').toBe(401);
            expect((await grant(artifactId)).statusCode, 'grant on this invocation’s bindings candidate').toBe(200);
            expect((await grant(artifactId, another)).statusCode, 'another invocation').toBe(401);
            expect(bindingsId(another)).not.toBe(artifactId);
            if (encryptionMode === 'e2ee') {
                const census = await request('GET', `/v1/artifacts/${artifactId}/access/recipients`);
                expect(census.statusCode, 'recipient census of this invocation’s bindings candidate').toBe(200);
                expect(ArtifactAccessRecipientCensusResponseV1Schema.parse(census.json()).recipients)
                    .toContainEqual(expect.objectContaining({ recipientAccountId: custodian.id }));
                const envelope = await request('POST', `/v1/artifacts/${artifactId}/access/key-envelopes`, { artifactId,
                    expectedDataEncryptionKey: created.body.dataEncryptionKey, recipientKeyEnvelopes: [await sealEnrolledRecipientKey(custodian.id, created.dataKey, 'artifact')] });
                expect(envelope.statusCode, 'key envelope on this invocation’s bindings candidate').toBe(200);
                expect((await request('GET', `/v1/artifacts/${unrelated.body.id}/access/recipients`)).statusCode).toBe(401);
            }
        }, { authentication: 'real' });
    });

    it.each(['plain', 'e2ee'] as const)('shares %s catalogApp Environment Create artifacts and post-commit bindings candidate under its root', async encryptionMode => {
        const actionId = DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1;
        const account = await createEncryptionFixtureAccount(encryptionMode);
        const custodian = await createEncryptionFixtureAccount(encryptionMode);
        const team = await db.team.create({ data: { name: 'Catalog Create Team' } });
        const teamOwner = { kind: 'team' as const, teamId: team.id };
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: account.id, role: 'owner' }, { teamId: team.id, accountId: custodian.id, role: 'member' },
        ] });
        const installationKey = installationKeyPairFixture();
        const machineId = randomUUID();
        const installationId = randomUUID();
        const machineDataKey = nacl.randomBytes(32);
        const machineOwnerDek = encryptionMode === 'plain'
            ? privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)
            : privacyKit.decodeBase64((await sealEnrolledRecipientKey(custodian.id, machineDataKey, 'machine')).encryptedDataKey);
        await db.machine.create({ data: { id: machineId, accountId: custodian.id, installationId,
            installationMlDsa65PublicKey: new Uint8Array(installationKey.publicKey),
            metadata: encryptionMode === 'plain'
                ? encodePlainMachineStoredContent({ host: 'Team carrier', platform: 'linux',
                    happyCliVersion: 'test', homeDir: '/tmp', happyHomeDir: '/tmp/happier' })
                : privacyKit.encodeBase64(nacl.randomBytes(48)),
            dataEncryptionKey: machineOwnerDek } });
        await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin',
            createdByAccountId: custodian.id }), accessLevel: 'admin', machineId } });
        if (encryptionMode === 'e2ee') {
            const requesterKey = await sealEnrolledRecipientKey(account.id, machineDataKey, 'machine');
            await db.machineKeyEnvelope.create({ data: {
                machineId, recipientAccountId: account.id,
                encryptedDataKey: privacyKit.decodeBase64(requesterKey.encryptedDataKey),
                machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(machineOwnerDek),
                recipientContentPublicKeyFingerprint: requesterKey.recipientContentPublicKeyFingerprint,
            } });
        }
        const source = await inTx(tx => createProjectSourceInTx(tx, account.id, { serverId, requestKey: randomUUID(),
            name: 'Team catalog create destination', owner: teamOwner }));
        if (!source.ok) throw new Error(source.error);
        const publication = async (id: string, kind = DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 as string) => {
            const dataKey = nacl.randomBytes(32);
            const ownerKey = encryptionMode === 'plain' ? null : await sealEnrolledRecipientKey(account.id, dataKey, 'artifact');
            const body = ArtifactJsonCreateHttpInputV1Schema.parse({ id, kind,
                header: encryptionMode === 'plain' ? encodePlainArtifactStoredContent({ kind: kind.slice('v1:other:'.length), title: '' })
                    : privacyKit.encodeBase64(nacl.randomBytes(48)),
                body: encryptionMode === 'plain'
                    ? encodePlainArtifactStoredContent({
                        body: kind === DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1
                            ? JSON.stringify(createDeploymentEnvironmentDetailV1().content)
                            : '{}',
                    })
                    : privacyKit.encodeBase64(nacl.randomBytes(48)),
                dataEncryptionKey: ownerKey?.encryptedDataKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    ...(ownerKey ? { expectedOwnerContentPublicKeyFingerprint: ownerKey.recipientContentPublicKeyFingerprint } : {}) });
            return { body, dataKey, storedBytes: { header: privacyKit.decodeBase64(body.header), body: privacyKit.decodeBase64(body.body),
                dataEncryptionKey: privacyKit.decodeBase64(body.dataEncryptionKey) } };
        };

        const target = { kind: 'machine' as const, machineId };
        const requestKey = randomUUID();
        const mint = async (createRequestKey: string) => {
            const requestId = randomUUID();
            const input = { mode: 'apply' as const, serverId, projectSourceId: source.source.id, requestKey: createRequestKey,
                name: 'Team catalog app', protection: 'nonProduction' as const, purpose: 'standard' as const,
                deployerMode: 'managers' as const, controllerMachineId: machineId,
                definition: { from: 'catalogApp' as const, templateRef: { sourceId: 'apps', itemId: 'web', version: '1',
                    ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } } },
                firstTargetLink: { machines: [{ machineId, installationId }] } };
            return auth.mintExternalActionExecutionAuthorization({
                serverIdentityId: serverId, accountId: account.id, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
                actionId, requestId, target, machineId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
                deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input),
            }, { input });
        };
        const apply = await mint(requestKey);
        const another = await mint(randomUUID());
        const environmentArtifactId = createDeploymentPreparationContentArtifactIdV1(apply.binding, 'environment');
        const runtimeLinkArtifactId = createDeploymentPreparationContentArtifactIdV1(apply.binding, 'runtimeLink');
        const bindingsArtifactId = createDeploymentPreparationContentArtifactIdV1(apply.binding, 'bindings');
        const otherBindingsArtifactId = createDeploymentPreparationContentArtifactIdV1(another.binding, 'bindings');
        expect(otherBindingsArtifactId).not.toBe(bindingsArtifactId);

        const otherBindings = await publication(otherBindingsArtifactId);
        await db.artifact.create({ data: { ...otherBindings.storedBytes, id: otherBindingsArtifactId, accountId: account.id,
            kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } });

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            type RequestOptions = Readonly<{
                authorization?: typeof apply;
                effectActionId?: string;
                reviewedChild?: Parameters<typeof encodeReviewedActionChildHttpProofV1>[0];
            }>;
            const request = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: object, options: RequestOptions = {}) => {
                const authorization = options.authorization ?? apply;
                const effectActionId = options.effectActionId ?? actionId;
                const { reviewedChild } = options;
                return app.inject({ method, url: path, ...(body === undefined ? {} : { payload: body }),
                    headers: { ...currentAccountStoredContentCompatibilityHeaders,
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                        ...(reviewedChild ? { [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild) } : {}),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                            authorizationToken: authorization.token, effectActionId, target,
                            requestId: authorization.binding.requestId, installationId, method, path, body,
                            ...(reviewedChild ? { reviewedChild } : {}), privateKey: installationKey.secretKey,
                        }),
                    } });
            };
            const grant = (artifactId: string, options: RequestOptions = {}) =>
                request('PUT', `/v1/artifacts/${artifactId}/access/grants`,
                    { artifactId, principal: teamOwner, accessLevel: 'admin' }, options);
            const envelope = async (artifactId: string, created: Awaited<ReturnType<typeof publication>>, options: RequestOptions = {}) =>
                request('POST', `/v1/artifacts/${artifactId}/access/key-envelopes`, { artifactId,
                    expectedDataEncryptionKey: created.body.dataEncryptionKey, recipientKeyEnvelopes: [await sealEnrolledRecipientKey(custodian.id, created.dataKey, 'artifact')] }, options);

            // Before the Environment row exists, root access to the bindings candidate must be refused.
            expect((await request('GET', `/v1/artifacts/${bindingsArtifactId}`)).statusCode,
                'bindings candidate before Environment commit').toBe(401);

            for (const [artifactId, kind] of [
                [environmentArtifactId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1],
                [runtimeLinkArtifactId, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1],
            ] as const) {
                const created = await publication(artifactId, kind);
                expect((await request('POST', '/v1/artifacts', created.body)).statusCode).toBe(200);
                expect((await grant(artifactId)).statusCode).toBe(200);
                if (encryptionMode === 'e2ee') {
                    expect((await request('GET', `/v1/artifacts/${artifactId}`)).statusCode).toBe(200);
                    const census = await request('GET', `/v1/artifacts/${artifactId}/access/recipients`);
                    expect(census.statusCode).toBe(200);
                    expect(ArtifactAccessRecipientCensusResponseV1Schema.parse(census.json()).recipients)
                        .toContainEqual(expect.objectContaining({ recipientAccountId: custodian.id }));
                    expect((await envelope(artifactId, created)).statusCode).toBe(200);
                }
            }

            // Commit the Environment row so the bindings child can publish and share its candidate.
            const createdEnvironment = await inTx(tx => createDeploymentEnvironmentInTx(tx, account.id, {
                serverId, projectSourceId: source.source.id, requestKey, protection: 'nonProduction', purpose: 'standard',
                deployerMode: 'managers', controllerMachineId: machineId,
                contentArtifactId: environmentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1,
                firstTargetLink: { contentArtifactId: runtimeLinkArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1,
                    machines: [{ machineId, installationId }] },
            }));
            if (!createdEnvironment.ok) throw new Error(createdEnvironment.error);

            const bindingsCreated = await publication(bindingsArtifactId);
            const reviewedChild = {
                actionId: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, role: 'template.bindings',
                inputDigest: computeActionInputApprovalDigestV1(DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, {
                    serverId, environmentId: createdEnvironment.environmentId,
                    expectedRevision: createdEnvironment.revision, set: [], remove: [],
                }),
            };
            const bindingsChild = { effectActionId: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, reviewedChild };
            expect((await request('POST', '/v1/artifacts', bindingsCreated.body, bindingsChild)).statusCode,
                'bindings child create after Environment commit').toBe(200);
            expect((await grant(bindingsArtifactId, bindingsChild)).statusCode,
                'bindings child grant after Environment commit').toBe(200);
            expect((await grant(bindingsArtifactId, { ...bindingsChild, authorization: another })).statusCode,
                'another invocation cannot grant this bindings candidate').toBe(401);
            expect((await request('GET', `/v1/artifacts/${otherBindingsArtifactId}`)).statusCode,
                'another invocation’s bindings candidate refused under root').toBe(401);

            if (encryptionMode === 'e2ee') {
                // In E2EE mode, accountArtifactStore reads the bindings artifact and recipient census under the root action.
                expect((await request('GET', `/v1/artifacts/${bindingsArtifactId}`)).statusCode,
                    'bindings candidate GET under root after Environment commit').toBe(200);
                const census = await request('GET', `/v1/artifacts/${bindingsArtifactId}/access/recipients`);
                expect(census.statusCode, 'bindings candidate recipient census under root after Environment commit').toBe(200);
                expect(ArtifactAccessRecipientCensusResponseV1Schema.parse(census.json()).recipients)
                    .toContainEqual(expect.objectContaining({ recipientAccountId: custodian.id }));
                expect((await request('GET', `/v1/artifacts/${otherBindingsArtifactId}/access/recipients`)).statusCode,
                    'another invocation’s bindings recipient census refused under root').toBe(401);
                expect((await envelope(bindingsArtifactId, bindingsCreated, bindingsChild)).statusCode,
                    'bindings candidate key envelope under bindings child').toBe(200);
                expect((await envelope(bindingsArtifactId, bindingsCreated, { ...bindingsChild, authorization: another })).statusCode,
                    'another invocation cannot seal key envelope on this bindings candidate').toBe(401);
            }

            // Composed negatives for the post-commit bindings candidate admitted under the Create root (SECURITY-1201-B29).
            const preparationRefusal = { error: 'invalid_token', authorizationRefusal: 'deployment_preparation' };
            const refused = (label: string, response: Awaited<ReturnType<typeof request>>) => {
                expect(response.statusCode, label).toBe(401);
                expect(response.json(), label).toEqual(preparationRefusal);
            };
            const otherTeam = await db.team.create({ data: { name: 'Catalog Create other Team' } });
            const [member, guest, otherManager] = await Promise.all([0, 1, 2].map(() => createEncryptionFixtureAccount(encryptionMode)));
            const readers = [member!, guest!, otherManager!];
            try {
                await db.teamMembership.createMany({ data: [
                    { teamId: otherTeam.id, accountId: account.id, role: 'owner' },
                    { teamId: team.id, accountId: member!.id, role: 'member' },
                    { teamId: team.id, accountId: guest!.id, role: 'guest' },
                    { teamId: team.id, accountId: otherManager!.id, role: 'admin' },
                ] });
                // The root may grant only its owning Team, only at admin.
                refused('grant to another Team the requester manages', await request('PUT',
                    `/v1/artifacts/${bindingsArtifactId}/access/grants`,
                    { artifactId: bindingsArtifactId, principal: { kind: 'team', teamId: otherTeam.id }, accessLevel: 'admin' }));
                refused('grant to the owning Team below admin', await request('PUT',
                    `/v1/artifacts/${bindingsArtifactId}/access/grants`,
                    { artifactId: bindingsArtifactId, principal: teamOwner, accessLevel: 'view' }));
                refused('grant to a single Team member', await request('PUT',
                    `/v1/artifacts/${bindingsArtifactId}/access/grants`,
                    { artifactId: bindingsArtifactId, principal: { kind: 'account', accountId: member!.id }, accessLevel: 'admin' }));
                // Methods outside GET content/recipients, PUT grants and POST key-envelopes.
                refused('grant listing under root', await request('GET', `/v1/artifacts/${bindingsArtifactId}/access/grants`));
                refused('delete under root', await request('DELETE', `/v1/artifacts/${bindingsArtifactId}`));
                // Other people replaying this Create's request key, as a person or through a terminal (agent) credential.
                const mintFor = (reader: typeof member, kind: 'account' | 'terminal') => {
                    const requestId = randomUUID();
                    const input = { mode: 'apply' as const, serverId, projectSourceId: source.source.id, requestKey,
                        name: 'Team catalog app', protection: 'nonProduction' as const, purpose: 'standard' as const,
                        deployerMode: 'managers' as const, controllerMachineId: machineId,
                        definition: { from: 'catalogApp' as const, templateRef: { sourceId: 'apps', itemId: 'web', version: '1',
                            ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } } },
                        firstTargetLink: { machines: [{ machineId, installationId }] } };
                    return auth.mintExternalActionExecutionAuthorization({
                        serverIdentityId: serverId, accountId: reader!.id, authentication: { kind, tokenEpoch: reader!.tokenEpoch },
                        actionId, requestId, target, machineId,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
                        deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input),
                    }, { input });
                };
                for (const kind of ['account', 'terminal'] as const) {
                    // A non-manager member and a Guest never obtain a Create root for this Source.
                    await expect(mintFor(member, kind), `member ${kind} mint`).rejects.toThrow('source_access_denied');
                    await expect(mintFor(guest, kind), `guest ${kind} mint`).rejects.toThrow('credential_scope_denied');
                    // Another manager of the same Team obtains a root, but neither this candidate nor its own
                    // derived candidate: the committed Environment belongs to the original requester's request key.
                    const root = await mintFor(otherManager, kind);
                    const ownCandidate = createDeploymentPreparationContentArtifactIdV1(root.binding, 'bindings');
                    await db.artifact.create({ data: { ...(await publication(ownCandidate)).storedBytes, id: ownCandidate,
                        accountId: otherManager!.id, kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } });
                    refused(`other manager ${kind}: own derived candidate`, await request('GET', `/v1/artifacts/${ownCandidate}`,
                        undefined, { authorization: root }));
                    refused(`other manager ${kind}: grant own derived candidate to the Team`, await request('PUT',
                        `/v1/artifacts/${ownCandidate}/access/grants`,
                        { artifactId: ownCandidate, principal: teamOwner, accessLevel: 'admin' }, { authorization: root }));
                    refused(`other manager ${kind}: the requester's candidate`, await request('GET',
                        `/v1/artifacts/${bindingsArtifactId}`, undefined, { authorization: root }));
                    refused(`other manager ${kind}: the requester's recipient census`, await request('GET',
                        `/v1/artifacts/${bindingsArtifactId}/access/recipients`, undefined, { authorization: root }));
                }
            } finally {
                await db.artifact.deleteMany({ where: { accountId: { in: readers.map(reader => reader.id) } } });
                await db.teamMembership.deleteMany({ where: { OR: [{ teamId: otherTeam.id },
                    { accountId: { in: readers.map(reader => reader.id) } }] } });
                await db.team.delete({ where: { id: otherTeam.id } });
                await db.account.deleteMany({ where: { id: { in: readers.map(reader => reader.id) } } });
            }
        }, { authentication: 'real' });
    });

    it.each(['plain', 'e2ee'] as const)('opens only %s documents of its own work for a job running on somebody else’s Machine', async encryptionMode => {
        const account = await createEncryptionFixtureAccount(encryptionMode);
        const custodian = await createEncryptionFixtureAccount(encryptionMode);
        const team = await db.team.create({ data: { name: 'Job documents Team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: account.id, role: 'owner' }, { teamId: team.id, accountId: custodian.id, role: 'member' },
        ] });
        const installationKey = installationKeyPairFixture();
        const machineId = randomUUID();
        const installationId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: custodian.id, installationId,
            installationMlDsa65PublicKey: new Uint8Array(installationKey.publicKey),
            metadata: encodePlainMachineStoredContent({ host: 'Team carrier', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/tmp', happyHomeDir: '/tmp/happier' }),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
        await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin',
            createdByAccountId: custodian.id }), accessLevel: 'admin', machineId } });
        const source = await inTx(tx => createProjectSourceInTx(tx, account.id, { serverId, requestKey: randomUUID(),
            name: 'Job documents', owner: { kind: 'team', teamId: team.id } }));
        if (!source.ok) throw new Error(source.error);
        const projectSourceId = source.source.id;
        const dataEncryptionKey = privacyKit.decodeBase64(encryptionMode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER
            : (await sealEnrolledRecipientKey(account.id, nacl.randomBytes(32), 'artifact')).encryptedDataKey);
        const stored = async (kind: string, id: string = randomUUID()) => (await db.artifact.create({ data: { id, accountId: account.id, kind,
            header: new Uint8Array(encryptionMode === 'plain' ? privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: kind.slice('v1:other:'.length), title: '' })) : nacl.randomBytes(48)),
            body: new Uint8Array(encryptionMode === 'plain' ? privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })) : nacl.randomBytes(48)),
            dataEncryptionKey } })).id;
        const content = async (kind: string) => ({ contentArtifactId: await stored(kind), contentHeaderVersion: 1, contentBodyVersion: 1 });
        const receiptKind = 'v1:other:deployment-receipt.v1';
        const deploymentEnvironment = async (template?: Readonly<{ environment: { id: string }; link: { id: string } }>) => {
            const environmentContent = await content(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1);
            const preview = template ? {
                previewTemplateEnvironmentId: template.environment.id, previewRepositoryId: projectSourceId,
                previewPullRequestId: randomUUID(), previewTargetLinkId: template.link.id,
            } : {};
            const environment = await db.deploymentEnvironment.create({ data: { projectSourceId, createdByAccountId: account.id,
                protection: 'nonProduction', purpose: template ? 'preview' : 'standard', ...preview, deployerMode: 'managers',
                controllerMachineId: machineId, ...environmentContent } });
            const runtimeLink = async (removed: boolean, predecessorTargetLinkId?: string) => db.deploymentTargetLink.create({ data: {
                environmentId: environment.id, createdByAccountId: account.id, role: 'runtime', state: 'configured', sourceKind: 'host',
                targetKind: 'ownServer', hostTargetId: 'own-server', machineId, installationId, predecessorTargetLinkId,
                ...(removed ? { deletedAt: new Date(), detachedAt: new Date() } : {}),
                machines: { create: { machineId, installationId, position: 0, state: 'active' } },
                ...await content(DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1) } });
            const predecessor = await runtimeLink(true);
            const link = await runtimeLink(false, predecessor.id);
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
            const receipt = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
                requestedByAccountId: account.id, operation: 'deploy', actionOperationId: randomUUID(), requestKey: randomUUID(),
                state: 'succeeded', ...await content(receiptKind) } });
            const domain = await db.deploymentDomain.create({ data: { environmentId: environment.id, targetLinkId: link.id,
                createdByAccountId: account.id, state: 'active', ...await content('v1:other:deployment-domain.v1') } });
            // An accepted placement keeps the Environment content it was reviewed with after that content is replaced.
            const captured = await content(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1);
            await db.deploymentDomain.update({ where: { id: domain.id }, data: { capturedPlacements: [{ desired: true, listener: 'public',
                dockerEngineId: 'engine', installationPublicKey: privacyKit.encodeBase64(new Uint8Array(installationKey.publicKey), 'base64url'),
                placement: { serverId, accountId: account.id, environmentId: environment.id, targetLinkId: link.id, domainId: domain.id,
                    machineId, installationId, actionOperationId: 'operation', requestId: 'request', nativeServer: 'happier' },
                content: { contentArtifactId: domain.contentArtifactId!, contentHeaderVersion: 1, contentBodyVersion: 1 },
                environmentContent: captured }] } });
            return { environment, link, receipt, domain, documents: { environment: environmentContent.contentArtifactId, link: link.contentArtifactId!,
                'removed link': predecessor.contentArtifactId!, receipt: receipt.contentArtifactId!, domain: domain.contentArtifactId!,
                'accepted Domain Environment': captured.contentArtifactId } };
        };
        const template = await deploymentEnvironment();
        const own = await deploymentEnvironment(template);
        const promoted = await deploymentEnvironment();
        const foreign = await deploymentEnvironment();
        const defaults = await stored('v1:other:project-deployment-defaults.v1');
        await db.projectDeploymentDefaults.create({ data: { projectSourceId, contentArtifactId: defaults, contentHeaderVersion: 1, contentBodyVersion: 1 } });
        const outside = { ...foreign.documents, note: await stored('v1:other:note.v1'), 'private App data': await stored('v1:other:unrelated.v1') };
        // A root that takes prepared Environment content cannot be told from one naming content nothing uses any more.
        const { 'accepted Domain Environment': _unused, ...outsideInUse } = outside;
        const target = { kind: 'machine' as const, machineId };
        const mint = async (actionId: string, input: JsonObject) => {
            const requestId = randomUUID();
            const deploymentPreparationAdmission = projectDeploymentPreparationAdmissionV1(actionId, input);
            return auth.mintExternalActionExecutionAuthorization({
                serverIdentityId: serverId, accountId: account.id, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
                actionId, requestId, target, machineId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
                ...(deploymentPreparationAdmission ? { deploymentPreparationAdmission } : {}),
            }, { input });
        };
        type Authorization = Awaited<ReturnType<typeof mint>>;

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const request = (authorization: Authorization, effectActionId: string, method: 'GET' | 'POST', path: string, body?: object) =>
                app.inject({ method, url: path, ...(body === undefined ? {} : { payload: body }),
                    headers: { ...currentAccountStoredContentCompatibilityHeaders,
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                            authorizationToken: authorization.token, effectActionId, target, requestId: authorization.binding.requestId,
                            installationId, method, path, body, privateKey: installationKey.secretKey,
                        }),
                    } });
            const statuses = async (authorization: Authorization, effectActionId: string, documents: Readonly<Record<string, string>>) =>
                Object.fromEntries(await Promise.all(Object.entries(documents).map(async ([name, id]) =>
                    [name, (await request(authorization, effectActionId, 'GET', `/v1/artifacts/${id}`)).statusCode] as const)));
            const all = (documents: Readonly<Record<string, string>>, status: number) =>
                Object.fromEntries(Object.keys(documents).map(name => [name, status]));
            const opensOnly = async (label: string, authorization: Authorization, effectActionId: string,
                inside: Readonly<Record<string, string>>, refused: Readonly<Record<string, string>> = outside) => {
                expect.soft(await statuses(authorization, effectActionId, inside), `${label}: its own documents`).toEqual(all(inside, 200));
                expect.soft(await statuses(authorization, effectActionId, refused), `${label}: documents of other work`).toEqual(all(refused, 401));
                const batch = await request(authorization, effectActionId, 'POST', '/v1/artifacts/read',
                    { artifactIds: [Object.values(inside)[0]!, Object.values(refused)[0]!] });
                expect.soft(batch.statusCode, `${label}: a list naming a document of other work`).toBe(401);
                expect.soft((await request(authorization, effectActionId, 'GET', '/v1/account/encryption/currentness')).statusCode,
                    `${label}: encryption currentness`).not.toBe(401);
            };
            const prefixed = (prefix: string, documents: Readonly<Record<string, string>>) =>
                Object.fromEntries(Object.entries(documents).map(([name, id]) => [`${prefix} ${name}`, id]));
            const preview = { ...own.documents, ...prefixed('template', template.documents) };
            const address = { serverId, environmentId: own.environment.id };
            const receiptCandidate = await stored(receiptKind);
            const environmentCandidate = await stored(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1);

            for (const actionId of ['deployments.deploy', 'deployments.rollback', 'deployments.teardown']) {
                const root = await mint(actionId, address);
                const minted = root.binding.deploymentCandidatePublication && await stored(receiptKind, root.binding.deploymentCandidatePublication.contentArtifactId);
                await opensOnly(actionId, root, actionId, { ...preview, 'prepared receipt': receiptCandidate, ...(minted ? { 'own candidate': minted } : {}) },
                    { ...outside, 'Environment draft': environmentCandidate });
            }
            const promote = await mint('deployments.promote', { ...address, sourceEnvironmentId: promoted.environment.id, sourceDeploymentId: promoted.receipt.id });
            await opensOnly('deployments.promote', promote, 'deployments.promote', { ...preview, 'source Environment': promoted.documents.environment,
                'source receipt': promoted.documents.receipt, 'prepared receipt': receiptCandidate, 'prepared Environment': environmentCandidate,
                'saved defaults': defaults }, outsideInUse);
            const bindings = await mint('deployments.bindings.set', { ...address, expectedRevision: own.environment.revision, set: [], remove: [] });
            await opensOnly('deployments.bindings.set', bindings, 'deployments.bindings.set',
                { ...preview, 'prepared Environment': environmentCandidate, 'saved defaults': defaults }, outsideInUse);
            const update = await mint('deployments.environments.update', { ...address, expectedRevision: own.environment.revision,
                contentArtifactId: environmentCandidate, contentHeaderVersion: 1, contentBodyVersion: 1 });
            await opensOnly('deployments.environments.update', update, 'deployments.environments.update',
                { ...preview, 'prepared Environment': environmentCandidate }, outsideInUse);
            const createInput = { serverId, projectSourceId, requestKey: randomUUID(), protection: 'nonProduction', purpose: 'standard',
                deployerMode: 'managers', controllerMachineId: machineId,
                ...await content(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1) };
            const createDocuments = { 'prepared Environment': createInput.contentArtifactId, 'saved defaults': defaults };
            const otherDocuments = { ...outside, 'Environment draft': environmentCandidate };
            await opensOnly('prepared Create', await mint(DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, createInput),
                DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, createDocuments, otherDocuments);
            // A repeated Create reopens its content after the first one saved it with the new Environment.
            await db.deploymentEnvironment.create({ data: { projectSourceId, createdByAccountId: account.id, protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId, contentArtifactId: createInput.contentArtifactId,
                contentHeaderVersion: 1, contentBodyVersion: 1 } });
            await opensOnly('repeated prepared Create', await mint(DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, createInput),
                DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, createDocuments, otherDocuments);
            const domainCandidate = await stored('v1:other:deployment-domain.v1');
            for (const actionId of ['deployments.domains.verify', 'deployments.domains.remove']) {
                const domain = await mint(actionId, { ...address, domainId: own.domain.id, expectedRevision: own.environment.revision,
                    expectedDomainRevision: own.domain.revision, requestKey: randomUUID() });
                await opensOnly(actionId, domain, actionId, { ...preview, 'prepared Domain': domainCandidate },
                    { ...outside, 'Environment draft': environmentCandidate });
            }
            const observation = await mint('deployments.observation.get', { ...address, deploymentId: own.receipt.id });
            await opensOnly('deployments.observation.get', observation, 'deployments.observation.get', own.documents);

            const apply = await mint(DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, { mode: 'apply', serverId, machineId, projectSourceId,
                templateRef: { sourceId: 'apps', itemId: 'web', version: '1', ref: { kind: 'content', digest: `sha256:${'c'.repeat(64)}` } },
                environment: { kind: 'existing', environmentId: own.environment.id, expectedRevision: own.environment.revision },
                target: { kind: 'existing', targetLinkId: own.link.id, expectedRevision: own.link.revision, installationId },
                destination: { kind: 'stored' }, bindings: [], deploy: { requestKey: randomUUID() } });
            const candidate = createDeploymentCandidatePublicationV1({ ...apply.binding, environmentId: own.environment.id,
                source: { id: projectSourceId, revision: source.source.revision } }).contentArtifactId;
            await stored(receiptKind, candidate);
            await opensOnly('template deploy effect', apply, 'deployments.deploy', { ...preview, 'own candidate': candidate });
            await db.deployment.create({ data: { environmentId: own.environment.id, targetLinkId: own.link.id, requestedByAccountId: account.id,
                operation: 'deploy', actionOperationId: randomUUID(), requestKey: randomUUID(), state: 'deploying',
                acceptedRequestEnvelopeDigest: apply.binding.requestEnvelopeDigest, acceptedControllerMachineId: machineId,
                acceptedControllerInstallationId: installationId, contentArtifactId: candidate, contentHeaderVersion: 1, contentBodyVersion: 1 } });
            await opensOnly('template root after its receipt', apply, DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1,
                { ...preview, 'own candidate': candidate });
            await opensOnly('template deploy effect after its receipt', apply, 'deployments.deploy', { ...preview, 'own candidate': candidate });

            const requestKey = randomUUID();
            const fresh = await mint(DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, { mode: 'apply', serverId, machineId, projectSourceId,
                templateRef: { sourceId: 'apps', itemId: 'web', version: '1', ref: { kind: 'content', digest: `sha256:${'c'.repeat(64)}` } },
                environment: { kind: 'create', name: 'New app', requestKey, protection: 'nonProduction', purpose: 'standard',
                    deployerMode: 'managers', controllerMachineId: machineId },
                target: { kind: 'new', installationId }, destination: { kind: 'stored' }, bindings: [], deploy: { requestKey: randomUUID() } });
            const createdEnvironment = await deploymentEnvironment();
            // The acknowledged Create of this template run.
            await db.repeatKey.create({ data: { key: `deployments.environments.create:${account.id}:${requestKey}`,
                value: `digest:${createdEnvironment.environment.id}`, expiresAt: new Date(Date.now() + 3_600_000) } });
            await opensOnly('template deploy effect in its new Environment', fresh, 'deployments.deploy', createdEnvironment.documents,
                { ...outside, ...prefixed('own', own.documents) });

            const running = await db.deployment.findFirstOrThrow({ where: { contentArtifactId: candidate } });
            const observe = await mint('deployments.receipts.observe', { ...address, deploymentId: running.id });
            await opensOnly('deployments.receipts.observe', observe, 'deployments.receipts.observe', { ...own.documents, 'observed receipt': candidate });
        }, { authentication: 'real' });
    });
});
