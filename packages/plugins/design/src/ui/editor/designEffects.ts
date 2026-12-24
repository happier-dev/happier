/**
 * The Inspector's Effects model (plan U2b.1/U2b.3): shadows, blur, filters, clip and gradient mask, text effects and
 * dashed strokes, each read from and written to the layer's own CSS through `set_styles`, so Export emits what the
 * canvas draws. Values this model cannot read stay as written and are offered as raw text, never rewritten.
 */
import valueParser from 'postcss-value-parser';
import { designHtmlVoidTags } from '../../artifacts/designMarkup.js';
import {
  designLayerLocation,
  type DesignLayerEditV1,
  type DesignLayerTreeV1,
} from '../../artifacts/designWorkV1.js';
import { designGradientAngle, designMaskGradientCss, designMaskGradientStyles, parseDesignGradient, type DesignGradientStop } from '../../render/designGradients.js';
import { say } from '../designText.js';

export type DesignStylePatch = Record<string, string | null>;

const round = (value: number, places = 2) => Number(value.toFixed(places));
const LENGTH = /^(-?\d*\.?\d+)(px)?$/u;

/** A value split on its top-level commas (`a, b(c, d)` → `a`, `b(c, d)`). */
function splitList(value: string): string[] {
  const parts: string[][] = [[]];
  for (const node of valueParser(value).nodes) {
    if (node.type === 'div' && node.value === ',') parts.push([]);
    else parts.at(-1)!.push(valueParser.stringify(node));
  }
  return parts.map((part) => part.join('').trim()).filter(Boolean);
}

/* ───────── Shadows ───────── */

export type DesignShadow = Readonly<{
  inset: boolean;
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: string;
}>;

/** One shadow (`inset? x y blur? spread? color`), or `undefined` when it is not in that form. */
function parseShadow(text: string): DesignShadow | undefined {
  const lengths: number[] = [];
  let inset = false;
  let color: string | undefined;
  for (const node of valueParser(text).nodes) {
    if (node.type === 'space') continue;
    const length = node.type === 'word' ? LENGTH.exec(node.value) : null;
    if (length && color === undefined) lengths.push(Number(length[1]));
    else if (node.type === 'word' && node.value === 'inset') inset = true;
    else if (
      color === undefined &&
      (node.type === 'word' || node.type === 'function')
    )
      color = valueParser.stringify(node);
    else return undefined;
  }
  if (lengths.length < 2 || lengths.length > 4) return undefined;
  const [x = 0, y = 0, blur = 0, spread = 0] = lengths;
  return { inset, x, y, blur, spread, color: color ?? 'currentColor' };
}

/** The shadows a `box-shadow` (or `text-shadow`) draws; `[]` for none, `undefined` when it cannot be read. */
export function parseDesignShadows(
  value: string | undefined,
): DesignShadow[] | undefined {
  if (!value || value.trim() === 'none') return [];
  const shadows: DesignShadow[] = [];
  for (const part of splitList(value)) {
    const shadow = parseShadow(part);
    if (!shadow) return undefined;
    shadows.push(shadow);
  }
  return shadows;
}

const px = (value: number) => (value === 0 ? '0' : `${round(value)}px`);
export const serializeDesignShadow = (shadow: DesignShadow, spread = true) =>
  [
    shadow.inset ? 'inset' : '',
    px(shadow.x),
    px(shadow.y),
    px(shadow.blur),
    spread && shadow.spread !== 0 ? px(shadow.spread) : '',
    shadow.color,
  ]
    .filter(Boolean)
    .join(' ');
export const serializeDesignShadows = (shadows: readonly DesignShadow[]) =>
  shadows.length
    ? shadows.map((shadow) => serializeDesignShadow(shadow)).join(', ')
    : null;

