import valueParser from 'postcss-value-parser';

import { designCssValueWithoutPriority, parseDesignStylesheet, type DesignLayerTreeV1 } from './designMarkup.js';
import type { DesignPackageFontFaceV1 } from './designPackageV1.js';
import type { DesignTokenModeV1 } from './designSystemV1.js';

function familyName(value: string): string {
    return value.trim().replace(/\s+/gu, ' ').toLowerCase();
}

function fontShorthandFamilies(nodes: valueParser.Node[]): valueParser.Node[] {
    const slash = nodes.findIndex(node => node.type === 'div' && node.value === '/');
    if (slash !== -1) {
        const lineHeight = nodes.findIndex((node, index) => index > slash && node.type !== 'space' && node.type !== 'comment');
        return nodes.slice(lineHeight + 1);
    }
    const size = nodes.findIndex(node => {
        if (node.type !== 'word') return node.type === 'function' && /^(?:calc|min|max|clamp)$/iu.test(node.value);
        const dimension = valueParser.unit(node.value);
        return Boolean(dimension && dimension.unit && !/^(?:deg|grad|rad|turn)$/iu.test(dimension.unit))
            || /^(?:(?:xx?-)?small|(?:x{1,3}-)?large|medium|smaller|larger|0)$/iu.test(node.value);
    });
    return nodes.slice(size + 1);
}

type FontScene = Readonly<{
    layerTree: DesignLayerTreeV1;
    ancestorStyles?: readonly Readonly<Record<string, string>>[];
    styles?: Readonly<Record<string, string>>;
    stylesheet?: string;
}>;

export function designFrameFontTokens(modeId: string | undefined, modes: readonly DesignTokenModeV1[]) {
    return (modeId === undefined ? modes : modes.filter(mode => mode.id === modeId)).map(mode => mode.tokens);
}

/** Project the packaged faces used by the retained scene, including CSS shorthand, tokens and SVG text. */
export function collectDesignFontFaces(
    faces: readonly DesignPackageFontFaceV1[] | undefined,
    scenes: readonly FontScene[],
    modeTokens: readonly Readonly<Record<string, string>>[] = [],
): readonly DesignPackageFontFaceV1[] {
    if (!faces?.length) return [];
    const usedFamilies = collectDesignFontFamilies(scenes, modeTokens);
    return faces.filter(face => usedFamilies.has(familyName(face.family)));
}

/** Named font references let callers acquire packaged media only for scenes that use it. */
export function collectDesignFontFamilies(
    scenes: readonly FontScene[],
    modeTokens: readonly Readonly<Record<string, string>>[] = [],
): ReadonlySet<string> {
    const usedFamilies = new Set<string>();
    for (const scene of scenes) {
        const fontValues = new Set<string>();
        const fontShorthands = new Set<string>();
        const tokenValues = new Map<string, Set<string>>();
        const readDeclaration = (property: string, value: string) => {
            if (property === 'font') fontShorthands.add(value);
            if (property === 'font-family') fontValues.add(value);
            if (property.startsWith('--')) {
                let values = tokenValues.get(property);
                if (!values) tokenValues.set(property, values = new Set());
                values.add(value);
            }
        };
        const readStyles = (styles: Readonly<Record<string, string>>) => {
            for (const [property, value] of Object.entries(styles)) readDeclaration(property, value);
        };

        for (const tokens of modeTokens) readStyles(tokens);
        if (scene.styles) readStyles(scene.styles);
        for (const styles of scene.ancestorStyles ?? []) readStyles(styles);
        if (scene.stylesheet) parseDesignStylesheet(scene.stylesheet)?.walkDecls(declaration => {
            readDeclaration(declaration.prop.startsWith('--') ? declaration.prop : declaration.prop.toLowerCase(), declaration.value);
        });
        for (const layer of Object.values(scene.layerTree.nodes)) {
            if (layer.kind !== 'element') continue;
            readStyles(layer.styles);
            if (layer.namespace === 'svg' && layer.attributes['font-family']) {
                fontValues.add(layer.attributes['font-family']);
            }
        }

        const includeFonts = (nodes: valueParser.Node[], shorthands: boolean) => {
            let words: string[] = [];
            const flush = () => {
                if (words.length > 0) usedFamilies.add(familyName(words.join(' ')));
                words = [];
            };
            for (const node of shorthands ? fontShorthandFamilies(nodes) : nodes) {
                if (node.type === 'word') words.push(node.value);
                else if (node.type !== 'space' && node.type !== 'comment') {
                    flush();
                    if (node.type === 'string') usedFamilies.add(familyName(node.value));
                    if (node.type === 'function' && node.value.toLowerCase() === 'var') {
                        const name = node.nodes.find(part => part.type !== 'space' && part.type !== 'comment');
                        const values = shorthands ? fontShorthands : fontValues;
                        for (const value of tokenValues.get(name?.value ?? '') ?? []) values.add(value);
                        const fallback = node.nodes.findIndex(part => part.type === 'div' && part.value === ',');
                        if (fallback !== -1) includeFonts(node.nodes.slice(fallback + 1), shorthands);
                    }
                }
            }
            flush();
        };
        for (const value of fontValues) includeFonts(valueParser(designCssValueWithoutPriority(value)).nodes, false);
        for (const value of fontShorthands) includeFonts(valueParser(designCssValueWithoutPriority(value)).nodes, true);
    }

    return usedFamilies;
}
