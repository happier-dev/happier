import { expect, it, vi } from 'vitest';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { executeDeploymentAction } from '@happier-dev/protocol/actions/executor/deploymentAction';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactReadHeadersBatchInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { deploymentArtifactReadFailureV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { MachineNativeEffectAdmissionError } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { refuseDeploymentArtifactRead } from './deploymentFailure';
import { createDeploymentArtifactHeaderReader } from './readArtifactHeadersForHost';
import { resolveEnvironmentDeploymentFactForHost } from './secrets/deploymentFacts';
import { admitDeploymentTargetCredentialPrincipalForHost } from './targets/admitDeploymentTargetCredentialPrincipalForHost';
import { resolveOwnServerDataServiceDeclarationForHost } from './targets/ownServer/dataQueryScope';

it('security: retains requester artifact authority refusal in the Action result', async () => {
    const read = createDeploymentArtifactHeaderReader({ serverHttpBaseUrl: 'https://home.invalid', assertCurrent: async () => {} });
    let caught: unknown;
    try { await read(['artifact'], {}); } catch (error) { caught = error; }
    expect(normalizeActionExecutorThrownError(caught)).toMatchObject({ errorCode: 'project_requester_authority_unavailable' });
});

it('opens an Environment page in one signed ordered header batch and leaves metadata reads alone', async () => {
    const home = 'https://home.invalid';
    const accountId = 'account-owner';
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const signal = new AbortController().signal;
    const target = { kind: 'machine', machineId: 'machine-a' } as const;
    const installationId = 'installed-daemon';
    const serverIdentityId = 'srv_home';
    const sessionId = 'requester-session';
    const requestId = 'environment-list';
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted', binding: {
        accountId, custodianAccountId: 'installed-account', authentication: { kind: 'account', tokenEpoch: 0 },
        serverIdentityId, machineId: target.machineId, installationId, accountEncryptionMode: 'plain',
        actionId: DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, requestId, requestEnvelopeDigest: 'a'.repeat(43), target,
        sessionActionSource: { machineId: target.machineId, installationId },
        sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
            sourceTurnId: 'turn', callerPermissionMode: null, requestId },
    } });
    const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'plain' });
    const accountHttp = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
        if (url === `${home}/v1/account/encryption/currentness`) return { status: 200, data: currentness };
        if (url === `${home}/v1/account/encryption`) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        throw new Error(`Unexpected Account read ${url}`);
    });
    const artifactIds = Array.from({ length: 500 }, (_, index) => `artifact-${index}`);
    const items = [...artifactIds, artifactIds[0]].map((contentArtifactId, index) =>
        createDeploymentEnvironmentHeaderV1({ id: `environment-${index}`, contentArtifactId }));
    const read = createDeploymentArtifactHeaderReader({ serverHttpBaseUrl: home, async assertCurrent() {} });
    const http = vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown, config) => {
        expect(url).toBe(`${home}/v1/artifacts/read`);
        expect(config?.signal).toBe(signal);
        expect(config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(root.token);
        expect(config?.headers?.[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe(DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1);
        expect(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]).toEqual(expect.any(String));
        const request = ArtifactReadHeadersBatchInputV1Schema.parse(body);
        return { status: 200, data: { projection: 'headers', items: request.artifactIds.map(artifactId => {
            if (artifactId === artifactIds[1]) return { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
            if (artifactId === artifactIds[2]) return { artifactId, ok: false, error: 'artifact_content_unavailable', status: 409, retryable: false };
            return { artifactId, ok: true, artifact: { id: artifactId, ownerAccountId: accountId, access: 'owner',
                encryptionMode: 'plain', publicAudience: 'none', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: `Name ${artifactId}` }),
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2 } };
        }) } };
    });
    try {
        const account = await projectRequesterAccountActionAuthorization({ authorization: root, serverIdentityId,
            bootstrap: { credentials: { token, encryption: null }, serverHttpBaseUrl: home,
                isCurrent: async () => true, getBoundSessionId: () => sessionId,
                attribution: { accountId, serverId: 'home', machineId: target.machineId, installationId } } });
        if (!account) throw new Error('Expected admitted requester Account');
        const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: account, target, serverId: 'home',
            serverIdentityId, serverHttpBaseUrl: home, installationId, privateKey: tweetnacl.sign.keyPair().secretKey, rootAdmitted: true });
        if (!authorization) throw new Error('Expected signed requester HTTP transport');
        const context = { surface: 'agent', authority: 'account_automation', signal, externalActionExecutionAuthorization: authorization } as const;
        const deps = { deploymentReadArtifactHeaders: read,
            deploymentAction: async () => ({ ok: true as const, items, nextCursor: null, coverage: 'complete' as const }) };
        const input = { serverId: 'home' };
        await expect(executeDeploymentAction(DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, input, context, deps,
            undefined, { environmentListProjection: 'metadata' })).resolves.toMatchObject({ ok: true, result: { items, coverage: 'complete' } });
        expect(http).not.toHaveBeenCalled();
        const result = await executeDeploymentAction(DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, input, context, deps);
        if (!result.ok || !result.result || typeof result.result !== 'object' || !('items' in result.result)) {
            throw new Error('Expected the projected Environment page');
        }
        expect(result.result).toMatchObject({ coverage: 'partial' });
        expect(result.result.items).toEqual(items.map((item, index) => index === 1 || index === 2 ? item
            : { ...item, name: `Name ${item.contentArtifactId}` }));
        expect(http).toHaveBeenCalledTimes(1);
        expect(http.mock.calls[0]?.[1]).toEqual({ artifactIds, projection: 'headers' });
    } finally {
        accountHttp.mockRestore();
        http.mockRestore();
    }
});