/** A colour with its opacity: `color-mix(in srgb, <colour> N%, transparent)` reads as the colour at N%. */
export function designColorAlpha(
  color: string,
): Readonly<{ color: string; alpha: number }> {
  const mixed =
    /^color-mix\(\s*in\s+srgb\s*,\s*(.+?)\s+(\d*\.?\d+)%\s*,\s*transparent\s*\)$/iu.exec(
      color.trim(),
    );
  if (mixed) return { color: mixed[1]!, alpha: Number(mixed[2]) };
  // An authored `rgba(r, g, b, a)` edits as its opaque hex (so the colour well can show it) and its opacity.
  const rgba = RGBA.exec(color.trim());
  if (rgba) {
    const hex = rgba.slice(1, 4).map((channel) => Number(channel).toString(16).padStart(2, '0'));
    return { color: `#${hex.join('')}`, alpha: round(Number(rgba[4]) * 100, 1) };
  }
  return { color, alpha: 100 };
}
const RGBA = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d*\.?\d+)\s*\)$/iu;
export const withDesignColorAlpha = (color: string, alpha: number) => {
  if (alpha >= 100) return color;
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu.exec(color.trim());
  return hex
    ? `rgba(${hex.slice(1).map((pair) => parseInt(pair, 16)).join(', ')}, ${round(Math.max(0, alpha) / 100, 3)})`
    : `color-mix(in srgb, ${color} ${round(Math.max(0, alpha), 1)}%, transparent)`;
};

export const DESIGN_SHADOW_INK = 'rgba(28, 27, 24, 0.45)';
export const DESIGN_SHADOW_PRESETS = {
  soft: { inset: false, x: 0, y: 8, blur: 24, spread: 0 },
  elevated: { inset: false, x: 0, y: 28, blur: 48, spread: -14 },
  crisp: { inset: false, x: 6, y: 6, blur: 0, spread: 0 },
} as const satisfies Record<string, Omit<DesignShadow, 'color'>>;
export type DesignShadowPreset = keyof typeof DESIGN_SHADOW_PRESETS;

export function designShadowPreset(
  shadow: DesignShadow,
): DesignShadowPreset | undefined {
  return (Object.keys(DESIGN_SHADOW_PRESETS) as DesignShadowPreset[]).find(
    (name) => {
      const preset = DESIGN_SHADOW_PRESETS[name];
      return (
        preset.x === shadow.x &&
        preset.y === shadow.y &&
        preset.blur === shadow.blur &&
        preset.spread === shadow.spread
      );
    },
  );
}

/* ───────── Filter lists (`filter`, `backdrop-filter`) ───────── */

export type DesignFilterPart = Readonly<{ name: string; args: string }>;
export type DesignFilterAdjustment = Readonly<{
  name: string;
  label: string;
  min: number;
  max: number;
  unit: '%' | 'deg' | 'px';
  neutral: number;
}>;

/** The CSS filter set the Filters editor offers (drop-shadow is the Drop shadow's Follow shape). */
export const DESIGN_FILTER_ADJUSTMENTS: readonly DesignFilterAdjustment[] = [
  {
    name: 'brightness',
    label: say('plugins.design.ui.brightness', 'Brightness'),
    min: 0,
    max: 200,
    unit: '%',
    neutral: 100,
  },
  {
    name: 'contrast',
    label: say('plugins.design.ui.contrast', 'Contrast'),
    min: 0,
    max: 200,
    unit: '%',
    neutral: 100,
  },
  {
    name: 'saturate',
    label: say('plugins.design.ui.saturation', 'Saturation'),
    min: 0,
    max: 200,
    unit: '%',
    neutral: 100,
  },
  {
    name: 'hue-rotate',
    label: say('plugins.design.ui.hue', 'Hue'),
    min: -180,
    max: 180,
    unit: 'deg',
    neutral: 0,
  },
  {
    name: 'grayscale',
    label: say('plugins.design.ui.grayscale', 'Grayscale'),
    min: 0,
    max: 100,
    unit: '%',
    neutral: 0,
  },
  { name: 'sepia', label: say('plugins.design.ui.sepia', 'Sepia'), min: 0, max: 100, unit: '%', neutral: 0 },
  { name: 'invert', label: say('plugins.design.ui.invert', 'Invert'), min: 0, max: 100, unit: '%', neutral: 0 },
  { name: 'blur', label: say('plugins.design.ui.blur', 'Blur'), min: 0, max: 40, unit: 'px', neutral: 0 },
  {
    name: 'opacity',
    label: say('plugins.design.ui.opacity', 'Opacity'),
    min: 0,
    max: 100,
    unit: '%',
    neutral: 100,
  },
];
const ADJUSTMENT = new Map(
  DESIGN_FILTER_ADJUSTMENTS.map((adjustment, index) => [
    adjustment.name,
    { adjustment, index },
  ]),
);

