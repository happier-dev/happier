import postcss from 'postcss';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { readDesignMdDocumentV1 } from '@happier-dev/plugin-sdk/resources';
import { readProjectedDesignTokenModeId, type DesignTokenModeV1 } from '../artifacts/designSystemV1.js';
import { isDesignCssValue } from '../artifacts/designMarkup.js';
import { DESIGN_ASPECTS, DesignEvidenceV1Schema, type DesignAspectV1, type DesignEvidenceV1 } from './designEvidenceV1.js';

/** Skip transparent pixels. Use the same fixed grid and tie-break for every admitted image. */
export function sampleDesignPalette(image: Readonly<{ width: number; height: number; rgba: Uint8Array }>): string[] {
    const { width, height, rgba } = image;
    if (width < 1 || height < 1 || rgba.length !== width * height * 4) return [];
    // At most a 64 by 64 fixture-independent observation of the full image.
    const widthSamples = Math.min(64, width);
    const heightSamples = Math.min(64, height);
    const bins = new Map<number, { count: number; red: number; green: number; blue: number }>();
    for (let y = 0; y < heightSamples; y++) {
        for (let x = 0; x < widthSamples; x++) {
            const offset = (Math.floor((y + 0.5) * height / heightSamples) * width + Math.floor((x + 0.5) * width / widthSamples)) * 4;
            if (rgba[offset + 3] !== 255) continue;
            const red = rgba[offset]!;
            const green = rgba[offset + 1]!;
            const blue = rgba[offset + 2]!;
            const key = ((red >> 4) << 8) | ((green >> 4) << 4) | (blue >> 4);
            const bin = bins.get(key);
            if (bin) { bin.count++; bin.red += red; bin.green += green; bin.blue += blue; }
            else bins.set(key, { count: 1, red, green, blue });
        }
    }
    return [...bins.entries()].sort(([a, first], [b, second]) => second.count - first.count || a - b).slice(0, 8)
        .map(([, bin]) => '#' + [bin.red, bin.green, bin.blue].map(sum =>
            Math.round(sum / bin.count).toString(16).padStart(2, '0')).join(''));
}

function aspectForToken(key: string): Exclude<DesignAspectV1, 'voice'> {
    if (/(?:^|-)(?:font|typography|leading|tracking|text-size)(?:-|$)/u.test(key)) return 'typography';
    if (/(?:^|-)(?:space|spacing|size|gap|padding|margin)(?:-|$)/u.test(key)) return 'spacing';
    if (/(?:^|-)(?:radius|radii|shadow|border-width|stroke-width)(?:-|$)/u.test(key)) return 'shape';
    if (/(?:^|-)(?:color|colors|background|foreground|surface|text|primary|accent|ink)(?:-|$)/u.test(key)) return 'colors';
    return 'components';
}

function safeTokenName(name: string) {
    return '--sc-' + name.replace(/^--(?:sc-)?/u, '').replace(/[^a-z0-9_-]+/giu, '-').toLowerCase();
}

