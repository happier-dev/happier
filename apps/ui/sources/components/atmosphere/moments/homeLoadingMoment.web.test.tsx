import * as React from 'react';
import { act } from 'react';
import { View } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { horizonPlanetGeometry } from '@happier-dev/brand/planet-placement';
import { planetGlyphLayer } from '@happier-dev/brand/glyph-scene';
import { useHomeLoadingMoment } from './homeLoadingMoment';
import type { PlanetMomentTarget } from './planetMomentTimeline';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('../glyph/GlyphSurface', async () => import('../glyph/GlyphSurface.web'));
// The GPU is the boundary: a painter whose WebGL context linked, as in a browser with a working one.
vi.mock('../glyph/glyphPainter.web', async () => ({
  warmWebGlyphAtlas: async () => ({}),
  readWebGlyphAtlasDigest: () => 'atlas',
  createWebGlyphPainter: () => ({ ready: true, renderer: 'webgl2', lost: 0, paint() {}, dispose() {} }),
}));

const pane = { width: 1150, height: 900 };
const planet = {
  kind: 'planet',
  pane,
  layer: planetGlyphLayer({ geometry: horizonPlanetGeometry(pane), intensity: 'full', digits: true }),
} satisfies PlanetMomentTarget;

const narrow = { ...planet, pane: { width: 700, height: 900 } } satisfies PlanetMomentTarget;

function Home(props: Readonly<{ waiting: boolean; target: PlanetMomentTarget | null; paused?: boolean }>) {
  const { waiting, target } = props;
  // Home's own planet is drawn, held under the moment until it hands over.
  const home = React.useMemo(() => ({ waiting, target, drawn: target !== null }), [target, waiting]);
  const moment = useHomeLoadingMoment({
    waiting, start: 'mount', paused: props.paused ?? false, reducedMotion: false, theme: 'light', pane, home, cover: null,
  });
  return <View testID={moment.hold.held ? 'home.held' : 'home.shown'}>{moment.layer}</View>;
}

async function frames(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 16) await act(async () => { vi.advanceTimersByTime(16); });
}

/** Home loads, is ready, and its mark is on its way into Home's planet. */
async function travelling() {
  const canvas = () => ({ dataset: {}, style: {}, width: 0, height: 0 });
  const screen = await renderScreen(<Home waiting target={null} />, { createNodeMock: canvas });
  await frames(1000);
  await screen.update(<Home waiting={false} target={planet} />);
  for (let frame = 0; frame < 200 && !screen.findByTestId('loading-planet.travel'); frame += 1) await frames(16);
  expect(screen.findByTestId('loading-planet.travel')).not.toBeNull();
  expect(screen.findByTestId('home.held')).not.toBeNull();
  return screen;
}

describe('Home loading moment on web', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] }); });
  afterEach(() => { vi.useRealTimers(); });

  // The layer lies over the composer, and nothing else repaints it: every way its travel can end has to take it away.
  it.each<[string, (screen: Awaited<ReturnType<typeof travelling>>) => Promise<unknown>]>([
    ['its planet lands with nothing else in the app changing', async () => undefined],
    ['the next frame comes only after the whole travel', async () => act(async () => {
      const now = performance.now();
      vi.spyOn(performance, 'now').mockReturnValue(now + 5000);
      vi.advanceTimersToNextFrame();
      vi.mocked(performance.now).mockRestore();
    })],
    ['its clock pauses on the way', async screen => {
      await screen.update(<Home waiting={false} target={planet} paused />);
      await frames(1000);
      await screen.update(<Home waiting={false} target={planet} />);
    }],
    ["Home's pane changes on the way", screen => screen.update(<Home waiting={false} target={narrow} />)],
    ['Home turns to its guidance on the way', screen => screen.update(<Home waiting={false} target={{ kind: 'none' }} />)],
  ])('leaves Home when %s', async (_case, change) => {
    const screen = await travelling();
    await change(screen);
    await frames(2000);
    expect(screen.findByTestId('loading-planet')).toBeNull();
    expect(screen.findByTestId('home.shown')).not.toBeNull();
  });
});
