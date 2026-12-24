import { useMemo } from 'react';

import { useOptionalHappierUiLocalization, useOptionalHappierUiTypography } from '../../environment/context.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { resolveHappierTextStepStyle } from '../layout/pageText.js';
import type { HappierPortableStyle } from '../portableTypes.js';
import { useHappierTextPresentation } from '../text/Text.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';

import { HAPPIER_DATA_METRICS } from './dataMetrics.js';

export { HAPPIER_DATA_METRICS };

/**
 * How a live meter moves (lab `rv`): a new value eases from where the fill is drawn (strong ease-out, so a sample
 * reads as arriving, never as lagging), and a tone change cross-fades on the shared slow step. Reduced motion jumps.
 */
export const HAPPIER_DATA_MOTION = Object.freeze({
  valueMs: 600,
  valueBezier: Object.freeze([0.23, 1, 0.32, 1] as const),
});

export type HappierDataTextStyles = Readonly<{
  metric: HappierPortableStyle;
  body: HappierPortableStyle;
  strong: HappierPortableStyle;
  caption: HappierPortableStyle;
  captionStrong: HappierPortableStyle;
  header: HappierPortableStyle;
  /** The sizes those styles are drawn at. A chart reserves room for its words with these, never with the styles' own. */
  drawn: HappierDataDrawnText;
  /** The reader's locale, for number formatting. */
  locale: string | undefined;
}>;

export type HappierDataDrawnText = Readonly<{
  /** The person's text size: a fixed room for words (a value column, a scale's gutter) is multiplied by it. */
  scale: number;
  body: Readonly<{ fontSize: number; lineHeight: number }>;
  caption: Readonly<{ fontSize: number; lineHeight: number }>;
  captionStrong: Readonly<{ fontSize: number; lineHeight: number }>;
}>;

/** The text styles every data node shares, from the host's real type roles when it installs them. */
export function useHappierDataTextStyles(theme: HappierUiTheme): HappierDataTextStyles {
  const typography = useOptionalHappierUiTypography();
  const localization = useOptionalHappierUiLocalization();
  const scale = useHappierTextPresentation({}).metricScale;
  return useMemo(() => {
    const body = resolveHappierTypeRoleStyle('meta', theme, typography);
    const caption = resolveHappierTypeRoleStyle('micro', theme, typography);
    // A column header sits at the cell's size with the label's weight: it names the column without
    // outweighing the widget title above it or the cells below it.
    const header = resolveHappierTypeRoleStyle('meta', theme, typography, 'medium');
    const semiBold = (role: HappierPortableStyle) => ({ ...role, ...resolveHappierTextStepStyle({ weight: 'semiBold',
      fontSize: role.fontSize ?? theme.typography.body.fontSize, lineHeight: role.lineHeight ?? theme.typography.body.lineHeight }, typography) });
    const drawn = (style: HappierPortableStyle, fallback: Readonly<{ fontSize: number; lineHeight: number }>) => ({
      fontSize: (style.fontSize ?? fallback.fontSize) * scale, lineHeight: (style.lineHeight ?? fallback.lineHeight) * scale });
    return {
      metric: { ...resolveHappierTextStepStyle(HAPPIER_DATA_METRICS.metricValue, typography), color: theme.colors.text },
      body: { ...body, color: theme.colors.text },
      strong: { ...semiBold(body), color: theme.colors.text },
      caption: { ...caption, color: theme.colors.mutedText },
      captionStrong: { ...semiBold(caption), color: theme.colors.text },
      header: { ...header, color: theme.colors.secondaryText },
      drawn: { scale, body: drawn(body, theme.typography.body), caption: drawn(caption, theme.typography.caption),
        captionStrong: drawn(semiBold(caption), theme.typography.caption) },
      locale: localization?.locale,
    };
  }, [localization?.locale, scale, theme, typography]);
}

/**
 * The caption faces for text drawn in an SVG, which takes no app text style and falls back to the browser's serif.
 * It keeps the drawing's own size at every text size: its place is part of the drawing.
 */
export function useHappierSvgTextFaces(theme: HappierUiTheme): Readonly<{ regular: string | undefined; strong: string | undefined }> {
  const { caption, captionStrong } = useHappierDataTextStyles(theme);
  return useMemo(() => ({ regular: caption.fontFamily as string | undefined, strong: captionStrong.fontFamily as string | undefined }),
    [caption, captionStrong]);
}
