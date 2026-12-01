import { expect, it } from 'vitest';
import fastify from 'fastify';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { registerAccountArtifactRoutes, registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createDeploymentTargetRoleAdmissionFixture } from './deploymentTargetRoleAdmission.testkit';
import { createDeploymentTargetRoleAdmissionHost } from './createDeploymentTargetRoleAdmissionHost';
import { readDeploymentTargetEnvironmentForHost } from './admitDeploymentTargetRoleForHost';

it.each(['controller', 'native-member'])('opens live data Link content only on its controller (%s)', async machineId => {
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    const selected = stored.state.environment.targetLinks[0]!;
    const header = stored.state.environment.environment;
    const detached = createDeploymentTargetLinkHeaderV1({ ...selected.targetLink, id: 'detached-data',
        contentArtifactId: 'unopened-detached-content', detachedAtMs: 1 });
    const app = fastify();
    registerAccountHomeHttp(app, { accountId: 'custody-account', serverId: 'home' });
    const artifacts = registerAccountArtifactRoutes(app, 'custody-account', { encryptionMode: 'plain' });
    artifacts.seed(header.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Environment' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(stored.state.environment.content) }));
    artifacts.seed(selected.targetLink.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: 'Selected data' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(selected.content) }));
    // Metadata and Artifact HTTP are the boundaries; host selection and document codecs stay real.
    app.get('/v1/deployments/environments/:environmentId', async () => ({ ok: true, environment: header,
        targetLinks: [...stored.state.environment.targetLinks.map(row => row.targetLink), detached] }));
    const restore = installAxiosFastifyAdapter({ app, origin: 'https://discovery.test' });
    try {
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
        const host = await createDeploymentTargetRoleAdmissionHost({}, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => machineId,
            accountExecution: { credentials: { token, encryption: null }, serverUrl: 'https://discovery.test',
                serverIdentityId: 'home', isCurrent: async () => true },
        });
        if (!host) throw new Error('Expected captured Account host');
        const scope = { serverId: 'home', environmentId: header.id, projectSourceId: header.projectSourceId, context: {} };
        const metadata = await readDeploymentTargetEnvironmentForHost(scope, host);
        expect(metadata.targetLinks.every(row => row.content === undefined)).toBe(true);
        const discovered = await readDeploymentTargetEnvironmentForHost({ ...scope, includeDataTargetLinkContent: true }, host);
        expect(discovered.targetLinks.find(row => row.targetLink.id === selected.targetLink.id)?.content)
            .toEqual(machineId === 'controller' ? selected.content : undefined);
        expect(discovered.targetLinks.filter(row => row.targetLink.id !== selected.targetLink.id)
            .every(row => row.content === undefined)).toBe(true);
    } finally { restore(); await app.close(); }
});

it('opens Environment and needed Link artifacts concurrently without reading unneeded Links', async () => {
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    const selected = stored.state.environment.targetLinks[0]!;
    const header = stored.state.environment.environment;
    const unneededRuntime = createDeploymentTargetLinkHeaderV1({
        ...selected.targetLink, id: 'unneeded-runtime', role: 'runtime', contentArtifactId: 'unneeded-runtime-artifact',
    });
    const detached = createDeploymentTargetLinkHeaderV1({
        ...selected.targetLink, id: 'detached-data', contentArtifactId: 'unneeded-detached-artifact', detachedAtMs: 1,
    });
    const app = fastify();
    registerAccountHomeHttp(app, { accountId: 'custody-account', serverId: 'home' });
    const artifacts = registerAccountArtifactRoutes(app, 'custody-account', { encryptionMode: 'plain' });
    artifacts.seed(header.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Environment' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(stored.state.environment.content) }));
    artifacts.seed(selected.targetLink.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: 'Selected data' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(selected.content) }));
    app.get('/v1/deployments/environments/:environmentId', async () => ({
        ok: true, environment: header,
        targetLinks: [selected.targetLink, unneededRuntime, detached],
    }));

    const requestedArtifactIds: string[] = [];
    const expectedConcurrent = new Set([header.contentArtifactId, selected.targetLink.contentArtifactId]);
    const arrived = new Set<string>();
    let releaseBarrier!: () => void;
    let barrierTimer: ReturnType<typeof setTimeout> | undefined;
    const barrier = new Promise<void>((resolve, reject) => {
        barrierTimer = setTimeout(() => reject(new Error('sequential_artifact_read_waterfall')), 1_000);
        releaseBarrier = () => { clearTimeout(barrierTimer); resolve(); };
    });
    app.addHook('preHandler', async request => {
        const match = /^\/v1\/artifacts\/([^/?]+)$/.exec(request.url);
        if (!match) return;
        const artifactId = decodeURIComponent(match[1]!);
        requestedArtifactIds.push(artifactId);
        if (expectedConcurrent.has(artifactId)) {
            arrived.add(artifactId);
            if (arrived.size === expectedConcurrent.size) releaseBarrier();
            await barrier;
        }
    });

    const restore = installAxiosFastifyAdapter({ app, origin: 'https://concurrent.test' });
    try {
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
        const host = await createDeploymentTargetRoleAdmissionHost({}, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            accountExecution: { credentials: { token, encryption: null }, serverUrl: 'https://concurrent.test',
                serverIdentityId: 'home', isCurrent: async () => true },
        });
        if (!host) throw new Error('Expected captured Account host');
        const result = await readDeploymentTargetEnvironmentForHost({
            serverId: 'home', environmentId: header.id, projectSourceId: header.projectSourceId,
            targetLinkId: selected.targetLink.id, context: {},
        }, host);
        expect(result.content).toEqual(stored.state.environment.content);
        expect(result.targetLinks.find(row => row.targetLink.id === selected.targetLink.id)?.content).toEqual(selected.content);
        expect(result.targetLinks.filter(row => row.targetLink.id !== selected.targetLink.id)
            .every(row => row.content === undefined)).toBe(true);
        expect(new Set(requestedArtifactIds)).toEqual(expectedConcurrent);
    } finally { clearTimeout(barrierTimer); restore(); await app.close(); }
});

