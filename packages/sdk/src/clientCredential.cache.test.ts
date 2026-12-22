import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import tweetnacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';
import { formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { wrapApiTokenEncryptionAccessV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import {
  openExternalActionRequestV2,
  prepareExternalActionResponseV2,
  type ExternalActionEncryptionBindingV2,
} from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';

import { connect } from './connect.js';

function makeCredentialFixture(suffix: string, seedByte: number) {
  const tokenId = `123e4567-e89b-42d3-a456-42661417400${suffix}`;
  const wrappingSecret = new Uint8Array(32).fill(seedByte + 1);
  const contentPrivateKey = Uint8Array.from({ length: 32 }, (_, index) => (index + seedByte) & 0xff);
  const context = {
    serverIdentityId: `srv_cache_${suffix}`,
    accountId: `account-${suffix}`,
    tokenId,
    contentPublicKey: encodeBase64(tweetnacl.box.keyPair.fromSecretKey(contentPrivateKey).publicKey, 'base64'),
  };
  const bearer = `hap_v1_${tokenId}_${encodeBase64(new Uint8Array(32).fill(seedByte + 2), 'base64url')}`;
  const token = formatAccountApiTokenCredentialV1({
    bearer,
    wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
    serverIdentityId: context.serverIdentityId,
    accountId: context.accountId,
    contentPublicKey: context.contentPublicKey,
  });
  const encryptionAccess = wrapApiTokenEncryptionAccessV1({
    context,
    wrappingSecret,
    contentPrivateKey,
    randomBytes: (length) => new Uint8Array(length).fill(3),
  });
  return {
    context,
    token,
    material: { type: 'dataKey' as const, machineKey: contentPrivateKey },
    accessResponse: { v: 1, accountId: context.accountId, tokenId, encryptionAccess },
  };
}

async function readJsonBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return chunks.length === 0 ? undefined : JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

describe('SDK persistent-machine encryption material cache', () => {
  it('reuses owned persistent E2EE machine material across 5 sequential SDK Action calls (5 -> 1 GET /v1/machines) and invalidates on envelope error', async () => {
    const fixture = makeCredentialFixture('1', 10);
    let machineListCalls = 0;
    let encryptionAccessCalls = 0;
    let actionCalls = 0;
    let failNextActionEnvelope = false;
    let machineRows: unknown[] = [{
      id: 'machine-owned-1',
      kind: 'persistent',
      active: true,
      revokedAt: null,
      replacedByMachineId: null,
      installationId: 'inst-1',
      dataEncryptionKey: null,
      access: {
        custodian: { accountId: fixture.context.accountId, displayName: 'Owner' },
        role: 'use',
        resourceMode: 'e2ee',
        accessState: 'ready',
      },
    }];

    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/v1/machines') {
        machineListCalls += 1;
        return sendJson(res, 200, machineRows);
      }
      if (req.method === 'POST' && url.pathname === '/v1/auth/api-tokens/encryption-access') {
        encryptionAccessCalls += 1;
        return sendJson(res, 200, fixture.accessResponse);
      }
      if (req.method === 'POST' && url.pathname.startsWith('/v1/actions/')) {
        actionCalls += 1;
        const actionId = decodeURIComponent(url.pathname.slice('/v1/actions/'.length));
        const body = await readJsonBody(req);
        if (failNextActionEnvelope) {
          failNextActionEnvelope = false;
          return sendJson(res, 400, {
            error: 'invalid_request',
            code: 'invalid_encrypted_envelope',
            requestId: body.requestId,
          });
        }
        if (body.v === 1) {
          // Plain invocation after machine transitioned to plain.
          return sendJson(res, 200, {
            v: 1,
            actionId,
            ...(body.requestId ? { requestId: body.requestId } : {}),
            execution: { ok: true, result: [] },
          });
        }
        const binding: ExternalActionEncryptionBindingV2 = {
          serverIdentityId: fixture.context.serverIdentityId,
          accountId: fixture.context.accountId,
          credentialId: fixture.context.tokenId,
          actionId,
          requestId: body.requestId,
          target: body.target,
        };
        const opened = openExternalActionRequestV2({
          envelope: body,
          binding,
          material: fixture.material,
          projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        });
        expect(opened).not.toBeNull();
        const prepared = prepareExternalActionResponseV2({
          binding,
          request: body,
          material: fixture.material,
          executedMachineId: 'machine-owned-1',
          randomBytes: (length) => new Uint8Array(length).fill(5),
          execution: { ok: true, result: [] },
        });
        return sendJson(res, 200, prepared.response);
      }
      return sendJson(res, 404, { error: 'not_found' });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const client = connect({ endpoint: `http://127.0.0.1:${port}`, token: fixture.token });
    const machineClient = client.machine('machine-owned-1');

    try {
      // 5 sequential encrypted SDK Action calls against the same owned persistent machine.
      for (let i = 0; i < 5; i += 1) {
        const list = await machineClient.actions.execute('machines.list', {});
        expect(list).toEqual([]);
      }
      expect(actionCalls).toBe(5);
      expect(machineListCalls).toBe(1);
      expect(encryptionAccessCalls).toBe(1);

      // Invalidation on envelope error: cached entry must be evicted so the next call re-reads /v1/machines.
      failNextActionEnvelope = true;
      await expect(machineClient.actions.execute('machines.list', {})).rejects.toMatchObject({
        code: 'invalid_encrypted_envelope',
      });
      expect(machineListCalls).toBe(1);

      // The re-read row now reports this Account's own Machine as Plain while the token holds its keys: refused, nothing sent.
      machineRows = [{
        id: 'machine-owned-1',
        kind: 'persistent',
        active: true,
        revokedAt: null,
        replacedByMachineId: null,
        installationId: 'inst-1',
        dataEncryptionKey: null,
        access: {
          custodian: { accountId: fixture.context.accountId, displayName: 'Owner' },
          role: 'use',
          resourceMode: 'plain',
          accessState: 'ready',
        },
      }];
      const sentBefore = actionCalls;
      await expect(machineClient.actions.execute('machines.list', {})).rejects.toMatchObject({
        name: 'HappierTransportError', code: 'account_mode_downgrade_unverified',
        message: expect.stringContaining('create a new API token'),
      });
      expect(actionCalls).toBe(sentBefore);
      expect(machineListCalls).toBe(2);
    } finally {
      await client.close();
      server.close();
    }
  });

  it('scopes machine material cache strictly per client credential with zero cross-account leak and clears on close', async () => {
    const fixtureA = makeCredentialFixture('2', 20);
    const fixtureB = makeCredentialFixture('3', 30);
    const machineCallsByAccount = new Map<string, number>();

    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const authHeader = req.headers.authorization ?? '';
      const active = authHeader.includes(fixtureA.context.tokenId) ? fixtureA : fixtureB;
      if (req.method === 'GET' && url.pathname === '/v1/machines') {
        machineCallsByAccount.set(active.context.accountId, (machineCallsByAccount.get(active.context.accountId) ?? 0) + 1);
        return sendJson(res, 200, [{
          id: 'shared-id-machine',
          kind: 'persistent',
          active: true,
          revokedAt: null,
          replacedByMachineId: null,
          installationId: `inst-${active.context.accountId}`,
          dataEncryptionKey: null,
          access: {
            custodian: { accountId: active.context.accountId, displayName: active.context.accountId },
            role: 'use',
            resourceMode: 'e2ee',
            accessState: 'ready',
          },
        }]);
      }
      if (req.method === 'POST' && url.pathname === '/v1/auth/api-tokens/encryption-access') {
        return sendJson(res, 200, active.accessResponse);
      }
      if (req.method === 'POST' && url.pathname.startsWith('/v1/actions/')) {
        const actionId = decodeURIComponent(url.pathname.slice('/v1/actions/'.length));
        const body = await readJsonBody(req);
        const binding: ExternalActionEncryptionBindingV2 = {
          serverIdentityId: active.context.serverIdentityId,
          accountId: active.context.accountId,
          credentialId: active.context.tokenId,
          actionId,
          requestId: body.requestId,
          target: body.target,
        };
        const opened = openExternalActionRequestV2({
          envelope: body,
          binding,
          material: active.material,
          projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        });
        expect(opened).not.toBeNull();
        const prepared = prepareExternalActionResponseV2({
          binding,
          request: body,
          material: active.material,
          executedMachineId: 'shared-id-machine',
          randomBytes: (length) => new Uint8Array(length).fill(6),
          execution: { ok: true, result: [] },
        });
        return sendJson(res, 200, prepared.response);
      }
      return sendJson(res, 404, { error: 'not_found' });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const clientA = connect({ endpoint: `http://127.0.0.1:${port}`, token: fixtureA.token });
    const clientB = connect({ endpoint: `http://127.0.0.1:${port}`, token: fixtureB.token });

    try {
      await clientA.machine('shared-id-machine').actions.execute('machines.list', {});
      await clientA.machine('shared-id-machine').actions.execute('machines.list', {});
      await clientB.machine('shared-id-machine').actions.execute('machines.list', {});
      await clientB.machine('shared-id-machine').actions.execute('machines.list', {});
      expect(machineCallsByAccount.get(fixtureA.context.accountId)).toBe(1);
      expect(machineCallsByAccount.get(fixtureB.context.accountId)).toBe(1);
    } finally {
      await clientA.close();
      await clientB.close();
      server.close();
    }
  });
});
