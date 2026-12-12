import { compositeThemeColor, parseThemeColorValue, themeContrastRatio } from '@happier-dev/plugin-sdk/ui';
import type { RenderGeometryObservationV1 } from '@happier-dev/plugin-sdk/ui/client';
import { z } from 'zod/v4';
import type { DesignRasterScale } from './designExport.js';
import { designPresetSafeZone } from './designFramePresets.js';
import { describeDesignParameterBindingMismatch } from './designParameters.js';

const issue = z.strictObject({
    code: z.enum(['font_size_too_small', 'low_contrast', 'contrast_not_checked', 'safe_zone_overflow', 'outside_frame',
        'missing_alt', 'low_resolution_image', 'invalid_parameter_binding']),
    severity: z.enum(['error', 'warning']),
    frameId: z.string(),
    nodeId: z.string(),
    message: z.string(),
});
const checkState = z.enum(['passed', 'issues', 'not_checked']);
const checks = z.strictObject({
    contrast: checkState,
    safeZone: checkState,
    imageResolution: checkState,
    altText: checkState,
});
export type DesignLintChecksV1 = z.output<typeof checks>;

export const DesignLintResultV1Schema = z.object({
    // Earlier render workers returned issues and counts only.
    checks: checks.optional(),
    issues: z.array(issue),
    summary: z.strictObject({ errors: z.number().int().nonnegative(), warnings: z.number().int().nonnegative() }),
});
export type DesignLintIssueV1 = z.output<typeof issue>;

type Size = Readonly<{ width: number; height: number }>;
type Viewport = Size & Readonly<{ id: string }>;
type Color = NonNullable<ReturnType<typeof parseThemeColorValue>>;
type Paint = { color?: string; size?: number; weight?: string; background?: Color['rgb'] };
type Axis = { start?: number; end?: number };
type Bounds = { x: Axis; y: Axis };
type Report = (code: DesignLintIssueV1['code'], severity: DesignLintIssueV1['severity'], message: string) => void;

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

function reportText(report: Report, paint: Paint, minimum: number) {
    if (paint.size !== undefined && paint.size < minimum) {
        report('font_size_too_small', 'warning', `Text is smaller than ${minimum}px for this viewport.`);
    }
    const foreground = paint.color === undefined ? null : solid(paint.color);
    if (!foreground || !paint.background) {
        report('contrast_not_checked', 'warning', 'The text backdrop could not be measured.');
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

function viewportRules(viewport: Viewport) {
    const preset = viewport.id;
    const social = preset.startsWith('social-');
    return {
        safeZone: social ? designPresetSafeZone(preset) : undefined,
        minimum: social && viewport.width >= 1080 ? 14 : 11,
    };
}

function reportParameterBindings(reporter: ReturnType<typeof lintResult>['reporter'], frameId: string,
    mismatches: NonNullable<RenderGeometryObservationV1['parameterBindings']>) {
    for (const { nodeId, key, expected } of mismatches) {
        reporter(frameId, nodeId)('invalid_parameter_binding', 'warning',
            `Design parameter "${key}": ${describeDesignParameterBindingMismatch(expected)}`);
    }
}

export function lintDesignGeometry(frameId: string, viewport: Viewport, observation: RenderGeometryObservationV1, scale: DesignRasterScale = 1) {
    const { issues, summary, reporter } = lintResult();
    reportParameterBindings(reporter, frameId, observation.parameterBindings ?? []);
    const { safeZone, minimum } = viewportRules(viewport);
    let observedText = false;
    let observedImage = false;
    let imageWithoutDimensions = false;
    for (const { nodeId, bounds, text, image, missingAlt } of observation.nodes) {
        const report = reporter(frameId, nodeId);
        reportBounds(report, {
            x: { start: bounds.x, end: bounds.x + bounds.width },
            y: { start: bounds.y, end: bounds.y + bounds.height },
        }, viewport, safeZone);
        if (text) {
            observedText = true;
            const background = text.backgrounds.reduce<Paint['background']>((behind, value) => {
                const color = solid(value);
                if (!color) return undefined;
                if (color.alpha === 1) return color.rgb;
                if (color.alpha === 0) return behind;
                return behind ? compositeThemeColor(color, behind) : undefined;
            }, undefined);
            reportText(report, { color: text.color, size: text.fontSize, weight: text.fontWeight, background }, minimum);
        }
        if (image || missingAlt) {
            observedImage ||= Boolean(image);
            imageWithoutDimensions ||= !image;
            reportImage(report, image?.hasAlt ?? false, image, bounds, scale);
        }
    }
    const codes = new Set(issues.map(issue => issue.code));
    const state = (code: DesignLintIssueV1['code'], measured: boolean) => codes.has(code)
        ? 'issues' : measured ? 'passed' : 'not_checked';
    return { issues, summary, checks: {
        contrast: state('low_contrast', observedText && !codes.has('contrast_not_checked')),
        safeZone: state('safe_zone_overflow', safeZone !== undefined && observation.nodes.length > 0),
        imageResolution: state('low_resolution_image', observedImage && !imageWithoutDimensions),
        altText: state('missing_alt', observedImage),
    } satisfies DesignLintChecksV1 };
}
