import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { compile } from 'css-select';
import { AttributeAction, parse, SelectorType, type Selector } from 'css-what';
import { Document, Element, Text, type AnyNode, type ChildNode } from 'domhandler';
import postcss from 'postcss';
import { DESIGN_BLOCK_BASE_ATTRIBUTE, type DesignLayerV1, type DesignStylesV1, type DesignLayerTreeV1 } from './designMarkup.js';
import type { DesignPackageAssetV1, DesignPackageFontFaceV1 } from './designPackageV1.js';
import { projectDesignFrameReferenceScene, projectDesignReferences } from './designReferences.js';
import type { DesignFrameV1 } from './designWorkV1.js';

function designDom(tree: DesignLayerTreeV1) {
    const document = new Document([]);
    const elements = new Map<string, Element>();
    const pending = [{ parent: document as Document | Element, ids: tree.roots }];
    while (pending.length) {
        const { parent, ids } = pending.pop()!;
        for (const id of ids) {
            const layer = tree.nodes[id]!;
            let node: ChildNode;
            if (layer.kind === 'text') {
                node = new Text(layer.text);
            } else {
                const element = new Element(layer.tag, layer.attributes);
                elements.set(id, element);
                pending.push({ parent: element, ids: layer.children });
                node = element;
            }
            const previous = parent.children.at(-1);
            if (previous) { previous.next = node; node.prev = previous; }
            node.parent = parent;
            parent.children.push(node);
        }
    }
    return elements;
}

type Specificity = [number, number, number, number];
function compare(a: Specificity, b: Specificity): number {
    return a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3];
}

function specificity(selectors: Selector[]): Specificity {
    const weight: Specificity = [0, 0, 0, 0];
    for (const selector of selectors) {
        if (selector.type === SelectorType.Tag || selector.type === SelectorType.PseudoElement) weight[3]++;
        if (selector.type === SelectorType.Attribute) {
            weight[selector.name === 'id' && selector.action === AttributeAction.Equals && selector.ignoreCase === 'quirks' ? 1 : 2]++;
        }
        if (selector.type === SelectorType.Pseudo && selector.name !== 'where') {
            if (Array.isArray(selector.data)) {
                const strongest = selector.data.map(specificity).sort(compare).at(-1)!;
                weight[1] += strongest[1];
                weight[2] += strongest[2];
                weight[3] += strongest[3];
            } else {
                weight[2]++;
            }
        }
    }
    return weight;
}

function compileSelector(selector: Selector[]) {
    try {
        return compile<AnyNode, Element>([selector], { xmlMode: true, cacheResults: false });
    } catch {
        // Dynamic and pseudo-element selectors have no one-shot scene match.
        return undefined;
    }
}

export function findDesignLayers(tree: DesignLayerTreeV1, selector: string): string[] {
    const matches = compile<AnyNode, Element>(selector, { xmlMode: true, cacheResults: false });
    return [...designDom(tree)].filter(([, element]) => matches(element)).map(([id]) => id);
}

function inlineStylesOnly(frame: DesignFrameV1): ReadonlyMap<string, DesignStylesV1> {
    const out = new Map<string, DesignStylesV1>();
    for (const id in frame.layerTree.nodes) {
        if (!Object.hasOwn(frame.layerTree.nodes, id)) continue;
        const layer = frame.layerTree.nodes[id]!;
        if (layer.kind === 'element') out.set(id, layer.styles);
    }
    return out;
}

/** Apply author rules in specificity and source order, then author inline declarations. */
export function inlineDesignCascade(frame: DesignFrameV1): ReadonlyMap<string, DesignStylesV1> {
    if (!frame.stylesheet.trim()) return inlineStylesOnly(frame);
    return computeDesignCascade(frame, postcss.parse(frame.stylesheet));
}

export function projectDesignFrameReferences(frame: DesignFrameV1, scope = frame.frameId): DesignFrameV1 {
    let cascade: ReadonlyMap<string, DesignStylesV1> | undefined;
    return projectDesignFrameReferenceScene(frame, scope, frame.stylesheet
        ? id => (cascade ??= inlineDesignCascade(frame)).get(id) : undefined);
}

