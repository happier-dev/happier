/**
 * The on-canvas gradient vector (plan U2b.4): one model for the Fill, gradient-mask and progressive-blur fades.
 *
 * Positions are fractions of the layer's box. A linear gradient is a free vector (start → end, any angle 0°–360°);
 * CSS draws a linear gradient along its own line through the box centre, so serialization projects every stop onto
 * that line and Export writes what the canvas shows. Radial is a centre and a radius; conic a centre and a start angle.
 */
import valueParser from 'postcss-value-parser';

export type DesignGradientPoint = Readonly<{ x: number; y: number }>;
export type DesignGradientStop = Readonly<{ color: string; at: number }>;
export type DesignGradient =
  | Readonly<{
      kind: 'linear';
      start: DesignGradientPoint;
      end: DesignGradientPoint;
      stops: readonly DesignGradientStop[];
    }>
  | Readonly<{
      kind: 'radial';
      center: DesignGradientPoint;
      /** Pixels, or `null` for CSS's farthest-corner circle (`circle at x y`), which stays relative to the box. */
      radius: number | null;
      /** CSS's default ellipse scales its two farthest-corner radii with the box. */
      shape?: 'ellipse';
      stops: readonly DesignGradientStop[];
    }>
  | Readonly<{
      kind: 'conic';
      center: DesignGradientPoint;
      angle: number;
      stops: readonly DesignGradientStop[];
    }>;
export type DesignGradientHandle =
  | 'start'
  | 'end'
  | 'center'
  | 'radius'
  | 'angle'
  | `stop:${number}`;
export type DesignGradientBox = Readonly<{ width: number; height: number }>;

/** The layer properties whose gradient gets on-canvas handles, in the order the canvas offers them (Fill, then fades). */
export const DESIGN_GRADIENT_PROPERTIES = ['background-image', 'background', 'mask-image', '-webkit-mask-image'] as const;
export const DESIGN_FILL_GRADIENT_PROPERTIES = ['background-image', 'background'] as const;

/**
 * The authored end points of a layer's linear gradients, by property: `{"background-image":[x1,y1,x2,y2]}`.
 * CSS keeps a linear gradient's angle and stops, not where its handles stood. Only the canvas reads this.
 */
export const DESIGN_GRADIENT_VECTOR_ATTRIBUTE = 'data-design-gradient';

function readGradientVectors(value: string | null | undefined): Record<string, readonly [number, number, number, number]> {
    if (!value) return {};
    let parsed: unknown;
    try { parsed = JSON.parse(value); } catch { return {}; }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, vector]) =>
        Array.isArray(vector) && vector.length === 4 && vector.every(Number.isFinite)));
}

/** The attribute after `property` was given `gradient`; `null` when the layer has no authored vector left. */
export function writeDesignGradientVector(value: string | null | undefined, property: string, gradient: DesignGradient): string | null {
    const { [property]: _previous, ...vectors } = readGradientVectors(value);
    if (gradient.kind === 'linear') {
        const { start, end } = gradient;
        vectors[property] = [round(start.x, 5), round(start.y, 5), round(end.x, 5), round(end.y, 5)];
    }
    return Object.keys(vectors).length ? JSON.stringify(vectors) : null;
}

export type DesignGradientTarget = Readonly<{ layerId: string } & (
    { kind: 'fill'; property: (typeof DESIGN_FILL_GRADIENT_PROPERTIES)[number] } | { kind: 'mask' | 'progressive' }
)>;

export function designMaskGradientCss(styles: Readonly<Record<string, string>>): string | undefined {
    return styles['mask-image'] ?? styles['-webkit-mask-image'];
}

export function designMaskGradientStyles<Value extends string | null>(value: Value) {
    return { 'mask-image': value, '-webkit-mask-image': value };
}

export function readDesignGradientTarget(handle: Element): DesignGradientTarget | undefined {
    const layerId = handle.getAttribute('data-design-gradient-layer');
    const kind = handle.getAttribute('data-design-gradient-kind');
    const property = handle.getAttribute('data-design-gradient-property');
    if (!layerId) return;
    if (kind === 'mask' || kind === 'progressive') return { kind, layerId };
    if (kind === 'fill' && (property === 'background-image' || property === 'background'))
        return { kind, layerId, property };
}

