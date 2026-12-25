import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import { describe, expect, it } from 'vitest';

import { AGENT_DEFINITION } from './agent/definition.js';
import { PLUGIN_MANIFEST } from './manifest.js';

describe('Factory Droid plugin manifest', () => {
  it('ingests the Droid launch leaf with Connected Accounts', () => {
    expect(ingestPluginManifestV2(PLUGIN_MANIFEST)).toMatchObject({ ok: true });
    expect(PLUGIN_MANIFEST).toHaveProperty('entrypoints.daemon', './.happier-plugin-build/daemon.js');
    expect(PLUGIN_MANIFEST.contributes.agents).toEqual([
      expect.objectContaining({
        id: 'droid',
        runtime: { kind: 'custom', cloud: true, permissionModeMapping: { default: ['auto-medium', 'auto-low'], 'read-only': 'normal', 'safe-yolo': ['auto-low', 'normal'], yolo: ['auto-high', 'auto-medium', 'auto-low'], plan: 'spec' },
          readOnlyPermissionModeConfigOptionId: 'autonomy_level' },
        connectedAccounts: expect.arrayContaining([
          expect.objectContaining({ purpose: 'openai-api-key', materializationKinds: ['environment'] }),
        ]),
        primary: 'sessions',
      }),
    ]);
    expect(PLUGIN_MANIFEST.contributes.agents[0]).not.toHaveProperty('factory');
    expect(PLUGIN_MANIFEST.contributes.agents[0]).not.toHaveProperty('providerRequirements');
  });

  it('projects capabilities from the agent definition through the canonical owner', () => {
    const [agent] = PLUGIN_MANIFEST.contributes.agents;
    const { skills, providerStateSharing, cloudModels, ...coreCapabilities } = agent.capabilities;
    expect(cloudModels).toBe(true);
    // The manifest must equal the canonical projection of its own definition:
    // hand-copied capability blocks (and a session-primary `executionRuns`
    // restatement) drift from the definition and fail manifest ingest.
    expect(coreCapabilities).toEqual(
      projectAgentCapabilitiesV2FromDefinition(AGENT_DEFINITION.core, {
        surfaces: ['externalSessions'],
        sessions: {
          open: ['create', 'resume'],
          delivery: ['newTurn', 'followUp'],
          cancel: true,
          configuration: true,
          executionRunContext: { versions: [1] },
        },
      }),
    );
    expect(skills).toMatchObject({
      delivery: 'none', nativeDisable: 'unsupported', liveReload: 'unsupported',
    });
    expect(providerStateSharing).toMatchObject({ config: { supported: false }, state: { supported: true } });
    // Terminal hosting is derived from `localControl.attachStrategy`, and tool
    // delivery from the definition's tool facts — never restated by hand.
    expect(agent.capabilities).toMatchObject({
      surfaces: expect.arrayContaining(['terminal', 'externalSessions']),
      tools: { delivery: 'native_mcp' },
    });
    expect(agent.capabilities).not.toHaveProperty('executionRuns');
  });
});
