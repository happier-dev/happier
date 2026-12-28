import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { FilterMode, MipmapMode, Skia } from '@shopify/react-native-skia';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { botFaceHeroPose } from './botFaceGeometry';
import { resolveBotFaceIdentity } from './botFaceIdentity';
import { drawBotFaceRaster } from './botFaceRaster';
import { BotFaceLoopPlayer } from './BotFaceLoopPlayer.native';
import { BotFaceRasterView } from './BotFaceRasterView.native';
import { BOT_FACE_LOOK_REST, type BotFaceLoop } from './botFaceIdle';

type NativeImage = {
  width: number;
  height: number;
  pixels: Uint8Array;
  disposals: number;
  dispose: () => void;
};

const paints = vi.hoisted(() => [] as Array<{ image: NativeImage; disposed: boolean }>);
const canvases = vi.hoisted(() => ({ mounted: 0, removed: 0 }));

// The Canvas publishes its scene in a layout effect. A disposed JSI handle is unreadable there.
vi.mock('@shopify/react-native-skia', async () => {
  const { createReactNativeSkiaMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
  const boundary = createReactNativeSkiaMock();
  return {
    ...boundary,
    Canvas: function NativeCanvas(props: React.PropsWithChildren) {
      React.useLayoutEffect(() => {
        canvases.mounted++;
        return () => { canvases.removed++; };
      }, []);
      return React.createElement(boundary.Canvas, props);
    },
    Image: function NativePaint(props: { image: NativeImage }) {
      React.useLayoutEffect(() => {
        paints.push({ image: props.image, disposed: props.image.disposals > 0 });
      }, [props.image]);
      return React.createElement(boundary.Image, props);
    },
    Skia: {
      ...boundary.Skia,
      Image: {
        ...boundary.Skia.Image,
        MakeImage({ width, height }: { width: number; height: number }, data: { bytes: Uint8Array }) {
          const image: NativeImage = {
            width, height, pixels: data.bytes, disposals: 0,
            dispose: () => { image.disposals++; },
          };
          return image;
        },
      },
    },
  };
});

afterEach(() => {
  standardCleanup();
  vi.restoreAllMocks();
  paints.length = 0;
  canvases.mounted = 0;
  canvases.removed = 0;
});

it('keeps one native canvas while a face changes its picture', async () => {
  const identity = resolveBotFaceIdentity('native-face-in-motion');
  const face = (mood: 'quiet' | 'needsYou') => {
    const image = drawBotFaceRaster({ style: 'pixel', identity, size: 24, dpr: 2, theme: 'dark', mood });
    return <>
      <BotFaceRasterView image={image} size={24} />
      <BotFaceLoopPlayer seed={identity.seed} size={24} raster={() => ({ image, pad: 0 })}
        loop={{ periodMs: 200, drawings: [BOT_FACE_LOOK_REST], frames: [{ atMs: 0, drawing: 0 }] }}>
        {() => null}
      </BotFaceLoopPlayer>
    </>;
  };
  const screen = await renderScreen(face('quiet'));
  for (const mood of ['needsYou', 'quiet'] as const) await screen.update(face(mood));
  expect(canvases).toEqual({ mounted: 2, removed: 0 });
  expect(new Set(paints.map(paint => paint.image)).size).toBe(6);
});

it('paints opaque raster pixels through Skia with their original buffer and sampling', async () => {
  const fromBytes = vi.spyOn(Skia.Data, 'fromBytes');
  const makeImage = vi.spyOn(Skia.Image, 'MakeImage');
  const identity = resolveBotFaceIdentity('native-raster-resource');
  for (const smooth of [false, true]) {
    const image = drawBotFaceRaster({
      style: smooth ? 'solid' : 'pixel', identity, size: 24, dpr: 2, theme: 'dark', mood: 'quiet',
      hero: smooth ? { pose: botFaceHeroPose('quiet', 0, identity.seed, true), t: 0, rest: true } : undefined,
    });
    const screen = await renderScreen(<BotFaceRasterView image={image} size={24} />);
    const pixels = fromBytes.mock.calls.at(-1)?.[0];
    expect(pixels).toBeInstanceOf(Uint8Array);
    expect(pixels?.buffer).toBe(image.data.buffer);
    expect(pixels?.byteOffset).toBe(image.data.byteOffset);
    expect(pixels?.byteLength).toBe(image.data.byteLength);
    expect(pixels).toEqual(new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength));
    expect(makeImage.mock.calls.at(-1)?.[0]).toMatchObject({ width: image.width, height: image.height });
    expect(makeImage.mock.calls.at(-1)?.[2]).toBe(image.width * 4);
    const painted = screen.findByType('SkiaImage');
    expect(painted.props.image).toBe(makeImage.mock.results.at(-1)?.value);
    expect(painted.props.sampling).toEqual({ filter: smooth ? FilterMode.Linear : FilterMode.Nearest, mipmap: MipmapMode.None });
  }
});

it.each(['static', 'looping'] as const)('repaints a retained %s face after Activity reveals the same inputs', async (kind) => {
  const identity = resolveBotFaceIdentity('retained-native-face');
  const draw = (mood: 'quiet' | 'needsYou') => drawBotFaceRaster({
    style: 'pixel', identity, size: 24, dpr: 2, theme: 'dark', mood,
  });
  const quiet = draw('quiet');
  const needsYou = draw('needsYou');
  const loop: BotFaceLoop = {
    periodMs: 200,
    drawings: [BOT_FACE_LOOK_REST, { ...BOT_FACE_LOOK_REST, yaw: 1 }],
    frames: [{ atMs: 0, drawing: 0 }, { atMs: 100, drawing: 1 }],
  };
  const expected = kind === 'static' ? [quiet] : [quiet, needsYou];
  const face = kind === 'static' ? <BotFaceRasterView image={quiet} size={24} /> : (
    <BotFaceLoopPlayer loop={loop} seed={identity.seed} size={24}
      raster={look => ({ image: look.yaw === 0 ? quiet : needsYou, pad: 0 })}>
      {() => null}
    </BotFaceLoopPlayer>
  );
  const activity = (mode: 'visible' | 'hidden') => <React.Activity mode={mode}>{face}</React.Activity>;
  const screen = await renderScreen(activity('visible'));
  const paintedHandles = () => screen.findAllByType('SkiaImage').map(node => node.props.image as NativeImage);
  const initial = paintedHandles();
  expect(initial).toHaveLength(expected.length);

  await screen.update(activity('hidden'));
  expect(initial.map(image => image.disposals)).toEqual(expected.map(() => 1));
  paints.length = 0;
  await screen.update(activity('visible'));
  const revealed = paintedHandles();
  expect(revealed).toHaveLength(expected.length);
  expect(paints.some(paint => paint.disposed)).toBe(false);
  expect(paints.map(paint => paint.image)).toEqual(revealed);
  for (const [index, image] of revealed.entries()) {
    expect(image).not.toBe(initial[index]);
    expect(image).toMatchObject({
      width: expected[index]!.width,
      height: expected[index]!.height,
      disposals: 0,
    });
    expect(image.pixels.buffer).toBe(expected[index]!.data.buffer);
  }

  await screen.unmount();
  expect(revealed.map(image => image.disposals)).toEqual(expected.map(() => 1));
});
