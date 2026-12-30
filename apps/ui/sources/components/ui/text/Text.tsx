import {
    HappierTextSelectabilityScope,
    useHappierTextPresentation,
    useHappierMaterialColorResolver,
    HAPPIER_TEXT_INPUT_FOCUS_RESET_STYLE,
    HAPPIER_TEXT_INPUT_WEB_MARKER,
    resolveHappierLongTextDirection,
    type HappierTypeRole,
    type HappierTypeEmphasis,
} from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import {
    Platform,
    Text as RNText,
    TextInput as RNTextInput,
    type StyleProp,
    type TextInputProps as RNTextInputProps,
    type TextProps as RNTextProps,
    type TextStyle,
} from 'react-native';

import { resolveThemeDefaultFontFamily, Typography } from '@/constants/Typography';
import { readSurfaceStyleProperty } from '@/components/ui/surfaces/surfaceStyle';
import { useGlassBackedInk } from '@/components/ui/glass/glassBackedInk';
import { settleStepMotionOnNativeInput } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { useLocalSetting } from '@/sync/store/settingsReadHooks';
import { forwardWebOverlayTab } from '@/keyboard/webOverlayFocusContainment';
import { forwardStoppedWebTextInputKeyDown } from '@/keyboard/webTextInputKeyDown';
import { useUnistyles } from 'react-native-unistyles';

import { isUiTextScaleAppliedByStylesheet } from './uiTextScaleStylesheet';
import { TextGrowthCapContext } from './textGrowthCap';
import { scaleTextStyle } from './uiFontScale';

const WEB_FONT_SCALING_DISABLED_DATA = { happierUiFontScaling: 'disabled' } as const;
/** True below an app `Text`. A text nested in another inherits its ink on every host, so only the outermost one names a default. */
const InsideAppTextContext = React.createContext(false);

function isIosWeb(): boolean {
    if (Platform.OS !== 'web') return false;
    if (typeof navigator === 'undefined') return false;
    const ua = typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
    return /iphone|ipad|ipod/i.test(ua);
}

function resolveFontSizeFromStyle(style: unknown): number | null {
    if (!style) return null;
    if (Array.isArray(style)) {
        for (let i = style.length - 1; i >= 0; i -= 1) {
            const resolved = resolveFontSizeFromStyle(style[i]);
            if (typeof resolved === 'number') {
                return resolved;
            }
        }
        return null;
    }
    if (typeof style === 'object') {
        const maybeStyle = style as { fontSize?: unknown };
        return typeof maybeStyle.fontSize === 'number' ? maybeStyle.fontSize : null;
    }
    return null;
}

/**
 * Selectability scoping is owned by the shared presentation layer, so a plugin
 * surface rendered inside a Happier scope inherits the same behaviour.
 */
export const TextSelectabilityScope = HappierTextSelectabilityScope;

export type AppTextProps = Omit<RNTextProps, 'style'> & Readonly<{
    /** App-owned hosts retain native styles and forward CSS text wrapping on Web. */
    style?: StyleProp<TextStyle & Pick<React.CSSProperties, 'textWrap'>>;
    variant?: HappierTypeRole;
    emphasis?: HappierTypeEmphasis;
    dataSet?: Readonly<Record<string, unknown>>;
    /** Web focus-order override forwarded to the underlying React Native Web text element. */
    tabIndex?: 0 | -1;
    /**
     * Whether to use the default typography. Set to false to skip the default font.
     * Useful when you want to control typography via `style` (e.g. `Typography.mono()`).
     */
    useDefaultTypography?: boolean;
    /** Whether the text should be selectable. Defaults to false. */
    selectable?: boolean;
    /** Escape hatch for special surfaces (defaults to false). */
    disableUiFontScaling?: boolean;
}>;

/**
 * Happier core's Text adapter.
 *
 * The shared presentation owner supplies the text-scale and selectability
 * semantics. This adapter owns the native host because app callers require the
 * full React Native text prop/style contract (including Unistyles entries).
 */
