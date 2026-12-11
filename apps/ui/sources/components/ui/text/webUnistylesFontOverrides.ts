export const HAPPIER_UI_FONT_SCALE_CSS_VAR = '--happier-ui-font-scale';
export const HAPPIER_UI_FONT_OVERRIDE_STYLE_ELEMENT_ID = 'happier-ui-font-scale-overrides';

export type UnistylesFontMetric = Readonly<{
    fontSize?: string;
    lineHeight?: string;
    letterSpacing?: string;
}>;

type UnistylesFontRule = Readonly<{
    selectorText: string;
    media: readonly string[];
    metric: UnistylesFontMetric;
    overrideCss: string;
}>;

const FONT_METRIC_CSS_TEXT_RE = /font|line-height|letter-spacing/i;
const PX_RE = /^\s*-?\d+(?:\.\d+)?px\s*$/;
const PX_TRIMMED_RE = /^-?\d+(?:\.\d+)?px$/;
const UNITLESS_TRIMMED_RE = /^-?\d+(?:\.\d+)?$/;
const BASE_OVERRIDE_CSS = `[data-happier-ui-font-scaling="disabled"] { ${HAPPIER_UI_FONT_SCALE_CSS_VAR}: 1; }\n`;

function isCssStyleRule(rule: CSSRule): rule is CSSStyleRule {
    return rule.type === 1;
}

function isCssGroupingRule(rule: CSSRule): rule is CSSGroupingRule {
    return 'cssRules' in rule && rule.type !== 1;
}

function isPx(value: string): boolean {
    return typeof value === 'string' && PX_RE.test(value);
}

function normalizeCssNumber(value: string): string | null {
    if (!value) return null;
    const trimmed = typeof value === 'string' ? value.trim() : String(value).trim();
    if (!trimmed) return null;
    if (PX_TRIMMED_RE.test(trimmed)) return trimmed;
    if (UNITLESS_TRIMMED_RE.test(trimmed)) return trimmed;
    return null;
}

function pickMetricFromRule(rule: CSSStyleRule): UnistylesFontMetric | null {
    const style = rule.style;
    const rawFontSize = style.fontSize !== undefined ? style.fontSize : style.getPropertyValue('font-size');
    const rawLineHeight = style.lineHeight !== undefined ? style.lineHeight : style.getPropertyValue('line-height');
    const rawLetterSpacing = style.letterSpacing !== undefined ? style.letterSpacing : style.getPropertyValue('letter-spacing');
    const fontSize = normalizeCssNumber(rawFontSize);
    const lineHeight = normalizeCssNumber(rawLineHeight);
    const letterSpacing = normalizeCssNumber(rawLetterSpacing);

    if (!fontSize && !lineHeight && !letterSpacing) return null;
    return {
        ...(fontSize ? { fontSize } : null),
        ...(lineHeight ? { lineHeight } : null),
        ...(letterSpacing ? { letterSpacing } : null),
    };
}

type IncrementalPublishBuffer = {
    pendingAppends: string[];
    needsFullRebuild: boolean;
};

function collectRuleFontMetrics(
    rule: CSSRule,
    cache: Map<string, UnistylesFontRule>,
    observeRule?: (rule: CSSRule) => void,
    publishBuffer?: IncrementalPublishBuffer,
): number {
    observeRule?.(rule);
    let added = 0;
    if (isCssStyleRule(rule)) {
        const selectorText = rule.selectorText ?? '';
        if (!selectorText.includes('unistyles_')) return 0;
        const metric = pickMetricFromRule(rule);
        if (!metric) return 0;
        // Unistyles emits responsive metrics under @media, and child styles as
        // `.unistyles_hash_child > *`. Keep that exact CSS scope in the override.
        const media: string[] = [];
        for (let parent = rule.parentRule; parent; parent = parent.parentRule) {
            if (parent.type === 4) media.unshift((parent as CSSMediaRule).conditionText);
        }
        const key = media.length === 0 ? selectorText : `${media.join('\u0000')}\u0001${selectorText}`;
        const previous = cache.get(key)?.metric;
        if (!previous || previous.fontSize !== metric.fontSize || previous.lineHeight !== metric.lineHeight
            || previous.letterSpacing !== metric.letterSpacing) {
            const overrideCss = buildOverrideRule({ selectorText, media, metric });
            cache.set(key, { selectorText, media, metric, overrideCss });
            if (publishBuffer) {
                if (previous) {
                    publishBuffer.needsFullRebuild = true;
                } else if (overrideCss) {
                    publishBuffer.pendingAppends.push(overrideCss);
                }
            }
            added++;
        }
    } else if (isCssGroupingRule(rule)) {
        const children = rule.cssRules;
        for (let i = 0; i < children.length; i += 1) {
            added += collectRuleFontMetrics(children[i]!, cache, observeRule, publishBuffer);
        }
    }
    return added;
}

