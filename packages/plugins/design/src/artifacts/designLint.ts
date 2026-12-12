import { compositeThemeColor, parseThemeColorValue, themeContrastRatio } from '@happier-dev/plugin-sdk/ui';
import type { RenderGeometryObservationV1 } from '@happier-dev/plugin-sdk/ui/client';
import { z } from 'zod/v4';
import { designViewports } from '../ui/editor/designWorkProjection.js';
import { inlineDesignCascade } from './designCode.js';
import { designPresetSafeZone } from './designFramePresets.js';
import type { DesignLayerTreeV1 } from './designMarkup.js';
import { describeDesignParameterBindingMismatch, inspectDesignParameterBindings } from './designParameters.js';
import type { DesignWorkV1 } from './designWorkV1.js';

const issue = z.strictObject({
    code: z.enum(['font_size_too_small', 'low_contrast', 'contrast_not_checked', 'safe_zone_overflow', 'outside_frame',
        'missing_alt', 'low_resolution_image', 'invalid_parameter_binding']),
    severity: z.enum(['error', 'warning']),
    frameId: z.string(),
    nodeId: z.string(),
    message: z.string(),
});
export const DesignLintResultV1Schema = z.object({
    issues: z.array(issue),
    summary: z.strictObject({ errors: z.number().int().nonnegative(), warnings: z.number().int().nonnegative() }),
});
export type DesignLintIssueV1 = z.output<typeof issue>;

type Size = Readonly<{ width: number; height: number }>;
type Viewport = Size & Readonly<{ id: string }>;
type Options = Readonly<{ frameId?: string; platform?: string; scale?: number; assetDimensions?: Readonly<Record<string, Size>> }>;
type Styles = Readonly<Record<string, string>>;
type Color = NonNullable<ReturnType<typeof parseThemeColorValue>>;
type Paint = { color?: string; size?: number; weight?: string; background?: Color['rgb'] };
type Axis = { start?: number; end?: number };
type Bounds = { x: Axis; y: Axis };
type Report = (code: DesignLintIssueV1['code'], severity: DesignLintIssueV1['severity'], message: string) => void;

function pixels(value?: string, basis?: number): number | undefined {
    const match = /^([+-]?(?:\d*\.\d+|\d+\.?\d*))(px|%)?$/iu.exec(value?.trim() ?? '');
    if (!match) return undefined;
    const number = Number(match[1]);
    if (match[2] === '%') return basis === undefined ? undefined : number * basis / 100;
    return match[2] || number === 0 ? number : undefined;
}

const clampChannel = (value: number) => Math.min(1, Math.max(0, value));

function solid(value: string): Color | null {
    const css = value.trim().toLowerCase();
    const known = parseThemeColorValue(css);
    if (known) return known;
    const fn = /^(rgba?|hsla?)\(([^()]*)\)$/u.exec(css);
    if (!fn) return null;
    const [a, b, c, opacity, extra] = fn[2]!.trim().split(/\s*[,/]\s*|\s+/u);
    const number = /^[+-]?(?:\d*\.\d+|\d+\.?\d*)$/u;
    const percentage = (part: string) => part.endsWith('%') && number.test(part.slice(0, -1));
    const component = (part: string, maximum: number) => percentage(part) ? Number(part.slice(0, -1)) / 100
        : number.test(part) ? Number(part) / maximum : NaN;
    if (!a || !b || !c || extra !== undefined) return null;
    const alpha = opacity === undefined ? 1 : component(opacity, 1);
    if (!Number.isFinite(alpha)) return null;
    if (fn[1]!.startsWith('rgb')) {
        const channels = [component(a, 255), component(b, 255), component(c, 255)] as const;
        if (channels.some(channel => !Number.isFinite(channel))) return null;
        return { rgb: [clampChannel(channels[0]), clampChannel(channels[1]), clampChannel(channels[2])], alpha: clampChannel(alpha) };
    }
    const huePart = /^([+-]?(?:\d*\.\d+|\d+\.?\d*))(deg|grad|rad|turn)?$/u.exec(a);
    if (!huePart || !percentage(b) || !percentage(c)) return null;
    const degrees = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 } as const;
    const unit = (huePart[2] ?? 'deg') as keyof typeof degrees;
    const hue = ((Number(huePart[1]) * degrees[unit] / 30) % 12 + 12) % 12;
    const saturation = clampChannel(component(b, 1));
    const lightness = clampChannel(component(c, 1));
    const chroma = saturation * Math.min(lightness, 1 - lightness);
    const channel = (offset: number) => {
        const k = (offset + hue) % 12;
        return lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    };
    return { rgb: [channel(0), channel(8), channel(4)], alpha: clampChannel(alpha) };
}

