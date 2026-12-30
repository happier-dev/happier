import { describe, expect, it } from 'vitest';

import {
  readVoiceContentDisclosureV1,
  resolveVoiceSessionUpdatePolicyV1,
  resolveVoiceSourceDisclosureV1,
} from './sourceDisclosureV1.js';
import { voicePrivacySettingsParse } from './settings/voiceSettings.js';
import { VOICE_SETTINGS_CURRENT_WRITER_MARKER } from './settings/voiceSettingsPersistence.js';

describe('Voice source disclosure', () => {
  it('uses explicit choices from canonical-only settings or a marked projection, and accepts a predecessor edit', () => {
    const current = {
      privacy: { shareSessionSummary: true, shareRecentMessages: true },
      ui: { updates: { activeSession: 'snippets' } },
    };
    const predecessor = {
      privacy: { shareSessionSummary: 'yes', shareRecentMessages: false },
      ui: { updates: { activeSession: 'summaries' } },
    };
    const resolve = (accountSettings: unknown) => resolveVoiceSourceDisclosureV1({ accountSettings, includeInVoice: true });
    expect(resolve({ voiceSettingsV1: current })).toEqual({
      level: 'snippets', shareSessionSummary: true, shareRecentMessages: true,
    });
    expect(resolve({ voiceSettingsV1: current, voice: { ...predecessor, [VOICE_SETTINGS_CURRENT_WRITER_MARKER]: true } })).toEqual({
      level: 'snippets', shareSessionSummary: true, shareRecentMessages: true,
    });
    expect(resolve({ voiceSettingsV1: current, voice: predecessor })).toEqual({
      level: 'summaries', shareSessionSummary: false, shareRecentMessages: false,
    });
    expect(resolve({ voiceSettingsV1: { ...current, privacy: predecessor.privacy } })).toEqual({
      level: 'snippets', shareSessionSummary: false, shareRecentMessages: false,
    });
  });
  it.each([
    {},
    { voiceSettingsV1: { ui: { updates: { activeSession: 'summaries' } } } },
    { voice: { privacy: {} } },
    { voiceSettingsV1: { privacy: { shareRecentMessages: false } } },
  ])('uses the settings defaults to summarize a followed Session when the preference is absent (%j)', accountSettings => {
    const defaults = voicePrivacySettingsParse(undefined);
    expect(resolveVoiceSourceDisclosureV1({ accountSettings, includeInVoice: true })).toEqual({
      level: 'summaries', shareSessionSummary: defaults.shareSessionSummary, shareRecentMessages: false,
    });
  });

  it('uses the saved field and falls back only for a missing field', () => {
    const defaults = voicePrivacySettingsParse(undefined);
    expect(readVoiceContentDisclosureV1({ voiceSettingsV1: { privacy: { shareSessionSummary: false } } }))
      .toEqual({ shareSessionSummary: false, shareRecentMessages: defaults.shareRecentMessages });
  });

  it('withholds when a saved field, family, or Account settings read is malformed', () => {
    expect(readVoiceContentDisclosureV1({
      voice: { privacy: { shareSessionSummary: 'yes', shareRecentMessages: 1 } },
    })).toEqual({ shareSessionSummary: false, shareRecentMessages: false });
    expect(readVoiceContentDisclosureV1({ voice: { privacy: null } }))
      .toEqual({ shareSessionSummary: false, shareRecentMessages: false });
    expect(readVoiceContentDisclosureV1(null))
      .toEqual({ shareSessionSummary: false, shareRecentMessages: false });
    expect(readVoiceContentDisclosureV1({
      voice: { privacy: { shareSessionSummary: true, shareRecentMessages: true } },
    })).toEqual({ shareSessionSummary: true, shareRecentMessages: true });
  });

  it('bounds an explicitly shared class by the source update level', () => {
    const accountSettings = {
      voice: {
        privacy: { shareSessionSummary: true, shareRecentMessages: true },
        ui: { updates: { activeSession: 'summaries', otherSessions: 'activity' } },
      },
    };

    expect(resolveVoiceSourceDisclosureV1({ accountSettings, includeInVoice: true })).toEqual({
      level: 'summaries',
      shareSessionSummary: true,
      // `summaries` describes work; it never quotes transcript text.
      shareRecentMessages: false,
    });
    expect(resolveVoiceSourceDisclosureV1({ accountSettings })).toEqual({
      level: 'activity',
      shareSessionSummary: false,
      shareRecentMessages: false,
    });
  });

  it('withholds transcript text at snippets when the Account switch is off', () => {
    expect(resolveVoiceSourceDisclosureV1({
      accountSettings: {
        voice: {
          privacy: { shareSessionSummary: true, shareRecentMessages: false },
          ui: { updates: { activeSession: 'snippets' } },
        },
      },
      includeInVoice: true,
    })).toEqual({ level: 'snippets', shareSessionSummary: true, shareRecentMessages: false });
  });

  it('keeps an unopted source off the active level and narrows non-auto snippets', () => {
    const policy = resolveVoiceSessionUpdatePolicyV1({
      accountSettings: { voice: { ui: { updates: { otherSessions: 'snippets' } } } },
    });
    expect(policy).toEqual({
      level: 'summaries',
      isIncludedInVoice: false,
      includeUserMessagesInSnippets: false,
      snippetsMaxMessages: 3,
    });
    expect(resolveVoiceSessionUpdatePolicyV1({
      accountSettings: {
        voice: { ui: { updates: { otherSessions: 'snippets', otherSessionsSnippetsMode: 'auto', snippetsMaxMessages: 99 } } },
      },
    })).toMatchObject({ level: 'snippets', snippetsMaxMessages: 99 });
  });
});
