import { DESIGN_FRAME_ATTRIBUTE, DESIGN_FRAME_BOX_SIZING_CSS } from '../render/designFrameSizing.js';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { compile } from 'css-select';
import { AttributeAction, parse, SelectorType, stringify, type Selector } from 'css-what';
import { Document, Element, Text, type AnyNode, type ChildNode } from 'domhandler';
import postcss from 'postcss';
import { DESIGN_BLOCK_BASE_ATTRIBUTE, DESIGN_LAYER_ATTRIBUTE, designHtmlVoidTags, designRepoMarkup, type DesignLayerV1, type DesignStylesV1, type DesignLayerTreeV1 } from './designMarkup.js';
import { DESIGN_UNSPLASH_PHOTO_ATTRIBUTE, designMediaCreditParts, readDesignUnsplashPhoto } from './designUnsplashPhoto.js';
import type { DesignPackageAssetV1, DesignPackageFontFaceV1 } from './designPackageV1.js';
import { DESIGN_GRADIENT_VECTOR_ATTRIBUTE } from '../render/designGradients.js';
import { projectDesignFrameReferenceScene, projectDesignReferences } from './designReferences.js';
import { flattenDesignNestedStyleRules, isDesignScope, readDesignScopedSelectors, scopeDesignSelector } from './designScopedSelectors.js';
import { collectDesignLayerSubtree, designLayerLocks, type DesignFrameV1 } from './designWorkV1.js';

