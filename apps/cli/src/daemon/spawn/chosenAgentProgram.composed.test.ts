import { mkdirSync, symlinkSync, renameSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { PluginManifestV2Schema } from '@happier-dev/protocol';
import { PLUGIN_MANIFEST as CURSOR_MANIFEST } from '@happier-dev/plugins-cursor/manifest';
import { expect, it, onTestFinished } from 'vitest';

import { bindAgentCliLaunchSpec } from '@/packagedRuntime/managedTools/agentCliLaunchSpec';
import { requireAgentCliCommand, resolveAgentCliRuntimeSpecForLookupId } from '@/packagedRuntime/managedTools/requireAgentCliCommand';
import { projectBuiltInAgents } from '@/plugins/projection/registry/builtIn/agents';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import { BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS } from '@/plugins/projection/registry/sources/generatedBundledPlugins';
import { createDeclaredAgentCliSystemToolService } from '@/plugins/runtime/exec/system/tools/agentCliBinding';
import { createStablePluginEventsBroker } from '@/plugins/runtime/invocation/services/events';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createProductionPluginSettingsHostFactory } from '@/plugins/runtime/invocation/services/settingsHost';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { validateSpawnAgentCliLaunch } from './resolveSpawnChildEnvironment';

const manifest = PluginManifestV2Schema.parse(CURSOR_MANIFEST);

it('starts the program a person chose for Cursor, and names it when it is missing', async () => {
  const agents = projectBuiltInAgents({
    manifestAgents: manifest.contributes.agents.map((definition) => ({
      ...projectManifestAgentContribution({ definition, pluginId: manifest.id, provenance: 'first_party',
        source: { kind: 'bundled' }, systemTools: manifest.contributes.systemTools }),
      hostAccess: manifest.hostAccess,
    })),
    registrationBindings: BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS.filter((binding) => binding.identity.pluginId === manifest.id),
  });
  const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
    contributes: createResolvedContributionRegistry({ agents, activationTargets: [] }), pluginIds: [],
  } });
  onTestFinished(async () => await fixture.dispose());
  const happyHomeDir = fixture.happyHomeDir;
  const program = (name: string) => {
    const dir = join(happyHomeDir, name);
    mkdirSync(dir, { recursive: true });
    return writeExecutableShimSync({ dir, fileName: process.platform === 'win32' ? 'cursor-agent.cmd' : 'cursor-agent',
      contents: process.platform === 'win32' ? `@echo off\r\n<nul set /p=${name}\r\n` : `#!/bin/sh\nprintf ${name}\n` });
  };
  program('installed');
  const chosen = program('chosen');
  const processEnv = { ...process.env, HOME: happyHomeDir, USERPROFILE: happyHomeDir, HAPPIER_HOME_DIR: happyHomeDir,
    HAPPIER_CURSOR_PATH: '', PATH: [join(happyHomeDir, 'installed'), process.env.PATH ?? ''].join(delimiter) };

  // The real Settings owner writes what the App's plugin settings write.
  const settings = createProductionPluginSettingsHostFactory({
    accountScoped: false, storagePaths: resolvePluginStorePaths({ happyHomeDir }), broker: createStablePluginEventsBroker(),
  })(manifest.contributes.settings.map((contribution) => ({ pluginId: manifest.id, contribution }))).bind({
    plugin: { id: manifest.id, version: manifest.version }, contribution: { id: 'cursor', qualifiedId: `${manifest.id}/agents/cursor` },
    occurrenceId: '1', correlationId: 'settings', surface: 'cli', signal: new AbortController().signal, isOccurrenceCurrent: () => true,
  });
  const daemonSettings = settings!.forScope({ kind: 'daemon' });
  const admit = () => validateSpawnAgentCliLaunch({ agentId: 'cursor', options: { directory: happyHomeDir }, processEnv, happyHomeDir,
    pluginRuntimeRegistry: fixture.registry });
  const start = async (toolId = 'cursor-agent') => {
    const admitted = await admit();
    if (!admitted.ok || !admitted.launchSpec) throw new Error('Cursor must be admitted');
    const definitions = manifest.contributes.systemTools.map((tool) => ({ toolId: tool.id, displayName: 'Cursor', lookupNames: tool.executableNames }));
    const exec = createStablePluginExecService({ environment: {}, signal: new AbortController().signal, isOccurrenceCurrent: () => true,
      systemTools: createDeclaredAgentCliSystemToolService({ agentId: 'cursor', localAgentId: 'cursor', binding: { toolId: 'cursor-agent' },
        runtimeSpec: resolveAgentCliRuntimeSpecForLookupId('cursor', { catalogSnapshot: fixture.registry.contributes }),
        agentCliLaunch: bindAgentCliLaunchSpec({ localAgentId: 'cursor', spec: admitted.launchSpec }), definitions, processEnv,
        delegate: { async resolve() { throw new Error('The Session must start the admitted program'); } } }),
      async resolveExecutable() { throw new Error('unused'); }, async resolvePath() { throw new Error('unused'); } });
    const granted = await exec.systemTools.resolve({ toolId, purpose: 'Start Cursor' });
    return new TextDecoder().decode((await exec.run({ executable: granted.executable })).stdout);
  };

  await expect(start()).resolves.toBe('installed');
  await daemonSettings.set('cursorAgentFallbackEnabled', false);
  const knownDir = join(happyHomeDir, process.platform === 'win32' ? 'cursor-agent' : '.local/bin');
  mkdirSync(knownDir, { recursive: true });
  const primaryName = process.platform === 'win32' ? 'cursor-agent.cmd' : 'cursor-agent';
  const knownPrimary = join(knownDir, primaryName);
  renameSync(join(happyHomeDir, 'installed', primaryName), knownPrimary);
  processEnv.PATH = join(happyHomeDir, 'installed');
  Object.assign(processEnv, { LOCALAPPDATA: happyHomeDir, HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: '1' });
  await expect(start('cursor-agent-no-fallback')).resolves.toBe('installed');

  if (process.platform !== 'win32') {
    // A vendor alias can point at a primary program outside the search locations.
    const unmappedPrimary = join(happyHomeDir, 'unmapped', primaryName);
    mkdirSync(join(happyHomeDir, 'unmapped'));
    renameSync(knownPrimary, unmappedPrimary);
    symlinkSync(unmappedPrimary, join(happyHomeDir, 'installed', 'agent'));
    await expect(start()).resolves.toBe('installed');
    await expect(start('cursor-agent-no-fallback')).rejects.toMatchObject({ code: 'agent_cli_missing' });
  }

  await daemonSettings.set('cursorBinaryPath', chosen);
  await expect(start()).resolves.toBe('chosen');
  // Sign-in checks, model lists and the terminal ask this owner.
  const catalogSnapshot = fixture.registry.contributes;
  expect(requireAgentCliCommand('cursor', { processEnv, catalogSnapshot })).toBe(chosen);

  const missing = join(happyHomeDir, 'gone', 'cursor-agent');
  await daemonSettings.set('cursorBinaryPath', missing);
  await expect(admit()).resolves.toMatchObject({ ok: false, errorMessage: expect.stringContaining(missing),
    errorDetail: { code: 'agent_program_unavailable', message: expect.stringContaining(missing) } });
  expect(() => requireAgentCliCommand('cursor', { processEnv, catalogSnapshot })).toThrow(missing);
});
