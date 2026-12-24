import { describe, expect, it } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecutorContext } from '@happier-dev/protocol';

import { ArtifactEncryptionMaterialUnavailableError } from '@/api/artifacts/accountArtifactStore';
import { resolveActionFailureMessage } from '@/cli/commands/session/shared/projectCliActionFailure';
import { projectDeploymentFailure } from './deploymentFailure';
import { openEnvironmentArtifactWithCustodianFallback } from './openEnvironmentArtifactForHost';

const askOwner = 'Your Team can deploy here, but the encrypted Environment can’t be opened for you yet. Ask its owner to deploy.';

/** Runs the opener as the Home admitted it: who asked, on whose computer, for which Action. */
async function open(accountId: string, actionId: string, openAsRequester: () => Promise<null>) {
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture', binding: {
        accountId, custodianAccountId: 'computer-owner', authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'home', accountEncryptionMode: 'e2ee', machineId: 'machine', installationId: 'installation',
        actionId, requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
    } });
    const context: ActionExecutorContext = { externalActionExecutionAuthorization: authorization };
    return await openEnvironmentArtifactWithCustodianFallback({ artifactId: 'environment', serverId: 'home',
        serverHttpBaseUrl: 'https://home.test', context, openAsRequester, assertRequesterCurrent: async () => {},
        onAuthorityChanged: () => { throw new Error('unexpected custodian fallback'); } }).catch((error: unknown) => error);
}
const locked = async () => { throw new ArtifactEncryptionMaterialUnavailableError(); };

describe('an encrypted Environment that cannot be opened for the person who deploys', () => {
    it.each(['deployments.deploy', 'deployments.promote', 'deployments.rollback'])('tells a Team member to ask the owner (%s)', async actionId => {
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

    it('keeps another cause of a member\u2019s failed deploy as it is', async () => {
        const offline = new Error('offline');
        expect(await open('member', 'deployments.deploy', async () => { throw offline; })).toBe(offline);
    });
});
