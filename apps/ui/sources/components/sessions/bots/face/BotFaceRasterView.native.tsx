import * as React from 'react';
import { View } from 'react-native';
import {
  AlphaType,
  Canvas,
  ColorType,
  Image,
  FilterMode,
  MipmapMode,
  Skia,
} from '@shopify/react-native-skia';

const PIXEL_SAMPLING = { filter: FilterMode.Nearest, mipmap: MipmapMode.None } as const;
const SMOOTH_SAMPLING = { filter: FilterMode.Linear, mipmap: MipmapMode.None } as const;
import type { BotFaceRasterImage } from './botFaceRaster';

/** A raster face's device pixels as a Skia image (its original buffer, no copy on this side). */
export function makeBotFaceSkImage(image: BotFaceRasterImage) {
  const data = Skia.Data.fromBytes(
    new Uint8Array(
      image.data.buffer,
      image.data.byteOffset,
      image.data.byteLength,
    ),
  );
  try {
    return Skia.Image.MakeImage(
      {
        width: image.width,
        height: image.height,
        colorType: ColorType.RGBA_8888,
        alphaType: AlphaType.Unpremul,
      },
      data,
      image.width * 4,
    );
  } finally {
    data?.dispose?.();
  }
}

/** How a raster face is sampled when painted at its logical size: pixel-snapped unless shaded below device pixels. */
export function botFaceSampling(smooth: boolean | undefined) {
  return smooth ? SMOOTH_SAMPLING : PIXEL_SAMPLING;
}

/** Paints a raster face (device pixels) through Skia at its logical size. */
export const BotFaceRasterView = React.memo(function BotFaceRasterView(
  props: Readonly<{ image: BotFaceRasterImage; size: number; testID?: string }>,
) {
  const { image, size } = props;
  const [loaded, setLoaded] = React.useState<{
    source: BotFaceRasterImage;
    handle: ReturnType<typeof makeBotFaceSkImage>;
  } | null>(null);
  const canvasStyle = React.useMemo(() => ({ width: size, height: size }), [size]);
  React.useLayoutEffect(() => {
    const handle = makeBotFaceSkImage(image);
    setLoaded({ source: image, handle });
    return () => {
      setLoaded(null);
      handle?.dispose();
    };
  }, [image]);
  const skImage = loaded?.source === image ? loaded.handle : null;
  // Once a picture has loaded, the canvas stays mounted while the next one replaces it.
  if (!loaded) return <View style={canvasStyle} pointerEvents="none" />;

  return (
    <Canvas
      pointerEvents="none"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID={props.testID}
      style={canvasStyle}
    >
      {skImage ? (
        <Image
          image={skImage}
          x={0}
          y={0}
          width={size}
          height={size}
          fit="fill"
          sampling={botFaceSampling(image.smooth)}
        />
      ) : null}
    </Canvas>
  );
});
