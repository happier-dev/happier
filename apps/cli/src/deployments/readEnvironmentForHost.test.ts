import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { type DeploymentBackupConfigurationV1 } from '@happier-dev/deployments/contracts/v1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentCreateInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { admitForkPreviewDeploymentForHost } from './forkPreviewCreateForHost';
import { readDeploymentEnvironmentContentForHost, readDeploymentEnvironmentForHost, requireLiveDeploymentEnvironmentForHost } from './readEnvironmentForHost';

function fixture() {
    const detail = createDeploymentEnvironmentDetailV1();
    detail.environment.revision = 4;
    const configuration: DeploymentBackupConfigurationV1 = {
        configRevision: 2, destinationRef: { pluginId: 'example.backups', localId: 'repository' }, occurrenceId: 'installed',
        config: { path: '/backups/app' }, credentialBindings: [],
        sources: [{ kind: 'volume', sourceId: 'data', service: 'app', volume: 'data', consistency: 'stopDuringCopy' }],
        ownership: { environmentId: detail.environment.id, prefix: 'app' }, retention: { kind: 'keepEverything' },
    };
    detail.content.backup = configuration;
    const { configRevision: _configRevision, ...backupPolicy } = configuration;
    let targetLinks = [createDeploymentTargetLinkHeaderV1({ activeDeploymentId: 'capture-a' })];
    detail.environment.runtimeTargetLinkId = targetLinks[0]!.id;
    const counts = { metadata: 0, content: 0 };
    // Home metadata and opened Artifact storage are boundaries. The real
    // Environment reader and canonical target selectors remain under test.
    const host: Parameters<typeof readDeploymentEnvironmentForHost>[1] = {
        async readMetadata() { counts.metadata++; return { ok: true, environment: detail.environment, targetLinks }; },
        async open() { counts.content++; return { artifactId: detail.environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name },
            body: JSON.stringify(detail.content), revision: { headerVersion: 1, bodyVersion: 1 } }; },
        async assertCurrent() {},
    };
    const request = { environmentId: detail.environment.id, context: {}, includeBackupTarget: 'required' as const };
    return { detail, configuration, backupPolicy, counts, host, request,
        redeploy() {
            detail.environment.revision = 5;
            targetLinks = [createDeploymentTargetLinkHeaderV1({ activeDeploymentId: 'capture-b',
                machines: ['machine-b'], members: [{ machineId: 'machine-b', installationId: 'installation-b', state: 'active' }] })];
        },
        removeTarget() { targetLinks = []; delete detail.environment.runtimeTargetLinkId; },
    };
}

