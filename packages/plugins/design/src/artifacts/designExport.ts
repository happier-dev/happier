import valueParser from 'postcss-value-parser';
import { DESIGN_FRAME_ATTRIBUTE, DESIGN_FRAME_BOX_SIZING_CSS } from '../render/designFrameSizing.js';
import { designMediaCreditParts, readDesignUnsplashPhoto } from './designUnsplashPhoto.js';
import {
    designStylesheetLayerIdAttribute, escapeDesignXmlText, generateDesignCode, projectDesignFrameReferences, serializeDesignAttributes, serializeDesignFontFaces,
    serializeDesignInlineStyles, serializeDesignMarkup, serializeDesignStyleBlock,
} from './designCode.js';
import { designSvgPresentationAttributes, parseDesignStylesheet, type DesignStylesV1 } from './designMarkup.js';
import type { DesignPackageAssetV1, DesignPackageFontFaceV1 } from './designPackageV1.js';
import {
    projectDesignMarkdown, projectDesignTokenModeSelector, projectDesignTokensCss,
    type DesignSystemV1, type DesignTokenModeV1,
} from './designSystemV1.js';
import type { DesignFrameV1, DesignWorkV1 } from './designWorkV1.js';

export const DESIGN_RASTER_SCALES = [1, 2, 3] as const;
export type DesignRasterScale = typeof DESIGN_RASTER_SCALES[number];

export const DESIGN_CODE_EXPORT_FORMATS = ['react-tailwind', 'react-inline', 'html-css', 'vue', 'svelte', 'svg'] as const;
export const DESIGN_TOKEN_EXPORT_FORMATS = ['css-tokens', 'tailwind-config', 'design-md', 'tokens-json'] as const;
export type DesignCodeExportFormat = typeof DESIGN_CODE_EXPORT_FORMATS[number];
export type DesignTokenExportFormat = typeof DESIGN_TOKEN_EXPORT_FORMATS[number];
type ExportInfo = Readonly<{ filename: string; mimeType: string }>;
const codeInfo = {
    'react-tailwind': { filename: 'DesignFrame.tsx', mimeType: 'text/plain' },
    'react-inline': { filename: 'DesignFrame.tsx', mimeType: 'text/plain' },
    'html-css': { filename: 'design.html', mimeType: 'text/html' },
    vue: { filename: 'DesignFrame.vue', mimeType: 'text/plain' },
    svelte: { filename: 'DesignFrame.svelte', mimeType: 'text/plain' },
    svg: { filename: 'design.svg', mimeType: 'image/svg+xml' },
} satisfies Record<DesignCodeExportFormat, ExportInfo>;
const tokenInfo = {
    'css-tokens': { filename: 'tokens.css', mimeType: 'text/css' },
    'tailwind-config': { filename: 'tailwind.config.cjs', mimeType: 'text/javascript' },
    'design-md': { filename: 'DESIGN.md', mimeType: 'text/markdown' },
    'tokens-json': { filename: 'design.tokens.json', mimeType: 'application/json' },
} satisfies Record<DesignTokenExportFormat, ExportInfo>;
const formatLabels = {
    'react-tailwind': 'React + Tailwind', 'react-inline': 'React inline styles', 'html-css': 'HTML + CSS', vue: 'Vue',
    svelte: 'Svelte', svg: 'SVG', 'css-tokens': 'CSS variables', 'tailwind-config': 'Tailwind config',
    'design-md': 'DESIGN.md', 'tokens-json': 'Token JSON',
} satisfies Record<DesignCodeExportFormat | DesignTokenExportFormat, string>;

function isDesignCodeExportFormat(format: DesignCodeExportFormat | DesignTokenExportFormat): format is DesignCodeExportFormat {
    return format in codeInfo;
}

/** The name a person reads for an export format, the file and type it is saved as, and whether it reads the Work's tokens. */
export function designExportFormatFacts(format: DesignCodeExportFormat | DesignTokenExportFormat) {
    const code = isDesignCodeExportFormat(format);
    const { filename, mimeType } = code ? codeInfo[format] : tokenInfo[format];
    return { label: formatLabels[format], filename, mimeType, tokens: !code };
}

