import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { encodePlainArtifactStoredContent, ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { executeDeploymentAction } from '@happier-dev/protocol/actions/executor/deploymentAction';
import { computeExternalActionRequestEnvelopeDigestV1, getActionSpec } from '@happier-dev/protocol/actions';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    DEPLOYMENT_PREVIEW_ARTIFACT_READ_HEADER_V1, DeploymentEnvironmentListHttpResultV1Schema, DeploymentEnvironmentListInputV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
} from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { createProjectAccountRowReaderV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { decodeBase64 } from 'privacy-kit';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { createArtifact } from '../../../server/sources/app/artifacts/artifactWriteService';
import { auth } from '../../../server/sources/app/auth/auth';
import { createProjectSourceInTx } from '../../../server/sources/app/projects/sources/projectSourceService';
import { db } from '../../../server/sources/storage/db';
import { inTx } from '../../../server/sources/storage/inTx';
import { createDeploymentSocketHome } from '../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';
import { createOwnServerDeploymentRuntimeForHost } from './targets/ownServer/ownServerDeploymentHostRuntime';

const actionId = DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1;
const sha = '9f2c1a7d4b6e08f3a5c9d2e1b0847af63d5c1e29';
const repository = { kind: 'github', deployment: 'https://github.com', repository: 'fixture/app' } as const;

it('opens the signed Session preview list and denies a foreign serving receipt', async () => {
    let sourceSession: { accountId: string; sessionId: string; machineId: string } | undefined;
    const home = await createDeploymentSocketHome({
        configureApp(app) {
            app.resolveCurrentSessionMachine = async request => request.accountId === sourceSession?.accountId
                && request.sessionId === sourceSession?.sessionId ? sourceSession.machineId : null;
        },
    });
    try {
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requesterToken = await auth.createToken(requester.id, undefined, { kind: 'account', authority: 'present_user',
            signIn: { none: 'readiness' }, authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
        await db.machineGrant.create({ data: { machineId: home.machineId, principalKind: 'account',
            accountId: requester.id, accessLevel: 'admin', createdByAccountId: home.accountId } });
        const session = await db.session.create({ data: { accountId: requester.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        sourceSession = { accountId: requester.id, sessionId: session.id, machineId: home.machineId };
        await db.accessKey.create({ data: { accountId: requester.id, machineId: home.machineId, sessionId: session.id, data: 'source' } });
        const content = async (accountId: string, kind: string, body: unknown) => {
            const saved = await createArtifact({
                actorUserId: accountId, artifactId: randomUUID(), kind: `v1:other:${kind}`,
                header: decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Preview fixture' })),
                body: decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(body) })),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!saved.ok) throw new Error(saved.error);
            return { contentArtifactId: saved.artifact.id, contentHeaderVersion: saved.artifact.headerVersion,
                contentBodyVersion: saved.artifact.bodyVersion };
        };
        const preview = async (accountId: string) => {
            const source = await inTx(tx => createProjectSourceInTx(tx, accountId,
                { serverId: home.serverId, requestKey: randomUUID(), name: 'Preview source', audience: [] }));
            if (!source.ok) throw new Error(source.error);
            const base = { projectSourceId: source.source.id, createdByAccountId: accountId,
                protection: 'nonProduction', deployerMode: 'managers' };
            const definition = { kind: 'repository', ref: sha, compose: { path: 'compose.yaml', services: ['app'], profiles: [] } };
            const environmentContent = { name: 'Preview', retainPreviousDeployments: 1, definition, bindings: [] };
            const template = await db.deploymentEnvironment.create({ data: { ...base, purpose: 'standard',
                ...await content(accountId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, environmentContent) } });
            const linkBase = { createdByAccountId: accountId, role: 'runtime', sourceKind: 'host',
                hostTargetId: 'own-server', targetKind: 'ownServer' };
            const templateLink = await db.deploymentTargetLink.create({ data: { ...linkBase, environmentId: template.id,
                state: 'configured', ...await content(accountId, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, {}) } });
            const child = await db.deploymentEnvironment.create({ data: { ...base, purpose: 'preview', previewTemplateEnvironmentId: template.id,
                previewRepositoryId: source.source.id, previewPullRequestId: '142', previewTargetLinkId: templateLink.id,
                ...await content(accountId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, { ...environmentContent, previewProvenance: {
                    v: 1, templateEnvironmentId: template.id, runtimeTargetLinkId: templateLink.id, repository,
                    pullRequestId: '142', pullRequestNumber: 142, author: { id: 'author', login: 'author' }, headRepository: repository,
                } }) } });
            const link = await db.deploymentTargetLink.create({ data: { ...linkBase, environmentId: child.id, state: 'deployed',
                ...await content(accountId, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, {}),
                machines: { create: { machineId: home.machineId, installationId: home.installationId, position: 0, state: 'active' } } } });
            const receipt = await db.deployment.create({ data: { environmentId: child.id, targetLinkId: link.id, operation: 'deploy',
                state: 'succeeded', requestedAt: new Date(1), startedAt: new Date(2), settledAt: new Date(3),
                requestedByAccountId: accountId, requestKey: randomUUID(), actionOperationId: randomUUID(),
                ...await content(accountId, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, {
                    sourceIntent: { kind: 'repository', projectSourceId: source.source.id, sourceRevision: 1, sha,
                        compose: definition.compose, pullRequestHead: { number: 142 } },
                    machines: [home.machineId], buildMachineId: home.machineId, onFailure: 'rollbackAll', images: [], machineResults: [], steps: [],
                }) } });
            await db.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: receipt.id } });
            await db.deploymentEnvironment.update({ where: { id: child.id }, data: { runtimeTargetLinkId: link.id } });
            return { template, child, receipt };
        };
        const owned = await preview(requester.id);
        const other = await preview(home.accountId);
        const input = { serverId: home.serverId, projectSourceId: owned.child.projectSourceId,
            previewTemplateEnvironmentId: owned.template.id, projection: 'previewHead' } as const;
        const requestId = randomUUID();
        const target = { kind: 'machine', machineId: home.machineId } as const;
        const carrier = await auth.mintExternalActionExecutionAuthorization({
            accountId: requester.id, authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch }, actionId,
            serverIdentityId: home.serverId, machineId: home.machineId, target, requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, target, requestId, input }),
            sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
                sourceTurnId: 'list-preview-turn', callerPermissionMode: null, requestId },
            sessionActionSource: { machineId: home.machineId, installationId: home.installationId },
        }, { input, resolveCurrentSessionMachine: async () => home.machineId });
        // Requester custody is process-local and stays outside the strict signed wire carrier.
        Object.defineProperty(carrier, 'requesterAccountProjection', {
            value: {
                accountId: requester.id, serverId: home.serverId, accountEncryptionMode: 'plain',
                projectAccountRowCipher: createProjectAccountRowReaderV1({ mode: 'plain' }),
                isCurrent: async () => true,
                readArtifact: async () => { throw new Error('The deployment Artifact store owns content reads'); },
            },
            enumerable: false,
        });
        const authorization = await projectExternalActionRequesterHttpAuthorization({
            authorization: carrier,
            target, serverId: home.serverId, serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl,
            installationId: home.installationId, privateKey: home.keys.secretKey, rootAdmitted: true,
        });
        if (!authorization?.requesterHttpProjection) throw new Error('Missing signed requester HTTP port');
        const host = { credentials: { token: requesterToken, encryption: null },
            installedCredentials: { token: home.token, encryption: null }, serverId: home.serverId,
            serverHttpBaseUrl: home.baseUrl, machineId: home.machineId,
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const) };
        const deps = createDaemonDeploymentActionDeps({ ...host, runtime: createOwnServerDeploymentRuntimeForHost(host) });
        const context = { surface: 'agent', authority: 'account_automation', serverId: home.serverId,
            actionRequestId: requestId, actionCaller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
            externalActionExecutionAuthorization: authorization } as const;
        const { projection: _projection, ...query } = input;
        const metadata = await executeDeploymentAction(actionId, query, context, deps, undefined, { environmentListProjection: 'metadata' });
        expect(metadata).toMatchObject({ ok: true, result: { ok: true, servingDeployments: [{ id: owned.receipt.id }] } });

        const result = await executeDeploymentAction(actionId, input, context, deps);
        expect(result).toMatchObject({ ok: true, result: { ok: true, servingDeployments: [{
            id: owned.receipt.id, previewHead: { templateEnvironmentId: owned.template.id, pullRequestId: '142', deployedSha: sha },
        }] } });

        const { requesterHttpProjection } = authorization;
        const signedGet = async (path: string, extraHeaders?: Readonly<Record<string, string>>) => {
            const headers = await requesterHttpProjection.createRequestHeaders({ effectActionId: actionId, method: 'GET', path });
            if (!headers) throw new Error('Expected the signed requester to reach Home');
            return fetch(new URL(path, home.baseUrl), { headers: { ...Object.fromEntries(Object.entries(headers)), ...extraHeaders } });
        };
        const { serverTransport } = getActionSpec(actionId);
        if (!serverTransport) throw new Error('Missing Environment list transport');
        const list = bindHomeDomainHttpRequestV1({ transport: serverTransport, inputSchema: DeploymentEnvironmentListInputV1Schema, input });
        const response = await signedGet(list.path);
        expect(response.status).toBe(200);
        const page = DeploymentEnvironmentListHttpResultV1Schema.parse(await response.json());
        if (!page.ok || !page.previewArtifactReadAdmissions) throw new Error('Home did not admit the selected preview content');
        const admissions = new Map(page.previewArtifactReadAdmissions.map(row => [row.artifactId, row.admission]));
        const receiptId = owned.receipt.contentArtifactId!;
        expect([...admissions.keys()].sort()).toEqual([owned.child.contentArtifactId, receiptId].sort());
        const receiptAdmission = admissions.get(receiptId)!;
        const refused = await signedGet(`/v1/artifacts/${encodeURIComponent(other.receipt.contentArtifactId!)}`,
            { [DEPLOYMENT_PREVIEW_ARTIFACT_READ_HEADER_V1]: receiptAdmission });
        expect([401, 403, 404]).toContain(refused.status);
        expect(await refused.json()).not.toHaveProperty('body');

        const defaultMetadata = await executeDeploymentAction(actionId,
            { serverId: home.serverId, previewTemplateEnvironmentId: owned.template.id }, context, deps, undefined,
            { environmentListProjection: 'metadata' });
        expect(defaultMetadata).toMatchObject({ ok: true, result: { ok: true, servingDeployments: [{ id: owned.receipt.id }] } });
    } finally {
        await home.close();
    }
}, 180_000);