/** A filter list's functions in order; `[]` for none, `undefined` when it holds something other than functions. */
export function parseDesignFilter(
  value: string | undefined,
): DesignFilterPart[] | undefined {
  if (!value || value.trim() === 'none') return [];
  const parts: DesignFilterPart[] = [];
  for (const node of valueParser(value).nodes) {
    if (node.type === 'space') continue;
    if (node.type !== 'function') return undefined;
    parts.push({
      name: node.value.toLowerCase(),
      args: valueParser.stringify(node.nodes).trim(),
    });
  }
  return parts;
}

/** Grading (`url()`) first, the adjustments in the editor's order, then shadows; other functions keep their place. */
const rank = (part: DesignFilterPart) =>
  part.name === 'url'
    ? 0
    : ADJUSTMENT.has(part.name)
      ? 1 + ADJUSTMENT.get(part.name)!.index
      : part.name === 'drop-shadow'
        ? 100
        : 50;
export const serializeDesignFilter = (parts: readonly DesignFilterPart[]) =>
  parts.length
    ? parts
        .map((part, order) => ({ part, order }))
        .sort((a, b) => rank(a.part) - rank(b.part) || a.order - b.order)
        .map(({ part }) => `${part.name}(${part.args})`)
        .join(' ')
    : null;

/** An adjustment's amount in its editor unit (`brightness(1.2)` reads as 120). */
export function designFilterAmount(
  parts: readonly DesignFilterPart[],
  name: string,
): number | undefined {
  const part = parts.find((candidate) => candidate.name === name);
  const unit = ADJUSTMENT.get(name)?.adjustment.unit;
  if (!part || !unit) return undefined;
  const match = /^(-?\d*\.?\d+)(%|deg|px|turn|rad)?$/u.exec(part.args);
  if (!match) return undefined;
  const amount = Number(match[1]);
  if (unit === '%') return match[2] === '%' ? amount : round(amount * 100);
  if (unit === 'deg')
    return match[2] === 'turn'
      ? amount * 360
      : match[2] === 'rad'
        ? round((amount * 180) / Math.PI)
        : amount;
  return amount;
}

/** The list with one adjustment set; its neutral amount (or `null`) removes it. */
export function setDesignFilterAmount(
  parts: readonly DesignFilterPart[],
  name: string,
  amount: number | null,
): DesignFilterPart[] {
  const unit = ADJUSTMENT.get(name)?.adjustment;
  const rest = parts.filter((part) => part.name !== name);
  if (amount === null || !unit || amount === unit.neutral) return rest;
  return [...rest, { name, args: `${round(amount)}${unit.unit}` }];
}

export const designFilterAdjusted = (parts: readonly DesignFilterPart[]) =>
  DESIGN_FILTER_ADJUSTMENTS.filter((adjustment) => {
    const amount = designFilterAmount(parts, adjustment.name);
    return amount !== undefined && amount !== adjustment.neutral;
  });

/** The Follow shape shadows: `drop-shadow()` parts read as shadows. */
export const designDropShadows = (parts: readonly DesignFilterPart[]) =>
  parts.flatMap((part) => {
    const shadow =
      part.name === 'drop-shadow' ? parseShadow(part.args) : undefined;
    return shadow && !shadow.inset ? [shadow] : [];
  });
export const withDesignDropShadows = (
  parts: readonly DesignFilterPart[],
  shadows: readonly DesignShadow[],
) => [
  ...parts.filter((part) => part.name !== 'drop-shadow'),
  ...shadows.map((shadow) => ({
    name: 'drop-shadow',
    args: serializeDesignShadow({ ...shadow, inset: false }, false),
  })),
];

/* ───────── Shadows as one list: box shadows (Drop | Inner) and Follow shape drop shadows ───────── */

export type DesignShadowEntry = Readonly<{
  shadow: DesignShadow;
  follow: boolean;
}>;

export function designShadowEntries(
  styles: Readonly<Record<string, string>>,
  parsedFilter?: readonly DesignFilterPart[] | null,
): DesignShadowEntry[] | undefined {
  const box = parseDesignShadows(styles['box-shadow']);
  const filter = parsedFilter === undefined ? parseDesignFilter(styles.filter) : parsedFilter;
  if (!box || !filter) return undefined;
  return [
    ...box.map((shadow) => ({ shadow, follow: false })),
    ...designDropShadows(filter).map((shadow) => ({ shadow, follow: true })),
  ];
}

