/** @moduleRealm browser */
import type { PluginUiThemeV1 } from './hostApi.js';

/**
 * The `--happier-plugin-*` custom-property projection of the semantic theme
 * (§3.3), for a hosted-web surface.
 *
 * A hosted-web surface runs in its own isolated realm, so the host cannot inject
 * styles into it — only the guest can apply them, and only from the snapshot the
 * host negotiated. This is that projection: pure data in, `custom property ->
 * value` out, with no DOM access, so it is testable and reusable by an author
 * who wants to write the variables somewhere other than a style declaration.
 *
 * Every name derives mechanically from the theme's own field names, so a theme
 * field added at the Protocol owner reaches the variables without a second
 * hand-maintained mapping.
 */
const frozenThemeVariables = new WeakMap<PluginUiThemeV1, Readonly<Record<string, string>>>();
const KEBAB_CASE_PATTERN = /([a-z0-9])([A-Z])/gu;
const kebabCaseCache = new Map<string, string>();
const KEBAB_CASE_CACHE_MAX_ENTRIES = 256;

export function buildPluginUiThemeCssVariables(
    theme: PluginUiThemeV1,
): Readonly<Record<string, string>> {
    const isFrozen = Object.isFrozen(theme);
    if (isFrozen) {
        const cached = frozenThemeVariables.get(theme);
        if (cached) return cached;
    }
    const variables: Record<string, string> = {};
    for (const [name, value] of Object.entries(theme.colors)) {
        variables[`--happier-plugin-color-${toKebabCase(name)}`] = value;
    }
    for (const [name, value] of Object.entries(theme.spacing)) {
        variables[`--happier-plugin-spacing-${toKebabCase(name)}`] = `${value}px`;
    }
    for (const [name, value] of Object.entries(theme.radii)) {
        variables[`--happier-plugin-radius-${toKebabCase(name)}`] = `${value}px`;
    }
    for (const [style, values] of Object.entries(theme.typography)) {
        const prefix = `--happier-plugin-text-${toKebabCase(style)}`;
        variables[`${prefix}-size`] = `${values.fontSize}px`;
        variables[`${prefix}-line-height`] = `${values.lineHeight}px`;
        if ('fontWeight' in values && typeof values.fontWeight === 'string') {
            variables[`${prefix}-weight`] = values.fontWeight;
        }
        if ('fontFamily' in values && typeof values.fontFamily === 'string') {
            variables[`${prefix}-family`] = values.fontFamily;
        }
    }
    const frozen = Object.freeze(variables);
    if (isFrozen) {
        frozenThemeVariables.set(theme, frozen);
    }
    return frozen;
}

/** The minimal element surface this helper needs, so it is testable without a DOM. */
export interface PluginUiThemeVariableTarget {
    readonly style: Readonly<{ setProperty(property: string, value: string): void }>;
}

const appliedVariables = new WeakMap<PluginUiThemeVariableTarget, Readonly<Record<string, string>>>();

/**
 * Write the theme onto an element (normally `document.documentElement`).
 *
 * Replace this helper's previous projection, clearing optional values removed
 * by a later snapshot. Unrelated context publications produce no style writes.
 */
export function applyPluginUiThemeCssVariables(
    theme: PluginUiThemeV1,
    target: PluginUiThemeVariableTarget,
): void {
    const next = buildPluginUiThemeCssVariables(theme);
    const previous = appliedVariables.get(target);
    if (previous === next) return;
    if (previous) {
        for (const property of Object.keys(previous)) {
            if (!(property in next)) target.style.setProperty(property, '');
        }
    }
    for (const [property, value] of Object.entries(next)) {
        if (previous?.[property] !== value) target.style.setProperty(property, value);
    }
    appliedVariables.set(target, next);
}

function toKebabCase(value: string): string {
    const cached = kebabCaseCache.get(value);
    if (cached !== undefined) return cached;
    const converted = value.replace(KEBAB_CASE_PATTERN, '$1-$2').toLowerCase();
    if (kebabCaseCache.size < KEBAB_CASE_CACHE_MAX_ENTRIES) {
        kebabCaseCache.set(value, converted);
    }
    return converted;
}
