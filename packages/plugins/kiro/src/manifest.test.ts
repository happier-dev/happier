import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it } from 'vitest';

import { KIRO_AGENT_SETTINGS_CONTRIBUTION } from './agentSettings/definition.js';
import { KIRO_PLUGIN, PLUGIN_MANIFEST } from './manifest.js';

describe('Kiro plugin manifest', () => {
  it('offers settled ACP history and preserves search in the v1 chat store', () => {
    const sources = PLUGIN_MANIFEST.contributes.agents[0]?.surfaces?.externalSession?.sources;
    expect(sources).toMatchObject([
      { sourceKind: 'kiroAcpLocal' },
      { sourceKind: 'kiroChatStore', contentSearch: true },
    ]);
    expect(sources?.[0]).not.toHaveProperty('contentSearch');
    expect(sources?.[0]).not.toHaveProperty('terminalFollow');
  });
  it('uses the strict target manifest and declares its host-owned ACP runtime', () => {
    expect(ingestPluginManifestV2(PLUGIN_MANIFEST)).toMatchObject({ ok: true });
    expect(PLUGIN_MANIFEST).not.toHaveProperty('uses');
    expect(PLUGIN_MANIFEST).not.toHaveProperty('permissions');
    expect(PLUGIN_MANIFEST).not.toHaveProperty('activationEvents');
    expect(PLUGIN_MANIFEST).toMatchObject({ entrypoints: { daemon: './.happier-plugin-build/daemon.js' } });
    expect(PLUGIN_MANIFEST).not.toHaveProperty('activation');
    expect(PLUGIN_MANIFEST).toMatchObject({
      hostAccess: {
        required: expect.arrayContaining([expect.objectContaining({
          id: 'kiro-process',
          capability: 'process',
          scope: expect.objectContaining({ executables: [{ kind: 'systemTool', id: 'kiro-cli' }] }),
        })]),
        optional: [],
      },
      contributes: {
        agents: [{
          id: 'kiro', title: 'Kiro', primary: 'sessions',
          runtime: { kind: 'custom' },
          capabilities: { sessions: { open: ['create', 'resume', 'fork'], delivery: ['newTurn', 'steer', 'followUp'], cancel: true } },
        }],
        systemTools: [{ id: 'kiro-cli', executableNames: ['kiro-cli'] }],
        settings: [KIRO_AGENT_SETTINGS_CONTRIBUTION],
      },
    });
  });

  it('registers the local history scope and native auth with the ordinary runtime', async () => {
    const plugin = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate: KIRO_PLUGIN.activate } });
    try {
      expect(plugin.registration('agents', 'kiro')).toMatchObject({
        cliAuth: { detectAuthStatus: expect.any(Function) },
        externalSessions: { acpHistory: { sourceKind: 'kiroAcpLocal' } },
      });
      expect(PLUGIN_MANIFEST.contributes.agents[0]?.cli.auth).not.toHaveProperty('probe');
      expect(PLUGIN_MANIFEST.contributes.agents[0]?.cli.auth.nonInteractiveStatusProbe).toBe(true);
    } finally {
      await plugin.dispose();
    }
  });
});
