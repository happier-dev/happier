import axios from 'axios';
import { expect, it, vi } from 'vitest';

import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { configuration, reloadConfiguration } from '@/configuration';
import { readStoredCredentialsForServerId, writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { dispatchCli } from './dispatch';

const ambientOrigin = 'https://ambient.example.test';
const savedOrigin = 'https://saved.example.test';

it.each([
  { command: ['account', 'profile', 'get'], explicit: false },
  { command: ['actions', 'invoke', 'account.profile.get', '--input-json', '{}'], explicit: true },
])('renews an expired stored sign-in through $command', async ({ command, explicit }) => {
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_TOKEN',
    'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE']);
  const initialExitCode = process.exitCode;
  try {
    await withTempDir('happier-cli-profile-renewal-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: ambientOrigin, HAPPIER_WEBAPP_URL: ambientOrigin,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_TOKEN: undefined, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined });
      reloadConfiguration();
      const ambient = await seedTestServerProfile({
        id: configuration.activeServerId, homeId: 'srv_fixture_ambient', serverUrl: ambientOrigin,
      });
      const ambientId = ambient.id;
      const saved = await seedTestServerProfile({ id: 'local-saved', homeId: 'srv_fixture_saved', serverUrl: savedOrigin });
      const serverId = explicit ? saved.id : ambientId;
      const origin = explicit ? savedOrigin : ambientOrigin;
      const subject = explicit ? 'saved-owner' : 'ambient-owner';
      const issue = (sub: string, expiry: number, generation: number) => {
        const payload = { sub, sid: `sign-in-${sub}`, session: 'fixture-terminal', exp: expiry, generation };
        return `fixture.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
      };
      const now = Math.floor(Date.now() / 1000);
      const old = issue(subject, now - 60, 0);
      const current = issue(subject, now + 3600, 0);
      const renewed = issue(subject, now + 7200, 1);
      const siblingId = explicit ? ambientId : saved.id;
      const siblingBearer = issue('other-owner', now - 60, 0);
      await writeCredentialsTokenOnlyForServerId(siblingId, { token: siblingBearer, refreshCredential: 'fixture-other' });
      await writeCredentialsTokenOnlyForServerId(serverId, { token: current, refreshCredential: 'fixture-current' });

      let liveBearer = current;
      const refreshed: string[] = [];
      const readHome = (target: URL, authorization: unknown) => {
        expect(target.origin).toBe(origin);
        if (authorization !== `Bearer ${liveBearer}`) return { status: 401, data: { error: 'invalid_token' } };
        if (target.pathname === '/v1/account/profile') return { status: 200, data: { id: subject, name: 'Synthetic Profile' } };
        if (target.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (target.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
          mode: 'plain', version: 1, settingsVersion: 0, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        if (target.pathname === '/v2/account/settings') return { status: 200, data: { content: null, version: 0 } };
        return { status: 404, data: { error: 'not_found' } };
      };
      // Home HTTP is the fixture boundary. Local profile selection, dispatch,
      // renewal, stored credentials and the Action executor are production code.
      const request = (url: string, headers: unknown) => readHome(new URL(url),
        new Headers(Object.entries(headers ?? {}).map(([key, value]) => [key, String(value)])).get('authorization'));
      vi.spyOn(axios, 'request').mockImplementation(async config => request(String(config.url), config.headers));
      vi.spyOn(axios, 'get').mockImplementation(async (url, config) => request(url, config?.headers));
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const target = new URL(String(url));
        const headers = new Headers(init?.headers);
        if (target.pathname === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1) {
          expect(target.origin).toBe(origin);
          expect(init?.method).toBe('POST');
          expect(headers.has('authorization')).toBe(false);
          expect(JSON.parse(String(init?.body))).toEqual({ refreshCredential: 'fixture-current' });
          liveBearer = renewed;
          refreshed.push(target.origin);
          return Response.json({ token: renewed, refreshCredential: 'fixture-rotated' });
        }
        const { status, data } = readHome(target, headers.get('authorization'));
        return Response.json(data, { status });
      });
      const run = async () => {
        const args = [...command, '--server-id', explicit ? saved.id : ambientOrigin, '--json'];
        const output = captureStdoutJsonOutput<unknown>();
        try {
          await dispatchCli({ args, rawArgv: ['happier', ...args], terminalRuntime: null });
          return output.json<Readonly<{ ok: boolean; error?: { code?: string } }>>();
        } finally {
          output.restore();
        }
      };
      const profile = { ok: true, data: { id: subject, name: 'Synthetic Profile' } };
      const control = await run();
      expect(control, `known-good signed read (${control.error?.code ?? 'no refusal'})`).toMatchObject(profile);
      expect(refreshed).toEqual([]);

      await writeCredentialsTokenOnlyForServerId(serverId, { token: old, refreshCredential: 'fixture-current' });
      expect(await run(), 'expired sign-in should renew and read the same Profile').toMatchObject(profile);
      expect(await run(), 'a later invocation should reuse the persisted sign-in').toMatchObject(profile);
      expect(refreshed).toEqual([origin]);
      await expect(readStoredCredentialsForServerId(serverId)).resolves.toMatchObject({
        token: renewed, refreshCredential: 'fixture-rotated',
      });
      await expect(readStoredCredentialsForServerId(siblingId)).resolves.toMatchObject({
        token: siblingBearer, refreshCredential: 'fixture-other',
      });
    });
  } finally {
    vi.restoreAllMocks();
    resetActiveAccountSettingsSnapshotForTests();
    env.restore();
    reloadConfiguration();
    process.exitCode = initialExitCode;
  }
}, 180_000);