function computeDesignCascade(frame: DesignFrameV1, stylesheet: postcss.Root): ReadonlyMap<string, DesignStylesV1> {
    let hasTopLevelRule = false;
    for (const node of stylesheet.nodes) {
        if (node.type === 'rule') { hasTopLevelRule = true; break; }
    }
    if (!hasTopLevelRule) return inlineStylesOnly(frame);
    const elements = designDom(frame.layerTree);
    const matchesById = new Map<string, Map<string, { weight: Specificity; value: string }>>();
    stylesheet.walkRules(rule => {
        if (rule.parent?.type !== 'root') return;
        let selectors: Selector[][];
        try { selectors = parse(rule.selector); }
        catch { return; }
        for (const selector of selectors) {
            const rank = specificity(selector);
            const matches = compileSelector(selector);
            if (!matches) continue;
            for (const [id, element] of elements) {
                if (!matches(element)) continue;
                let properties = matchesById.get(id);
                if (!properties) {
                    properties = new Map();
                    matchesById.set(id, properties);
                }
                rule.walkDecls(declaration => {
                    const weight: Specificity = [...rank];
                    weight[0] = Number(declaration.important) * 2;
                    const previous = properties.get(declaration.prop);
                    if (!previous || compare(previous.weight, weight) <= 0) {
                        properties.set(declaration.prop, { value: declaration.value, weight });
                    }
                });
            }
        }
    });
    const out = new Map<string, DesignStylesV1>();
    for (const id of elements.keys()) {
        const layer = frame.layerTree.nodes[id]!;
        const properties = matchesById.get(id);
        if (!properties) {
            if (layer.kind === 'element') out.set(id, layer.styles);
            continue;
        }
        if (layer.kind === 'element') {
            for (const [property, value] of Object.entries(layer.styles)) {
                if ((properties.get(property)?.weight[0] ?? 0) < 2) properties.set(property, { value, weight: [1, 0, 0, 0] });
            }
        }
        out.set(id, Object.fromEntries([...properties].map(([property, declaration]) => [property, declaration.value])));
    }
    return out;
}

const utilities: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    display: { block: 'block', inline: 'inline', flex: 'flex', 'inline-flex': 'inline-flex', grid: 'grid', none: 'hidden' },
    'flex-direction': { row: 'flex-row', column: 'flex-col' },
    'align-items': { center: 'items-center', stretch: 'items-stretch' },
    'justify-content': { center: 'justify-center', 'space-between': 'justify-between' },
    'text-align': { center: 'text-center', left: 'text-left', right: 'text-right' },
    position: { absolute: 'absolute', relative: 'relative', fixed: 'fixed' },
};
type ElementLayer = Extract<DesignLayerV1, { kind: 'element' }>;
type Media = Readonly<{
    assets?: ReadonlyMap<string, DesignPackageAssetV1>;
    fontFaces?: readonly DesignPackageFontFaceV1[];
    /** Namespaces referenced mask/filter/gradient ids (`projectDesignReferences`); exporters pass the frame id. */
    referenceScope?: string;
}>;

type DesignMarkupSerializer = Readonly<{
    text(value: string): string;
    start(layer: ElementLayer, id: string, attributes: Readonly<Record<string, string>>): string;
    end(layer: ElementLayer): string;
}>;

function designAssetResolver(assets: Media['assets']): (assetId: string) => string {
    const urls = new Map<string, string>();
    return assetId => {
        const existing = urls.get(assetId);
        if (existing !== undefined) return existing;
        const asset = assets?.get(assetId);
        if (!asset) throw new PluginError({ code: 'design_media_unavailable', message: 'A retained Design asset could not be opened.' });
        const url = `data:${asset.mime};base64,${encodeBase64(asset.bytes)}`;
        urls.set(assetId, url);
        return url;
    };
}

