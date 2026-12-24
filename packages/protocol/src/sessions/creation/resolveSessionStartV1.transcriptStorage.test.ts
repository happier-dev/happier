import { describe, expect, it } from 'vitest';

import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { projectSessionStartPresetV1, resolveSessionStartV1, type ResolveSessionStartV1Input } from './resolveSessionStartV1.js';

const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const routing = { target, key: buildBackendTargetKeyV2(target) };
const savedPreset = projectSessionStartPresetV1(LaunchProfileV2Schema.parse({
  v: SESSION_PRESET_BODY_VERSION, id: 'preset', name: 'Preset', createdAt: 1, updatedAt: 1,
  defaultPersistenceModeByTargetKey: { [routing.key]: 'direct' },
}));

function startStorage(choices: Partial<ResolveSessionStartV1Input>) {
  const start = resolveSessionStartV1({ composer: { target: routing }, account: {}, managed: {}, routingFor: () => routing, ...choices });
  if (!start.ok) throw new Error('start refused');
  return start.fields.transcriptStorage;
}

describe('the transcript storage of a new Session', () => {
  it.each<[string, Partial<ResolveSessionStartV1Input>]>([
    ['the start itself', { composer: { target: routing, transcriptStorage: 'direct' } }],
    ['a Preset', { preset: savedPreset }],
    ['the parent Session', { parent: { target: routing, transcriptStorage: 'direct' } }],
    ['the Account', { account: { transcriptStorage: 'direct' } }],
  ])('is the Home when %s asks for Direct, which no Agent can do yet', (_source, choices) => {
    expect(startStorage(choices)).toBe('persisted');
  });

  it('stays open when nothing chose it', () => {
    expect(startStorage({})).toBeUndefined();
  });
});
