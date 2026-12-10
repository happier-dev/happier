import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import nacl from 'tweetnacl';
import {
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  type ExternalActionExecutionAuthorizationV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
  decodeExternalActionHttpBodyV1,
  verifyExternalActionMachineRequestV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { deriveRestrictedSpawnSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeSessionSecretGrantRequestDigestV1, sealMachineSessionSecretGrantV1,
  SessionSecretGrantRequestV1Schema } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';

import { createExternalActionAuthorizedRequestHeaders } from '@/api/externalActionExecutionAuthorization';

import { postSessionCreationRequest } from './sessionCreation';
import { readInstalledRestrictedSessionGrants } from './restrictedSessionGrantRead';

const binding = {
  serverIdentityId: 'home', accountId: 'requester', custodianAccountId: 'custodian',
  actionId: 'session.spawn_new', requestId: 'request', requestEnvelopeDigest: 'a'.repeat(64), machineId: 'machine', installationId: 'installation',
} as const;

describe('installed Restricted Session birth', () => {
  it('only opens revision-pinned Saved Secrets for the just-born Session through its signed grant read', async () => {
    const installation = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(17));
    const seed = new Uint8Array(32).fill(23);
    const recipient = await createXWingDraft11Recipient(seed);
    recipient.secretKey.fill(0);
    const sessionId = 'installed-session';
    const signed = { ...binding, target: { kind: 'machine', machineId: binding.machineId },
      accountEncryptionMode: 'plain', authentication: { kind: 'account', tokenEpoch: 1 } } as const;
    const authorization = { v: 1, token: 'fixture-action', binding: signed } satisfies ExternalActionExecutionAuthorizationV1;
    const grant = await sealMachineSessionSecretGrantV1({
      issuer: { homeId: binding.serverIdentityId, accountId: binding.accountId },
      subject: { v: 1, kind: 'session', sessionId, machineId: binding.machineId, installationId: binding.installationId,
        credential: { kind: 'savedSecret', resourceId: 'secret-resource', resourceRevision: 7 } },
      installationXWingPublicKey: recipient.publicKey, content: { kind: 'savedSecret', value: 'session-only' }, randomBytes,
    });
    let response: unknown = { ok: true, grants: [] };
    const proofs: boolean[] = [];
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const frame = decodeExternalActionHttpBodyV1(JSON.parse(Buffer.concat(chunks).toString()));
      const parsed = SessionSecretGrantRequestV1Schema.safeParse(frame?.body);
      if (frame && parsed.success && parsed.data.operation === 'read') {
        const { proof, ...body } = parsed.data;
        const signature = frame.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
        proofs.push(req.method === 'POST' && req.url === `/v1/sessions/${sessionId}/machine-secret-grants`
          && sessTargetMatches(body) && typeof signature === 'string' && verifyExternalActionMachineRequestV1({
            authorizationToken: authorization.token, effectActionId: binding.actionId, target: signed.target,
            installationId: binding.installationId, requestId: binding.requestId, method: 'POST', path: req.url,
            body: parsed.data, publicKey: installation.publicKey, signature,
          }) && verifyMachineInstallationProof({ proof, publicKey: Buffer.from(installation.publicKey).toString('base64url'),
            payload: { version: 1, accountId: binding.custodianAccountId, machineId: binding.machineId, installationId: binding.installationId,
              sessionSecretGrant: { requestBodyDigest: computeSessionSecretGrantRequestDigestV1(body) } } }));
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response));
    }).listen(0, '127.0.0.1');
    function sessTargetMatches(body: { sessionId: string; machineId: string; installationId: string }) {
      return body.sessionId === sessionId && body.machineId === binding.machineId && body.installationId === binding.installationId;
    }
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      const read = () => readInstalledRestrictedSessionGrants({ sessionId, binding,
        serverUrl: `http://127.0.0.1:${address.port}`, installationPrivateKey: Buffer.from(installation.secretKey).toString('base64url'),
        installationXWingSeed: seed, selection: [{ name: 'PROVIDER_KEY', ref: 'unused', resourceId: 'secret-resource', revision: 7 }],
        authorizeRequest: request => createExternalActionAuthorizedRequestHeaders({ ...request, authorization,
          effectActionId: binding.actionId, target: signed.target, installationId: binding.installationId, privateKey: installation.secretKey }),
      });
      await expect(read()).resolves.toBeNull();
      response = { ok: true, grants: [{ ...grant, installationId: 'replacement' }] };
      await expect(read()).resolves.toBeNull();
      response = { ok: true, grants: [{ ...grant, credential: { ...grant.credential, resourceRevision: 8 } }] };
      await expect(read()).resolves.toBeNull();
      response = { ok: true, grants: [grant] };
      await expect(read()).resolves.toEqual({ PROVIDER_KEY: 'session-only' });
      expect(proofs).toEqual([true, true, true, true]);
    } finally {
      seed.fill(0);
      installation.secretKey.fill(0);
      server.close();
      server.closeAllConnections();
    }
  });

  it('signs and sends the admitted spawn tag in place of the ordinary creation tag', async () => {
    const installation = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(17));
    const authorization = {
      v: 1,
      token: 'fixture-action',
      binding: {
        ...binding,
        authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain',
        target: { kind: 'machine', machineId: binding.machineId },
      },
    } satisfies ExternalActionExecutionAuthorizationV1;
    const received: Array<Readonly<{ body: unknown; method: string | undefined; path: string | undefined }>> = [];
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      received.push({ body: JSON.parse(Buffer.concat(chunks).toString()), method: req.method, path: req.url });
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    }).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      const request = {
        serverUrl: `http://127.0.0.1:${address.port}`, token: 'fixture-installed',
        body: { tag: 'ordinary-tag', metadataLayoutVersion: 1 }, restrictedSpawn: binding,
        authorizeRequest: request => ({
          Authorization: 'Bearer fixture-installed',
          ...createExternalActionAuthorizedRequestHeaders({
            ...request,
            authorization,
            effectActionId: binding.actionId,
            target: authorization.binding.target,
            installationId: binding.installationId,
            privateKey: installation.secretKey,
          }),
        }),
      } satisfies Parameters<typeof postSessionCreationRequest>[0];
      await postSessionCreationRequest(request);
      expect(received).toHaveLength(1);
      const observed = received[0];
      if (!observed?.method || !observed.path) throw new Error('Missing fixture request');
      const frame = decodeExternalActionHttpBodyV1(observed.body);
      if (!frame) throw new Error('Expected the signed Action HTTP frame');
      const expected = { tag: deriveRestrictedSpawnSessionCreationTagV1(binding), metadataLayoutVersion: 1 };
      expect(frame.body).toEqual(expected);
      expect(frame.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
      const signature = frame.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
      expect(typeof signature === 'string' && verifyExternalActionMachineRequestV1({
        authorizationToken: authorization.token,
        effectActionId: binding.actionId,
        target: authorization.binding.target,
        installationId: binding.installationId,
        requestId: binding.requestId,
        method: observed.method,
        path: observed.path,
        body: frame.body,
        publicKey: installation.publicKey,
        signature,
      })).toBe(true);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
});
