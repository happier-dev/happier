import { describe, expect, it } from 'vitest';

import { buildCursorAccountSettingsEnv } from './cursorRuntimeEnv';

describe('buildCursorAccountSettingsEnv', () => {
  it.each([
    { label: 'omitted accountSettings', accountSettings: undefined },
    { label: 'null accountSettings', accountSettings: null },
    { label: 'omitted cursorAgentFallbackEnabled', accountSettings: {} },
    { label: 'undefined cursorAgentFallbackEnabled', accountSettings: { cursorAgentFallbackEnabled: undefined } },
    { label: 'null cursorAgentFallbackEnabled', accountSettings: { cursorAgentFallbackEnabled: null } },
    { label: 'empty string cursorAgentFallbackEnabled', accountSettings: { cursorAgentFallbackEnabled: '' } },
    { label: 'whitespace-only cursorAgentFallbackEnabled', accountSettings: { cursorAgentFallbackEnabled: '   \t\n  ' } },
  ])('treats $label as unset so ambient env is preserved', ({ accountSettings }) => {
    const env = buildCursorAccountSettingsEnv(accountSettings);
    expect(env).not.toHaveProperty('HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED');
  });

  it.each([
    { value: false, expected: '0' },
    { value: 'false', expected: '0' },
    { value: '  FALSE  ', expected: '0' },
    { value: '0', expected: '0' },
    { value: 'no', expected: '0' },
    { value: true, expected: '1' },
    { value: 'true', expected: '1' },
    { value: '1', expected: '1' },
  ])('normalizes explicit cursorAgentFallbackEnabled=$value to $expected', ({ value, expected }) => {
    const env = buildCursorAccountSettingsEnv({ cursorAgentFallbackEnabled: value });
    expect(env.HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED).toBe(expected);
  });

  it('lets explicit true override an ambient 0 when merged over options/process env', () => {
    const merged: NodeJS.ProcessEnv = {
      HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: '0',
      ...buildCursorAccountSettingsEnv({ cursorAgentFallbackEnabled: true }),
    };
    expect(merged.HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED).toBe('1');
  });

  it('preserves an ambient 0 when cursorAgentFallbackEnabled is whitespace-only', () => {
    const merged: NodeJS.ProcessEnv = {
      HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: '0',
      ...buildCursorAccountSettingsEnv({ cursorAgentFallbackEnabled: '   ' }),
    };
    expect(merged.HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED).toBe('0');
  });
});
