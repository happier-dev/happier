import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import {
    accountSettingsParse,
    DeploymentDeployInputV1Schema,
    DeploymentEnvironmentCreateInputV1Schema,
    DeploymentEnvironmentCreateIntentInputV1Schema,
    DeploymentPublishPrepareInputV1Schema,
} from '@happier-dev/protocol';
import { createRegistryHostV1, DeploymentTemplateV1Schema, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1,
    type RegistrySourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { PromptLibraryCatalogKeyV1Schema, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { prepareForkPreviewCreateForHost } from './forkPreviewCreateForHost';
import { createDeploymentTemplateInstantiationForHost } from './templates/instantiate';
import { DeploymentTargetLinkProviderContentV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import {
    createDeploymentEnvironmentDetailV1,
    createDeploymentReceiptDetailV1,
    createDeploymentTargetLinkHeaderV1,
} from '@happier-dev/deployments/testing/v1';
import {
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
} from '@happier-dev/deployment-protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { AccountArtifact } from '@/api/artifacts/accountArtifactStore';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';
import { validatePendingDeploymentInputForHost } from './pendingDeploy';
import { createEnvironmentCreatePlannerForHost, resolveEnvironmentCreatePreviewForHost } from './prepareEnvironmentCreateForHost';
import { createContributedDeploymentTargetForHost } from './targets/contributedDeploymentTargetForHost';
import { createOwnServerDeploymentExecutor } from './targets/ownServer/ownServerDeploymentExecutor';

afterEach(() => vi.restoreAllMocks());

function createDeferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function makeArtifact(artifactId: string, kind: string, title: string, body: unknown, headerVersion = 1, bodyVersion = 1): AccountArtifact {
    return {
        artifactId,
        header: { kind, title },
        body: JSON.stringify(body),
        revision: { headerVersion, bodyVersion },
        encryptionMode: 'plain',
        ownerAccountId: 'owner',
        access: 'owner',
        publicAudience: 'none',
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
    } as unknown as AccountArtifact;
}

describe('CLI deployment waterfall & duplicate-read cost contracts (Wave 4)', () => {
    it('Item 4: validatePendingDeploymentInputForHost overlaps host.open and host.readResource concurrently', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const candidate = createDeploymentReceiptDetailV1();
        const link = detail.targetLinks[0]!.targetLink;
        const intent = {
            sourceIntent: candidate.content.sourceIntent,
            requestKey: 'pending-overlap',
            actionOperationId: 'op-1',
            targetLinkId: link.id,
        };
        const pendingDeploy = { t: 'plain' as const, v: intent };
        const input = DeploymentDeployInputV1Schema.parse({
            serverId: detail.environment.serverId,
            environmentId: detail.environment.id,
            expectedRevision: detail.environment.revision,
            targetLinkId: link.id,
            expectedTargetLinkRevision: link.revision,
            requestKey: intent.requestKey,
            contentArtifactId: candidate.deployment.contentArtifactId,
            contentHeaderVersion: candidate.deployment.contentHeaderVersion,
            contentBodyVersion: candidate.deployment.contentBodyVersion,
            whenBusy: 'supersede',
        });

        const openGate = createDeferred<void>();
        const resourceGate = createDeferred<void>();
        let openStarted = false;
        let resourceStarted = false;
        let bothInFlight = false;

        const envArtifact = makeArtifact(
            detail.environment.contentArtifactId,
            DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
            detail.content.name,
            detail.content,
            detail.environment.contentHeaderVersion,
            detail.environment.contentBodyVersion,
        );
        const candidateArtifact = makeArtifact(
            candidate.deployment.contentArtifactId,
            DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
            detail.content.name,
            candidate.content,
            candidate.deployment.contentHeaderVersion,
            candidate.deployment.contentBodyVersion,
        );

        const promise = validatePendingDeploymentInputForHost(
            {
                input,
                current: { ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(r => r.targetLink) },
                operationId: 'op-1',
            },
            {
                async open() {
                    openStarted = true;
                    if (resourceStarted) bothInFlight = true;
                    await openGate.promise;
                    return candidateArtifact;
                },
                async readResource() {
                    resourceStarted = true;
                    if (openStarted) bothInFlight = true;
                    await resourceGate.promise;
                    return {
                        artifact: envArtifact,
                        openAssociatedContent: () => intent,
                        sealAssociatedContent: () => pendingDeploy,
                    } as never;
                },
                async assertCurrent() {},
            },
        );

        // Give microtasks a turn to launch concurrent reads before releasing gates.
        await Promise.resolve();
        await Promise.resolve();
        const overlappedBeforeRelease = openStarted && resourceStarted;
        openGate.resolve();
        resourceGate.resolve();

        const result = await promise;
        expect(result.intent.requestKey).toBe('pending-overlap');
        expect(overlappedBeforeRelease).toBe(true);
        expect(bothInFlight).toBe(true);
    });

    it('Item 8a: contributedDeploymentTargetForHost.prepareLogs overlaps readReceipt and readEnvironmentMetadata concurrently', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const link = detail.targetLinks[0]!.targetLink;
        const receipt = createDeploymentReceiptDetailV1();
        receipt.deployment = { ...receipt.deployment, environmentId: detail.environment.id, targetLinkId: link.id };

        const receiptGate = createDeferred<void>();
        const metaGate = createDeferred<void>();
        let receiptStarted = false;
        let metaStarted = false;

        const target = createContributedDeploymentTargetForHost({
            credentials: { token: 'test', encryption: null },
            serverId: detail.environment.serverId,
            machineId: 'machine-a',
            serverHttpBaseUrl: 'https://home.test',
            readEnvironment: async () => detail,
            readEnvironmentMetadata: async () => {
                metaStarted = true;
                await metaGate.promise;
                return { ok: true, environment: detail.environment, targetLinks: [link] };
            },
            readTargetLink: async () => detail.targetLinks[0]!,
            readReceipt: async () => {
                receiptStarted = true;
                await receiptGate.promise;
                return receipt;
            },
            readPreparedDeploymentContent: async () => ({ ok: true, content: receipt.content }),
            assertCurrent: async () => {},
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
            createCandidate: async () => ({ contentArtifactId: 'cand', contentHeaderVersion: 1, contentBodyVersion: 1 }),
            writeTransition: async () => { throw new Error('unused'); },
        });

        const pending = target.prepareLogs({
            context: {},
            input: {
                kind: 'build',
                serverId: detail.environment.serverId,
                environmentId: detail.environment.id,
                deploymentId: receipt.deployment.id,
            },
        });

        await Promise.resolve();
        await Promise.resolve();
        const overlapped = receiptStarted && metaStarted;
        receiptGate.resolve();
        metaGate.resolve();

        // Own-server link returns null from prepareLogs
        expect(await pending).toBeNull();
        expect(overlapped).toBe(true);
    });

    it('Item 9 [W1]: resolveEnvironmentCreatePreviewForHost overlaps managed data targetLink reads and publish() overlaps artifact creates', async () => {
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null };
        const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/app' };
        const template = createDeploymentEnvironmentDetailV1();
        template.environment.id = 'preview-template';
        template.targetLinks[0]!.targetLink.environmentId = template.environment.id;
        template.environment.projectSourceId = 'source';
        template.environment.revision = 7;
        template.environment.runtimeTargetLinkId = template.targetLinks[0]!.targetLink.id;
        template.content.definition = {
            kind: 'repository',
            ref: 'main',
            compose: { path: 'deploy/compose.yaml', profiles: [], services: ['app'], primaryService: 'app' },
        };

        const providerContent = DeploymentTargetLinkProviderContentV1Schema.parse({
            credentialPrincipal: {
                kind: 'account',
                accountId: 'owner',
                purpose: {
                    consumer: { pluginId: 'happier.deploy.supabase', localId: 'branches-create' },
                    purpose: 'deploy-manage',
                },
                target: {
                    kind: 'account',
                    account: { service: { pluginId: 'happier.deploy.supabase', localId: 'supabase' }, accountId: 'connection' },
                },
            },
            providerIdentity: { providerAccountId: 'org', providerResourceId: 'proj', providerEnvironment: 'parent' },
            providerEnvironment: { kind: 'native', selection: { branchId: 'parent' } },
        });

        const dataLink1 = createDeploymentTargetLinkHeaderV1({
            id: 'data-link-1',
            environmentId: template.environment.id,
            role: 'data',
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.supabase', localId: 'database' } },
            targetKind: 'postgres',
            machines: [],
            members: [],
            contentArtifactId: 'art-data-1',
        });
        const dataLink2 = createDeploymentTargetLinkHeaderV1({
            id: 'data-link-2',
            environmentId: template.environment.id,
            role: 'data',
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.supabase', localId: 'database' } },
            targetKind: 'postgres',
            machines: [],
            members: [],
            contentArtifactId: 'art-data-2',
        });
        template.targetLinks.push(
            { targetLink: dataLink1, content: providerContent },
            { targetLink: dataLink2, content: providerContent },
        );
        template.content.previewTemplate = {
            v: 1,
            enabled: true,
            forkPreviews: 'off',
            repository,
            runtimeTargetLinkId: template.environment.runtimeTargetLinkId,
            domain: null,
            bindingBlueprints: [],
            data: [
                { kind: 'managed', dataTargetLinkId: dataLink1.id, ownership: 'happierManaged', parentBranchRef: { providerProjectId: 'p1', branchId: 'b1' } },
                { kind: 'managed', dataTargetLinkId: dataLink2.id, ownership: 'happierManaged', parentBranchRef: { providerProjectId: 'p2', branchId: 'b2' } },
            ],
        };

        // 1) Test resolveEnvironmentCreatePreviewForHost concurrent reads
        let readInFlight = 0;
        let maxReadInFlight = 0;
        const readGate = createDeferred<void>();
        const startedReads: string[] = [];

        let createInFlight = 0;
        let maxCreateInFlight = 0;
        const createGate = createDeferred<void>();
        let createSeq = 0;

        const fakeArtifacts = {
            async read(id: string) {
                startedReads.push(id);
                readInFlight += 1;
                maxReadInFlight = Math.max(maxReadInFlight, readInFlight);
                await readGate.promise;
                readInFlight -= 1;
                return makeArtifact(id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, 'data', providerContent, 1, 1);
            },
            async create() {
                createInFlight += 1;
                maxCreateInFlight = Math.max(maxCreateInFlight, createInFlight);
                const id = `created-${++createSeq}`;
                await createGate.promise;
                createInFlight -= 1;
                return { artifactId: id, revision: { headerVersion: 1, bodyVersion: 1 } };
            },
        };

        const host = {
            credentials,
            accountArtifacts: fakeArtifacts as never,
            serverHttpBaseUrl: 'https://home.test',
            async assertCurrent() {},
            resolveRequestHeaders: async () => ({ Authorization: `Bearer ${token}` }),
            readPreviewTemplate: async () => ({
                environment: template.environment,
                content: template.content,
                targetLinks: template.targetLinks.map(r => r.targetLink),
            }),
        };

        const intentInput = DeploymentEnvironmentCreateIntentInputV1Schema.parse({
            serverId: template.environment.serverId,
            projectSourceId: 'source',
            requestKey: 'preview-create-1',
            protection: 'nonProduction',
            purpose: 'preview',
            deployerMode: 'members',
            retainPreviousDeployments: 1,
            preview: {
                templateEnvironmentId: template.environment.id,
                expectedTemplateRevision: template.environment.revision,
                runtimeTargetLinkId: template.environment.runtimeTargetLinkId,
                pullRequestId: 'pr-1',
                headSha: 'a'.repeat(40),
                provenance: {
                    v: 1,
                    repository,
                    pullRequestId: 'pr-1',
                    pullRequestNumber: 42,
                    templateEnvironmentId: template.environment.id,
                    runtimeTargetLinkId: template.environment.runtimeTargetLinkId,
                    headRepository: repository,
                    author: { id: 'author-1', login: 'octocat' },
                },
            },
        });

        const previewPromise = resolveEnvironmentCreatePreviewForHost({ input: intentInput, context: {} }, host);
        // Wait a few microtasks so all concurrent reads start
        for (let i = 0; i < 6; i++) await Promise.resolve();
        readGate.resolve();
        const preview = await previewPromise;
        if ('errorCode' in preview) throw new Error(`Preview resolution failed: ${preview.errorCode}`);
        expect(startedReads).toEqual(['art-data-1', 'art-data-2']);
        expect(maxReadInFlight).toBe(2);

        // Create derives its replay commitment from the Account storage identity before publishing.
        // Supply Home's response at the HTTP boundary and keep Artifact calls on their gated store.
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url !== 'https://home.test/v1/account/encryption/currentness') {
                throw new Error(`Unexpected Home GET: ${url}`);
            }
            return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
        });

        // 2) Test publish() concurrent creates (2 previewDataLinks + environment + runtimeLink = 4)
        const planCreate = createEnvironmentCreatePlannerForHost(host);
        const plan = await planCreate({
            input: intentInput,
            context: {},
            projectOwner: { kind: 'account', accountId: 'owner' },
            admittedPreview: preview,
        }, false);
        if ('errorCode' in plan) throw new Error(`Preview Create planning failed: ${plan.errorCode} (${plan.error})`);

        const publishPromise = plan.publish({});
        for (let i = 0; i < 6; i++) await Promise.resolve();
        createGate.resolve();
        const published = await publishPromise;
        if ('errorCode' in published) throw new Error(`Preview publication failed: ${published.errorCode}`);
        expect(createSeq).toBe(4);
        expect(maxCreateInFlight).toBe(4);
        expect(startedReads).toEqual(['art-data-1', 'art-data-2']);
    });

    it('Item 7b: contributedDeploymentTargetForHost.execute overlaps readTargetLink, readReceipt, and readPreparedDeploymentContent concurrently', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const link = {
            ...detail.targetLinks[0]!.targetLink,
            targetKind: 'vercel',
            machines: [],
            members: [],
            source: { kind: 'plugin' as const, contribution: { pluginId: 'happier.deploy.vercel', localId: 'runtime' } },
        };
        const receipt = createDeploymentReceiptDetailV1();
        receipt.deployment = {
            ...receipt.deployment,
            environmentId: detail.environment.id,
            targetLinkId: link.id,
            state: 'queued',
            requestKey: 'req-1',
            actionOperationId: 'op-1',
            acceptedExecution: {
                v: 1,
                controller: { machineId: 'machine-a', installationId: 'inst-other' },
            },
        };
        receipt.content = {
            ...receipt.content,
            sourceMethod: 'upload',
            platform: {
                targetLinkRevision: link.revision,
                observation: { status: 'queued' },
            },
        } as never;

        let linkStarted = false;
        let receiptStarted = false;
        let preparedStarted = false;
        const gate = createDeferred<void>();

        const target = createContributedDeploymentTargetForHost({
            credentials: { token: 'test', encryption: null },
            serverId: detail.environment.serverId,
            machineId: 'machine-a',
            serverHttpBaseUrl: 'https://home.test',
            readEnvironment: async () => detail,
            readEnvironmentMetadata: async () => ({ ok: true, environment: detail.environment, targetLinks: [link] }),
            readTargetLink: async () => {
                linkStarted = true;
                await gate.promise;
                return { targetLink: link, content: {} as never };
            },
            readReceipt: async () => {
                receiptStarted = true;
                await gate.promise;
                return receipt;
            },
            readPreparedDeploymentContent: async () => {
                preparedStarted = true;
                await gate.promise;
                return { ok: true, content: receipt.content };
            },
            assertCurrent: async () => {},
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
            createCandidate: async () => ({ contentArtifactId: 'cand', contentHeaderVersion: 1, contentBodyVersion: 1 }),
            writeTransition: async () => { throw new Error('unused'); },
        });

        const pending = target.execute(
            {
                actionId: 'deployments.deploy',
                input: {
                    serverId: detail.environment.serverId,
                    environmentId: detail.environment.id,
                    expectedRevision: detail.environment.revision,
                    targetLinkId: link.id,
                    expectedTargetLinkRevision: link.revision,
                    requestKey: 'req-1',
                    contentArtifactId: receipt.deployment.contentArtifactId,
                    contentHeaderVersion: receipt.deployment.contentHeaderVersion,
                    contentBodyVersion: receipt.deployment.contentBodyVersion,
                },
                receipt: {
                    ok: true,
                    environmentId: detail.environment.id,
                    revision: detail.environment.revision,
                    deploymentId: receipt.deployment.id,
                    deploymentRevision: receipt.deployment.revision,
                    state: 'queued',
                },
                context: { operationAcceptance: { operationId: 'op-1', actionId: 'deployments.deploy', accept: () => {} } } as never,
            },
            { environment: detail.environment, link },
        );

        await Promise.resolve();
        await Promise.resolve();
        const allThreeStarted = linkStarted && receiptStarted && preparedStarted;
        gate.resolve();

        // Returns target_mismatch because installationId won't match host identity, which is fine — we're asserting concurrent overlap.
        const result = await pending;
        expect('errorCode' in result).toBe(true);
        expect(allThreeStarted).toBe(true);
    });

    it('Item 3: readDeploymentEnvironment overlaps Environment artifact open and TargetLink artifact open concurrently', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const link = detail.targetLinks[0]!.targetLink;
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;

        const artifactGate = createDeferred<void>();
        const startedArtifacts = new Set<string>();
        let artifactInFlight = 0;
        let maxArtifactInFlight = 0;

        vi.spyOn(axios, 'request').mockResolvedValue({
            status: 200,
            data: { ok: true, environment: detail.environment, secretScope: detail.secretScope, targetLinks: [link] },
        });
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/encryption/currentness') {
                return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
            }
            if (path === '/v1/account/encryption') {
                return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
            }
            const artifactId = decodeURIComponent(path.slice('/v1/artifacts/'.length));
            startedArtifacts.add(artifactId);
            artifactInFlight += 1;
            maxArtifactInFlight = Math.max(maxArtifactInFlight, artifactInFlight);
            await artifactGate.promise;
            artifactInFlight -= 1;
            if (artifactId === detail.environment.contentArtifactId) {
                return {
                    status: 200,
                    data: {
                        id: artifactId,
                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                        header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name }),
                        body: encodePlainArtifactStoredContent({ body: JSON.stringify(detail.content) }),
                        headerVersion: detail.environment.contentHeaderVersion,
                        bodyVersion: detail.environment.contentBodyVersion,
                        seq: 1,
                        createdAt: 1,
                        updatedAt: 1,
                        ownerAccountId: 'owner',
                        access: 'owner',
                        publicAudience: 'none',
                        encryptionMode: 'plain',
                    },
                };
            }
            if (artifactId === link.contentArtifactId) {
                return {
                    status: 200,
                    data: {
                        id: artifactId,
                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                        header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'link' }),
                        body: encodePlainArtifactStoredContent({ body: JSON.stringify(detail.targetLinks[0]!.content ?? {}) }),
                        headerVersion: link.contentHeaderVersion,
                        bodyVersion: link.contentBodyVersion,
                        seq: 1,
                        createdAt: 1,
                        updatedAt: 1,
                        ownerAccountId: 'owner',
                        access: 'owner',
                        publicAudience: 'none',
                        encryptionMode: 'plain',
                    },
                };
            }
            throw new Error(`Unexpected GET ${path}`);
        });

        const deps = createDaemonDeploymentActionDeps({
            credentials: { token, encryption: null },
            serverId: detail.environment.serverId,
            serverHttpBaseUrl: 'https://home.test',
            machineId: detail.environment.controllerMachineId,
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
            runtime: { async acquire() { throw new Error('unused'); } },
        });

        const reading = deps.readDeploymentEnvironment({ environmentId: detail.environment.id, context: {} });
        for (let i = 0; i < 12; i++) await Promise.resolve();
        artifactGate.resolve();
        const loaded = await reading;

        expect(loaded.environment.id).toBe(detail.environment.id);
        expect(loaded.targetLinks).toHaveLength(1);
        expect(startedArtifacts.has(detail.environment.contentArtifactId)).toBe(true);
        expect(startedArtifacts.has(link.contentArtifactId)).toBe(true);
        expect(maxArtifactInFlight).toBe(2);
    });

    it('Items 7a & 10 [W2]: ownServerDeploymentExecutor overlaps activeDeploymentId readReceipt with deploymentId readReceipt and reuses admitted.servingReceipt', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const link = {
            ...detail.targetLinks[0]!.targetLink,
            activeDeploymentId: 'dep-serving',
        };
        detail.targetLinks[0] = { ...detail.targetLinks[0]!, targetLink: link };

        const candidate = createDeploymentReceiptDetailV1();
        candidate.deployment = {
            ...candidate.deployment,
            id: 'dep-candidate',
            environmentId: detail.environment.id,
            targetLinkId: link.id,
            actionOperationId: 'op-1',
        };
        candidate.content = {
            ...candidate.content,
            machines: [detail.environment.controllerMachineId],
            buildMachineId: detail.environment.controllerMachineId,
        } as never;

        const serving = createDeploymentReceiptDetailV1();
        serving.deployment = {
            ...serving.deployment,
            id: 'dep-serving',
            environmentId: detail.environment.id,
            targetLinkId: link.id,
            state: 'succeeded',
        };

        // Case A: execute with admitted.environment (no servingReceipt) overlaps readReceipt(dep-candidate) and readReceipt(dep-serving)
        let inFlight = 0;
        let maxInFlight = 0;
        const gate = createDeferred<void>();
        const readIds: string[] = [];

        const executor = createOwnServerDeploymentExecutor({
            serverId: detail.environment.serverId,
            machineId: detail.environment.controllerMachineId,
            credentials: { token: 'test', encryption: null },
            serverHttpBaseUrl: 'https://home.test',
            readEnvironment: async () => detail,
            readReceipt: async ({ deploymentId }) => {
                readIds.push(deploymentId);
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await gate.promise;
                inFlight -= 1;
                if (deploymentId === 'dep-serving') return serving as never;
                return candidate as never;
            },
            writeTransition: async () => { throw new Error('stop after read'); },
            runtime: { async acquire() { throw new Error('stop after read'); } },
        });

        const req = {
            actionId: 'deployments.deploy' as const,
            input: {
                serverId: detail.environment.serverId,
                environmentId: detail.environment.id,
                expectedRevision: detail.environment.revision,
                targetLinkId: link.id,
                expectedTargetLinkRevision: link.revision,
                requestKey: 'req-1',
                contentArtifactId: candidate.deployment.contentArtifactId,
                contentHeaderVersion: candidate.deployment.contentHeaderVersion,
                contentBodyVersion: candidate.deployment.contentBodyVersion,
            },
            receipt: {
                ok: true as const,
                environmentId: detail.environment.id,
                revision: detail.environment.revision,
                deploymentId: 'dep-candidate',
                deploymentRevision: candidate.deployment.revision,
                state: 'queued' as const,
            },
            context: { operationAcceptance: { operationId: 'op-1', actionId: 'deployments.deploy', accept: () => {} } } as never,
        };

        const runA = executor.executeMember({
            request: req,
            admitted: { environment: detail } as never,
            machineId: detail.environment.controllerMachineId,
            installationId: link.members[0]!.installationId,
            phase: 'activate',
            selectedDeploymentId: 'dep-candidate',
        });
        for (let i = 0; i < 6; i++) await Promise.resolve();
        gate.resolve();
        await runA;
        expect(readIds).toEqual(['dep-candidate', 'dep-serving']);
        expect(maxInFlight).toBe(2);

        // Case B: executeMember with admitted.servingReceipt on phase 'observe' does NOT call host.readReceipt at all (0 calls)
        const readReceiptObserve = vi.fn(async () => {
            throw new Error('executeMember must reuse admitted.servingReceipt instead of re-fetching activeDeploymentId');
        });
        const executorB = createOwnServerDeploymentExecutor({
            serverId: detail.environment.serverId,
            machineId: detail.environment.controllerMachineId,
            credentials: { token: 'test', encryption: null },
            serverHttpBaseUrl: 'https://home.test',
            readEnvironment: async () => detail,
            readReceipt: readReceiptObserve as never,
            writeTransition: async () => { throw new Error('stop after read'); },
            runtime: { async acquire() { throw new Error('stop after read'); } },
        });
        await executorB.executeMember({
            request: req,
            admitted: { environment: detail, receipt: candidate as never, servingReceipt: serving as never },
            machineId: detail.environment.controllerMachineId,
            installationId: link.members[0]!.installationId,
            phase: 'observe',
            selectedDeploymentId: 'dep-serving',
        });
        expect(readReceiptObserve).not.toHaveBeenCalled();
    });

    it('B5.3: createDaemonDeploymentActionDeps reuses host.readMachine (0 ApiClient.create) or a single ApiClient across telemetry machine reads', async () => {
        const { ApiClient } = await import('@/api/api');
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null };
        const createSpy = vi.spyOn(ApiClient, 'create');
        const getRequesterSpy = vi.spyOn(ApiClient, 'getRequesterMachine').mockResolvedValue(null);

        const detail = createDeploymentEnvironmentDetailV1();
        detail.environment.telemetryMachineId = 'collector-machine';
        const envArtifact = makeArtifact(
            detail.environment.contentArtifactId,
            DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
            detail.content.name,
            detail.content,
            detail.environment.contentHeaderVersion,
            detail.environment.contentBodyVersion,
        );
        const link = detail.targetLinks[0]!;
        const linkArtifact = makeArtifact(
            link.targetLink.contentArtifactId,
            DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
            detail.content.name,
            link.content,
            link.targetLink.contentHeaderVersion,
            link.targetLink.contentBodyVersion,
        );
        const domainArtifactId = 'domain-telemetry-artifact';
        const domainBody = { hostname: 'telemetry.example.com', target: { kind: 'telemetry' } };

        vi.spyOn(axios, 'request').mockResolvedValue({
            status: 200,
            data: { ok: true, environment: detail.environment, secretScope: detail.secretScope, targetLinks: [link.targetLink] },
        });
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path.startsWith('/v1/deployments/environments/')) {
                return { status: 200, data: { ok: true, environment: detail.environment, targetLinks: [link.targetLink] } };
            }
            if (path === `/v1/artifacts/${encodeURIComponent(detail.environment.contentArtifactId)}`) {
                return { status: 200, data: {
                    id: envArtifact.artifactId,
                    header: encodePlainArtifactStoredContent(envArtifact.header),
                    body: encodePlainArtifactStoredContent({ body: envArtifact.body }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
                    ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
                } };
            }
            if (path === `/v1/artifacts/${encodeURIComponent(link.targetLink.contentArtifactId)}`) {
                return { status: 200, data: {
                    id: linkArtifact.artifactId,
                    header: encodePlainArtifactStoredContent(linkArtifact.header),
                    body: encodePlainArtifactStoredContent({ body: linkArtifact.body }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
                    ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
                } };
            }
            if (path === `/v1/artifacts/${encodeURIComponent(domainArtifactId)}`) {
                return { status: 200, data: {
                    id: domainArtifactId,
                    header: encodePlainArtifactStoredContent({ kind: 'deployment-domain.v1', title: 'Telemetry' }),
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify(domainBody) }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
                    ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
                } };
            }
            if (path === '/v1/account/encryption/currentness') {
                return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
            }
            if (path === '/v1/account/encryption') {
                return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
            }
            if (path.startsWith('/v1/machines/')) {
                return { status: 404, data: {} };
            }
            throw new Error(`Unexpected GET ${path}`);
        });

        // Case A: When host.readMachine is supplied, 0 ApiClient.create calls happen
        const readMachine = vi.fn(async () => null);
        const depsWithReadMachine = createDaemonDeploymentActionDeps({
            credentials,
            serverId: detail.environment.serverId,
            serverHttpBaseUrl: 'https://home.test',
            machineId: detail.environment.controllerMachineId,
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const),
            runtime: { async acquire() { throw new Error('unused'); } },
            readMachine,
        } as never);
        const domainInput = {
            serverId: detail.environment.serverId,
            environmentId: detail.environment.id,
            expectedRevision: detail.environment.revision,
            domainId: 'dom-telemetry',
            requestKey: 'req-dom-telemetry',
            targetLinkId: link.targetLink.id,
            expectedTargetLinkRevision: link.targetLink.revision,
            contentArtifactId: domainArtifactId,
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
        };
        await depsWithReadMachine.prepareHostReviewedChildren({ actionId: 'deployments.domains.add', input: domainInput, context: {} });
        expect(readMachine).toHaveBeenCalledWith('collector-machine', { signal: undefined });
        expect(createSpy, 'host.readMachine eliminates ephemeral ApiClient.create').toHaveBeenCalledTimes(0);

        // Case B: Without host.readMachine, repeated telemetry machine reads reuse ONE ApiClient.create (1 instead of 2)
        const depsWithoutReadMachine = createDaemonDeploymentActionDeps({
            credentials,
            serverId: detail.environment.serverId,
            serverHttpBaseUrl: 'https://home.test',
            machineId: detail.environment.controllerMachineId,
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const),
            runtime: { async acquire() { throw new Error('unused'); } },
        });
        await depsWithoutReadMachine.prepareHostReviewedChildren({ actionId: 'deployments.domains.add', input: domainInput, context: {} });
        await depsWithoutReadMachine.prepareHostReviewedChildren({ actionId: 'deployments.domains.add', input: domainInput, context: {} });
        expect(createSpy, 'repeated own-Account telemetry reads reuse one ApiClient instance').toHaveBeenCalledTimes(1);
        expect(getRequesterSpy).toHaveBeenCalledTimes(0);
    });

    it('Item 2 [O-DEPLOY]: pending platform receipt wakes coalesce before reads and reuse admitted target context without re-reading environment or acquiring registry leases', async () => {
        const { createStablePluginEventsBroker } = await import('@/plugins/runtime/invocation/services/events');
        const { readOrCreateInstallationIdentitySync } = await import('@/daemon/identity/store');
        const { normalizePluginManifestV2 } = await import('@/plugins/manifest/normalize');
        const { projectLoadedPluginContributes } = await import('@/plugins/projection/registry/fullProjection');
        const { createResolvedContributionRegistry } = await import('@/plugins/projection/registry/createResolvedContributionRegistry');
        const vercel = await import('../../../../packages/plugins/deploy-vercel/src/index');

        const installation = readOrCreateInstallationIdentitySync();
        const normalizedVercel = normalizePluginManifestV2(vercel.manifest);
        const projectedRegistry = createResolvedContributionRegistry(
            projectLoadedPluginContributes({
                loadResult: {
                    loadedPlugins: [{
                        pluginId: normalizedVercel.id,
                        sourceSpec: { kind: 'bundled', locator: '/virtual/deploy-vercel' },
                        pluginRootPath: '/virtual/deploy-vercel',
                        manifestPath: '/virtual/deploy-vercel/plugin.json',
                        manifest: normalizedVercel,
                    }],
                    diagnosticsByPluginId: {},
                },
                provenance: 'external',
            } as never),
        );

        const detail = createDeploymentEnvironmentDetailV1();
        detail.environment = { ...detail.environment, owner: { kind: 'account', accountId: 'owner' }, controllerMachineId: 'machine-a' };
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const pluginId = normalizedVercel.id;
        const link = {
            ...detail.targetLinks[0]!.targetLink,
            environmentId: detail.environment.id,
            targetKind: 'vercel',
            createdByAccountId: 'owner',
            source: { kind: 'plugin' as const, contribution: { pluginId, localId: 'runtime' } },
        };
        const providerContent = DeploymentTargetLinkProviderContentV1Schema.parse({
            credentialPrincipal: {
                kind: 'account',
                accountId: 'owner',
                purpose: {
                    consumer: { pluginId, localId: 'targets-inspect-v1' },
                    purpose: 'deploy.manage',
                },
                target: {
                    kind: 'account',
                    account: {
                        service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' },
                        accountId: 'provider-account',
                    },
                },
            },
            providerIdentity: {
                providerAccountId: 'provider-account',
                providerResourceId: 'prj_1',
                providerEnvironment: 'production',
            },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            sourceMethod: 'gitIntegration',
        });
        const targetLinkRow = { targetLink: link, content: providerContent };
        const baseReceipt = createDeploymentReceiptDetailV1();
        let currentReceipt: typeof baseReceipt = {
            ...baseReceipt,
            deployment: {
                ...baseReceipt.deployment,
                environmentId: detail.environment.id,
                targetLinkId: link.id,
                requestedByAccountId: 'owner',
                state: 'queued',
                revision: 1,
                operation: 'deploy',
                requestKey: 'req-pending-observe',
                actionOperationId: 'op-pending-observe',
                acceptedExecution: {
                    v: 1,
                    controller: { machineId: 'machine-a', installationId: installation.installationId },
                },
            },
            content: {
                machines: [],
                images: [],
                machineResults: [],
                steps: [],
                sourceIntent: { kind: 'repository', projectSourceId: detail.environment.projectSourceId, sourceRevision: 1, sha: 'a'.repeat(40) },
                sourceMethod: 'gitIntegration',
                platform: {
                    targetLinkRevision: link.revision,
                    credentialPrincipal: providerContent.credentialPrincipal,
                    providerIdentity: providerContent.providerIdentity,
                    providerEnvironment: providerContent.providerEnvironment,
                    observation: { v: 1, state: 'queued', observedAtMs: 1 },
                },
            } as never,
        };

        const events = createStablePluginEventsBroker();
        let readReceiptCalls = 0;
        let readEnvironmentCalls = 0;
        let leaseAcquisitions = 0;
        let observeInvocations = 0;
        let readReceiptGate = createDeferred<void>();
        let gateReceiptReads = false;

        const target = createContributedDeploymentTargetForHost({
            credentials: { token, encryption: null },
            serverId: detail.environment.serverId,
            machineId: 'machine-a',
            serverHttpBaseUrl: 'https://home.test',
            readEnvironment: async () => {
                readEnvironmentCalls += 1;
                return { ...detail, environment: { ...detail.environment, controllerMachineId: 'machine-a' }, targetLinks: [targetLinkRow] };
            },
            readEnvironmentMetadata: async () => ({
                ok: true,
                environment: { ...detail.environment, controllerMachineId: 'machine-a' },
                targetLinks: [link],
            }),
            readTargetLink: async () => targetLinkRow,
            readReceipt: async () => {
                readReceiptCalls += 1;
                if (gateReceiptReads) await readReceiptGate.promise;
                return currentReceipt;
            },
            readPreparedDeploymentContent: async () => ({ ok: true, content: currentReceipt.content }),
            assertCurrent: async () => {},
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
            createCandidate: async () => ({ contentArtifactId: 'cand', contentHeaderVersion: 1, contentBodyVersion: 1 }),
            writeTransition: async req => {
                const nextRev = req.expectedRevision + 1;
                currentReceipt = {
                    ...currentReceipt,
                    deployment: { ...currentReceipt.deployment, state: req.state, revision: nextRev },
                    content: req.content as never,
                };
                return {
                    ok: true as const,
                    environmentId: req.environmentId,
                    revision: detail.environment.revision,
                    deploymentId: req.deploymentId,
                    deploymentRevision: nextRev,
                    state: req.state,
                };
            },
            acquirePluginRuntimeRegistryLease: (async () => {
                leaseAcquisitions += 1;
                return {
                    registry: {
                        stableEventsBroker: events,
                        contributes: projectedRegistry,
                    },
                    release: async () => {},
                };
            }) as never,
        });

        const context = {
            operationAcceptance: { operationId: 'op-pending-observe', actionId: 'deployments.deploy', accept() {} },
            hostReviewedChild: {
                invoke: async ({ role }: { role: string }) => {
                    if (role === 'deploy') {
                        return {
                            ok: true as const,
                            result: { v: 1, state: 'running', providerDeploymentId: 'dpl_1', observedAtMs: 10 },
                        };
                    }
                    observeInvocations += 1;
                    return {
                        ok: true as const,
                        result: { v: 1, state: 'running', providerDeploymentId: 'dpl_1', observedAtMs: 20 + observeInvocations },
                    };
                },
            },
        } as never;

        const executed = await target.execute({
            actionId: 'deployments.deploy',
            input: {
                serverId: detail.environment.serverId,
                environmentId: detail.environment.id,
                expectedRevision: detail.environment.revision,
                targetLinkId: link.id,
                expectedTargetLinkRevision: link.revision,
                requestKey: 'req-pending-observe',
            },
            receipt: { deploymentId: baseReceipt.deployment.id, state: 'queued', revision: 1 },
            context,
        } as never, {
            environment: { ...detail.environment, controllerMachineId: 'machine-a' },
            link,
        });

        expect(executed).toMatchObject({ pendingPlatformReceipt: expect.any(Object) });
        const pending = executed as { observePending?: (ctx: unknown) => Promise<unknown> };
        expect(typeof pending.observePending, 'execute must return an admitted observePending closure').toBe('function');

        // Reset counters after initial deploy
        readReceiptCalls = 0;
        readEnvironmentCalls = 0;
        leaseAcquisitions = 0;
        observeInvocations = 0;
        gateReceiptReads = true;
        readReceiptGate = createDeferred<void>();

        // Two overlapping wakes must coalesce BEFORE readReceipt, with 0 readEnvironment and 0 registry lease acquisitions
        const wake1 = pending.observePending!(context);
        const wake2 = pending.observePending!(context);
        await Promise.resolve();
        readReceiptGate.resolve();
        const [r1, r2] = await Promise.all([wake1, wake2]);

        expect(r1).toMatchObject({ ok: true });
        expect(r2).toEqual(r1);
        expect(readReceiptCalls, 'overlapping wakes must coalesce before readReceipt').toBe(1);
        expect(observeInvocations, 'overlapping wakes must coalesce to one provider observation').toBe(1);
        expect(readEnvironmentCalls, 'admitted pending wake must not re-read environment').toBe(0);
        expect(leaseAcquisitions, 'admitted pending wake must not re-acquire plugin registry lease').toBe(0);
    });

    it('FLOW-DEPLOY-1215 F3a: prepareForkPreviewCreateForHost overlaps post-deploy readEnvironment and deployments.domains.list concurrently', async () => {
        const createdEnv = createDeploymentEnvironmentDetailV1();
        createdEnv.environment.id = 'fork-env-1';
        createdEnv.environment.protection = 'nonProduction';
        createdEnv.environment.purpose = 'preview';
        createdEnv.environment.runtimeTargetLinkId = createdEnv.targetLinks[0]!.targetLink.id;
        const sha = 'a'.repeat(40);
        const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'happier/app' };
        const provenance = {
            v: 1 as const,
            templateEnvironmentId: 'template-env-1',
            runtimeTargetLinkId: createdEnv.environment.runtimeTargetLinkId!,
            repository,
            headRepository: { ...repository, repository: 'contributor/app' },
            pullRequestId: '17',
            pullRequestNumber: 17,
            author: { id: 'contributor', login: 'contributor' },
        };
        const enrollment = {
            automationId: 'automation-1',
            triggerId: 'pr-preview',
            triggerRevision: 7,
            sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631',
        };
        const prepared = DeploymentEnvironmentCreateInputV1Schema.parse({
            serverId: createdEnv.environment.serverId,
            projectSourceId: createdEnv.environment.projectSourceId,
            requestKey: 'fork-create-domain',
            protection: 'nonProduction',
            purpose: 'preview',
            deployerMode: 'managers',
            controllerMachineId: 'machine-a',
            buildMachineId: 'machine-a',
            contentArtifactId: 'artifact-fork-1',
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
            preview: {
                templateEnvironmentId: 'template-env-1',
                expectedTemplateRevision: 1,
                runtimeTargetLinkId: createdEnv.environment.runtimeTargetLinkId!,
                pullRequestId: '17',
            },
            firstTargetLink: {
                contentArtifactId: 'link-art-1',
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                machines: [{ machineId: 'machine-a', installationId: 'install-a' }],
            },
        });
        const content = DeploymentEnvironmentContentV1Schema.parse({
            ...createdEnv.content,
            previewTemplate: undefined,
            bindings: [],
            definition: { kind: 'repository', ref: sha, compose: { path: 'compose.yaml', profiles: [], services: [] } },
            previewProvenance: provenance,
            previewSourceEnrollment: enrollment,
        });

        let inFlight = 0;
        let maxInFlight = 0;
        const envGate = createDeferred<void>();
        const domainsGate = createDeferred<void>();
        let envStarted = false;
        let domainsStarted = false;
        const releaseIfBothStarted = () => {
            if (envStarted && domainsStarted) {
                envGate.resolve();
                domainsGate.resolve();
            }
        };

        const plan = await prepareForkPreviewCreateForHost({
            prepared,
            content,
            context: { surface: 'cli', authority: 'present_user' },
            domain: {
                domainId: createdEnv.environment.id,
                url: 'https://pr-17.preview.test/',
                content: {
                    v: 1,
                    host: 'pr-17.preview.test',
                    service: 'web',
                    containerPort: 3000,
                    tls: { mode: 'automatic' },
                } as never,
            },
            checkCurrentBeforeReview: false,
        }, {
            storage: async (actionId, _input) => {
                if (actionId === 'deployments.environments.list') {
                    return { ok: true, items: [], nextCursor: null, coverage: 'complete' };
                }
                if (actionId === 'deployments.environments.create') {
                    return {
                        ok: true,
                        environmentId: createdEnv.environment.id,
                        revision: createdEnv.environment.revision,
                        runtimeTargetLinkId: createdEnv.environment.runtimeTargetLinkId,
                    };
                }
                if (actionId === 'deployments.domains.list') {
                    domainsStarted = true;
                    inFlight += 1;
                    maxInFlight = Math.max(maxInFlight, inFlight);
                    releaseIfBothStarted();
                    await Promise.race([domainsGate.promise, new Promise(resolve => setTimeout(resolve, 30))]);
                    inFlight -= 1;
                    return {
                        ok: true,
                        environmentId: createdEnv.environment.id,
                        revision: createdEnv.environment.revision,
                        domains: [],
                        nextCursor: null,
                    };
                }
                throw new Error(`Unexpected storage action ${actionId}`);
            },
            readEnvironment: async () => {
                envStarted = true;
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                releaseIfBothStarted();
                await Promise.race([envGate.promise, new Promise(resolve => setTimeout(resolve, 30))]);
                inFlight -= 1;
                return {
                    environment: createdEnv.environment,
                    content: createdEnv.content,
                    targetLinks: createdEnv.targetLinks.map(row => row.targetLink),
                };
            },
            readCurrentPullRequest: async () => ({
                enrollment,
                current: {
                    id: '17',
                    number: 17,
                    action: 'synchronize',
                    headSha: sha,
                    baseRepository: repository,
                    headRepository: provenance.headRepository,
                    author: { ...provenance.author, kind: 'human' as const },
                },
            }),
        });

        const domainAddCalls: unknown[] = [];
        const baseAdmittedContext = { surface: 'cli' as const, authority: 'present_user' as const };
        const hostReviewedChild = createHostReviewedChildPortV1({
            actionId: 'deployments.environments.create',
            input: prepared,
            context: baseAdmittedContext,
            plan,
            reviewAdmitted: true,
            execute: async (input, _ctx, actionId) => {
                if (actionId === 'deployments.deploy') {
                    return {
                        ok: true,
                        result: {
                            ok: true,
                            environmentId: createdEnv.environment.id,
                            revision: createdEnv.environment.revision,
                            deploymentId: 'dep-fork-1',
                            deploymentRevision: 2,
                            state: 'succeeded',
                        },
                    };
                }
                domainAddCalls.push(input);
                return {
                    ok: true,
                    result: {
                        ok: true,
                        environmentId: createdEnv.environment.id,
                        revision: createdEnv.environment.revision + 1,
                        domain: {
                            v: 1,
                            id: createdEnv.environment.id,
                            environmentId: createdEnv.environment.id,
                            targetLinkId: createdEnv.environment.runtimeTargetLinkId,
                            revision: 1,
                            state: 'active',
                            contentArtifactId: 'domain-art-1',
                            contentHeaderVersion: 1,
                            contentBodyVersion: 1,
                            createdByAccountId: 'owner',
                            createdAtMs: 1,
                            updatedAtMs: 1,
                        },
                    },
                };
            },
        });
        const result = await plan.executeAdmittedAction!({
            context: { ...baseAdmittedContext, hostReviewedChild },
            actionId: 'deployments.environments.create',
            input: prepared,
            execute: async () => ({ ok: false, errorCode: 'unexpected', error: 'unexpected' }),
        });

        expect(result).toMatchObject({ ok: true, result: { environmentId: createdEnv.environment.id, revision: createdEnv.environment.revision + 1 } });
        expect(domainAddCalls).toHaveLength(1);
        expect(maxInFlight, 'post-deploy readEnvironment and deployments.domains.list must overlap concurrently').toBe(2);
    });

    it('FLOW-DEPLOY-1215 F3b: preparePublishEntry overlaps readProjectSource and readPinnedTemplate concurrently while preserving source_changed precedence', async () => {
        const identity = await readOrCreateInstallationIdentity();
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null };
        const scopeKey = runWithServerHttpBaseUrl('https://home.test', () => resolveAccountSettingsScopeKey(credentials));
        const operation = createInvocationSavedSecretOperationContextV1({
            credentials,
            serverHttpBaseUrl: 'https://home.test',
            snapshot: {
                source: 'network',
                settings: accountSettingsParse({ deploymentDefaultsV1: { retainPreviousDeployments: 3 } }),
                settingsVersion: 1,
                loadedAtMs: 1,
                scopeKey,
                settingsSecretsReadKeys: [],
            },
            isCurrent: async () => true,
        });
        const descriptor = DeploymentTemplateV1Schema.parse({
            schemaVersion: 1,
            title: 'App',
            compose: { document: 'services:\n  web:\n    image: nginx:1\n', profiles: [], services: ['web'] },
            variables: [],
            generatedSecrets: [],
            domains: [],
            volumes: [],
            firstRunSetup: true,
        });
        const source: RegistrySourceDescriptorV1 = {
            id: 'apps',
            title: 'Apps',
            format: 'happier-catalog',
            kinds: ['app'],
            url: 'https://apps.test/catalog.json',
            enabled: true,
            addedAt: 1,
            origin: { kind: 'user' },
            removable: true,
        };
        const catalog = { schemaVersion: 1, apps: [{ itemId: 'app', app: descriptor }] };
        const registry = createRegistryHostV1({
            host: 'node',
            readSources: async () => [source],
            http: {
                getJson: async () => ({ ok: true, value: catalog, fetchedAt: 1 }),
                getText: async () => { throw new Error('No text fetch'); },
                getBytes: async () => { throw new Error('No binary fetch'); },
            },
        });
        const selected = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(
            await registry.execute('registries.items.read', { sourceId: source.id, kind: 'app', itemId: 'app' }),
        ).item;
        if (selected.payload.kind !== 'app') throw new Error('Expected App');
        const { origin: _origin, removable: _removable, ...sourceRow } = source;

        let inFlight = 0;
        let maxInFlight = 0;
        let sourceStarted = false;
        let templateStarted = false;
        const gate = createDeferred<void>();
        const releaseIfBothStarted = () => {
            if (sourceStarted && templateStarted) gate.resolve();
        };

        vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(catalog));
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            if (String(url).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
            if (String(url).endsWith('/v1/account/entity-rows/prompt-library')) {
                templateStarted = true;
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                releaseIfBothStarted();
                await Promise.race([gate.promise, new Promise(resolve => setTimeout(resolve, 30))]);
                inFlight -= 1;
                return {
                    status: 200,
                    data: PromptLibraryRowsListResponseV1Schema.parse({
                        status: 'listed',
                        rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
                            key,
                            revision: 1,
                            content: key === 'registry-sources'
                                ? { t: 'plain', v: { key, value: { v: 2, sources: [sourceRow], disabledSourceIds: [] } } }
                                : null,
                        })),
                    }),
                };
            }
            throw new Error(`Unexpected GET ${String(url)}`);
        });
        vi.spyOn(axios, 'request').mockImplementation(async request => {
            if (request.url?.includes('/v1/projects/sources/project')) {
                sourceStarted = true;
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                releaseIfBothStarted();
                await Promise.race([gate.promise, new Promise(resolve => setTimeout(resolve, 30))]);
                inFlight -= 1;
                return {
                    status: 200,
                    data: {
                        ok: true,
                        canManage: true,
                        source: {
                            id: 'project',
                            revision: 2,
                            name: 'Project',
                            owner: { kind: 'account', accountId: 'owner' },
                            audience: [],
                            createdByAccountId: 'owner',
                        },
                    },
                };
            }
            throw new Error(`Unexpected request ${String(request.url)}`);
        });

        const templates = createDeploymentTemplateInstantiationForHost({
            credentials,
            serverId: 'home',
            machineId: 'target',
            readInstallation: async () => identity.installationId,
            serverHttpBaseUrl: 'https://home.test',
            savedSecretOperationContext: operation,
            assertCurrent: async () => {},
            headers: async () => ({ Authorization: `Bearer ${token}` }),
            storage: async () => { throw new Error('Preview cannot write'); },
            createContent: async () => { throw new Error('Preview cannot write content'); },
            readEnvironment: async () => { throw new Error('No Environment'); },
            readCreationDefaultInputs: async () => ({
                accountDefaults: undefined,
                projectDefaults: undefined,
            }),
        });

        const templateRef = {
            sourceId: source.id,
            itemId: 'app',
            version: selected.summary.version!,
            ref: selected.payload.ref,
        };
        const prepared = await templates.preparePublishEntry(DeploymentPublishPrepareInputV1Schema.parse({
            serverId: 'home',
            machineId: 'target',
            installationId: identity.installationId,
            projectSourceId: 'project',
            sourceRevision: 2,
            templateRef,
        }), { runtimeAccountId: 'owner' });

        expect(prepared).toMatchObject({ kind: 'prepared' });
        expect(maxInFlight, 'preparePublishEntry must overlap readProjectSource and readPinnedTemplate concurrently').toBe(2);

        // Validation precedence preserved: source_changed still wins over template_changed.
        const staleSourceAndTemplate = await templates.preparePublishEntry(DeploymentPublishPrepareInputV1Schema.parse({
            serverId: 'home',
            machineId: 'target',
            installationId: identity.installationId,
            projectSourceId: 'project',
            sourceRevision: 99,
            templateRef: { ...templateRef, ref: { kind: 'content', digest: `sha256:${'b'.repeat(64)}` } },
        }), { runtimeAccountId: 'owner' });
        expect(staleSourceAndTemplate).toMatchObject({ ok: false, errorCode: 'source_changed' });
    });
});
