import valueParser from 'postcss-value-parser';

import { parseDesignStylesheet, stripDesignTreeBlockProvenance } from './designMarkup.js';
import type { DesignParameterMedia } from './designParameters.js';
import type { DesignPreviewV1, DesignWorkV1 } from './designWorkV1.js';

function familyName(value: string): string {
    return value.trim().replace(/\s+/gu, ' ').toLowerCase();
}

function fontShorthandFamilies(nodes: valueParser.Node[]): valueParser.Node[] {
    const size = nodes.findIndex(node => {
        if (node.type !== 'word') return node.type === 'function' && /^(?:calc|min|max|clamp)$/iu.test(node.value);
        const dimension = valueParser.unit(node.value);
        return Boolean(dimension && dimension.unit)
            || /^(?:(?:xx?-)?small|medium|(?:xxx?-)?large|smaller|larger|0)$/iu.test(node.value);
    });
    if (size === -1) return nodes;
    const afterSize = nodes.slice(size + 1);
    const slash = afterSize.findIndex(node => node.type !== 'space' && node.type !== 'comment');
    if (afterSize[slash]?.type !== 'div' || afterSize[slash].value !== '/') return afterSize;
    const lineHeight = afterSize.findIndex((node, index) => index > slash && node.type !== 'space' && node.type !== 'comment');
    return afterSize.slice(lineHeight + 1);
}

/** Freeze the scene and the media it can draw across its frames, widths, and modes. */
export function freezeDesignPreview(work: DesignWorkV1, media: DesignParameterMedia | undefined) {
    const { designSystem: _system, parameters: _parameters, ...scene } = work;
    const assetIds = new Set<string>();
    const usedFamilies = new Set<string>();
    const frames = { ...scene.frames };

    for (const frame of Object.values(work.frames)) {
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

        for (const mode of work.themeModes) readStyles(mode.tokens);
        readStyles(frame.styles);
        if (media?.fontFaces.length) parseDesignStylesheet(frame.stylesheet)?.walkDecls(declaration => {
            readDeclaration(declaration.prop.startsWith('--') ? declaration.prop : declaration.prop.toLowerCase(), declaration.value);
        });
        for (const layer of Object.values(frame.layerTree.nodes)) {
            if (layer.kind !== 'element') continue;
            if (layer.assetId !== undefined) assetIds.add(layer.assetId);
            readStyles(layer.styles);
            if (layer.namespace === 'svg' && layer.attributes['font-family']) {
                fontValues.add(layer.attributes['font-family']);
            }
        }
        const layerTree = stripDesignTreeBlockProvenance(frame.layerTree);
        if (layerTree !== frame.layerTree) frames[frame.frameId] = { ...frame, layerTree };

        const includeFonts = (nodes: valueParser.Node[], shorthands: boolean) => {
            let words: string[] = [];
            const flush = () => {
                if (words.length > 0) usedFamilies.add(familyName(words.join(' ')));
                words = [];
            };
            for (const node of shorthands ? fontShorthandFamilies(nodes) : nodes) {
                if (node.type === 'word' && node.value !== '!important') words.push(node.value);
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
        if (media?.fontFaces.length) {
            for (const value of fontValues) includeFonts(valueParser(value).nodes, false);
            for (const value of fontShorthands) includeFonts(valueParser(value).nodes, true);
        }
    }

    const fontFaces = media?.fontFaces.filter(face => usedFamilies.has(familyName(face.family))) ?? [];
    for (const face of fontFaces) assetIds.add(face.assetId);
    const assets = new Map([...media?.assets ?? []].filter(([id]) => assetIds.has(id)));
    return {
        snapshot: JSON.stringify({ ...scene, frames, assets: [...assetIds] } satisfies DesignPreviewV1),
        media: assets.size > 0 ? { assets, fontFaces } : undefined,
    };
}
