import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
  DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
  DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
  DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
  DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
  encodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import {
    DEPLOYMENT_DEPLOY_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1,
    DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { registerProjectAccountRowRoutes } from '@/app/api/routes/projects/registerProjectAccountRowRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createDeploymentEnvironmentInTx } from '@/app/deployments/deploymentEnvironmentService';
import { isDeploymentPreparationHttpPurposeInTx } from '@/app/deployments/deploymentPreparationAuthorization';
import { linkDeploymentTargetInTx } from '@/app/deployments/deploymentTargetLinkService';
import { registerManagedMachineRoutes } from '@/app/machines/managed/managedRoutes';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';

const serverId = `srv_${'e'.repeat(32)}`;

async function createPlainAccount(tag: string) {
    const account = await db.account.create({
        data: {
            publicKey: `pk-${tag}-${randomUUID()}`,
            encryptionMode: 'plain',
            encryptionModeUpdatedAt: new Date(),
        },
    });
    const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
    return { account, token };
}

async function createDeploymentFixture(tag: string) {
    const { account, token } = await createPlainAccount(tag);
    const controllerKeys = installationKeyPairFixture();
    const controller = await db.machine.create({
        data: {
            id: randomUUID(),
            accountId: account.id,
            installationId: randomUUID(),
            installationMlDsa65PublicKey: new Uint8Array(controllerKeys.publicKey),
            metadata: encodePlainMachineStoredContent(MachinePublishedMetadataV1Schema.parse({
                host: `host-${tag}`,
                platform: 'linux',
                happyCliVersion: 'test',
                homeDir: '/home/test',
                happyHomeDir: '/home/test/.happier',
            })),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        },
    });
    const sourceCreated = await inTx(tx => createProjectSourceInTx(tx, account.id, {
        serverId,
        requestKey: randomUUID(),
        name: `proj-${tag}`,
    }));
    if (!sourceCreated.ok) throw new Error(`createProjectSourceInTx failed: ${JSON.stringify(sourceCreated)}`);

    const envArtifactSaved = await createArtifact({
        actorUserId: account.id,
        artifactId: randomUUID(),
        kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
        header: decodeBase64(encodePlainArtifactStoredContent({
            kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
            title: 'Prod',
        })),
        body: decodeBase64(encodePlainArtifactStoredContent({
            body: JSON.stringify({
                name: 'Prod',
                retainPreviousDeployments: 3,
                definition: {
                    kind: 'stored',
                    document: 'services:\n  web:\n    image: nginx:alpine\n',
                    contentRevision: 1,
                    composeDigest: `sha256:${'a'.repeat(64)}`,
                    profiles: [],
                    services: ['web'],
                },
                bindings: [],
            }),
        })),
        dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
    });
    if (!envArtifactSaved.ok) throw new Error(`envArtifact failed: ${envArtifactSaved.error}`);
    const envCreated = await inTx(tx => createDeploymentEnvironmentInTx(tx, account.id, {
        serverId,
        requestKey: randomUUID(),
        projectSourceId: sourceCreated.source.id,
        protection: 'nonProduction',
        purpose: 'standard',
        deployerMode: 'managers',
        controllerMachineId: controller.id,
        buildMachineId: controller.id,
        contentArtifactId: envArtifactSaved.artifact.id,
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
    }));
    if (!envCreated.ok) throw new Error(`createDeploymentEnvironmentInTx failed: ${JSON.stringify(envCreated)}`);

    const linkArtifactSaved = await createArtifact({
        actorUserId: account.id,
        artifactId: randomUUID(),
        kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
        header: decodeBase64(encodePlainArtifactStoredContent({
            kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
            title: 'Runtime link',
        })),
        body: decodeBase64(encodePlainArtifactStoredContent({
            body: JSON.stringify({}),
        })),
        dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
    });
    if (!linkArtifactSaved.ok) throw new Error(`linkArtifact failed: ${linkArtifactSaved.error}`);
    const linked = await inTx(tx => linkDeploymentTargetInTx(tx, account.id, {
        serverId,
        environmentId: envCreated.environmentId,
        expectedRevision: envCreated.revision,
        requestKey: randomUUID(),
        targetId: 'own-server',
        role: 'runtime',
        machines: [{ machineId: controller.id, installationId: controller.installationId! }],
        contentArtifactId: linkArtifactSaved.artifact.id,
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
    }));
    if (!linked.ok) throw new Error(`linkDeploymentTargetInTx failed: ${JSON.stringify(linked)}`);

    const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: envCreated.environmentId } });
    return {
        account,
        token,
        controller,
        controllerKeys,
        source: sourceCreated.source,
        environment,
        linkId: linked.targetLinkId,
        linkRevision: linked.targetLinkRevision,
    };
}

