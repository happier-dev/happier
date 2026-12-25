import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { sealAccountEncryptionOffStatementV1 } from '@happier-dev/protocol/account/encryptionOffStatementV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { configuration, reloadConfiguration } from '@/configuration';
import { readStoredCredentialCustodyForServerId, saveHttpHomeIdentityId, writeAccountE2eeCustodyForServerId, writeCredentialsLegacy } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleText } from '@/testkit/logger/captureOutput';

// stdin is the terminal boundary; the Home is a real local HTTP server.
const answers = vi.hoisted(() => ({ next: [] as string[], asked: 0 }));
vi.mock('@/terminal/prompts/promptInput', () => ({
  promptInput: async () => { answers.asked += 1; return answers.next.shift() ?? ''; },
}));

const { handleAuthCommand } = await import('../auth');

const envKeys = ['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID'] as const;
const env = createEnvKeyScope(envKeys);
const bearer = `e30.${Buffer.from(JSON.stringify({ sub: 'alice' })).toString('base64url')}.sig`;
const secret = new Uint8Array(32).fill(8);
const HOME_ID = 'srv_keep_keys';
afterEach(() => { env.restore(); reloadConfiguration(); answers.next = []; answers.asked = 0; });

async function withHome(mode: 'plain' | 'e2ee', run: (output: ReturnType<typeof captureConsoleText>) => Promise<void>, encryptionOffStatement?: string): Promise<void> {
  const server: Server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/v1/account/encryption/currentness') {
      response.end(JSON.stringify({ mode, version: 2, settingsVersion: 2, updatedAt: 2, signingKeyFingerprint: null,
        contentKeyFingerprint: mode === 'plain' ? null : 'content',
        ...(encryptionOffStatement ? { encryptionOffStatement } : {}) }));
      return;
    }
    if (request.url?.startsWith('/v1/features')) {
      response.end(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: HOME_ID } } }));
      return;
    }
    response.statusCode = 404;
    response.end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await withTempDir('happier-keep-keys-', async home => {
      env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
      reloadConfiguration();
      await writeCredentialsLegacy({ token: bearer, secret });
      const output = captureConsoleText();
      try { await run(output); } finally { output.restore(); }
    });
  } finally { await new Promise(resolve => server.close(resolve)); }
}

describe('happier auth keep-encryption-keys', () => {
  it('moves this computer\'s keys to history only after the person answers yes', async () => {
    await withHome('plain', async () => {
      answers.next = ['n'];
      await handleAuthCommand(['keep-encryption-keys']);
      expect(await readStoredCredentialCustodyForServerId(configuration.activeServerId)).not.toHaveProperty('accountE2eeCustody');
      answers.next = ['y'];
      await handleAuthCommand(['keep-encryption-keys']);
      expect(await readStoredCredentialCustodyForServerId(configuration.activeServerId))
        .toMatchObject({ token: bearer, encryption: { type: 'legacy', secret }, accountE2eeCustody: 'historical' });
      expect(answers.asked).toBe(2);
    });
  });

  it('says the keys were kept when the Home shows that the person turned encryption off', async () => {
    const statement = sealAccountEncryptionOffStatementV1({ accountId: 'alice', homeId: HOME_ID, offAtMs: Date.now() + 60_000,
      material: { type: 'legacy', secret }, randomBytes: length => new Uint8Array(randomBytes(length)),
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) });
    await withHome('plain', async output => {
      await saveHttpHomeIdentityId({ serverId: configuration.activeServerId, serverUrl: configuration.serverUrl, homeServerIdentityId: HOME_ID });
      await handleAuthCommand(['keep-encryption-keys']);
      expect(answers.asked).toBe(0);
      expect(await readStoredCredentialCustodyForServerId(configuration.activeServerId)).toMatchObject({ accountE2eeCustody: 'historical' });
      expect(output.text()).toContain('Kept the keys for older encrypted history');
      expect(output.text()).not.toContain('is end-to-end encrypted');
    }, statement);
  });

  it('remembers when the keys arrived, and saves only a newer time from the person\'s statement', async () => {
    await withHome('plain', async () => {
      const marker = async () => {
        const stored = await readStoredCredentialCustodyForServerId(configuration.activeServerId);
        return stored?.encryption ? stored.encryptionOffAtMs : undefined;
      };
      const paired = await marker();
      expect(paired).toEqual(expect.any(Number));
      const follow = (at: number) => writeAccountE2eeCustodyForServerId(configuration.activeServerId, bearer, 'historical', at);
      expect(await follow(paired!), 'keys that came after it').toBe(false);
      await writeAccountE2eeCustodyForServerId(configuration.activeServerId, bearer, 'historical');
      const later = Date.now() + 60_000;
      expect(await follow(later)).toBe(true);
      expect(await follow(later - 1), 'its keys are history already').toBe(true);
      expect(await marker()).toBe(later);
      await writeCredentialsLegacy({ token: bearer, secret });
      expect(await marker()).toBe(later);
    });
  });

  it('asks nothing and changes nothing while the Account is end-to-end encrypted', async () => {
    await withHome('e2ee', async () => {
      await handleAuthCommand(['keep-encryption-keys']);
      expect(answers.asked).toBe(0);
      expect(await readStoredCredentialCustodyForServerId(configuration.activeServerId)).not.toHaveProperty('accountE2eeCustody');
    });
  });
});
