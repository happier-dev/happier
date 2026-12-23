import { describe, expect, it } from 'vitest';

import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { SessionSetupBodyV1Schema } from './sessionSetupBodyV1.js';

const legacyKey = 'agent:claude';
const currentKey = buildBackendTargetKeyV2({
  kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
});
const model = { updatedAt: 1, ref: { agentTargetKey: legacyKey, modelId: 'claude-sonnet' } };
const configuration = {
  mode: { value: null, updatedAtMs: 1 },
  model: { value: null, updatedAtMs: 1 },
  permissionIntent: { value: null, updatedAtMs: 1 },
  options: {},
  providerEnvironment: { selection: { source: ['repo', { branch: 'release' }], previous: null } },
};

const retainedModel = { ...model, v: 1, ref: { ...model.ref, providerConnectionId: 'pc_one', modelId: 'model/a' } };
const currentModel = { ...model, v: 2, ref: { ...model.ref, source: 'native', agentTargetKey: currentKey } };

describe('Session Setup wire inputs', () => {
  it.each([[legacyKey, retainedModel], [currentKey, currentModel]] as const)(
    'retains the model variant and environment while normalizing target %s', (agentTargetKey, preferredModelSelection) => {
      const setup = SessionSetupBodyV1Schema.parse({ preferredAgentTargetKey: agentTargetKey, preferredModelSelection, configuration });
      expect(setup).toEqual({
        preferredAgentTargetKey: currentKey,
        preferredModelSelection: { ...preferredModelSelection, ref: { ...preferredModelSelection.ref, agentTargetKey: currentKey } },
        configuration,
        defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {},
      });
    },
  );

  it('refuses invalid targets, model references and contradictory environment configuration', () => {
    const invalidTarget = SessionSetupBodyV1Schema.safeParse({ preferredAgentTargetKey: 123 });
    expect(invalidTarget.error?.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'invalid_type', path: ['preferredAgentTargetKey'] }),
    ]));
    const invalidModel = SessionSetupBodyV1Schema.safeParse({ preferredModelSelection: { ...model, v: 2 } });
    expect(invalidModel.error?.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'invalid_union', path: ['preferredModelSelection'] }),
    ]));
    const invalidConfiguration = SessionSetupBodyV1Schema.safeParse({ configuration: { ...configuration,
      providerSessionResume: { kind: 'provider_session.v1', source: 'cloud', providerSessionId: 'thread-1' },
    } });
    expect(invalidConfiguration.error?.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'custom', path: ['configuration', 'providerEnvironment'] }),
    ]));
  });
});