type GradientHandleDomCache = Readonly<{
    key: string;
    handles: ReadonlyMap<DesignGradientHandle, HTMLElement>;
    lines: readonly Element[];
}>;
const gradientHandleDomCache = new WeakMap<ParentNode, GradientHandleDomCache>();

/** Draws (or moves) the handle nodes and the vector line for `gradient` inside `layer`, in viewport pixels. */
export function paintDesignGradientHandles(layer: HTMLElement, gradient: DesignGradient | undefined, target: DesignGradientTarget | undefined,
    box: Readonly<{ x: number; y: number; width: number; height: number }>, designBox: DesignGradientBox) {
    if (!gradient || !target) {
        if (layer.childElementCount) layer.replaceChildren();
        delete layer.dataset.key;
        gradientHandleDomCache.delete(layer);
        return;
    }
    const handles = designGradientHandles(gradient, designBox);
    const property = target.kind === 'fill' ? target.property : 'mask-image';
    const key = `${target.kind}|${target.layerId}|${property}|${handles.map(item => item.handle).join(',')}`;
    if (layer.dataset.key !== key) {
        layer.dataset.key = key;
        const address = (node: Element) => {
            node.setAttribute('data-design-gradient-layer', target.layerId);
            node.setAttribute('data-design-gradient-kind', target.kind);
            node.setAttribute('data-design-gradient-property', property);
        };
        const svg = layer.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'line');
        const line = layer.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('data-design-gradient-line', '');
        svg.append(line);
        const lines: Element[] = [line];
        if (gradient.kind === 'linear') {
            // A wider transparent twin is the press target that adds a stop on a linear vector.
            const hit = line.cloneNode() as SVGLineElement;
            hit.setAttribute('class', 'hit');
            address(hit);
            svg.append(hit);
            lines.push(hit);
        }
        const handleMap = new Map<DesignGradientHandle, HTMLElement>();
        const handleNodes = handles.map(({ handle }) => {
            const node = layer.ownerDocument.createElement('i');
            node.className = handle.startsWith('stop:') ? 'h stop' : 'h';
            node.setAttribute('data-design-gradient-handle', handle);
            address(node);
            handleMap.set(handle, node);
            return node;
        });
        layer.replaceChildren(svg, ...handleNodes);
        gradientHandleDomCache.set(layer, { key, handles: handleMap, lines });
    }
    placeDesignGradientHandles(layer, gradient, box, designBox);
}

/**
 * Moves existing handle nodes and the vector line under `container` to `gradient`, in viewport pixels. The overlay's
 * paint and a live handle drag both place handles here, so a drag and the next paint agree to the pixel.
 */
export function placeDesignGradientHandles(container: ParentNode, gradient: DesignGradient,
    box: Readonly<{ x: number; y: number; width: number; height: number }>, designBox: DesignGradientBox) {
    const screen = (at: DesignGradientPoint) => ({ left: box.x + at.x * box.width, top: box.y + at.y * box.height });
    const positions = new Map(designGradientHandles(gradient, designBox).map(({ handle, at }) => [handle, screen(at)]));
    const cached = gradientHandleDomCache.get(container);
    const key = container instanceof HTMLElement ? container.dataset.key : undefined;
    if (cached && key !== undefined && cached.key === key) {
        for (const [handle, node] of cached.handles) {
            const position = positions.get(handle);
            if (!position) continue;
            node.style.left = `${position.left}px`;
            node.style.top = `${position.top}px`;
        }
        const from = positions.get(gradient.kind === 'linear' ? 'start' : 'center');
        const to = positions.get(gradient.kind === 'linear' ? 'end' : gradient.kind === 'radial' ? 'radius' : 'angle');
        if (!from || !to) return;
        for (const line of cached.lines) {
            line.setAttribute('x1', `${from.left}`); line.setAttribute('y1', `${from.top}`);
            line.setAttribute('x2', `${to.left}`); line.setAttribute('y2', `${to.top}`);
        }
        return;
    }
    for (const node of container.querySelectorAll<HTMLElement>('[data-design-gradient-handle]')) {
        const position = positions.get(node.getAttribute('data-design-gradient-handle') as DesignGradientHandle);
        if (!position) continue;
        node.style.left = `${position.left}px`;
        node.style.top = `${position.top}px`;
    }
    const from = positions.get(gradient.kind === 'linear' ? 'start' : 'center');
    const to = positions.get(gradient.kind === 'linear' ? 'end' : gradient.kind === 'radial' ? 'radius' : 'angle');
    if (!from || !to) return;
    for (const line of container.querySelectorAll('[data-design-gradient-line]')) {
        line.setAttribute('x1', `${from.left}`); line.setAttribute('y1', `${from.top}`);
        line.setAttribute('x2', `${to.left}`); line.setAttribute('y2', `${to.top}`);
    }
}

