import { randomUUID } from 'node:crypto';
import { PluginAvailabilityIntentsListActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { expect, it, vi } from 'vitest';

import { readDaemonPluginCatalog } from '@/daemon/controlClient';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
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

it('starts sibling Sessions when one plugin has unreadable exact Home fields', async () => {
  const agentTarget = { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } };
  const unavailablePlugin = 'happier.agent.pi';
  const claudeTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
  let widenedExactParts = false;
  let fixture: Awaited<ReturnType<typeof startInstalledDaemonFixture>> | undefined;
  try {
    fixture = await startInstalledDaemonFixture({
      plugins: [createFirstConversationAgentFixture('Compatibility fixture')],
      rewriteHttpAnswer({ method, path, status }, payload) {
        if (method !== 'POST' || path !== '/v1/plugins/availability/intents/list' || status !== 200) return payload;
        const answer: unknown = JSON.parse(payload);
        const page = PluginAvailabilityIntentsListActionOutputV1Schema.parse(answer);
        return JSON.stringify({ ...page, futureField: true, intentReads: page.intentReads.map(entry => {
          if (entry.pluginId !== unavailablePlugin) return entry;
          widenedExactParts = true;
          return { ...entry, response: {
            ...entry.response,
            currentDeclaration: { declarationDigestSha256: `sha256:${'a'.repeat(64)}`, futureDeclarationField: true },
            managedResources: [{
              managedId: 'resource', homeId: 'home', custodianAccountId: 'account', intentRevision: 1,
              allocation: 'unsubmitted', opaquePreset: true, futureResourceField: true,
            }],
          } };
        }) });
      },
    });
    const result: unknown = await daemonPost('/spawn-session', {
      directory: fixture.directory, spawnNonce: randomUUID(), agentTarget,
    }, { timeoutMs: null });
    const claude: unknown = await daemonPost('/spawn-session', {
      directory: fixture.directory, spawnNonce: randomUUID(), agentTarget: claudeTarget,
    }, { timeoutMs: null });
    const codex: unknown = await daemonPost('/spawn-session', {
      directory: fixture.directory, spawnNonce: randomUUID(),
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    }, { timeoutMs: null });
    expect(widenedExactParts).toBe(true);
    expect(claude, JSON.stringify({ claude, codex, result })).not.toMatchObject({
      errorDetail: { code: 'plugin_account_census_failed' },
    });
    expect(codex, JSON.stringify(codex)).not.toMatchObject({
      errorDetail: { code: 'plugin_account_census_failed' },
    });
    const pi: unknown = await daemonPost('/spawn-session', {
      directory: fixture.directory, spawnNonce: randomUUID(),
      agentTarget: { kind: 'agent', identity: { pluginId: unavailablePlugin, localId: 'pi' } },
    }, { timeoutMs: null });
    expect(pi).toMatchObject({
      success: false,
      errorDetail: { code: 'plugin_account_census_failed',
        message: "Your Home answered, but this computer couldn't read what it says about this plugin. Update Happier on this computer, then try again.",
        failureCause: { actionCause: { phase: 'plugins.account_census', httpStatus: 200 } },
      },
    });
    expect(pluginReloadController.getState().activeRegistry?.contributes.pluginEnablementById?.[unavailablePlugin])
      .toMatchObject({ enabled: false, unavailableCode: 'plugin_account_census_failed' });
    await expect(readDaemonPluginCatalog()).resolves.toMatchObject({ kind: 'available', plugins: expect.arrayContaining([
      expect.objectContaining({ pluginId: unavailablePlugin, enabled: false }),
      expect.objectContaining({ pluginId: agentTarget.identity.pluginId, enabled: true }),
    ]) });
    expect(result).toMatchObject({ success: true, sessionId: expect.any(String) });
  } finally {
    await fixture?.stop();
  }
}, 360_000);