export const Text = React.memo(
    React.forwardRef<any, AppTextProps>(function AppText(
        {
            style,
            variant,
            emphasis,
            useDefaultTypography = true,
            disableUiFontScaling = false,
            selectable,
            allowFontScaling,
            maxFontSizeMultiplier,
            ...props
        },
        ref
    ) {
        const uiFontScaleSetting = useLocalSetting('uiFontScale');
        const growthCap = React.useContext(TextGrowthCapContext);
        const { theme } = useUnistyles();
        const insideText = React.useContext(InsideAppTextContext);
        const themeFontFamily = Platform.OS === 'web' ? null : theme.typography.fontFamily;
        const defaultInk = insideText ? undefined : theme.colors.text.primary;
        const uiFontScale = disableUiFontScaling ? 1 : uiFontScaleSetting;
        const baseStyle = React.useMemo(() => variant ? Typography.variant(variant, emphasis) : useDefaultTypography ? Typography.default(emphasis) : undefined, [variant, emphasis, useDefaultTypography]);
        const presentation = useHappierTextPresentation({ selectable, textScale: uiFontScale });
        const backedInk = useGlassBackedInk();
        // Unistyles compiles all web styles, including plain numeric entries, into CSS.
        // useWebUiFontScale owns their scaling; pre-scaling would apply the preference twice.
        const metricScale = isUiTextScaleAppliedByStylesheet() ? 1 : presentation.metricScale;
        const scaledStyle = React.useMemo(
            () => scaleTextStyle(style, metricScale),
            [metricScale, style],
        );
        const mergedStyle = React.useMemo(() => {
            const entries: NonNullable<RNTextProps['style']>[] = [];
            if (baseStyle) entries.push(scaleTextStyle(baseStyle, metricScale));
            if (scaledStyle) entries.push(scaledStyle);
            const authoredFamily = readSurfaceStyleProperty(entries, 'fontFamily');
            const family = resolveThemeDefaultFontFamily(authoredFamily, themeFontFamily);
            if (family !== authoredFamily) entries.push({ fontFamily: family });
            // Faint ink passed as the theme's secondary value takes the containing material's step.
            const authored = readSurfaceStyleProperty(entries, 'color');
            const color = typeof authored === 'string' ? authored : undefined;
            // A text that starts a run and names no ink reads in the theme's primary one; the host's own is black,
            // unreadable on dark. A run inside another text names none, so it keeps the ink of the text around it.
            const ink = backedInk(authored === undefined ? defaultInk : color);
            if (ink !== color) entries.push({ color: ink });
            return entries;
        }, [baseStyle, scaledStyle, metricScale, backedInk, themeFontFamily, defaultInk]);

        const text = (
            <RNText
                ref={ref}
                style={mergedStyle}
                selectable={presentation.selectable}
                {...props}
                {...(Platform.OS === 'web' && disableUiFontScaling
                    ? { dataSet: { ...props.dataSet, ...WEB_FONT_SCALING_DISABLED_DATA } }
                    : null)}
                allowFontScaling={allowFontScaling ?? presentation.allowHostFontScaling}
                maxFontSizeMultiplier={maxFontSizeMultiplier ?? growthCap}
            />
        );
        return insideText ? text : <InsideAppTextContext.Provider value>{text}</InsideAppTextContext.Provider>;
    })
);

export type AppTextInputProps = RNTextInputProps & Readonly<{
    dataSet?: Readonly<Record<string, string>>;
    variant?: HappierTypeRole;
    emphasis?: HappierTypeEmphasis;
    useDefaultTypography?: boolean;
    disableUiFontScaling?: boolean;
}>;

const WEB_TEXT_INPUT_BASE_STYLE = { position: 'relative' } as const;

