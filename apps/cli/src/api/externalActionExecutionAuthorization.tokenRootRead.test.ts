import { installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { describe, expect, it } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import { projectExternalActionRequesterHttpAuthorization, resolveExternalActionServerRequestHeaders } from './externalActionExecutionAuthorization';

const keys = installationKeyPairFixture(new Uint8Array(32).fill(21));
const target = { kind: 'machine' as const, machineId: 'token-machine' };
const currentnessPath = '/v1/account/encryption/currentness';
const root = ExternalActionExecutionAuthorizationV1Schema.parse({
  v: 1, token: 'token-root-proof', binding: {
    accountId: 'requester', principalId: 'requester', credentialId: 'token-credential', grant: API_TOKEN_FULL_GRANT_V1,
    serverIdentityId: 'srv_token_home', machineId: target.machineId, custodianAccountId: 'installed',
    installationId: 'installation', actionId: 'action.invoke', requestId: 'token-request',
    requestEnvelopeDigest: 'e'.repeat(43), target, accountEncryptionMode: 'plain',
  },
});

describe('an API-token root reads Home as its own verified request', () => {
  const read = (authorization: typeof root, input: { method?: string; body?: unknown; effectActionId?: string } = {}) =>
    resolveExternalActionServerRequestHeaders({
      context: { externalActionExecutionAuthorization: authorization } as never,
      effectActionId: input.effectActionId ?? 'action.invoke', method: input.method ?? 'GET', path: currentnessPath,
      ...(input.body === undefined ? {} : { body: input.body }),
      daemonToken: 'installed-daemon-token', serverIdentityId: 'srv_token_home',
      privateKey: keys.secretKey, installationId: 'installation',
    });

  it('signs the root\'s own bodyless read with its admitted target when its Session child cleared the routing target', async () => {
    const admitted = await projectExternalActionRequesterHttpAuthorization({ authorization: root, target, serverId: 'home',
      serverIdentityId: 'srv_token_home', serverHttpBaseUrl: 'https://home.test', installationId: 'installation',
      privateKey: keys.secretKey, rootAdmitted: true });
    if (!admitted) throw new Error('The token root was not admitted for Home reads');
    const signed = read(admitted);
    expect(signed).toMatchObject({ ok: true });
    if (!('headers' in signed)) throw new Error('Expected signed headers');
    expect(JSON.stringify(signed.headers)).not.toContain('installed-daemon-token');
    expect(Object.keys(signed.headers).some(name => name.toLowerCase() === 'authorization')).toBe(false);
    // Another root effect, a write, or an unadmitted copy of the root stays refused.
    expect(read(admitted, { effectActionId: 'session.stop' })).toMatchObject({ ok: false, reason: 'target_missing' });
    expect(read(admitted, { method: 'POST', body: {} })).toMatchObject({ ok: false, reason: 'target_missing' });
    expect(read(root)).toMatchObject({ ok: false, reason: 'target_missing' });
    expect(verifyExternalActionMachineRequestV1).toBeTypeOf('function');
  });
});