function collectSheetFontMetrics(
    sheet: CSSStyleSheet,
    cache: Map<string, UnistylesFontRule>,
    observeRule?: (rule: CSSRule) => void,
    publishBuffer?: IncrementalPublishBuffer,
): number {
    try {
        const rules = sheet.cssRules;
        let added = 0;
        for (let i = 0; i < rules.length; i += 1) {
            added += collectRuleFontMetrics(rules[i]!, cache, observeRule, publishBuffer);
        }
        return added;
    } catch {
        // Cross-origin sheets can be inaccessible; they were never admitted font sources.
        return 0;
    }
}

function scanDocumentForUnistylesFontMetrics(
    document: Document,
    cache: Map<string, UnistylesFontRule>,
    observeRule?: (rule: CSSRule) => void,
): number {
    let added = 0;
    const sheets = document.styleSheets;
    for (let i = 0; i < sheets.length; i += 1) {
        added += collectSheetFontMetrics(sheets[i]!, cache, observeRule);
    }

    return added;
}

function ensureOverrideStyleElement(document: Document): HTMLStyleElement {
    const existing = document.getElementById(HAPPIER_UI_FONT_OVERRIDE_STYLE_ELEMENT_ID);
    if (existing && existing.tagName.toLowerCase() === 'style') {
        return existing as HTMLStyleElement;
    }

    const style = document.createElement('style');
    style.id = HAPPIER_UI_FONT_OVERRIDE_STYLE_ELEMENT_ID;
    style.setAttribute?.('data-happier', 'ui-font-scale-overrides');
    style.textContent = `[data-happier-ui-font-scaling="disabled"] { ${HAPPIER_UI_FONT_SCALE_CSS_VAR}: 1; }\n`;
    document.head.appendChild(style);
    return style;
}

/**
 * A pixel line height beside a pixel font size, as a multiple of that font size.
 *
 * The browser's minimum font size enlarges the font but not a `px` or `em` line
 * height, so stacked lines overlapped; a unitless line height follows the font
 * the browser actually uses. Rounding up at the sixth decimal keeps the exact
 * pixel line at the specified size, where the plain quotient lands 1/64 px short.
 */
export function relativeLineHeight(metric: UnistylesFontMetric): string | null {
    if (!metric.fontSize || !metric.lineHeight || !isPx(metric.fontSize) || !isPx(metric.lineHeight)) return null;
    const fontSize = parseFloat(metric.fontSize);
    if (!(fontSize > 0)) return null;
    return String(Math.ceil((parseFloat(metric.lineHeight) / fontSize) * 1e6) / 1e6);
}

function buildOverrideRule({ selectorText, media, metric }: Omit<UnistylesFontRule, 'overrideCss'>): string {
    const parts: string[] = [];
    if (metric.fontSize) {
        parts.push(`font-size: calc(${metric.fontSize} * var(${HAPPIER_UI_FONT_SCALE_CSS_VAR})) !important;`);
    }
    const lineHeightRatio = relativeLineHeight(metric);
    if (lineHeightRatio) {
        parts.push(`line-height: ${lineHeightRatio} !important;`);
    } else if (metric.lineHeight) {
        parts.push(`line-height: calc(${metric.lineHeight} * var(${HAPPIER_UI_FONT_SCALE_CSS_VAR})) !important;`);
    }
    if (metric.letterSpacing) {
        parts.push(`letter-spacing: calc(${metric.letterSpacing} * var(${HAPPIER_UI_FONT_SCALE_CSS_VAR})) !important;`);
    }
    if (parts.length === 0) return '';
    let rule = `${selectorText} { ${parts.join(' ')} }`;
    for (const condition of [...media].reverse()) rule = `@media ${condition} { ${rule} }`;
    return `${rule}\n`;
}