/** Writes the whole shadow list: box shadows to `box-shadow`, Follow shape ones to `filter: drop-shadow()`. */
export function designShadowsPatch(
  styles: Readonly<Record<string, string>>,
  entries: readonly DesignShadowEntry[],
): DesignStylePatch {
  const filter = parseDesignFilter(styles.filter) ?? [];
  return {
    'box-shadow': serializeDesignShadows(
      entries.filter((entry) => !entry.follow).map((entry) => entry.shadow),
    ),
    filter: serializeDesignFilter(
      withDesignDropShadows(
        filter,
        entries
          .filter((entry) => entry.follow && !entry.shadow.inset)
          .map((entry) => entry.shadow),
      ),
    ),
  };
}

/* ───────── Blur: Layer blur (`filter: blur()`) or Background glass (`backdrop-filter: blur()`) ───────── */

export type DesignBlur = Readonly<{ mode: 'layer' | 'glass'; amount: number }>;

export function designBlurOf(
  styles: Readonly<Record<string, string>>,
  parsedFilter?: readonly DesignFilterPart[] | null,
): DesignBlur | undefined {
  const glass = designFilterAmount(
    parseDesignFilter(styles['backdrop-filter']) ?? [],
    'blur',
  );
  if (glass !== undefined) return { mode: 'glass', amount: glass };
  const filter = parsedFilter === undefined ? parseDesignFilter(styles.filter) : parsedFilter;
  const layer = designFilterAmount(filter ?? [], 'blur');
  return layer === undefined ? undefined : { mode: 'layer', amount: layer };
}

/** One blur on the layer: switching mode moves the amount from one property to the other. */
export function designBlurPatch(
  styles: Readonly<Record<string, string>>,
  blur: DesignBlur | null,
): DesignStylePatch {
  const set = (property: string, amount: number | null) =>
    serializeDesignFilter(
      setDesignFilterAmount(
        parseDesignFilter(styles[property]) ?? [],
        'blur',
        amount,
      ),
    );
  return {
    filter: set('filter', blur?.mode === 'layer' ? blur.amount : null),
    'backdrop-filter': set(
      'backdrop-filter',
      blur?.mode === 'glass' ? blur.amount : null,
    ),
  };
}

/* ───────── Rotate and flip ───────── */

export function designRotationOf(
  styles: Readonly<Record<string, string>>,
): number {
  const match = /^(-?\d*\.?\d+)deg$/u.exec(styles.rotate?.trim() ?? '');
  return match ? Number(match[1]) : 0;
}
export const designRotationPatch = (degrees: number): DesignStylePatch => {
  const normalized = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return { rotate: normalized === 0 ? null : `${round(normalized)}deg` };
};

export function designFlipOf(
  styles: Readonly<Record<string, string>>,
): Readonly<{ x: number; y: number }> | undefined {
  const value = styles.scale?.trim();
  if (!value || value === 'none') return { x: 1, y: 1 };
  const parts = value.split(/\s+/u).map(Number);
  if (parts.some((part) => !Number.isFinite(part)) || parts.length > 2)
    return undefined;
  return { x: parts[0]!, y: parts[1] ?? parts[0]! };
}
export function designFlipPatch(
  styles: Readonly<Record<string, string>>,
  axis: 'x' | 'y',
): DesignStylePatch | undefined {
  const scale = designFlipOf(styles);
  if (!scale) return undefined;
  const next = { ...scale, [axis]: -scale[axis] };
  return { scale: next.x === 1 && next.y === 1 ? null : `${next.x} ${next.y}` };
}

/* ───────── Clip and gradient alpha mask ───────── */

export type DesignClip = Readonly<
  | { kind: 'none' }
  | { kind: 'inset'; amount: number }
  | { kind: 'ellipse' }
  | { kind: 'other' }
>;

export function designClipOf(
  styles: Readonly<Record<string, string>>,
): DesignClip {
  const value = styles['clip-path']?.trim();
  if (!value || value === 'none') return { kind: 'none' };
  const inset = /^inset\(\s*(\d*\.?\d+)%\s*\)$/u.exec(value);
  if (inset) return { kind: 'inset', amount: Number(inset[1]) };
  if (value === DESIGN_ELLIPSE_CLIP) return { kind: 'ellipse' };
  return { kind: 'other' };
}
const DESIGN_ELLIPSE_CLIP = 'ellipse(50% 50% at 50% 50%)';
export const designClipPatch = (clip: DesignClip): DesignStylePatch => ({
  'clip-path':
    clip.kind === 'inset'
      ? `inset(${round(clip.amount)}%)`
      : clip.kind === 'ellipse'
        ? DESIGN_ELLIPSE_CLIP
        : null,
});

