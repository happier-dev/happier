// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { TextInput, View } from 'react-native';
import { expect, it, vi } from 'vitest';
import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';
import { CustomModal } from '../CustomModal';
import { FLOW_CARD_DIMENSIONS } from './commandSurfaceCard';
import { useGiveBackModalCardHeightOnClose } from './modalCardShownHeight';

vi.mock('react-native', async () => {
  const native =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  const dimensions = () => ({
    width: 390,
    height: 844,
    scale: 1,
    fontScale: 1,
  });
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
vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock(),
);
vi.mock('@shopify/react-native-skia', async () =>
    (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock(),
);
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

const KINDS = ['vercel', 'e2b', 'ssh', 'daytona', 'modal', 'fly'] as const;
const flow: {
  setQuery?: (query: string) => void;
  setMore?: (open: boolean) => void;
} = {};

function MoreSettings(props: Readonly<{ open: boolean }>) {
  useGiveBackModalCardHeightOnClose(props.open);
  return (
    <View>
      <View testID="more" accessibilityRole="button" style={{ height: 44 }} />
      {props.open ? <View testID="more-body" style={{ height: 130 }} /> : null}
    </View>
  );
}

function Step() {
  const [query, setQuery] = React.useState('');
  const [more, setMore] = React.useState(true);
  flow.setQuery = setQuery;
  flow.setMore = setMore;
  return (
    <View>
      <TextInput testID="search" style={{ height: 40 }} />
      {KINDS.filter((kind) => kind.includes(query)).map((kind) => (
        <View key={kind} testID={`kind-${kind}`} style={{ height: 48 }} />
      ))}
      <MoreSettings open={more} />
    </View>
  );
}

it('keeps a phone flow sheet steady while a search narrows its list, and gives the room back when More settings closes', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const options = {
    viewport: { width: 390, height: 844 },
    settle: (replay: () => Promise<void>) => act(replay),
  };
  const sheetHeight = async () =>
    (await measureWebLayout(document.body, options)).rect('sheet').height;
  const press = async (testId: string, type: 'keydown' | 'pointerdown') =>
    act(async () => {
      document
        .querySelector(`[data-testid="${testId}"]`)!
        .dispatchEvent(new Event(type, { bubbles: true }));
    });
  try {
    await act(async () =>
      root.render(
        <CustomModal
          visible
          onClose={() => {}}
          config={{
            id: 'one-off',
            type: 'custom',
            component: Step,
            webPlacement: 'top',
            chrome: {
              kind: 'card',
              header: 'question',
              title: 'Where should it run?',
              testID: 'sheet',
              phonePresentation: 'sheet',
              scrollHost: 'bounded',
              screenKey: 'kind',
              dimensions: FLOW_CARD_DIMENSIONS,
              footer: <View testID="continue" style={{ height: 44 }} />,
            },
          }}
        />,
      ),
    );
    const opened = await sheetHeight();
    expect(opened).toBeLessThan(790);

    // The person types into the search, one key at a time, and each key narrows the list.
    const heights: number[] = [];
    for (const query of ['v', 've', 'ver']) {
      await press('search', 'keydown');
      await act(async () => flow.setQuery!(query));
      heights.push(await sheetHeight());
    }
    expect(heights).toEqual([opened, opened, opened]);

    // Closing More settings gives its room back: no empty band stays under the step.
    await press('more', 'pointerdown');
    await act(async () => flow.setMore!(false));
    const closed = await sheetHeight();
    // Five kinds left the list (5 × 48) and the section's body (130) closed: the sheet fits what is left.
    expect(closed).toBe(opened - 5 * 48 - 130);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