describe('Environment backup occurrence projection', () => {
    it('refuses a removed Environment before opening its retained content', async () => {
        const f = fixture();
        await expect(readDeploymentEnvironmentForHost({ ...f.request, includeBackupTarget: undefined }, {
            ...f.host,
            async readMetadata(request) {
                const detail = await f.host.readMetadata(request);
                return { ...detail, environment: { ...detail.environment, deletedAtMs: 2000 } };
            },
        })).rejects.toMatchObject({ errorCode: 'deployment_content_unavailable' });
        expect(f.counts.content).toBe(0);
    });

    it.each([undefined, 'different-environment', 'requested'] as const)('checks the sealed identity on automatic Environment open (%s)', async sealedId => {
        const f = fixture();
        const host = { ...f.host, open: async (...args: Parameters<typeof f.host.open>) => {
            const artifact = await f.host.open(...args);
            if (!artifact) return null;
            const environmentId = sealedId === 'requested' ? f.request.environmentId : sealedId;
            return { ...artifact, encryptionMode: 'e2ee' as const, access: 'owner' as const, authoredBy: 'account' as const,
                header: { ...artifact.header, environmentId } };
        } };
        const automatic = readDeploymentEnvironmentForHost({ ...f.request, context: { authority: 'account_automation' } }, host);
        if (sealedId === 'requested') {
            await expect(automatic).resolves.toMatchObject({ environment: { id: f.request.environmentId } });
        } else {
            await expect(automatic).rejects.toMatchObject({ errorCode: 'saved_content_authorship_required',
                details: { savedContentKind: 'environment' }, effectAttempted: false });
        }
        await expect(readDeploymentEnvironmentForHost({ ...f.request, context: { authority: 'present_user' } }, host))
            .resolves.toMatchObject({ environment: { id: f.request.environmentId } });
    });

    it('requires an automatic prepared Create to open the Environment it selected', async () => {
        const f = fixture();
        const opened = await f.host.open(f.detail.environment.contentArtifactId, {});
        if (!opened) throw new Error('Expected the prepared Environment');
        const artifact = { ...opened, encryptionMode: 'e2ee' as const, access: 'owner' as const, authoredBy: 'account' as const,
            header: { ...opened.header, environmentId: f.detail.environment.id } };
        const { contentArtifactId, contentHeaderVersion, contentBodyVersion } = f.detail.environment;
        const reference = { contentArtifactId, contentHeaderVersion, contentBodyVersion };
        const automatic = { authority: 'account_automation' as const };
        expect(readDeploymentEnvironmentContentForHost({ ...reference, preparedEnvironmentId: f.detail.environment.id },
            artifact, automatic)).toMatchObject({ ok: true });
        expect(() => readDeploymentEnvironmentContentForHost({ ...reference, preparedEnvironmentId: 'other-environment' },
            artifact, automatic)).toThrow(expect.objectContaining({ code: 'saved_content_authorship_required' }));
        expect(() => readDeploymentEnvironmentContentForHost(reference, artifact, automatic))
            .toThrow(expect.objectContaining({ code: 'saved_content_authorship_required' }));
    });

    it('authenticates a reviewed fork Create candidate when the preview already exists', async () => {
        const { detail } = fixture();
        const preparedEnvironmentId = 'c843663e-bca7-4654-8fdb-d7a40d869a83';
        const sha = 'a'.repeat(40);
        const input = DeploymentEnvironmentCreateInputV1Schema.parse({ serverId: 'home', requestKey: 'preview-sync',
            preparedEnvironmentId, projectSourceId: detail.environment.projectSourceId,
            contentArtifactId: 'preview-candidate', contentHeaderVersion: 1, contentBodyVersion: 1,
            protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers', controllerMachineId: 'host',
            preview: { templateEnvironmentId: 'template', expectedTemplateRevision: 1, pullRequestId: '17', runtimeTargetLinkId: 'link' } });
        const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/app' };
        const content = { ...detail.content,
            definition: { kind: 'repository' as const, ref: sha, compose: { path: 'compose.yaml', profiles: [], services: [] } },
            previewProvenance: { v: 1 as const, templateEnvironmentId: 'template', runtimeTargetLinkId: 'link',
                repository, headRepository: { ...repository, repository: 'contributor/app' }, pullRequestId: '17',
                pullRequestNumber: 17, author: { id: 'contributor', login: 'contributor' } },
        };
        const environment = requireLiveDeploymentEnvironmentForHost({
            ...detail.environment, id: 'existing-preview', protection: 'nonProduction',
            previewTemplateEnvironmentId: 'template', previewPullRequestId: '17',
        });
        const context = { authority: 'account_automation' as const, hostReviewedChild: createHostReviewedChildPortV1({
            actionId: DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, input, context: {}, reviewAdmitted: true }) };
        const open = async (id: string, environmentId: string) => ({ artifactId: id,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: content.name, environmentId },
            body: JSON.stringify(content), revision: { headerVersion: 1, bodyVersion: 1 },
            access: 'owner' as const, encryptionMode: 'e2ee' as const, authoredBy: 'account' as const });
        await expect(admitForkPreviewDeploymentForHost({ environment: { environment, content }, context, sha },
            id => open(id, preparedEnvironmentId))).resolves.toBeUndefined();
        await expect(admitForkPreviewDeploymentForHost({ environment: { environment, content }, context, sha },
            id => open(id, environment.id))).rejects.toMatchObject({ errorCode: 'saved_content_authorship_required' });
    });

    it('says when the opened content is plain, which the Home can read and write itself', async () => {
        const f = fixture();
        const read = (encryptionMode: 'plain' | 'e2ee') => readDeploymentEnvironmentForHost({ environmentId: f.request.environmentId, context: {} },
            { ...f.host, open: async (...args) => ({ ...(await f.host.open(...args))!, encryptionMode }) });
        expect(await read('plain')).toMatchObject({ plainContent: true });
        expect(await read('e2ee')).not.toHaveProperty('plainContent');
    });

    it('resolves each occurrence from the current Environment and retains the actual destination policy', async () => {
        const f = fixture();
        expect(await readDeploymentEnvironmentForHost(f.request, f.host)).toMatchObject({
            backupTarget: { environmentId: f.detail.environment.id, expectedRevision: 4, configRevision: 2,
                targetLinkId: 'target-link', deploymentId: 'capture-a', machineId: 'machine-a', installationId: 'installation-a' },
            backupPolicy: f.backupPolicy,
        });
        f.redeploy();
        expect(await readDeploymentEnvironmentForHost(f.request, f.host)).toMatchObject({
            backupTarget: { expectedRevision: 5, configRevision: 2, deploymentId: 'capture-b',
                machineId: 'machine-b', installationId: 'installation-b' }, backupPolicy: f.backupPolicy,
        });
        f.detail.content.backup = { ...f.configuration, configRevision: 3, config: { path: '/backups/changed' } };
        expect(await readDeploymentEnvironmentForHost(f.request, f.host)).toMatchObject({
            backupTarget: { configRevision: 3 }, backupPolicy: { config: { path: '/backups/changed' } },
        });
        expect(f.counts).toEqual({ metadata: 3, content: 3 });
    });

    it('reports an unavailable occurrence before any runtime Target exists', async () => {
        const f = fixture();
        f.removeTarget();
        await expect(readDeploymentEnvironmentForHost(f.request, f.host)).rejects.toMatchObject({ code: 'deployment_unavailable' });
        expect(f.counts).toEqual({ metadata: 1, content: 1 });
    });
});

