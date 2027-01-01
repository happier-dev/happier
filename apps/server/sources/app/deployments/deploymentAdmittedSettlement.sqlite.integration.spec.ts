import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { Readable } from 'node:stream';
import nacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import { readIndexedBundledDeclarationManifest } from '../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, sealEncryptedDataKeyEnvelopeV1,
    sealSessionDataKeyBundleV0, WorkflowDefinitionV1Schema, ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent, encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER, computeDeploymentTransitionRequestDigestV1, readDeploymentAccountChangeV1,
    type DeploymentTransitionInputV1 } from '@happier-dev/protocol';
import { DeploymentPlatformContentV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptContentV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { AutomationDefinitionDetailSchema, AutomationDefinitionDetailsResponseSchema, AutomationDefinitionListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { readArtifactHeaderForCallerInTx } from '@/app/artifacts/artifactAccessService';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { auth } from '@/app/auth/auth';
import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { growthPlacementRoutes } from '@/app/api/routes/growthPlacementRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { claimNextCloudAutomationRun } from '@/app/automations/automationCloudClaimService';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { startGrowthWorker } from '@/app/workers/growthWorker';
import { createDeploymentInTx, requestCancelDeploymentInTx, transitionDeploymentInTx } from './deploymentService';
import { deleteDeploymentEnvironmentInTx } from './deploymentDispositionService';

describe('admitted deployment settlement', () => {
    const serverId = `srv_${'e'.repeat(32)}`;
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-admitted-deployment-', initEncrypt: true, initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    async function fixture(mode: 'plain' | 'e2ee' = 'plain', ownMachine = false,
        pagesObservation?: { builtSha: string | null },
    ) {
        const contentKeys = mode === 'e2ee' ? nacl.box.keyPair() : null;
        const requester = await db.account.create({ data: { encryptionMode: mode,
            ...(contentKeys ? createSignedAccountContentBinding(contentKeys.publicKey) : {}) } });
        const custodian = ownMachine ? requester : await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Deployment audience' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: requester.id, role: 'owner' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, requester.id, { serverId,
            requestKey: crypto.randomUUID(), name: 'Admitted settlement',
            audience: [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }] }));
        if (!source.ok) throw new Error(source.error);
        const keys = installationKeyPairFixture();
        const machineId = crypto.randomUUID(), installationId = crypto.randomUUID();
        const machineMetadata = { host: 'Settlement', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/settlement', happyHomeDir: '/home/settlement/.happier' };
        const machineKey = contentKeys && ownMachine ? randomBytes(32) : null;
        await db.machine.create({ data: { id: machineId, accountId: custodian.id, installationId,
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), ...(ownMachine ? { pluginMaterializationRevision: 1n } : {}),
            ...(machineKey && contentKeys ? {
                metadata: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(machineMetadata, machineKey)),
                dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy',
                    dataKey: machineKey, recipientPublicKey: contentKeys.publicKey, randomBytes }),
            } : { metadata: encodePlainMachineStoredContent(machineMetadata),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) }),
        } });
        if (!ownMachine) await db.machineGrant.create({ data: { principalKind: 'account', machineId, accountId: requester.id,
            accessLevel: 'admin', createdByAccountId: custodian.id } });
        const artifact = async (kind: string, value: object = {}) => {
            const artifactKey = contentKeys ? randomBytes(32) : null;
            const encode = async (value: object) => artifactKey
                ? new Uint8Array(await sealSessionDataKeyBundleV0(value, artifactKey))
                : privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
            const result = await createArtifact({ actorUserId: requester.id, artifactId: crypto.randomUUID(),
                kind: `v1:other:${kind}`,
                header: await encode({ kind, title: 'Settlement' }),
                body: await encode({ body: JSON.stringify(value) }),
                dataEncryptionKey: artifactKey && contentKeys
                    ? sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy',
                        dataKey: artifactKey, recipientPublicKey: contentKeys.publicKey, randomBytes })
                    : privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!result.ok) throw new Error(result.error);
            return { contentArtifactId: result.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        // Genuine storage fixtures establish definitions; admission and all receipt writes use the real service.
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
            createdByAccountId: requester.id, controllerMachineId: machineId, buildMachineId: machineId,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            ...await artifact('deployment-environment.v1') } });
        const link = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
            createdByAccountId: requester.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'configured', ...await artifact('deployment-target-link.v1'),
            machines: { create: [{ machineId, installationId, position: 0, state: 'active' }] } } });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
        const pagesReceipt = pagesObservation && DeploymentPlatformContentV1Schema.parse({
            sourceMethod: 'gitIntegration',
            sourceIntent: { kind: 'repository', projectSourceId: source.source.id, sourceRevision: source.source.revision, sha: 'a'.repeat(40) },
            machines: [], images: [], machineResults: [], steps: [],
            platform: {
                targetLinkRevision: link.revision,
                credentialPrincipal: { kind: 'account', accountId: requester.id,
                    purpose: { consumer: { pluginId: 'happier.deploy.cloudflare', localId: 'pages' }, purpose: 'deploy.manage' },
                    target: { kind: 'account', account: { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' },
                        accountId: 'fixture' } } },
                providerIdentity: { providerAccountId: 'fixture', providerResourceId: 'site', providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                preparedNative: { projectName: 'site', pages: { projectMode: 'gitIntegration', productionBranch: 'main' } },
                observation: { v: 1, state: 'succeeded', observedAtMs: Date.now(),
                    ...(pagesObservation.builtSha === null ? {} : { builtSha: pagesObservation.builtSha }) },
            },
        });
        const input = { serverId, environmentId: environment.id, expectedRevision: environment.revision,
            targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: crypto.randomUUID(),
            actionOperationId: crypto.randomUUID(), ...await artifact('deployment-receipt.v1', pagesReceipt) };
        const target = { kind: 'machine' as const, machineId };
        const requestId = crypto.randomUUID();
        const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: requester.id, authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch },
            actionId: 'deployments.deploy', machineId, target, requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }) }, { input });
        const create = () => inTx(tx => createDeploymentInTx(tx, requester.id, input, 'deploy', {}, authorization.binding));
        const sign = (body: Omit<DeploymentTransitionInputV1, 'proof'>): DeploymentTransitionInputV1 => ({ ...body,
            proof: signMachineInstallationProof({ payload: { version: 1, machineId, installationId, accountId: requester.id,
                deploymentTransition: { serverId, environmentId: environment.id, deploymentId: body.deploymentId,
                    actionOperationId: body.actionOperationId, expectedRevision: body.expectedRevision,
                    requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body) } }, privateKey: keys.secretKey }) });
        return { requester, custodian, source: source.source, machineId, installationId, environment, link, input, create, sign };
    }

    it('settles admitted work after the other Account withdraws its Machine grant, while new work stays refused', async () => {
        const f = await fixture();
        const admitted = await f.create();
        expect(admitted).toMatchObject({ ok: true, state: 'queued' });
        if (!admitted.ok || !('deploymentId' in admitted)) throw new Error('Missing receipt');
        const body = { serverId, environmentId: f.environment.id, deploymentId: admitted.deploymentId,
            actionOperationId: f.input.actionOperationId, machineId: f.machineId, installationId: f.installationId };
        expect(await inTx(tx => transitionDeploymentInTx(tx, f.requester.id,
            f.sign({ ...body, expectedRevision: 1, kind: 'stage', state: 'running' })))).toMatchObject({ ok: true, state: 'running' });
        await db.machineGrant.deleteMany({ where: { principalKind: 'account', machineId: f.machineId, accountId: f.requester.id } });
        const settlement = f.sign({ ...body, expectedRevision: 2, kind: 'settle', state: 'succeeded', expectedTargetLinkRevision: 1 });
        // Captured work still requires the exact installation, requester-bound signature, and receipt CAS.
        expect(await inTx(tx => transitionDeploymentInTx(tx, f.custodian.id, settlement)))
            .toEqual({ ok: false, error: 'deployment_access_denied' });
        await db.machine.update({ where: { id: f.machineId }, data: { revokedAt: new Date() } });
        expect(await inTx(tx => transitionDeploymentInTx(tx, f.requester.id, settlement)))
            .toEqual({ ok: false, error: 'deployment_access_denied' });
        await db.machine.update({ where: { id: f.machineId }, data: { revokedAt: null } });
        expect(await inTx(tx => transitionDeploymentInTx(tx, f.requester.id, settlement)))
            .toMatchObject({ ok: true, state: 'succeeded', deploymentRevision: 3 });
        const receipt = await db.deployment.findUniqueOrThrow({ where: { id: admitted.deploymentId } });
        expect(receipt.state).toBe('succeeded');
        expect(receipt.settledAt).not.toBeNull();
        expect(await inTx(tx => transitionDeploymentInTx(tx, f.requester.id, settlement)))
            .toMatchObject({ ok: true, state: 'succeeded', deploymentRevision: 3 });
        expect(await inTx(tx => createDeploymentInTx(tx, f.requester.id, { ...f.input,
            expectedRevision: admitted.revision, expectedTargetLinkRevision: 2,
            requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID() }, 'deploy')))
            .toMatchObject({ ok: false, error: 'machine_unavailable' });
    });

    it.each(['plain', 'e2ee'] as const)('enrolls a %s Cloud crawl and admits it once from the recorded deployment', async mode => {
        const f = await fixture(mode, true);
        const siteId = randomUUID();
        await expect(createHostedGrowthStore(f.requester.id).createPlacement(siteId, { kind: 'cloud' }))
            .resolves.toMatchObject({ ok: true });

        const eventRef = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
        const manifest = PluginManifestV2Schema.parse(readIndexedBundledDeclarationManifest(
            new URL('../../../../cli/assets/bundled-plugin-manifests/machine-services.json', import.meta.url)));
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({ data: { accountId: f.requester.id, pluginId: manifest.id,
            enabled: true, writableCollections: [], releaseLessDeclaration: declaration } });
        const materializationId = 'daemon-selected:happier.machine.services';
        await db.pluginMachineMaterialization.create({ data: { accountId: f.requester.id, serverIdentityId: serverId,
            machineId: f.machineId, materializationId, pluginId: manifest.id, version: manifest.version,
            sourceClass: 'bundledFirstParty', portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256,
            uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });

        const encryption = mode === 'plain'
            ? { kind: 'available', witness: { mode, version: 1, contentKeyFingerprint: null } } as const
            : { kind: 'available', witness: { mode, version: 1, contentKeyFingerprint: 'crawl-test-key' },
                material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: mode,
                    material: { type: 'legacy', secret: randomBytes(32) } }),
                writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }) } as const;
        const trigger = { kind: 'pluginEvent', enabled: true, eventRef, sourceContractVersion: 1,
            sourceInstanceId: 'private-watch-selector', displayLabel: 'Private deployment watcher',
            sourceConfig: { v: 1, serverId, environmentId: f.environment.id, observingSince: 1 },
            observationTransport: { kind: 'checkpointedPull',
                watcherMaterializationRef: { machineId: f.machineId, pluginId: manifest.id, materializationId } },
            filter: null, maximumObservationAgeMs: null } as const;
        const input = {
            project: { machineId: f.machineId, directory: '/workspace/site' }, executionTarget: { kind: 'detached_run' },
            target: { kind: 'inline', definition: WorkflowDefinitionV1Schema.parse({
                version: 1, inputs: ['serverId', 'environmentId'].map(name => ({ name, valueType: 'string', required: true })),
                blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
                    input: { message: { kind: 'literal', value: 'Deploy recorded' } } }],
            }) },
            inputs: { serverId, environmentId: f.environment.id }, trigger,
        } as const;
        const cloud = { cloudGrowth: { jobKind: 'seo_crawl', siteId, baseUrl: 'https://site.example',
            maxPages: 2, noSitemapPageLimit: 3 },
            deploymentEnvironment: { serverId, projectSourceId: f.source.id, environmentId: f.environment.id } } as const;
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const unused = async (): Promise<never> => { throw new Error('Unexpected Automation operation'); };
            const headers = { 'x-test-user-id': f.requester.id };
            const query = async (payload: object) => {
                const response = await app.inject({ method: 'POST', url: '/v3/automations/query', headers, payload });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            const actions = createAccountWorkflowTriggerActions({
                resolveEncryption: async () => encryption, randomBytes, newId: () => randomUUID(), resolveWorkflow: unused,
                automations: {
                    list: async payload => AutomationDefinitionListResponseSchema.parse(await query(payload)),
                    listDetails: async payload => AutomationDefinitionDetailsResponseSchema.parse(await query({ ...payload, details: true })),
                    reconcile: unused, delete: unused, get: unused,
                    create: async (request, beforeWrite) => {
                        await beforeWrite?.();
                        const body = request.triggers[0]?.trigger;
                        expect(body).toMatchObject({ kind: 'pluginEvent', eventRef });
                        if (mode === 'e2ee') {
                            expect(body).toMatchObject({ triggerDefinitionEnvelope: { t: 'encrypted' } });
                            for (const field of ['sourceConfig', 'sourceInstanceId', 'displayLabel', 'filter', 'maximumObservationAgeMs']) {
                                expect(body).not.toHaveProperty(field);
                            }
                        } else {
                            expect(body).toMatchObject({ sourceConfig: expect.objectContaining({ environmentId: expect.any(String) }) });
                        }
                        const response = await app.inject({ method: 'POST', url: '/v3/automations',
                            headers, payload: request });
                        if (response.statusCode !== 200) throw Object.assign(new Error(response.body), { status: response.statusCode });
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                },
            });
            const caller = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                runtimeAccountId: f.requester.id } as const;
            const machine = await actions.add(input, caller);
            const machineId = machine.set.automationId;
            expect(await db.automation.findUniqueOrThrow({ where: { id: machineId }, include: { assignments: true } }))
                .toMatchObject({ cloudJobKind: null, assignments: [{ machineId: f.machineId, enabled: true }] });
            const hosted = await actions.add({ ...input, ...cloud }, caller);
            const foreign = await fixture();
            await expect(actions.add({ ...input, ...cloud,
                inputs: { serverId, environmentId: foreign.environment.id },
                trigger: { ...trigger, sourceInstanceId: 'foreign-environment-watch',
                    sourceConfig: { ...trigger.sourceConfig, environmentId: foreign.environment.id } },
                deploymentEnvironment: { serverId, projectSourceId: foreign.source.id, environmentId: foreign.environment.id },
            }, caller)).rejects.toThrow(/Automation Environment.*unavailable/i);
            expect(await db.automation.findMany({ where: { accountId: f.requester.id }, select: { id: true } }))
                .toHaveLength(2);
            const automationId = hosted.set.automationId;
            expect(await db.automation.findUniqueOrThrow({ where: { id: automationId }, include: { assignments: true } }))
                .toMatchObject({ deploymentEnvironmentId: f.environment.id, cloudSiteId: siteId,
                    cloudJobKind: 'seo_crawl', assignments: [] });
            const admitted = await f.create();
            if (!admitted.ok || !('deploymentId' in admitted)) throw new Error(JSON.stringify(admitted));
            const body = { serverId, environmentId: f.environment.id, deploymentId: admitted.deploymentId,
                actionOperationId: f.input.actionOperationId, machineId: f.machineId, installationId: f.installationId };
            await expect(inTx(tx => transitionDeploymentInTx(tx, f.requester.id,
                f.sign({ ...body, expectedRevision: 1, kind: 'stage', state: 'running' })))).resolves.toMatchObject({ ok: true });
            expect(await db.automationRun.count({ where: { automation: { accountId: f.requester.id } } })).toBe(0);
            const settlement = f.sign({ ...body, expectedRevision: 2, kind: 'settle', state: 'succeeded', expectedTargetLinkRevision: 1 });
            const settle = () => inTx(tx => transitionDeploymentInTx(tx, f.requester.id, settlement));
            await expect(settle()).resolves.toMatchObject({ ok: true, state: 'succeeded' });
            await expect(settle()).resolves.toMatchObject({ ok: true, state: 'succeeded' });
            expect(await db.automationRun.findMany({ where: { automation: { accountId: f.requester.id } }, select: { automationId: true } }))
                .toEqual([{ automationId }]);
            await expect(claimNextCloudAutomationRun({ workerId: randomUUID() })).resolves.toMatchObject({
                automationId, requesterAccountId: f.requester.id, jobKind: 'seo_crawl', siteId,
                seoTarget: { maxPages: 2, noSitemapPageLimit: 3 },
                deployment: { environmentId: f.environment.id, deploymentId: admitted.deploymentId, receiptRevision: 3 },
            });
        });
    });

    it.each(['deploy', 'rollback', 'promote'] as const)('admits one Cloud Growth crawl from a successful %s when the site has no Machine assignment', async operation => {
        const f = await fixture();
        const siteId = crypto.randomUUID();
        await expect(createHostedGrowthStore(f.requester.id).createPlacement(siteId, { kind: 'cloud' }))
            .resolves.toMatchObject({ ok: true });
        const event = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
        const automation = await db.automation.create({ data: {
            name: 'Crawl deployed site', accountId: f.requester.id, templateCiphertext: '{}',
            deploymentEnvironmentId: f.environment.id, cloudSiteId: siteId, cloudJobKind: 'seo_crawl',
            cloudGrowthTarget: { jobKind: 'seo_crawl', siteId, baseUrl: 'https://site.example', maxPages: 2 },
            triggers: { create: { kind: 'pluginEvent', eventPluginId: event.pluginId, eventLocalId: event.localId,
                sourceSelectorId: crypto.randomUUID(), sourceContractVersion: 1,
                observationTransport: 'checkpointedPull', definitionEnvelope: '{}' } },
        } });
        const admitted = await f.create();
        if (!admitted.ok || !('deploymentId' in admitted)) throw new Error('Missing receipt');
        await db.deployment.update({ where: { id: admitted.deploymentId }, data: { operation } });
        const body = { serverId, environmentId: f.environment.id, deploymentId: admitted.deploymentId,
            actionOperationId: f.input.actionOperationId, machineId: f.machineId, installationId: f.installationId };
        expect(await inTx(tx => transitionDeploymentInTx(tx, f.requester.id,
            f.sign({ ...body, expectedRevision: 1, kind: 'stage', state: 'running' })))).toMatchObject({ ok: true });
        expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(0);
        const settlement = f.sign({ ...body, expectedRevision: 2, kind: 'settle', state: 'succeeded', expectedTargetLinkRevision: 1 });
        const settle = () => inTx(tx => transitionDeploymentInTx(tx, f.requester.id, settlement));
        await expect(settle()).resolves.toMatchObject({ ok: true, state: 'succeeded' });
        await expect(settle()).resolves.toMatchObject({ ok: true, state: 'succeeded' });
        expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
        await expect(claimNextCloudAutomationRun({ workerId: crypto.randomUUID() })).resolves.toMatchObject({
            automationId: automation.id, requesterAccountId: f.requester.id, jobKind: 'seo_crawl', siteId,
            deployment: { environmentId: f.environment.id, deploymentId: admitted.deploymentId, receiptRevision: 3, operation },
        });
    });

    it.each(['matches', 'mismatch', 'missing', 'disabled', 'settlement interrupted', 'critical regression',
        'critical regression with IndexNow', 'encrypted receipt'] as const)(
        'settles one offline deploy IndexNow receipt through the hosted worker with key case %s', async mode => {
            const encrypted = mode === 'encrypted receipt';
            const builtSha = mode === 'matches' || encrypted ? 'b'.repeat(40) : null;
            const f = await fixture(encrypted ? 'e2ee' : 'plain', encrypted,
                mode === 'matches' || mode === 'mismatch' || encrypted ? { builtSha } : undefined);
            await db.account.update({ where: { id: f.requester.id }, data: { plan: 'pro' } });
            const siteId = crypto.randomUUID();
            const store = createHostedGrowthStore(f.requester.id);
            await expect(store.createPlacement(siteId, { kind: 'cloud' })).resolves.toMatchObject({ ok: true, revision: 1 });
            const baseUrl = 'http://93.184.216.34/';
            const indexNowKey = 'fixture-indexnow-key';
            const keyFile = '/' + indexNowKey + '.txt';
            const hasCriticalRegression = mode === 'critical regression' || mode === 'critical regression with IndexNow';
            let keyMatches = mode === 'matches' || mode === 'settlement interrupted' || mode === 'critical regression with IndexNow';
            const shouldSend = keyMatches;
            const indexNowEnabled = mode !== 'disabled' && mode !== 'critical regression' && !encrypted;
            let title = 'Before deployment';
            let noindex = false;
            let extraPage = false;
            const requested: string[] = [];
            const site = vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions, receive: (result: unknown) => void) => {
                const path = options.path ?? '';
                const request = Object.assign(new EventEmitter(), { end() {
                    requested.push(path);
                    const body = path === '/' ? `<html><title>${title}</title>${noindex ? '<meta name="robots" content="noindex">' : ''}${extraPage ? '<a href="/new-page">New page</a>' : ''}</html>`
                        : path === '/new-page' && extraPage ? '<html><title>New page</title></html>'
                        : path === keyFile && mode !== 'missing' ? keyMatches ? indexNowKey + '\n' : 'different key' : null;
                    receive(Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
                        statusCode: body === null ? 404 : 200, headers: {},
                    }));
                } });
                return request;
            }) as typeof http.request);
            let runId: string | undefined;
            const stateAtProvider: Array<{ runState: string; crawl: unknown }> = [];
            const provider = vi.fn(async (_url: string, _init?: RequestInit) => {
                if (!runId) throw new Error('Expected the deployed Run before the provider call');
                const run = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
                stateAtProvider.push({ runState: run.state, crawl: await store.readSiteRow(siteId, 'crawl', runId) });
                return new Response(null, { status: 202 });
            });
            vi.stubGlobal('fetch', provider);
            let worker: ReturnType<typeof startGrowthWorker> | undefined;
            let stopFailure: (() => void) | undefined;
            let stopHistoryObservation: (() => void) | undefined;
            let headerReads = 0;
            let pageReads = 0;
            try {
                const { crawlSite, cloudCrawlRows, createCrawlRecord } = await import('@happier-dev/plugins-seo/hosted');
                const controller = new AbortController();
                const baseline = await crawlSite({ baseUrl, maxPages: 2, reservedPages: 2, signal: controller.signal });
                expect(baseline.state).toBe('succeeded');
                const baselineId = crypto.randomUUID();
                const prior = Date.now() - 10_000;
                await expect(store.writeSiteRows(siteId, 1, cloudCrawlRows(createCrawlRecord(baselineId, {
                    servingUrl: baseUrl, trigger: 'deploy', environmentId: f.environment.id, deploymentId: crypto.randomUUID(),
                    receiptRevision: 3, deploymentObservedAt: prior, commitSha: null, startedAt: prior, finishedAt: prior,
                }, baseline)))).resolves.toEqual({ ok: true });
                title = 'After deployment';
                noindex = hasCriticalRegression;
                const event = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
                const automation = await db.automation.create({ data: {
                    name: 'Crawl deployed site', accountId: f.requester.id, templateCiphertext: '{}',
                    deploymentEnvironmentId: f.environment.id, cloudSiteId: siteId, cloudJobKind: 'seo_crawl',
                    cloudGrowthTarget: { jobKind: 'seo_crawl', siteId, baseUrl, maxPages: 2,
                        ...(indexNowEnabled ? { indexNowKey } : {}) },
                    triggers: { create: { kind: 'pluginEvent', eventPluginId: event.pluginId, eventLocalId: event.localId,
                        sourceSelectorId: crypto.randomUUID(), sourceContractVersion: 1,
                        observationTransport: 'checkpointedPull', definitionEnvelope: '{}' } },
                } });
                const admitted = await f.create();
                if (!admitted.ok || !('deploymentId' in admitted)) throw new Error('Missing receipt');
                const body = { serverId, environmentId: f.environment.id, deploymentId: admitted.deploymentId,
                    actionOperationId: f.input.actionOperationId, machineId: f.machineId, installationId: f.installationId };
                await expect(inTx(tx => transitionDeploymentInTx(tx, f.requester.id,
                    f.sign({ ...body, expectedRevision: 1, kind: 'stage', state: 'running' })))).resolves.toMatchObject({ ok: true });
                const receipt = f.sign({ ...body, expectedRevision: 2, kind: 'settle', state: 'succeeded', expectedTargetLinkRevision: 1 });
                const settle = () => inTx(tx => transitionDeploymentInTx(tx, f.requester.id, receipt));
                const settled = await settle();
                expect(settled).toMatchObject({ ok: true, state: 'succeeded' });
                if (!settled.ok || !('deploymentRevision' in settled)) throw new Error('Missing settled deployment revision');
                const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id } });
                runId = run.id;
                let failedWrites = 0;
                if (mode === 'settlement interrupted') {
                    stopFailure = observeSqliteRequests({ before(request) {
                        if (request.model !== 'AutomationRun' || request.action !== 'updateMany') return;
                        const mutation = request.args as { where?: { id?: string }; data?: { state?: string } };
                        if (mutation.where?.id !== run.id || mutation.data?.state !== 'succeeded') return;
                        failedWrites++;
                        throw new Error('injected_terminal_crawl_write_failure');
                    } });
                }
                if (mode === 'critical regression with IndexNow') {
                    stopHistoryObservation = observeSqliteRequests({ before(request) {
                        if (request.model !== 'UserKVStore' || request.action !== 'findMany') return;
                        const { where } = request.args as { where?: { accountId?: string; key?: { startsWith?: string } } };
                        if (where?.accountId !== f.requester.id) return;
                        const prefix = where.key?.startsWith;
                        if (prefix?.endsWith('/crawl/')) headerReads++;
                        if (prefix?.includes('/crawlPage/')) pageReads++;
                    } });
                }
                const startWorker = () => startGrowthWorker({ env: {
                    ...process.env, HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1),
                } });
                worker = startWorker();
                if (mode === 'settlement interrupted') {
                    await vi.waitFor(() => expect(failedWrites).toBe(1));
                    await worker.stop();
                    stopFailure?.();
                    stopFailure = undefined;
                    expect(await store.readSiteRow(siteId, 'crawl', run.id)).toBeNull();
                    expect(provider).not.toHaveBeenCalled();
                    const interrupted = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                    expect(interrupted.finishedAt).toBeNull();
                    // Advance the persisted lease boundary so the replacement worker reclaims the original Run.
                    await db.automationRun.update({ where: { id: run.id }, data: { leaseExpiresAt: new Date(0) } });
                    worker = startWorker();
                }
                await vi.waitFor(async () => {
                    const runs = await db.automationRun.findMany({ where: { automationId: automation.id } });
                    expect(runs).toEqual([expect.objectContaining({ state: 'succeeded' })]);
                }, { timeout: 5000 });
                if (indexNowEnabled) {
                    await vi.waitFor(async () => {
                        const receipts = await store.listSiteRows(siteId, 'seoHistory', { take: 10 });
                        expect(receipts).toHaveLength(1);
                        const receipt = receipts[0];
                        if (receipt?.kind !== 'seoHistory' || typeof receipt.value.row !== 'object' || receipt.value.row === null
                            || Array.isArray(receipt.value.row) || typeof receipt.value.row.result !== 'string') {
                            throw new Error('Waiting for the retained IndexNow receipt');
                        }
                        expect(JSON.parse(receipt.value.row.result)).toMatchObject({ status: shouldSend ? 'accepted' : 'refused' });
                    }, { timeout: 5000 });
                }
                const readNotices = () => db.artifact.findMany({ where: {
                    accountId: { in: [f.requester.id, f.custodian.id] },
                    kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }),
                }, select: { id: true, accountId: true } });
                if (hasCriticalRegression) {
                    await vi.waitFor(async () => expect(await readNotices()).toHaveLength(1), { timeout: 5000 });
                }
                await worker.stop();
                if (mode === 'critical regression with IndexNow') {
                    expect({ headerReads, pageReads }).toEqual({ headerReads: 1, pageReads: 1 });
                }
                await expect(settle()).resolves.toMatchObject({ ok: true, state: 'succeeded' });
                expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
                expect(requested.filter(path => path === keyFile)).toHaveLength(indexNowEnabled ? 1 : 0);
                expect(provider).toHaveBeenCalledTimes(shouldSend ? 1 : 0);
                expect(await store.readSiteRow(siteId, 'crawl', run.id)).toMatchObject({
                    id: run.id, value: { header: { deploymentId: admitted.deploymentId, commitSha: encrypted ? null : builtSha } },
                });
                const notices = await readNotices();
                expect(notices).toHaveLength(hasCriticalRegression ? 1 : 0);
                if (hasCriticalRegression) {
                    const notice = notices[0]!;
                    expect(notice.accountId).toBe(f.requester.id);
                    const read = await inReadSnapshot(tx => readArtifactHeaderForCallerInTx(tx, {
                        actorAccountId: f.requester.id, artifactId: notice.id,
                    }));
                    if (!read.ok) throw new Error(read.error);
                    const header = AccountNoticeArtifactHeaderV1Schema.parse(
                        decodePlainArtifactStoredContent(read.artifact.header),
                    );
                    expect(header).toMatchObject({ source: { kind: 'plugin', pluginId: 'happier.seo', itemId: run.id },
                        status: 'open', type: 'update', resolved: false });
                }
                if (shouldSend) {
                    expect(stateAtProvider).toMatchObject([{ runState: 'succeeded', crawl: { id: run.id, value: {
                        header: { deploymentId: admitted.deploymentId, receiptRevision: settled.deploymentRevision },
                    } } }]);
                    expect(provider.mock.calls[0]?.[0]).toBe('https://api.indexnow.org/indexnow');
                    const init = provider.mock.calls[0]?.[1];
                    expect(init).toMatchObject({ method: 'POST' });
                    expect(init?.body).toBeInstanceOf(Uint8Array);
                    if (!(init?.body instanceof Uint8Array)) throw new Error('Missing IndexNow request body');
                    expect(JSON.parse(Buffer.from(init.body).toString('utf8'))).toEqual({
                        host: new URL(baseUrl).host, key: indexNowKey, keyLocation: new URL(keyFile, baseUrl).href, urlList: [baseUrl],
                    });
                }
                const hostResults = await store.listSiteRows(siteId, 'seoHistory', { take: 10 });
                expect(hostResults).toHaveLength(indexNowEnabled ? 1 : 0);
                if (indexNowEnabled) {
                    const row = hostResults[0];
                    expect(row).toMatchObject({ value: { table: 'indexnow_results',
                        row: { deployment_id: admitted.deploymentId, host: new URL(baseUrl).host } } });
                    if (row?.kind !== 'seoHistory' || typeof row.value.row !== 'object' || row.value.row === null
                        || Array.isArray(row.value.row) || typeof row.value.row.result !== 'string') throw new Error('Missing host receipt');
                    expect(JSON.parse(row.value.row.result)).toMatchObject(shouldSend
                        ? { status: 'accepted', submitted: 1, total: 1 }
                        : { status: 'refused', code: mode === 'missing' ? 'indexnow_key_unavailable' : 'indexnow_key_mismatch',
                            submitted: 0, total: 1 });
                }
                if (mode === 'mismatch') {
                    keyMatches = true;
                    await withAuthenticatedTestApp(growthPlacementRoutes, async app => {
                        const retry = (accountId: string, receiptRevision: number) => app.inject({ method: 'POST',
                            url: `/v1/growth/sites/${siteId}/indexnow/retry`, headers: { 'x-test-user-id': accountId },
                            payload: { automationId: automation.id, deploymentId: admitted.deploymentId, receiptRevision,
                                host: new URL(baseUrl).host },
                        });
                        const revision = settled.deploymentRevision;
                        expect((await retry(f.custodian.id, revision)).statusCode).toBe(409);
                        const unavailable = await retry(f.requester.id, revision + 1);
                        expect(unavailable.statusCode, unavailable.body).toBe(200);
                        expect(unavailable.json()).toEqual({ status: 'crawl_unavailable' });
                        expect(provider).not.toHaveBeenCalled();
                        extraPage = true;
                        const newerAt = Date.now() + 1_000;
                        const newer = await crawlSite({ baseUrl, maxPages: 2, reservedPages: 2, signal: controller.signal });
                        expect(newer.state).toBe('succeeded');
                        const newerId = crypto.randomUUID();
                        await expect(store.writeSiteRows(siteId, 1, cloudCrawlRows(createCrawlRecord(newerId, {
                            servingUrl: baseUrl, trigger: 'deploy', environmentId: f.environment.id, deploymentId: admitted.deploymentId,
                            receiptRevision: revision + 1, deploymentObservedAt: newerAt, commitSha: null,
                            startedAt: newerAt, finishedAt: newerAt,
                        }, newer)))).resolves.toEqual({ ok: true });
                        expect(newer.pages.map(page => page.url)).toContain(new URL('new-page', baseUrl).href);
                        const mismatchedReceipt = await retry(f.requester.id, revision + 1);
                        expect(mismatchedReceipt.json()).toEqual({ status: 'crawl_unavailable' });
                        expect(provider).not.toHaveBeenCalled();
                        const accepted = await retry(f.requester.id, revision);
                        expect(accepted.statusCode, accepted.body).toBe(200);
                        expect(accepted.json()).toMatchObject({ status: 'settled', hosts: [{ status: 'accepted', submitted: 1 }] });
                        const replayed = await retry(f.requester.id, revision);
                        expect(replayed.json()).toEqual(accepted.json());
                        expect(provider).toHaveBeenCalledTimes(1);
                        const body = provider.mock.calls[0]?.[1]?.body;
                        if (!(body instanceof Uint8Array)) throw new Error('Missing retry request body');
                        expect(JSON.parse(Buffer.from(body).toString('utf8')).urlList).toEqual([baseUrl]);
                        expect(requested.filter(path => path === keyFile)).toHaveLength(2);
                    });
                    const placementMachine = await db.machine.create({ data: { id: randomUUID(), accountId: f.requester.id, metadata: 'test' } });
                    const destination = { kind: 'machine' as const, machineId: placementMachine.id };
                    await expect(store.beginMove(siteId, 1, destination)).resolves.toMatchObject({ ok: true, revision: 2 });
                    await expect(store.moveSitePlacement({ siteId, revision: 1, destination,
                        transfer: { kind: 'machine', revision: 2 } })).resolves.toMatchObject({ ok: true, placement: destination });
                    expect(await db.automation.findUniqueOrThrow({ where: { id: automation.id }, select: { cloudGrowthTarget: true } }))
                        .toEqual({ cloudGrowthTarget: null });
                    expect(await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id }, select: { cloudGrowthTarget: true } }))
                        .toEqual({ cloudGrowthTarget: null });
                }
            } finally {
                await worker?.stop();
                stopFailure?.();
                stopHistoryObservation?.();
                site.mockRestore();
                vi.unstubAllGlobals();
            }
        });

    it('resolves one audience for each create, cancellation and settling operation while publishing both facts', async () => {
        const f = await fixture();
        let audienceReads = 0;
        const stop = observeSqliteRequests({ before(request) {
            if (request.model === 'TeamMembership' && request.action === 'findMany'
                // The Source audience census reads members with their Team and role.
                && JSON.stringify(Reflect.get(Object(request.args), 'select'))
                    === JSON.stringify({ accountId: true, teamId: true, role: true })) audienceReads++;
        } });
        try {
            let observedCursor = (await db.account.findUniqueOrThrow({ where: { id: f.requester.id } })).seq;
            const admitted = await f.create();
            expect(admitted).toMatchObject({ ok: true, state: 'queued' });
            if (!admitted.ok || !('deploymentId' in admitted)) throw new Error('Missing receipt');
            expect(audienceReads).toBe(1);
            const expectPublishedFacts = async (environmentChanged: boolean, revision: number) => {
                const changes = await db.accountChange.findMany({ where: { accountId: f.requester.id, kind: 'account',
                    cursor: { gt: observedCursor } } });
                const facts = changes.map(change => readDeploymentAccountChangeV1(change)).filter(Boolean);
                if (environmentChanged) expect(facts).toContainEqual({ projectSourceId: f.source.id, environmentId: f.environment.id,
                    activityChanged: true });
                expect(facts).toContainEqual({ projectSourceId: f.source.id, environmentId: f.environment.id,
                    deploymentId: admitted.deploymentId, revision });
                observedCursor = (await db.account.findUniqueOrThrow({ where: { id: f.requester.id } })).seq;
            };
            await expectPublishedFacts(true, 1);
            const started = await inTx(tx => transitionDeploymentInTx(tx, f.requester.id, f.sign({ serverId,
                environmentId: f.environment.id, deploymentId: admitted.deploymentId, actionOperationId: f.input.actionOperationId,
                machineId: f.machineId, installationId: f.installationId, expectedRevision: 1, kind: 'stage', state: 'running' })));
            expect(started).toMatchObject({ ok: true, state: 'running' });
            await expectPublishedFacts(false, 2);
            audienceReads = 0;
            expect(await inTx(tx => requestCancelDeploymentInTx(tx, f.requester.id, { serverId,
                environmentId: f.environment.id, deploymentId: admitted.deploymentId, expectedReceiptRevision: 2 })))
                .toMatchObject({ ok: true, state: 'outcome_unknown', cancellation: 'pending_controller' });
            expect(audienceReads).toBe(1);
            await expectPublishedFacts(true, 3);
            audienceReads = 0;
            expect(await inTx(tx => transitionDeploymentInTx(tx, f.requester.id, f.sign({ serverId,
                environmentId: f.environment.id, deploymentId: admitted.deploymentId,
                actionOperationId: f.input.actionOperationId, machineId: f.machineId, installationId: f.installationId,
                expectedRevision: 3, kind: 'settle', state: 'cancelled' })))).toMatchObject({ ok: true, state: 'cancelled' });
            expect(audienceReads).toBe(1);
            await expectPublishedFacts(false, 4);
        } finally { stop(); }
    });

    it('reuses the loaded links for deletion and keeps retained intermediates in the lineage', async () => {
        const f = await fixture();
        const middle = await db.deploymentTargetLink.create({ data: { environmentId: f.environment.id,
            createdByAccountId: f.requester.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'configured', deletedAt: new Date(), predecessorTargetLinkId: f.link.id,
            contentArtifactId: f.link.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1,
            machines: { create: [{ machineId: f.machineId, installationId: f.installationId, position: 0, state: 'active' }] } } });
        const successor = await db.deploymentTargetLink.create({ data: { environmentId: f.environment.id,
            createdByAccountId: f.requester.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'configured', predecessorTargetLinkId: middle.id,
            contentArtifactId: f.link.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1,
            machines: { create: [{ machineId: f.machineId, installationId: f.installationId, position: 0, state: 'active' }] } } });
        await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { runtimeTargetLinkId: successor.id } });
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { state: 'deployed' } });
        let lineageReads = 0;
        const stop = observeSqliteRequests({ before(request) {
            if (request.model === 'DeploymentTargetLink' && request.action === 'findMany'
                && Reflect.get(Object(Reflect.get(Object(request.args), 'include')), 'machines')) lineageReads++;
        } });
        try {
            expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.requester.id, { serverId,
                environmentId: f.environment.id, expectedRevision: f.environment.revision, requestKey: crypto.randomUUID() })))
                .toMatchObject({ ok: true, detached: false });
            expect(lineageReads).toBe(1);
        } finally { stop(); }
    });
});