/** A linear fade may also carry intermediate stops added on the canvas. */
export type DesignFade = Readonly<{ angle: number; from: number; to: number; between?: readonly DesignGradientStop[] }>;

function parseFade(
  value: string | undefined,
  first: string,
  second: string,
): DesignFade | undefined {
  const box = { width: 100, height: 100 };
  const gradient = parseDesignGradient(value?.replace(/\s*!important\s*$/iu, ''), box);
  if (gradient?.kind !== 'linear') return;
  const from = gradient.stops[0]!;
  const to = gradient.stops.at(-1)!;
  if (from.color !== first || to.color !== second) return;
  return {
    angle: round(designGradientAngle(gradient, box)),
    from: from.at,
    to: to.at,
    ...(gradient.stops.length > 2 ? { between: gradient.stops.slice(1, -1) } : {}),
  };
}
const OPAQUE = '#000';
const CLEAR = 'transparent';
const fadeValue = (fade: DesignFade, first: string, second: string) => {
  const stops = [{ color: first, at: fade.from }, ...(fade.between ?? []), { color: second, at: fade.to }];
  const css = stops.map(({ color, at }) => `${color} ${round(at)}%`).join(', ');
  return `linear-gradient(${round(((fade.angle % 360) + 360) % 360)}deg, ${css})`;
};

/** The Clip & mask Gradient fade: `mask-image` fades the layer out from `from`% to clear at `to`%. */
export const designMaskFadeOf = (styles: Readonly<Record<string, string>>) =>
  parseFade(
    designMaskGradientCss(styles),
    OPAQUE,
    CLEAR,
  );
export function designMaskFadePatch(fade: DesignFade | null): DesignStylePatch {
  const value = fade ? fadeValue(fade, OPAQUE, CLEAR) : null;
  return designMaskGradientStyles(value);
}
export const DESIGN_FADE_DIRECTIONS = [
  ['bottom', 180],
  ['top', 0],
  ['left', 270],
  ['right', 90],
] as const;

/* ───────── Progressive blur: one overlay band whose blur fades in through a gradient mask ───────── */

export const DESIGN_PROGRESSIVE_BLUR_ATTRIBUTE = 'data-design-effect';
const PROGRESSIVE = 'progressive-blur';
const PROGRESSIVE_MODE = 'data-design-effect-mode';
// The band owns its temporary positioning override, including across saved Work reopen.
const PROGRESSIVE_ORIGINAL_POSITION = 'data-design-effect-original-position';
export type DesignProgressiveBlur = Readonly<{
  bandId: string;
  /** Layer blur blurs everything the layer paints (the band is its last child); Background glass keeps its content sharp (first child). */
  mode: 'layer' | 'glass';
  amount: number;
  fade: DesignFade;
}>;

/** A progressive blur needs an HTML layer that can hold the band. */
export function canAddDesignProgressiveBlur(
  tree: DesignLayerTreeV1,
  layerId: string,
): boolean {
  const layer = tree.nodes[layerId];
  return (
    layer?.kind === 'element' &&
    layer.namespace === 'html' &&
    !designHtmlVoidTags.has(layer.tag) &&
    !designProgressiveBlurOf(tree, layerId)
  );
}

export function designProgressiveBlurOf(
  tree: DesignLayerTreeV1,
  layerId: string,
): DesignProgressiveBlur | undefined {
  const layer = tree.nodes[layerId];
  if (layer?.kind !== 'element') return undefined;
  const index = layer.children.findIndex((id) => {
    const child = tree.nodes[id];
    return (
      child?.kind === 'element' &&
      child.attributes[DESIGN_PROGRESSIVE_BLUR_ATTRIBUTE] === PROGRESSIVE
    );
  });
  const band = index < 0 ? undefined : tree.nodes[layer.children[index]!];
  if (band?.kind !== 'element') return undefined;
  const fade = parseFade(designMaskGradientCss(band.styles), CLEAR, OPAQUE);
  const amount = designFilterAmount(
    parseDesignFilter(band.styles['backdrop-filter']) ?? [],
    'blur',
  );
  if (!fade || amount === undefined) return undefined;
  return {
    bandId: layer.children[index]!,
    mode: band.attributes[PROGRESSIVE_MODE] === 'glass'
      || (band.attributes[PROGRESSIVE_MODE] === undefined && index === 0 && layer.children.length > 1)
      ? 'glass' : 'layer',
    amount,
    fade,
  };
}

