import { mkdir, rename } from 'node:fs/promises';
import { basename, delimiter, join } from 'node:path';
import { expect, it } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PluginAgentContributionV2Schema, PluginManifestV2Schema } from '@happier-dev/protocol';
import { AgentModelsProbeObservationSchema } from '@happier-dev/protocol/capabilities';
import { CURSOR_PLUGIN } from '@happier-dev/plugins-cursor';
import { DROID_PLUGIN } from '@happier-dev/plugins-droid';

import { probeAgentModelsBestEffort } from '@/capabilities/probes/agentModelsProbe';
import { projectNativeAgentCliRuntimeDescriptor } from '@/plugins/projection/registry/agentCliRuntimeDescriptor';
import { projectAgentPreflightSessionControlsCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';
import { withCursorEngine, withDroidEngine } from './acp';

it.each([
  { agentId: 'cursor', plugin: CURSOR_PLUGIN, withEngine: withCursorEngine, toolId: 'cursor-agent', executableName: 'cursor-agent' },
  { agentId: 'droid', plugin: DROID_PLUGIN, withEngine: withDroidEngine, toolId: 'droid-cli', executableName: 'droid' },
] as const)('reads $agentId models through daemon preflight without a turn', async ({ agentId, plugin, withEngine, toolId, executableName }) => {
  const activation = await createPluginTestkit({ manifest: plugin.manifest, module: { activate: plugin.activate } });
  try {
    const preflight = activation.registration('agents', agentId)?.preflightSessionControls;
    const definition = PluginAgentContributionV2Schema.parse(plugin.manifest.contributes.agents?.find(entry => entry.id === agentId));
    const cli = definition.cli;
    if (!preflight || !cli) throw new Error('Expected the bundled ACP preflight declaration');
    await withEngine(async (engine) => {
      const executable = engine.writePreflightExecutable(executableName);
      const cursorBinDir = join(engine.cwd, process.platform === 'win32' ? 'cursor-agent' : '.local/bin');
      if (agentId === 'cursor') {
        await mkdir(cursorBinDir, { recursive: true });
        await rename(executable, join(cursorBinDir, basename(executable)));
      }
      const env = { ...process.env, ...engine.env, HAPPIER_HOME_DIR: engine.cwd,
        ...(agentId === 'cursor' ? {
          HOME: engine.cwd, USERPROFILE: engine.cwd, LOCALAPPDATA: engine.cwd, HAPPIER_CURSOR_PATH: '',
        } : {}),
        PATH: agentId === 'cursor' ? engine.cwd : [engine.cwd, process.env.PATH].filter(Boolean).join(delimiter) };
      const pluginSettings = agentId === 'cursor' ? {
        daemon: { cursorAgentFallbackEnabled: false },
      } : undefined;
      const projected = projectAgentPreflightSessionControlsCatalogEntry({
        agentId, preflightSessionControls: preflight,
        runtimeSpec: projectNativeAgentCliRuntimeDescriptor({
          agentId, pluginId: plugin.manifest.id, title: definition.title, cli,
        }),
        agentCliSystemTool: { toolId },
        systemTools: PluginManifestV2Schema.parse(plugin.manifest).contributes.systemTools,
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      });
      const params = {
        agentId, cwd: engine.cwd, env, pluginSettings, bypassCache: true,
        catalogEntry: { id: agentId, cliSubcommand: agentId, vendorResumeSupport: 'unsupported' as const, ...projected },
      };
      const models = AgentModelsProbeObservationSchema.parse(await probeAgentModelsBestEffort(params));
      expect(models).toMatchObject({ source: 'dynamic', availableModels: expect.arrayContaining([expect.objectContaining({ id: engine.model })]) });
      expect(engine.vendor.prompts).toEqual([]);
      if (agentId === 'cursor') {
        const cwd = join(engine.cwd, 'untrusted');
        await mkdir(cwd);
        // Cursor 2026.12.15's session/new refusal shape, with the fixture's directory substituted.
        engine.vendor.refuseStart('Workspace is not trusted', -32600, { workspacePath: cwd });
        const failed = AgentModelsProbeObservationSchema.parse(await probeAgentModelsBestEffort({ ...params, cwd }));
        expect(failed).toMatchObject({ refreshError: true, failureCause: {
          code: 'cursor_workspace_trust_required', phase: 'client_start', retryable: false,
        } });
        expect(engine.vendor.prompts).toEqual([]);
      }
    });
  } finally { await activation.dispose(); }
});
