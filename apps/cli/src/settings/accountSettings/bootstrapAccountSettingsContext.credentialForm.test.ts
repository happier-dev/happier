import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { admitAccountWritePolicy,
  deriveAccountMachineKeyFromRecoverySecret,
  sealAccountScopedBlobCiphertext,
} from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encryptSecretStringForAccount } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { getActiveAccountSettingsSnapshot } from './activeAccountSettingsSnapshot';
import { refreshAccountSettingsForMinimumVersion } from './refreshAccountSettingsForMinimumVersion';
import { createSavedSecretMaterializerFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import { readSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import nacl from 'tweetnacl';
import { expect, it } from 'vitest';

import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { Credentials } from '@/persistence';
import {
  deriveSettingsSecretsKeyForCredentials,
  deriveSettingsSecretsReadKeysForCredentials,
} from '@/settings/secrets/settingsSecretsKey';
import {
  bootstrapAccountSettingsContext,
  resetInMemoryAccountSettingsContextForTests,
} from '@/settings/accountSettings/bootstrapAccountSettingsContext';

it.each([
  ['legacy', 'dataKey'],
  ['dataKey', 'legacy'],
] as const)('boots a second hosted Session at revision 1 after switching from %s to %s credentials', async (first, second) => {
  const home = await mkdtemp(join(tmpdir(), 'settings-credential-form-'));
  try {
    const recoverySecret = nacl.randomBytes(32);
    const machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
    const material = {
      legacy: { type: 'legacy', secret: recoverySecret },
      dataKey: { type: 'dataKey', machineKey, publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey },
    } satisfies Record<typeof first, Credentials['encryption']>;
    const token = `test.${Buffer.from(JSON.stringify({ sub: 'same-account' })).toString('base64url')}.test`;
    const credentials = {
      legacy: { token, encryption: material.legacy },
      dataKey: { token, encryption: material.dataKey },
    } satisfies Record<typeof first, Credentials>;
    expect(Buffer.from(deriveSettingsSecretsKeyForCredentials(credentials.legacy))
      .equals(deriveSettingsSecretsKeyForCredentials(credentials.dataKey))).toBe(true);
    expect(deriveSettingsSecretsReadKeysForCredentials(credentials.legacy)).toHaveLength(2);
    expect(deriveSettingsSecretsReadKeysForCredentials(credentials.dataKey)).toHaveLength(1);

    const settingsContent = {
      t: 'encrypted',
      c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material: material.dataKey,
        payload: { themePreference: 'dark' }, randomBytes: nacl.randomBytes }),
    } as const;
    const start = (startingCredentials: Credentials) => runAddedHostedSession({
      environment: { HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto' },
      workingDirectory: home,
      end() {},
    }, async () => {
      try {
        const context = await bootstrapAccountSettingsContext({
          credentials: startingCredentials,
          mode: 'fast',
          refresh: 'force',
          minSettingsVersion: 1,
          expectedAccountEncryptionMode: 'e2ee',
          deps: {
            resolveCachePath: () => join(home, 'settings.json'),
            fetchFromServer: async () => ({ settingsContent, settingsVersion: 1 }),
          },
        });
        const settled = context.whenRefreshed ? await context.whenRefreshed : context;
        return {
          settingsVersion: settled.settingsVersion,
          theme: settled.settings.themePreference,
          readKeyCount: settled.settingsSecretsReadKeys.length,
        };
      } catch (error) {
        const branch = error && typeof error === 'object' && 'branch' in error ? error.branch : undefined;
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        return { failure: readSessionRuntimeFailureCause(error), branch, code };
      }
    });

    expect(await start(credentials[first])).toEqual({
      settingsVersion: 1, theme: 'dark', readKeyCount: first === 'legacy' ? 2 : 1,
    });
    expect(await start({ token, encryption: { type: 'legacy', secret: nacl.randomBytes(32) } }))
      .toMatchObject({ code: 'ACCOUNT_SETTINGS_DECRYPT_FAILED' });
    expect(await start(credentials[second])).toEqual({
      settingsVersion: 1, theme: 'dark', readKeyCount: second === 'legacy' ? 2 : 1,
    });
  } finally {
    resetInMemoryAccountSettingsContextForTests();
    await rm(home, { recursive: true, force: true });
  }
});


it('reauthenticates the Settings publication after a same Account credential epoch retires the content root', async () => {
  const home = await mkdtemp(join(tmpdir(), 'settings-credential-epoch-'));
  try {
    await runAddedHostedSession({
      environment: { HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto' }, workingDirectory: home, end() {},
    }, async () => {
      const accountToken = (tokenEpoch: number, sid: string) => `test.${Buffer.from(JSON.stringify({ sub: 'same-account', tokenEpoch, sid })).toString('base64url')}.test`;
      const firstRoot = nacl.randomBytes(32);
      const secondRoot = nacl.randomBytes(32);
      const recoveryLocator = nacl.randomBytes(32);
      const creds = (tokenEpoch: number, sid: string, contentRoot: Uint8Array): Credentials => ({
        token: accountToken(tokenEpoch, sid),
        encryption: { type: 'rotatedContent', contentRoot, recoveryLocator },
      });
      let fetches = 0;
      const start = (credentials: Credentials, root: Uint8Array, themePreference: 'dark' | 'light') =>
        bootstrapAccountSettingsContext({
          credentials, mode: 'blocking', refresh: 'auto', expectedAccountEncryptionMode: 'e2ee',
          minSettingsVersion: 1, nowMs: 100, ttlMs: 1000,
          deps: { resolveCachePath: () => join(home, 'settings.json'), readCache: async () => null,
            writeCache: async () => {}, fetchFromServer: async () => {
              fetches++;
              return { settingsVersion: 1, settingsContent: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                kind: 'account_settings', material: { type: 'contentRoot', contentRoot: root },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), payload: { themePreference }, randomBytes: nacl.randomBytes,
              }) } };
            },
          },
        });

      expect((await start(creds(1, 'accepted-a', firstRoot), firstRoot, 'dark')).settings.themePreference).toBe('dark');
      expect((await start(creds(1, 'accepted-b', firstRoot), firstRoot, 'dark')).settings.themePreference).toBe('dark');
      expect(fetches).toBe(1);
      expect((await start(creds(2, 'new-root', secondRoot), secondRoot, 'light')).settings.themePreference).toBe('light');
      expect(fetches).toBe(2);
      await expect(start(creds(2, 'wrong-root', firstRoot), secondRoot, 'light'))
        .rejects.toMatchObject({ code: 'ACCOUNT_SETTINGS_DECRYPT_FAILED' });
      expect(fetches).toBe(3);
      await expect(refreshAccountSettingsForMinimumVersion({
        credentials: creds(2, 'wrong-root', firstRoot), minSettingsVersion: 1,
        deps: { resolveScopeKey: () => getActiveAccountSettingsSnapshot()!.scopeKey!,
          bootstrapAccountSettingsContext: ({ credentials }) => start(credentials, secondRoot, 'light') },
      })).rejects.toMatchObject({ code: 'ACCOUNT_SETTINGS_DECRYPT_FAILED' });
      expect(fetches).toBe(4);
    });
  } finally {
    resetInMemoryAccountSettingsContextForTests();
    await rm(home, { recursive: true, force: true });
  }
});