const bandStyles = (amount: number, fade: DesignFade) => {
  const mask = fadeValue(fade, CLEAR, OPAQUE);
  return {
    'backdrop-filter': `blur(${round(amount)}px)`,
    ...designMaskGradientStyles(mask),
  };
};

/** One atomic batch: the band goes inside the layer (and the layer becomes its positioning box when it is static). */
export function addDesignProgressiveBlur(
  tree: DesignLayerTreeV1,
  layerId: string,
  styles: Readonly<Record<string, string>>,
  blur: Omit<DesignProgressiveBlur, 'bandId'>,
  newId: () => string = () => crypto.randomUUID(),
): DesignLayerEditV1[] | undefined {
  const layer = tree.nodes[layerId];
  if (layer?.kind !== 'element' || !canAddDesignProgressiveBlur(tree, layerId))
    return undefined;
  const bandId = newId();
  const positioned =
    styles.position !== undefined && styles.position !== 'static';
  return [
    ...(positioned
      ? []
      : [
          {
            op: 'set_styles' as const,
            nodeId: layerId,
            styles: { position: 'relative' },
          },
        ]),
    {
      op: 'insert_layers',
      parentId: layerId,
      index: blur.mode === 'glass' ? 0 : layer.children.length,
      layerTree: {
        roots: [bandId],
        nodes: {
          [bandId]: {
            kind: 'element',
            namespace: 'html',
            tag: 'div',
            attributes: {
              [DESIGN_PROGRESSIVE_BLUR_ATTRIBUTE]: PROGRESSIVE,
              [PROGRESSIVE_MODE]: blur.mode,
              ...(positioned ? {} : { [PROGRESSIVE_ORIGINAL_POSITION]: layer.styles.position ?? '' }),
              'data-name': 'Progressive blur',
              'aria-hidden': 'true',
            },
            styles: {
              position: 'absolute',
              top: '0',
              right: '0',
              bottom: '0',
              left: '0',
              'border-radius': 'inherit',
              ...bandStyles(blur.amount, blur.fade),
            },
            children: [],
          },
        },
      },
    },
  ];
}

export function setDesignProgressiveBlur(
  tree: DesignLayerTreeV1,
  layerId: string,
  next: Omit<DesignProgressiveBlur, 'bandId'>,
): DesignLayerEditV1[] | undefined {
  const current = designProgressiveBlurOf(tree, layerId);
  const layer = tree.nodes[layerId];
  if (!current || layer?.kind !== 'element') return undefined;
  const operations: DesignLayerEditV1[] = [];
  const styles = bandStyles(next.amount, next.fade);
  if (next.amount !== current.amount || styles['mask-image'] !== fadeValue(current.fade, CLEAR, OPAQUE))
    operations.push({
      op: 'set_styles',
      nodeId: current.bandId,
      styles,
    });
  if (next.mode !== current.mode)
    operations.push({
      op: 'set_attributes',
      nodeId: current.bandId,
      attributes: { [PROGRESSIVE_MODE]: next.mode },
    }, {
      op: 'move',
      nodeId: current.bandId,
      parentId: layerId,
      index: next.mode === 'glass' ? 0 : layer.children.length - 1,
    });
  return operations.length ? operations : undefined;
}

export function removeDesignProgressiveBlur(
  tree: DesignLayerTreeV1,
  layerId: string,
): DesignLayerEditV1[] | undefined {
  const current = designProgressiveBlurOf(tree, layerId);
  if (!current || !designLayerLocation(tree, current.bandId)) return;
  const layer = tree.nodes[layerId];
  const band = tree.nodes[current.bandId];
  const original = band?.kind === 'element' ? band.attributes[PROGRESSIVE_ORIGINAL_POSITION] : undefined;
  const operations: DesignLayerEditV1[] = [{ op: 'delete', nodeId: current.bandId }];
  if (original !== undefined && layer?.kind === 'element' && layer.styles.position === 'relative') {
    operations.push({ op: 'set_styles', nodeId: layerId, styles: { position: original || null } });
  }
  return operations;
}

/* ───────── Text effects ───────── */