function serializeDesignLayers(
    tree: DesignLayerTreeV1,
    serializer: DesignMarkupSerializer,
    resolveAsset?: (id: string) => string,
): string {
    const chunks: string[] = [];
    const pending = tree.roots.slice().reverse().map(id => ({ id, close: false }));
    while (pending.length) {
        const { id, close } = pending.pop()!;
        const layer = tree.nodes[id]!;
        if (layer.kind === 'text') {
            chunks.push(serializer.text(layer.text));
            continue;
        }
        if (close) {
            chunks.push(serializer.end(layer));
            continue;
        }
        let attributes: Readonly<Record<string, string>> = layer.attributes;
        if (Object.hasOwn(attributes, DESIGN_BLOCK_BASE_ATTRIBUTE)) {
            const { [DESIGN_BLOCK_BASE_ATTRIBUTE]: _base, ...visible } = attributes;
            attributes = visible;
        }
        if (layer.assetId !== undefined && resolveAsset) {
            const attribute = layer.namespace === 'svg' && layer.tag === 'image' ? 'href' : 'src';
            attributes = { ...attributes, [attribute]: resolveAsset(layer.assetId) };
        }
        chunks.push(serializer.start(layer, id, attributes));
        if (isVoid(layer) || layer.children.length === 0) chunks.push(serializer.end(layer));
        else {
            pending.push({ id, close: true });
            for (let index = layer.children.length - 1; index >= 0; index--) {
                pending.push({ id: layer.children[index]!, close: false });
            }
        }
    }
    return chunks.join('');
}

const voidTags = new Set(['br', 'hr', 'img']);
const isVoid = (layer: ElementLayer) => layer.namespace === 'html' && voidTags.has(layer.tag);
const escapeXmlCharacters = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu, '\ufffd');
export const escapeDesignMarkupText = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export const escapeDesignXmlText = (value: string) => escapeDesignMarkupText(escapeXmlCharacters(value));
export const serializeDesignStyleBlock = (value: string) => value.replace(/<\/style/giu, '\\3c /style');
export const serializeDesignInlineStyles = (styles: DesignStylesV1) => Object.entries(styles).map(([property, value]) => `${property}:${value}`).join(';');
export const serializeDesignAttributes = (attributes: Readonly<Record<string, string>>, escape = escapeDesignMarkupText) =>
    Object.entries(attributes).map(([key, value]) => ` ${key}="${escape(value).replaceAll('"', '&quot;')}"`).join('');

export function serializeDesignMarkup(tree: DesignLayerTreeV1, options: Media & Readonly<{
    syntax?: 'xml' | 'template';
    layerIdAttribute?: string;
}> = {}): string {
    const escape = options.syntax === 'xml'
        ? escapeDesignXmlText
        : options.syntax === 'template'
            ? (value: string) => escapeDesignMarkupText(value).replaceAll('{', '&#123;').replaceAll('}', '&#125;')
            : escapeDesignMarkupText;
    const scene = options.referenceScope === undefined ? tree : projectDesignReferences(tree, options.referenceScope);
    return serializeDesignLayers(scene, {
        text: escape,
        start(layer, id, attributes) {
            const style = serializeDesignInlineStyles(layer.styles);
            const props = serializeDesignAttributes({
                ...attributes,
                ...(options.layerIdAttribute === undefined ? {} : { [options.layerIdAttribute]: id }),
                ...(options.syntax === 'xml' && layer.tag === 'svg' ? { xmlns: 'http://www.w3.org/2000/svg' } : {}),
                ...(style || options.layerIdAttribute !== undefined ? { style } : {}),
            }, escape);
            const end = options.syntax === 'xml' && isVoid(layer) ? ' />' : '>';
            return `<${layer.tag}${props}${end}`;
        },
        end: layer => isVoid(layer) ? '' : `</${layer.tag}>`,
    }, designAssetResolver(options.assets));
}

