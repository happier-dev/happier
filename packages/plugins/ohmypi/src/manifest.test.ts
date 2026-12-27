import { readFileSync } from 'node:fs';
import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import { describe, expect, it } from 'vitest';

import { PLUGIN_MANIFEST } from './manifest.js';
import { OH_MY_PI_AGENT_SETTINGS_CONTRIBUTION } from './agentSettings/definition.js';

describe('OhMyPi plugin manifest', () => {
  it('is shippable and declares its custom session and external-session surfaces', () => {
    const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { happier?: { pluginScaffold?: { shipping?: unknown } } };
    expect(packageJson.happier?.pluginScaffold?.shipping).not.toBe('reservation_only');
    expect(ingestPluginManifestV2(PLUGIN_MANIFEST)).toMatchObject({ ok: true });
    expect(PLUGIN_MANIFEST.contributes.settings).toEqual([
      OH_MY_PI_AGENT_SETTINGS_CONTRIBUTION,
    ]);
    expect(PLUGIN_MANIFEST.contributes.agents[0]).toMatchObject({
      id: 'ohmypi', runtime: { kind: 'custom' }, primary: 'sessions',
      connectedAccounts: expect.arrayContaining([{
        purpose: 'openai-codex',
        service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
        required: false,
        materializationKinds: ['environment'],
        credentialKinds: ['oauth'],
      }, {
        purpose: 'openai',
        service: { pluginId: 'happier.voice.openai', localId: 'openai' },
        required: false,
        materializationKinds: ['environment'],
        credentialKinds: ['token'],
      }, {
        purpose: 'claude-subscription',
        service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' },
        required: false,
        materializationKinds: ['environment'],
        credentialKinds: ['token', 'oauth'],
      }, {
        purpose: 'anthropic',
        service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
        required: false,
        materializationKinds: ['environment'],
        credentialKinds: ['token'],
      }, {
        purpose: 'gemini',
        service: { pluginId: 'happier.agent.gemini', localId: 'gemini-account' },
        required: false,
        materializationKinds: ['environment', 'files'],
        credentialKinds: ['token'],
      }]),
      capabilities: {
        skills: {
          delivery: 'none', nativeDisable: 'unsupported', liveReload: 'unsupported',
          nativeRoots: {
            user: [['.omp', 'agent', 'skills'], ['.claude', 'skills'], ['.codex', 'skills'], ['.agent', 'skills'], ['.agents', 'skills']],
            project: [['.omp', 'skills'], ['.claude', 'skills'], ['.codex', 'skills'], ['.agent', 'skills'], ['.agents', 'skills'], ['.github', 'skills']],
          },
        },
        surfaces: ['externalSessions'],
        sessions: {
          executionRunContext: { versions: [1] },
        },
      },
      surfaces: {
        externalSession: {
          sources: [{
            sourceKind: 'ohMyPiAgentDir',
            key: {
              segments: [
                { kind: 'literal', value: 'ohMyPiAgentDir' },
                { kind: 'field', field: 'agentDir' },
              ],
            },
            instances: [{ kind: 'default', constants: {} }, {
              kind: 'agentSettingOverride',
              settingId: 'ohMyPiAgentDir',
              field: 'agentDir',
              normalization: 'configuredPath',
              constants: {},
            }],
          }],
        },
      },
    });
    expect(PLUGIN_MANIFEST.contributes.agents[0]?.capabilities).not.toHaveProperty('executionRuns');
  });

  it('declares the prerequisite hook as data without a handler reference', () => {
    expect(PLUGIN_MANIFEST.contributes.hooks).toEqual([
      expect.objectContaining({ id: 'resolve-prerequisites', on: 'agent.resolvePrerequisites', filters: { agentId: 'ohMyPi' } }),
      expect.objectContaining({ id: 'augment-spawn-env', on: 'agent.spawnEnv.augment', filters: { agentId: 'ohMyPi' } }),
    ]);
    expect(PLUGIN_MANIFEST.contributes.hooks[0]).not.toHaveProperty('handler');
  });
});
