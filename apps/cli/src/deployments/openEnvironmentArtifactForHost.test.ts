import { describe, expect, it } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema, projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';

import { isDeploymentDomainChildActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { ArtifactEncryptionMaterialUnavailableError } from '@/api/artifacts/accountArtifactStore';
import { resolveActionFailureMessage } from '@/cli/commands/session/shared/projectCliActionFailure';
import { projectDeploymentFailure } from './deploymentFailure';
import { explainEnvironmentLockedForAnotherPerson, openEnvironmentArtifactWithCustodianFallback } from './openEnvironmentArtifactForHost';
import { readDeploymentEnvironmentForHost } from './readEnvironmentForHost';

const askOwner = 'Your Team can make changes here, but the encrypted Environment can’t be opened for you yet. Ask its owner to do this. To let you deploy, they can also choose again who may deploy here.';

const shareProject = 'This computer belongs to somebody else and can’t open your encrypted Environment. Share the Project with its owner, then deploy again.';

/** The change as the Home admitted it: who asked, on whose computer, for which Action. */
function admitted(accountId: string, actionId: string): ActionExecutorContext {
    const environment = { serverId: 'home', environmentId: 'environment', expectedRevision: 1, requestKey: 'request' };
    const input = actionId === 'deployments.domains.add'
        ? { ...environment, domainId: 'domain', targetLinkId: 'link', expectedTargetLinkRevision: 1,
            contentArtifactId: 'content', contentHeaderVersion: 1, contentBodyVersion: 1 }
        : { ...environment, domainId: 'domain', expectedDomainRevision: 1 };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture', binding: {
        accountId, custodianAccountId: 'computer-owner', authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'home', accountEncryptionMode: 'e2ee', machineId: 'machine', installationId: 'installation',
        actionId, requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
        ...(isDeploymentDomainChildActionIdV1(actionId) ? { environmentId: 'environment', deploymentChildRoot: true,
            deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(actionId, input) } : {}),
    } });
    return { externalActionExecutionAuthorization: authorization };
}
async function open(accountId: string, actionId: string, openAsRequester: () => Promise<null>) {
    const context = admitted(accountId, actionId);
    return await openEnvironmentArtifactWithCustodianFallback({ artifactId: 'environment', serverId: 'home',
        serverHttpBaseUrl: 'https://home.test', context, openAsRequester, assertRequesterCurrent: async () => {},
        onAuthorityChanged: () => { throw new Error('unexpected custodian fallback'); } }).catch((error: unknown) => error);
}
const locked = async () => { throw new ArtifactEncryptionMaterialUnavailableError(); };

describe('an encrypted Environment that cannot be opened for the person who changes it', () => {
    it.each(['deployments.deploy', 'deployments.promote', 'deployments.rollback',
        'deployments.domains.verify', 'deployments.domains.add', 'deployments.domains.remove'])('tells a Team member to ask the owner (%s)', async actionId => {
        const refused = await open('member', actionId, locked);
        const failure = projectDeploymentFailure('artifact_encryption_material_unavailable', refused);
        expect(failure).toMatchObject({ ok: false, errorCode: 'artifact_encryption_material_unavailable', effectAttempted: false,
            details: { remedy: askOwner } });
        expect(resolveActionFailureMessage(failure.error, failure.failureCause, failure.errorCode, failure.details)).toBe(askOwner);
    });

    it.each([
        ['the owner deploys', 'computer-owner', 'deployments.deploy'],
        ['a member stops and removes it', 'member', 'deployments.teardown'],
    ])('keeps the plain refusal when %s', async (_name, accountId, actionId) => {
        expect(await open(accountId, actionId, locked)).toBeInstanceOf(ArtifactEncryptionMaterialUnavailableError);
    });

    it.each([
        ['asks for the owner on another person\u2019s computer', 'member', askOwner],
        ['keeps the plain refusal on the person\u2019s own computer', 'computer-owner', undefined],
    ])('%s, whoever\u2019s computer admitted the address change', (_name, installed, remedy) => {
        const token = `e30.${Buffer.from(JSON.stringify({ sub: installed })).toString('base64url')}.fixture`;
        const refused = explainEnvironmentLockedForAnotherPerson(new ArtifactEncryptionMaterialUnavailableError(),
            admitted('computer-owner', 'deployments.domains.add'), { token, encryption: null });
        expect(refused instanceof ArtifactEncryptionMaterialUnavailableError).toBe(!remedy);
        if (remedy) expect(refused).toMatchObject({ details: { remedy } });
    });

    it.each([
        ['to share the Project when the Environment is their own', 'deployments.deploy', { kind: 'account', accountId: 'member' }, shareProject],
        ['to ask the owner when it is another person\u2019s', 'deployments.deploy', { kind: 'account', accountId: 'somebody' }, askOwner],
        ['to ask the owner when it is their Team\u2019s', 'deployments.deploy', { kind: 'team', teamId: 'team' }, askOwner],
        // This computer's own keys open an Environment for a deployment only, so sharing would not help here.
        ['what an address change said before', 'deployments.domains.verify', { kind: 'account', accountId: 'member' }, askOwner],
    ] as const)('tells the person %s', async (_name, actionId, owner, remedy) => {
        const { environment } = createDeploymentEnvironmentDetailV1();
        const context = admitted('member', actionId);
        await expect(readDeploymentEnvironmentForHost({ environmentId: environment.id, context }, {
            readMetadata: async () => ({ ok: true, environment: { ...environment, owner }, targetLinks: [] }),
            open: async () => { throw explainEnvironmentLockedForAnotherPerson(new ArtifactEncryptionMaterialUnavailableError(), context); },
            assertCurrent: async () => {},
        })).rejects.toMatchObject({ errorCode: 'artifact_encryption_material_unavailable', effectAttempted: false, details: { remedy } });
    });

    it('keeps another cause of a member\u2019s failed deploy as it is', async () => {
        const offline = new Error('offline');
        expect(await open('member', 'deployments.deploy', async () => { throw offline; })).toBe(offline);
    });
});
