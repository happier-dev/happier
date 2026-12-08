import { qrSvgShapesInBox } from '@/components/qr/qrSvgShapes';
import type { SupporterPassStyleId } from '@/sync/domains/settings/registry/local/supporterPassStyleSetting';
import { t } from '@/text';

import { formatMonthYear, formatSupporterNumber } from '../planSurfaceCopy';
import { PASS_ART_BOX, PASS_MARK_PATH, PASS_PALETTES, PASS_SMILE_PATH, type PassMaterial } from './passArt';
import { passArtSpec, type PassArtGradient, type PassArtLayer, type PassPaint } from './passArtStyles';
import { PASS_WORDMARK, passLink, passMetrics, type SupporterPassCard } from './passFace';
import type { SupporterPassIdentity } from './SupporterPass';

/**
 * The numbered pass as a standalone SVG document, for Save SVG and as the source of Save PNG.
 *
 * It draws the same art (`passArtSpec`), proportions and link (`passFace`) and QR geometry
 * (`qrSvgShapes`) as the live `SupporterPass`; only the text is placed by coordinates here, since an
 * SVG has no flexbox. The file carries no fonts: it names the app's faces first and falls back to
 * the system's, so it opens anywhere.
 */

export type PassSvgInput = Readonly<{
    card: SupporterPassCard;
    style: SupporterPassStyleId;
    material: PassMaterial;
    /** The edition's printed name, as on the live pass. */
    editionLabel: string;
    identity: SupporterPassIdentity;
    /** Width in SVG user units; the height follows the pass's aspect ratio. */
    width: number;
}>;

const SANS = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const MONO = "'IBM Plex Mono', 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace";
/** Average advance of a sans glyph per unit of font size, to keep a long name inside its column. */
const SANS_ADVANCE_EM = 0.56;

const r2 = (n: number) => Number(n.toFixed(2));