function paintOf(styles: Styles, parent: Paint, defaultWeight?: string): Paint {
    const backgroundValue = styles['background-color'] ?? styles.background;
    let background = parent.background;
    if (styles['background-image'] && styles['background-image'] !== 'none') background = undefined;
    else if (backgroundValue !== undefined && backgroundValue !== 'none') {
        const paint = solid(backgroundValue);
        if (!paint) background = undefined;
        else if (paint.alpha === 1) background = paint.rgb;
        else if (background) background = compositeThemeColor(paint, background);
    }
    const fontSize = styles['font-size'];
    return {
        background,
        color: styles.color === 'inherit' || styles.color === 'currentColor' ? parent.color : styles.color ?? parent.color,
        size: fontSize === undefined || fontSize === 'inherit' ? parent.size : pixels(fontSize, parent.size),
        weight: styles['font-weight'] ?? defaultWeight ?? parent.weight,
    };
}

function absoluteAxis(parent: Axis, leading?: string, trailing?: string, dimension?: string): Axis {
    if (parent.start === undefined || parent.end === undefined) return {};
    const basis = parent.end - parent.start;
    const before = pixels(leading, basis);
    const after = pixels(trailing, basis);
    const size = pixels(dimension, basis);
    const start = before === undefined ? undefined : parent.start + before;
    const end = after === undefined ? undefined : parent.end - after;
    if (start !== undefined) return { start, end: size === undefined ? end : start + size };
    return { start: end === undefined || size === undefined ? undefined : end - size, end };
}

function isOutside(axis: Axis, min: number, max: number) {
    return [axis.start, axis.end].some(value => value !== undefined && (value < min || value > max));
}

function reportBounds(report: Report, box: Bounds, viewport: Size, safeZone: ReturnType<typeof designPresetSafeZone>) {
    if (isOutside(box.x, 0, viewport.width) || isOutside(box.y, 0, viewport.height)) {
        report('outside_frame', 'error', 'Layer extends outside the viewport.');
    }
    if (safeZone && (
        isOutside(box.y, safeZone.topPct ? viewport.height * safeZone.topPct / 100 : -Infinity,
            safeZone.bottomPct ? viewport.height * (1 - safeZone.bottomPct / 100) : Infinity)
        || isOutside(box.x, safeZone.leftPct ? viewport.width * safeZone.leftPct / 100 : -Infinity,
            safeZone.rightPct ? viewport.width * (1 - safeZone.rightPct / 100) : Infinity)
    )) {
        report('safe_zone_overflow', 'warning', 'Layer extends into the preset safe-zone margins.');
    }
}

function reportText(report: Report, paint: Paint, minimum: number, observed: boolean) {
    if (paint.size !== undefined && paint.size < minimum) {
        report('font_size_too_small', 'warning', `Text is smaller than ${minimum}px for this viewport.`);
    }
    const foreground = paint.color === undefined ? null : solid(paint.color);
    if (!foreground || !paint.background) {
        if (observed) report('contrast_not_checked', 'warning', 'The text backdrop could not be measured.');
        return;
    }
    const bold = paint.weight === 'bold' || Number(paint.weight) >= 700;
    const threshold = paint.size !== undefined && paint.size >= (bold ? 19 : 24) ? 3 : 4.5;
    const ratio = themeContrastRatio(compositeThemeColor(foreground, paint.background), paint.background);
    if (ratio < threshold) report('low_contrast', 'error', `Text contrast is below the WCAG AA minimum of ${threshold}:1.`);
}

function reportImage(report: Report, hasAlt: boolean, native?: Size, drawn?: Size, scale = 1) {
    if (!hasAlt) report('missing_alt', 'error', 'Image needs non-empty alternative text.');
    if (native && drawn && (drawn.width * scale > native.width * 1.5 || drawn.height * scale > native.height * 1.5)) {
        report('low_resolution_image', 'warning', 'Image is rendered above 1.5× its native dimensions at this scale.');
    }
}

function lintResult() {
    const issues: DesignLintIssueV1[] = [];
    const summary = { errors: 0, warnings: 0 };
    const reporter = (frameId: string, nodeId: string): Report => (code, severity, message) => {
        issues.push({ code, severity, frameId, nodeId, message });
        summary[severity === 'error' ? 'errors' : 'warnings']++;
    };
    return { issues, summary, reporter };
}

function viewportRules(viewport: Viewport, platform?: string) {
    const preset = platform ?? viewport.id;
    const social = platform === 'social' || preset.startsWith('social-');
    return {
        safeZone: social ? designPresetSafeZone(preset) : undefined,
        minimum: social && viewport.width >= 1080 ? 14 : 11,
    };
}

function reportParameterBindings(reporter: ReturnType<typeof lintResult>['reporter'], frameId: string,
    mismatches: ReturnType<typeof inspectDesignParameterBindings>) {
    for (const { nodeId, key, expected } of mismatches) {
        reporter(frameId, nodeId)('invalid_parameter_binding', 'warning',
            `Design parameter "${key}": ${describeDesignParameterBindingMismatch(expected)}`);
    }
}

