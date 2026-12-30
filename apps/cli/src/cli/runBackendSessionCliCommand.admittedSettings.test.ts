import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';

import { runAddedHostedSession, readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { WITHHELD_SESSION_ACCOUNT } from '@/agent/runtime/lifecycle/withheldSessionAccount';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { reloadConfiguration } from '@/configuration';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { writeCredentialsTokenOnly } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import { runBackendSessionCliCommand } from './runBackendSessionCliCommand';

it.each([undefined, 6])('refuses launch Settings version %s below floor 7 without a child Home read', async (version) => {
  const requests: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    response.writeHead(403, { 'Content-Type': 'application/json' }).end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture Home address');
  const end = vi.fn();
  const errorOutput = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const cause = await runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, () => runAddedHostedSession({
      environment: {}, workingDirectory: process.cwd(), end,
    }, async () => {
      await runBackendSessionCliCommand({
        context: {
          args: ['claude', '--started-by', 'daemon'], rawArgv: [], terminalRuntime: null,
          sessionStart: {
            credentials: { token: 'fixture-child-token', encryption: null }, machineId: 'fixture-machine',
            daemonAdmitted: true, settingsCustody: 'launch', accountSettingsVersionFloor: 7,
            ...(version === undefined ? {} : { accountSettingsContext: {
              source: 'network' as const, settings: accountSettingsParse({ backendEnabledByTargetKey: { 'agent:claude': false } }),
              settingsVersion: version, loadedAtMs: 42, settingsSecretsReadKeys: [], whenRefreshed: null,
            } }),
          },
        },
        backendIdForSessionRuntime: 'claude', agentIdForAccountSettings: 'claude', resolveSessionRuntimePreferences: null,
      });
      return readHostedSessionScope()?.failureCause;
    }));
    expect(cause).toMatchObject({ code: 'ACCOUNT_SETTINGS_STALE', phase: 'client_start', retryable: true });
    expect(end).toHaveBeenCalledOnce();
    expect(requests).toEqual([]);
  } finally {
    errorOutput.mockRestore();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

it('lets a dedicated runner read its own encrypted requester Settings on resume', async () => {
  const home = await mkdtemp(join(tmpdir(), 'happier-requester-resume-'));
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACCOUNT_SETTINGS_MODE']);
  env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto' });
  reloadConfiguration();
  const requests: Array<{ url: string | undefined; authorization: string | undefined }> = [];
  const server = createServer((request, response) => {
    requests.push({ url: request.url, authorization: request.headers.authorization });
    // Stop startup at the Home boundary without launching an Agent process.
    response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture Home address');
  const serverHttpBaseUrl = `http://127.0.0.1:${address.port}`;
  const serverId = 'fixture-home';
  const accountId = 'requester-account';
  const machineId = 'requester-machine';
  const sessionId = 'requester-session';
  const exited = new Error('Runner exited');
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw exited; });
  const errorOutput = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await expect(runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runBackendSessionCliCommand({
      context: {
        args: ['claude', '--started-by', 'daemon', '--existing-session', sessionId, '--profile', 'fixture-profile'],
        rawArgv: [], terminalRuntime: null,
        sessionStart: {
          credentials: {
            token: 'requester-bearer', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
            requesterSessionCredentialScope: {
              serverId, serverHttpBaseUrl, requesterSession: {
                sessionId, attribution: { accountId, serverId, machineId, installationId: 'fixture-installation' },
                machineAdmission: { custodianAccountId: accountId, role: 'manage' },
              },
            },
          },
          machineId, daemonAdmitted: true,
        },
      },
      backendIdForSessionRuntime: 'claude', agentIdForAccountSettings: 'claude', resolveSessionRuntimePreferences: null,
    }))).rejects.toBe(exited);
    expect(requests).toEqual([{ url: '/v2/account/settings', authorization: 'Bearer requester-bearer' }]);
  } finally {
    errorOutput.mockRestore();
    exit.mockRestore();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    env.restore();
    reloadConfiguration();
    await rm(home, { recursive: true, force: true });
  }
});

it.each([
  { label: "the Machine owner's own Session", withheld: false },
  { label: "another person's Session", withheld: true },
])("$label runs under the installed Account's Settings only when it is that Account's", async ({ withheld }) => {
  const home = await mkdtemp(join(tmpdir(), 'happier-withheld-account-'));
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR']);
  env.patch({ HAPPIER_HOME_DIR: home });
  reloadConfiguration();
  const bearers: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    bearers.push(request.headers.authorization);
    response.writeHead(403, { 'Content-Type': 'application/json' }).end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture Home address');
  const errorOutput = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await writeCredentialsTokenOnly({ token: 'owner-bearer' });
    await updateMachineRegistration(() => ({ machineId: 'owner-machine' }));
    // The launch hands over the owner's sign-in and Settings, which disable this Agent.
    await runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, () => runAddedHostedSession({
      environment: withheld ? { HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: WITHHELD_SESSION_ACCOUNT } : {},
      workingDirectory: home, end: () => undefined,
    }, () => runBackendSessionCliCommand({
      context: {
        args: ['claude', '--started-by', 'daemon'], rawArgv: [], terminalRuntime: null,
        sessionStart: {
          credentials: { token: 'owner-bearer', encryption: null }, machineId: 'owner-machine',
          daemonAdmitted: true, settingsCustody: 'launch', accountSettingsVersionFloor: 1,
          accountSettingsContext: {
            source: 'network' as const, settings: accountSettingsParse({ backendEnabledByTargetKey: { 'agent:claude': false } }),
            settingsVersion: 1, loadedAtMs: 42, settingsSecretsReadKeys: [], whenRefreshed: null,
          },
        },
      },
      backendIdForSessionRuntime: 'claude', agentIdForAccountSettings: 'claude', resolveSessionRuntimePreferences: null,
    })));
    const disabled = errorOutput.mock.calls.flat().some(entry => /disabled/iu.test(String(entry)));
    expect(disabled, JSON.stringify(errorOutput.mock.calls)).toBe(!withheld);
    expect(bearers.filter(bearer => bearer?.includes('owner-bearer'))).toEqual([]);
  } finally {
    errorOutput.mockRestore();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    env.restore();
    reloadConfiguration();
    await rm(home, { recursive: true, force: true });
  }
}, 60_000);
