import { PLANET_LIGHT_RAMP, PLANET_PALETTES } from '@happier-dev/brand/planet';
import { USAGE_RECAP_STYLES } from '@happier-dev/protocol/usage/usageRecap';
import { withUsageAccentAlpha } from '../../usageAccent';
import type { UsageRecapFormat, UsageRecapStyle } from './usageStatCardModel';

/**
 * The private stat card's named palette (an art-directed image, AGENTS "bounded art-directed
 * experience"): every colour comes from the Brand planet palette, the one owner of Daybreak art, so the
 * seven styles stay one family and follow the person's light/dark choice. Styles change art and ink
 * only; the facts and their layout are the one renderer's.
 */
export type UsageStatCardTone = 'light' | 'dark';
export type UsageStatCardArt =
  | 'planet'
  | 'sigil'
  | 'rules'
  | 'glass'
  | 'holo'
  | 'skyline'
  | 'terminal';
export type UsageStatCardPalette = Readonly<{
  art: UsageStatCardArt;
  /** Whether the card's ground is dark, whatever the app's theme: brand marks are drawn for it. */
  dark: boolean;
  background: string;
  /** Optional second background stop (top → bottom). */
  backgroundEnd?: string;
  ink: string;
  inkSecondary: string;
  inkFaint: string;
  rule: string;
  /** Category colours for mix bars and rings, in rank order. */
  series: readonly string[];
  /** A panel under the facts (Glass's frosted sheet, Holo's card). */
  panel?: Readonly<{ fill: string; border: string }>;
  mono: boolean;
  /** Headline weight: Editorial reads light and large, the rest semibold. */
  headlineWeight: 'regular' | 'semiBold';
}>;

