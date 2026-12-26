// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';
import { CustomModal } from '../CustomModal';
import { FLOW_CARD_DIMENSIONS } from './commandSurfaceCard';

// The window is the platform boundary: each case sets the size its layout is judged at.
const windowSize = vi.hoisted(() => ({ width: 390, height: 844 }));
vi.mock('react-native', async () => {
  const native =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  const dimensions = () => ({ ...windowSize, scale: 1, fontScale: 1 });
  return {
    ...native,
    Dimensions: {
      get: dimensions,
      addEventListener: native.Dimensions.addEventListener.bind(
        native.Dimensions,
      ),
    },
    useWindowDimensions: dimensions,
  };
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
// Device safe areas are a platform boundary; jsdom does not resolve CSS var() padding probes.
vi.mock('react-native-safe-area-context', async () => ({
  ...(await vi.importActual<Record<string, unknown>>(
    'react-native-safe-area-context',
  )),
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
installWebLayoutBridge();

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

// A connect question's head: the family picture with three long names stacked under it (CONNECT a-long, 390).
function TallHead({ height }: { height: number }) {
  return <View testID="tall-head" style={{ height }} />;
}

function Choices() {
  return (
    <View>
      {['read', 'full', 'limited'].map((id) => (
        <View
          key={id}
          testID={`choice-${id}`}
          accessibilityRole="radio"
          tabIndex={0}
          style={{ height: id === 'limited' ? 44 : 360 }}
        />
      ))}
    </View>
  );
}

async function renderFlowSheet(phonePresentation: 'sheet' | undefined) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  await act(async () =>
    root.render(
      <CustomModal
        visible
        onClose={() => {}}
        topPlacementDepth={1}
        config={{
          id: 'connect',
          type: 'custom',
          component: Choices,
          webPlacement: 'top',
          chrome: {
            kind: 'card',
            header: 'question',
            headerTop: <TallHead height={phonePresentation === 'sheet' ? 560 : 240} />,
            title: 'Connect Research assistant?',
            subtitle: 'Approve only if you just started this.',
            titleTestID: 'question-title',
            testID: 'sheet',
            ...(phonePresentation ? { phonePresentation } : null),
            back: { onPress: () => {}, testID: 'flow-back' },
            scrollHost: 'bounded',
            bodyScroll: 'auto',
            dimensions: FLOW_CARD_DIMENSIONS,
            footer: <View testID="connect-primary" style={{ height: 44 }} />,
          },
        }}
      />,
    ),
  );
}

it('scrolls a tall question head away with the body on a 390 × 844 phone sheet, so the choices stay reachable above the pinned footer', async () => {
  Object.assign(windowSize, { width: 390, height: 844 });
  await renderFlowSheet('sheet');
  const options = {
    viewport: { width: 390, height: 844 },
    settle: (replay: () => Promise<void>) => act(replay),
  };
  const rest = await measureWebLayout(document.body, options);
  const reached = await measureWebLayout(document.body, {
    ...options,
    focusedTestId: 'choice-limited',
  });
  const scroll = reached.rect('modal-card-body-scroll');
  const footer = reached.rect('modal-card-footer');
  const last = reached.rect('choice-limited');
  // The head rides the scroll: it has left the viewport over the last choice.
  expect(reached.rect('question-title').bottom).toBeLessThanOrEqual(scroll.top);
  // The scroller owns most of the sheet, not the strip a fixed head leaves.
  expect(scroll.height).toBeGreaterThan(reached.rect('tall-head').height);
  expect(last.top).toBeGreaterThanOrEqual(scroll.top);
  expect(last.bottom).toBeLessThanOrEqual(scroll.bottom);
  expect(last.receivesPointer).toBe(true);
  // The footer stays pinned under the scroller, inside the safe area.
  expect(scroll.bottom).toBeLessThanOrEqual(footer.top);
  expect(footer.bottom).toBeLessThanOrEqual(reached.rect('sheet').bottom - 34);
  expect(reached.rect('connect-primary').receivesPointer).toBe(true);
  // Back and Close stay where the head drew them at rest (r5 a-phone-summary) and still take the pointer over the rows.
  // Close stands where the fixed head drew it (centre 28 under the sheet's top, 22 in from its right edge), Back mirrors it.
  const sheet = rest.rect('sheet');
  const close = rest.rect('modal-card-close');
  expect(close.top + close.height / 2 - sheet.top).toBe(28);
  expect(sheet.right - close.right).toBe(22);
  expect(rest.rect('flow-back-head').left - sheet.left).toBe(12);
  for (const control of ['flow-back-head', 'modal-card-close']) {
    expect(rest.rect(control).receivesPointer).toBe(true);
    expect(reached.rect(control).top).toBe(rest.rect(control).top);
    expect(reached.rect(control).left).toBe(rest.rect(control).left);
    expect(reached.rect(control).receivesPointer).toBe(true);
  }
});

it('keeps the question head in place on a roomy card while its body scrolls', async () => {
  Object.assign(windowSize, { width: 1440, height: 900 });
  await renderFlowSheet(undefined);
  const options = {
    viewport: { width: 1440, height: 900 },
    settle: (replay: () => Promise<void>) => act(replay),
  };
  const rest = await measureWebLayout(document.body, options);
  const reached = await measureWebLayout(document.body, {
    ...options,
    focusedTestId: 'choice-limited',
  });
  expect(reached.rect('question-title').top).toBe(
    rest.rect('question-title').top,
  );
  expect(reached.rect('question-title').bottom).toBeLessThanOrEqual(
    reached.rect('modal-card-body-scroll').top,
  );
  expect(reached.rect('choice-limited').receivesPointer).toBe(true);
});
