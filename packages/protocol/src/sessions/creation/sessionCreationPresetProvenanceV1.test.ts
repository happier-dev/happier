import assert from 'node:assert/strict';
import { it } from 'vitest';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { ProfileRecordV1Schema } from '../../profiles/profileRecordSchemaV1.js';
import { readAiLaunchProfileRecords } from '../../profiles/read.js';
import type { ArtifactSharingResourceV1 } from '../../artifacts/artifactSharingV1.js';
import { projectSessionStartPresetV1, resolveSessionStartV1 } from './resolveSessionStartV1.js';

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
  const resolve = (preset?: Parameters<typeof resolveSessionStartV1>[0]['preset']) => resolveSessionStartV1({
    composer, preset, managed: {}, account: {}, routingFor: () => target,
  });
  const result = resolve({ id: 'release-prep' });
  assert.equal(result.ok, true);
  assert.equal(result.provenance.permission, 'composer');
  assert.equal(result.provenance.profileId, 'release-prep');
  const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'release-prep',
    name: 'Release prep', createdAt: 1, updatedAt: 10 });
  const ownRow = ProfileRecordV1Schema.parse({ v: 1, id: profile.id, definition: { kind: 'inline', profile },
    enabled: true, promptStack: [], secretBindings: {} });
  const own = readAiLaunchProfileRecords([ownRow], { recordRevisionsById: new Map([[ownRow.id, 7]]) }).entries[0];
  const sharedProfile = { ...profile, id: 'granted-profile', name: 'Granted' };
  const sharedDocument: ArtifactSharingResourceV1 = { artifactId: 'granted-document', access: 'view',
    header: { kind: 'launch-profile.v1', profileId: sharedProfile.id, name: sharedProfile.name },
    body: JSON.stringify({ kind: 'launch-profile.v1', profile: sharedProfile }),
    revision: { headerVersion: 2, bodyVersion: 3 } };
  const shared = readAiLaunchProfileRecords([], {
    artifactsById: new Map([[sharedDocument.artifactId, sharedDocument]]), includeShared: true,
  }).entries[0];
  if (!own || own.kind === 'opaque' || !shared || shared.kind === 'opaque') throw new Error('Expected opened Presets');
  for (const [opened, profileRevision] of [[own.profile, { record: 7 }],
    [shared.profile, { artifact: { headerVersion: 2, bodyVersion: 3 } }]] as const) {
    const start = resolve(projectSessionStartPresetV1(opened));
    assert.equal(start.ok, true);
    assert.deepEqual(start.provenance.profileRevision, profileRevision);
  }
  for (const withoutPreset of [resolve(), resolve({ ...projectSessionStartPresetV1(own.profile), id: '' })]) {
    assert.equal(withoutPreset.ok, true);
    assert.equal(withoutPreset.provenance.profileId, undefined);
    assert.equal(withoutPreset.provenance.profileRevision, undefined);
  }
});
