// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  const { View: Host, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
  return createReanimatedModuleMock({ hostComponents: { View: Host, ScrollView, Text } });
});
vi.mock('@shopify/react-native-skia', async () =>
    (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock(),
);
// `VOICE_SETUP_THEME=dark` renders the same card on the dark theme for the side-by-side with the lab.
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(
    process.env.VOICE_SETUP_THEME === 'dark' ? { theme: (await import('@/theme')).darkTheme as never } : undefined));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();

const { buildVoiceSetupFixtureItem } = await import('@/components/dev/home/voiceSetupFixtures');
const { HubSetupGridView } = await import('@/components/hub/HubSetupSection');
const { VOICE_SETUP_STEP_ID } = await import('../setup/useVoiceSetupItem');

const NAME = 'ElevenLabs';
const READINESS = 'Needs Happier Pro or a key';

async function measureCard(element: ReactElement, viewportWidth: number, shot: string) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(element));
    const layout = await measureWebLayout(host, {
      viewport: { width: viewportWidth, height: 844 },
      settle: (replay) => act(replay),
      texts: [NAME, READINESS],
      ...(process.env.VOICE_SETUP_SHOTS
        ? { screenshotPath: `${process.env.VOICE_SETUP_SHOTS}/${shot}-${process.env.VOICE_SETUP_THEME ?? 'light'}.png` } : {}),
    });
    const [name] = layout.textRects(NAME);
    const [readiness] = layout.textRects(READINESS);
    if (!name || !readiness) throw new Error('The service row did not render its name and readiness');
    return { name, readiness, nameLines: new Set(name.textFragments?.map((line) => line.top)).size };
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}

// The composer popover's step column is the wider of the two: 440 px of panel against a phone card's 358 px.
it.each([
  { surface: 'phone', width: 358, readinessStands: 'under' },
  { surface: 'popover', width: 440, readinessStands: 'beside' },
])('keeps a service name whole in the $surface setup card, its readiness $readinessStands it', async ({ surface, width, readinessStands }) => {
  const card = await measureCard(
    <View style={{ width, margin: 16 }}>
      <HubSetupGridView items={[buildVoiceSetupFixtureItem('SB', true)]} phone openId={VOICE_SETUP_STEP_ID} />
    </View>, width + 32, surface);
  expect(card.nameLines).toBe(1);
  if (readinessStands === 'under') expect(card.readiness.top).toBeGreaterThanOrEqual(card.name.bottom - 1);
  else expect(card.readiness.top).toBeLessThan(card.name.bottom);
  expect(card.readiness.clipped ?? false).toBe(false);
});
