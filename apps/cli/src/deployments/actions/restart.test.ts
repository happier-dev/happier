import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash } from 'node:crypto';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, readOwnedNoticeArtifactV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { ExternalActionExecutionAuthorizationV1Schema, projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { attachDeploymentServiceHealthNotices } from '../deploymentServiceHealthNotices';
import { createDeploymentSourceMaterializationPort } from '@/deployments/targets/ownServer/exactCommitRelease';
import { createScmBackendRegistry } from '@/scm/registry';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import * as installationStore from '@/daemon/identity/store';
import { createDaemonDeploymentActionDeps } from '../createDaemonDeploymentActionDeps';
import { createOwnServerDeploymentRuntimeForHost } from '../targets/ownServer/ownServerDeploymentHostRuntime';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { encodeRequesterCredentials, type StoredCredentials } from '@/persistence';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// Account observation retains its real supervisor over a deterministic Socket.IO boundary.
vi.mock('socket.io-client', async () => {
    const { createApiSessionSocketStub } = await import('@/testkit/backends/apiSessionSocketHarness');
    return { io: () => createApiSessionSocketStub() };
});

describe('existing deployment native restart', () => {
    it('restarts the admitted mounted Environment from an outage notice after Source withdrawal', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-deployment-restart-'));
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const environment = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        const keys = installationKeyPairFixture();
        vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        const installation = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
            version: 1, installationId: 'installation-a', createdAt: 1,
            publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url'),
        });
        const document = JSON.stringify({ services: { app: { image: 'example/app:1' } } });
        const materializer = createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]), async admit() {
            return { environmentId: environment.environment.id, environmentInstanceId: 'instance', deploymentId: receipt.deployment.id,
                machineId: 'machine-a', installationId: 'installation-a', deploymentRoot: join(root, 'deployments'),
                artifactDirectory: join(root, 'artifacts'), definition: { kind: 'stored' as const, contentRevision: 1, document,
                    composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, profiles: [], services: ['app'] },
                async assertCurrent() {} };
        } });
        const release = await materializer.materialize({ environmentId: environment.environment.id, deploymentId: receipt.deployment.id });
        await release.commit();
        let nativeRestarts = 0;
        let nativePhase: 'running' | 'stopped' = 'running';
        const handle = await fixture.registry.projectManagedServices.superviseProject({ kind: 'environment', serverId: 'home', machineId: 'machine-a',
            environmentId: release.environmentId, environmentInstanceId: release.environmentInstanceId, deploymentId: release.deploymentId,
            release, composeService: 'app', serviceId: 'instance/app', specIdentity: 'deployment-a', isCurrent: () => true,
            releaseObservation: async () => {}, nativeEffects: { keys: [] }, processSpec: { mode: { kind: 'native', observationOnly: true,
                builtinLifecycle: {
                    runtimeFacts: () => ({ configuration: null, observedAt: 1000, freshness: 'current' }),
                    async inspect() {
                        return { phase: nativePhase, readiness: nativePhase === 'running' ? 'ready' : 'not_reported', endpoint: null };
                    },
                    async restart() {
                        expect(operations.store.list({ accountId: 'member', machineId: host.machineId }).items)
                            .toEqual(expect.arrayContaining([expect.objectContaining({ state: 'running',
                                domainRef: { kind: 'machineService', serverId: 'home', operation: 'restart',
                                    generation: handle.instanceId,
                                    subject: { kind: 'machineService', machineId: host.machineId, serviceId: 'instance/app' } } })]));
                        nativeRestarts++;
                        nativePhase = 'running';
                        return { phase: nativePhase, readiness: 'ready', endpoint: null };
                    },
                    async stop() { return { status: 'stopped' }; },
                } } },
        });
        const credentials: StoredCredentials = { token: `h.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.s`, encryption: null };
        const documents = new Map<string, Record<string, unknown>>();
        const put = (id: string, kind: string, content: unknown) => documents.set(id, { id, ownerAccountId: 'member', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind, title: 'Restart' }), body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        put(environment.environment.contentArtifactId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, environment.content);
        put(environment.targetLinks[0]!.targetLink.contentArtifactId, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, environment.targetLinks[0]!.content);
        put(receipt.deployment.contentArtifactId, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, receipt.content);
        // Only HTTP and installation custody are substituted; requester projection,
        // definition admission, host dispatch and the mounted native owner remain real.
        const resourceReads = { environment: 0, receipt: 0, artifact: 0 };
        const noticeHome = createPlainAccountArtifactHttpBoundary('member');
        const readNoticeHome = vi.mocked(axios.get).getMockImplementation()!;
        const postNoticeHome = noticeHome.writes.getMockImplementation()!;
        vi.spyOn(axios, 'request').mockImplementation(async http => {
            const path = new URL(http.url!).pathname;
            if (path.includes('/environments/')) {
                resourceReads.environment++;
                return { status: 200, data: { ok: true, environment: environment.environment,
                    targetLinks: environment.targetLinks.map(row => row.targetLink) } };
            }
            if (path.includes('/receipts/')) { resourceReads.receipt++; return { status: 200, data: { ok: true, deployment: receipt.deployment } }; }
            throw new Error(`Unexpected restart resource route: ${path}`);
        });
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
            if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
            if (path === '/v1/account/profile') return { status: 200, data: { id: 'member' } };
            if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
            if (path.startsWith('/v1/artifacts/')) {
                const document = documents.get(path.split('/')[3]!);
                if (document) {
                    resourceReads.artifact++;
                    return { status: 200, data: document };
                }
            }
            return readNoticeHome(url);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            const path = new URL(url).pathname;
            if (path.startsWith('/v1/artifacts')) return postNoticeHome(url, body);
            if (path === '/v1/machines/read-batch') return { status: 200, data: MachineReadBatchResponseV1Schema.parse({ results: [] }) };
            return { status: 200, data: { ok: true } };
        });
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'home' } } }));
        const host = { credentials, serverId: 'home', machineId: 'machine-a', serverHttpBaseUrl: 'https://restart.test',
            acquirePluginRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => fixture.registry }),
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const) };
        const deps = createDaemonDeploymentActionDeps({ ...host, runtime: createOwnServerDeploymentRuntimeForHost(host) });
        const operations = createHostActionOperationRuntime({ machineId: host.machineId, resolveAccountId: async () => 'member' });
        if (handle.kind !== 'environment') throw new Error('Expected the mounted Environment service');
        const notices = attachDeploymentServiceHealthNotices({
            credentials: noticeHome.credentials, serverId: host.serverId, homeServerIdentityId: host.serverId,
            serverHttpBaseUrl: host.serverHttpBaseUrl, machineId: host.machineId, environment, handles: [handle],
            serviceRows: fixture.registry.projectManagedServices.machineServiceRows,
            async readEnvironment() { return environment; },
        });
        const noticeStore = createCredentialedAccountArtifactStore(noticeHome.credentials);
        const readNotice = (id: string) => runWithServerHttpBaseUrl(host.serverHttpBaseUrl, async () => {
            const artifact = await noticeStore.read(id, { includeSharedAudience: false });
            return artifact && readOwnedNoticeArtifactV1(artifact, 'member');
        });
        try {
            await handle.inspectCurrentOccurrence();
            await notices.settled();
            nativePhase = 'stopped';
            await handle.inspectCurrentOccurrence();
            expect(fixture.registry.projectManagedServices.machineServiceRows.read(handle)).toMatchObject({
                health: { status: 'down', reason: 'stopped' },
            });
            await notices.settled();
            const [noticeId] = noticeHome.rows.keys();
            if (!noticeId) throw new Error('Expected a stored outage notice');
            const notice = await readNotice(noticeId);
            if (notice?.kind !== ACCOUNT_NOTICE_ARTIFACT_KIND_V1) throw new Error('Expected an Account health notice');
            expect(notice.healthPhase).toBe('open');
            const choice = notice.recoveryChoices?.find(choice => choice.actionId === 'deployments.restart');
            const request = DeploymentActionInputSchemasV1['deployments.restart'].parse(choice?.input);

            for (const role of ['manage', 'use'] as const) {
                const target = { kind: 'machine' as const, machineId: 'machine-a' };
                const envelope = { v: 1 as const, requestId: `restart-${role}`, target, input: request };
                const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `restart-${role}`, binding: {
                    accountId: 'member', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
                    serverIdentityId: 'home', machineId: 'machine-a', installationId: 'installation-a', admittedMachineRole: role,
                    actionId: 'deployments.restart', requestId: envelope.requestId, target, accountEncryptionMode: 'plain',
                    environmentId: request.environmentId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    deploymentNativeAdmission: projectDeploymentNativeAdmissionV1('deployments.restart', envelope.input) } });
                const sealed = sealExternalActionRequesterAccountContextV1({ authorization, purpose: { kind: 'external_action' },
                    credentials: await encodeRequesterCredentials({ token: `h.${Buffer.from(JSON.stringify({ sub: 'member' })).toString('base64url')}.s`, encryption: null }),
                    ...installationRecipientFixture(keys), randomBytes: tweetnacl.randomBytes });
                const requester = await prepareRequesterAccountActionContext({ authorization: sealed, purpose: { kind: 'external_action' },
                    machineId: 'machine-a', installationId: 'installation-a', installationPrivateKey: keys.secretKey,
                    serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: host.serverHttpBaseUrl, ownCredentials: credentials,
                    isCurrent: async () => true, createExecutor: () => createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps,
                        prepareHostReviewedChildren: deps.prepareHostReviewedChildren as ActionExecutorDeps['prepareHostReviewedChildren'] }) });
                if (!requester) throw new Error('Expected admitted requester projection');
                const context = { surface: 'cli' as const, authority: 'present_user' as const, originalActionEnvelope: envelope,
                    externalActionTarget: target, externalActionExecutionAuthorization: requester.authorization,
                    operationAcceptance: { operationId: `restart-${role}`, actionId: 'deployments.restart' as const, accept() {} } };
                // Source authority was decided at mint. Withdrawal applies to
                // the next admission, not this already accepted restart.
                environment.environment.capabilities.deploy = false;
                const restart = (value: typeof request) => deps.deploymentAction('deployments.restart', value, context);
                try {
                    expect(await operations.observeExecution({ actionId: 'deployments.restart', input: request,
                        rpcContext: context, execute: async operation => {
                            const result = await deps.deploymentAction('deployments.restart', request, { ...context,
                                operationAcceptance: operation.operationAcceptance, operationOwnerUpdate: operation.operationOwnerUpdate });
                            return { ok: true, result };
                        } })).toMatchObject({ ok: true, result: { kind: 'observed', serviceId: 'instance/app', generation: handle.instanceId } });
                    expect(operations.store.list({ accountId: 'member', machineId: host.machineId }).items)
                        .toEqual(expect.arrayContaining([expect.objectContaining({ domainRef: { kind: 'machineService',
                            serverId: 'home', operation: 'restart', generation: handle.instanceId,
                            subject: { kind: 'machineService', machineId: host.machineId, serviceId: 'instance/app' } } })]));
                    expect(resourceReads).toEqual({ environment: 0, receipt: 0, artifact: 0 });
                    expect(await restart({ ...request, expectedGeneration: 'old-generation' })).toMatchObject({ ok: false, errorCode: 'service_generation_changed' });
                    expect(await restart({ ...request, deploymentId: 'foreign-deployment' })).toMatchObject({ ok: false, errorCode: 'service_unavailable' });
                    expect(await restart({ ...request, environmentId: 'foreign-environment' })).toMatchObject({ ok: false });
                    expect(await deps.deploymentAction('deployments.restart', request, { ...context,
                        signal: AbortSignal.abort() })).toMatchObject({ ok: false, errorCode: 'cancelled' });
                } finally { await requester.dispose(); }
            }
            await notices.settled();
            expect(await readNotice(noticeId)).toMatchObject({ healthPhase: 'recovered' });
            expect(nativeRestarts).toBe(2);
            expect(fixture.registry.projectManagedServices.listProjectServices()).toEqual([handle]);
        } finally {
            notices.dispose();
            installation.mockRestore();
            vi.restoreAllMocks();
            await handle.dispose();
            await fixture.dispose();
            await rm(root, { recursive: true, force: true });
        }
    });
});