/**
 * Keeps the Inspector's live readouts for `property` (`data-design-gradient-follow`) on `gradient` during a canvas drag,
 * in place, so the angle field, dial and Fill row follow the handles with no React render: `data-follow="angle"` is
 * an input's value, `"dial"` a `--a` rotation, `"label"` the row text.
 */
export function followDesignGradient(root: ParentNode, property: string, gradient: DesignGradient, box: DesignGradientBox) {
    const angle = gradient.kind === 'linear' ? designGradientAngle(gradient, box) : gradient.kind === 'conic' ? normalizeDesignAngle(gradient.angle) : null;
    for (const node of root.querySelectorAll<HTMLElement>('[data-design-gradient-follow]')) {
        if (node.getAttribute('data-design-gradient-follow') !== property) continue;
        const role = node.getAttribute('data-follow');
        if (role === 'label') node.textContent = designGradientLabel(gradient, box);
        else if (angle === null) continue;
        else if (role === 'angle' && node instanceof HTMLInputElement) node.value = `${Math.round(angle) % 360}`;
        else if (role === 'dial') node.style.setProperty('--a', `${Math.round(angle) % 360}deg`);
    }
}

const round = (value: number, places = 2) => Number(value.toFixed(places));
const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));
export const normalizeDesignAngle = (degrees: number) =>
  round(((degrees % 360) + 360) % 360, 1);

/** CSS's gradient line for `angle` in a `width × height` box, in box pixels (CSS Images §3.1). */
function cssLine(angle: number, { width, height }: DesignGradientBox) {
  const radians = (angle * Math.PI) / 180;
  const dx = Math.sin(radians);
  const dy = -Math.cos(radians);
  const length = Math.abs(width * dx) + Math.abs(height * dy);
  const cx = width / 2;
  const cy = height / 2;
  return {
    start: { x: cx - (dx * length) / 2, y: cy - (dy * length) / 2 },
    dx,
    dy,
    length,
  };
}

const SIDES: Readonly<Record<string, number>> = {
  top: 0,
  'top right': 45,
  right: 90,
  'bottom right': 135,
  bottom: 180,
  'bottom left': 225,
  left: 270,
  'top left': 315,
  'right top': 45,
  'right bottom': 135,
  'left bottom': 225,
  'left top': 315,
};

