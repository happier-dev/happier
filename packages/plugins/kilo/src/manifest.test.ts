import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import { describe, expect, it } from 'vitest';

import { KILO_AGENT_SETTINGS_CONTRIBUTION } from './agentSettings/definition.js';
import { PLUGIN_MANIFEST } from './manifest.js';

describe('Kilo plugin manifest', () => {
  it('uses the strict target manifest and declares its custom ACP handoff', () => {
    expect(ingestPluginManifestV2(PLUGIN_MANIFEST)).toMatchObject({ ok: true });
    expect(PLUGIN_MANIFEST).not.toHaveProperty('uses');
    expect(PLUGIN_MANIFEST).not.toHaveProperty('permissions');
    expect(PLUGIN_MANIFEST).not.toHaveProperty('activationEvents');
    expect(PLUGIN_MANIFEST).toMatchObject({ entrypoints: { daemon: './.happier-plugin/daemon.js' } });
    expect(PLUGIN_MANIFEST).not.toHaveProperty('activation');
    expect(PLUGIN_MANIFEST).toMatchObject({
      hostAccess: {
        required: [{
          id: 'kilo-workspace', capability: 'filesystem',
          scope: { locations: [{ root: 'workspace' }], access: ['read'] },
        }, {
          id: 'kilo-process',
          capability: 'process',
          scope: {
            executables: [{ kind: 'systemTool', id: 'kilo-cli' }],
            envKeys: expect.arrayContaining(['KILO_PERMISSION']),
          },
        }],
        optional: [],
      },
      contributes: {
        agents: [{
          id: 'kilo', title: 'Kilo', primary: 'sessions',
          runtime: { kind: 'custom' },
          surfaces: { externalSession: { sources: [{ sourceKind: 'kiloStorage', contentSearch: true }] } },
          capabilities: {
            skills: {
              delivery: 'none', nativeDisable: 'unsupported', liveReload: 'unsupported',
              nativeRoots: {
                user: [['.agents', 'skills'], ['.claude', 'skills'], ['.kilo', 'skills']],
                project: [['.agents', 'skills'], ['.claude', 'skills'], ['.kilo', 'skills'], ['.kilocode', 'skills']],
              },
            },
            sessions: { open: ['create', 'resume', 'fork'], delivery: ['newTurn', 'followUp'], cancel: true },
          },
        }],
        systemTools: [{ id: 'kilo-cli', executableNames: ['kilo'] }],
        settings: [KILO_AGENT_SETTINGS_CONTRIBUTION],
      },
    });
  });

  it('exposes Kilo Gateway Chat, Responses and Messages on the same origin with the same bearer', () => {
    const [gateway] = PLUGIN_MANIFEST.contributes.providers;
    expect(gateway.endpointTemplates.map(({ protocol, baseUrl }) => ({ protocol, baseUrl }))).toEqual([
      { protocol: 'openai-chat', baseUrl: 'https://ai-gateway.kilo.ai/api/v1' },
      { protocol: 'openai-responses', baseUrl: 'https://ai-gateway.kilo.ai/api/v1' },
      { protocol: 'anthropic', baseUrl: 'https://ai-gateway.kilo.ai/api/v1' },
    ]);
    expect(gateway.credential).toMatchObject({ required: false, transports: [{
      protocols: ['openai-chat', 'openai-responses', 'anthropic'],
      destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
    }] });
  });
});
