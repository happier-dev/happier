import { describe, expect, it } from 'vitest';

import {
  PROVIDER_PRESET_IDS,
  filterProviderIdsForScenarioSelection,
  parseMaxParallel,
  resolveProviderPresetIds,
  resolveProviderRunPreset,
} from '../../src/testkit/providers/presets/presets';

describe('providers: parallel preset helpers', () => {
  it('selects every real provider and leaves deterministic stubs opt-in for the all preset', () => {
    const stubs = ['codex_acp_stub', 'cursor_acp_stub'];
    const realProviders = PROVIDER_PRESET_IDS.filter(id => !stubs.includes(id));

    expect(resolveProviderPresetIds('all')).toEqual(realProviders);
    for (const stub of stubs) {
      expect(resolveProviderPresetIds(stub)).toEqual([stub]);
    }
  });

  it('resolves a single provider for specific preset', () => {
    expect(resolveProviderPresetIds('codex')).toEqual(['codex']);
    expect(resolveProviderPresetIds('gemini')).toEqual(['gemini']);
    expect(resolveProviderPresetIds('qwen')).toEqual(['qwen']);
    expect(resolveProviderPresetIds('grok')).toEqual(['grok']);
  });

  it('selects only Grok in the serial runner environment', () => {
    const preset = resolveProviderRunPreset('grok', 'smoke');

    expect(preset).not.toBeNull();
    expect(preset?.env.HAPPIER_E2E_PROVIDER_GROK).toBe('1');
    expect(preset?.env.HAPPIER_E2E_PROVIDER_PI).toBe('0');
  });

  it('selects exactly the listed providers', () => {
    expect(resolveProviderPresetIds('codex,claude')).toEqual(['codex', 'claude']);
    const env = resolveProviderRunPreset('claude,codex', 'smoke')?.env;
    expect(Object.keys(env ?? {}).filter(name => env?.[name] === '1').sort())
      .toEqual(['HAPPIER_E2E_PROVIDERS', 'HAPPIER_E2E_PROVIDER_CLAUDE', 'HAPPIER_E2E_PROVIDER_CODEX']);
  });

  it('returns null for unknown preset', () => {
    expect(resolveProviderPresetIds('unknown')).toBeNull();
    expect(resolveProviderPresetIds('codex,unknown')).toBeNull();
    expect(resolveProviderPresetIds('codex,')).toBeNull();
  });

  it('parses max parallel with defaults and bounds', () => {
    expect(parseMaxParallel(undefined)).toBe(4);
    expect(parseMaxParallel('')).toBe(4);
    expect(parseMaxParallel('1')).toBe(1);
    expect(parseMaxParallel('4')).toBe(4);
    expect(parseMaxParallel('5')).toBe(5);
    expect(parseMaxParallel('0')).toBeNull();
    expect(parseMaxParallel('-2')).toBeNull();
    expect(parseMaxParallel('nope')).toBeNull();
  });

  it('filters the non-ACP provider out of an ACP-only scenario selection', () => {
    const providerIds = ['claude', 'codex', 'opencode_server', 'cursor_acp_stub'];

    expect(filterProviderIdsForScenarioSelection(providerIds, 'acp_probe_models')).toEqual([
      'codex', 'opencode_server', 'cursor_acp_stub',
    ]);
  });

  it('does not filter providers for mixed or empty scenario selection', () => {
    const providerIds = resolveProviderPresetIds('all');
    expect(providerIds).not.toBeNull();
    expect(filterProviderIdsForScenarioSelection(providerIds!, '')).toEqual(providerIds);
    expect(filterProviderIdsForScenarioSelection(providerIds!, 'read_known_file,acp_probe_models')).toEqual(providerIds);
  });
});