const AppTextInput = React.forwardRef<any, AppTextInputProps>(
    function AppTextInput(
        { style, variant, emphasis, useDefaultTypography = true, disableUiFontScaling = false, ...props },
        ref
    ) {
        const uiFontScaleSetting = useLocalSetting('uiFontScale');
        const paintColor = useHappierMaterialColorResolver();
        const uiFontScale = disableUiFontScaling ? 1 : uiFontScaleSetting;
        const { accessibilityLabel, testID, placeholderTextColor, onChangeText, onKeyPress, ...restProps } = props;
        // A placeholder is read (WCAG AA), so every field draws it in the theme's placeholder ink unless it names its own.
        // Web reads it from the custom property the shared `::placeholder` rule takes (theme.css); native from the prop.
        const { theme } = useUnistyles();
        const themeFontFamily = Platform.OS === 'web' ? null : theme.typography.fontFamily;
        const placeholderInk = placeholderTextColor ?? theme.colors.input.placeholder;

        const metricScale = isUiTextScaleAppliedByStylesheet() ? 1 : uiFontScale;
        const scaledStyle = React.useMemo(() => scaleTextStyle(style, metricScale), [style, metricScale]);
        const defaultStyle = React.useMemo(() => variant ? Typography.variant(variant, emphasis) : useDefaultTypography ? Typography.default(emphasis) : null, [variant, emphasis, useDefaultTypography]);
        const mergedStyle = React.useMemo(() => {
            // RN Web positions every View and Text but not its input, so a card's positioned background would paint over it.
            const out: NonNullable<RNTextInputProps['style']>[] = Platform.OS === 'web' ? [WEB_TEXT_INPUT_BASE_STYLE] : [];
            if (defaultStyle) out.push(scaleTextStyle(defaultStyle, metricScale));
            if (scaledStyle) out.push(scaledStyle);
            const authoredFamily = readSurfaceStyleProperty(out, 'fontFamily');
            const family = resolveThemeDefaultFontFamily(authoredFamily, themeFontFamily);
            if (family !== authoredFamily) out.push({ fontFamily: family });
            if (isIosWeb()) {
                const resolvedFontSize = resolveFontSizeFromStyle(out);
                if (typeof resolvedFontSize === 'number' && resolvedFontSize > 0 && resolvedFontSize * uiFontScale < 16) {
                    // The CSS multiplier still applies after this floor; keep the effective size at 16px.
                    out.push({ fontSize: 16 / uiFontScale });
                }
            }
            if (HAPPIER_TEXT_INPUT_FOCUS_RESET_STYLE) {
                out.push(HAPPIER_TEXT_INPUT_FOCUS_RESET_STYLE);
            }
            const backgroundColor = readSurfaceStyleProperty(out, 'backgroundColor');
            if (typeof backgroundColor === 'string') {
                const resolvedColor = paintColor(backgroundColor);
                if (resolvedColor !== backgroundColor) out.push({ backgroundColor: resolvedColor });
            }
            if (Platform.OS === 'web' && typeof placeholderInk === 'string') {
                out.push({ ['--happier-placeholder-color' as string]: placeholderInk } as NonNullable<RNTextInputProps['style']>);
            }
            return out;
        }, [defaultStyle, scaledStyle, uiFontScale, paintColor, metricScale, placeholderInk, themeFontFamily]);

        const webAccessibilityProps = Platform.OS === 'web'
            ? {
                ...HAPPIER_TEXT_INPUT_WEB_MARKER,
                ...(props.multiline ? { dir: resolveHappierLongTextDirection(props.value) } : null),
                dataSet: {
                    ...HAPPIER_TEXT_INPUT_WEB_MARKER.dataSet,
                    ...props.dataSet,
                    ...(disableUiFontScaling ? WEB_FONT_SCALING_DISABLED_DATA : null),
                },
            }
            : {};
        const changeText = React.useCallback((text: string) => {
            settleStepMotionOnNativeInput();
            onChangeText?.(text);
        }, [onChangeText]);

        const handleWebKeyPress = React.useCallback<NonNullable<RNTextInputProps['onKeyPress']>>(event => {
            onKeyPress?.(event);
            // RN Web's TextInput stops keydown before it reaches the document.
            if (typeof KeyboardEvent === 'undefined' || !(event.nativeEvent instanceof KeyboardEvent)) return;
            forwardWebOverlayTab(event.nativeEvent);
            forwardStoppedWebTextInputKeyDown(event.nativeEvent);
        }, [onKeyPress]);

        return (
            <RNTextInput
                ref={ref}
                style={mergedStyle}
                accessibilityLabel={accessibilityLabel}
                testID={testID}
                onChangeText={Platform.OS === 'web' ? onChangeText : changeText}
                onKeyPress={Platform.OS === 'web' ? handleWebKeyPress : onKeyPress}
                placeholderTextColor={placeholderInk}
                {...restProps}
                {...webAccessibilityProps}
            />
        );
    }
);

export const TextInput: React.NamedExoticComponent<React.ComponentProps<typeof AppTextInput>> = React.memo(AppTextInput);
