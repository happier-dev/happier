import { describe, expect, it } from 'vitest';

import { ACCOUNT_SETTING_DEFINITIONS, accountSettingsParse } from './accountSettings.js';
import { buildBuiltInAccountSettingMutationV1, readBuiltInSettingDeclarationV1 } from '../../actions/settings/settingsDeclarations.js';
import { SessionServerStartSpawnDraftV1Schema, SessionSpawnNewActionInputV2Schema } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import { createSessionOwnerMetadataV1, projectSessionOwnerCompatibilityViewV1, projectSessionSharedMetadataV1 } from '../../sessions/metadata/sessionMetadataSchemasV1.js';

const claude = {
  agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
  modelId: 'sonnet',
  effort: { optionId: 'reasoning_effort', valueId: 'high' },
} as const;
const codex = {
  agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
  modelId: 'gpt-5.2',
} as const;
const pool = {
  id: 'my-pool',
  label: 'My providers',
  legs: [
    { group: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, groupId: 'main' } },
    { group: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'main' }, fallback: codex },
  ],
  models: [[claude, codex]],
};

describe('multi-provider pool preferences', () => {
  it('stores ordered qualified group legs and model equivalents through ordinary Account Settings', () => {
    expect(ACCOUNT_SETTING_DEFINITIONS.multiProviderPoolsV1?.parseMutationValue([pool])).toMatchObject({ success: true, data: [pool] });
    expect(ACCOUNT_SETTING_DEFINITIONS.defaultMultiProviderPoolIdV1?.parseMutationValue(pool.id)).toMatchObject({ success: true, data: pool.id });
    expect(accountSettingsParse({ multiProviderPoolsV1: [pool], defaultMultiProviderPoolIdV1: pool.id })).toMatchObject({
      multiProviderPoolsV1: [pool], defaultMultiProviderPoolIdV1: pool.id,
    });
    expect(accountSettingsParse({})).toMatchObject({ multiProviderPoolsV1: [], defaultMultiProviderPoolIdV1: null });
  });

  it('rejects ambiguous reverse mappings and accidental runtime state at the settings write', () => {
    const preference = ACCOUNT_SETTING_DEFINITIONS.multiProviderPoolsV1;
    expect(preference?.parseMutationValue([{ ...pool, models: [
      [claude, codex],
      [{ ...claude, modelId: 'opus' }, codex],
    ] }])).toMatchObject({ success: false });
    expect(preference?.parseMutationValue([{ ...pool, activeLegIndex: 0 }])).toMatchObject({ success: false });
  });

  it('rejects competing effort options for one source model while allowing variants of the same option', () => {
    const preference = ACCOUNT_SETTING_DEFINITIONS.multiProviderPoolsV1;
    const otherCodexModel = { ...codex, modelId: 'gpt-5.3' };
    expect(preference.parseMutationValue([{ ...pool, models: [
      [claude, codex],
      [{ ...claude, effort: { optionId: 'variant', valueId: 'fast' } }, otherCodexModel],
    ] }])).toMatchObject({ success: false });
    expect(preference.parseMutationValue([{ ...pool, models: [
      [claude, codex],
      [{ ...claude, effort: { ...claude.effort, valueId: 'low' } }, otherCodexModel],
      [{ ...claude, effort: undefined }, { ...codex, modelId: 'gpt-5.1' }],
    ] }])).toMatchObject({ success: true });
  });

  it('uses the setting catalog’s 64 KiB UTF-8 write boundary', () => {
    const preference = ACCOUNT_SETTING_DEFINITIONS.multiProviderPoolsV1;
    const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
    const maxBytes = 64 * 1024;
    const fillBytes = maxBytes - jsonBytes([{ ...pool, label: '' }]);
    const label = 'é'.repeat(Math.floor(fillBytes / 2)) + 'a'.repeat(fillBytes % 2);
    const atLimit = [{ ...pool, label }];
    expect(jsonBytes(atLimit)).toBe(maxBytes);
    expect(preference?.parseMutationValue(atLimit)).toMatchObject({ success: true });
    expect(preference?.parseMutationValue([{ ...pool, label: `${label}a` }])).toMatchObject({ success: false });
  });

  it('clears a deleted pool’s default in the same portable Settings operation', () => {
    const declaration = readBuiltInSettingDeclarationV1('connectedServices.multiProviderPools');
    expect(declaration).not.toBeNull();
    if (!declaration) return;
    const settings = { multiProviderPoolsV1: [pool], defaultMultiProviderPoolIdV1: pool.id };
    expect(buildBuiltInAccountSettingMutationV1(declaration, settings, [])).toEqual({
      multiProviderPoolsV1: [], defaultMultiProviderPoolIdV1: null,
    });
    expect(buildBuiltInAccountSettingMutationV1(declaration, settings, [{ ...pool, label: 'New name' }])).toEqual({
      multiProviderPoolsV1: [{ ...pool, label: 'New name' }],
    });
  });

  it('keeps the pin in owner metadata and prohibits an authored launch from impersonating it', () => {
    const pin = { v: 1, pool, activeLegIndex: 1 };
    const metadata = { multiProviderPoolPinV1: pin };
    const owner = createSessionOwnerMetadataV1({ metadata });
    expect(owner).toMatchObject({ ok: true, ownerMetadata: { connectedServices: metadata } });
    if (!owner.ok) return;
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    expect(JSON.stringify(sharedMetadata)).not.toContain(pool.label);
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata })).toMatchObject(metadata);
    expect(createSessionOwnerMetadataV1({ metadata: { multiProviderPoolPinV1: { ...pin, activeLegIndex: 2 } } })).toMatchObject({ ok: false });

    const draft = {
      executionTarget: { serverId: 'home', machineId: 'machine' },
      directory: { kind: 'path', path: '/workspace' },
      agentTarget: claude.agentTarget,
      multiProviderPoolId: pool.id,
    };
    for (const schema of [SessionSpawnNewActionInputV2Schema, SessionServerStartSpawnDraftV1Schema]) {
      expect(schema.safeParse(draft)).toMatchObject({ success: true, data: draft });
      expect(schema.safeParse({ ...draft, ...metadata }).success).toBe(false);
    }
  });
});