export function lintDesignGeometry(frameId: string, viewport: Viewport, observation: RenderGeometryObservationV1) {
    const { issues, summary, reporter } = lintResult();
    reportParameterBindings(reporter, frameId, observation.parameterBindings ?? []);
    const { safeZone, minimum } = viewportRules(viewport);
    for (const { nodeId, bounds, text, image, missingAlt } of observation.nodes) {
        const report = reporter(frameId, nodeId);
        reportBounds(report, {
            x: { start: bounds.x, end: bounds.x + bounds.width },
            y: { start: bounds.y, end: bounds.y + bounds.height },
        }, viewport, safeZone);
        if (text) {
            const background = text.backgrounds.reduce<Paint['background']>((behind, value) => {
                const color = solid(value);
                if (!color) return undefined;
                if (color.alpha === 1) return color.rgb;
                if (color.alpha === 0) return behind;
                return behind ? compositeThemeColor(color, behind) : undefined;
            }, undefined);
            reportText(report, { color: text.color, size: text.fontSize, weight: text.fontWeight, background }, minimum, true);
        }
        if (image || missingAlt) reportImage(report, image?.hasAlt ?? false, image, bounds);
    }
    return { issues, summary };
}

export function lintDesignWork(work: DesignWorkV1, options: Options = {}) {
    const { issues, summary, reporter } = lintResult();
    const viewports = designViewports(work);
    const scale = options.scale && Number.isFinite(options.scale) && options.scale > 0 ? options.scale : 1;
    for (const [frameId, frame] of Object.entries(work.frames)) {
        if (options.frameId !== undefined && frameId !== options.frameId) continue;
        reportParameterBindings(reporter, frameId, inspectDesignParameterBindings(work, frame));
        const viewport = viewports.find(view => view.id === (frame.viewportId ?? options.platform)) ?? viewports[0];
        if (!viewport) continue;
        const { safeZone, minimum } = viewportRules(viewport, options.platform);
        const window = { x: { start: 0, end: viewport.width }, y: { start: 0, end: viewport.height } };
        const framePaint = paintOf(frame.styles, {});
        const cascade = inlineDesignCascade(frame);
        const tree: DesignLayerTreeV1 = frame.layerTree;
        const pending: { id: string; parent: Paint; containingBlock?: Bounds }[] = [...tree.roots].reverse()
            .map(id => ({ id, parent: framePaint, containingBlock: window }));
        while (pending.length) {
            const { id, parent, containingBlock } = pending.pop()!;
            const layer = tree.nodes[id]!;
            if (layer.kind !== 'element') continue;
            const styles = cascade.get(id) ?? layer.styles;
            if (styles.display === 'none') continue;
            const report = reporter(frameId, id);
            const paint = paintOf(styles, parent, layer.tag === 'b' || layer.tag === 'strong' ? 'bold' : undefined);
            if (layer.children.some(child => {
                const node = tree.nodes[child]!;
                return node.kind === 'text' && Boolean(node.text.trim());
            })) {
                reportText(report, paint, minimum, false);
            }

            const absolute = styles.position === 'absolute' || styles.position === 'fixed';
            const reference = styles.position === 'fixed' ? window : containingBlock;
            const box = absolute && reference ? {
                x: absoluteAxis(reference.x, styles.left, styles.right, styles.width),
                y: absoluteAxis(reference.y, styles.top, styles.bottom, styles.height),
            } : undefined;
            if (box) reportBounds(report, box, viewport, safeZone);

            if (layer.tag === 'img') {
                const native = layer.assetId ? options.assetDimensions?.[layer.assetId] : undefined;
                const drawnWidth = pixels(styles.width, reference?.x.end !== undefined && reference.x.start !== undefined && absolute
                    ? reference.x.end - reference.x.start : undefined) ?? Number(layer.attributes.width);
                const drawnHeight = pixels(styles.height, reference?.y.end !== undefined && reference.y.start !== undefined && absolute
                    ? reference.y.end - reference.y.start : undefined) ?? Number(layer.attributes.height);
                reportImage(report, Boolean(layer.attributes.alt?.trim()), native && native.width > 0 && native.height > 0 ? native : undefined,
                    { width: drawnWidth, height: drawnHeight }, scale);
            }
            const establishesContainingBlock = styles.position !== undefined && styles.position !== 'static' || Boolean(styles.transform);
            const nextBlock = establishesContainingBlock ? box : containingBlock;
            for (let index = layer.children.length - 1; index >= 0; index--) {
                pending.push({ id: layer.children[index]!, parent: paint, containingBlock: nextBlock });
            }
        }
    }
    return { issues, summary };
}
