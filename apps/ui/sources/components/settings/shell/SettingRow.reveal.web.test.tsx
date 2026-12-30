// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { View } from 'react-native';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { VOICE_CONVERSATIONS_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';
import { t } from '@/text';
import { TRANSCRIPT_SETTINGS } from '../session/transcriptSettings';
import { REVEAL_DELAY_MS, RowArrivalReveal, SettingRow, SettingSection } from './SettingRow';

const routeParams = vi.hoisted((): { setting?: string } => ({}));

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    View: 'View',
    Text: 'Text',
    Pressable: 'Pressable',
  });
});

vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({ params: () => routeParams }).module;
});

vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } =
    await import('@/dev/testkit/mocks/reanimated');
  return createReanimatedModuleMock();
});

vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

/**
 * The browser boundary: a page scroller of `visibleHeight` holding the revealed host of `hostHeight`.
 * Sizes are the ones measured live on a 390×844 phone (Environment Settings, Backups):
 * the page scroller shows 671 px under its header; the Backups section is 1318 px tall.
 */
function mountInScroller(hostHeight: number, visibleHeight: number) {
  const scroller = document.createElement('div');
  scroller.style.overflowY = 'auto';
  Object.defineProperty(scroller, 'clientHeight', { value: visibleHeight });
  Object.defineProperty(scroller, 'scrollHeight', { value: 4472 });
  const host = document.createElement('div');
  host.getBoundingClientRect = () => ({
    top: 0,
    left: 0,
    right: 390,
    bottom: hostHeight,
    width: 390,
    height: hostHeight,
    x: 0,
    y: 0,
    toJSON: () => null,
  });
  const landings: ScrollIntoViewOptions[] = [];
  host.scrollIntoView = (options?: boolean | ScrollIntoViewOptions) => {
    landings.push(typeof options === 'object' ? options : { block: 'start' });
  };
  scroller.appendChild(host);
  document.body.appendChild(scroller);
  return { host, landings };
}

async function reveal(hostHeight: number, visibleHeight: number) {
  vi.useFakeTimers();
  const { host, landings } = mountInScroller(hostHeight, visibleHeight);
  await renderScreen(
    <RowArrivalReveal active testID="reveal">
      <View />
    </RowArrivalReveal>,
    {
      createNodeMock: () => host,
    },
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
  return landings;
}

describe('useSettingReveal on the web', () => {
  afterEach(() => {
    delete routeParams.setting;
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('lands a section taller than the visible page at its top, so its heading stays below the page header', async () => {
    expect(await reveal(1318, 671)).toEqual([{ block: 'start', behavior: 'instant' }]);
  });

  it('lands a distant row immediately before pulsing, rather than spending the highlight on a smooth scroll', async () => {
    expect(await reveal(64, 671)).toEqual([{ block: 'center', behavior: 'instant' }]);
  });

  it('reveals the section again for a different unavailable tool-grouping row', async () => {
    vi.useFakeTimers();
    const { host, landings } = mountInScroller(64, 671);
    const section = () => <SettingSection section={TRANSCRIPT_SETTINGS.sectionRefs.toolRendering}><View /></SettingSection>;
    routeParams.setting = TRANSCRIPT_SETTINGS.settings.toolCallsCollapsedPreviewCount.anchor;
    const screen = await renderScreen(section(), { createNodeMock: () => host });
    async function letRevealSettle() {
      await act(async () => { await vi.advanceTimersByTimeAsync(REVEAL_DELAY_MS); });
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    }
    await letRevealSettle();
    expect(landings).toHaveLength(1);
    routeParams.setting = TRANSCRIPT_SETTINGS.settings.toolCallsGroupBackground.anchor;
    await screen.update(section());
    await letRevealSettle();
    expect(landings).toHaveLength(2);
    await screen.unmount();
  });

  it('announces the destination setting only after scrolling to its mounted row', async () => {
    vi.useFakeTimers();
    const setting = VOICE_CONVERSATIONS_SETTINGS.settings.waitingSound;
    routeParams.setting = setting.anchor;
    const { host, landings } = mountInScroller(64, 671);
    const screen = await renderScreen(<SettingRow setting={setting} />, { createNodeMock: () => host });
    const announcement = () => document.querySelector('[aria-live="polite"]')?.textContent;
    expect(landings).toHaveLength(0);
    expect(announcement()).toBeFalsy();
    await act(async () => { await vi.advanceTimersByTimeAsync(REVEAL_DELAY_MS); });
    expect(landings).toHaveLength(1);
    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(announcement()).toBe(t(setting.titleKey));
    await screen.unmount();
  });
});
