import type { ThemeStylesheetInput, ThemeStylesheetResult } from './themeStylesheet';
import { resolveThemeCssResourceAtRule, themeCssResourceRejection } from './themeCssResourcePolicy';

type Stripping = ThemeStylesheetResult['stripped'][number];
type RuleContainer = Readonly<{ cssRules: CSSRuleList; deleteRule: (index: number) => void }>;
type StyledRule = CSSRule & Readonly<{ style: CSSStyleDeclaration }>;
type NestedStyleRule = StyledRule & Readonly<{ cssRules?: CSSRuleList; deleteRule?: (index: number) => void }>;

let installed: CSSStyleSheet | null = null;
let fallback: HTMLStyleElement | null = null;
let personalStyle: HTMLStyleElement | null = null;
let previousPersonal = '';
let previousSource: string | null = null;
let previousResult: ThemeStylesheetResult | null = null;
let previousSheet: CSSStyleSheet | null = null;
let activeCss: string | null = null;
const subscribers = new Set<() => void>();

/** Whether either layer is attached. The CSS snapshot below contains only shareable theme CSS. */
export const hasAppliedThemeStylesheet = (): boolean => activeCss !== null || personalStyle !== null;
export const getThemeStylesheetCss = (): string | null => activeCss;
export function subscribeThemeStylesheet(listener: () => void): () => void {
    subscribers.add(listener);
    return () => { subscribers.delete(listener); };
}
function publishCss(css: string | null, wasApplied: boolean): void {
    const cssChanged = css !== activeCss;
    activeCss = css;
    if (cssChanged || wasApplied !== hasAppliedThemeStylesheet()) {
        for (const listener of subscribers) listener();
    }
}

