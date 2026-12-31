import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import axios from 'axios';
import { PluginAvailabilityIntentsListActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability';

import { daemonPost } from '@/daemon/controlHttp';
import { createFirstConversationAgentFixture } from '@/daemon/testkit/firstConversationAgent.testkit';
import { startInstalledDaemonFixture } from '@/daemon/testkit/installedDaemon.composed.testkit';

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

it('starts a Session after daemon bootstrap reads additive plugin census answers', async () => {
  const agentTarget = { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } };
  const post = axios.post;
  const census = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    const response = await post(url, body, options);
    if (!String(url).endsWith('/intents/list')) return response;
    const page = PluginAvailabilityIntentsListActionOutputV1Schema.parse(response.data);
    return { ...response, data: { ...page, zzNewField: true,
      intentReads: page.intentReads.map(entry => ({ ...entry, zzNewField: true, response: {
        ...entry.response, zzNewField: true,
        hostingCapability: { ...entry.response.hostingCapability, zzNewField: true },
      } })),
    } };
  });
  let fixture: Awaited<ReturnType<typeof startInstalledDaemonFixture>> | undefined;
  try {
    fixture = await startInstalledDaemonFixture({ plugins: [createFirstConversationAgentFixture('Compatibility fixture')] });
    const result: unknown = await daemonPost('/spawn-session', {
      directory: fixture.directory, spawnNonce: randomUUID(), agentTarget,
    }, { timeoutMs: null });
    expect(result, JSON.stringify(result)).toMatchObject({ success: true, sessionId: expect.any(String) });
  } finally {
    try { await fixture?.stop(); }
    finally { census.mockRestore(); }
  }
}, 360_000);
