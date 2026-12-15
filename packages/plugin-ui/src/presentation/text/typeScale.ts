/** Interface typography. Transcript, code and terminal text keep their domain scales. */
export type HappierTypeRole = 'display' | 'title' | 'lead' | 'heading' | 'label' | 'reading' | 'body' | 'meta' | 'micro';
export type HappierTypeEmphasis = 'regular' | 'medium' | 'semiBold';
export type HappierTypeScaleStep = Readonly<{
  fontSize: number;
  lineHeight: number;
  weight: HappierTypeEmphasis;
  letterSpacing: number;
  ios?: Readonly<{ fontSize: number; lineHeight: number }>;
}>;

/** One metric owner for app text, plugin text and generated design-lab tokens (scale-roles r1, D3). */
export const HAPPIER_TYPE_SCALE = Object.freeze({
  display: { fontSize: 28, lineHeight: 34, weight: 'semiBold', letterSpacing: -0.56 },
  title: { fontSize: 22, lineHeight: 28, weight: 'semiBold', letterSpacing: -0.4 },
  // The lead line under a display headline (a Welcome or landing title): regular running text two steps over
  // `reading`, so it reads as the headline's sentence rather than as fine print under it.
  lead: { fontSize: 16, lineHeight: 24, weight: 'regular', letterSpacing: -0.16, ios: { fontSize: 17, lineHeight: 24 } },
  heading: { fontSize: 15, lineHeight: 20, weight: 'semiBold', letterSpacing: -0.15, ios: { fontSize: 16, lineHeight: 21 } },
  // Interface text at 13–14px tracks in by 1% (−0.01em, as Capy sets it): Inter at 450 and its optical sizes read
  // a touch wide at these sizes without it.
  label: { fontSize: 14, lineHeight: 20, weight: 'medium', letterSpacing: -0.14, ios: { fontSize: 15, lineHeight: 20 } },
  reading: { fontSize: 14, lineHeight: 21, weight: 'regular', letterSpacing: -0.14, ios: { fontSize: 15, lineHeight: 22 } },
  body: { fontSize: 13, lineHeight: 18, weight: 'regular', letterSpacing: -0.13, ios: { fontSize: 14, lineHeight: 18 } },
  meta: { fontSize: 12, lineHeight: 16, weight: 'regular', letterSpacing: 0, ios: { fontSize: 13, lineHeight: 16 } },
  micro: { fontSize: 11, lineHeight: 14, weight: 'regular', letterSpacing: 0.05, ios: { fontSize: 12, lineHeight: 14 } },
} as const satisfies Readonly<Record<HappierTypeRole, HappierTypeScaleStep>>);

/**
 * Transcript body text, the domain scale beside the interface roles (transcript, Markdown and code keep their own
 * scales): 16/24 under a finger, the phone-native size; 15/22 under a precise pointer, one step over the 14 px
 * interface `reading` role, so the conversation leads the chrome around it (owner, 2026-12-01). The composer's typed
 * text and placeholder read the same size, so what is typed matches what is sent.
 */
export const HAPPIER_TRANSCRIPT_TEXT = Object.freeze({
  touch: Object.freeze({ fontSize: 16, lineHeight: 24 }),
  precise: Object.freeze({ fontSize: 15, lineHeight: 22 }),
} as const);

export const HAPPIER_TYPE_WEIGHT = Object.freeze({ regular: '400', medium: '500', semiBold: '600' } as const);

/** Resolve platform metrics at the consumer boundary; web on an iPhone still uses the web column. */
export function resolveHappierTypeScale(role: HappierTypeRole, platform: string = 'web', emphasis?: HappierTypeEmphasis) {
  const step: HappierTypeScaleStep = HAPPIER_TYPE_SCALE[role];
  return {
    fontSize: platform === 'ios' ? step.ios?.fontSize ?? step.fontSize : step.fontSize,
    lineHeight: platform === 'ios' ? step.ios?.lineHeight ?? step.lineHeight : step.lineHeight,
    weight: emphasis ?? step.weight,
    letterSpacing: step.letterSpacing,
  };
}

// The bundled Inter static and variable faces share these hhea and OS/2 metrics.
const INTER_LINE_METRICS = { unitsPerEm: 2048, ascender: 1984, descender: 494, capHeight: 1490 } as const;

/** Baseline and cap-height insets in the rendered line box. Figures can pass their resolved scale step. */
export function resolveHappierTypeLineMetrics(
  role: HappierTypeRole | Pick<HappierTypeScaleStep, 'fontSize' | 'lineHeight'>,
  platform: string = 'web',
) {
  const { fontSize, lineHeight } = typeof role === 'string' ? resolveHappierTypeScale(role, platform) : role;
  const { unitsPerEm, ascender, descender, capHeight } = INTER_LINE_METRICS;
  const unit = fontSize / unitsPerEm;
  const baselinePx = (lineHeight + (ascender - descender) * unit) / 2;
  return {
    baselinePx,
    topInkGapPx: baselinePx - capHeight * unit,
    bottomBaselineGapPx: lineHeight - baselinePx,
  };
}
