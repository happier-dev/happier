import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';

import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { CODEBUDDY_PLUGIN } from '../../../../../../../packages/plugins/codebuddy/src/manifest';
import { createCodeBuddyAgentRuntime } from '../../../../../../../packages/plugins/codebuddy/src/agent/runtime/factory';
import { DROID_PLUGIN } from '../../../../../../../packages/plugins/droid/src/manifest';
import { createDroidAgentRuntime } from '../../../../../../../packages/plugins/droid/src/agent/runtime/factory';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createManagedSessionHookControl } from '@/session/actions/externalSessions/pluginSessionHookManagementHost';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createPublicAcpSession } from './createPublicAcpSession';

const hooks = { Stop: [{ hooks: [{ type: 'command', command: 'printf hook-fixture' }] }] };
const services = createUnavailablePluginServices();

it.each([
  {
    plugin: CODEBUDDY_PLUGIN, factory: createCodeBuddyAgentRuntime, agentId: 'codebuddy',
    relative: '.codebuddy/settings.json', nested: false, before: { hooks, language: 'en' },
    disabled: { hooks, language: 'en', disableAllHooks: true }, scope: 'workspace',
  },
  {
    plugin: DROID_PLUGIN, factory: createDroidAgentRuntime, agentId: 'droid',
    relative: '.factory/hooks.json', nested: false, before: hooks,
    disabled: { ...hooks, hooksDisabled: true }, scope: 'user',
  },
  {
    plugin: DROID_PLUGIN, factory: createDroidAgentRuntime, agentId: 'droid',
    relative: '.factory/settings.json', nested: true, before: { hooks, telemetryEnabled: false },
    disabled: { hooks: { ...hooks, hooksDisabled: true }, telemetryEnabled: false }, scope: 'workspace',
  },
])('lists and persists a toggle in $agentId $relative across ACP Session reopen', async ({
  plugin, factory, agentId, relative, nested, before, disabled, scope,
}) => {
  await withTempDir('acp-vendor-hooks-', async directory => {
    const project = join(directory, 'project');
    const cwd = nested ? join(project, 'nested') : project;
    const home = join(directory, 'home');
    const path = join(scope === 'user' ? home : project, relative);
    await mkdir(cwd, { recursive: true });
    await mkdir(home, { recursive: true });
    if (nested) execFileSync('git', ['init', '--quiet', project]);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(before));

    const script = writeAcpTestAgentScript({ dir: directory, fileName: 'hooks-agent.mjs', source: String.raw`
      import { createInterface } from 'node:readline';
      const modes = ${JSON.stringify(agentId === 'droid' ? { modes: { currentModeId: 'auto-medium', availableModes: [{ id: 'normal', name: 'Normal' }, { id: 'auto-medium', name: 'Auto (Medium)' }] } } : {})};
      for await (const line of createInterface({ input: process.stdin })) {
        const {id, method} = JSON.parse(line);
        if (id === undefined) continue;
        const result = method === 'initialize' ? {protocolVersion:1, agentCapabilities:{loadSession:true}}
          : method === 'session/new' ? {sessionId:'native-session', ...modes} : method === 'session/load' ? modes : {};
        process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
      }
    ` });
    const signal = new AbortController().signal;
    const sessionId = 'hooks-session';
    const agent = PluginAgentContributionV2Schema.parse(plugin.manifest.contributes.agents?.find(entry => entry.id === agentId));
    const launchEnvironment = { values: { HOME: home, USERPROFILE: home }, unset: ['CODEBUDDY_CONFIG_DIR'] };
    const runtime = await factory({ plugin: { id: plugin.manifest.id, version: plugin.manifest.version }, agent: { id: agentId }, signal });
    const fixture = createAcpSessionRuntimeContextFixture({
      agent, pluginId: plugin.manifest.id, sessionId, directory: cwd, signal,
      services: { ...services, connectedAccounts: { ...services.connectedAccounts, async getBinding() { return null; } } },
      protocols: { acp: { open: (request, options) => createPublicAcpSession(request, options, {
        pluginId: plugin.manifest.id, agentId, signal, isCurrent: () => true,
        systemTools: { resolve: async ({ toolId }) => ({ toolId, launch: {
          kind: 'binary', executablePath: process.execPath, args: [script],
        } }) },
        interactions: { async request() { throw new Error('Unexpected interaction'); } },
        media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
        models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
      }) } },
    });
    try {
      const session = await runtime.sessions!.open({ kind: 'create', sessionId, cwd, launchEnvironment }, fixture.context);
      let hookId: string;
      try {
        expect(session.managedSessionHooks, 'native managed hooks').toBeDefined();
        const control = createManagedSessionHookControl({ sessionId, operations: session.managedSessionHooks! });
        const inventory = await control({ operation: 'list' });
        expect(inventory).toMatchObject({ ok: true, sessionId, hooks: [{ event: 'Stop', scope, enabled: true }] });
        expect(JSON.stringify(inventory)).not.toContain('printf hook-fixture');
        if (!inventory.ok || inventory.operation !== 'list' || inventory.hooks.length !== 1) throw new Error('Expected one hook file');
        hookId = inventory.hooks[0]!.id;
        await expect(control({ operation: 'set_enabled', hookId, enabled: false }))
          .resolves.toMatchObject({ ok: true, enabled: false, restartRequired: agentId === 'codebuddy' });
        expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(disabled);
      } finally { await session.dispose(); }

      const reopened = await runtime.sessions!.open({
        kind: 'resume', sessionId, cwd, providerSessionId: 'native-session', launchEnvironment,
      }, fixture.context);
      try {
        const control = createManagedSessionHookControl({ sessionId, operations: reopened.managedSessionHooks! });
        await expect(control({ operation: 'list' }))
          .resolves.toMatchObject({ ok: true, sessionId, hooks: [{ id: hookId, scope, enabled: false }] });
        await expect(control({ operation: 'set_enabled', hookId, enabled: true }))
          .resolves.toMatchObject({ ok: true, enabled: true });
      } finally { await reopened.dispose(); }
    } finally { await fixture.dispose(); }
  });
});