function escapeXml(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function attrs(values: Readonly<Record<string, string | number | undefined>>): string {
    return Object.entries(values)
        .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
        .map(([key, value]) => ` ${key}="${typeof value === 'number' ? r2(value) : escapeXml(value)}"`)
        .join('');
}

/** The baseline of text set in a line box of `lineHeight` starting at `top`, as React Native centres it. */
function baseline(top: number, lineHeight: number, size: number): number {
    return top + lineHeight / 2 + size * 0.35;
}

function gradientMarkup(gradient: PassArtGradient, prefix: string): string {
    const stops = gradient.stops
        .map(([offset, color, opacity]) => `<stop${attrs({ offset, 'stop-color': color, 'stop-opacity': opacity ?? 1 })}/>`)
        .join('');
    if (gradient.kind === 'linear') {
        return `<linearGradient${attrs({
            id: `${prefix}${gradient.id}`,
            gradientUnits: gradient.units === 'user' ? 'userSpaceOnUse' : 'objectBoundingBox',
            x1: gradient.x1, y1: gradient.y1, x2: gradient.x2, y2: gradient.y2,
        })}>${stops}</linearGradient>`;
    }
    return `<radialGradient${attrs({
        id: `${prefix}${gradient.id}`,
        gradientUnits: 'userSpaceOnUse',
        cx: gradient.cx, cy: gradient.cy, r: gradient.r,
        gradientTransform: gradient.scaleY === undefined ? undefined : `translate(0 ${gradient.cy}) scale(1 ${gradient.scaleY}) translate(0 ${-gradient.cy})`,
    })}>${stops}</radialGradient>`;
}

function layerMarkup(layer: PassArtLayer, prefix: string): string {
    const paint = (value: PassPaint | undefined) => (value === undefined ? undefined : typeof value === 'string' ? value : `url(#${prefix}${value.gradient})`);
    switch (layer.kind) {
        case 'fill':
            return `<rect${attrs({ width: PASS_ART_BOX.width, height: PASS_ART_BOX.height, fill: paint(layer.paint), opacity: layer.opacity })}/>`;
        case 'path':
            return `<path${attrs({ d: layer.d, fill: paint(layer.fill) ?? 'none', stroke: paint(layer.stroke), 'stroke-width': layer.strokeWidth, opacity: layer.opacity })}/>`;
        case 'circle':
            return `<circle${attrs({ cx: layer.cx, cy: layer.cy, r: layer.r, fill: paint(layer.fill) ?? 'none', stroke: paint(layer.stroke), 'stroke-width': layer.strokeWidth, opacity: layer.opacity })}/>`;
        case 'text':
            return `<text${attrs({
                x: layer.x, y: layer.y,
                'font-family': layer.font === 'mono' ? MONO : SANS,
                'font-weight': layer.font === 'mono' ? undefined : 600,
                'font-size': layer.size,
                'letter-spacing': layer.letterSpacing,
                'text-anchor': layer.anchor,
                fill: paint(layer.fill) ?? 'none',
                stroke: paint(layer.stroke),
                'stroke-width': layer.strokeWidth,
                opacity: layer.opacity,
            })}>${escapeXml(layer.text)}</text>`;
        case 'masked':
            return `<g${attrs({ mask: `url(#${prefix}mask-${layer.mask})` })}>${layer.layers.map((inner) => layerMarkup(inner, prefix)).join('')}</g>`;
    }
}

function artMarkup(input: PassSvgInput, width: number, height: number): string {
    const art = passArtSpec(input.style, input.material, input.identity.number);
    const prefix = 'pass-';
    const masks = art.layers.flatMap((layer) => (layer.kind === 'masked' ? [layer.mask] : []));
    const defs = art.gradients.map((gradient) => gradientMarkup(gradient, prefix)).join('')
        + masks.map((mask) => `<mask${attrs({ id: `${prefix}mask-${mask}`, maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: PASS_ART_BOX.width, height: PASS_ART_BOX.height })}>`
            + `<rect${attrs({ width: PASS_ART_BOX.width, height: PASS_ART_BOX.height, fill: `url(#${prefix}${mask})` })}/></mask>`).join('');
    return `<svg${attrs({ x: 0, y: 0, width, height, viewBox: `0 0 ${PASS_ART_BOX.width} ${PASS_ART_BOX.height}`, preserveAspectRatio: 'none' })}>`
        + `<defs>${defs}</defs>${art.layers.map((layer) => layerMarkup(layer, prefix)).join('')}</svg>`;
}

function clampToWidth(text: string, size: number, maxWidth: number): string {
    const maxChars = Math.max(1, Math.floor(maxWidth / (size * SANS_ADVANCE_EM)));
    const characters = [...text];
    return characters.length <= maxChars ? text : `${characters.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`;
}

/** The `<?xml?>`-free SVG document of a numbered pass. */
export function renderPassSvg(input: PassSvgInput): string {
    const { width } = input;
    const m = passMetrics(width);
    const height = m.height;
    const palette = PASS_PALETTES[input.material];
    const number = formatSupporterNumber(input.identity.number);
    const link = passLink(input.card, number);
    const fg = palette.foreground;
    const label = (x: number, y: number, text: string, anchor: 'start' | 'end', opacity: number) =>
        `<text${attrs({ x, y, 'font-family': MONO, 'font-size': m.label, 'letter-spacing': m.label * 0.12, 'text-anchor': anchor, fill: fg, opacity })}>${escapeXml(text.toLocaleUpperCase())}</text>`;
    const value = (x: number, y: number, text: string, anchor: 'start' | 'end') =>
        `<text${attrs({ x, y, 'font-family': SANS, 'font-weight': 600, 'font-size': m.field, 'text-anchor': anchor, fill: fg })}>${escapeXml(text)}</text>`;

    // Header: mark, wordmark, edition, centred on the mark's row.
    const headerMid = m.inset + m.mark / 2;
    const mark = `<g transform="translate(${r2(m.inset)} ${r2(m.inset)}) scale(${r2(m.mark / 100)})">`
        + `<path${attrs({ d: PASS_MARK_PATH, fill: fg })}/>`
        + `<path${attrs({ d: PASS_SMILE_PATH, fill: 'none', stroke: palette.markCutout, 'stroke-width': 7.5, 'stroke-linecap': 'round' })}/></g>`;
    const wordmark = `<text${attrs({
        x: m.inset + m.mark + m.headerGap, y: headerMid + m.wordmark * 0.35,
        'font-family': SANS, 'font-weight': 600, 'font-size': m.wordmark, 'letter-spacing': -m.wordmark * 0.02, fill: fg,
    })}>${PASS_WORDMARK}</text>`;
    const edition = label(width - m.inset, headerMid + m.label * 0.35, input.editionLabel, 'end', 0.7);

    // The number block.
    const numberTop = m.inset + m.mark + m.rowGap;
    const numberLabel = label(m.inset, baseline(numberTop, m.label * 1.2, m.label), t(input.card === 'contributor' ? 'planSurface.passContributorNo' : 'planSurface.passSupporterNo'), 'start', 0.55);
    const digitsTop = numberTop + m.label * 1.2 + m.numberGap;
    const digits = `<text${attrs({
        x: m.inset, y: baseline(digitsTop, m.number, m.number),
        'font-family': SANS, 'font-size': m.number, 'letter-spacing': -m.number * 0.035, fill: fg,
        style: 'font-variant-numeric: tabular-nums',
    })}>${number}</text>`;

    // Name on the left, since on the right.
    const fieldsTop = digitsTop + m.number + m.rowGap;
    const fieldValueTop = fieldsTop + m.label * 1.2 + m.fieldGap;
    const since = input.identity.sinceMs ? formatMonthYear(input.identity.sinceMs) : t('planSurface.passToday');
    const nameRoom = width - m.inset * 2 - width * 0.06 - since.length * m.field * SANS_ADVANCE_EM;
    const name = clampToWidth(input.identity.name ?? t('planSurface.passYou'), m.field, nameRoom);
    const fields = label(m.inset, baseline(fieldsTop, m.label * 1.2, m.label), t('planSurface.passName'), 'start', 0.55)
        + value(m.inset, baseline(fieldValueTop, m.field * 1.25, m.field), name, 'start')
        + label(width - m.inset, baseline(fieldsTop, m.label * 1.2, m.label), t('planSurface.passSince'), 'end', 0.55)
        + value(width - m.inset, baseline(fieldValueTop, m.field * 1.25, m.field), since, 'end');

    // The code and its address, resting on the bottom inset.
    const urlLineHeight = m.url * 1.21;
    const urlTop = height - m.inset - urlLineHeight;
    const qrTop = urlTop - m.qrGap - m.qr;
    const qrLeft = (width - m.qr) / 2;
    const qr = qrSvgShapesInBox(link.url, m.qr - m.qrPad * 2);
    const qrMarkup = `<rect${attrs({ x: qrLeft, y: qrTop, width: m.qr, height: m.qr, rx: m.qrPad, fill: palette.qrBackground })}/>`
        + `<g transform="translate(${r2(qrLeft + m.qrPad)} ${r2(qrTop + m.qrPad)})">`
        + qr.map((shape) => (shape.kind === 'path'
            ? `<path${attrs({ d: shape.d, fill: palette.qrForeground, 'fill-rule': shape.evenOdd ? 'evenodd' : undefined })}/>`
            : `<rect${attrs({ x: shape.x, y: shape.y, width: shape.width, height: shape.height, rx: shape.radius, fill: palette.qrForeground })}/>`)).join('')
        + '</g>';
    const url = `<text${attrs({ x: width / 2, y: baseline(urlTop, urlLineHeight, m.url), 'font-family': MONO, 'font-size': m.url, 'text-anchor': 'middle', fill: fg, opacity: 0.55 })}>${escapeXml(link.label)}</text>`;

    return `<svg xmlns="http://www.w3.org/2000/svg"${attrs({ width, height, viewBox: `0 0 ${r2(width)} ${r2(height)}` })}>`
        + `<defs><clipPath id="pass-frame"><rect${attrs({ width, height, rx: m.radius })}/></clipPath></defs>`
        + `<g clip-path="url(#pass-frame)">${artMarkup(input, width, height)}${mark}${wordmark}${edition}${numberLabel}${digits}${fields}${qrMarkup}${url}</g>`
        + `<rect${attrs({ x: 0.5, y: 0.5, width: width - 1, height: height - 1, rx: m.radius - 0.5, fill: 'none', stroke: palette.edge })}/>`
        + '</svg>';
}
