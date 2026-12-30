import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { invokeCliPreflightMethod } from '@/capabilities/probes/agentPreflight';
import { projectAgentConnectedAccountLaunchCatalogEntry, projectAgentPreflightSessionControlsCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';
import { ANTIGRAVITY_PLUGIN } from '../../../../../packages/plugins/antigravity/src/manifest';
import { withAntigravityProfileEngine } from './acp';
import { openSession } from './host';

it.each(['default', 'custom'] as const)('uses the %s Machine profile for both the cold picker and Session', profile =>
  withAntigravityProfileEngine(async engine => {
    const activation = await createPluginTestkit({ manifest: ANTIGRAVITY_PLUGIN.manifest, module: { activate: ANTIGRAVITY_PLUGIN.activate } });
    try {
      const registration = activation.registration('agents', 'antigravity');
      if (!registration?.preflightSessionControls || !registration.connectedAccountLaunch) throw new Error('Missing Antigravity registration');
      const executable = engine.writePreflightExecutable('agy');
      const geminiHome = join(engine.cwd, 'custom home');
      await mkdir(geminiHome);
      const environment = { ...engine.env, HAPPIER_HOME_DIR: engine.cwd, PATH: engine.cwd, ...(profile === 'custom' ? { GEMINI_HOME: geminiHome } : {}) };
      const toolId = 'antigravity-cli';
      const projected = projectAgentPreflightSessionControlsCatalogEntry({
        agentId: 'antigravity', preflightSessionControls: registration.preflightSessionControls,
        systemTools: [{ id: toolId, title: 'Antigravity', executableNames: [executable] }],
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      });
      const launch = projectAgentConnectedAccountLaunchCatalogEntry({
        agentId: 'antigravity', pluginId: ANTIGRAVITY_PLUGIN.manifest.id,
        hostAccess: ANTIGRAVITY_PLUGIN.manifest.hostAccess, connectedAccountLaunch: registration.connectedAccountLaunch, isCurrent: () => true,
      });
      const result = await runAddedHostedSession({ environment, workingDirectory: engine.cwd, end() {} }, () => invokeCliPreflightMethod('antigravity', 'probeModels', {
        cwd: engine.cwd, bypassCache: true,
      }, {
        agentCatalogEntry: { id: 'antigravity', cliSubcommand: 'antigravity', vendorResumeSupport: 'unsupported', ...projected, ...launch },
        accountContext: { credentials: null, accountSettings: null },
      }, {}));
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { source: 'dynamic', availableModels: expect.arrayContaining([expect.objectContaining({ id: engine.model })]) } });
      const session = await openSession({ ...engine, env: environment }, null);
      try {
        const args = ['acp', ...(profile === 'custom' ? ['--gemini-dir', geminiHome, '--app-data-dir', 'antigravity-cli'] : [])];
        expect(engine.readLaunchArguments()).toEqual([args, args]);
        expect(engine.vendor.prompts).toEqual([]);
      } finally { await session.endRuntime(); }
    } finally { await activation.dispose(); }
  }));