function syncOverrideStyleElement(
    styleEl: HTMLStyleElement,
    cache: Map<string, UnistylesFontRule>,
    lastPublished?: { css: string },
): number {
    const parts: string[] = [BASE_OVERRIDE_CSS];
    let appended = 0;

    for (const fontRule of cache.values()) {
        const rule = fontRule.overrideCss;
        if (!rule) continue;
        parts.push(rule);
        appended += 1;
    }

    const next = parts.length === 1 ? parts[0]! : parts.join('');
    if (lastPublished) {
        if (next !== lastPublished.css) {
            styleEl.textContent = next;
            lastPublished.css = next;
        }
    } else if (next !== styleEl.textContent) {
        styleEl.textContent = next;
    }

    return appended;
}

export function setRootCssVar(document: Document, scale: number): void {
    const root = document.documentElement;
    if (!root?.style?.setProperty) return;
    const value =
        typeof scale === 'number' && Number.isFinite(scale)
            ? String(scale)
            : '1';
    root.style.setProperty(HAPPIER_UI_FONT_SCALE_CSS_VAR, value);
}

type FontObservation = { consumers: number; stop: () => void };
const fontObservations = new WeakMap<Document, FontObservation>();

/** App and embed roots share one document's CSS observation, not a frame clock. */
export function observeDocumentUnistylesFontMetrics(document: Document): () => void {
    let observation = fontObservations.get(document);
    if (!observation) {
        const cache = new Map<string, UnistylesFontRule>();
        const override = ensureOverrideStyleElement(document);
        const lastPublished = { css: override.textContent ?? BASE_OVERRIDE_CSS };
        let active = true;
        let publicationPending = false;
        const publishBuffer: IncrementalPublishBuffer = {
            pendingAppends: [],
            needsFullRebuild: false,
        };
        const flushPublishedOverrides = () => {
            if (publishBuffer.needsFullRebuild) {
                publishBuffer.needsFullRebuild = false;
                publishBuffer.pendingAppends.length = 0;
                syncOverrideStyleElement(override, cache, lastPublished);
                return;
            }
            const pendingCount = publishBuffer.pendingAppends.length;
            if (pendingCount === 0) return;
            const chunk = pendingCount === 1 ? publishBuffer.pendingAppends[0]! : publishBuffer.pendingAppends.join('');
            publishBuffer.pendingAppends.length = 0;
            if (!chunk) return;
            if (typeof override.appendChild === 'function' && typeof document.createTextNode === 'function') {
                override.appendChild(document.createTextNode(chunk));
                lastPublished.css += chunk;
            } else {
                syncOverrideStyleElement(override, cache, lastPublished);
            }
        };
        const publishAdded = (added: number) => {
            if (added === 0 || publicationPending) return;
            publicationPending = true;
            // Preserve one publication for a synchronous CSS burst, before paint,
            // without allocating a frame or rescanning unrelated stylesheets.
            queueMicrotask(() => {
                publicationPending = false;
                if (active) flushPublishedOverrides();
            });
        };
        const refreshElement = (element: Element) => {
            if (element === override) return;
            if (element.tagName === 'STYLE' || element.tagName === 'LINK') {
                const sheet = (element as HTMLStyleElement | HTMLLinkElement).sheet;
                if (sheet) publishAdded(collectSheetFontMetrics(sheet, cache, observeRule, publishBuffer));
            }
        };
        const restorers: (() => void)[] = [];
        const patched = new WeakSet<object>();
        const patchedInsertRuleProtos = new WeakSet<object>();
        const patchedCssTextProtos = new WeakSet<object>();
        // CSSOM writes do not emit DOM mutations. Unistyles inserts empty nested
        // rules and then fills cssText; observe those same boundaries as well.
        const patchProperty = (
            target: object,
            key: 'insertRule' | 'cssText',
            patchedProtos: WeakSet<object>,
            wrap: (descriptor: PropertyDescriptor) => PropertyDescriptor,
        ) => {
            const targetProto = Object.getPrototypeOf(target);
            if (targetProto && targetProto !== Object.prototype && patchedProtos.has(targetProto)) return;
            let owner: object | null = target;
            while (owner && !Object.getOwnPropertyDescriptor(owner, key)) owner = Object.getPrototypeOf(owner);
            if (!owner) return;
            if (patched.has(owner)) {
                if (owner !== target && targetProto && targetProto !== Object.prototype) patchedProtos.add(targetProto);
                return;
            }
            const descriptor = Object.getOwnPropertyDescriptor(owner, key)!;
            const next = wrap(descriptor);
            Object.defineProperty(owner, key, next);
            patched.add(owner);
            if (owner !== target && targetProto && targetProto !== Object.prototype) patchedProtos.add(targetProto);
            const propertyOwner = owner;
            restorers.push(() => {
                const current = Object.getOwnPropertyDescriptor(propertyOwner, key);
                if (current?.value === next.value && current?.set === next.set) Object.defineProperty(propertyOwner, key, descriptor);
            });
        };
        let styleDeclarationProtoPatched = false;
        const wrapInsertRule = (descriptor: PropertyDescriptor): PropertyDescriptor => ({
            ...descriptor,
            value: function (this: CSSStyleSheet | CSSGroupingRule, rule: string, index = 0) {
                const result = (descriptor.value as CSSStyleSheet['insertRule']).call(this, rule, index);
                if (!active) return result;
                if (typeof rule === 'string' && !rule.includes('@')) {
                    if (!rule.includes('unistyles_')) return result;
                    if (styleDeclarationProtoPatched && !FONT_METRIC_CSS_TEXT_RE.test(rule)) return result;
                }
                publishAdded(collectRuleFontMetrics(this.cssRules[result]!, cache, observeRule, publishBuffer));
                return result;
            },
        });
        const wrapCssText = (descriptor: PropertyDescriptor): PropertyDescriptor => ({
            ...descriptor,
            set: function (this: CSSStyleDeclaration, value: string) {
                descriptor.set!.call(this, value);
                if (!active) return;
                if (typeof value === 'string' && !FONT_METRIC_CSS_TEXT_RE.test(value)) return;
                if (this.parentRule) publishAdded(collectRuleFontMetrics(this.parentRule, cache, undefined, publishBuffer));
            },
        });
        const observeInsertions = (target: object) => patchProperty(target, 'insertRule', patchedInsertRuleProtos, wrapInsertRule);
        const observeRule = (rule: CSSRule) => {
            if (isCssGroupingRule(rule)) {
                const proto = Object.getPrototypeOf(rule);
                if (proto && patchedInsertRuleProtos.has(proto)) return;
                observeInsertions(rule);
            } else if (isCssStyleRule(rule)) {
                const style = rule.style;
                const proto = style ? Object.getPrototypeOf(style) : null;
                if (proto && patchedCssTextProtos.has(proto)) return;
                if (rule.selectorText.includes('unistyles_')) {
                    patchProperty(style, 'cssText', patchedCssTextProtos, wrapCssText);
                    if (proto && patchedCssTextProtos.has(proto)) {
                        styleDeclarationProtoPatched = true;
                    }
                }
            }
        };
        const sheetPrototype = document.defaultView?.CSSStyleSheet?.prototype;
        if (sheetPrototype) observeInsertions(sheetPrototype);
        scanDocumentForUnistylesFontMetrics(document, cache, observeRule);
        syncOverrideStyleElement(override, cache, lastPublished);

        const Observer = document.defaultView?.MutationObserver;
        const observer = Observer ? new Observer(records => {
            for (const record of records) {
                const element = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement;
                if (element) refreshElement(element);
                for (const node of Array.from(record.addedNodes)) {
                    if (node.nodeType === 1) refreshElement(node as Element);
                }
            }
        }) : null;
        observer?.observe(document.head, { childList: true, subtree: true, characterData: true });
        const onLoad = (event: Event) => {
            if (event.target && 'nodeType' in event.target && event.target.nodeType === 1) refreshElement(event.target as Element);
        };
        document.head.addEventListener('load', onLoad, true);
        observation = { consumers: 0, stop: () => {
            active = false;
            observer?.disconnect();
            document.head.removeEventListener('load', onLoad, true);
            for (const restore of restorers.reverse()) restore();
        } };
        fontObservations.set(document, observation);
    }
    observation.consumers++;
    const retained = observation;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        if (--retained.consumers === 0) {
            retained.stop();
            fontObservations.delete(document);
        }
    };
}
