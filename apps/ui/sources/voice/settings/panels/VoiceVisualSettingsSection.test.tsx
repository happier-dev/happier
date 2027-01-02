import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  flushHookEffects,
  renderScreen,
  type RenderScreenResult,
} from '@/dev/testkit';
import {
  voiceSettingsParse,
  writeVoiceVisualDeviceChoice,
  type VoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { t } from '@/text';
import { isVoiceVisualFeatureAvailable } from '@/voice/visual/registerVoiceVisualFeature';

import { storage } from '@/sync/domains/state/storage';

import { VoiceVisualSettingsSection } from './VoiceVisualSettingsSection';

const host = vi.hoisted(() => ({ kind: null as 'tauri' | 'electron' | null, platform: null as 'macos' | 'windows' | null }));
vi.mock('@/utils/platform/desktopHost', async importOriginal => (await import('@/dev/testkit/mocks/desktopHost')).createDesktopHostModuleMock({
  importOriginal,
  overrides: {
    isDesktopHost: () => host.kind !== null,
    desktopHostKind: () => host.kind,
    desktopHostPlatform: () => host.platform,
  },
}));

const previousScope = storage.getState().settingsScope;
let screen: RenderScreenResult | null = null;
afterEach(async () => {
  await screen?.unmount();
  screen = null;
  host.kind = null;
  host.platform = null;
  storage.setState({ settingsScope: previousScope });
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
    <VoiceVisualSettingsSection voice={voice} />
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
    ['tauri', 'macos', true],
    ['tauri', 'windows', false],
    ['electron', 'macos', false],
    [null, null, false],
  ] as const)('offers Point with the cursor on %s/%s only where the App can do it: %s', async ([kind, platform, offered], { skip }) => {
    if (!(await isVoiceVisualFeatureAvailable())) return skip();
    host.kind = kind;
    host.platform = platform;
    const rendered = await renderSection(voiceWith({}));
    const toggle = () => rendered.findByTestId('settings.voice.visual.pointOnScreen');
    expect(toggle() !== null).toBe(offered);
    if (!offered) return;
    expect(toggle()!.props.value).toBe(false);
    const scope = { serverId: 'voice-settings-home', accountId: 'pointing-on' };
    const otherScope = { ...scope, accountId: 'pointing-off' };
    await act(async () => {
      storage.setState({ settingsScope: scope });
      expect(writeVoiceVisualDeviceChoice(scope, 'pointOnScreenEnabled', true)).toBe(true);
    });
    expect(toggle()!.props.value).toBe(true);
    await act(async () => { storage.setState({ settingsScope: otherScope }); });
    expect(toggle()!.props.value).toBe(false);
    await act(async () => { storage.setState({ settingsScope: scope }); });
    expect(toggle()!.props.value).toBe(true);
  });

  const radios = (rendered: RenderScreenResult) => rendered.root
    .findAll(node => typeof node.type === 'string' && (node.props.role ?? node.props.accessibilityRole) === 'radio'
      && /^settings\.voice\.visual\.(observationMode|summonShare):/.test(node.props.testID ?? ''))
    .map(node => ({
      id: String(node.props.testID).split(':')[1],
      checked: node.props['aria-checked'] ?? node.props.accessibilityState?.checked,
    }));

  it('selects Automatic once for either saved value, in the opened row', async ({ skip }) => {
    if (!(await isVoiceVisualFeatureAvailable())) return skip();
    for (const observationMode of ['auto', 'turn_snapshot'] as const) {
      const rendered = await renderScreen(<VoiceVisualSettingsSection voice={voiceWith({ observationMode })} />);
      try {
        await rendered.pressByTestIdAsync('settings.voice.visual.observationMode');
        expect(radios(rendered)).toEqual([{ id: 'auto', checked: true }, { id: 'live_watch', checked: false }]);
      } finally {
        await rendered.unmount();
      }
    }
  });

  it('opens the choices in place, one row at a time', async ({ skip }) => {
    if (!(await isVoiceVisualFeatureAvailable())) return skip();
    const rendered = await renderSection(voiceWith({ summonShare: 'none' }));
    const header = (key: string) => rendered.findByTestId(`settings.voice.visual.${key}`)!;
    expect(radios(rendered)).toEqual([]);

    await rendered.pressByTestIdAsync('settings.voice.visual.summonShare');
    expect(radios(rendered).map(radio => radio.id)).toEqual(['none', 'active_browser_tab', 'front_window', 'whole_display']);
    expect(rendered.getTextContent()).toContain(t('settingsVoice.visual.wholeDisplayNote'));

    await rendered.pressByTestIdAsync('settings.voice.visual.observationMode');
    expect(header('observationMode').props.accessibilityState?.expanded ?? header('observationMode').props['aria-expanded']).toBe(true);
    expect(header('summonShare').props.accessibilityState?.expanded ?? header('summonShare').props['aria-expanded']).toBe(false);
  });

  it.for([
    ['none', 'auto'],
    ['active_browser_tab', 'turn_snapshot'],
    ['front_window', 'live_watch'],
    ['whole_display', 'auto'],
  ] as const)(
    'keeps the chosen %s and %s explained under their closed rows',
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
        live_watch: 'settingsVoice.visual.liveWatchNote',
      } as const;
      expect(text).toContain(t(`settingsVoice.visual.${summonShare}`));
      expect(text).toContain(t(summonNote[summonShare]));
      const effectiveMode = observationMode === 'turn_snapshot' ? 'auto' : observationMode;
      expect(text).toContain(t(`settingsVoice.visual.${effectiveMode}`));
      expect(text).toContain(t(observationNote[effectiveMode]));
    },
  );
});