const rgb = (value: readonly [number, number, number]) =>
  `#${value
    .map((channel) => Math.round(channel).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;

const PAPER = rgb(PLANET_PALETTES.light.background);
const NIGHT = rgb(PLANET_PALETTES.dark.background);
const SERIES = [
  PLANET_LIGHT_RAMP.warm,
  PLANET_LIGHT_RAMP.blush,
  PLANET_LIGHT_RAMP.violet,
  PLANET_LIGHT_RAMP.cool,
  PLANET_LIGHT_RAMP.deep,
];

function base(tone: UsageStatCardTone) {
  const palette = PLANET_PALETTES[tone];
  // Ink is the opposite planet background: warm paper on the night sky, deep night on paper.
  const ink = tone === 'dark' ? PAPER : NIGHT;
  return {
    dark: tone === 'dark',
    background: palette.horizon.backgroundColor,
    ink,
    inkSecondary: withUsageAccentAlpha(ink, 0.66),
    inkFaint: withUsageAccentAlpha(ink, 0.38),
    rule: withUsageAccentAlpha(ink, 0.12),
    series: SERIES,
    mono: false,
    headlineWeight: 'semiBold' as const,
  };
}

export function resolveUsageStatCardPalette(
  style: UsageRecapStyle,
  tone: UsageStatCardTone,
): UsageStatCardPalette {
  const shared = base(tone);
  const dark = PLANET_PALETTES.dark;
  const light = PLANET_PALETTES.light;
  switch (style) {
    case 'daybreak':
      return { ...shared, art: 'planet' };
    case 'sigil':
      return { ...shared, art: 'sigil' };
    case 'editorial':
      return { ...shared, art: 'rules', headlineWeight: 'regular' };
    case 'glass': {
      const orb = tone === 'dark' ? dark.orb : light.orb;
      const ink = tone === 'dark' ? PAPER : NIGHT;
      return {
        ...shared,
        art: 'glass',
        background: orb.gold,
        backgroundEnd: tone === 'dark' ? dark.orb.plum : light.orb.plum,
        ink,
        inkSecondary: withUsageAccentAlpha(ink, 0.72),
        inkFaint: withUsageAccentAlpha(ink, 0.46),
        rule: withUsageAccentAlpha(ink, 0.18),
        panel: {
          fill: withUsageAccentAlpha(
            light.orb.veil,
            tone === 'dark' ? 0.12 : 0.42,
          ),
          border: withUsageAccentAlpha(
            light.orb.veil,
            tone === 'dark' ? 0.28 : 0.7,
          ),
        },
      };
    }
    case 'holo': {
      // A collector card: always the night sky, whatever the app's theme.
      const ink = PAPER;
      return {
        ...shared,
        art: 'holo',
        dark: true,
        background: dark.orb.abyss,
        backgroundEnd: dark.horizon.backgroundColor,
        ink,
        inkSecondary: withUsageAccentAlpha(ink, 0.7),
        inkFaint: withUsageAccentAlpha(ink, 0.42),
        rule: withUsageAccentAlpha(ink, 0.14),
        panel: {
          fill: withUsageAccentAlpha(dark.orb.core, 0.18),
          border: withUsageAccentAlpha(dark.orb.amber, 0.55),
        },
      };
    }
    case 'skyline':
      return { ...shared, art: 'skyline' };
    case 'terminal': {
      const ink = tone === 'dark' ? PAPER : NIGHT;
      return {
        ...shared,
        art: 'terminal',
        background:
          tone === 'dark'
            ? dark.horizon.backgroundColor
            : light.horizon.backgroundColor,
        ink,
        inkSecondary: withUsageAccentAlpha(ink, 0.68),
        inkFaint: withUsageAccentAlpha(ink, 0.4),
        rule: withUsageAccentAlpha(ink, 0.16),
        mono: true,
        headlineWeight: 'regular',
      };
    }
  }
}

/** Logical card sizes; capture scales them by the device pixel ratio. */
export const USAGE_STAT_CARD_SIZES: Readonly<
  Record<UsageRecapFormat, Readonly<{ width: number; height: number }>>
> = {
  square: { width: 540, height: 540 },
  story: { width: 405, height: 720 },
  'link-preview': { width: 600, height: 315 },
};

/** Type scale relative to the card (an image at a fixed size, not app text). */
export const USAGE_STAT_CARD_TYPE = {
  caption: 13,
  headline: { square: 104, story: 96, 'link-preview': 72 },
  unit: 20,
  legend: 12,
  footer: 11,
} as const;

/**
 * How the card's body sits: every admitted stat and every selected mix is drawn, so the stats grid steps
 * its columns and type down, and the headline gives back room, as the selection grows (a fixed-size
 * image cannot scroll). Pure: counts in, metrics out.
 */
export type UsageStatCardLayout = Readonly<{
  columns: number;
  value: number;
  label: number;
  cellPadding: number;
  headline: number;
  gap: number;
  /** Two mixes share one row on the short link-preview card. */
  mixesInline: boolean;
  /**
   * The most legend rows one mix draws before its tail folds into "+N more"; null draws every row. Only the
   * short link-preview image, which cannot scroll, folds.
   */
  mixRows: number | null;
}>;

/** What the short link-preview image needs to know to keep its footer inside the canvas. */
export type UsageStatCardFit = Readonly<{
  /** Money rows above the facts grid: the selected total, then its comparisons. */
  hasLead: boolean;
  hasComparisons: boolean;
  /** Each drawn mix's legend entries as they read ("Muse 26%"), before a tail folds. */
  mixes: readonly (readonly string[])[];
  hasHeadline: boolean;
  /** A monospaced style's figure and the words beside it: too wide for one line, the words take a second. */
  monoHeadline?: Readonly<{ value: string; words: string }>;
  /** Panel and mono styles give each figure less room, so their labels wrap. */
  wrapsLabels: boolean;
  panel: boolean;
  /** Logical px at the card's top that the style's art keeps for itself (Sigil's rings); text never shares it. */
  artReserve?: number;
}>;

/**
 * Where Sigil's rings sit (lab s2card-Nsg): their own region at the top of the square and story, with the figure and
 * legend below it, and the right side of the short link preview, beside its text column. The card's body reserves
 * `reserve` px at its top so no text shares the rings' bounds (GO 344 RI D7).
 */
export function resolveUsageStatCardSigilArea(format: UsageRecapFormat): Readonly<{
  radius: number; cx: number; cy: number; reserve: number;
}> {
  const { width, height } = USAGE_STAT_CARD_SIZES[format];
  if (format === 'link-preview') {
    const radius = height * 0.38;
    return { radius, cx: width * 0.8, cy: height / 2, reserve: 0 };
  }
  const pad = 40;
  // The square keeps the period line beside the rings at the top left; the story centres them over its stack.
  const radius = format === 'story' ? width * 0.26 : width * 0.15;
  const cx = format === 'story' ? width / 2 : width - radius - pad;
  const cy = pad + radius;
  return { radius, cx, cy, reserve: cy + radius + 16 };
}

/** Columns that set `count` facts in even rows (3 + 2, 3 + 3), never a full row and an orphan (GO 344 RI D3). */
function balancedColumns(count: number, most: number): number {
  if (count <= most) return Math.max(1, count);
  return Math.ceil(count / Math.ceil(count / most));
}

/**
 * Each column's share of a facts row. A column that carries a lower bound's "at least" takes the room its word needs
 * from the others, so its figure stays as large as theirs; two columns already have it.
 */
export function resolveUsageStatColumnShares(columns: number, qualified: readonly boolean[]): readonly number[] {
  const weights = Array.from({ length: columns }, (_, column) =>
    columns > 2 && qualified.some((bound, index) => bound && index % columns === column) ? 1.75 : 1);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => weight / total);
}

/** Logical px of the link-preview canvas (315) less its padding (2 x 32) and the period line. */
const LINK_PREVIEW_BODY_BUDGET = 233;
const LINK_PREVIEW_LEVELS: readonly Readonly<{ headline: number; gap: number; mixRows: number }>[] = [
  { headline: 72, gap: 12, mixRows: 5 },
  { headline: 60, gap: 12, mixRows: 5 },
  { headline: 52, gap: 6, mixRows: 5 },
  { headline: 44, gap: 6, mixRows: 5 },
  { headline: 44, gap: 6, mixRows: 3 },
  { headline: 44, gap: 6, mixRows: 2 },
  { headline: 36, gap: 6, mixRows: 2 },
  { headline: 30, gap: 4, mixRows: 2 },
  { headline: 30, gap: 4, mixRows: 1 },
];

/** The body's width beside the art: 62 % of the canvas less its padding. */
const LINK_PREVIEW_BODY_WIDTH = 308;

/** How many lines a compact legend takes in `width` once it shows `rows` entries (the last may be "+N more"). */
function mixLegendLines(entries: readonly string[], rows: number, width: number): number {
  const drawn = entries.length > rows ? [...entries.slice(0, rows - 1), '+0 more 00%'] : entries;
  // Swatch, brand mark and the gaps after them, then the entry's own text.
  const widths = drawn.map(entry => Math.min(width, 28 + entry.length * USAGE_STAT_CARD_TYPE.legend * STAT_FIGURE_ADVANCE_EM));
  let lines = 0, used = width;
  for (const entry of widths) {
    if (used + 8 + entry > width) { lines += 1; used = entry; } else used += 8 + entry;
  }
  return lines;
}

/**
 * The short link-preview image cannot scroll, so its body is the one part the selection can overflow: it
 * steps the headline, gaps and legend rows down until the estimated height fits (measured on the live card
 * with every field on; labels are assumed to wrap in the styles that squeeze them).
 */
function resolveLinkPreviewFit(
  grid: Readonly<{ value: number; label: number; cellPadding: number }>,
  counts: Readonly<{ facts: number; columns: number; mixGroups: number; lead: number; comparisons: number }>,
  fit: UsageStatCardFit,
) {
  const factRows = counts.facts > 0 ? Math.ceil(counts.facts / counts.columns) : 0;
  const factRow = 2 * grid.cellPadding + grid.value * 1.15 + grid.label * 1.25 * 2 + 14;
  const comparisonRow = 2 * grid.cellPadding + Math.max(12, grid.value * 0.75) * 1.15
    + grid.label * 1.25 * (fit.wrapsLabels ? 2 : 1) + 6;
  const leadRow = 2 * grid.cellPadding + grid.value * 1.5 * 1.15 + grid.label * 1.25 + 4;
  const stats = counts.lead * leadRow + counts.comparisons * comparisonRow + factRows * factRow
    + (fit.panel && (counts.lead + counts.comparisons + factRows) > 0 ? 10 : 0);
  const blocks = (fit.hasHeadline ? 1 : 0) + (counts.mixGroups > 0 ? 1 : 0) + (stats > 0 ? 1 : 0) + 1;
  const estimate = (level: (typeof LINK_PREVIEW_LEVELS)[number]) => {
    const lines = Math.max(0, ...fit.mixes.map(entries => mixLegendLines(entries, level.mixRows,
      counts.mixGroups > 1 ? (LINK_PREVIEW_BODY_WIDTH - level.gap) / 2 : LINK_PREVIEW_BODY_WIDTH)));
    const mono = fit.monoHeadline;
    const wraps = mono !== undefined && STAT_FIGURE_ADVANCE_EM * (mono.value.length * level.headline
      + mono.words.length * USAGE_STAT_CARD_TYPE.unit) + 20 > LINK_PREVIEW_BODY_WIDTH;
    return (fit.hasHeadline ? Math.max(26, level.headline * 1.02) + (wraps ? 26 : 0) : 0)
      + (counts.mixGroups > 0 ? 28 + 21 * lines : 0)
      + stats + 14 + (blocks - 1) * level.gap;
  };
  const level = LINK_PREVIEW_LEVELS.find(candidate => estimate(candidate) <= LINK_PREVIEW_BODY_BUDGET)
    ?? LINK_PREVIEW_LEVELS[LINK_PREVIEW_LEVELS.length - 1]!;
  return {
    headline: level.headline,
    gap: level.gap,
    mixRows: counts.mixGroups > 0 ? level.mixRows : null,
  };
}

/**
 * `statCount` counts the facts grid's cells; each money row above it (the lead total, then its comparisons)
 * weighs on the headline and the density like two more cells.
 */
/** The semibold tabular figure's average advance, as a share of its size (Inter, slightly tightened). */
const STAT_FIGURE_ADVANCE_EM = 0.62;

/**
 * A stat figure stays on one line: when its text would not fit its cell at the grid's size it steps
 * down until it does ("112.1M" in a 4-up row), never wrapping its unit onto a second line.
 */
export function fitUsageStatFigureSize(text: string, size: number, width: number): number {
  const needed = text.length * size * STAT_FIGURE_ADVANCE_EM;
  if (needed <= width || text.length === 0) return size;
  return Math.max(1, Math.floor((width / (text.length * STAT_FIGURE_ADVANCE_EM)) * 10) / 10);
}

export function resolveUsageStatCardLayout(
  format: UsageRecapFormat,
  factCount: number,
  mixGroupCount: number,
  fit: UsageStatCardFit,
): UsageStatCardLayout {
  const headline = USAGE_STAT_CARD_TYPE.headline[format];
  const moneyRows = (fit.hasLead ? 1 : 0) + (fit.hasComparisons ? 1 : 0);
  const statCount = factCount + moneyRows * 2;
  // Art that keeps its own region leaves the body less height, so the body steps down sooner.
  const reserved = (fit.artReserve ?? 0) > 0;
  if (format === 'story') {
    const roomy = reserved ? 4 : 6;
    const dense = statCount > roomy;
    const grid = statCount <= roomy
      ? { columns: 2, value: 30, label: 12, cellPadding: 12 }
      : statCount <= 12
        ? { columns: 3, value: 22, label: 11, cellPadding: 8 }
        : { columns: 3, value: 18, label: 10, cellPadding: 6 };
    return { ...grid, columns: balancedColumns(factCount, grid.columns),
      headline: headline - (reserved ? 36 : dense ? 12 : 0), gap: 18, mixesInline: false, mixRows: null };
  }
  if (format === 'link-preview') {
    const grid = statCount <= 3
      ? { columns: Math.max(1, statCount), value: 24, label: 11, cellPadding: 6 }
      : statCount <= 6
        ? { columns: 3, value: 18, label: 10, cellPadding: 4 }
        : { columns: 4, value: 14, label: 9, cellPadding: 1 };
    // The facts share one row (up to five across the narrow column); each figure fits its cell.
    const columns = Math.max(1, Math.min(factCount || 1, 5));
    const fitted = resolveLinkPreviewFit(grid, {
      facts: factCount, columns, mixGroups: mixGroupCount,
      lead: fit.hasLead ? 1 : 0, comparisons: fit.hasComparisons ? 1 : 0,
    }, fit);
    return { ...grid, columns, ...fitted, mixesInline: mixGroupCount > 1 };
  }
  const sized = statCount <= 4
    ? { value: 30, label: 12, cellPadding: 12 }
    : statCount <= 8
      ? { value: 22, label: 11, cellPadding: 8 }
      : { value: 18, label: 10, cellPadding: 5 };
  const grid = { ...sized, columns: balancedColumns(factCount, 4) };
  const load = Math.ceil(factCount / grid.columns) + moneyRows + mixGroupCount + (reserved ? 2 : 0);
  return {
    ...grid,
    headline: load <= 4 ? headline : load === 5 ? 88 : load === 6 ? 76 : 64,
    gap: load <= 4 ? 14 : 10,
    mixesInline: false,
    mixRows: null,
  };
}

export const USAGE_STAT_CARD_STYLES: readonly UsageRecapStyle[] = USAGE_RECAP_STYLES;
