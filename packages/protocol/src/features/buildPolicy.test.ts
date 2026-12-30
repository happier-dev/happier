import { describe, expect, it } from 'vitest';

import { evaluateFeatureBuildPolicy, parseFeatureBuildPolicy } from './buildPolicy.js';

describe('feature build policy', () => {
  it('parses allow and deny lists', () => {
    const parsed = parseFeatureBuildPolicy({
      allowRaw: 'automations,voice,unknown-id',
      denyRaw: 'voice,bugReports',
    });

    expect(parsed.allow).toEqual(['workflows', 'voice']);
    expect(parsed.deny).toEqual(['voice', 'bugReports']);
  });

  it('applies deny over allow', () => {
    const parsed = parseFeatureBuildPolicy({
      allowRaw: 'automations,voice',
      denyRaw: 'voice',
    });

    expect(evaluateFeatureBuildPolicy(parsed, 'automations')).toBe('allow');
    expect(evaluateFeatureBuildPolicy(parsed, 'workflows')).toBe('allow');
    expect(evaluateFeatureBuildPolicy(parsed, 'voice')).toBe('deny');
    expect(evaluateFeatureBuildPolicy(parsed, 'bugReports')).toBe('deny');
  });

  it('treats released allow/deny IDs as aliases of the same Workflows policy', () => {
    const parsed = parseFeatureBuildPolicy({ allowRaw: 'workflows,automations', denyRaw: 'automations' });
    expect(parsed.allow).toEqual(['workflows']);
    expect(parsed.deny).toEqual(['workflows']);
    expect(evaluateFeatureBuildPolicy(parsed, 'workflows')).toBe('deny');
    expect(evaluateFeatureBuildPolicy(parsed, 'automations')).toBe('deny');
  });

  it('treats missing allow entries as neutral when allowlist is empty', () => {
    const parsed = parseFeatureBuildPolicy({
      allowRaw: '',
      denyRaw: 'voice',
    });

    expect(evaluateFeatureBuildPolicy(parsed, 'automations')).toBe('neutral');
    expect(evaluateFeatureBuildPolicy(parsed, 'voice')).toBe('deny');
  });

  it('denies every feature when a supplied allowlist names only unknown features', () => {
    const parsed = parseFeatureBuildPolicy({ allowRaw: 'misspelled-feature' });

    expect(evaluateFeatureBuildPolicy(parsed, 'voice')).toBe('deny');
    expect(evaluateFeatureBuildPolicy(parsed, 'automations')).toBe('deny');
  });

  it.each([undefined, null, '', ' ', ' , '])('treats a blank allowlist (%j) as unset', (allowRaw) => {
    expect(evaluateFeatureBuildPolicy(parseFeatureBuildPolicy({ allowRaw }), 'voice')).toBe('neutral');
  });
});