it('preserves Environment failure precedence over Link failure and Link array-order failure precedence', async () => {
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    const selected = stored.state.environment.targetLinks[0]!;
    const secondDataLink = createDeploymentTargetLinkHeaderV1({
        ...selected.targetLink, id: 'second-data-link', contentArtifactId: 'second-data-link-artifact',
    });
    const header = stored.state.environment.environment;
    let mode: 'env-fails-slowly' | 'links-fail-out-of-order' = 'env-fails-slowly';

    const app = fastify();
    registerAccountHomeHttp(app, { accountId: 'custody-account', serverId: 'home' });
    const artifacts = registerAccountArtifactRoutes(app, 'custody-account', { encryptionMode: 'plain' });
    artifacts.seed(header.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Environment' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(stored.state.environment.content) }));
    app.get('/v1/deployments/environments/:environmentId', async () => ({
        ok: true, environment: header,
        targetLinks: [selected.targetLink, secondDataLink],
    }));
    app.addHook('preHandler', async (request, reply) => {
        const match = /^\/v1\/artifacts\/([^/?]+)$/.exec(request.url);
        if (!match) return;
        const artifactId = decodeURIComponent(match[1]!);
        if (mode === 'env-fails-slowly') {
            if (artifactId === header.contentArtifactId) {
                await new Promise(resolve => setTimeout(resolve, 25));
                return reply.code(500).send({ error: 'env_unavailable' });
            }
            if (artifactId === selected.targetLink.contentArtifactId) {
                return reply.code(403).send({ error: 'forbidden' });
            }
        } else {
            if (artifactId === selected.targetLink.contentArtifactId) {
                await new Promise(resolve => setTimeout(resolve, 25));
                return reply.code(500).send({ error: 'first_link_unavailable' });
            }
            if (artifactId === secondDataLink.contentArtifactId) {
                return reply.code(403).send({ error: 'second_link_forbidden' });
            }
        }
    });

    const restore = installAxiosFastifyAdapter({ app, origin: 'https://precedence.test' });
    try {
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
        const host = await createDeploymentTargetRoleAdmissionHost({}, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            accountExecution: { credentials: { token, encryption: null }, serverUrl: 'https://precedence.test',
                serverIdentityId: 'home', isCurrent: async () => true },
        });
        if (!host) throw new Error('Expected captured Account host');
        const scope = { serverId: 'home', environmentId: header.id, projectSourceId: header.projectSourceId, context: {} };

        mode = 'env-fails-slowly';
        await expect(readDeploymentTargetEnvironmentForHost({ ...scope, targetLinkId: selected.targetLink.id }, host))
            .rejects.toMatchObject({ errorCode: 'artifact_read_unavailable' });

        mode = 'links-fail-out-of-order';
        await expect(readDeploymentTargetEnvironmentForHost({ ...scope, includeDataTargetLinkContent: true }, host))
            .rejects.toMatchObject({ errorCode: 'artifact_read_unavailable' });
    } finally { restore(); await app.close(); }
});
