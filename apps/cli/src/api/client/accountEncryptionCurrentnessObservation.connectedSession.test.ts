import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import {
  createCredentialAccountEncryptionCurrentness,
  readAccountEncryptionCurrentnessForRead,
  readRequesterAccountEncryptionCurrentness,
  registerConnectedAccountEncryptionCurrentness,
} from './accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from './serverHttpBaseUrl';
import { createCliPromptLibraryStore } from '@/settings/prompts/promptLibraryStore';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';

describe('connected session-host Account encryption currentness sharing & read-only prompt library', () => {
  let closeServer: (() => Promise<void>) | null = null;
  afterEach(async () => {
    resetActiveAccountSettingsSnapshotForTests();
    await closeServer?.();
    closeServer = null;
  });

  it('lets read-only consumers and promptLibrary borrow a connected held currentness witness, and revokes on disconnect', async () => {
    const accountId = 'session-host-connected-acct';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
    const currentness: AccountEncryptionCurrentnessResponse = {
      mode: 'plain',
      version: 1,
      signingKeyFingerprint: null,
      contentKeyFingerprint: null,
      updatedAt: 1,
    };
    let currentnessReads = 0;
    const server = createServer((req, res) => {
      const reply = (status: number, body: unknown) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(body));
      };
      if (req.url === '/v1/account/encryption/currentness') {
        currentnessReads++;
        return reply(200, currentness);
      }
      if (req.url === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
        return reply(200, {
          status: 'listed',
          rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
            key,
            revision: 1,
            content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) },
          })),
        });
      }
      return reply(404, { error: 'not_found' });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    closeServer = async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    };
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const credentials = { token, encryption: null };
    const held = createCredentialAccountEncryptionCurrentness({
      accountId,
      serverBaseUrl: base,
      readToken: () => token,
    });
    held.connected({ refresh: false });
    const unregister = registerConnectedAccountEncryptionCurrentness({ accountId, token, serverBaseUrl: base }, held);

    try {
      await runWithServerHttpBaseUrl(base, async () => {
        setActiveAccountSettingsSnapshot({
          source: 'network',
          settings: accountSettingsParse({}),
          rawSettings: {},
          settingsVersion: 0,
          loadedAtMs: 1,
          settingsSecretsReadKeys: [],
          scopeKey: resolveAccountSettingsScopeKey(credentials),
        });

        // First read populates the held witness (1 HTTP read).
        await readAccountEncryptionCurrentnessForRead({ token, serverBaseUrl: base });
        expect(currentnessReads).toBe(1);

        // Subsequent read-only reads (including promptLibrary!) share that 1 witness: 0 extra HTTP reads.
        await readRequesterAccountEncryptionCurrentness({ token, serverBaseUrl: base });
        await readAccountEncryptionCurrentnessForRead({ token, serverBaseUrl: base });
        const promptResult = await createCliPromptLibraryStore({ credentials }).readPromptLibraryCatalog(async () => {}, { maintainSource: false });
        expect(promptResult).toMatchObject({ status: 'ready' });
        expect(currentnessReads).toBe(1);

        // Disconnecting revokes borrowing immediately: next read must hit the server fresh.
        held.disconnected();
        await readAccountEncryptionCurrentnessForRead({ token, serverBaseUrl: base });
        expect(currentnessReads).toBe(2);
      });
    } finally {
      unregister();
      held.dispose();
    }
  });
});