export function serializeDesignFontFaces(media: Media): string {
    const cssString = (value: string) => '"' + value.replace(/["\\\u0000-\u001f<]/gu, char => '\\' + char.codePointAt(0)!.toString(16) + ' ') + '"';
    if (!media.fontFaces?.length) return '';
    const resolveAsset = designAssetResolver(media.assets);
    return media.fontFaces.map(face => `@font-face{font-family:${cssString(face.family)};src:url("${resolveAsset(face.assetId)}") format("woff2");${[
        ['font-weight', face.weight], ['font-style', face.style], ['unicode-range', face.unicodeRange],
    ].flatMap(([property, value]) => value && /^[a-z0-9+?,. -]+$/iu.test(value) ? [`${property}:${value};`] : []).join('')}}`).join('');
}

const camelCase = (key: string) => key.startsWith('--') ? key : key.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());
const codeString = (value: string) => JSON.stringify(value).replaceAll('<', '\\u003c');

export function generateDesignCode(
    frame: DesignFrameV1,
    format: 'react-tailwind' | 'react-inline',
    tokens: DesignStylesV1 = {},
    options?: Media & Readonly<{ viewport: { width: number; height: number } }>,
): string {
    frame = projectDesignFrameReferences(frame, options?.referenceScope);
    const stylesheet = postcss.parse(frame.stylesheet);
    // Rules that depend on the embedding browser must stay in the cascade.
    const preserveStylesheet = options !== undefined && stylesheet.nodes.some(node =>
        node.type === 'atrule' || (node.type === 'rule' && (node.selector.includes(':')
            || node.nodes.some(child => child.type === 'atrule' || child.type === 'rule'))));
    const inline = !preserveStylesheet && stylesheet.nodes.some(node => node.type === 'rule')
        ? computeDesignCascade(frame, stylesheet) : undefined;
    function props(styles: DesignStylesV1, attributes: Readonly<Record<string, string>>): string {
        const classes = attributes.class?.split(/\s+/u).filter(Boolean) ?? [];
        const style: DesignStylesV1 = {};
        for (const [key, value] of Object.entries(styles)) {
            const properties = utilities[key];
            const utility = format === 'react-tailwind' && !preserveStylesheet && properties && Object.hasOwn(properties, value) ? properties[value] : undefined;
            if (utility) classes.push(utility);
            else style[camelCase(key)] = value;
        }
        const values = Object.entries(attributes).filter(([key]) => key !== 'class')
            .map(([key, value]) => ` ${key.startsWith('aria-') || key.startsWith('data-') ? key : camelCase(key)}={${codeString(value)}}`);
        if (classes.length) values.push(` className={${codeString(classes.join(' '))}}`);
        if (Object.keys(style).length) values.push(` style={${JSON.stringify(style).replaceAll('<', '\\u003c')}${options ? ' as CSSProperties' : ''}}`);
        return values.join('');
    }
    const chunks = serializeDesignLayers(frame.layerTree, {
        text: value => `{${codeString(value)}}`,
        start(layer, id, attributes) {
            return `<${layer.tag}${props(inline?.get(id) ?? layer.styles, attributes)}${isVoid(layer) || layer.children.length === 0 ? ' />' : '>'}`;
        },
        end: layer => isVoid(layer) || layer.children.length === 0 ? '' : `</${layer.tag}>`,
    }, options && designAssetResolver(options.assets));
    const dimensions: DesignStylesV1 = options ? { width: `${options.viewport.width}px`, height: `${options.viewport.height}px` } : {};
    const wrapper = props({
        ...dimensions, ...(preserveStylesheet ? { 'container-type': 'size' } : {}), ...tokens, ...frame.styles,
    }, {});
    const css = (options ? serializeDesignFontFaces(options) : '') + (preserveStylesheet ? serializeDesignStyleBlock(frame.stylesheet) : '');
    const typeImport = options ? "import type { CSSProperties } from 'react';\n\n" : '';
    const component = `<div${wrapper}>${chunks}</div>`;
    const body = css ? `<><style>{${codeString(css)}}</style>${component}</>` : component;
    return `${typeImport}export default function DesignFrame() {\n  return ${body};\n}\n`;
}
