import * as React from 'react';
import { THEME_SURFACE_REGISTRY, themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { INLINE_REFERENCE_HREF_PREFIX_V1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { Platform, type StyleProp, type TextStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useIconSvgCssUrlReader } from '@/components/ui/icons/iconSvgMarkup';
import { readReferenceChipAgentMarkCssUrl, resolveReferenceChipIconName } from '@/components/ui/referenceChip/referenceChipIcon';
import { referenceChipLinkRule, type ReferenceChipInks } from '@/components/ui/referenceChip/referenceChipStyles';
import { nativeReferenceChipColor, nativeReferenceChipGlyph } from '@/components/ui/referenceChip/nativeReferenceChip';
import { NATIVE_REFERENCE_CHIP_ANATOMY } from '@/components/ui/forms/multiTextInputTypography';
import { Typography } from '@/constants/Typography';
import { EnrichedMarkdownText, type EnrichedMarkdownTextProps } from 'react-native-enriched-markdown';
import { useHappierTextSelectability } from '@happier-dev/plugin-ui/presentation';

import { resolveEnrichedMarkdownMd4cFlags } from './enrichedMarkdownConstants';
import {
    normalizeMarkdownLinkUrl,
    openMarkdownLinkUrl,
    sanitizeEnrichedMarkdownWithInlineReferences,
} from './enrichedMarkdownLinkHandling';
import {
    readMarkdownInlineReferenceTarget,
    type MarkdownInlineReference,
    type MarkdownInlineReferences,
} from '../markdownInlineReferences';
import { useEnrichedMarkdownRuntimeStatus } from './preloadEnrichedMarkdownRuntime';
import { hasMarkdownEntity } from '../markdownEntities';
import { prepareEnrichedMarkdownEntities } from './prepareEnrichedMarkdownEntities';
import { resolveEnrichedMarkdownFlavor } from './resolveEnrichedMarkdownFlavor';
import { useEnrichedMarkdownStyle, type EnrichedMarkdownStyleBundle } from './useEnrichedMarkdownStyle';
import { isAssistantMarkdownProfile, type MarkdownRenderingProfile } from '../rendering/MarkdownRenderingProfile';
import {
    resolveStreamingTextRevealConfig,
    type StreamingTextRevealPreset,
} from '../streaming/streamingTextRevealConfig';
import { useWebRevealStyleInsertion } from '../streaming/useWebRevealStyleInsertion';
import { MarkdownWorkspaceFileLinksContext } from '../rendering/MarkdownLinkPolicyContext';
import { useMarkdownAppLinkOpener } from './useMarkdownAppLinkOpener';

const ENRICHED_REVEAL_STYLE_ID = 'happier-streaming-enriched-markdown-reveal-style';
const ENRICHED_DIRECTION_STYLE_ID = 'happier-enriched-markdown-direction-style';
const PROSE_DIRECTION_ATTRIBUTES = {
    paragraph: { dir: 'auto' },
    heading: { dir: 'auto' },
    quote: { dir: 'auto' },
    list: { dir: 'auto' },
};
// Registry-derived once, shared by every assistant render and streamed append.
const ASSISTANT_ELEMENT_ATTRIBUTES = Object.fromEntries(
    Object.keys(THEME_SURFACE_REGISTRY['assistant-text'].parts)
        .filter(part => part !== 'root')
        .map(part => [part, {
            ...PROSE_DIRECTION_ATTRIBUTES[part as keyof typeof PROSE_DIRECTION_ATTRIBUTES],
            'data-surface': 'assistant-text', 'data-part': part, 'data-state': 'default',
        }]),
);
const ENRICHED_REVEAL_DURATION_VAR = '--happier-streaming-enriched-markdown-duration';
const ENRICHED_REVEAL_EASING_VAR = '--happier-streaming-enriched-markdown-easing';
const ENRICHED_REVEAL_TRANSLATE_Y_VAR = '--happier-streaming-enriched-markdown-y';
const ENRICHED_LEADING_MARGIN_STYLE_ID = 'happier-enriched-markdown-leading-margin-style';
const ENRICHED_WIDGET_STYLE_ID = 'happier-enriched-markdown-widget-style';

let enrichedRevealStyleInjected = false;
let enrichedLeadingMarginStyleInjected = false;
let enrichedWidgetStyleInjected = false;

function injectEnrichedDirectionStyle(): void {
    if (typeof document === 'undefined' || document.getElementById(ENRICHED_DIRECTION_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = ENRICHED_DIRECTION_STYLE_ID;
    style.textContent = '[data-happier-enriched-markdown-profile] :is(pre, code) { direction: ltr; unicode-bidi: isolate; }';
    document.head.appendChild(style);
}

/** Style the incumbent task checkbox; keep its native input semantics and keyboard focus. */
function injectEnrichedWidgetStyle(): void {
    if (enrichedWidgetStyleInjected || Platform.OS !== 'web' || typeof document === 'undefined') return;
    enrichedWidgetStyleInjected = true;
    if (document.getElementById(ENRICHED_WIDGET_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = ENRICHED_WIDGET_STYLE_ID;
    const scope = '[data-happier-enriched-markdown-profile="widget"]';
    const task = `${scope} li:has(> span > input[type="checkbox"]) > span`;
    style.textContent = [
        `${scope} { min-width: 0; }`,
        `${task} { display: flex; flex: 1; min-width: 0; align-items: flex-start; gap: 8px; }`,
        `${task} > input { appearance: none; flex-shrink: 0; margin: 2px 0 0 !important; border: 1px solid var(--happier-widget-check-border); background: transparent; position: relative; }`,
        `${task} > input:checked { background: var(--happier-widget-check-fill); border-color: var(--happier-widget-check-fill); }`,
        `${task} > input:checked::after { content: ""; position: absolute; width: 25%; height: 50%; left: 35%; top: 12%; border: solid var(--happier-widget-check-mark); border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); }`,
        `@media (forced-colors: active) { ${task} > input { appearance: auto; } ${task} > input::after { display: none; } }`,
    ].join('\n');
    document.head.appendChild(style);
}

function injectEnrichedRevealStyle(): void {
    if (enrichedRevealStyleInjected || Platform.OS !== 'web') return;
    if (typeof document === 'undefined') return;

    enrichedRevealStyleInjected = true;
    if (document.getElementById(ENRICHED_REVEAL_STYLE_ID)) return;

    const style = document.createElement('style');
    style.id = ENRICHED_REVEAL_STYLE_ID;
    style.textContent = [
        '@keyframes happierStreamingEnrichedMarkdownReveal {',
        `  from { opacity: 0; transform: translateY(var(${ENRICHED_REVEAL_TRANSLATE_Y_VAR}, 2px)); }`,
        '  to { opacity: 1; transform: translateY(0); }',
        '}',
        '[data-happier-enriched-markdown-reveal="text"] {',
        '  animation-name: happierStreamingEnrichedMarkdownReveal;',
        `  animation-duration: var(${ENRICHED_REVEAL_DURATION_VAR}, 150ms);`,
        `  animation-timing-function: var(${ENRICHED_REVEAL_EASING_VAR}, ease-out);`,
        '  animation-fill-mode: both;',
        '  display: inline-block;',
        '}',
        '@media (prefers-reduced-motion: reduce) {',
        '  [data-happier-enriched-markdown-reveal="text"] {',
        '    animation: none !important;',
        '    opacity: 1 !important;',
        '    transform: none !important;',
        '  }',
        '}',
    ].join('\n');
    document.head.appendChild(style);
}

function injectEnrichedLeadingMarginStyle(): void {
    if (enrichedLeadingMarginStyleInjected || Platform.OS !== 'web') return;
    if (typeof document === 'undefined') return;

    enrichedLeadingMarginStyleInjected = true;
    if (document.getElementById(ENRICHED_LEADING_MARGIN_STYLE_ID)) return;

    const style = document.createElement('style');
    style.id = ENRICHED_LEADING_MARGIN_STYLE_ID;
    style.textContent = [
        '[data-happier-enriched-markdown-trim-leading-margin="true"] :is(h1, h2, h3, h4, h5, h6, p, blockquote, pre, ul, ol, table):first-child {',
        '  margin-top: 0 !important;',
        '}',
    ].join('\n');
    document.head.appendChild(style);
}

type EnrichedMarkdownTextAdapterProps = Readonly<{
    markdown: string;
    profile: MarkdownRenderingProfile;
    selectable: boolean;
    onLinkPress?: (url: string) => boolean | void;
    textStyle?: StyleProp<TextStyle>;
    streamingAnimated: boolean;
    streamingRevealPreset?: StreamingTextRevealPreset;
    testID?: string;
    suppressLeadingTopMargin?: boolean;
    /** A run followed by another segment of the same document keeps its last block's bottom margin (the rhythm between them). */
    keepTrailingMargin?: boolean;
    fillContainer?: boolean;
    agentTexMath: boolean;
    inlineReferences?: MarkdownInlineReferences;
    /** Older native binaries do not yet include the actual rendered text. */
    contextMenuItems?: readonly Readonly<{ text: string; onPress: (event: {
        text: string; renderedText?: string; selection: { start: number; end: number };
    }) => void }>[];
}>;

const nativeEmptyReferencesMarkdownStyleCache = new WeakMap<EnrichedMarkdownStyleBundle, EnrichedMarkdownStyleBundle['markdownStyle']>();

function resolveNativeEmptyReferencesMarkdownStyle(styleBundle: EnrichedMarkdownStyleBundle): EnrichedMarkdownStyleBundle['markdownStyle'] {
    const cached = nativeEmptyReferencesMarkdownStyleCache.get(styleBundle);
    if (cached) return cached;
    const base = styleBundle.markdownStyle;
    const referenceChips = JSON.stringify({
        anatomy: Object.fromEntries(Object.entries(NATIVE_REFERENCE_CHIP_ANATOMY)
            .map(([name, value]) => [name, value * styleBundle.uiFontScale])),
        fontSize: base.paragraph?.fontSize,
        fontFamily: Typography.default('medium').fontFamily,
        references: {},
    });
    const next = { ...base, link: { ...base.link, referenceChips } };
    nativeEmptyReferencesMarkdownStyleCache.set(styleBundle, next);
    return next;
}

/**
 * The colours of the inline references in one run. Mounted only on web when the run actually
 * resolves inline references so ordinary prose rows incur zero extra theme/icon subscriptions.
 */
const WebInlineReferenceStyleEffect = React.memo(function WebInlineReferenceStyleEffect(props: Readonly<{
    scope: string;
    references: ReadonlyMap<string, MarkdownInlineReference>;
    ink: string;
}>) {
    const { references, iconNames } = React.useMemo(() => {
        const references = [...props.references.entries()].map(([href, reference]) => {
            const icon = reference.severity ? null
                : resolveReferenceChipIconName({ ref: href.slice(INLINE_REFERENCE_HREF_PREFIX_V1.length), glyph: reference.glyph });
            return { href, reference, icon };
        });
        return { references, iconNames: references.flatMap(({ icon }) => icon === null ? [] : [icon]) };
    }, [props.references]);
    const readIconSvgCssUrl = useIconSvgCssUrlReader(iconNames);
    const { theme } = useUnistyles();
    const secondary = theme.colors.text.secondary;
    const tertiary = theme.colors.text.tertiary;
    const accent = theme.colors.accent.blue;
    const focus = theme.colors.border.focus;
    const inks = React.useMemo<ReferenceChipInks>(() => ({
        secondary, tertiary, accent, focus,
    }), [accent, focus, secondary, tertiary]);
    const css = React.useMemo(() => references.map(({ href, reference, icon }) => {
        const selector = `[data-happier-md-refs="${props.scope}"] a[href="${href.replace(/["\\]/g, (char) => `\\${char}`)}"]`;
        if (!reference.severity) {
            return referenceChipLinkRule(selector, {
                color: reference.foreground,
                background: reference.background,
                inks,
                thumbnailUri: reference.thumbnail?.uri ?? null,
                glyphUrl: (reference.agentId ? readReferenceChipAgentMarkCssUrl(reference.agentId, theme) : null)
                    ?? (icon ? readIconSvgCssUrl(icon) : null),
            });
        }
        const rule = `${selector} {`
            + ` color: ${reference.severity ? props.ink : reference.foreground} !important; background-color: ${reference.background} !important;`
            + ' text-decoration: none !important; border-radius: 6px; padding: 1px 6px; font-size: 0.86em; font-weight: 600;'
            // A long reference (a file path) wraps inside its message rather than running past the bubble; each
            // line keeps the chip's fill and inset.
            + ' overflow-wrap: anywhere; -webkit-box-decoration-break: clone; box-decoration-break: clone; }';
        return reference.severity
            ? `${rule}\n${selector}::before { content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 4px;`
                + ` margin-right: 5px; vertical-align: 1px; background-color: ${reference.foreground}; }`
            : rule;
    }).join('\n'), [props.ink, inks, references, props.scope, readIconSvgCssUrl, theme]);
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web' || typeof document === 'undefined' || !css) return undefined;
        const style = document.createElement('style');
        style.setAttribute('data-happier-md-refs-style', props.scope);
        style.textContent = css;
        document.head.appendChild(style);
        return () => { style.remove(); };
    }, [css, props.scope]);
    return null;
});

export const EnrichedMarkdownTextAdapter = React.memo((props: EnrichedMarkdownTextAdapterProps) => {
    const workspaceFileLinks = React.useContext(MarkdownWorkspaceFileLinksContext);
    const selectable = useHappierTextSelectability(props.selectable);
    const runtimeStatus = useEnrichedMarkdownRuntimeStatus();
    const styleBundle = useEnrichedMarkdownStyle({
        profile: props.profile,
        textStyle: props.profile === 'user'
            ? [props.textStyle, themeSurfaceStyles.surface({ surface: 'user-bubble', part: 'text', state: 'default' })]
            : props.textStyle,
    });

    const inlineReferences = props.inlineReferences;
    const openAppHref = useMarkdownAppLinkOpener();
    const handleLinkPress = React.useCallback((event: { url: string }) => {
        // A cited reference belongs to its owner; it is never opened as a URL.
        if (event.url.startsWith(INLINE_REFERENCE_HREF_PREFIX_V1)) {
            const target = inlineReferences ? readMarkdownInlineReferenceTarget(event.url, inlineReferences.scheme) : null;
            if (target) inlineReferences?.onPress?.(target);
            return;
        }
        const normalizedUrl = normalizeMarkdownLinkUrl(event.url, { workspaceFileLinks });
        if (!normalizedUrl) return;
        void openMarkdownLinkUrl(normalizedUrl, undefined, { openAppHref, onLinkPress: props.onLinkPress });
    }, [inlineReferences, props.onLinkPress, workspaceFileLinks, openAppHref]);
    const revealConfig = resolveStreamingTextRevealConfig({
        animated: props.streamingAnimated,
        preset: props.streamingRevealPreset,
    });
    const sanitized = React.useMemo(
        () => {
            const sanitized = sanitizeEnrichedMarkdownWithInlineReferences(props.markdown, inlineReferences, { workspaceFileLinks });
            if (!hasMarkdownEntity(sanitized.markdown)) return sanitized;
            return { ...sanitized, markdown: prepareEnrichedMarkdownEntities(sanitized.markdown, props.agentTexMath) };
        },
        [inlineReferences, props.markdown, props.agentTexMath, workspaceFileLinks],
    );
    const sanitizedMarkdown = sanitized.markdown;
    const referenceScope = React.useId();
    // Ordinary native links share the cached empty-reference style bundle with zero per-row serialization;
    // chips resolve their inks from the bundle's secondary color (blockquote.color) without an extra useUnistyles() subscription.
    const secondaryInk = styleBundle.markdownStyle.blockquote?.color ?? styleBundle.markdownStyle.paragraph?.color ?? '#666666';
    const markdownStyle = React.useMemo(() => {
        const base = styleBundle.markdownStyle;
        if (Platform.OS === 'web') return base;
        if (sanitized.references.size === 0) {
            return resolveNativeEmptyReferencesMarkdownStyle(styleBundle);
        }
        const citesSeverity = [...sanitized.references.values()].some((reference) => reference.severity);
        const referenceChips = JSON.stringify({
            anatomy: Object.fromEntries(Object.entries(NATIVE_REFERENCE_CHIP_ANATOMY)
                .map(([name, value]) => [name, value * styleBundle.uiFontScale])),
            fontSize: base.paragraph?.fontSize,
            fontFamily: Typography.default('medium').fontFamily,
            references: Object.fromEntries([...sanitized.references].map(([href, reference]) => [href, {
                label: reference.label,
                glyph: nativeReferenceChipGlyph(href.slice(INLINE_REFERENCE_HREF_PREFIX_V1.length), reference.glyph, Platform.OS, reference.thumbnail != null),
                thumbnail: reference.thumbnail?.uri ?? '',
                foreground: nativeReferenceChipColor(reference.textForeground ?? reference.foreground),
                background: nativeReferenceChipColor(reference.background),
                glyphInk: nativeReferenceChipColor(secondaryInk),
            }])),
        });
        return { ...base, link: { ...base.link, referenceChips,
            ...(citesSeverity && base.paragraph?.color ? { color: base.paragraph.color } : {}),
        } };
    }, [sanitized.references, secondaryInk, styleBundle]);
    const flavor = React.useMemo(
        () => resolveEnrichedMarkdownFlavor(sanitizedMarkdown),
        [sanitizedMarkdown],
    );
    const md4cFlags = resolveEnrichedMarkdownMd4cFlags(props.agentTexMath);

    useWebRevealStyleInsertion({
        enabled: revealConfig != null,
        injectStyle: injectEnrichedRevealStyle,
    });

    useWebRevealStyleInsertion({
        enabled: props.suppressLeadingTopMargin === true,
        injectStyle: injectEnrichedLeadingMarginStyle,
    });

    useWebRevealStyleInsertion({ enabled: props.profile === 'widget', injectStyle: injectEnrichedWidgetStyle });
    useWebRevealStyleInsertion({ enabled: true, injectStyle: injectEnrichedDirectionStyle });

    const platformProps = React.useMemo<Record<string, unknown>>(() => {
        const userTextDataSet = props.profile === 'user' ? themeSurfaceDataSet('user-bubble', 'text', 'default') : null;
        if (Platform.OS === 'web') {
            const webProps: Record<string, unknown> = {
                elementAttributes: isAssistantMarkdownProfile(props.profile) ? ASSISTANT_ELEMENT_ATTRIBUTES : PROSE_DIRECTION_ATTRIBUTES,
                'data-testid': props.testID,
                'data-happier-enriched-markdown-profile': props.profile,
                ...(userTextDataSet ? { 'data-surface': userTextDataSet.surface, 'data-part': userTextDataSet.part, 'data-state': userTextDataSet.state } : {}),
            };
            if (sanitized.references.size > 0) webProps['data-happier-md-refs'] = referenceScope;
            if (props.streamingAnimated) {
                // Per-word, not per-block: the package stamps
                // `data-happier-enriched-markdown-reveal="text"` on the words its reveal
                // ranges classify as newly appended, and the injected keyframe above styles
                // exactly those spans. Stamping the attribute on the container instead made
                // the same keyframe fade the whole block in on every mount — including
                // windowing remounts of content that was already on screen — which no
                // range-level guard can undo, because CSS never sees that history.
                webProps.streamingAnimation = true;
            }
            if (props.suppressLeadingTopMargin === true) {
                webProps['data-happier-enriched-markdown-trim-leading-margin'] = 'true';
            }
            return webProps;
        }

        return {
            testID: props.testID,
            ...(props.profile === 'user' ? { dataSet: themeSurfaceDataSet('user-bubble', 'text', 'default') } : {}),
            enableLinkPreview: false,
            allowFontScaling: true,
            streamingAnimation: props.streamingAnimated && flavor === 'commonmark',
        };
    }, [flavor, props.profile, props.streamingAnimated, props.suppressLeadingTopMargin, props.testID, referenceScope, sanitized.references.size]);

    const containerStyle = React.useMemo(() => {
        const baseContainerStyle = props.fillContainer === false
            ? { ...styleBundle.containerStyle, width: undefined }
            : styleBundle.containerStyle;
        if (Platform.OS !== 'web') {
            return props.profile === 'user'
                ? { ...baseContainerStyle, ...themeSurfaceStyles.surface({ surface: 'user-bubble', part: 'text', state: 'default' }) }
                : baseContainerStyle;
        }

        return ({
            ...baseContainerStyle,
            // A body states its own alignment, as Text does: one inside a pressable (a web <button>) would
            // otherwise inherit the browser's centring. `start` follows the reading direction.
            textAlign: 'start',
            ...(props.profile === 'widget' ? {
                '--happier-widget-check-border': styleBundle.markdownStyle.taskList?.borderColor,
                '--happier-widget-check-fill': styleBundle.markdownStyle.taskList?.checkedColor,
                '--happier-widget-check-mark': styleBundle.markdownStyle.taskList?.checkmarkColor,
            } : {}),
            ...(revealConfig ? {
                [ENRICHED_REVEAL_DURATION_VAR]: `${revealConfig.durationMs}ms`,
                [ENRICHED_REVEAL_EASING_VAR]: revealConfig.easing,
                [ENRICHED_REVEAL_TRANSLATE_Y_VAR]: `${revealConfig.translateYPx}px`,
            } : {}),
        } as unknown) as EnrichedMarkdownTextProps['containerStyle'];
    }, [props.fillContainer, props.profile, revealConfig, styleBundle]);

    const showWebInlineReferenceStyle = Platform.OS === 'web' && sanitized.references.size > 0;
    const enrichedElement = (
        <EnrichedMarkdownText
            key={runtimeStatus === 'ready' ? 'runtime-ready' : 'runtime-cold'}
            {...platformProps}
            markdown={sanitizedMarkdown}
            markdownStyle={markdownStyle}
            containerStyle={containerStyle}
            md4cFlags={md4cFlags}
            onLinkPress={handleLinkPress}
            selectable={selectable}
            {...(props.contextMenuItems ? { contextMenuItems: props.contextMenuItems.map((item) => ({ text: item.text, onPress: item.onPress })) } : {})}
            allowTrailingMargin={props.keepTrailingMargin === true}
            flavor={flavor}
        />
    );
    if (!showWebInlineReferenceStyle) return enrichedElement;
    return (
        <>
            <WebInlineReferenceStyleEffect
                scope={referenceScope}
                references={sanitized.references}
                ink={String(styleBundle.markdownStyle.paragraph?.color ?? 'inherit')}
            />
            {enrichedElement}
        </>
    );
});