describe('Item 2 P03 proof conditions', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'deployment-prep-dedup-',
            initEncrypt: true,
            initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId },
        });
    }, 180_000);
    afterAll(async () => {
        await harness?.close();
    });
    it('Condition 1: every route family Fastify schema rejects malformed bodies that old preparation Zod parses rejected', async () => {
        const f = await createDeploymentFixture('cond1');
        const authHeader = { authorization: `Bearer ${f.token}` };
        const envId = f.environment.id;

        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            artifactsRoutes(app);
            projectSourceRoutes(app);
            registerProjectAccountRowRoutes(app);
            registerManagedMachineRoutes(app);
        }, async app => {
            const cases: ReadonlyArray<{ label: string; method: 'POST' | 'PATCH' | 'PUT'; url: string; payload: unknown }> = [
                // Deployment routes
                { label: 'targets.list', method: 'POST', url: '/v1/deployments/targets/list', payload: { serverId, scope: { kind: 'bogus' } } },
                { label: 'environments.update', method: 'PATCH', url: `/v1/deployments/environments/${envId}`, payload: { serverId, environmentId: envId, expectedRevision: 'not-a-number' } },
                { label: 'bindings.set', method: 'POST', url: `/v1/deployments/environments/${envId}/bindings`, payload: { serverId, environmentId: envId, expectedRevision: 1 } },
                { label: 'template.set', method: 'POST', url: `/v1/deployments/environments/${envId}/template`, payload: { serverId, environmentId: envId } },
                { label: 'backup.set', method: 'POST', url: `/v1/deployments/environments/${envId}/backup`, payload: { serverId, environmentId: envId } },
                // Deployment domain routes
                { label: 'domains.add', method: 'POST', url: `/v1/deployments/environments/${envId}/domains`, payload: { serverId, environmentId: envId, domainId: 123 } },
                // Secret launch admission route
                { label: 'secret-launch-admission', method: 'POST', url: `/v1/deployments/environments/${envId}/secret-launch-admission`, payload: { serverId, environmentId: envId, bogusField: true } },
                // Artifact routes
                { label: 'artifacts.create', method: 'POST', url: '/v1/artifacts', payload: { id: 123, header: 'not-valid' } },
                { label: 'artifacts.update', method: 'POST', url: `/v1/artifacts/${randomUUID()}`, payload: { expectedHeaderVersion: 'bad' } },
                { label: 'artifacts.grants.put', method: 'PUT', url: `/v1/artifacts/${randomUUID()}/access/grants`, payload: { artifactId: randomUUID(), accessLevel: 'superadmin' } },
                { label: 'artifacts.key-envelopes.post', method: 'POST', url: `/v1/artifacts/${randomUUID()}/access/key-envelopes`, payload: { artifactId: randomUUID(), envelopes: 'not-array' } },
                // Project source routes
                { label: 'projects.sources.update', method: 'PATCH', url: `/v1/projects/sources/${f.source.id}`, payload: { serverId, sourceId: f.source.id, patch: { unknownKey: 1 } } },
                // Project account row routes
                { label: 'project-rows.read', method: 'POST', url: `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, payload: { key: { kind: 'invalid-kind' } } },
                { label: 'project-rows.list', method: 'POST', url: `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, payload: { kinds: ['invalid-kind'] } },
                { label: 'project-rows.mutate', method: 'POST', url: `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`, payload: { mutations: 'not-an-array' } },
                // Managed machine routes
                { label: 'managed.list', method: 'POST', url: managedMachineActionEndpointPathV1('machines.managed.list'), payload: { homeId: 12345 } },
                { label: 'managed.admit-control', method: 'POST', url: '/v1/machines/managed/controller/admit-control', payload: { action: 'unknown.action', input: {} } },
            ];

            for (const testCase of cases) {
                const res = await app.inject({
                    method: testCase.method,
                    url: testCase.url,
                    payload: testCase.payload as Record<string, unknown>,
                    headers: authHeader,
                });
                expect(res.statusCode, `${testCase.label}: ${res.body}`).toBe(400);
            }
        }, { authentication: 'real' });
    });

    it('Condition 2: candidate artifact mutation refusal + SQL count measurement', async () => {
        const f = await createDeploymentFixture('cond2');
        const target = { kind: 'machine' as const, machineId: f.controller.id };
        const deployInput = {
            serverId,
            environmentId: f.environment.id,
            targetLinkId: f.linkId,
            expectedRevision: f.environment.revision,
            expectedTargetLinkRevision: f.linkRevision,
            requestKey: `deploy-${randomUUID()}`,
        };
        const envelope = { v: 1 as const, requestId: randomUUID(), target, input: deployInput };
        const minted = await auth.mintExternalActionExecutionAuthorization({
            accountId: f.account.id,
            serverIdentityId: serverId,
            authentication: { kind: 'account', tokenEpoch: f.account.tokenEpoch },
            actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
            machineId: f.controller.id,
            target,
            requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        }, { input: deployInput });

        const candidateId = minted.binding.deploymentCandidatePublication?.contentArtifactId;
        expect(candidateId).toBeTruthy();

        const signHeaders = (method: string, path: string, body?: unknown) => ({
            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: minted.token,
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                authorizationToken: minted.token,
                effectActionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
                target,
                installationId: f.controller.installationId!,
                requestId: envelope.requestId,
                method,
                path,
                body,
                privateKey: f.controllerKeys.secretKey,
            }),
        });

        await withAuthenticatedTestApp(app => {
            artifactsRoutes(app);
        }, async app => {
            // 2a. Valid candidate artifact create — measure Prisma query count
            const validCreateBody = {
                id: candidateId!,
                kind: DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
                header: encodePlainArtifactStoredContent({ kind: 'deployment-receipt.v1', title: 'Candidate' }),
                body: encodePlainArtifactStoredContent({ v: 1 }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            };
            const createQueries: Array<{ model?: string; action: string }> = [];
            const stopCreate = observeSqliteRequests({
                before: req => { createQueries.push({ model: req.model, action: req.action }); },
            });
            const createRes = await app.inject({
                method: 'POST',
                url: '/v1/artifacts',
                payload: validCreateBody,
                headers: signHeaders('POST', '/v1/artifacts', validCreateBody),
            });
            stopCreate();
            expect(createRes.statusCode, createRes.body).toBe(200);
            console.log(`[P03-COND2] POST /v1/artifacts candidate create SQL count: ${createQueries.length}`);

            // 2b. Refusal test: candidate artifact mutation that pre-route pass refused
            // (wrong kind on the exact candidate artifact ID, or unauthorized grant principal on exact candidate artifact ID)
            const badGrantBody = {
                artifactId: candidateId!,
                principal: { kind: 'account', accountId: randomUUID() },
                accessLevel: 'admin',
            };
            const grantPath = `/v1/artifacts/${encodeURIComponent(candidateId!)}/access/grants`;
            const badGrantRes = await app.inject({
                method: 'PUT',
                url: grantPath,
                payload: badGrantBody,
                headers: signHeaders('PUT', grantPath, badGrantBody),
            });
            expect([401, 403]).toContain(badGrantRes.statusCode);

            // 2c. Refusal test: wrong artifact ID on /access/recipients still refused
            const wrongRecipientsPath = `/v1/artifacts/${randomUUID()}/access/recipients`;
            const wrongRecipientsRes = await app.inject({
                method: 'GET',
                url: wrongRecipientsPath,
                headers: signHeaders('GET', wrongRecipientsPath),
            });
            expect([401, 403]).toContain(wrongRecipientsRes.statusCode);

            // 2d. Valid GET /v1/artifacts/:id/access/recipients — measure Prisma query count
            const recipientsPath = `/v1/artifacts/${encodeURIComponent(candidateId!)}/access/recipients`;
            const recipientsQueries: Array<{ model?: string; action: string }> = [];
            const stopRecipients = observeSqliteRequests({
                before: req => { recipientsQueries.push({ model: req.model, action: req.action }); },
            });
            const recipientsRes = await app.inject({
                method: 'GET',
                url: recipientsPath,
                headers: signHeaders('GET', recipientsPath),
            });
            stopRecipients();
            expect(recipientsRes.statusCode, recipientsRes.body).toBe(200);
            console.log(`[P03-COND2] GET /v1/artifacts/:id/access/recipients SQL count: ${recipientsQueries.length}`);
        }, { authentication: 'real' });
    });

    it('Condition 3: root relay after Environment deleted post-mint MUST be refused', async () => {
        const f = await createDeploymentFixture('cond3');
        const target = { kind: 'machine' as const, machineId: f.controller.id };
        const deployInput = {
            serverId,
            environmentId: f.environment.id,
            targetLinkId: f.linkId,
            expectedRevision: f.environment.revision,
            expectedTargetLinkRevision: f.linkRevision,
            requestKey: `deploy-${randomUUID()}`,
        };
        const envelope = { v: 1 as const, requestId: randomUUID(), target, input: deployInput };
        const minted = await auth.mintExternalActionExecutionAuthorization({
            accountId: f.account.id,
            serverIdentityId: serverId,
            authentication: { kind: 'account', tokenEpoch: f.account.tokenEpoch },
            actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
            machineId: f.controller.id,
            target,
            requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        }, { input: deployInput });

        // Delete the Environment AFTER mint
        await db.deploymentEnvironment.update({
            where: { id: f.environment.id },
            data: { deletedAt: new Date() },
        });

        let dispatched = 0;
        await withAuthenticatedTestApp(app => {
            registerExternalActionRoutes(app, {
                dispatch: async () => {
                    dispatched += 1;
                    return { kind: 'placement_error', code: 'target_unavailable' };
                },
            });
        }, async app => {
            const relayQueries: Array<{ model?: string; action: string }> = [];
            const stopRelay = observeSqliteRequests({
                before: req => { relayQueries.push({ model: req.model, action: req.action }); },
            });
            const relayRes = await app.inject({
                method: 'POST',
                url: `/v1/actions/${encodeURIComponent(DEPLOYMENT_DEPLOY_ACTION_ID_V1)}`,
                headers: { authorization: `Bearer ${f.token}` },
                payload: {
                    v: 1,
                    machineId: f.controller.id,
                    envelope,
                    executionAuthorization: minted,
                },
            });
            stopRelay();
            console.log(`[P03-COND3] Root relay after env delete status=${relayRes.statusCode}, dispatched=${dispatched}, SQL count=${relayQueries.length}, body=${relayRes.body}`);
            expect(dispatched).toBe(0);
            expect(relayRes.statusCode, relayRes.body).toBe(409);
        }, { authentication: 'real' });
    });

    it('authorizes template-scoped Environment update storage input without throwing ReferenceError', async () => {
        const f = await createDeploymentFixture('tpl-update');
        const body = {
            serverId,
            environmentId: f.environment.id,
            expectedRevision: f.environment.revision,
            contentArtifactId: f.environment.contentArtifactId,
            contentHeaderVersion: f.environment.contentHeaderVersion,
            contentBodyVersion: f.environment.contentBodyVersion,
        };
        const allowed = await inTx(tx => isDeploymentPreparationHttpPurposeInTx(
            tx,
            {
                accountId: f.account.id,
                custodianAccountId: f.account.id,
                serverIdentityId: serverId,
                actionId: DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1,
                machineId: f.controller.id,
                installationId: f.controller.installationId!,
                requestId: `req-${randomUUID()}`,
                authentication: { kind: 'account', tokenEpoch: f.account.tokenEpoch },
                requestEnvelopeDigest: 'a'.repeat(64),
                target: { kind: 'machine', machineId: f.controller.id },
                deploymentPreparationAdmission: {
                    operation: 'template',
                    mode: 'apply',
                    machineId: f.controller.id,
                    target: { kind: 'existing', targetLinkId: f.linkId, expectedRevision: f.linkRevision,
                        installationId: f.controller.installationId! },
                    environment: {
                        kind: 'existing',
                        environmentId: f.environment.id,
                        expectedRevision: f.environment.revision,
                    },
                },
            },
            DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1,
            {
                method: 'PATCH',
                path: `/v1/deployments/environments/${encodeURIComponent(f.environment.id)}`,
                body,
                routeInput: body,
            },
            { authenticatedTokenEpoch: f.account.tokenEpoch },
        ));
        expect(allowed).toBe(true);
    });
});
