import { once } from 'node:events';
import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { dispatchCli } from '@/cli/dispatch';
import { reloadConfiguration } from '@/configuration';
import { writeCredentialsTokenOnly } from '@/persistence';
import { addServerProfile, getActiveServerProfile, useServerProfile } from '@/server/serverProfiles';
import { createAccountTokenFixture } from '@/testkit/backends/accountFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';

const selectionEnvKeys = [
  'HAPPIER_HOME_DIR',
  'HAPPIER_ACTIVE_SERVER_ID',
  'HAPPIER_SERVER_URL',
  'HAPPIER_PUBLIC_SERVER_URL',
  'HAPPIER_LOCAL_SERVER_URL',
  'HAPPIER_WEBAPP_URL',
] as const;

async function runMachineList(...args: string[]) {
  const output = captureStdoutJsonOutput<unknown>();
  try {
    const command = ['machine', 'list', ...args, '--json'];
    await dispatchCli({ args: command, rawArgv: command, terminalRuntime: null });
    return { payload: output.json(), exitCode: process.exitCode };
  } finally {
    output.restore();
  }
}

describe('happier machine list', () => {
  let home: string;
  let envScope: ReturnType<typeof createEnvKeyScope>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(async () => {
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
    envScope = createEnvKeyScope(selectionEnvKeys);
    home = await createTempDir('happier-machine-list-');
    envScope.patch({
      HAPPIER_HOME_DIR: home,
      HAPPIER_ACTIVE_SERVER_ID: undefined,
      HAPPIER_SERVER_URL: undefined,
      HAPPIER_PUBLIC_SERVER_URL: undefined,
      HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_WEBAPP_URL: undefined,
    });
    reloadConfiguration();
  });

  afterEach(async () => {
    envScope.restore();
    reloadConfiguration();
    process.exitCode = originalExitCode;
    await removeTempDir(home);
  });

  it('lists the full eligible inventory using the selected profile credentials without changing the saved default', async () => {
    const token = createAccountTokenFixture('company-account');
    const offline = Array.from({ length: 51 }, (_, index) => ({ id: `offline-${index}` }));
    const relay = createServer((request, response) => {
      if (request.url !== '/v1/machines' || request.headers.authorization !== `Bearer ${token}`) {
        response.writeHead(401).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify([
        { id: ' available ', active: true },
        { id: 'available', active: false },
        { id: 'revoked', revokedAt: 1 },
        { id: 'replaced', replacedByMachineId: 'available' },
        ...offline,
      ]));
    });
    relay.listen(0, '127.0.0.1');
    try {
      await once(relay, 'listening');
      const address = relay.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP relay address');
      const serverUrl = 'https://company.example.test';
      const localServerUrl = `http://127.0.0.1:${address.port}`;
      const defaultProfile = await getActiveServerProfile();
      const profile = await addServerProfile({ name: 'Company', serverUrl, localServerUrl, webappUrl: serverUrl, use: true });
      reloadConfiguration();
      await writeCredentialsTokenOnly({ token });
      await useServerProfile(defaultProfile.id);
      reloadConfiguration();

      const expected = [{ id: 'available', active: true }, ...offline.map(({ id }) => ({ id, active: false }))];
      await expect(runMachineList('--server', 'Company')).resolves.toEqual({
        payload: {
          v: 1,
          ok: true,
          kind: 'machine_list',
          data: { machines: expected.map((machine) => ({ ...machine, serverId: profile.id, serverUrl })) },
        },
        exitCode: 0,
      });
      expect((await getActiveServerProfile()).id).toBe(defaultProfile.id);
    } finally {
      await new Promise<void>((resolve, reject) => relay.close((error) => error ? reject(error) : resolve()));
    }
  });

  it.each([
    [200, { v: 1, ok: true, kind: 'machine_list', data: { machines: [] } }, 0],
    [503, { v: 1, ok: false, kind: 'machine_list', error: { code: 'machine_inventory_unavailable' } }, 1],
  ])('distinguishes an empty inventory from a relay failure (HTTP %i)', async (status, payload, exitCode) => {
    const relay = createServer((_request, response) => {
      response.writeHead(status, { 'Content-Type': 'application/json' }).end('[]');
    });
    relay.listen(0, '127.0.0.1');
    try {
      await once(relay, 'listening');
      const address = relay.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP relay address');
      const serverUrl = `http://127.0.0.1:${address.port}`;
      await addServerProfile({ name: 'Test', serverUrl, webappUrl: serverUrl, use: true });
      reloadConfiguration();
      await writeCredentialsTokenOnly({ token: createAccountTokenFixture('test-account') });

      await expect(runMachineList()).resolves.toMatchObject({ payload, exitCode });
    } finally {
      await new Promise<void>((resolve, reject) => relay.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('tells an unauthenticated caller to keep the relay selection when signing in', async () => {
    const serverUrl = 'https://company.example.test';
    await addServerProfile({ name: 'Company', serverUrl, webappUrl: serverUrl, use: false });

    await expect(runMachineList('--server', 'Company')).resolves.toMatchObject({
      payload: {
        ok: false,
        error: {
          code: 'not_authenticated',
          message: expect.stringMatching(/same relay-selection flags before auth login/u),
        },
      },
      exitCode: 1,
    });
  });

  it.each([
    [[], 'not_authenticated', 1],
    [['--bogus'], 'invalid_arguments', 1],
    [['--server', 'Company', '--server-url', 'https://company.example.test'], 'invalid_arguments', 1],
    [['--server', 'Company', '--local-server-url', 'http://127.0.0.1:1234'], 'invalid_arguments', 1],
    [['--webapp-url', 'https://company.example.test'], 'invalid_arguments', 1],
    [['--local-server-url', 'http://127.0.0.1:1234'], 'invalid_arguments', 1],
    [['--server', 'Missing Profile'], 'unknown_error', 2],
  ])('reports a structured error for args %j', async (args, code, exitCode) => {
    await expect(runMachineList(...args)).resolves.toMatchObject({
      payload: { v: 1, ok: false, kind: 'machine_list', error: { code } },
      exitCode,
    });
  });
});
