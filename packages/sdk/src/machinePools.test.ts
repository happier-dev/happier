import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { connect } from './connect.js';
import { HappierActionError } from './errors.js';

const TOKEN_ID = '123e4567-e89b-42d3-a456-426614174000';
const TEST_PAT = `hap_v1_${TOKEN_ID}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`;
const POOL_ID = '72ca3a14-59d7-4aef-bcd3-589a84605545';

function selfPayload(accountEncryptionMode: 'plain' | 'e2ee') {
  return {
    accountId: 'account-1',
    accountEncryptionMode,
    credentialId: TOKEN_ID,
    parentTokenId: null,
    expiresAt: null,
    grant: API_TOKEN_FULL_GRANT_V1,
    embedConfig: null,
  };
}

function wirePoolView(labelContent: { t: 'plain'; v: string } | { t: 'encrypted'; c: string }) {
  return {
    pool: {
      id: POOL_ID,
      name: {
        kind: 'available' as const,
        label: { content: labelContent, recipientEnvelope: null },
      },
      description: labelContent.t === 'plain'
        ? {
            kind: 'available' as const,
            label: { content: { t: 'plain' as const, v: 'Primary builders' }, recipientEnvelope: null },
          }
        : null,
      revision: 1,
      createdAt: 1000,
      updatedAt: 2000,
      members: [{ machineId: 'machine-1', priorityTier: 0, enabled: true, state: 'connected' as const }],
    },
    availability: { state: 'known' as const, connectedCount: 1, enabledCount: 1 },
  };
}

async function startLoopbackServer(
  handler: (pathname: string, body: Record<string, unknown>) => Readonly<{ status: number; body?: unknown }>,
): Promise<Readonly<{ endpoint: string; close: () => Promise<void> }>> {
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      const raw = Buffer.concat(chunks).toString('utf8');
      const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const reply = handler(pathname, parsed);
      res.statusCode = reply.status;
      if (reply.body !== undefined) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(reply.body));
      } else {
        res.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

describe('SDK Machine Pool private-label output opening', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('opens plain MachinePoolPrivateView wire outputs for plain Accounts and memoizes accountEncryptionMode', async () => {
    let selfCalls = 0;
    const server = await startLoopbackServer((pathname, body) => {
      if (pathname === '/v1/account/encryption/currentness') return { status: 404 };
      if (pathname === '/v1/auth/api-tokens/self') {
        selfCalls += 1;
        return { status: 200, body: selfPayload('plain') };
      }
      if (pathname === '/v1/actions/machines.pools.get') {
        return {
          status: 200,
          body: {
            v: 1,
            actionId: 'machines.pools.get',
            requestId: body.requestId,
            execution: { ok: true, result: wirePoolView({ t: 'plain', v: 'Build Workers' }) },
          },
        };
      }
      if (pathname === '/v1/actions/machines.pools.list') {
        return {
          status: 200,
          body: {
            v: 1,
            actionId: 'machines.pools.list',
            requestId: body.requestId,
            execution: { ok: true, result: { pools: [wirePoolView({ t: 'plain', v: 'Build Workers' })] } },
          },
        };
      }
      return { status: 404 };
    });
    cleanups.push(server.close);

    const client = connect({ endpoint: server.endpoint, token: TEST_PAT });
    try {
      const got = await client.actions.machines.pools.get({ poolId: POOL_ID });
      if (!('pool' in got)) throw new Error('Expected opened Machine Pool view');
      expect(got.pool.id).toBe(POOL_ID);
      expect(got.pool.name).toBe('Build Workers');
      expect(got.pool.description).toBe('Primary builders');
      expect(got.availability).toEqual({ state: 'known', connectedCount: 1, enabledCount: 1 });

      const listed = await client.actions.machines.pools.list({});
      if (!('pools' in listed)) throw new Error('Expected opened Machine Pool list');
      expect(listed.pools).toHaveLength(1);
      expect(listed.pools[0]?.pool.id).toBe(POOL_ID);
      expect(listed.pools[0]?.pool.name).toBe('Build Workers');
      expect(listed.pools[0]?.pool.description).toBe('Primary builders');
      expect(selfCalls).toBe(1);
    } finally {
      await client.close();
    }
  }, 30_000);

  it('fails closed with typed e2ee_machine_required when an encrypted Machine Pool label cannot be opened by a key-less PAT SDK', async () => {
    const server = await startLoopbackServer((pathname, body) => {
      if (pathname === '/v1/account/encryption/currentness') return { status: 404 };
      if (pathname === '/v1/auth/api-tokens/self') return { status: 200, body: selfPayload('e2ee') };
      if (pathname === '/v1/actions/machines.pools.get') {
        return {
          status: 200,
          body: {
            v: 1,
            actionId: 'machines.pools.get',
            requestId: body.requestId,
            execution: {
              ok: true,
              result: wirePoolView({ t: 'encrypted', c: encodeBase64(new Uint8Array(48).fill(9), 'base64') }),
            },
          },
        };
      }
      return { status: 404 };
    });
    cleanups.push(server.close);

    const client = connect({ endpoint: server.endpoint, token: TEST_PAT });
    try {
      await expect(client.actions.machines.pools.get({ poolId: POOL_ID })).rejects.toSatisfy((error: unknown) => (
        error instanceof HappierActionError && error.code === 'e2ee_machine_required'
      ));
    } finally {
      await client.close();
    }
  }, 30_000);

  it('fails closed with typed private_label_unavailable when an E2EE Account receives a plain Account-owned Pool label', async () => {
    const server = await startLoopbackServer((pathname, body) => {
      if (pathname === '/v1/account/encryption/currentness') return { status: 404 };
      if (pathname === '/v1/auth/api-tokens/self') return { status: 200, body: selfPayload('e2ee') };
      if (pathname === '/v1/actions/machines.pools.get') {
        return {
          status: 200,
          body: {
            v: 1,
            actionId: 'machines.pools.get',
            requestId: body.requestId,
            execution: { ok: true, result: wirePoolView({ t: 'plain', v: 'Downgraded Plain Label' }) },
          },
        };
      }
      return { status: 404 };
    });
    cleanups.push(server.close);

    const client = connect({ endpoint: server.endpoint, token: TEST_PAT });
    try {
      await expect(client.actions.machines.pools.get({ poolId: POOL_ID })).rejects.toSatisfy((error: unknown) => (
        error instanceof HappierActionError && error.code === 'private_label_unavailable'
      ));
    } finally {
      await client.close();
    }
  }, 30_000);

  it('fails closed with typed private_label_unavailable when accountEncryptionMode cannot be verified via apiTokens.self', async () => {
    const server = await startLoopbackServer((pathname, body) => {
      if (pathname === '/v1/account/encryption/currentness') return { status: 404 };
      if (pathname === '/v1/auth/api-tokens/self') return { status: 500, body: { error: 'unavailable' } };
      if (pathname === '/v1/actions/machines.pools.get') {
        return {
          status: 200,
          body: {
            v: 1,
            actionId: 'machines.pools.get',
            requestId: body.requestId,
            execution: { ok: true, result: wirePoolView({ t: 'plain', v: 'Build Workers' }) },
          },
        };
      }
      return { status: 404 };
    });
    cleanups.push(server.close);

    const client = connect({ endpoint: server.endpoint, token: TEST_PAT });
    try {
      await expect(client.actions.machines.pools.get({ poolId: POOL_ID })).rejects.toSatisfy((error: unknown) => (
        error instanceof HappierActionError && error.code === 'private_label_unavailable'
      ));
    } finally {
      await client.close();
    }
  }, 30_000);
});
