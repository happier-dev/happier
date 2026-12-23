// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

const WINDOW = vi.hoisted(() => ({ width: 768, height: 900, scale: 1, fontScale: 1 }));
vi.mock('react-native', async () => {
  const native = await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock();
  return { ...native, Dimensions: { get: () => WINDOW, addEventListener: () => ({ remove() {} }) }, useWindowDimensions: () => WINDOW };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installWebLayoutBridge();

const { ConnectFamilySheet } = await import('./ConnectFamilySheet');

// Measured on a 768 px window with the sidebar open: the route's column is 440 wide, the card's own width 560.
const COLUMN = { width: 440, height: 852 };
const APP = 'Documentation Assistant for the Shared Engineering and Release Operations Workspace';

it('keeps a question inside a column narrower than the card, with room for its choices', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <View testID="column" style={{ ...COLUMN, marginLeft: 320, overflow: 'hidden' }}>
        <ConnectFamilySheet testID="question" end="link" phase="ready" title={`Connect ${APP}?`}
          subtitle="Approve only if you just started this."
          captions={[
            { name: 'Your account', says: 'Choose what it can do' },
            { name: 'Engineering and Documentation Collaboration Home', says: 'Checks every request against your settings' },
            { name: APP, says: 'Asks to use your Home' },
          ]}
          // Large text makes the pinned answer about this tall.
          footer={<View testID="answer" style={{ height: 210 }} />}>
          {['read', 'full', 'limited'].map((id) => <View key={id} testID={id} tabIndex={0} style={{ height: 120 }} />)}
        </ConnectFamilySheet>
      </View>,
    ));
    const layout = await measureWebLayout(document.body, { viewport: WINDOW, settle: (replay) => act(replay), focusedTestId: 'limited' });
    const column = layout.rect('column');
    const card = layout.rect('question');
    expect(card.left).toBeGreaterThan(column.left);
    expect(card.right).toBeLessThan(column.right);
    expect(card.bottom).toBeLessThan(column.bottom);
    expect(layout.rect('answer').right).toBeLessThan(card.right);
    expect(layout.rect('limited').receivesPointer).toBe(true);
    // The body has most of the card, not the strip a fixed head leaves.
    expect(layout.rect('modal-card-body-scroll').height).toBeGreaterThan(card.height / 2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