export type DesignTextStroke = Readonly<{ width: number; color: string }>;
export function designTextStrokeOf(
  styles: Readonly<Record<string, string>>,
): DesignTextStroke | undefined {
  const match = /^(\d*\.?\d+)px\s+(.+)$/u.exec(
    styles['-webkit-text-stroke']?.trim() ?? '',
  );
  return match && Number(match[1]) > 0
    ? { width: Number(match[1]), color: match[2]! }
    : undefined;
}
export const designTextStrokePatch = (
  stroke: DesignTextStroke | null,
): DesignStylePatch => ({
  '-webkit-text-stroke': stroke
    ? `${round(stroke.width)}px ${stroke.color}`
    : null,
});

/** Gradient text paints the letters with the layer's background gradient (`background-clip: text`). */
export function designGradientTextOf(
  styles: Readonly<Record<string, string>>,
): string | undefined {
  const clip = styles['background-clip'] ?? styles['-webkit-background-clip'];
  return clip?.trim() === 'text'
    ? (styles['background-image'] ?? styles.background)
    : undefined;
}
export function designGradientTextPatch(
  styles: Readonly<Record<string, string>>,
  gradient: string | null,
): DesignStylePatch {
  if (gradient)
    return {
      'background-image': gradient,
      'background-clip': 'text',
      '-webkit-background-clip': 'text',
      color: 'transparent',
    };
  // Back to solid: the gradient's first colour becomes the text colour.
  const first = parseDesignGradient(designGradientTextOf(styles), { width: 100, height: 100 })?.stops[0]?.color;
  return {
    'background-image': null,
    'background-clip': null,
    '-webkit-background-clip': null,
    color: first ?? null,
  };
}

/* ───────── Dashed SVG stroke ───────── */

export type DesignDash = Readonly<{
  dash: number;
  gap: number;
  offset: number;
}>;
export function designDashOf(
  styles: Readonly<Record<string, string>>,
  attributes: Readonly<Record<string, string>>,
): DesignDash | undefined {
  const array = (
    styles['stroke-dasharray'] ?? attributes['stroke-dasharray']
  )?.trim();
  if (!array || array === 'none') return undefined;
  const [dash, gap = dash] = array
    .split(/[\s,]+/u)
    .map((part) => Number(part.replace(/px$/u, '')));
  const offset = Number(
    (
      styles['stroke-dashoffset'] ??
      attributes['stroke-dashoffset'] ??
      '0'
    ).replace(/px$/u, ''),
  );
  return dash !== undefined &&
    Number.isFinite(dash) &&
    Number.isFinite(gap) &&
    Number.isFinite(offset)
    ? { dash, gap: gap!, offset }
    : undefined;
}
export const designDashPatch = (dash: DesignDash | null): DesignStylePatch => ({
  'stroke-dasharray': dash ? `${round(dash.dash)} ${round(dash.gap)}` : null,
  'stroke-dashoffset':
    dash && dash.offset !== 0 ? `${round(dash.offset)}` : null,
});

export const DESIGN_BLEND_MODES = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'soft-light',
  'hard-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
] as const;

/**
 * The style properties the Effects, Rotation, Clip & mask, Text effects and Blend controls show in full for these
 * values. Other styles lists the rest, so a value the controls cannot read (a `turn` rotation, a polygon clip, a
 * backdrop with more than a blur) stays visible as CSS. Shadows and filters always show: their rows fall back to a raw
 * field.
 */
export function designEffectStyleProperties(
  styles: Readonly<Record<string, string>>,
): ReadonlySet<string> {
  const shown = new Set(['box-shadow', 'filter']);
  const backdrop = parseDesignFilter(styles['backdrop-filter']);
  if (backdrop?.length === 1 && designFilterAmount(backdrop, 'blur') !== undefined)
    shown.add('backdrop-filter');
  if (/^-?\d*\.?\d+deg$/u.test(styles.rotate?.trim() ?? '')) shown.add('rotate');
  const flip = designFlipOf(styles);
  if (flip && Math.abs(flip.x) === 1 && Math.abs(flip.y) === 1) shown.add('scale');
  if ((DESIGN_BLEND_MODES as readonly string[]).includes(styles['mix-blend-mode']?.trim() ?? ''))
    shown.add('mix-blend-mode');
  if (designClipOf(styles).kind !== 'other') shown.add('clip-path');
  if (designMaskFadeOf(styles)) shown.add('mask-image').add('-webkit-mask-image');
  if (parseDesignShadows(styles['text-shadow'])?.length === 1) shown.add('text-shadow');
  if (designTextStrokeOf(styles)) shown.add('-webkit-text-stroke');
  return shown;
}
