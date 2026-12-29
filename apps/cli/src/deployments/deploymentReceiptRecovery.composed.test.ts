import { afterEach, expect, it, vi } from 'vitest';
import { readHomeRequestBody } from './homeRequestBody.testkit';
import { z } from 'zod';
import tweetnacl from 'tweetnacl';
import axios from '@/api/client/credentialAxios';
import { createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { DeploymentContentV1Schema, DeploymentPlatformContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createAccountEncryptionCurrentnessFixture, createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { MachineInstallationIdentityV1Schema, DeploymentTransitionInputV1Schema } from '@happier-dev/protocol';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encryptWithDataKey, decryptWithDataKey } from '@/api/encryption';
import type { StoredCredentials } from '@/persistence';
import * as installationStore from '@/daemon/identity/store';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { configuration } from '@/configuration';
import { createMachineServicesRuntime } from '@/daemon/local/services/launch/machineServices';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { restoreOwnServerServicesForHost } from './targets/ownServer/restoreOwnServerServicesForHost';

afterEach(() => vi.restoreAllMocks());

// Only Home HTTP and installation persistence are substituted. Receipt decoding,
// scoped operation custody, admission transport and signed settlement stay real.
const cases = (['plain', 'e2ee'] as const).flatMap(mode =>
    ([['missing', false], ['missing', true], ['succeeded', false], ['failed', false], ['running', false]] as const)
        .map(([operationState, existingFailure]) => ({ mode, operationState, existingFailure, providerHandoff: false, retry: false, restart: undefined as 'running' | 'outcome_unknown' | undefined, activationStarted: false }))
        .concat([
            { mode, operationState: 'succeeded' as const, existingFailure: false, providerHandoff: true, retry: false, restart: undefined, activationStarted: false },
            { mode, operationState: 'failed' as const, existingFailure: false, providerHandoff: true, retry: false, restart: undefined, activationStarted: false },
            { mode, operationState: 'succeeded' as const, existingFailure: false, providerHandoff: false, retry: true, restart: undefined, activationStarted: false },
            { mode, operationState: 'missing' as const, existingFailure: false, providerHandoff: false, retry: false, restart: 'running' as const, activationStarted: false },
            { mode, operationState: 'missing' as const, existingFailure: false, providerHandoff: false, retry: false, restart: 'outcome_unknown' as const, activationStarted: false },
            { mode, operationState: 'running' as const, existingFailure: false, providerHandoff: false, retry: false, restart: 'running' as const, activationStarted: false },
            { mode, operationState: 'missing' as const, existingFailure: false, providerHandoff: false, retry: false, restart: 'outcome_unknown' as const, activationStarted: true },
        ]).map(testCase => ({ ...testCase, offlineDuringSettle: false, sourceOnly: false, stopRequested: false })));
cases.push({ mode: 'plain', operationState: 'missing', existingFailure: false, providerHandoff: false, retry: false,
    restart: 'running', activationStarted: false, offlineDuringSettle: true, sourceOnly: false, stopRequested: false });
cases.push({ mode: 'plain', operationState: 'missing', existingFailure: false, providerHandoff: false, retry: false,
    restart: 'running', activationStarted: false, offlineDuringSettle: false, sourceOnly: true, stopRequested: false });
cases.push({ mode: 'plain', operationState: 'missing', existingFailure: false, providerHandoff: false, retry: false,
    restart: 'outcome_unknown', activationStarted: false, offlineDuringSettle: false, sourceOnly: true, stopRequested: true });
it.each(cases)(
    'recovers interrupted execution ($mode / $operationState / existing reason: $existingFailure / provider: $providerHandoff / identical Promote retry: $retry / daemon startup: $restart / activation: $activationStarted / source only: $sourceOnly / offline during settle: $offlineDuringSettle / Stop requested: $stopRequested)', async ({ mode, operationState, existingFailure, providerHandoff, retry, restart, activationStarted, offlineDuringSettle, sourceOnly, stopRequested }) => {
    const token = `h.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.s`;
    const credentials: StoredCredentials = { token, encryption: mode === 'plain' ? null
        : { type: 'legacy', secret: new Uint8Array(32).fill(23) } };
    const homeId = `srv_${'r'.repeat(32)}`;
    const sealCurrentness = await createAccountSealCurrentnessFixture(credentials, homeId);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        expect(String(url)).toMatch(/^https:\/\/home\.test\/v1\/features(?:\/authenticated)?$/);
        return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
    });
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
    const encode = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
        : Buffer.from(encryptWithDataKey(value, resource.dataKey)).toString('base64');
    const keys = tweetnacl.sign.keyPair();
    const identity = MachineInstallationIdentityV1Schema.parse({ version: 1, installationId: 'installation-a',
        publicKey: Buffer.from(keys.publicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url'), createdAt: 1 });
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
    const receipt = createDeploymentReceiptDetailV1();
    if (providerHandoff) receipt.content = DeploymentPlatformContentV1Schema.parse({ sourceIntent: receipt.content.sourceIntent,
        sourceMethod: 'upload', machines: [], images: [], machineResults: [], steps: [], platform: {
            credentialPrincipal: { kind: 'account', accountId: 'owner',
                purpose: { consumer: { pluginId: 'example.platform', localId: 'link' }, purpose: 'manage' },
                target: { kind: 'account', account: { service: { pluginId: 'example.platform', localId: 'service' }, accountId: 'connected' } } },
            providerIdentity: { providerAccountId: 'team', providerResourceId: 'project', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, targetLinkRevision: 1,
            observation: { v: 1, state: 'running', observedAtMs: 1, providerDeploymentId: 'provider-deployment' },
        } });
    if (existingFailure) receipt.content.failure = { code: 'deployment_build_failed', phase: 'build' };
    const actionId = providerHandoff ? 'deployments.deploy' : 'deployments.rollback';
    Object.assign(receipt.deployment, { operation: retry ? 'promote' : providerHandoff ? 'deploy' : 'rollback', state: 'running', revision: 2, requestedByAccountId: 'owner',
        actionOperationId: 'old-operation', acceptedExecution: { v: 1,
            controller: { machineId: 'machine-a', installationId: identity.installationId },
            builder: { machineId: 'machine-a', installationId: identity.installationId } } });
    const environment = createDeploymentEnvironmentHeaderV1({ id: receipt.deployment.environmentId,
        runtimeTargetLinkId: receipt.deployment.targetLinkId });
    const link = createDeploymentTargetLinkHeaderV1({ id: receipt.deployment.targetLinkId, environmentId: environment.id,
        ...(restart ? { activeDeploymentId: undefined, state: 'configured' } : {}) });
    if (restart) {
        Object.assign(receipt.deployment, { operation: 'deploy', state: restart,
            ...(stopRequested ? { cancelRequestedAtMs: 42 } : {}) });
        receipt.content = { ...receipt.content, images: [], machineResults: [],
            steps: sourceOnly ? [] : [{ id: 'build', label: 'Build images', state: 'running' }],
            ownServer: { approvedInputBasis: { v: 1, environmentId: environment.id, environmentRevision: environment.revision,
                targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: receipt.content.sourceIntent,
                manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
                services: ['app'], profiles: [], members: [{ machineId: 'machine-a', installationId: identity.installationId }],
                bindings: [], images: [], buildServices: ['app'] },
            stageLogs: [{ machineId: 'machine-a', installationId: identity.installationId,
                relativePath: '.happier/deploy.log', steps: [{ ref: sourceOnly ? 'source' : 'build', range: { start: 0, end: null } },
                    ...(activationStarted ? [{ ref: 'activate', range: { start: 10, end: null } }] : [])] }] } };
        DeploymentContentV1Schema.parse(receipt.content);
    }
    let nextOperationId = retry ? 'old-operation' : 'fresh-operation';
    const operations = createHostActionOperationRuntime({ machineId: 'machine-a', resolveAccountId: async () => 'owner',
        generateOperationId: () => nextOperationId });
    const scope = { accountId: 'owner', machineId: 'machine-a' };
    if (!retry && operationState !== 'missing') {
        operations.store.create({ operationId: 'old-operation', scope, actionId,
            title: providerHandoff ? 'Deploy' : 'Rollback', cancellation: 'supported', inputIdentity: '{}' });
        if (operationState === 'failed') operations.store.fail('old-operation', { errorCode: 'action_forbidden', error: 'action_forbidden' });
        else if (operationState === 'succeeded') operations.store.succeed('old-operation', {});
        else operations.store.markRunning('old-operation');
    }
    let admittedOperationId: string | undefined;
    let writtenContent: z.infer<typeof DeploymentTransitionInputV1Schema> | undefined;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const { pathname: path, search } = new URL(String(url));
        if (path + search === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return { status: 200, data: sealCurrentness };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode }) };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
        if (path.endsWith('/access/recipients')) {
            const provenanceDataEncryptionKey = writtenContent?.contentUpdate?.provenanceDataEncryptionKey;
            return { status: 200, data: {
                artifactId: receipt.deployment.contentArtifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
                dataEncryptionKey: resource.dataEncryptionKey, callerDataEncryptionKey: resource.dataEncryptionKey,
                provenanceDataEncryptionKey, callerProvenanceDataEncryptionKey: provenanceDataEncryptionKey,
                recipients: [] } };
        }
        expect(path).toBe(`/v1/artifacts/${receipt.deployment.contentArtifactId}`);
        return { status: 200, data: { id: receipt.deployment.contentArtifactId, ownerAccountId: 'owner', access: 'owner',
            publicAudience: 'none', encryptionMode: mode,
            dataEncryptionKey: resource.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : resource.dataEncryptionKey,
            header: encode({ kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'App' }),
            body: encode({ body: JSON.stringify(receipt.content) }),
            headerVersion: receipt.deployment.contentHeaderVersion, bodyVersion: receipt.deployment.contentBodyVersion,
            seq: 1, createdAt: 1, updatedAt: 1 } };
    });
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        const path = new URL(request.url!).pathname;
        if (restart && path === '/v1/deployments/environments') return { status: 200, data: {
            ok: true, items: [environment], runtimeTargetLinks: [link], nextCursor: null, coverage: 'complete' } };
        if (restart && path === `/v1/deployments/environments/${environment.id}`) return { status: 200, data: {
            ok: true, environment, targetLinks: [link] } };
        if (restart && path === `/v1/deployments/receipts/${receipt.deployment.id}`) return { status: 200, data: {
            ok: true, deployment: receipt.deployment } };
        if (path.endsWith('/deployments') && request.method === 'GET')
            return { status: 200, data: { ok: true, items: restart || receipt.deployment.state === 'running' ? [receipt.deployment] : [], nextCursor: null } };
        if (path.endsWith('/transitions')) {
            const body = DeploymentTransitionInputV1Schema.parse(request.data);
            if (offlineDuringSettle && receipt.deployment.state === 'running') {
                receipt.deployment.state = 'outcome_unknown';
                receipt.deployment.revision++;
                return { status: 409, data: { ok: false, error: 'deployment_conflict' } };
            }
            if (offlineDuringSettle) expect(body.state).toBe('failed');
            writtenContent = body;
            receipt.deployment.state = body.state;
            receipt.deployment.revision++;
            return { status: 200, data: { ok: true, environmentId: receipt.deployment.environmentId, revision: 1,
                deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: body.state } };
        }
        expect(path).toBe(`/v1/deployments/environments/${receipt.deployment.environmentId}/${providerHandoff ? 'deploy' : 'rollback'}`);
        if (receipt.deployment.state === 'running') return { status: 200,
            data: { ok: false, error: 'deployment_in_progress', deploymentId: receipt.deployment.id } };
        const operationId = readHomeRequestBody(request.data).actionOperationId;
        admittedOperationId = typeof operationId === 'string' ? operationId : undefined;
        // Admission produces a distinct receipt; native effects are outside this recovery test.
        return { status: 200, data: { ok: true, environmentId: receipt.deployment.environmentId, revision: 2,
            deploymentId: 'fresh-receipt', deploymentRevision: 1, state: 'failed' } };
    });
    if (restart) {
        const target = { serverId: homeId, machineId: 'machine-a' };
        const input = { ...target, installationId: identity.installationId, isCurrent: () => true,
            async resolveRuntime() { return { serverId: homeId, machineId: 'machine-a', accountId: 'owner',
                credentials, serverHttpBaseUrl: 'https://home.test' }; },
            readOperation: (operationId: string, context: import('@happier-dev/protocol').ActionExecutorContext) =>
                operations.readRestorePreparation({ operationId, context }) };
        const plugin = await createAdmittedPluginRuntimeFixture({ happyHomeDir: configuration.happyHomeDir,
            controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const services = createMachineServicesRuntime({ target,
            readMetadata: () => ({ status: 'ready', metadataVersion: 1, metadata: { serviceWatchesV1: { v: 1, watches: [] } } }),
            captureMetadataPort() { throw new Error('Recovery must not write Machine metadata'); },
            restoreEnvironmentServices: (owner, signal, observations) =>
                restoreOwnServerServicesForHost({ ...observations, ...input, owner, signal }),
        });
        try { await services.ensureEnvironmentServices(); }
        finally { await services.dispose(); await plugin.dispose(); }
        if (operationState === 'running' || activationStarted) {
            expect(receipt.deployment.state).toBe(restart);
            expect(writtenContent).toBeUndefined();
        } else {
            expect(receipt.deployment.state).toBe(stopRequested ? 'cancelled' : 'failed');
            expect(writtenContent).toMatchObject({ kind: 'settle', expectedRevision: offlineDuringSettle ? 3 : 2, actionOperationId: 'old-operation' });
            const stored = writtenContent!.contentUpdate!.body!;
            const opened = resource.mode === 'plain' ? decodePlainArtifactStoredContent(stored)
                : decryptWithDataKey(Buffer.from(stored, 'base64'), resource.dataKey);
            expect(DeploymentContentV1Schema.parse(JSON.parse(z.object({ body: z.string() }).parse(opened).body))).toMatchObject({
                steps: sourceOnly ? [] : [{ id: 'build', state: 'failed' }],
                failure: stopRequested ? { code: 'cancelled', phase: 'source' } : { phase: sourceOnly ? 'source' : 'build', effectAttempted: false },
            });
        }
        return;
    }
    const deps = createDaemonDeploymentActionDeps({ credentials, serverId: 'home',
        serverHttpBaseUrl: 'https://home.test', machineId: 'machine-a',
        readOperation: (operationId, context) => operations.readRestorePreparation({ operationId, context }),
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        runtime: { async acquire() { throw new Error('Recovery must not execute an old receipt'); } } });
    if (retry) {
        const intent = { serverId: 'home', environmentId: receipt.deployment.environmentId,
            sourceEnvironmentId: 'preview', sourceDeploymentId: 'retained-code', artifact: 'image' as const,
            requestKey: receipt.deployment.requestKey };
        const actionId = 'deployments.promote' as const;
        const accepted = { ok: true as const, result: { ok: true, environmentId: intent.environmentId, revision: 11,
            deploymentId: receipt.deployment.id, deploymentRevision: 2, state: 'running' } };
        expect(await operations.observeExecution({ actionId, input: intent, execute: async () => accepted })).toEqual(accepted);
        nextOperationId = 'fresh-operation';

        // A terminal request prepares its Ask before the runner can join the retained operation.
        // This fixture only needs Home's recovery routes; later candidate lookup is allowed to refuse.
        await deps.prepareDeploymentAction({ actionId, input: intent, context: { runtimeAccountId: 'owner' } });
        const repeated = await operations.observeExecution({ actionId, input: intent,
            execute: async () => { throw new Error('Identical Promote must not execute twice'); } });
        expect(repeated).toEqual(accepted);
        expect(receipt.deployment).toMatchObject({ state: 'running', revision: 2 });
        expect(writtenContent).toBeUndefined();
    }
    const input = { serverId: 'home', environmentId: receipt.deployment.environmentId, targetLinkId: receipt.deployment.targetLinkId,
        deploymentId: 'retained-code', requestKey: 'fresh-request', expectedRevision: 1, expectedTargetLinkRevision: 1,
        contentArtifactId: 'fresh-candidate', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const compactInput = { serverId: input.serverId, environmentId: input.environmentId,
        deploymentId: input.deploymentId, requestKey: input.requestKey };
    const result = await operations.observeExecution({ actionId, input,
        execute: async context => {
            const requester = { ...context, runtimeAccountId: 'owner' };
            // The UI enters preparation before native admission. Recovery must
            // happen here even when later review cannot proceed.
            await deps.prepareDeploymentAction({ actionId, input: providerHandoff ? input : compactInput, context: requester });
            expect(receipt.deployment.state).toBe(operationState === 'running' || providerHandoff ? 'running'
                : operationState === 'failed' ? 'failed' : 'outcome_unknown');
            const result = await deps.deploymentAction(actionId, input, requester);
            return 'errorCode' in result ? result : { ok: true as const, result };
        } });
    if (operationState === 'running' || providerHandoff) {
        expect(receipt.deployment.state).toBe('running');
        expect(admittedOperationId).toBeUndefined();
        expect(writtenContent).toBeUndefined();
    } else {
        expect(receipt.deployment.state, JSON.stringify(result)).toBe(operationState === 'failed' ? 'failed' : 'outcome_unknown');
        expect(writtenContent).toMatchObject({ kind: 'settle', expectedRevision: 2, actionOperationId: 'old-operation' });
        const transition = DeploymentTransitionInputV1Schema.parse(writtenContent);
        if (!existingFailure && (operationState === 'missing' || operationState === 'succeeded')) {
            expect(transition.contentUpdate).toBeDefined();
            const stored = transition.contentUpdate!.body!;
            const opened = resource.mode === 'plain' ? decodePlainArtifactStoredContent(stored)
                : decryptWithDataKey(Buffer.from(stored, 'base64'), resource.dataKey);
            const content = DeploymentContentV1Schema.parse(JSON.parse(z.object({ body: z.string() }).parse(opened).body));
            expect(content).toEqual({ ...receipt.content,
                failure: { code: 'deployment_activation_not_observed', phase: 'observe' } });
        } else expect(transition.contentUpdate).toBeUndefined();
        expect(admittedOperationId).toBe('fresh-operation');
        expect(result).toMatchObject({ ok: false, errorCode: 'deployment_failed', details: { deploymentId: 'fresh-receipt' } });
    }
});
