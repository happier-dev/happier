import assert from 'node:assert/strict';
import { it } from 'vitest';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { resolveSessionStartV1 } from './resolveSessionStartV1.js';

import { SessionCreationCorrespondenceV1Schema, SessionCreationCorrespondenceV1ReadSchema } from './sessionCreationCorrespondenceV1.js';
import { deriveSessionCreationTagV1 } from './sessionCreationIdentityV1.js';

const correspondence = {
  v: 1,
  sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'preset-session' }),
  recipe: {
    execution: { machineId: 'controller', directory: { kind: 'path', path: '/workspace' } },
    organization: { folderId: null, tagIds: [] },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    modelSelection: null, profileId: null, requestedPermissionMode: null, agentModeId: null,
    configuration: null, connectedServices: null, capabilitySelection: null, transcriptStorage: null,
    terminal: null, agentSessionStartupInstructionsMarkerV1: null, checkout: null,
  },
};

for (const origin of ['machine_policy', 'session_defaults']) {
  it(`retains ${origin} provenance through Session birth and stored reads`, () => {
    const selected = { ...correspondence, recipe: { ...correspondence.recipe,
      managedCreationOrigin: origin, nativeSandboxOrigin: origin } };
    for (const schema of [SessionCreationCorrespondenceV1Schema, SessionCreationCorrespondenceV1ReadSchema]) {
      const parsed = schema.parse(selected);
      assert.equal(parsed.recipe.managedCreationOrigin, origin);
      assert.equal(parsed.recipe.nativeSandboxOrigin, origin);
    }
  });
}

it('refuses unrecognized provenance at the immutable recipe boundary', () => {
  for (const field of ['managedCreationOrigin', 'nativeSandboxOrigin']) {
    assert.equal(SessionCreationCorrespondenceV1Schema.safeParse({ ...correspondence,
      recipe: { ...correspondence.recipe, [field]: 'unrecognized' } }).success, false);
  }
});

it('retains the selected Preset identity even when the composer owns every authored setup choice', () => {
  const agent = correspondence.recipe.agentTarget;
  const target = { target: { kind: 'agent', identity: { pluginId: agent.identity.pluginId, localId: agent.identity.localId } } as const,
    key: buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: agent.identity.pluginId, localId: agent.identity.localId } }) };
  const composer = { target, permissionMode: 'read-only' } as const;
  const resolve = (preset?: { id: string }) => resolveSessionStartV1({
    composer, preset, managed: {}, account: {}, routingFor: () => target,
  });
  const result = resolve({ id: 'release-prep' });
  assert.equal(result.ok, true);
  assert.equal(result.provenance.permission, 'composer');
  assert.equal(result.provenance.profileId, 'release-prep');
  const withoutPreset = resolve();
  assert.equal(withoutPreset.ok, true);
  assert.equal(withoutPreset.provenance.profileId, undefined);
});