function readCssTokens(css: string): DesignTokenModeV1[] {
    const modes = new Map<string, DesignTokenModeV1>();
    try {
        postcss.parse(css).walkDecls(/^--/u, declaration => {
            const parent = declaration.parent;
            if (!parent || !isDesignCssValue(declaration.value)) return;
            const selector = parent.type === 'rule' ? parent.selector : '';
            let id = readProjectedDesignTokenModeId(selector);
            if (id === undefined) {
                const tailwindTheme = parent.type === 'atrule' && parent.name === 'theme';
                const dark = /(?:\.dark\b|\[(?:data-theme|data-design-mode)\s*=\s*["']?dark\b)/u.test(selector)
                    || (parent.type === 'rule' && parent.parent?.type === 'atrule' && /prefers-color-scheme:\s*dark/u.test(parent.parent.params));
                const light = /(?:\.light\b|\[(?:data-theme|data-design-mode)\s*=\s*["']?light\b)/u.test(selector)
                    || (parent.type === 'rule' && parent.parent?.type === 'atrule' && /prefers-color-scheme:\s*light/u.test(parent.parent.params));
                if (!tailwindTheme && !/^(?::root|html)(?:\b|\s|$|\[|\.)/u.test(selector) && !light && !dark) return;
                id = dark ? 'dark' : 'light';
            }
            const kind = id === 'light' || id === 'dark' ? id : 'custom';
            const mode = modes.get(id) ?? { id, kind, name: kind === 'dark' ? 'Dark' : kind === 'light' ? 'Light' : id, tokens: {} };
            modes.set(id, mode);
            mode.tokens[safeTokenName(declaration.prop)] = declaration.value;
        });
    } catch { return []; }
    return [...modes.values()];
}

function readDocumentTokens(frontmatter: ReadonlyMap<unknown, unknown> | null) {
    const tokens: Record<string, string> = {};
    for (const [section, prefix] of [['colors', 'color'], ['rounded', 'radius'], ['spacing', 'spacing'], ['typography', 'font']] as const) {
        const values = frontmatter?.get(section);
        if (!(values instanceof Map)) continue;
        const add = (name: string, value: unknown) => {
            if ((typeof value === 'string' || typeof value === 'number') && isDesignCssValue(String(value))) {
                tokens[safeTokenName(name)] = String(value);
            }
        };
        for (const [name, value] of values) {
            if (typeof name !== 'string') continue;
            if (section === 'typography' && value instanceof Map) {
                for (const [property, declaration] of value) {
                    if (typeof property === 'string') add(`${prefix}-${name}-${property}`, declaration);
                }
            } else {
                const colorRole = name === 'on-primary' ? 'primary-foreground'
                    : name === 'canvas' ? 'background' : name === 'ink' ? 'foreground' : null;
                add(section === 'colors' && (colorRole || name === 'primary') ? colorRole ?? name : `${prefix}-${name}`, value);
            }
        }
    }
    return tokens;
}

function readTailwindConfigTokens(config?: string): Record<string, string> {
    if (!config) return {};
    let value: unknown;
    try { value = JSON.parse(config); } catch { return {}; }
    const record = (input: unknown): Record<string, unknown> =>
        input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
    const theme = record(record(value).theme);
    const extended = record(theme.extend);
    const tokens: Record<string, string> = {};
    function collect(name: string, value: unknown) {
        const declaration = Array.isArray(value) ? value.find(item => typeof item === 'string') : value;
        if (typeof declaration === 'string' || typeof declaration === 'number') {
            if (isDesignCssValue(String(declaration))) tokens[safeTokenName(name)] = String(declaration);
            return;
        }
        for (const [key, child] of Object.entries(record(declaration))) {
            collect(key === 'DEFAULT' ? name : `${name}-${key}`, child);
        }
    }
    for (const [group, prefix] of [['colors', 'color'], ['spacing', 'spacing'], ['borderRadius', 'radius'],
        ['fontFamily', 'font-family'], ['fontSize', 'font-size'], ['boxShadow', 'shadow']] as const) {
        collect(prefix, theme[group]);
        collect(prefix, extended[group]);
    }
    return tokens;
}

export function readDeclaredDesignTokens(input: Readonly<{
    designMarkdown?: string; tokensCss?: string; tailwindConfig?: string; declaredTokenModes?: readonly DesignTokenModeV1[];
}>) {
    const modes = input.declaredTokenModes ? [...input.declaredTokenModes] : input.tokensCss ? readCssTokens(input.tokensCss) : [];
    const document = readDesignMdDocumentV1(input.designMarkdown ?? '');
    const declaredTokens = { ...readTailwindConfigTokens(input.tailwindConfig), ...readDocumentTokens(document.frontmatter) };
    if (Object.keys(declaredTokens).length) {
        const lightIndex = modes.findIndex(mode => mode.kind === 'light');
        if (lightIndex === -1) modes.unshift({ id: 'light', name: 'Light', kind: 'light', tokens: declaredTokens });
        else modes[lightIndex] = { ...modes[lightIndex]!, tokens: { ...declaredTokens, ...modes[lightIndex]!.tokens } };
    }
    return { document, modes };
}

export function extractDesignEvidence(input: Readonly<{
    source: DesignEvidenceV1['source']; locator: string; revision: string; license?: string;
    designMarkdown?: string; tokensCss?: string; tailwindConfig?: string; declaredTokenModes?: readonly DesignTokenModeV1[];
    observedTokens?: Record<string, string | undefined>; palette?: readonly string[]; observedRoles?: readonly string[];
}>): DesignEvidenceV1 {
    const { source, locator, revision, license } = input;
    const { document, modes } = readDeclaredDesignTokens(input);
    const observed = Object.fromEntries(Object.entries(input.observedTokens ?? {})
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && isDesignCssValue(entry[1]))
        .map(([name, value]) => [safeTokenName(name), value]));
    input.palette?.forEach((value, index) => {
        if (/^#[0-9a-f]{6}$/u.test(value)) observed[`--sc-sampled-color-${index + 1}`] = value;
    });
    const useDeclared = modes.length > 0;
    const tokenModes = useDeclared ? modes : [{ id: 'light', name: 'Light', kind: 'light' as const, tokens: observed }];
    const aspects: DesignEvidenceV1['aspects'] = {};
    for (const aspect of DESIGN_ASPECTS) {
        if (aspect === 'voice') {
            if (document.markdown.trim()) aspects.voice = { origin: 'declared', markdown: document.markdown.trim(), modes: [] };
            continue;
        }
        const selected = tokenModes.map(mode => ({ ...mode, tokens: Object.fromEntries(Object.entries(mode.tokens)
            .filter(([name]) => aspectForToken(name) === aspect)) })).filter(mode => Object.keys(mode.tokens).length);
        if (selected.length) aspects[aspect] = { origin: useDeclared ? 'declared' : 'observed', modes: selected };
    }
    const roles = [...new Set(input.observedRoles?.filter(role => /^[a-z][a-z0-9 _-]*$/iu.test(role)))].sort();
    if (roles.length) aspects.components = {
        origin: aspects.components?.origin ?? 'observed', modes: aspects.components?.modes ?? [],
        markdown: `Observed accessibility roles: ${roles.join(', ')}.`,
    };
    const evidence = { v: 1, source, locator, revision, ...(license ? { license } : {}),
        completeness: Object.keys(aspects).length === DESIGN_ASPECTS.length ? 'complete' : 'partial', aspects } as const;
    return DesignEvidenceV1Schema.parse({ ...evidence, id: computeSha256HexDigest(JSON.stringify(evidence)) });
}
