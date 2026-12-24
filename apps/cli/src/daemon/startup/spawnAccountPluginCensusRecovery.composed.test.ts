import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import axios from 'axios';
import { PluginAvailabilityIntentsListActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability';

import { readDaemonPluginCatalog } from '@/daemon/controlClient';
import { daemonPost } from '@/daemon/controlHttp';
import { createFirstConversationAgentFixture } from '@/daemon/testkit/firstConversationAgent.testkit';
import { startInstalledDaemonFixture } from '@/daemon/testkit/installedDaemon.composed.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';

vi.mock('node:fs/promises', async (importOriginal) => {
  const filesystem = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...filesystem,
    // The test runner can be inside the jobs slice without access to a systemd user bus.
    readFile: (...args: Parameters<typeof filesystem.readFile>) => args[0] === '/proc/self/cgroup'
      ? Promise.resolve('0::/user.slice\n')
      : filesystem.readFile(...args),
  };
});

it('opens a Session through its selected Agent while another Account plugin still cannot be read', async () => {
  const agentTarget = { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } } as const;
  const unrelatedPlugin = 'happier.agent.codex';
  const post = axios.post;
  let starting = true;
  const recoveredPlugin = 'happier.agent.claude';
  let startRead: readonly string[] | undefined;
  const census = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    if (!String(url).endsWith('/intents/list') || body?.omitDeclarations === true) return post(url, body, options);
    if (starting) {
      throw Object.assign(new axios.AxiosError('Fixture Home unavailable'), {
        response: { status: 503, data: { error: 'database_connection_unavailable' } },
      });
    }
    // Later reads follow Home's own change notices; the first one belongs to the start.
    startRead ??= body.pluginIds;
    const response = await post(url, body, options);
    const page = PluginAvailabilityIntentsListActionOutputV1Schema.parse(response.data);
    // Home answers for every plugin but one, which stays failed on each later read too.
    const failed = ({ pluginId }: Readonly<{ pluginId: string }>) => pluginId === unrelatedPlugin;
    return { ...response, data: { ...page,
      intentReads: page.intentReads.filter(entry => !failed(entry)),
      failedPluginIds: [...page.failedPluginIds, ...page.intentReads.filter(failed).map(entry => entry.pluginId)],
    } };
  });
  let fixture: Awaited<ReturnType<typeof startInstalledDaemonFixture>> | undefined;
  try {
    fixture = await startInstalledDaemonFixture({ plugins: [createFirstConversationAgentFixture('Recovery fixture')] });
    const readEnablement = () => pluginReloadController.getState().activeRegistry?.contributes.pluginEnablementById;
    const failed = await pluginReloadController.acquireExecutableRuntimeRegistry();
    try {
      expect(failed?.registry.contributes.pluginEnablementById?.[agentTarget.identity.pluginId])
        .toMatchObject({ enabled: false, unavailableCode: 'plugin_account_census_failed' });
    } finally {
      await failed?.release();
    }
    starting = false;
    // Let the Session startup lifecycle complete without the runner's inherited HTTP deadline.
    const result: unknown = await daemonPost('/spawn-session', {
      directory: fixture.directory, spawnNonce: randomUUID(), agentTarget,
    }, { timeoutMs: null });
    expect(result, JSON.stringify(result)).toMatchObject({ success: true, sessionId: expect.any(String) });
    // The Session needs the other plugins' tools as well, so the start asks again for every one that failed.
    expect(startRead).toEqual(expect.arrayContaining([agentTarget.identity.pluginId, recoveredPlugin, unrelatedPlugin]));
    expect(readEnablement()?.[recoveredPlugin]).toMatchObject({ enabled: true });
    await expect(readDaemonPluginCatalog()).resolves.toMatchObject({ kind: 'available', plugins: expect.arrayContaining([
      expect.objectContaining({ pluginId: agentTarget.identity.pluginId, enabled: true }),
      expect.objectContaining({ pluginId: unrelatedPlugin, enabled: false }),
    ]) });
    expect(readEnablement()?.[agentTarget.identity.pluginId]).toMatchObject({ enabled: true });
    expect(readEnablement()?.[unrelatedPlugin]).toMatchObject({ enabled: false, unavailableCode: 'plugin_account_census_failed' });
  } finally {
    try { await fixture?.stop(); }
    finally { census.mockRestore(); }
  }
}, 360_000);