function designDom(tree: DesignLayerTreeV1, layerIdAttribute?: string) {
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
                const attributes = layerIdAttribute ? { ...layer.attributes, [layerIdAttribute]: id } : layer.attributes;
                const element = new Element(layer.tag, attributes);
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

/** Append a cache miss, evicting the oldest insertion at capacity. */
function rememberCascadeValue<Value>(cache: Map<string, Value>, capacity: number, key: string, value: Value): void {
    if (cache.size >= capacity) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(key, value);
}

/** What only the editor reads; exported code leaves it out. */
const EDITOR_ONLY_ATTRIBUTES = [DESIGN_BLOCK_BASE_ATTRIBUTE, DESIGN_UNSPLASH_PHOTO_ATTRIBUTE, DESIGN_GRADIENT_VECTOR_ATTRIBUTE] as const;

const COMPILED_SELECTOR_CACHE_MAX = 256;
const compiledSelectorCache = new Map<string, ((elem: Element) => boolean) | null>();

function compileSelectorCached(cacheKey: string, selector: Selector[]) {
    const cached = compiledSelectorCache.get(cacheKey);
    if (cached !== undefined) return cached ?? undefined;
    let compiled: ((elem: Element) => boolean) | null;
    try {
        compiled = compile<AnyNode, Element>([selector], { xmlMode: true, cacheResults: false });
    } catch {
        // Dynamic and pseudo-element selectors have no one-shot scene match.
        compiled = null;
    }
    rememberCascadeValue(compiledSelectorCache, COMPILED_SELECTOR_CACHE_MAX, cacheKey, compiled);
    return compiled ?? undefined;
}

type DesignElementEntry = readonly [id: string, element: Element];
type DesignDomIndex = Readonly<{
    elements: Map<string, Element>;
    allEntries: readonly DesignElementEntry[];
    byId: Map<string, DesignElementEntry[]>;
    byClass: Map<string, DesignElementEntry[]>;
    byTag: Map<string, DesignElementEntry[]>;
}>;

function indexDesignDom(tree: DesignLayerTreeV1, layerIdAttribute?: string): DesignDomIndex {
    const elements = designDom(tree, layerIdAttribute);
    const allEntries: DesignElementEntry[] = [];
    const byId = new Map<string, DesignElementEntry[]>();
    const byClass = new Map<string, DesignElementEntry[]>();
    const byTag = new Map<string, DesignElementEntry[]>();
    for (const entry of elements) {
        allEntries.push(entry);
        const element = entry[1];
        const tag = element.name;
        let tagBucket = byTag.get(tag);
        if (!tagBucket) {
            tagBucket = [];
            byTag.set(tag, tagBucket);
        }
        tagBucket.push(entry);
        const idAttr = element.attribs.id;
        if (idAttr) {
            let idBucket = byId.get(idAttr);
            if (!idBucket) {
                idBucket = [];
                byId.set(idAttr, idBucket);
            }
            idBucket.push(entry);
        }
        const classAttr = element.attribs.class;
        if (classAttr) {
            const len = classAttr.length;
            let pos = 0;
            while (pos < len) {
                while (pos < len && classAttr.charCodeAt(pos) <= 32) pos += 1;
                if (pos >= len) break;
                let end = pos + 1;
                while (end < len && classAttr.charCodeAt(end) > 32) end += 1;
                const cls = classAttr.slice(pos, end);
                let clsBucket = byClass.get(cls);
                if (!clsBucket) {
                    clsBucket = [];
                    byClass.set(cls, clsBucket);
                }
                if (clsBucket[clsBucket.length - 1] !== entry) clsBucket.push(entry);
                pos = end + 1;
            }
        }
    }
    return { elements, allEntries, byId, byClass, byTag };
}

function isCombinator(type: SelectorType): boolean {
    return type === SelectorType.Child
        || type === SelectorType.Descendant
        || type === SelectorType.Adjacent
        || type === SelectorType.Sibling
        || type === SelectorType.ColumnCombinator;
}

const EMPTY_ELEMENT_ENTRIES: readonly DesignElementEntry[] = [];

function resolveSelectorCandidates(
    selector: Selector[],
    index: DesignDomIndex,
): Readonly<{ candidates: readonly DesignElementEntry[]; exact: boolean }> {
    let compoundStart = selector.length;
    while (compoundStart > 0 && !isCombinator(selector[compoundStart - 1]!.type)) {
        compoundStart -= 1;
    }
    let best: readonly DesignElementEntry[] | null = null;
    let singleDirectMatch = selector.length === 1;
    for (let i = compoundStart; i < selector.length; i += 1) {
        const token = selector[i]!;
        let bucket: readonly DesignElementEntry[] | undefined;
        if (token.type === SelectorType.Tag && token.namespace === null) {
            bucket = index.byTag.get(token.name) ?? EMPTY_ELEMENT_ENTRIES;
        } else if (
            token.type === SelectorType.Attribute
            && token.namespace === null
            && token.ignoreCase !== true
            && token.name === 'id'
            && token.action === AttributeAction.Equals
        ) {
            bucket = index.byId.get(token.value) ?? EMPTY_ELEMENT_ENTRIES;
        } else if (
            token.type === SelectorType.Attribute
            && token.namespace === null
            && token.ignoreCase !== true
            && token.name === 'class'
            && token.action === AttributeAction.Element
        ) {
            bucket = index.byClass.get(token.value) ?? EMPTY_ELEMENT_ENTRIES;
        } else {
            singleDirectMatch = false;
            continue;
        }
        if (bucket.length === 0) return { candidates: EMPTY_ELEMENT_ENTRIES, exact: true };
        if (best === null || bucket.length < best.length) best = bucket;
    }
    if (best === null) return { candidates: index.allEntries, exact: false };
    return { candidates: best, exact: singleDirectMatch };
}

function isAsciiCssWhitespace(code: number): boolean {
    return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

function hasWhitespaceSeparatedWord(haystack: string, needle: string): boolean {
    const nLen = needle.length;
    if (nLen === 0) return false;
    for (let i = 0; i < nLen; i += 1) {
        if (isAsciiCssWhitespace(needle.charCodeAt(i))) return false;
    }
    const len = haystack.length;
    let pos = 0;
    while (pos < len) {
        while (pos < len && isAsciiCssWhitespace(haystack.charCodeAt(pos))) pos += 1;
        if (pos >= len) break;
        let end = pos + 1;
        while (end < len && !isAsciiCssWhitespace(haystack.charCodeAt(end))) end += 1;
        if (end - pos === nLen && haystack.startsWith(needle, pos)) return true;
        pos = end + 1;
    }
    return false;
}

function isSimpleCompoundSelector(tokens: readonly Selector[]): boolean {
    if (tokens.length === 0) return false;
    for (let i = 0; i < tokens.length; i += 1) {
        const token = tokens[i]!;
        if (token.type === SelectorType.Tag && token.namespace === null) continue;
        if (token.type === SelectorType.Universal && token.namespace === null) continue;
        if (
            token.type === SelectorType.Attribute
            && token.namespace === null
            && token.ignoreCase !== true
            && (token.action === AttributeAction.Exists
                || token.action === AttributeAction.Equals
                || token.action === AttributeAction.Element)
        ) {
            continue;
        }
        return false;
    }
    return true;
}

function matchesSimpleCompound(tokens: readonly Selector[], layer: ElementLayer): boolean {
    for (let i = 0; i < tokens.length; i += 1) {
        const token = tokens[i]!;
        if (token.type === SelectorType.Tag) {
            if (layer.tag !== token.name) return false;
        } else if (token.type === SelectorType.Attribute) {
            if (!Object.hasOwn(layer.attributes, token.name)) return false;
            if (token.action === AttributeAction.Equals) {
                if (layer.attributes[token.name] !== token.value) return false;
            } else if (token.action === AttributeAction.Element) {
                if (!hasWhitespaceSeparatedWord(layer.attributes[token.name]!, token.value)) return false;
            }
        }
    }
    return true;
}

export function findDesignLayers(tree: DesignLayerTreeV1, selector: string): string[] {
    const parsed = parse(selector);
    if (parsed.length === 1 && isSimpleCompoundSelector(parsed[0]!)) {
        const tokens = parsed[0]!;
        const out: string[] = [];
        const pending: (readonly string[])[] = [tree.roots];
        while (pending.length) {
            const ids = pending.pop()!;
            for (let i = 0; i < ids.length; i += 1) {
                const id = ids[i]!;
                const layer = tree.nodes[id]!;
                if (layer.kind !== 'element') continue;
                if (matchesSimpleCompound(tokens, layer)) out.push(id);
                pending.push(layer.children);
            }
        }
        return out;
    }
    const matches = compile<AnyNode, Element>(parsed, { xmlMode: true, cacheResults: false });
    const out: string[] = [];
    for (const [id, element] of designDom(tree)) {
        if (matches(element)) out.push(id);
    }
    return out;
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

type ParsedCascadeDecl = Readonly<{ prop: string; value: string; important: boolean; order: number }>;
type ParsedCascadeSelector = Readonly<{
    selector: Selector[];
    cacheKey: string;
    normalWeight: Specificity;
    importantWeight: Specificity;
}>;
type ParsedCascadeRule = Readonly<{
    selectors: readonly ParsedCascadeSelector[];
    decls: readonly ParsedCascadeDecl[];
}>;

type CascadeRules = ReadonlyMap<string, readonly ParsedCascadeRule[]>;

const UNCONDITIONAL_CASCADE = '';
const PARSED_CASCADE_CACHE_MAX = 64;
const parsedCascadeCache = new Map<string, CascadeRules>();

function cascadeCondition(container: postcss.Rule | postcss.AtRule): string | undefined {
    const conditions: [name: string, params: string][] = [];
    const start = container.type === 'atrule' ? container : container.parent;
    for (let parent = start; parent && parent.type !== 'root'; parent = parent.parent) {
        if (parent.type !== 'atrule') continue;
        const name = parent.name.toLowerCase();
        if (name !== 'media' && name !== 'container') return undefined;
        conditions.push([name, parent.params.trim()]);
    }
    return conditions.length ? JSON.stringify(conditions.reverse()) : UNCONDITIONAL_CASCADE;
}

function extractCascadeRules(stylesheet: postcss.Root): CascadeRules {
    const rules = new Map<string, ParsedCascadeRule[]>();
    let order = 0;
    stylesheet.walk(container => {
        if ((container.type !== 'rule' && container.type !== 'atrule') || !container.nodes?.some(node => node.type === 'decl')) return;
        const condition = cascadeCondition(container);
        if (condition === undefined) return;
        // Nested conditional declarations take their selector from the enclosing style rule.
        let rule = container.type === 'rule' ? container : container.parent;
        while (rule?.type === 'atrule') rule = rule.parent;
        if (rule?.type !== 'rule') return;
        let parsedSelectors: Selector[][] | undefined;
        try { parsedSelectors = readDesignScopedSelectors(rule); }
        catch { return; }
        if (!parsedSelectors?.length) return;
        const decls: ParsedCascadeDecl[] = [];
        container.each(declaration => {
            if (declaration.type !== 'decl') return;
            decls.push({ prop: declaration.prop, value: declaration.value, important: declaration.important === true, order: order++ });
        });
        const selectors = parsedSelectors.map((selector, index): ParsedCascadeSelector => {
            const rank = specificity(selector);
            return {
                selector,
                cacheKey: rule.parent?.type === 'root' ? `root:${index}:${rule.selector}` : `nested:${stringify([selector])}`,
                normalWeight: [0, rank[1], rank[2], rank[3]],
                importantWeight: [2, rank[1], rank[2], rank[3]],
            };
        });
        const group = rules.get(condition);
        if (group) group.push({ selectors, decls });
        else rules.set(condition, [{ selectors, decls }]);
    });
    return rules;
}

function getParsedCascadeRules(stylesheetText: string): CascadeRules {
    const cached = parsedCascadeCache.get(stylesheetText);
    if (cached !== undefined) return cached;
    const rules = extractCascadeRules(postcss.parse(stylesheetText));
    rememberCascadeValue(parsedCascadeCache, PARSED_CASCADE_CACHE_MAX, stylesheetText, rules);
    return rules;
}

/** Apply author rules in specificity and source order, then author inline declarations. */
export function inlineDesignCascade(frame: DesignFrameV1): ReadonlyMap<string, DesignStylesV1> {
    if (!frame.stylesheet.trim()) return inlineStylesOnly(frame);
    return applyDesignCascadeRules(frame, getParsedCascadeRules(frame.stylesheet).get(UNCONDITIONAL_CASCADE) ?? []);
}

/** Retained selectors use the identity already present in rendered scenes. */
export function designStylesheetLayerIdAttribute(stylesheet: string) {
    return stylesheet.includes(`[${DESIGN_LAYER_ATTRIBUTE}=`) ? DESIGN_LAYER_ATTRIBUTE : undefined;
}

/** Keep author rules on the layers they protected when Improve started. */
export function retainDesignLockedStylesheet(frame: DesignFrameV1): string {
    if (!frame.stylesheet) return '';
    const { layerTree } = frame;
    const protectedIds = [...designLayerLocks(layerTree).keys()].filter(id => layerTree.nodes[id]?.kind === 'element');
    const rendererIdentity = parse(`[${DESIGN_LAYER_ATTRIBUTE}]`);
    const attribute = (name: string, value: string): Selector =>
        ({ type: SelectorType.Attribute, name, value, action: AttributeAction.Equals, ignoreCase: null, namespace: null });
    const guard: Selector = { type: SelectorType.Pseudo, name: 'where', data: protectedIds.flatMap(id => [
        [attribute(DESIGN_LAYER_ATTRIBUTE, id)],
        // Repository HTML already uses its own layer identity and has no renderer marker.
        [{ type: SelectorType.Pseudo, name: 'not', data: rendererIdentity }, attribute(designRepoMarkup.layerIdAttribute, id)],
    ]) };
    const stylesheet = postcss.parse(frame.stylesheet);
    flattenDesignNestedStyleRules(stylesheet);
    const prefix = stringify([[guard]]);
    const retain = (container: postcss.Container) => {
        let pending: postcss.Rule | undefined;
        // A retained group is already tied to the identities captured when it was written.
        // Leave it in place and preserve source order around newly scoped rules.
        for (const node of [...container.nodes ?? []]) {
            if (node.type !== 'rule' && node.type !== 'atrule') continue;
            const authoredRules: postcss.Rule[] = [];
            if (node.type === 'rule') {
                authoredRules.push(node);
            } else {
                node.walkRules(rule => { authoredRules.push(rule); });
            }
            if (authoredRules.some(hasRetainedDesignScope)) {
                if (node.type === 'atrule') retain(node);
                pending = undefined;
                continue;
            }
            if (!protectedIds.length) {
                node.remove();
                continue;
            }
            for (const rule of authoredRules) {
                try { rule.selector = parse(rule.selector).map(scopeDesignSelector).join(', '); }
                catch { rule.remove(); }
            }
            if (!node.parent || node.type === 'atrule' && !node.nodes?.length) {
                node.remove();
                continue;
            }
            if (!pending) {
                pending = postcss.rule({ selector: prefix });
                container.insertBefore(node, pending);
            }
            pending.append(node);
        }
    };
    retain(stylesheet);
    return stylesheet.toString();
}

function hasRetainedDesignScope(rule: postcss.Rule): boolean {
    try { return parse(rule.selector).some(selector => selector.some(isDesignScope)); }
    catch { return false; }
}


export function projectDesignFrameReferences(frame: DesignFrameV1, scope = frame.frameId, nodeId?: string): DesignFrameV1 {
    let cascade: ReadonlyMap<string, DesignStylesV1> | undefined;
    return projectDesignFrameReferenceScene(frame, scope, frame.stylesheet
        ? id => (cascade ??= inlineDesignCascade(frame)).get(id) : undefined,
        nodeId === undefined ? undefined : collectDesignLayerSubtree(frame.layerTree, nodeId));
}

function computeDesignCascade(frame: DesignFrameV1, stylesheet: postcss.Root): ReadonlyMap<string, DesignStylesV1> {
    return applyDesignCascadeRules(frame, extractCascadeRules(stylesheet).get(UNCONDITIONAL_CASCADE) ?? []);
}

type CascadeDeclaration = Readonly<{ weight: Specificity; value: string; order: number }>;

function matchDesignCascadeRules(
    rules: readonly ParsedCascadeRule[],
    domIndex: DesignDomIndex,
    lockedLayers?: ReadonlyMap<string, unknown>,
): Map<string, Map<string, CascadeDeclaration>> {
    const matchesById = new Map<string, Map<string, CascadeDeclaration>>();
    for (let r = 0; r < rules.length; r += 1) {
        const { selectors, decls } = rules[r]!;
        for (let i = 0; i < selectors.length; i += 1) {
            const { selector, cacheKey, normalWeight, importantWeight } = selectors[i]!;
            const { candidates, exact } = resolveSelectorCandidates(selector, domIndex);
            if (candidates.length === 0) continue;
            const matches = exact ? null : compileSelectorCached(cacheKey, selector);
            if (!exact && !matches) continue;
            for (let c = 0; c < candidates.length; c += 1) {
                const [id, element] = candidates[c]!;
                if (lockedLayers && !lockedLayers.has(id)) continue;
                if (matches && !matches(element)) continue;
                let properties = matchesById.get(id);
                if (!properties) {
                    properties = new Map();
                    matchesById.set(id, properties);
                }
                for (let d = 0; d < decls.length; d += 1) {
                    const declaration = decls[d]!;
                    const weight = declaration.important ? importantWeight : normalWeight;
                    const previous = properties.get(declaration.prop);
                    if (!previous || compare(previous.weight, weight) <= 0) {
                        properties.set(declaration.prop, { value: declaration.value, weight, order: declaration.order });
                    }
                }
            }
        }
    }
    return matchesById;
}

function compareCascadeDeclarations(a: CascadeDeclaration, b: CascadeDeclaration) {
    return compare(a.weight, b.weight) || a.order - b.order;
}

function addInlineCascadeDeclarations(properties: Map<string, CascadeDeclaration>, styles: DesignStylesV1) {
    let order = 0;
    for (const property in styles) {
        if (!Object.hasOwn(styles, property)) continue;
        if ((properties.get(property)?.weight[0] ?? 0) < 2) {
            properties.set(property, { value: styles[property]!, weight: [1, 0, 0, 0], order: order++ });
        }
    }
}

function applyDesignCascadeRules(
    frame: DesignFrameV1,
    rules: readonly ParsedCascadeRule[],
): ReadonlyMap<string, DesignStylesV1> {
    if (rules.length === 0) return inlineStylesOnly(frame);
    const domIndex = indexDesignDom(frame.layerTree, designStylesheetLayerIdAttribute(frame.stylesheet));
    const matchesById = matchDesignCascadeRules(rules, domIndex);
    const out = new Map<string, DesignStylesV1>();
    for (const id of domIndex.elements.keys()) {
        const layer = frame.layerTree.nodes[id]!;
        const properties = matchesById.get(id);
        if (layer.kind !== 'element') continue;
        if (!properties) {
            out.set(id, layer.styles);
            continue;
        }
        addInlineCascadeDeclarations(properties, layer.styles);
        // Emit lower precedence first so winning longhands can override shorthands.
        const ordered = [...properties].sort(([, a], [, b]) => compareCascadeDeclarations(a, b));
        const merged: DesignStylesV1 = {};
        for (const [property, declaration] of ordered) {
            merged[property] = declaration.value;
        }
        out.set(id, merged);
    }
    return out;
}

/** Compare matched winners with their conditions and relative precedence, independent of the current viewport. */
export function projectDesignStylesheetForLocks(frame: DesignFrameV1, lockedLayers: ReadonlyMap<string, unknown>) {
    const rules = getParsedCascadeRules(frame.stylesheet);
    const dom = rules.size ? indexDesignDom(frame.layerTree, designStylesheetLayerIdAttribute(frame.stylesheet)) : undefined;
    const unconditional = dom
        ? matchDesignCascadeRules(rules.get(UNCONDITIONAL_CASCADE) ?? [], dom, lockedLayers)
        : new Map<string, Map<string, CascadeDeclaration>>();
    const conditional = new Map<string, { condition: string; property: string; declaration: CascadeDeclaration }[]>();
    if (dom) {
        for (const [condition, group] of rules) {
            if (condition === UNCONDITIONAL_CASCADE) continue;
            for (const [id, properties] of matchDesignCascadeRules(group, dom, lockedLayers)) {
                let declarations = conditional.get(id);
                if (!declarations) {
                    declarations = [];
                    conditional.set(id, declarations);
                }
                for (const [property, declaration] of properties) {
                    declarations.push({ condition, property, declaration });
                }
            }
        }
    }
    const projection = new Map<string, [condition: string, property: string, value: string][]>();
    for (const id of lockedLayers.keys()) {
        const layer = frame.layerTree.nodes[id];
        if (layer?.kind !== 'element') continue;
        const properties = unconditional.get(id) ?? new Map<string, CascadeDeclaration>();
        addInlineCascadeDeclarations(properties, layer.styles);
        const declarations = [...properties].map(([property, declaration]) =>
            ({ condition: UNCONDITIONAL_CASCADE, property, declaration }));
        for (const entry of conditional.get(id) ?? []) {
            const unconditionalProperty = properties.get(entry.property);
            if (!unconditionalProperty || compareCascadeDeclarations(unconditionalProperty, entry.declaration) < 0) {
                declarations.push(entry);
            }
        }
        projection.set(id, declarations.sort((a, b) => compareCascadeDeclarations(a.declaration, b.declaration))
            .map(({ condition, property, declaration }) => [condition, property, declaration.value]));
    }
    return projection;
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
    creditStart: string;
    creditEnd(credit: ReturnType<typeof designMediaCreditParts>): string;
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
    rootsInSvg = false,
): string {
    const chunks: string[] = [];
    const pending: ({ id: string; insideSvg: boolean } | { close: string })[] = tree.roots.slice().reverse()
        .map(id => ({ id, insideSvg: rootsInSvg }));
    while (pending.length) {
        const step = pending.pop()!;
        if ('close' in step) {
            chunks.push(step.close);
            continue;
        }
        const { id, insideSvg } = step;
        const layer = tree.nodes[id]!;
        if (layer.kind === 'text') {
            chunks.push(serializer.text(layer.text));
            continue;
        }
        let attributes: Readonly<Record<string, string>> = layer.attributes;
        for (const name of EDITOR_ONLY_ATTRIBUTES) {
            if (!Object.hasOwn(attributes, name)) continue;
            const { [name]: _editorOnly, ...visible } = attributes;
            attributes = visible;
        }
        if (layer.assetId !== undefined && resolveAsset) {
            const attribute = layer.namespace === 'svg' && layer.tag === 'image' ? 'href' : 'src';
            attributes = { ...attributes, [attribute]: resolveAsset(layer.assetId) };
        }
        let close = serializer.end(layer);
        const credit = insideSvg ? [] : designMediaCreditParts(layer, readDesignUnsplashPhoto(layer));
        if (credit.length > 0) {
            chunks.push(serializer.creditStart);
            close += serializer.creditEnd(credit);
        }
        chunks.push(serializer.start(layer, id, attributes));
        if (isVoid(layer) || layer.children.length === 0) chunks.push(close);
        else {
            pending.push({ close });
            for (let index = layer.children.length - 1; index >= 0; index--) {
                pending.push({ id: layer.children[index]!, insideSvg: layer.namespace === 'svg' });
            }
        }
    }
    return chunks.join('');
}

const isVoid = (layer: ElementLayer) => layer.namespace === 'html' && designHtmlVoidTags.has(layer.tag);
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
    /** XML frame documents can host the scene inside an XHTML foreignObject. */
    rootsInHtml?: boolean;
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
        creditStart: '<figure style="margin:0">',
        creditEnd: parts => `<figcaption>${parts.map(({ text, href }) => href === undefined
            ? escape(text)
            : `<a${serializeDesignAttributes({ href, target: '_blank', rel: 'noopener noreferrer' }, escape)}>${escape(text)}</a>`).join('')}</figcaption></figure>`,
    }, designAssetResolver(options.assets), options.syntax === 'xml' && !options.rootsInHtml);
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
    options?: Media & Readonly<{ viewport: { width: number; height: number }; nodeId?: string }>,
): string {
    frame = projectDesignFrameReferences(frame, options?.referenceScope, options?.nodeId);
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
    const layerIdAttribute = preserveStylesheet ? designStylesheetLayerIdAttribute(frame.stylesheet) : undefined;
    const chunks = serializeDesignLayers(frame.layerTree, {
        text: value => `{${codeString(value)}}`,
        start(layer, id, attributes) {
            const markup = layerIdAttribute ? { ...attributes, [layerIdAttribute]: id } : attributes;
            return `<${layer.tag}${props(inline?.get(id) ?? layer.styles, markup)}${isVoid(layer) || layer.children.length === 0 ? ' />' : '>'}`;
        },
        end: layer => isVoid(layer) || layer.children.length === 0 ? '' : `</${layer.tag}>`,
        creditStart: '<figure style={{ margin: 0 }}>',
        creditEnd: parts => `<figcaption>${parts.map(({ text, href }) => href === undefined
            ? `{${codeString(text)}}`
            : `<a href={${codeString(href)}} target="_blank" rel="noopener noreferrer">{${codeString(text)}}</a>`).join('')}</figcaption></figure>`,
    }, options && designAssetResolver(options.assets));
    const dimensions: DesignStylesV1 = options ? { width: `${options.viewport.width}px`, height: `${options.viewport.height}px` } : {};
    const wrapper = props({
        position: 'relative', ...dimensions, ...(preserveStylesheet ? { 'container-type': 'size' } : {}), ...tokens, ...frame.styles,
    }, options ? { [DESIGN_FRAME_ATTRIBUTE]: '' } : {});
    const css = (options ? DESIGN_FRAME_BOX_SIZING_CSS + serializeDesignFontFaces(options) : '')
        + (preserveStylesheet ? serializeDesignStyleBlock(frame.stylesheet) : '');
    const typeImport = options ? "import type { CSSProperties } from 'react';\n\n" : '';
    const component = `<div${wrapper}>${chunks}</div>`;
    const body = css ? `<><style>{${codeString(css)}}</style>${component}</>` : component;
    return `${typeImport}export default function DesignFrame() {\n  return ${body};\n}\n`;
}
