import { describe, expect, it } from 'vitest';

import { derivePluginDaemonContributionRegistrationRights } from '@happier-dev/protocol';

import { PLUGIN_MANIFEST } from './manifest.js';

describe('Qwen plugin manifest', () => {
  it('declares the Qwen runtime and its supported Session and Run capabilities', () => {
    expect(PLUGIN_MANIFEST).not.toHaveProperty('uses');
    expect(PLUGIN_MANIFEST).not.toHaveProperty('permissions');
    expect(PLUGIN_MANIFEST).not.toHaveProperty('activationEvents');
    expect(PLUGIN_MANIFEST).toMatchObject({ entrypoints: { daemon: './.happier-plugin-build/daemon.js' } });
    expect(PLUGIN_MANIFEST).not.toHaveProperty('activation');
    expect(PLUGIN_MANIFEST).toMatchObject({
      hostAccess: {
        required: [{
          id: 'qwen-native-history',
          capability: 'filesystem',
          scope: { locations: [{ root: 'workspace' }], access: ['read'] },
        }, {
          id: 'qwen-process',
          capability: 'process',
          scope: { executables: [{ kind: 'systemTool', id: 'qwen-cli' }] },
        }],
        optional: [],
      },
      contributes: {
        agents: [{
          id: 'qwen', title: 'Qwen Code', primary: 'sessions',
          runtime: {
            kind: 'custom',
          },
          capabilities: {
            surfaces: ['externalSessions'],
            sessions: {
              open: ['create', 'resume', 'fork'],
              delivery: ['newTurn', 'followUp'],
              cancel: true,
              configuration: true,
              executionRunContext: { versions: [1] },
            },
          },
          surfaces: {
            externalSession: {
              sources: [{
                sourceKind: 'qwenRuntimeDir',
                contentSearch: true,
                schema: { fields: [{ kind: 'literal', name: 'kind', value: 'qwenRuntimeDir' },
                  { kind: 'string', name: 'runtimeDir', min: 1, max: 10_000, nullish: true }] },
                key: { segments: [{ kind: 'literal', value: 'qwenRuntimeDir' }, { kind: 'field', field: 'runtimeDir' }] },
                instances: [{ kind: 'default', constants: {} }],
              }],
            },
          },
        }],
        systemTools: [{ id: 'qwen-cli', executableNames: ['qwen'] }],
      },
    });
  });

  it('requires both runtime factories and the native Session reader at daemon registration', () => {
    expect(derivePluginDaemonContributionRegistrationRights(
      PLUGIN_MANIFEST.contributes as unknown as Readonly<Record<string, unknown>>,
    )).toMatchObject([{
      family: 'agents', localId: 'qwen', target: { realm: 'daemon' },
      requiredFields: ['factory', 'sessionRunnerFactory', 'externalSessions'],
    }]);
  });
});