type FrameExport = Readonly<{
    frame: DesignFrameV1;
    viewport: Readonly<{ width: number; height: number }>;
    tokens: DesignStylesV1;
    assets?: ReadonlyMap<string, DesignPackageAssetV1>;
    fontFaces?: readonly DesignPackageFontFaceV1[];
}>;

function visitTokenReferences(css: string, visit: (name: string) => void): void {
    if (!/var\(/iu.test(css)) return;
    valueParser(css).walk(node => {
        if (node.type !== 'function' || node.value.toLowerCase() !== 'var') return;
        const name = node.nodes.find(part => part.type !== 'space' && part.type !== 'comment');
        if (name?.type === 'word' && name.value.startsWith('--')) visit(name.value);
    });
}

/** Internal scene projection also retains token references needed when copying parameter declarations. */
export function projectDesignFrameHandoff(work: DesignWorkV1, frame: DesignFrameV1) {
    const referenced = new Set<string>();
    const assetIds = new Set<string>();
    const track = (name: string) => { referenced.add(name); };
    const scanStyles = (styles: DesignStylesV1) => {
        for (const value of Object.values(styles)) visitTokenReferences(value, track);
    };
    scanStyles(frame.styles);
    if (/var\(/iu.test(frame.stylesheet)) {
        parseDesignStylesheet(frame.stylesheet)?.walkDecls(declaration => {
            visitTokenReferences(declaration.value, track);
        });
    }
    for (const layer of Object.values(frame.layerTree.nodes)) {
        if (layer.kind !== 'element') continue;
        scanStyles(layer.styles);
        if (layer.namespace === 'svg') {
            for (const name of designSvgPresentationAttributes) {
                const value = layer.attributes[name];
                if (value !== undefined) visitTokenReferences(value, track);
            }
        }
        if (layer.assetId !== undefined) assetIds.add(layer.assetId);
    }
    const tokenNames = new Set(referenced);
    const tokens = work.themeModes.map(mode => {
        const names = new Set(referenced);
        const scoped: DesignStylesV1 = {};
        // Iterating the Set also visits aliases discovered in this mode, once per name even for cycles.
        for (const name of names) {
            if (!Object.hasOwn(mode.tokens, name)) continue;
            const value = mode.tokens[name]!;
            scoped[name] = value;
            visitTokenReferences(value, dependency => { names.add(dependency); tokenNames.add(dependency); });
        }
        return { ...mode, tokens: scoped };
    });
    const viewport = work.viewports.find(item => item.id === frame.viewportId);
    return { bundle: { frame, tokens, assetIds: [...assetIds], ...(viewport === undefined ? {} : { viewport }) }, tokenNames: [...tokenNames] };
}

/** Project the exact scene being sent, keeping asset IDs local to its pinned Work. */
export function buildDesignHandoffBundle(work: DesignWorkV1, frame: DesignFrameV1) {
    return projectDesignFrameHandoff(work, frame).bundle;
}

export function serializeDesignSvgDocument(input: FrameExport, css: string, style: string, htmlContainerStyle?: string): string {
    const { frame, viewport: { width, height } } = input;
    const textRoot = frame.layerTree.roots.some(id => frame.layerTree.nodes[id]?.kind === 'text');
    const hasHtml = textRoot || Object.values(frame.layerTree.nodes).some(layer => layer.kind === 'element' && (layer.namespace === 'html' || designMediaCreditParts(layer, readDesignUnsplashPhoto(layer)).length > 0));
    const rootsInHtml = hasHtml || htmlContainerStyle !== undefined;
    const layers = serializeDesignMarkup(frame.layerTree, {
        syntax: 'xml',
        rootsInHtml,
        layerIdAttribute: designStylesheetLayerIdAttribute(frame.stylesheet),
        ...(input.assets === undefined ? {} : { assets: input.assets }),
    });
    const styleTag = css ? `<style>${escapeDesignXmlText(css)}</style>` : '';
    const attributes = serializeDesignAttributes({ [DESIGN_FRAME_ATTRIBUTE]: '', style }, escapeDesignXmlText);
    const html = htmlContainerStyle === undefined
        ? `<div xmlns="http://www.w3.org/1999/xhtml"${attributes}>${layers}</div>`
        : `<div xmlns="http://www.w3.org/1999/xhtml"${serializeDesignAttributes({ style: htmlContainerStyle }, escapeDesignXmlText)}><div${attributes}>${layers}</div></div>`;
    const scene = rootsInHtml
        ? `<foreignObject width="${width}" height="${height}">${html}</foreignObject>`
        : `<g${attributes}>${layers}</g>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${styleTag}${scene}</svg>\n`;
}

export function exportDesignCode(format: DesignCodeExportFormat, input: FrameExport & Readonly<{ nodeId?: string }>) {
    const referenceScope = globalThis.crypto.randomUUID();
    if (format === 'react-inline' || format === 'react-tailwind') {
        return { format, ...codeInfo[format], code: generateDesignCode(input.frame, format, input.tokens, { ...input, referenceScope }) };
    }
    const { viewport, tokens } = input;
    const frame = projectDesignFrameReferences(input.frame, referenceScope, input.nodeId);
    const css = DESIGN_FRAME_BOX_SIZING_CSS + serializeDesignFontFaces(input) + frame.stylesheet;
    const style = serializeDesignInlineStyles({
        width: `${viewport.width}px`, height: `${viewport.height}px`, position: 'relative', 'container-type': 'size',
        ...tokens, ...frame.styles,
    });
    if (format === 'svg') return { format, ...codeInfo[format], code: serializeDesignSvgDocument({ ...input, frame }, css, style) };

    const layers = serializeDesignMarkup(frame.layerTree, {
        layerIdAttribute: designStylesheetLayerIdAttribute(frame.stylesheet),
        ...(format === 'html-css' ? {} : { syntax: 'template' }),
        ...(input.assets === undefined ? {} : { assets: input.assets }),
    });
    const component = `<div${format === 'vue' ? ' v-pre' : ''}${serializeDesignAttributes({ [DESIGN_FRAME_ATTRIBUTE]: '', style })}>${layers}</div>`;
    const styleTag = css ? `<style>${serializeDesignStyleBlock(css)}</style>\n` : '';
    const code = format === 'html-css'
        ? `<!doctype html>\n<html><head><meta charset="utf-8">${styleTag}</head><body style="margin:0">${component}</body></html>\n`
        : format === 'vue' ? `<template>\n  ${component}\n</template>\n${styleTag}`
            : `${component}\n${styleTag}`;
    return { format, ...codeInfo[format], code };
}

type NumericToken = Readonly<{ $type: 'number'; $value: number }>;
type DimensionToken = Readonly<{ $type: 'dimension'; $value: { value: number; unit: 'px' | 'rem' } }>;
type DurationToken = Readonly<{ $type: 'duration'; $value: { value: number; unit: 'ms' | 's' } }>;
type ColorToken = Readonly<{ $type: 'color'; $value: { colorSpace: 'srgb' | 'oklch'; components: [number, number, number]; alpha?: number } }>;
type InteroperableToken = NumericToken | DimensionToken | DurationToken | ColorToken;

const cssNumber = '[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:e[+-]?\\d+)?';
const numericPattern = new RegExp(`^(${cssNumber})(px|rem|ms|s)?$`, 'iu');
const colorPart = `(${cssNumber})(%)?`;
const oklchPattern = new RegExp(
    `^oklch\\(\\s*${colorPart}\\s+${colorPart}\\s+(${cssNumber})(?:deg)?(?:\\s*\\/\\s*${colorPart})?\\s*\\)$`, 'iu',
);

function tokenToDtcg(css: string): InteroperableToken | undefined {
    const source = css.trim();
    const hex = /^#([\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})$/iu.exec(source)?.[1];
    if (hex) {
        const digits = hex.length < 5 ? hex.replace(/./gu, digit => digit.repeat(2)) : hex;
        const channel = (offset: number) => Number.parseInt(digits.slice(offset, offset + 2), 16) / 255;
        return { $type: 'color', $value: { colorSpace: 'srgb', components: [channel(0), channel(2), channel(4)],
            ...(digits.length === 8 ? { alpha: channel(6) } : {}) } };
    }
    const oklch = oklchPattern.exec(source);
    if (oklch) {
        const [, lightnessValue, lightnessPercent, chromaValue, chromaPercent, hueValue, opacity, opacityPercent] = oklch;
        const lightness = Number(lightnessValue) / (lightnessPercent ? 100 : 1);
        const chroma = Number(chromaValue) / (chromaPercent ? 250 : 1);
        const hue = Number(hueValue) % 360;
        const alpha = opacity === undefined ? undefined : Number(opacity) / (opacityPercent ? 100 : 1);
        if (!Number.isFinite(lightness) || !Number.isFinite(chroma) || !Number.isFinite(hue)
            || (alpha !== undefined && !Number.isFinite(alpha))) return undefined;
        return { $type: 'color', $value: { colorSpace: 'oklch',
            components: [Math.max(0, Math.min(1, lightness)), Math.max(0, chroma), hue < 0 ? hue + 360 : hue],
            ...(alpha === undefined ? {} : { alpha: Math.max(0, Math.min(1, alpha)) }) } };
    }
    const numeric = numericPattern.exec(source);
    if (!numeric) return undefined;
    const value = Number(numeric[1]);
    if (!Number.isFinite(value)) return undefined;
    const unit = numeric[2]?.toLowerCase();
    if (unit === 'px' || unit === 'rem') return { $type: 'dimension', $value: { value, unit } };
    if (unit === 'ms' || unit === 's') return { $type: 'duration', $value: { value, unit } };
    return { $type: 'number', $value: value };
}

function tokensJson(modes: readonly DesignTokenModeV1[]): string {
    const groups = modes.map(mode => {
        const tokens: [string, InteroperableToken][] = [];
        const css: [string, string][] = [];
        for (const [property, value] of Object.entries(mode.tokens)) {
            const token = tokenToDtcg(value);
            if (token) tokens.push([property.slice(2), token]);
            else css.push([property, value]);
        }
        // DTCG has no general CSS string type. Its extension retains values without a native equivalent.
        const group = {
            ...Object.fromEntries(tokens),
            $extensions: { 'dev.happier.design': { id: mode.id, name: mode.name, kind: mode.kind,
                ...(css.length ? { css: Object.fromEntries(css) } : {}) } },
        };
        // DTCG group names cannot start with "$" or include alias punctuation.
        const name = mode.id.replace(/[.%{}$]/gu, value => `%${value.charCodeAt(0).toString(16)}`);
        return [name, group] as const;
    });
    return JSON.stringify({ $schema: 'https://www.designtokens.org/schemas/2025.10/format.json', ...Object.fromEntries(groups) }, null, 2) + '\n';
}

function tailwindConfig(modes: readonly DesignTokenModeV1[]): string {
    const colors: Record<string, string> = {};
    const spacing: Record<string, string> = {};
    const opacity: Record<string, string> = {};
    for (const mode of modes) {
        for (const [property, value] of Object.entries(mode.tokens)) {
            const type = tokenToDtcg(value)?.$type;
            const key = property.slice(2);
            const ref = `var(${property})`;
            if (type === 'color') colors[key] = ref;
            if (type === 'dimension') spacing[key] = ref;
            if (type === 'number' && /^--sc-(?:alpha|opacity)(?:-|$)/u.test(property)) opacity[key] = ref;
        }
    }
    const base = {
        ...(modes[0] === undefined ? {} : { ':root': modes[0].tokens }),
        ...Object.fromEntries(modes.map(mode => [projectDesignTokenModeSelector(mode.id), mode.tokens])),
    };
    return `module.exports = {\n  theme: { extend: ${JSON.stringify({ colors, spacing, opacity }, null, 2)} },\n`
        + `  plugins: [({ addBase }) => addBase(${JSON.stringify(base, null, 2)})],\n};\n`;
}

export function exportDesignTokens(format: DesignTokenExportFormat, modes: readonly DesignTokenModeV1[], system?: DesignSystemV1) {
    const code = {
        'css-tokens': () => projectDesignTokensCss(modes),
        'tailwind-config': () => tailwindConfig(modes),
        'design-md': () => system ? projectDesignMarkdown(system) : '# Design tokens\n\n```css\n' + projectDesignTokensCss(modes) + '\n```\n',
        'tokens-json': () => tokensJson(modes),
    }[format]();
    return { format, ...tokenInfo[format], code };
}
