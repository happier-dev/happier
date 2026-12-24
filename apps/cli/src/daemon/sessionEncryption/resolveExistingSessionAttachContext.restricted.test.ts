import { randomBytes } from 'node:crypto';
import fastify from 'fastify';
import { expect, it } from 'vitest';

import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { encodeBase64, encrypt } from '@/api/encryption';
import { withRestrictedMachineStartupClient } from '@/daemon/testkit/restrictedMachineStartup.testkit';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

import { resolveExistingSessionAttachContext } from './resolveExistingSessionAttachContext';

it('refuses to resume on an enrolled Restricted Machine with a Session key only its Home vouches for', async () => {
  await withRestrictedMachineStartupClient(async (installation) => {
    const sessionId = 'installed-session';
    const scope = {
      v: 1 as const, homeId: 'srv_cliFixture', machineId: 'installed-machine', installationId: installation.installationId,
    };
    const accountId = 'installed-account';
    const payload = {
      sub: accountId, sid: 'installed-sign-in', restrictedMachine: scope,
      provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
    };
    const token = `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const expected = {
      ...scope, accountId,
      installationEd25519Pk: installation.installationEd25519Pk,
      installationXWingPk: installation.installationXWingPk,
    };
    const recoverySecret = randomBytes(32);
    const accountMlDsa65PublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
    const accountMlDsa65Pk = Buffer.from(accountMlDsa65PublicKey).toString('base64url');
    const binding = await signMachineInstallationBindingV1({ payload: expected, recoverySecret, accountMlDsa65Pk, randomBytes });
    if (!binding) throw new Error('Missing fixture installation binding');
    await installation.install({ binding, token, accountMlDsa65PublicKey });

    const dataKey = new Uint8Array(randomBytes(32));
    const envelope = await sealMachineInstallationDataKeyEnvelopeV1({
      dataKey, binding, expected, accountMlDsa65Pk, scope: { purpose: 'session', sessionId }, randomBytes,
    });
    if (!envelope) throw new Error('Missing fixture Session envelope');
    const metadata = { flavor: 'codex', path: '/tmp/installed-session', codexSessionId: 'resume-on-installation' };
    const agentState = { controlledByUser: true };
    const session = createSessionRecordFixture({
      id: sessionId, seq: 42, encryptionMode: 'e2ee',
      metadata: encodeBase64(encrypt(dataKey, 'dataKey', metadata)), metadataVersion: 7,
      agentState: encodeBase64(encrypt(dataKey, 'dataKey', agentState)), agentStateVersion: 3,
    });
    const detailPath = `/v2/sessions/${sessionId}`;
    const currentnessPath = '/v1/account/encryption/currentness';
    const paths: string[] = [];
    const app = fastify();
    try {
      app.addHook('onRequest', async (request, reply) => {
        paths.push(`${request.method} ${request.url}`);
        if (request.headers.authorization !== `Bearer ${token}`) {
          return reply.code(401).send({ error: 'not_authenticated' });
        }
      });
      app.get(detailPath, async () => ({ session, accessKey: { machineEnvelope: encodeBase64(envelope) } }));
      app.get(currentnessPath, async (_request, reply) => reply.code(403).send({ error: 'present_user_required' }));
      const origin = await app.listen({ host: '127.0.0.1', port: 0 });
      await runWithServerHttpBaseUrl(origin, async () => {
        await expect(resolveExistingSessionAttachContext({ token, sessionId, credentials })).resolves.toEqual({
          ok: false, reason: 'restricted_machine_session_requires_trusted_fork',
        });
        expect(paths).toEqual([]);
      });
    } finally {
      await app.close();
    }
  });
});
