import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';

import { runAddedHostedSession, readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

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