const projected = (refusal: () => unknown) => {
    try { refusal(); } catch (error) { return normalizeActionExecutorThrownError(error); }
    throw new Error('Expected a refusal');
};

it.each<[string, () => unknown, Readonly<Record<string, unknown>>]>([
    ['secret binding fact', () => resolveEnvironmentDeploymentFactForHost('commitSha' as never, {} as never),
        { errorCode: 'reference_unavailable' }],
    ['target credential principal', () => admitDeploymentTargetCredentialPrincipalForHost({
        credentialPrincipal: { kind: 'team', selection: { deliveryMode: 'relay' } } } as never, 'owner'),
        { errorCode: 'deployment_target_role_unavailable' }],
    ['own-server data scope', () => resolveOwnServerDataServiceDeclarationForHost({} as never, 'database'), { errorCode: 'target_mismatch' }],
    ['native effect admission', () => { throw new MachineNativeEffectAdmissionError('plan_changed', { operationId: 'operation', kind: 'deployments.deploy' }); },
        { errorCode: 'plan_changed', details: { actionOperationId: 'operation' } }],
    ['requester Saved Secret custody', () => resolveRequesterSavedSecretActionCustody({
        authorization: ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'signed-requester', binding: {
                serverIdentityId: 'srv_home', accountId: 'requester', custodianAccountId: 'installed',
                authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
                actionId: 'deployments.deploy', requestId: 'request', machineId: 'machine-a', installationId: 'installation-a',
                target: { kind: 'machine', machineId: 'machine-a' }, requestEnvelopeDigest: 'a'.repeat(43),
            },
        }),
        credentials: { token: 'installed', encryption: null } }), { errorCode: 'client_required' }],
    ['artifact read refusal', () => refuseDeploymentArtifactRead(deploymentArtifactReadFailureV1('header')),
        { errorCode: 'deployment_content_unavailable', failureCause: { phase: 'deployment.artifact.header' } }],
])('security: retains the %s refusal in the Action result', (_family, refusal, expected) => {
    expect(projected(refusal)).toMatchObject(expected);
});
