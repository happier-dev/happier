import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  flushHookEffects,
  renderScreen,
  type RenderScreenResult,
} from '@/dev/testkit';
import {
  voiceSettingsParse,
  type VoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { t } from '@/text';
import { isVoiceVisualFeatureAvailable } from '@/voice/visual/registerVoiceVisualFeature';

import { VoiceVisualSettingsSection } from './VoiceVisualSettingsSection';

let screen: RenderScreenResult | null = null;
afterEach(async () => {
  await screen?.unmount();
  screen = null;
});

function voiceWith(visual: Partial<VoiceSettings['visual']>): VoiceSettings {
  const voice = voiceSettingsParse({});
  return { ...voice, visual: { ...voice.visual, ...visual } };
}

async function renderSection(
  voice: VoiceSettings,
  onRender?: React.ProfilerOnRenderCallback,
) {
  const section = (
    <VoiceVisualSettingsSection
      voice={voice}
      setVoice={vi.fn()}
      popoverBoundaryRef={React.createRef()}
    />
  );
  screen = await renderScreen(
    onRender ? (
      <React.Profiler id="visual" onRender={onRender}>
        {section}
      </React.Profiler>
    ) : (
      section
    ),
  );
  await flushHookEffects();
  return screen;
}

describe('VoiceVisualSettingsSection', () => {
  it('draws in its first commit once this build has answered whether it carries visual assistance', async ({
    skip,
  }) => {
    if (!(await isVoiceVisualFeatureAvailable())) return skip();
    const phases: string[] = [];
    const rendered = await renderSection(voiceWith({}), (_id, phase) => {
      phases.push(phase);
    });

    expect(
      rendered.findByTestId('settings.voice.visual.summonShare'),
    ).not.toBeNull();
    // A second commit would be the section popping in under the rows above it.
    expect(phases).toEqual(['mount']);
  });

  it('orders Input and vision before Sharing, as the Voice settings design lab does', async ({ skip }) => {
    if (!(await isVoiceVisualFeatureAvailable())) return skip();
    const rendered = await renderSection(voiceWith({}));
    const text = rendered.getTextContent();
    const observation = text.indexOf(t('settingsVoice.visual.observationTitle'));
    const sharing = text.indexOf(t('settingsVoice.visual.sharingTitle'));
    expect(observation).toBeGreaterThanOrEqual(0);
    expect(sharing).toBeGreaterThan(observation);
  });

  it.for([
    ['none', 'auto'],
    ['active_browser_tab', 'turn_snapshot'],
    ['front_window', 'live_watch'],
    ['whole_display', 'auto'],
  ] as const)(
    'keeps the chosen %s and %s explained under their triggers',
    async ([summonShare, observationMode], { skip }) => {
      if (!(await isVoiceVisualFeatureAvailable())) return skip();
      const rendered = await renderSection(
        voiceWith({ summonShare, observationMode }),
      );
      const text = rendered.getTextContent();

      const summonNote = {
        none: 'settingsVoice.visual.noneNote',
        active_browser_tab: 'settingsVoice.visual.activeBrowserTabNote',
        front_window: 'settingsVoice.visual.frontWindowNote',
        whole_display: 'settingsVoice.visual.wholeDisplayNote',
      } as const;
      const observationNote = {
        auto: 'settingsVoice.visual.autoNote',
        turn_snapshot: 'settingsVoice.visual.turnSnapshotNote',
        live_watch: 'settingsVoice.visual.liveWatchNote',
      } as const;
      expect(text).toContain(t(`settingsVoice.visual.${summonShare}`));
      expect(text).toContain(t(summonNote[summonShare]));
      expect(text).toContain(t(`settingsVoice.visual.${observationMode}`));
      expect(text).toContain(t(observationNote[observationMode]));
    },
  );
});