it('opens an active personal Saved Secret with current Settings custody after root-only recovery', async () => {
  const contentRoot = nacl.randomBytes(32);
  const recoveryLocator = nacl.randomBytes(32);
  const material = { type: 'contentRoot', contentRoot } as const;
  const credentials: Credentials = {
    token: `test.${Buffer.from(JSON.stringify({ sub: 'rotated-settings-secret', tokenEpoch: 2 })).toString('base64url')}.test`,
    encryption: { type: 'rotatedContent', contentRoot, recoveryLocator },
  };
  const encryptedValue = encryptSecretStringForAccount('synthetic-current-secret', {
    material, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), randomBytes: nacl.randomBytes,
  });
  expect(encryptedValue.t).toBe('enc-v2');
  const settingsContent = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
    kind: 'account_settings', material, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), randomBytes: nacl.randomBytes,
    payload: { secrets: [{ id: 'personal_current', name: 'Current', kind: 'token', createdAt: 1, updatedAt: 1,
      encryptedValue: { _isSecretValue: true, encryptedValue } }] },
  }) } as const;
  try {
    await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force',
      expectedAccountEncryptionMode: 'e2ee', minSettingsVersion: 1,
      deps: { resolveCachePath: () => 'unused', readCache: async () => null, writeCache: async () => {},
        fetchFromServer: async () => ({ settingsVersion: 1, settingsContent }),
      },
    });
    const snapshot = getActiveAccountSettingsSnapshot();
    expect(snapshot).not.toBeNull();
    if (!snapshot) throw new Error('Expected the bootstrapped Settings snapshot.');
    const materializer = createSavedSecretMaterializerFromSnapshotV1(snapshot);
    expect(materializer.resolve('personal_current')).toMatchObject({ status: 'ready', value: 'synthetic-current-secret', source: 'personal' });
    const nextRoot = nacl.randomBytes(32);
    await bootstrapAccountSettingsContext({
      credentials: { ...credentials, encryption: { type: 'rotatedContent', contentRoot: nextRoot, recoveryLocator } },
      mode: 'blocking', refresh: 'force', expectedAccountEncryptionMode: 'e2ee', minSettingsVersion: 1,
      deps: { resolveCachePath: () => 'unused', readCache: async () => null, writeCache: async () => {},
        fetchFromServer: async () => ({ settingsVersion: 2, settingsContent: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
          kind: 'account_settings', material: { type: 'contentRoot', contentRoot: nextRoot },
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), randomBytes: nacl.randomBytes, payload: {},
        }) } }),
      },
    });
    expect(materializer.resolve('personal_current')).toEqual({ status: 'temporarily_unavailable' });
  } finally {
    resetInMemoryAccountSettingsContextForTests();
  }
});
