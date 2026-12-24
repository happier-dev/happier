import { describe, expect, it } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { StoredCredentials } from '@/persistence';
import { admitAcceptedWorkflowRunAuthorization } from './acceptedWorkflowRunAuthorization';
import { projectInstalledCredentialsForCall } from './requesterAccountActionProjection';

const installed: StoredCredentials = { token: 'installed-sign-in', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) } };

const tokenRoot = () => ExternalActionExecutionAuthorizationV1Schema.parse({
  v: 1,
  token: 'signed-execution',
  binding: {
    serverIdentityId: 'srv_home', accountId: 'account-owner', principalId: 'account-owner',
    credentialId: '11111111-1111-4111-8111-111111111111', grant: API_TOKEN_FULL_GRANT_V1,
    accountEncryptionMode: 'e2ee', machineId: 'machine-a', installationId: 'installation-a',
    custodianAccountId: 'account-owner', actionId: 'action.invoke', requestId: 'request',
    requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine-a' },
  },
});

describe('API-token roots on an encrypted Account', () => {
  it('lend the Machine keys only to the accepted Run root that was registered, not to a direct call with the same shape', () => {
    const runRoot = admitAcceptedWorkflowRunAuthorization(tokenRoot(), 'run');
    const directCall = tokenRoot();
    expect(directCall).toEqual(runRoot);

    expect(projectInstalledCredentialsForCall(installed, runRoot)).toBe(installed);
    const refused = projectInstalledCredentialsForCall(installed, directCall);
    expect(refused).toMatchObject({ token: 'installed-sign-in', encryption: null,
      encryptionUnavailable: { errorCode: 'client_required' } });
  });
});