function sanitizeThemeSheet(sheet: CSSStyleSheet, stripped: Stripping[]): void {
    const reject = (value: string) => themeCssResourceRejection(value, 'shareable');
    const declarations = (rule: StyledRule): void => {
        for (const property of Array.from(rule.style)) {
            const reason = reject(rule.style.getPropertyValue(property));
            if (!reason) continue;
            stripped.push({ reason, rule: rule.cssText, property });
            rule.style.removeProperty(property);
        }
        // A shorthand holding var() leaves its longhands pending substitution, so CSSOM
        // reports them empty above. The block text keeps such shorthands verbatim.
        if (!reject(rule.style.cssText)) return;
        for (const [, property] of rule.style.cssText.matchAll(/(?:^|;)\s*(-?[a-zA-Z][-a-zA-Z]*)\s*:/g)) {
            const reason = reject(rule.style.getPropertyValue(property));
            if (!reason) continue;
            stripped.push({ reason, rule: rule.cssText, property });
            rule.style.removeProperty(property);
        }
        const reason = reject(rule.style.cssText);
        if (!reason) return;
        stripped.push({ reason, rule: rule.cssText });
        rule.style.cssText = '';
    };
    let namespaced = false;
    const walk = (container: RuleContainer): void => {
        for (let index = container.cssRules.length - 1; index >= 0; index--) {
            const rule = container.cssRules[index];
            const kind = rule.constructor.name;
            if (kind === 'CSSStyleRule') {
                const styleRule = rule as CSSStyleRule & NestedStyleRule;
                const reason = reject(styleRule.selectorText);
                if (reason) { stripped.push({ reason, rule: rule.cssText }); container.deleteRule(index); continue; }
                declarations(styleRule);
                if (styleRule.cssRules && styleRule.deleteRule) {
                    walk({ cssRules: styleRule.cssRules, deleteRule: (childIndex) => styleRule.deleteRule!(childIndex) });
                }
                continue;
            }
            if (kind === 'CSSNestedDeclarations') { declarations(rule as StyledRule); continue; }
            if (kind === 'CSSKeyframesRule') {
                const frames = rule as CSSKeyframesRule;
                if (reject(frames.name)) {
                    stripped.push({ reason: 'resource-prelude', rule: rule.cssText }); container.deleteRule(index); continue;
                }
                for (let frameIndex = frames.cssRules.length - 1; frameIndex >= 0; frameIndex--) {
                    const frame = frames.cssRules[frameIndex] as CSSKeyframeRule;
                    if (frame.constructor.name !== 'CSSKeyframeRule' || reject(frame.keyText)) {
                        stripped.push({ reason: 'unsupported-keyframe', rule: frame.cssText });
                        frames.deleteRule(frame.keyText);
                    } else declarations(frame);
                }
                continue;
            }
            if (kind === 'CSSPropertyRule') {
                const property = rule as CSSRule & Readonly<{ initialValue: string | null }>;
                if (!property.initialValue || !reject(property.initialValue)) continue;
                stripped.push({ reason: 'resource-initial-value', rule: rule.cssText }); container.deleteRule(index); continue;
            }
            if (kind === 'CSSMediaRule' || kind === 'CSSSupportsRule' || kind === 'CSSContainerRule'
                || kind === 'CSSLayerBlockRule' || kind === 'CSSStartingStyleRule') {
                const prelude = rule.cssText.slice(0, rule.cssText.indexOf('{'));
                const reason = reject(prelude);
                if (reason) { stripped.push({ reason, rule: rule.cssText }); container.deleteRule(index); continue; }
                walk(rule as CSSGroupingRule);
                continue;
            }
            if (kind === 'CSSLayerStatementRule' && !reject(rule.cssText)) continue;
            if (kind === 'CSSNamespaceRule' && container === sheet) {
                // A namespace rule cannot be deleted while other rules follow it; the sheet is rebuilt below.
                stripped.push({ reason: 'unsupported-rule', rule: rule.cssText });
                namespaced = true;
                continue;
            }
            const name = /^@([^\s({;]+)/.exec(rule.cssText)?.[1];
            stripped.push({ reason: (name && resolveThemeCssResourceAtRule(name, 'shareable')) || 'unsupported-rule', rule: rule.cssText });
            container.deleteRule(index);
        }
    };
    walk(sheet);
    if (!namespaced) return;
    namespaced = false;
    sheet.replaceSync(Array.from(sheet.cssRules, (rule) => rule.constructor.name === 'CSSNamespaceRule' ? '' : rule.cssText).join('\n'));
    walk(sheet);
}

/**
 * `GlassSurface` paints a surface's material on a layer above the surface's own background. Where a rule
 * gives a surface a background, that layer lets it show; its blur and every other surface stay as they are.
 */
const CLEAR_SURFACE_MATERIAL = `& > [data-happy-glass-backdrop], & > [data-happy-glass-reach] > [data-happy-glass-backdrop] {
    background: none !important; }`;

function showAuthoredBackgrounds(container: Readonly<{ cssRules: CSSRuleList }> | null | undefined): void {
    for (const rule of Array.from(container?.cssRules ?? [])) {
        if (rule.constructor.name === 'CSSKeyframesRule') continue;
        const nested = rule as NestedStyleRule;
        if (nested.cssRules) showAuthoredBackgrounds(nested as Readonly<{ cssRules: CSSRuleList }>);
        if (rule.constructor.name === 'CSSStyleRule' && /(?:^|[;\s])background(?:-color|-image)?\s*:/.test(nested.style.cssText)) {
            (rule as CSSStyleRule).insertRule?.(CLEAR_SURFACE_MATERIAL, nested.cssRules?.length ?? 0);
        }
    }
}

export function applyThemeStylesheet(prepared: ThemeStylesheetInput | null, _mode: 'light' | 'dark'): ThemeStylesheetResult {
    // Unistyles owns the root mode class, including when no custom stylesheet is selected.
    if (typeof document === 'undefined') return { available: false, stripped: [], error: 'CSS is unavailable in this runtime' };
    const wasApplied = hasAppliedThemeStylesheet();
    if (prepared === null) {
        if (installed) document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== installed);
        fallback?.remove();
        personalStyle?.remove();
        installed = null;
        fallback = null;
        personalStyle = null;
        previousPersonal = '';
        previousSource = null;
        previousResult = null;
        previousSheet = null;
        publishCss(null, wasApplied);
        return { available: true, stripped: [] };
    }
    const personal = prepared.personal ?? '';
    if (prepared.source === previousSource && personal === previousPersonal && previousResult) {
        return previousResult;
    }
    let result: ThemeStylesheetResult;
    let sanitizedText: string;
    try {
        if (prepared.source && (typeof CSSStyleSheet === 'undefined' || typeof CSSStyleSheet.prototype.replaceSync !== 'function')) {
            return { available: false, stripped: [], error: 'This engine has no inert CSS parser' };
        }
        const cached = prepared.source === previousSource ? previousResult : null;
        const candidate = cached ? previousSheet : prepared.source ? new CSSStyleSheet() : null;
        const stripped: Stripping[] = [];
        if (candidate && !cached) {
            candidate.replaceSync(prepared.source);
            sanitizeThemeSheet(candidate, stripped);
        }
        sanitizedText = cached?.sanitizedCss ?? (candidate ? Array.from(candidate.cssRules, (rule) => rule.cssText).join('\n') : '');
        if (!cached) showAuthoredBackgrounds(candidate);
        let adopted = false;
        if (!personal && candidate && 'adoptedStyleSheets' in document) {
            try {
                document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter((sheet) => sheet !== installed), candidate];
                adopted = true;
            } catch { /* A WebView may parse constructable sheets without supporting adoption. */ }
        }
        if (adopted) {
            installed = candidate;
            fallback?.remove();
            fallback = null;
        } else {
            if (installed) document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => sheet !== installed);
            installed = null;
            if (sanitizedText && (!fallback || !cached)) {
                const next = document.createElement('style');
                next.dataset.happierTheme = '';
                next.textContent = sanitizedText;
                document.head.insertBefore(next, personalStyle);
                showAuthoredBackgrounds(next.sheet);
                fallback?.remove();
                fallback = next;
            } else if (!sanitizedText) {
                fallback?.remove();
                fallback = null;
            }
        }
        // Imports must precede ordinary rules within their sheet. The personal node
        // follows the sanitized theme node, including when a theme changes underneath it.
        if (personal !== previousPersonal) {
            const next = personal ? document.createElement('style') : null;
            if (next) {
                next.dataset.happierTheme = '';
                next.textContent = personal;
                document.head.append(next);
                showAuthoredBackgrounds(next.sheet);
            }
            personalStyle?.remove();
            personalStyle = next;
        }
        previousSource = prepared.source;
        previousPersonal = personal;
        previousSheet = candidate;
        result = cached ?? { available: true, sanitizedCss: sanitizedText, stripped };
        previousResult = result;
    } catch (error) {
        // A transient editing failure keeps the previous sheet and its appearance.
        return { available: false, stripped: [], error: error instanceof Error ? error.message : 'CSS could not be applied' };
    }
    publishCss(sanitizedText || null, wasApplied);
    return result;
}
