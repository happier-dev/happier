import { machineRowKeysFixture, installationXWingPublicKeyFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { afterEach, describe, expect, it } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { deliverAdmittedExternalActionRoot } from './externalActionExecutionAuthorization';

const origin = 'http://home.test';
const target = { kind: 'machine' as const, machineId: 'owner-machine' };
const clientActionBinding = { pluginId: 'com.acme.design', pluginVersion: '1.2.3', contributionLocalId: 'read',
  occurrenceId: 'requester-account', sourceCustody: { kind: 'account_release' as const, pluginId: 'com.acme.design', version: '1.2.3',
    archiveDigestSha256: `sha256:${'a'.repeat(64)}` } };
const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId: 'session-child', target,
  input: { action: { pluginId: 'com.acme.design', localId: 'repo-read' }, input: { path: 'work.json' } },
  pluginInvocation: { kind: 'clientPluginAction', clientActionBinding } });
const sessionActionOrigin = { v: 1, caller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 },
  sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'session-child' };
// The requester's Session child on the owner's Machine, as Home signs it.
const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'session-root', binding: {
  serverIdentityId: 'srv_home', accountId: 'requester', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
  machineId: target.machineId, installationId: 'owner-installation', actionId: 'action.invoke', requestId: 'session-child', target,
  contributedActionId: 'com.acme.design/actions/repo-read', accountEncryptionMode: 'plain',
  requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  sessionActionOrigin, sessionActionSource: { machineId: 'requester-machine', installationId: 'requester-installation' },
  sessionPluginChild: clientActionBinding,
} });
const installationKeys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(31));
const credentials = { token: 'requester-token', encryption: null };

let restore: (() => void) | undefined;
afterEach(() => { restore?.(); restore = undefined; });

// Only Home's HTTP boundary is faked; the deliverer's custody decision runs for real.
async function home(installed: Readonly<{ installationId: string; custodianAccountId: string }>) {
  const app = fastify();
  const relayed: unknown[] = [];
  app.get('/v1/machines/:machineId', async () => ({ machine: {
    id: target.machineId, installationId: installed.installationId, kind: 'persistent', revokedAt: null, replacedByMachineId: null,
    managedMachineRef: null, active: true, runnerClaim: null, runnerContentKeyBinding: null, dataEncryptionKey: null,
    ...machineRowKeysFixture(installationKeys, installed.installationId),
    access: { custodian: { accountId: installed.custodianAccountId, displayName: 'Owner' }, role: 'use', resourceMode: 'plain',
      accessState: 'ready' },
  } }));
  app.post('/*', async (request, reply) => { relayed.push(request.body); return reply.code(503).send({ error: 'stop' }); });
  await app.ready();
  restore = installAxiosFastifyAdapter({ app, origin });
  return relayed;
}

describe('deliverAdmittedExternalActionRoot for a Session plugin child', () => {
  it('seals the requester’s Account context to the installed receiver, never relaying the child without it', async () => {
    const sealed: Uint8Array[] = [];
    const deliver = (seal?: boolean) => deliverAdmittedExternalActionRoot({ envelope, credentials, serverHttpBaseUrl: origin,
      isCurrent: async () => true,
      authorization: seal === undefined ? authorization : { ...authorization, requesterAccountProjection: {
        accountId: 'requester', serverId: 'home', accountEncryptionMode: 'plain',
        projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain' }),
        isCurrent: async () => true, readArtifact: async () => null,
        sealRequesterAccountContext: async (input) => {
          sealed.push(input.installationXWing.publicKey);
          const { binding } = input.authorization;
          if (!('installationId' in binding) || !binding.installationId) throw new Error('Expected an installation-bound root');
          return { ...input.authorization, requesterAccountContext: { kind: 'installation_sealed_v1',
            installationId: binding.installationId, ciphertext: 'sealed' } };
        },
      } } });

    // No requester projection: the child fails closed before it reaches Home.
    const unsealedRelay = await home({ installationId: 'owner-installation', custodianAccountId: 'owner' });
    expect(await deliver()).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
    expect(unsealedRelay).toEqual([]);
    restore?.();

    // A replaced installation or another custodian never receives the sealed context.
    for (const installed of [{ installationId: 'other-installation', custodianAccountId: 'owner' },
      { installationId: 'owner-installation', custodianAccountId: 'someone-else' }]) {
      const relay = await home(installed);
      expect(await deliver(true)).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      expect(relay).toEqual([]);
      restore?.();
    }
    expect(sealed).toEqual([]);

    // The exact installed receiver: the relayed root carries the requester context sealed to its key.
    const relay = await home({ installationId: 'owner-installation', custodianAccountId: 'owner' });
    await deliver(true);
    expect(sealed).toEqual([installationXWingPublicKeyFixture(installationKeys.publicKey)]);
    expect(relay).toHaveLength(1);
    expect(relay[0]).toMatchObject({ executionAuthorization: { binding: { sessionPluginChild: clientActionBinding },
      requesterAccountContext: { kind: 'installation_sealed_v1', installationId: 'owner-installation' } } });
  });
});
