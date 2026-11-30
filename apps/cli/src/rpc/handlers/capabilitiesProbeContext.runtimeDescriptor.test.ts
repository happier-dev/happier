import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { resolveProbeBackendContext } from './capabilitiesProbeContext';

it('cancels a custodian preflight while its Profile Settings read is in flight', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'happier-probe-settings-',
    env: { HAPPIER_SERVER_URL: 'https://probe-home.test', HAPPIER_WEBAPP_URL: 'https://probe-home.test' } }, async () => {
    await writeStoredCredentialsForServerId(configuration.activeServerId, { token: 'probe-fixture-token', encryption: null });
    const cancellation = new AbortController();
    let cancelledAtHome: boolean | undefined;
    let selectedHome: string | undefined;
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      selectedHome = String(url);
      cancellation.abort();
      cancelledAtHome = config?.signal?.aborted;
      return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
    });
    onTestFinished(() => get.mockRestore());
    const outcome = await resolveProbeBackendContext({ profileId: 'work' }, { signal: cancellation.signal }).catch(error => error);
    expect(selectedHome).toBe('https://probe-home.test/v2/account/settings');
    expect(cancelledAtHome).toBe(true);
    expect(outcome).toMatchObject({ name: 'AbortError' });
  });
});

it('accepts only a canonical runtime descriptor belonging to the requested Agent', async () => {
  const runtimeDescriptorV1 = { v: 1, agentId: 'example.models/agent', agent: { variant: 'session' } };
  await expect(resolveProbeBackendContext({ agentId: 'example.models/agent', runtimeDescriptorV1 }))
    .resolves.toMatchObject({ runtimeDescriptorV1 });
  await expect(resolveProbeBackendContext({ agentId: 'another.models/agent', runtimeDescriptorV1 }))
    .rejects.toThrow();
  await expect(resolveProbeBackendContext({ agentId: 'example.models/agent', runtimeDescriptorV1: { v: 1 } }))
    .rejects.toThrow();
});