function parseStops(
  parts: readonly string[],
): DesignGradientStop[] | undefined {
  const stops = parts.map((part) => {
    const tokens = valueParser(part).nodes.filter(node => node.type !== 'space');
    const [color, position] = tokens;
    if (!color || tokens.length > 2) return undefined;
    const colorToken = color.type === 'word'
      ? /^(?:#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|[a-z][a-z-]*)$/iu.test(color.value)
      : color.type === 'function' && !color.unclosed
        && /^(?:var|rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)$/iu.test(color.value);
    if (!colorToken) return undefined;
    if (position && (position.type !== 'word' || !/^[+-]?(?:\d*\.)?\d+%$/u.test(position.value))) return undefined;
    return { color: valueParser.stringify(color), at: position ? Number(position.value.slice(0, -1)) : Number.NaN };
  });
  if (stops.length < 2 || stops.some((stop) => !stop)) return undefined;
  // Unpositioned stops spread evenly between their positioned neighbours, as CSS does.
  const out = stops as { color: string; at: number }[];
  if (Number.isNaN(out[0]!.at)) out[0]!.at = 0;
  if (Number.isNaN(out.at(-1)!.at)) out.at(-1)!.at = 100;
  for (let index = 1; index < out.length; index++) {
    if (!Number.isNaN(out[index]!.at)) continue;
    let next = index;
    while (Number.isNaN(out[next]!.at)) next++;
    const from = out[index - 1]!.at;
    out[index]!.at = from + (out[next]!.at - from) / (next - index + 1);
  }
  return out.map((stop) => ({ color: stop.color, at: round(stop.at) }));
}

const percent = (word: string | undefined) =>
  word && /^-?[\d.]+%$/u.test(word)
    ? Number(word.slice(0, -1)) / 100
    : undefined;
function parsePosition(words: readonly string[]): DesignGradientPoint {
  return { x: percent(words[0]) ?? 0.5, y: percent(words[1]) ?? 0.5 };
}

const GRADIENT_PREFIX = /^(?:linear|radial|conic)-gradient\(/iu;

/** The gradient a CSS value draws, when it is one this editor can show handles for. */
export function parseDesignGradient(
  css: string | undefined,
  box: DesignGradientBox,
): DesignGradient | undefined {
  if (!css) return undefined;
  const trimmed = css.trim();
  if (!GRADIENT_PREFIX.test(trimmed)) return undefined;
  const nodes = valueParser(trimmed).nodes.filter(
    (node) => node.type !== 'space',
  );
  const fn =
    nodes.length === 1 && nodes[0]!.type === 'function' ? nodes[0] : undefined;
  if (!fn) return undefined;
  const args: string[][] = [[]];
  for (const node of fn.nodes) {
    if (node.type === 'div' && node.value === ',') args.push([]);
    else args.at(-1)!.push(valueParser.stringify(node));
  }
  const text = args.map((arg) => arg.join('').trim());
  const name = fn.value.toLowerCase();
  if (name === 'linear-gradient') {
    const head = text[0]!;
    const degrees = /^(-?[\d.]+)deg$/u.exec(head)?.[1];
    const side = /^to\s+(.+)$/u.exec(head)?.[1]?.replace(/\s+/gu, ' ');
    const angle =
      degrees !== undefined
        ? Number(degrees)
        : side !== undefined
          ? SIDES[side]
          : undefined;
    const stops = parseStops(angle === undefined ? text : text.slice(1));
    if (!stops) return undefined;
    const line = cssLine(angle ?? 180, box);
    const at = (t: number) => ({
      x: round((line.start.x + line.dx * line.length * t) / box.width, 6),
      y: round((line.start.y + line.dy * line.length * t) / box.height, 6),
    });
    return { kind: 'linear', start: at(0), end: at(1), stops };
  }
  if (name === 'radial-gradient') {
    const prelude = text[0]!;
    const hasHead = /^(?:circle|ellipse|at|closest-|farthest-)/u.test(prelude);
    const head = /^(?:(circle|ellipse)(?:\s+([\d.]+)px)?)?(?:\s*at\s+(.+))?$/u.exec(prelude);
    if (hasHead && (!head || (head[1] === 'ellipse' && head[2] !== undefined))) return undefined;
    const words = head?.[3]?.trim().split(/\s+/u) ?? ['center'];
    const horizontal: Record<string, number> = { left: 0, center: 0.5, right: 1 };
    const vertical: Record<string, number> = { top: 0, center: 0.5, bottom: 1 };
    const x = words.length === 1 && (words[0] === 'top' || words[0] === 'bottom') ? 0.5
      : percent(words[0]) ?? horizontal[words[0]!];
    const y = words.length === 1 ? vertical[words[0]!] ?? 0.5 : percent(words[1]) ?? vertical[words[1]!];
    if (hasHead && (words.length > 2 || x === undefined || y === undefined)) return undefined;
    const stops = parseStops(hasHead ? text.slice(1) : text);
    if (!stops) return undefined;
    return {
      kind: 'radial', center: hasHead ? { x: x!, y: y! } : { x: 0.5, y: 0.5 },
      radius: hasHead && head?.[2] !== undefined ? Number(head[2]) : null,
      ...(!hasHead || head?.[1] !== 'circle' ? { shape: 'ellipse' as const } : {}), stops,
    };
  }
  if (name === 'conic-gradient') {
    const head = /^(?:from\s+(-?[\d.]+)deg)?\s*(?:at\s+(\S+)\s+(\S+))?$/u.exec(
      text[0]!,
    );
    const hasHead = Boolean(head && text[0]);
    const stops = parseStops(hasHead ? text.slice(1) : text);
    if (!stops) return undefined;
    return {
      kind: 'conic',
      angle: normalizeDesignAngle(Number(head?.[1] ?? 0)),
      center: head?.[2]
        ? parsePosition([head[2], head[3]!])
        : { x: 0.5, y: 0.5 },
      stops,
    };
  }
  return undefined;
}

/**
 * `gradient` with its handles where the person left them. The CSS decides what is drawn: a vector that no longer has
 * its angle (typed CSS, a layer of another shape) is ignored, and the stops are read back from the CSS line.
 */
export function placeAuthoredDesignGradient(gradient: DesignGradient | undefined, value: string | null | undefined, property: string,
  box: DesignGradientBox): DesignGradient | undefined {
  const vector = gradient?.kind === 'linear' ? readGradientVectors(value)[property] : undefined;
  if (gradient?.kind !== 'linear' || !vector) return gradient;
  const [x1, y1, x2, y2] = vector;
  const authored = { ...gradient, start: { x: x1, y: y1 }, end: { x: x2, y: y2 } };
  const angle = designGradientAngle(gradient, box);
  const turn = Math.abs(designGradientAngle(authored, box) - angle);
  if (Math.min(turn, 360 - turn) > 0.5) return gradient;
  const line = cssLine(angle, box);
  const along = (at: DesignGradientPoint) =>
    (((at.x * box.width - line.start.x) * line.dx + (at.y * box.height - line.start.y) * line.dy) / (line.length || 1)) * 100;
  const from = along(authored.start);
  const length = along(authored.end) - from;
  if (Math.abs(length) < 0.01) return gradient;
  return { ...authored, stops: gradient.stops.map(stop => ({ ...stop, at: round(((stop.at - from) / length) * 100, 1) })) };
}

/** The linear vector's angle in CSS degrees (0° points up, clockwise). */
export function designGradientAngle(
  gradient: Extract<DesignGradient, { kind: 'linear' }>,
  box: DesignGradientBox,
): number {
  const dx = (gradient.end.x - gradient.start.x) * box.width;
  const dy = (gradient.end.y - gradient.start.y) * box.height;
  return normalizeDesignAngle((Math.atan2(dx, -dy) * 180) / Math.PI);
}

/** Stable visual ordering for edited stops, preserving the order of tied colours at a hard edge. */
export const orderDesignGradientStops = (stops: readonly DesignGradientStop[]) =>
  [...stops].sort((a, b) => a.at - b.at);

const stopList = (stops: readonly DesignGradientStop[]) =>
  stops.map((stop) => `${stop.color} ${round(stop.at)}%`).join(', ');
const pct = (fraction: number) => `${round(fraction * 100)}%`;

export function serializeDesignGradient(
  gradient: DesignGradient,
  box: DesignGradientBox,
): string {
  if (gradient.kind === 'radial') {
    const size = gradient.radius === null ? '' : ` ${round(gradient.radius)}px`;
    return `radial-gradient(${gradient.shape ?? 'circle'}${size} at ${pct(gradient.center.x)} ${pct(gradient.center.y)}, ${stopList(gradient.stops)})`;
  }
  if (gradient.kind === 'conic') {
    return `conic-gradient(from ${normalizeDesignAngle(gradient.angle)}deg at ${pct(gradient.center.x)} ${pct(gradient.center.y)}, ${stopList(gradient.stops)})`;
  }
  const angle = designGradientAngle(gradient, box);
  const line = cssLine(angle, box);
  const start = {
    x: gradient.start.x * box.width,
    y: gradient.start.y * box.height,
  };
  const end = { x: gradient.end.x * box.width, y: gradient.end.y * box.height };
  // Each stop sits at its point on the vector, measured along CSS's own line.
  const projected = gradient.stops.map((stop) => {
    const t = stop.at / 100;
    const point = {
      x: start.x + (end.x - start.x) * t,
      y: start.y + (end.y - start.y) * t,
    };
    const along =
      ((point.x - line.start.x) * line.dx +
        (point.y - line.start.y) * line.dy) /
      (line.length || 1);
    return { color: stop.color, at: along * 100 };
  });
  return `linear-gradient(${angle}deg, ${stopList(projected)})`;
}

/** A radial gradient's radius in box pixels: its own, or CSS's farthest-corner distance from the centre. */
export function designGradientRadius(gradient: Extract<DesignGradient, { kind: 'radial' }>, { width, height }: DesignGradientBox) {
  if (gradient.radius !== null) return gradient.radius;
  const x = gradient.center.x * width;
  const y = gradient.center.y * height;
  return gradient.shape === 'ellipse' ? Math.max(x, width - x) * Math.SQRT2
    : Math.hypot(Math.max(x, width - x), Math.max(y, height - y));
}

/** Where each handle is drawn, as fractions of the box. */
export function designGradientHandles(
  gradient: DesignGradient,
  box: DesignGradientBox,
): ReadonlyArray<
  Readonly<{ handle: DesignGradientHandle; at: DesignGradientPoint }>
> {
  if (gradient.kind === 'linear') {
    const along = (t: number) => ({
      x: gradient.start.x + (gradient.end.x - gradient.start.x) * t,
      y: gradient.start.y + (gradient.end.y - gradient.start.y) * t,
    });
    return [
      { handle: 'start', at: gradient.start },
      { handle: 'end', at: gradient.end },
      ...gradient.stops.map((stop, index) => ({
        handle: `stop:${index}` as const,
        at: along(stop.at / 100),
      })),
    ];
  }
  if (gradient.kind === 'radial') {
    return [
      { handle: 'center', at: gradient.center },
      {
        handle: 'radius',
        at: {
          x: gradient.center.x + designGradientRadius(gradient, box) / box.width,
          y: gradient.center.y,
        },
      },
    ];
  }
  const arm = Math.min(box.width, box.height) / 3;
  const radians = (gradient.angle * Math.PI) / 180;
  return [
    { handle: 'center', at: gradient.center },
    {
      handle: 'angle',
      at: {
        x: gradient.center.x + (Math.sin(radians) * arm) / box.width,
        y: gradient.center.y - (Math.cos(radians) * arm) / box.height,
      },
    },
  ];
}

/** Where `point` (fractions of the box) falls along a linear vector, as a stop position 0–100. */
export function designGradientPosition(
  gradient: Extract<DesignGradient, { kind: 'linear' }>,
  point: DesignGradientPoint,
  box: DesignGradientBox,
): number {
  const vx = (gradient.end.x - gradient.start.x) * box.width;
  const vy = (gradient.end.y - gradient.start.y) * box.height;
  const t =
    ((point.x - gradient.start.x) * box.width * vx +
      (point.y - gradient.start.y) * box.height * vy) /
    (vx * vx + vy * vy || 1);
  return round(clamp(t * 100, 0, 100));
}

/**
 * Inserts a stop at `at` (0–100), coloured as the gradient is drawn there: its neighbours mixed in CSS's own
 * `color-mix`, so tokens and Dark mode keep resolving. Returns the new stop's index.
 */
export function addDesignGradientStop(
  gradient: DesignGradient,
  at: number,
): Readonly<{ gradient: DesignGradient; index: number }> {
  const position = round(clamp(at, 0, 100));
  const index = gradient.stops.findIndex((stop) => stop.at > position);
  const after = index === -1 ? gradient.stops.length : index;
  const before = gradient.stops[after - 1];
  const next = gradient.stops[after];
  const color =
    !before || !next || before.color === next.color
      ? (before ?? next)!.color
      : `color-mix(in srgb, ${before.color}, ${next.color} ${round(((position - before.at) / (next.at - before.at || 1)) * 100)}%)`;
  const stops = [...gradient.stops];
  stops.splice(after, 0, { color, at: position });
  return { gradient: { ...gradient, stops }, index: after };
}

/** A linear gradient turned to `angle` along CSS's line, or a conic one starting there; radial has no angle. */
export function setDesignGradientAngle(
  gradient: DesignGradient,
  angle: number,
  box: DesignGradientBox,
): DesignGradient {
  const degrees = normalizeDesignAngle(angle);
  if (gradient.kind === 'conic') return { ...gradient, angle: degrees };
  if (gradient.kind === 'radial') return gradient;
  const line = cssLine(degrees, box);
  const at = (t: number) => ({
    x: round((line.start.x + line.dx * line.length * t) / box.width, 6),
    y: round((line.start.y + line.dy * line.length * t) / box.height, 6),
  });
  return { ...gradient, start: at(0), end: at(1) };
}

/** The same stops drawn as another kind: linear and conic share the angle, radial and conic the centre. */
export function setDesignGradientKind(
  gradient: DesignGradient,
  kind: DesignGradient['kind'],
  box: DesignGradientBox,
): DesignGradient {
  if (gradient.kind === kind) return gradient;
  const angle = gradient.kind === 'linear' ? designGradientAngle(gradient, box) : gradient.kind === 'conic' ? gradient.angle : 180;
  const center = gradient.kind === 'linear' ? { x: 0.5, y: 0.5 } : gradient.center;
  const { stops } = gradient;
  if (kind === 'radial') return { kind, center, radius: null, stops };
  if (kind === 'conic') return { kind, center, angle, stops };
  return setDesignGradientAngle({ kind, start: { x: 0, y: 0 }, end: { x: 0, y: 1 }, stops }, angle, box);
}

/** The Fill row's name for a gradient: kind and, where it has one, its angle. */
export function designGradientLabel(gradient: DesignGradient, box: DesignGradientBox): string {
  if (gradient.kind === 'radial') return 'Radial';
  const angle = gradient.kind === 'linear' ? designGradientAngle(gradient, box) : normalizeDesignAngle(gradient.angle);
  return `${gradient.kind === 'linear' ? 'Linear' : 'Conic'} · ${Math.round(angle) % 360}°`;
}

/** The gradient after dragging `handle` to `point` (fractions of the box). */
export function dragDesignGradient(
  gradient: DesignGradient,
  handle: DesignGradientHandle,
  point: DesignGradientPoint,
  box: DesignGradientBox,
): DesignGradient {
  if (handle === 'center' && gradient.kind !== 'linear')
    return { ...gradient, center: point };
  if (gradient.kind === 'linear') {
    if (handle === 'start') return { ...gradient, start: point };
    if (handle === 'end') return { ...gradient, end: point };
    const index = /^stop:(\d+)$/u.exec(handle)?.[1];
    if (index === undefined || !gradient.stops[Number(index)]) return gradient;
    const position = designGradientPosition(gradient, point, box);
    return {
      ...gradient,
      stops: gradient.stops.map((stop, at) =>
        at === Number(index) ? { ...stop, at: position } : stop,
      ),
    };
  }
  if (gradient.kind === 'radial' && handle === 'radius') {
    const { shape: _shape, ...circle } = gradient;
    return {
      ...circle,
      radius: round(
        Math.max(
          1,
          Math.hypot(
            (point.x - gradient.center.x) * box.width,
            (point.y - gradient.center.y) * box.height,
          ),
        ),
      ),
    };
  }
  if (gradient.kind === 'conic' && handle === 'angle') {
    const dx = (point.x - gradient.center.x) * box.width;
    const dy = (point.y - gradient.center.y) * box.height;
    return {
      ...gradient,
      angle: normalizeDesignAngle((Math.atan2(dx, -dy) * 180) / Math.PI),
    };
  }
  return gradient;
}
