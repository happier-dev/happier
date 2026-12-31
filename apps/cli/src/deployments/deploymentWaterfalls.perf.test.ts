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
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { DeploymentContentV1Schema, DeploymentEnvironmentContentV1Schema, type DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';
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
import { createDaemonDeploymentChildExecutor } from './deploymentChild';
import { readDeploymentSourceIntentForHost } from './readDeploymentSourceIntentForHost';
import { createDaemonHostResourceRead } from '@/rpc/handlers/daemonHostResourceRead';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { HealthCheckDefinitionV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { finiteHealthCheckResult } from './healthChecks/finiteHealthCheckResult';
import { createPlainProjectAccountRefRow, mockProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { withTempDir } from '@/testkit/fs/tempDir';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validatePendingDeploymentInputForHost } from './pendingDeploy';
import { projectContributedActionFailure } from '@/plugins/runtime/invocation/actions/contributedActionFailure';
import { projectActionActivationFailure } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { requireLiveDeploymentEnvironmentForHost } from './readEnvironmentForHost';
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
                context: { authority: 'present_user' },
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
                environment: requireLiveDeploymentEnvironmentForHost(template.environment),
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

        // Case C: bound to a requester, this computer reads its own record with its own sign-in, not the requester's
        createSpy.mockClear();
        detail.environment.telemetryMachineId = detail.environment.controllerMachineId;
        const installedCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'installed' })).toString('base64url')}.signature`, encryption: null };
        const depsForRequester = createDaemonDeploymentActionDeps({
            credentials, installedCredentials,
            serverId: detail.environment.serverId,
            serverHttpBaseUrl: 'https://home.test',
            machineId: detail.environment.controllerMachineId,
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const),
            runtime: { async acquire() { throw new Error('unused'); } },
        });
        await depsForRequester.prepareHostReviewedChildren({ actionId: 'deployments.domains.add', input: domainInput, context: {} });
        expect(createSpy.mock.calls).toEqual([[installedCredentials]]);
        expect(getRequesterSpy).toHaveBeenCalledTimes(0);
    });

    it.each(['deploy', 'rollback', 'promote'] as const)('settles a pending platform %s without a failure watch and coalesces overlapping reads', async operation => {
        const actionId = operation === 'deploy' ? 'deployments.deploy'
            : operation === 'rollback' ? 'deployments.rollback' : 'deployments.promote';
        const { waitForPlatformDeploymentReceiptForHost } = await import('./pendingDeploy');
        const { createStablePluginEventsBroker } = await import('@/plugins/runtime/invocation/services/events');
        const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
        const { normalizePluginManifestV2 } = await import('@/plugins/manifest/normalize');
        const { projectLoadedPluginContributes } = await import('@/plugins/projection/registry/fullProjection');
        const { createResolvedContributionRegistry } = await import('@/plugins/projection/registry/createResolvedContributionRegistry');
        const vercel = await import('../../../../packages/plugins/deploy-vercel/src/index');

        const installation = await readOrCreateInstallationIdentity();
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
        const initialReceipt = {
            ...baseReceipt,
            deployment: {
                ...baseReceipt.deployment,
                environmentId: detail.environment.id,
                targetLinkId: link.id,
                requestedByAccountId: 'owner',
                state: 'queued',
                revision: 1,
                operation,
                ...(operation === 'rollback' ? { rollbackOfDeploymentId: 'prior-deployment' } : {}),
                ...(operation === 'promote' ? { promotedFromDeploymentId: 'prior-deployment' } : {}),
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
            },
        } satisfies DeploymentReceiptDetailV1;
        let currentReceipt: DeploymentReceiptDetailV1 = initialReceipt;

        const priorReceipt = {
            ...initialReceipt,
            deployment: { ...initialReceipt.deployment, id: 'prior-deployment', state: 'succeeded' as const },
            content: { ...initialReceipt.content, platform: { ...initialReceipt.content.platform,
                observation: { v: 1 as const, state: 'succeeded' as const, providerDeploymentId: 'dpl_prior', observedAtMs: 1 } } },
        };
        const events = createStablePluginEventsBroker();
        let rolloutInvocations = 0;
        let terminalWrites = 0;
        let providerReady = false;
        let observerRefusal: Awaited<ReturnType<typeof projectContributedActionFailure>> | undefined;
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
            readReceipt: async ({ deploymentId }) => {
                if (deploymentId === priorReceipt.deployment.id) return priorReceipt;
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
                if (req.state === 'succeeded') terminalWrites++;
                currentReceipt = {
                    ...currentReceipt,
                    deployment: { ...currentReceipt.deployment, state: req.state, revision: nextRev,
                        ...(req.state === 'succeeded' ? { settledAtMs: 30 } : {}) },
                    content: DeploymentContentV1Schema.parse(req.content),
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
            operationAcceptance: { operationId: 'op-pending-observe', actionId, accept() {} },
            hostReviewedChild: {
                invoke: async ({ role }: { role: string }) => {
                    if (role === operation) {
                        rolloutInvocations++;
                        return {
                            ok: true as const,
                            result: { v: 1, state: 'running', providerDeploymentId: 'dpl_1', observedAtMs: 10 },
                        };
                    }
                    observeInvocations += 1;
                    if (observerRefusal) return observerRefusal;
                    return {
                        ok: true as const,
                        result: { v: 1, state: providerReady ? 'succeeded' : 'running', providerDeploymentId: 'dpl_1', observedAtMs: 20 + observeInvocations },
                    };
                },
            },
        } as never;

        const executed = await target.execute({
            actionId,
            input: {
                serverId: detail.environment.serverId,
                environmentId: detail.environment.id,
                expectedRevision: detail.environment.revision,
                targetLinkId: link.id,
                expectedTargetLinkRevision: link.revision,
                requestKey: 'req-pending-observe',
                ...(operation === 'rollback' ? { deploymentId: priorReceipt.deployment.id } : {}),
                ...(operation === 'promote' ? { sourceEnvironmentId: detail.environment.id, sourceDeploymentId: priorReceipt.deployment.id } : {}),
            },
            receipt: { deploymentId: baseReceipt.deployment.id, state: 'queued', revision: 1 },
            context,
        } as never, {
            environment: { ...detail.environment, controllerMachineId: 'machine-a' },
            link,
        });

        expect(executed).toMatchObject({ pendingPlatformReceipt: { state: 'running' } });
        if (!('pendingPlatformReceipt' in executed) || !executed.pendingPlatformReceipt) throw new Error('Expected the admitted waiter');
        const pending = executed;

        // Reset counters after initial deploy
        readReceiptCalls = 0;
        readEnvironmentCalls = 0;
        leaseAcquisitions = 0;
        observeInvocations = 0;
        gateReceiptReads = true;
        readReceiptGate = createDeferred<void>();

        // Two overlapping wakes must coalesce BEFORE readReceipt, with 0 readEnvironment and 0 registry lease acquisitions
        const wake1 = pending.observePending(context);
        const wake2 = pending.observePending(context);
        await Promise.resolve();
        readReceiptGate.resolve();
        const [r1, r2] = await Promise.all([wake1, wake2]);

        expect(r1).toMatchObject({ ok: true });
        expect(r2).toEqual(r1);
        expect(readReceiptCalls, 'overlapping wakes must coalesce before readReceipt').toBe(1);
        expect(observeInvocations, 'overlapping wakes must coalesce to one provider observation').toBe(1);
        expect(readEnvironmentCalls, 'admitted pending wake must not re-read environment').toBe(0);
        expect(leaseAcquisitions, 'admitted pending wake must not re-acquire plugin registry lease').toBe(0);

        const follow = () => waitForPlatformDeploymentReceiptForHost({
            serverId: detail.environment.serverId, initial: pending.pendingPlatformReceipt,
            events: pending.events, statusIntervalMs: pending.statusIntervalMs, context,
        }, {
            readReceipt: async () => currentReceipt.deployment,
            readEnvironmentRevision: async () => detail.environment.revision,
            observeReceipt: () => pending.observePending(context),
        });
        // The platform took the release, then its plugin no longer loads: the wait ends and the receipt says so.
        const running = currentReceipt;
        observerRefusal = projectContributedActionFailure(projectActionActivationFailure({
            code: 'plugin_daemon_module_load_failed', message: 'plugin_daemon_module_load_failed',
            details: { cause: { code: 'SyntaxError', phase: 'evaluate', retryable: false } },
        }));
        await expect(follow()).resolves.toMatchObject({ state: 'outcome_unknown', deploymentId: running.deployment.id });
        expect(currentReceipt).toMatchObject({ deployment: { state: 'outcome_unknown' }, content: {
            failure: { code: 'plugin_daemon_module_load_failed', phase: 'observe', failureCause: { phase: 'plugin.activation' } },
            platform: { observation: { providerDeploymentId: 'dpl_1' } } } });

        // A later look with a working plugin still records the platform's answer on the same receipt.
        observerRefusal = undefined;
        providerReady = true;
        await expect(pending.observePending(context)).resolves.toMatchObject({ ok: true, result: { state: 'succeeded' } });
        currentReceipt = running;
        terminalWrites = 0;

        await expect(follow()).resolves.toMatchObject({ state: 'succeeded', deploymentId: currentReceipt.deployment.id });
        expect(rolloutInvocations).toBe(1);
        expect(terminalWrites).toBe(1);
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
            triggerId: AutomationTriggerIdSchema.parse('pr-preview'),
            triggerRevision: 7,
            sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'),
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
                    environment: requireLiveDeploymentEnvironmentForHost(createdEnv.environment),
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
        // Only reads that run one after the other ever wait this out: loading the template code the first time takes a few hundred ms.
        const sequentialReads = setTimeout(() => gate.resolve(), 3_000);
        const releaseIfBothStarted = () => {
            if (!sourceStarted || !templateStarted) return;
            clearTimeout(sequentialReads);
            gate.resolve();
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
                await gate.promise;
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
                await gate.promise;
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

    it('F01: deployments.health.edge pushes already-read pages and readCurrentHealth lists domains instead of N gets', async () => {
        const mounted = await createAdmittedPluginRuntimeFixture({
            controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.scm.backend.git'] },
        });
        const signal = new AbortController();
        let watch: Awaited<ReturnType<ReturnType<typeof createDaemonHostResourceRead>['observeAdmitted']>> | undefined;
        try {
            const observer = { machineId: 'machine-a', installationId: 'installation-a' };
            const environment = createDeploymentEnvironmentHeaderV1({
                ingress: { kind: 'edgeCaddy', edgeMachineId: 'machine-edge' },
            });
            const targetLink = createDeploymentTargetLinkHeaderV1({
                machines: ['machine-runtime'],
                members: [{ machineId: 'machine-runtime', installationId: 'installation-runtime', state: 'active' }],
            });
            const domains = ['domain-1', 'domain-2', 'domain-3'].map(id => DeploymentDomainHeaderV1Schema.parse({
                v: 1, id, environmentId: environment.id, targetLinkId: targetLink.id, revision: 1, state: 'active',
                contentArtifactId: `artifact-${id}`, contentHeaderVersion: 1, contentBodyVersion: 1,
                createdByAccountId: 'account-owner', createdAtMs: 1000, updatedAtMs: 1000,
            }));
            const check = HealthCheckDefinitionV1Schema.parse({
                checkId: 'http',
                kind: { pluginId: 'happier.machine.services', localId: 'http' },
                binding: { kind: 'environmentHealth', domainId: domains[0]!.id, targetLinkId: targetLink.id },
                config: {}, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1,
            });
            const proof = mounted.registry.currentDomainEdgeObservation;
            if (!proof) throw new Error('Expected currentDomainEdgeObservation');
            const publish = (status: 'up' | 'down', observedAt: number) => proof.publish({
                sourceInstanceId: 'saved', checkId: check.checkId, kind: 'http',
                caller: { pluginId: 'happier.machine.services', machineId: observer.machineId, materializationId: 'installed' },
                occurrenceId: 'occurrence', check, environment, targetLink, domain: domains[0]!, observer,
                result: finiteHealthCheckResult({ observer, vantage: 'outside' }, 'http', observedAt, observedAt - 5, status),
            });
            publish('up', 1000);

            const homePaths: string[] = [];
            vi.spyOn(axios, 'request').mockImplementation(async request => {
                const path = new URL(String(request.url)).pathname;
                homePaths.push(path);
                if (path === `/v1/deployments/environments/${environment.id}`) {
                    return { status: 200, data: { ok: true, environment, targetLinks: [targetLink] } };
                }
                if (path === `/v1/deployments/environments/${environment.id}/domains`) {
                    return { status: 200, data: { ok: true, environmentId: environment.id, revision: environment.revision, domains, nextCursor: null } };
                }
                const single = domains.find(d => path === `/v1/deployments/environments/${environment.id}/domains/${d.id}`);
                if (single) {
                    return { status: 200, data: { ok: true, environmentId: environment.id, revision: environment.revision, domain: single } };
                }
                throw new Error(`Unexpected Home request ${path}`);
            });

            const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-owner' })).toString('base64url')}.signature`;
            const deps = createDaemonDeploymentActionDeps({
                credentials: { token, encryption: null },
                serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: observer.machineId,
                resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                runtime: { async acquire() { throw new Error('A current read cannot acquire native deployment effects'); } },
            });
            vi.spyOn(Date, 'now').mockReturnValue(2000);
            const executor = createActionExecutor(deps);
            const resource = createDaemonHostResourceRead({
                readAccountId: () => 'account-owner',
                resolveActionExecutor: async () => executor,
            });
            const reference = {
                hostRead: 'deployments.health.edge' as const,
                input: {
                    serverId: 'home', machineId: observer.machineId, environmentId: environment.id,
                    targetLinkId: targetLink.id, domainIds: domains.map(d => d.id),
                },
            };
            const context = {
                signal: signal.signal,
                localActionContext: { surface: 'cli' as const, authority: 'present_user' as const, serverId: 'home', runtimeAccountId: 'account-owner' },
            };

            const emissions: Array<{ digest: string; pages: unknown }> = [];
            let nextEmit = createDeferred<void>();
            watch = await resource.observeAdmitted(reference, observer.machineId, context, signal.signal, (digest, pages) => {
                emissions.push({ digest, pages });
                nextEmit.resolve();
            }, () => {}, true);

            // Reset counters after initial baseline read.
            homePaths.length = 0;

            // Digest-moving change: must push pages directly (0 UI re-reads) using 1 env GET + 1 domains list page (0 domains.get).
            publish('down', 3000);
            await nextEmit.promise;

            expect(emissions).toHaveLength(1);
            expect(emissions[0]!.pages, 'deployments.health.edge must push already-read pages instead of digest-only invalidation').toBeDefined();
            expect(Array.isArray(emissions[0]!.pages) && emissions[0]!.pages.length).toBe(1);
            const pushedPage = (emissions[0]!.pages as Array<{ digest: string; bytesBase64: string }>)[0]!;
            expect(pushedPage.digest).toBe(emissions[0]!.digest);
            expect(JSON.parse(Buffer.from(pushedPage.bytesBase64, 'base64').toString('utf8'))).toMatchObject({
                ok: true,
                observation: { status: 'down', machineId: 'machine-edge' },
            });
            expect(homePaths.filter(p => p.includes('/domains/'))).toHaveLength(0);
            expect(homePaths.filter(p => p === `/v1/deployments/environments/${environment.id}/domains`)).toHaveLength(1);
            // 1 approval-scope env GET + 1 readCurrentHealth env GET + 1 domains.list page (vs 2*(2+3)=10 before F01).
            expect(homePaths).toEqual([
                `/v1/deployments/environments/${environment.id}`,
                `/v1/deployments/environments/${environment.id}`,
                `/v1/deployments/environments/${environment.id}/domains`,
            ]);

            // Unchanged digest: must NOT emit (0 UI reads).
            homePaths.length = 0;
            publish('down', 3000);
            await new Promise(resolve => setTimeout(resolve, 30));
            expect(emissions).toHaveLength(1);
        } finally {
            signal.abort();
            await watch?.dispose();
            await mounted.dispose();
        }
    });

    it('F02(3): deploymentChild prepare passes already-read Environment to prepareCandidate (1 read instead of 2)', async () => {
        const identity = await readOrCreateInstallationIdentity();
        const detail = createDeploymentEnvironmentDetailV1();
        detail.environment.buildMachineId = 'machine-a';
        const link = detail.targetLinks[0]!.targetLink;
        const readEnvironment = vi.fn(async () => detail);
        const prepareCandidate = vi.fn(async (_request, observedEnvironment?: unknown) => ({
            ok: true as const,
            content: createDeploymentReceiptDetailV1().content,
            input: DeploymentDeployInputV1Schema.parse({
                serverId: detail.environment.serverId,
                environmentId: detail.environment.id,
                targetLinkId: link.id,
                expectedRevision: detail.environment.revision,
                expectedTargetLinkRevision: link.revision,
                requestKey: 'rk-f02-3',
                contentArtifactId: 'art-1',
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            }),
            observedPassed: observedEnvironment !== undefined,
        }));
        const child = createDaemonDeploymentChildExecutor({
            serverId: detail.environment.serverId,
            machineId: 'machine-a',
            readEnvironment,
        } as unknown as Parameters<typeof createDaemonDeploymentChildExecutor>[0], {
            target: {} as never,
            open: async () => null,
            storage: async () => ({ ok: false, errorCode: 'unexpected', error: 'unexpected' }),
            domainNative: async () => { throw new Error('unexpected'); },
            teardown: async () => ({ ok: false, errorCode: 'unexpected', error: 'unexpected' }),
            assertCurrent: async () => {},
            prepareCandidate,
        });

        await child({
            v: 1,
            kind: 'prepare',
            actionId: 'deployments.deploy',
            machineId: 'machine-a',
            installationId: identity.installationId,
            expectedRevision: detail.environment.revision,
            expectedTargetLinkRevision: link.revision,
            input: {
                serverId: detail.environment.serverId,
                environmentId: detail.environment.id,
                targetLinkId: link.id,
                requestKey: 'rk-f02-3',
            },
        }, {});

        expect(readEnvironment).toHaveBeenCalledTimes(1);
        expect(prepareCandidate).toHaveBeenCalledTimes(1);
        expect(prepareCandidate.mock.calls[0]![1], 'deploymentChild prepare must forward the already-read Environment').toBe(detail);
    });

    it('F02(4b): contributed prepareCancellation passes already-read metadata to host.readEnvironment (1 metadata read instead of 2)', async () => {
        const identity = await readOrCreateInstallationIdentity();
        const detail = createDeploymentEnvironmentDetailV1();
        detail.environment.controllerMachineId = 'machine-a';
        const pluginLink = createDeploymentTargetLinkHeaderV1({
            id: 'plugin-link',
            targetKind: 'platform',
            machines: [],
            members: [],
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'vercel' } },
        });
        detail.environment.runtimeTargetLinkId = pluginLink.id;
        const metadata = { ok: true as const, environment: detail.environment, targetLinks: [pluginLink] };
        const readEnvironmentMetadata = vi.fn(async () => metadata);
        const readEnvironment = vi.fn(async (_request, passedMetadata?: unknown) => {
            if (!passedMetadata) await readEnvironmentMetadata();
            return detail;
        });
        const receipt = createDeploymentReceiptDetailV1();
        const receiptHeader = {
            ...receipt.deployment,
            operation: 'deploy' as const,
            targetLinkId: pluginLink.id,
            state: 'running' as const,
            revision: 3,
            acceptedExecution: {
                v: 1 as const,
                controller: { machineId: 'machine-a', installationId: identity.installationId },
                builder: { machineId: 'machine-a', installationId: identity.installationId },
            },
        };
        const target = createContributedDeploymentTargetForHost({
            credentials: { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null },
            serverId: detail.environment.serverId,
            serverHttpBaseUrl: 'https://home.test',
            machineId: 'machine-a',
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
            readEnvironment,
            readEnvironmentMetadata,
            readTargetLink: async () => { throw new Error('unused'); },
            readReceipt: async () => { throw new Error('unused'); },
            readPreparedDeploymentContent: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }),
            assertCurrent: async () => {},
            createCandidate: async () => { throw new Error('unused'); },
            writeTransition: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }),
        });

        await target.prepareCancellation({
            input: {
                serverId: detail.environment.serverId,
                environmentId: detail.environment.id,
                deploymentId: receiptHeader.id,
                expectedReceiptRevision: receiptHeader.revision,
            },
            context: {},
            readReceiptHeader: async () => receiptHeader,
            openReceipt: async () => ({
                ...receipt,
                deployment: receiptHeader,
                content: {
                    sourceIntent: receipt.content.sourceIntent,
                    sourceMethod: 'upload',
                    machines: [],
                    images: [],
                    machineResults: [],
                    steps: [],
                    platform: {
                        targetLinkRevision: pluginLink.revision,
                        credentialPrincipal: {
                            kind: 'account',
                            accountId: 'owner',
                            purpose: {
                                consumer: { pluginId: 'happier.deploy.vercel', localId: 'vercel' },
                                purpose: 'deploy.manage',
                            },
                            target: {
                                kind: 'account',
                                account: {
                                    service: { pluginId: 'happier.deploy.vercel', localId: 'vercel' },
                                    accountId: 'provider',
                                },
                            },
                        },
                        providerIdentity: { providerAccountId: 'a'.repeat(32), providerResourceId: 'prj_1', providerEnvironment: 'production' },
                        providerEnvironment: { kind: 'native', selection: { kind: 'project', projectId: 'prj_1' } },
                        observation: { v: 1, state: 'running', observedAtMs: 1, providerDeploymentId: 'dpl_cancel_1' },
                    },
                } as unknown as typeof receipt.content,
            }),
            stop: async () => ({ result: { ok: false, errorCode: 'unused', error: 'unused' }, accepted: false }),
        });

        expect(readEnvironment).toHaveBeenCalledTimes(1);
        expect(readEnvironment.mock.calls[0]![1], 'prepareCancellation must pass already-read metadata into host.readEnvironment').toBe(metadata);
        expect(readEnvironmentMetadata).toHaveBeenCalledTimes(1);
    });

    it('F02(5a): folder-only deploy uses keyed workspace-ref selection instead of listing all workspace-refs', async () => {
        await withTempDir('f02-5a-folder-deploy-', async folderDir => {
            try {
                await writeFile(join(folderDir, 'index.html'), 'hello');
                const detail = createDeploymentEnvironmentDetailV1();
                detail.content.definition = { kind: 'folder', workspaceId: 'ws-folder-target' };
                const row = createPlainProjectAccountRefRow({
                    id: 'ws-folder-target',
                    serverId: 'home',
                    machineId: 'controller',
                    rootPath: folderDir,
                    createdAtMs: 1,
                });
                const boundary = mockProjectAccountRowsHttpBoundary([row]);
                const captured = await readDeploymentSourceIntentForHost({
                    request: { environment: detail, context: {}, retainFolderExport: true },
                    host: {
                        credentials: { token: 'fixture', encryption: null },
                        serverId: 'home',
                        serverHttpBaseUrl: 'https://home.test',
                        machineId: 'controller',
                        async assertAuthority() {},
                        async resolveRequesterIdentity() {
                            return {
                                kind: 'owner_person' as const,
                                requester: { serverId: 'home', accountId: 'owner', machineId: 'controller', installationId: 'inst-1' },
                            };
                        },
                    },
                });
                await captured.folderExport?.dispose();
                expect(boundary.mock.calls.map(([, body]) => body)).toEqual([
                    { key: { kind: 'workspace-ref', serverId: 'home', id: 'ws-folder-target' } },
                ]);
            } finally {
                withdrawActiveProjectAccountRowsSnapshot();
            }
        });
    });
});
