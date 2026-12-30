import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ActionExecutorContext, DeploymentSourceIntentV1 } from '@happier-dev/protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createActionOperationCancellationFixture } from '@/daemon/actionOperations/actionOperationCancellation.testkit';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { configuration } from '@/configuration';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readCompactPendingDeploymentRecovery } from './pendingDeploymentRecovery';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';
import { createOwnServerDockerBoundary } from './targets/ownServer/ownServerDeployment.testkit';
import { createOwnServerDeploymentRuntimeForHost } from './targets/ownServer/ownServerDeploymentHostRuntime';

it.each([
    { sourceMethod: undefined, requestedSourceMethod: undefined, admittedMachineRole: 'manage', expectedError: 'deployment_conflict' },
    { sourceMethod: 'upload', requestedSourceMethod: 'upload', admittedMachineRole: 'use', expectedError: 'action_forbidden' },
    { sourceMethod: 'upload', requestedSourceMethod: undefined, admittedMachineRole: 'manage', expectedError: 'unsupported_action' },
    { sourceMethod: 'upload', requestedSourceMethod: 'gitIntegration', admittedMachineRole: 'manage', expectedError: 'deployment_conflict' },
    { sourceMethod: 'gitIntegration', requestedSourceMethod: undefined, admittedMachineRole: 'manage', expectedError: 'unsupported_action' },
    { sourceMethod: undefined, requestedSourceMethod: undefined, admittedMachineRole: 'manage', services: ['app'] },
] as const)('opens the retained compact input before candidate publication (captured=$sourceMethod requested=$requestedSourceMethod services=$services)', async row => {
    const { sourceMethod, requestedSourceMethod, admittedMachineRole } = row;
    const services = 'services' in row ? [...row.services] : undefined;
    const directory = await mkdtemp(join(tmpdir(), 'happier-pending-compact-'));
    const detail = createDeploymentEnvironmentDetailV1();
    const serverId = 'srv_pending_compact';
    const machineId = 'machine-a';
    const accountId = 'custodian';
    const operationId = 'retained-compact-operation';
    const environment = { ...detail.environment, serverId, controllerMachineId: machineId, buildMachineId: machineId,
        owner: { kind: 'account' as const, accountId } };
    const link = detail.targetLinks[0].targetLink;
    const input = { serverId, environmentId: environment.id, targetLinkId: link.id, requestKey: 'retained-compact-request', whenBusy: 'supersede' as const,
        ...(requestedSourceMethod ? { sourceMethod: requestedSourceMethod } : {}), ...(services ? { services } : {}) };
    let installationId = '';
    const candidatePublications: Record<string, unknown>[] = [];
    const unexpectedRequests: string[] = [];
    let candidate: Record<string, unknown> | undefined;
    const store = createActionOperationStore();
    const runner = createActionOperationRunner({ store, resolveAction: () => null });
    const document = (image: string, contentRevision: number, sidecarImage?: string): DeploymentSourceIntentV1 => {
        const composeServices = { app: { image }, ...(sidecarImage ? { sidecar: { image: sidecarImage } } : {}) };
        const body = JSON.stringify({ services: composeServices });
        return { kind: 'stored', contentRevision, document: body,
            composeDigest: `sha256:${createHash('sha256').update(body).digest('hex')}`, profiles: [], services: Object.keys(composeServices) };
    };
    let retained = document('registry.invalid/app:retained', 1);
    let current = document('registry.invalid/app:latest', 2);
    const readMetadata = () => ({ ok: true, environment, secretScope: detail.secretScope,
        targetLinks: [{ ...link, machines: [machineId], members: [{ ...link.members[0]!, machineId, installationId }] }],
        pendingDeploy: { t: 'plain', v: { sourceIntent: retained, requestKey: input.requestKey,
            targetLinkId: link.id, actionOperationId: operationId, ...(sourceMethod ? { sourceMethod } : {}),
            ...(services ? { services } : {}) } },
        pendingAdmission: { requesterAccountId: accountId, serverId, requestKey: input.requestKey,
            actionOperationId: operationId, controller: { machineId, installationId }, environmentRevision: environment.revision } });
    const fixture = await createActionOperationCancellationFixture({ mode: 'plain', accountId, actionId: 'deployments.deploy', actionInput: input,
        admittedMachineRole,
        deploymentCandidateSource: { id: environment.projectSourceId, revision: 1 },
        address: { serverId, machineId, operationId }, store, runner,
        async requestHttp(request) {
            const path = new URL(request.url).pathname;
            if (request.method === 'GET' && path.startsWith('/v1/artifacts/')) {
                const artifactId = decodeURIComponent(path.slice('/v1/artifacts/'.length));
                if (artifactId === candidate?.id) return { status: 200, data: candidate };
                if (artifactId !== environment.contentArtifactId && artifactId !== link.contentArtifactId) {
                    return { status: 404, data: { error: 'Artifact not found' } };
                }
                const isEnvironment = artifactId === environment.contentArtifactId;
                return { status: 200, data: { id: isEnvironment ? environment.contentArtifactId : link.contentArtifactId,
                    ownerAccountId: accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    header: encodePlainArtifactStoredContent({ kind: isEnvironment ? 'deployment-environment.v1' : 'deployment-target-link.v1', title: 'Fixture' }),
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify(isEnvironment ? { ...detail.content, definition: current } : {}) }),
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
            }
            if (request.method === 'GET' && path === `/v1/deployments/environments/${environment.id}`) return { status: 200, data: readMetadata() };
            if (request.method === 'GET' && (path.endsWith('/deployments') || path.endsWith('/domains'))) return { status: 200, data: { ok: true, items: [], nextCursor: null } };
            if (request.method === 'POST' && path.endsWith('/secret-launch-admission')) return { status: 200, data: { ok: true, grants: [] } };
            if (request.method === 'POST' && path === '/v1/artifacts') {
                const content = readCarrierMutation(request.body);
                candidatePublications.push(content);
                candidate = { ...content, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
                    encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
                return { status: 200, data: { id: candidate.id, headerVersion: 1, bodyVersion: 1 } };
            }
            if (request.method === 'POST' && candidate && path === `/v1/artifacts/${candidate.id}`) {
                const content = readCarrierMutation(request.body);
                const { headerVersion, bodyVersion } = z.object({ headerVersion: z.number(), bodyVersion: z.number() }).parse(candidate);
                expect(content).toMatchObject({ expectedHeaderVersion: headerVersion, expectedBodyVersion: bodyVersion });
                candidatePublications.push(content);
                candidate = { ...candidate, header: content.header, body: content.body,
                    headerVersion: headerVersion + 1, bodyVersion: bodyVersion + 1 };
                return { status: 200, data: { success: true, headerVersion: candidate.headerVersion, bodyVersion: candidate.bodyVersion } };
            }
            unexpectedRequests.push(`${request.method} ${path}`);
            return undefined;
        },
    });
    installationId = fixture.installation.installationId;
    // A daemon has a stored profile of its Home; the native target keeps its files under that Home's id.
    await adoptServerProfileHomeConnectionDescriptor({ observation: 'exact', createIfMissing: true, expectedProfileId: serverId,
        descriptor: { v: 1, homeServerIdentityId: serverId, canonicalServerUrl: 'https://cancel-home.invalid', revision: 1,
            endpoints: [{ kind: 'https', url: 'https://cancel-home.invalid' }] } });
    const mounted = await createAdmittedPluginRuntimeFixture({ happyHomeDir: configuration.happyHomeDir,
        controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
    let fresh: Awaited<ReturnType<typeof fixture.prepareRoot>> = null;
    const previousPath = process.env.PATH;
    try {
        const docker = await createOwnServerDockerBoundary(directory);
        const selectedImage = await docker.registerImage('app', 'retained');
        const latestImage = await docker.registerImage('app', 'latest');
        retained = document(selectedImage.registryReference!, 1);
        current = document(latestImage.registryReference!, 2);
        // With the same Source, omission must retain the admitted Upload choice;
        // this native target then refuses Upload at its own method boundary.
        if (sourceMethod === 'upload' && requestedSourceMethod === undefined) current = retained;
        if (services) {
            const sidecarImage = await docker.registerImage('sidecar', 'retained');
            current = retained = document(selectedImage.registryReference!, 1, sidecarImage.registryReference!);
        }
        vi.stubEnv('PATH', `${directory}${delimiter}${previousPath ?? ''}`);
        fresh = await fixture.prepareRoot();
        expect(fresh, JSON.stringify(fixture.diagnostics)).not.toBeNull();
        if (!fresh) throw new Error('Fresh requester unavailable');
        const requester = readRequesterAccountActionContext(fresh.authorization);
        if (!requester) throw new Error('Fresh requester custody unavailable');
        const runtime = createOwnServerDeploymentRuntimeForHost({
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const),
            credentials: requester.credentials, serverId,
            serverHttpBaseUrl: requester.serverHttpBaseUrl, machineId,
            acquirePluginRuntimeRegistryLease: async () => mounted.lease });
        const deps = createDaemonDeploymentActionDeps({
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const),
            credentials: requester.credentials, serverId,
            serverHttpBaseUrl: requester.serverHttpBaseUrl, machineId, runtime });
        const context: ActionExecutorContext = { authority: 'present_user', actionCaller: { kind: 'ui' }, serverId,
            externalActionExecutionAuthorization: fresh.authorization, originalActionEnvelope: fixture.envelope };
        if (sourceMethod === undefined) {
            const artifacts = createAccountArtifactStore({ credentials: requester.credentials,
                getAccountEncryptionMode: async () => 'plain' });
            // Read the real retained envelope through its Account Artifact codec;
            // native recovery must preserve absence rather than invent platform Git.
            const recovered = await readCompactPendingDeploymentRecovery({ input, context,
                scope: { accountId, machineId }, custody: { serverId, installationId }, read: async () => readMetadata(),
                readResource: id => runWithServerHttpBaseUrl(requester.serverHttpBaseUrl, () => artifacts.readForUpdate(id,
                    { prepareRecipients: false, includeSharedAudience: false })), assertCurrent: async () => {} });
            expect(recovered).toMatchObject({ captured: { sourceIntent: retained } });
            expect(recovered?.captured.sourceMethod).toBeUndefined();
        }
        const result = await deps.prepareDeploymentAction({ actionId: 'deployments.deploy', input, context });
        if (!('expectedError' in row)) {
            expect(candidatePublications, JSON.stringify({ result, unexpectedRequests })).toHaveLength(2);
            const { body } = z.object({ body: z.string() }).parse(
                decodePlainArtifactStoredContent(String(candidatePublications[1]!.body)));
            expect(JSON.parse(body)).toMatchObject({ sourceIntent: retained, services,
                images: [{ service: 'app', manifestDigest: selectedImage.manifestDigest }] });
            return;
        }
        expect(candidatePublications).toEqual([]);
        // Manage reaches retained-pin correspondence and the native method
        // boundary. Use cannot request an explicit source method. The older
        // retained source conflicts with the current content revision; the
        // captured Git method is unsupported by this native target. Neither
        // may silently prepare the latest stored definition instead.
        expect(result).toMatchObject({ ok: false, errorCode: row.expectedError });
        expect(await docker.readInvocations()).toEqual([]);
    } finally {
        await fresh?.dispose();
        await mounted.dispose();
        if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
        await rm(directory, { recursive: true, force: true });
    }
});