describe('F18(1): deployments.environments.get canonical routing across daemon and CLI', () => {
    afterEach(() => vi.restoreAllMocks());

    it('honors BOTH linkCoordinatesForPlugin and includeTelemetryFunnel through daemon and CLI', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        detail.environment.serverId = 'home';
        const environmentId = detail.environment.id;
        const link = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: 'capture-a' });
        const pluginLink = createDeploymentTargetLinkHeaderV1({
            id: 'plugin-link',
            role: 'data',
            targetKind: 'platform',
            machines: [],
            members: [],
            contentArtifactId: 'artifact-plugin-link',
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'vercel' } },
        });
        detail.environment.runtimeTargetLinkId = link.id;
        const backup: DeploymentBackupConfigurationV1 = {
            configRevision: 2, destinationRef: { pluginId: 'example.backups', localId: 'repository' }, occurrenceId: 'installed',
            config: { path: '/backups/app' }, credentialBindings: [],
            sources: [{ kind: 'volume', sourceId: 'data', service: 'app', volume: 'data', consistency: 'stopDuringCopy' }],
            ownership: { environmentId: detail.environment.id, prefix: 'app' }, retention: { kind: 'keepEverything' },
        };
        detail.content.backup = backup;
        detail.content.telemetryFunnel = {
            revision: 1,
            steps: [{ event: 'page.viewed' }, { event: 'user.signed_up' }],
        };
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const artifactBody = encodePlainArtifactStoredContent({ body: JSON.stringify(detail.content) });
        const artifactHeader = encodePlainArtifactStoredContent({
            kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
            title: detail.content.name,
        });
        const encryptionCurrentness = createAccountEncryptionCurrentnessFixture({ mode: 'plain' });
        vi.spyOn(axios, 'request').mockImplementation(async config => {
            const url = new URL(String(config.url));
            if (url.pathname === `/v1/deployments/environments/${environmentId}`) {
                return {
                    status: 200,
                    data: {
                        ok: true,
                        environment: detail.environment,
                        targetLinks: [link, pluginLink],
                    },
                };
            }
            if (url.pathname === `/v1/artifacts/${pluginLink.contentArtifactId}`) {
                return {
                    status: 200,
                    data: {
                        id: pluginLink.contentArtifactId,
                        header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Vercel',
                            environmentId: detail.environment.id }),
                        headerVersion: 1,
                        body: encodePlainArtifactStoredContent({
                            body: JSON.stringify({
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
                                providerIdentity: {
                                    providerAccountId: 'a'.repeat(32),
                                    providerResourceId: 'prj_vercel_1',
                                    providerEnvironment: 'production',
                                },
                                providerEnvironment: {
                                    kind: 'native',
                                    selection: { kind: 'project', projectId: 'prj_vercel_1' },
                                },
                            }),
                        }),
                        bodyVersion: 1,
                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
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
            if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: encryptionCurrentness };
            if (url.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
            throw new Error(`Unexpected axios.request ${url.toString()}`);
        });
        vi.spyOn(axios, 'get').mockImplementation(async rawUrl => {
            const url = new URL(String(rawUrl));
            if (url.pathname === `/v1/artifacts/${detail.environment.contentArtifactId}`) {
                return {
                    status: 200,
                    data: {
                        id: detail.environment.contentArtifactId,
                        header: artifactHeader,
                        headerVersion: 1,
                        body: artifactBody,
                        bodyVersion: 1,
                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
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
            if (url.pathname === `/v1/artifacts/${pluginLink.contentArtifactId}`) {
                return {
                    status: 200,
                    data: {
                        id: pluginLink.contentArtifactId,
                        header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Vercel',
                            environmentId: detail.environment.id }),
                        headerVersion: 1,
                        body: encodePlainArtifactStoredContent({
                            body: JSON.stringify({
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
                                providerIdentity: {
                                    providerAccountId: 'a'.repeat(32),
                                    providerResourceId: 'prj_vercel_1',
                                    providerEnvironment: 'production',
                                },
                                providerEnvironment: {
                                    kind: 'native',
                                    selection: { kind: 'project', projectId: 'prj_vercel_1' },
                                },
                            }),
                        }),
                        bodyVersion: 1,
                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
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
            if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: encryptionCurrentness };
            if (url.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
            throw new Error(`Unexpected axios.get ${url.toString()}`);
        });

        // 1. Daemon path: must forward linkCoordinatesForPlugin AND return telemetryFunnel + targetLinkCoordinates.
        const daemonDeps = createDaemonDeploymentActionDeps({
            credentials: { token, encryption: null },
            serverId: 'home',
            serverHttpBaseUrl: 'https://home.test',
            machineId: 'machine-a',
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
            runtime: { async acquire() { throw new Error('unused'); } },
        });
        const daemonResult = await daemonDeps.deploymentAction('deployments.environments.get', {
            serverId: 'home',
            environmentId: detail.environment.id,
            includeBackupTarget: true,
            includeTelemetryFunnel: true,
            linkCoordinatesForPlugin: 'happier.deploy.vercel',
        }, { runtimeAccountId: 'owner' });

        expect(daemonResult, JSON.stringify(daemonResult)).toMatchObject({
            ok: true,
            telemetryFunnel: detail.content.telemetryFunnel,
            targetLinkCoordinates: [{ targetLinkId: pluginLink.id, providerIdentity: { providerResourceId: 'prj_vercel_1' } }],
        });

        // 2. CLI path: must honor includeTelemetryFunnel (even without includeBackupTarget) AND linkCoordinatesForPlugin.
        const cliDeps = createCliActionDeps({
            token,
            credentials: { token, encryption: null },
            serverHttpBaseUrl: 'https://home.test',
            serverId: 'home',
            sessionId: 'cli-test',
            mode: 'plain',
            ctx: null,
        });
        const cliResult = await cliDeps.deploymentAction!('deployments.environments.get', {
            serverId: 'home',
            environmentId: detail.environment.id,
            includeTelemetryFunnel: true,
            linkCoordinatesForPlugin: 'happier.deploy.vercel',
        }, { runtimeAccountId: 'owner' });

        expect(cliResult, JSON.stringify(cliResult)).toMatchObject({
            ok: true,
            telemetryFunnel: detail.content.telemetryFunnel,
            targetLinkCoordinates: [{ targetLinkId: pluginLink.id, providerIdentity: { providerResourceId: 'prj_vercel_1' } }],
        });

        // 3. A Home that answers with another Environment and its own link gives no coordinates.
        detail.environment.id = 'production';
        await expect(cliDeps.deploymentAction!('deployments.environments.get', { serverId: 'home', environmentId,
            linkCoordinatesForPlugin: 'happier.deploy.vercel' }, { runtimeAccountId: 'owner' }))
            .resolves.toMatchObject({ ok: false, errorCode: 'target_mismatch' });
    });
});
