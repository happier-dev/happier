import { BlendMode, PaintStyle, Skia, StrokeCap, StrokeJoin, type SkCanvas } from '@shopify/react-native-skia';

import type { MarkGeometry } from './markGeometry';
import { getCachedMarkFont } from './markTextFont.native';

/** One mark's geometry on a Skia canvas: the live canvas and the flatten draw through this, so preview is export. */
export function drawMarkGeometry(canvas: SkCanvas, geometry: MarkGeometry): void {
  if (geometry.paths.length === 0 && geometry.texts.length === 0) return;
  const paint = Skia.Paint();
  try {
    paint.setAntiAlias(true);
    paint.setStrokeCap(StrokeCap.Round);
    paint.setStrokeJoin(StrokeJoin.Round);
    for (const path of geometry.paths) {
      const shape = Skia.Path.MakeFromSVGString(path.d);
      if (!shape) continue;
      try {
        const opacity = path.opacity ?? 1;
        paint.setBlendMode(path.blendMode === 'multiply' ? BlendMode.Multiply : BlendMode.SrcOver);
        if (path.fill) {
          paint.setStyle(PaintStyle.Fill);
          paint.setColor(Skia.Color(path.fill));
          paint.setAlphaf(opacity);
          canvas.drawPath(shape, paint);
        }
        if (path.stroke) {
          paint.setStyle(PaintStyle.Stroke);
          paint.setColor(Skia.Color(path.stroke));
          paint.setAlphaf(opacity);
          paint.setStrokeWidth(path.strokeWidth ?? 1);
          canvas.drawPath(shape, paint);
        }
      } finally {
        shape.dispose?.();
      }
    }
    if (geometry.texts.length > 0) {
      paint.setBlendMode(BlendMode.SrcOver);
      paint.setStyle(PaintStyle.Fill);
      paint.setAlphaf(1);
      for (const text of geometry.texts) {
        const font = getCachedMarkFont(text.fontSize);
        paint.setColor(Skia.Color(text.color));
        const x = text.align === 'center' ? text.x - font.getTextWidth(text.text) / 2 : text.x;
        canvas.drawText(text.text, x, text.y, paint, font);
      }
    }
  } finally {
    paint.dispose?.();
  }
}
