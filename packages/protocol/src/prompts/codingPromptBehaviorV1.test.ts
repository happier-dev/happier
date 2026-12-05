import { describe, expect, it } from 'vitest';

import {
  CodingPromptBehaviorOverrideV1Schema,
  type CodingPromptBehaviorOverrideV1,
  resolveCodingPromptBehaviorV1WithOverride,
  applyCodingPromptBehaviorOverrideToSettings,
  DEFAULT_CODING_PROMPT_BEHAVIOR_V1,
  resolveCodingPromptBehaviorV1,
  resolveCodingPromptSessionTitleInstructionModeV1,
} from './codingPromptBehaviorV1.js';
import { HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1 } from './systemPromptBaseV1.js';

describe('codingPromptBehaviorV1 (overrides)', () => {
  it('requests initial title generation only while the session has no usable title', () => {
    expect(resolveCodingPromptSessionTitleInstructionModeV1({}, { summary: { text: 'Existing title' } })).toBe('disabled');
    expect(resolveCodingPromptSessionTitleInstructionModeV1({}, { name: 'Legacy title' })).toBe('disabled');
    expect(resolveCodingPromptSessionTitleInstructionModeV1({}, { summary: { text: 123 } })).toBe('initial');
    expect(resolveCodingPromptSessionTitleInstructionModeV1({}, { summary: { text: '  ' } })).toBe('initial');
    expect(resolveCodingPromptSessionTitleInstructionModeV1({}, null)).toBe('initial');
    expect(resolveCodingPromptSessionTitleInstructionModeV1({
      codingPromptBehaviorV1: { sessionTitleUpdates: 'ongoing' },
    }, { summary: { text: 'Existing title' } })).toBe('ongoing');
    expect(resolveCodingPromptSessionTitleInstructionModeV1({
      codingPromptBehaviorV1: { sessionTitleUpdates: 'disabled' },
    }, null)).toBe('disabled');
  });

  it('lets initial naming recover an existing provider echo while preserving a legacy name', () => {
    // Kimi Code 2.9.0 collapses whitespace and keeps the first 200 characters.
    const text = HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1.replace(/\s+/gu, ' ').slice(0, 200);
    const metadata = { summary: { text } };
    expect(resolveCodingPromptSessionTitleInstructionModeV1({}, metadata)).toBe('initial');
    expect(resolveCodingPromptSessionTitleInstructionModeV1({}, { ...metadata, name: 'Legacy title' })).toBe('disabled');
    expect(resolveCodingPromptSessionTitleInstructionModeV1({
      codingPromptBehaviorV1: { sessionTitleUpdates: 'disabled' },
    }, metadata)).toBe('disabled');
  });

  it.each([
    undefined,
    {},
    { codingPromptBehaviorV1: {} },
    { codingPromptBehaviorV1: { sessionTitleUpdates: 'invalid' } },
  ])('defaults absent or invalid title preferences to session start for %j', (settingsLike) => {
    expect(resolveCodingPromptBehaviorV1(settingsLike)).toEqual({
      v: 1,
      sessionTitleUpdates: 'initial',
      planStepsGuidance: true,
      visualSuggestions: true,
      responseOptions: 'agent',
    });
  });

  it('keeps the Account plan steps and visual switches when a profile override applies', () => {
    expect(resolveCodingPromptBehaviorV1WithOverride({
      settingsLike: { codingPromptBehaviorV1: { planStepsGuidance: false, visualSuggestions: false } },
      override: { responseOptions: 'disabled' },
    })).toMatchObject({ planStepsGuidance: false, visualSuggestions: false, responseOptions: 'disabled' });
  });

  it.each(['initial', 'ongoing', 'disabled'] as const)('preserves an explicit %s title preference', (sessionTitleUpdates) => {
    expect(resolveCodingPromptBehaviorV1({ codingPromptBehaviorV1: { sessionTitleUpdates } }).sessionTitleUpdates)
      .toBe(sessionTitleUpdates);
  });

  describe('resolveCodingPromptBehaviorV1WithOverride', () => {
    it('omitted field inherits global', () => {
      const settings = { codingPromptBehaviorV1: {} };
      const override: CodingPromptBehaviorOverrideV1 = {};

      const result = resolveCodingPromptBehaviorV1WithOverride({
        settingsLike: settings,
        override,
      });

      expect(result).toEqual(DEFAULT_CODING_PROMPT_BEHAVIOR_V1);
    });

    it('set field wins', () => {
      const settings = { codingPromptBehaviorV1: {} };
      const override = { responseOptions: 'disabled' as const };

      const result = resolveCodingPromptBehaviorV1WithOverride({
        settingsLike: settings,
        override,
      });

      expect(result).toEqual({
        v: 1,
        sessionTitleUpdates: 'initial', // from global default
        planStepsGuidance: true,
        visualSuggestions: true,
        responseOptions: 'disabled',   // from override
      });
    });

    it('\'agent\' alias folds to \'ongoing\'', () => {
      const settings = { codingPromptBehaviorV1: {} };
      // Simulate parsing raw input through override schema first
      const rawOverride = { sessionTitleUpdates: 'agent' as unknown as never };
      const parsedOverride = CodingPromptBehaviorOverrideV1Schema.parse(rawOverride);

      const result = resolveCodingPromptBehaviorV1WithOverride({
        settingsLike: settings,
        override: parsedOverride,
      });

      expect(result.sessionTitleUpdates).toBe('ongoing');
    });

    it('v always global (override v ignored)', () => {
      const settings = { codingPromptBehaviorV1: {} }; // global will be default with v=1
      const override = { v: 999 as unknown as number, responseOptions: 'disabled' }; // override tries to set v

      const result = resolveCodingPromptBehaviorV1WithOverride({
        settingsLike: settings,
        override,
      });

      // v should come from global (1), not override (999)
      expect(result.v).toBe(1);
      expect(result.responseOptions).toBe('disabled');
    });

    it('no override => returns global', () => {
      const settings = { codingPromptBehaviorV1: { responseOptions: 'disabled' } };

      const result = resolveCodingPromptBehaviorV1WithOverride({
        settingsLike: settings,
        override: undefined,
      });

      expect(result).toEqual({ v: 1, sessionTitleUpdates: 'initial', planStepsGuidance: true, visualSuggestions: true, responseOptions: 'disabled' });
    });

    it('null override => returns global', () => {
      const settings = { codingPromptBehaviorV1: {} };

      const result = resolveCodingPromptBehaviorV1WithOverride({
        settingsLike: settings,
        override: null,
      });

      expect(result).toEqual(DEFAULT_CODING_PROMPT_BEHAVIOR_V1);
    });
  });

  describe('applyCodingPromptBehaviorOverrideToSettings', () => {
    it('no override => settings unchanged reference', () => {
      const settings = { foo: 'bar' };
      const result = applyCodingPromptBehaviorOverrideToSettings({
        settings,
        override: undefined,
      });

      expect(result).toBe(settings); // same reference
    });

    it('null override => settings unchanged reference', () => {
      const settings = { foo: 'bar' };
      const result = applyCodingPromptBehaviorOverrideToSettings({
        settings,
        override: null,
      });

      expect(result).toBe(settings); // same reference
    });

    it('with override => returns merged settings with codingPromptBehaviorV1', () => {
      const settings = { foo: 'bar' };
      const override = { responseOptions: 'disabled' };

      const result = applyCodingPromptBehaviorOverrideToSettings({
        settings,
        override,
      });

      expect(result).not.toBe(settings); // new reference
      expect(result).toEqual({
        foo: 'bar',
        codingPromptBehaviorV1: {
          v: 1,
          sessionTitleUpdates: 'initial',
          planStepsGuidance: true,
          visualSuggestions: true,
          responseOptions: 'disabled',
        },
      });
    });

    it('with empty override => returns new settings with resolved behavior', () => {
      const settings = { foo: 'bar' };
      const override = {}; // empty but present

      const result = applyCodingPromptBehaviorOverrideToSettings({
        settings,
        override,
      });

      expect(result).not.toBe(settings);
      expect(result.codingPromptBehaviorV1).toEqual(DEFAULT_CODING_PROMPT_BEHAVIOR_V1);
    });

    it('settings is null => returns empty object with resolved behavior', () => {
      const override = { responseOptions: 'disabled' };

      const result = applyCodingPromptBehaviorOverrideToSettings({
        settings: null,
        override,
      });

      expect(result).toEqual({
        codingPromptBehaviorV1: {
          v: 1,
          sessionTitleUpdates: 'initial',
          planStepsGuidance: true,
          visualSuggestions: true,
          responseOptions: 'disabled',
        },
      });
    });

    it('settings is undefined => returns empty object with resolved behavior', () => {
      const override = { responseOptions: 'disabled' };

      const result = applyCodingPromptBehaviorOverrideToSettings({
        settings: undefined,
        override,
      });

      expect(result).toEqual({
        codingPromptBehaviorV1: {
          v: 1,
          sessionTitleUpdates: 'initial',
          planStepsGuidance: true,
          visualSuggestions: true,
          responseOptions: 'disabled',
        },
      });
    });
  });

  describe('CodingPromptBehaviorOverrideV1Schema', () => {
    it('parses valid override with both fields', () => {
      const input = { v: 1, sessionTitleUpdates: 'ongoing', responseOptions: 'disabled' };
      const result = CodingPromptBehaviorOverrideV1Schema.parse(input);
      expect(result).toEqual(input);
    });

    it('parses valid override with partial fields', () => {
      const input = { responseOptions: 'disabled' };
      const result = CodingPromptBehaviorOverrideV1Schema.parse(input);
      expect(result).toEqual({ v: 1, responseOptions: 'disabled' });
    });

    it('malformed override becomes minimal object with v=1 via .catch({ v: 1 })', () => {
      const input = { sessionTitleUpdates: 'bogus' as unknown as never };
      const result = CodingPromptBehaviorOverrideV1Schema.parse(input);
      expect(result).toEqual({ v: 1 });
    });

    it('accepts agent alias and folds to ongoing', () => {
      const input = { sessionTitleUpdates: 'agent' as unknown as never };
      const result = CodingPromptBehaviorOverrideV1Schema.parse(input);
      expect(result.sessionTitleUpdates).toBe('ongoing');
    });
  });
});
