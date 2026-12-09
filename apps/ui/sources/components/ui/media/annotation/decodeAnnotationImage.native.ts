import { Skia, type SkData, type SkImage } from '@shopify/react-native-skia';

import { dataUriBytes } from '@/utils/files/dataUriBytes';

import type { ImageAnnotationSource } from './types';

/** Android's Skia URL stream has no data: handler; feed its bytes directly to Skia. */
export function annotationImageDataSource(uri: string): string | Uint8Array | null {
  return uri.startsWith('data:') ? dataUriBytes(uri) : uri;
}

/** MediaStage admits raster and SVG pictures; preview and flatten share the same raster. */
export function decodeAnnotationImage(data: SkData, source: Pick<ImageAnnotationSource, 'width' | 'height'>): SkImage | null {
  const image = Skia.Image.MakeImageFromEncoded(data);
  if (image) return image;
  const svg = Skia.SVG.MakeFromData(data, Skia.FontMgr.System());
  if (!svg) return null;
  try {
    const surface = Skia.Surface.Make(source.width, source.height);
    if (!surface) return null;
    try {
      surface.getCanvas().drawSvg(svg, source.width, source.height);
      surface.flush();
      return surface.makeImageSnapshot();
    } finally {
      surface.dispose?.();
    }
  } finally {
    svg.dispose?.();
  }
}
