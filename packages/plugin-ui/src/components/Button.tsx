import { resolveThemeSurfaceState, useThemeSurfaceBinder } from '../presentation/themeSurfaceBinding.js';
import type { PluginUiActionBinding } from '@happier-dev/plugin-sdk/ui';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { createContext, useContext, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import { HappierSurfaceGradientLayer } from '../presentation/layout/SurfaceGradientLayer.js';
import { HappierTitleRowControlContext } from '../presentation/layout/shellTitleRow.js';
import { HappierTextActionEdgeContext } from '../presentation/interaction/textActionEdge.js';

import { useOptionalHappierUiAccessibility, useOptionalHappierUiPalette } from '../environment/context.js';
import { HappierPressable, type HappierPressableStyleState } from '../presentation/interaction/Pressable.js';
import {
  happierDiscretePressStyle,
  happierInteractionTransitionStyle,
} from '../presentation/interaction/pressFeedback.js';
import type { HappierPortableStyle } from '../presentation/portableTypes.js';
import {
  resolveHappierButtonChrome,
  useHappierButtonMaterial,
  type HappierButtonChromeSize,
} from '../presentation/interaction/buttonChrome.js';
import { HappierFieldBoxChevron } from '../presentation/form/FieldBox.js';
import { HappierSpinner, iconMatchedSpinnerSize } from '../presentation/feedback/Spinner.js';
import { HappierText } from '../presentation/text/Text.js';
import { HAPPIER_DEFAULT_MINIMUM_INTERACTIVE_TARGET_SIZE } from '../environment/interactiveTarget.js';
import { HAPPIER_ICON_BUTTON_SIZE, HAPPIER_ICON_BUTTON_WELL_SIZE, resolveHappierIconButtonChrome } from '../presentation/interaction/iconButtonChrome.js';
import { useHappierMaterialColorResolver } from '../presentation/layout/Surface.js';
import { PluginUiLeadingGlyphInkContext } from './Icon.js';

/** A phone state's action fills its column; set by the shared state owner and `PinnedLeadAction`, never a public Button prop. */
export const PluginUiButtonFillContext = createContext(false);
/** The one action of a phone's pinned row takes the room the controls beside it leave; a split's caret keeps its own size. */
export function PinnedLeadAction({ children, fills = true }: Readonly<{ children: ReactNode; fills?: boolean }>): ReactElement {
  return <PluginUiButtonFillContext.Provider value={fills}>{children}</PluginUiButtonFillContext.Provider>;
}
/** A split button that is still getting ready keeps its words; its caret carries the spinner. Never a public prop. */
export const PluginUiBusyLabelContext = createContext(false);
/**
 * A state's action in a container that never owns its page's primary (the host's `stateActions: 'quiet'`): a
 * primary Button there draws quiet. Set by the shared state owner around its action slots, never a public prop.
 */
export const PluginUiQuietStateActionContext = createContext(false);
/**
 * A sized state's action (a card, a pane): an author's Button there draws at the state action size the shared
 * state owner gives its own actions, so a plugin's empty state reads like the host's beside it. Set by the state
 * owner around its action slot, never a public prop.
 */
export const PluginUiStateActionSizeContext = createContext<ButtonSize | null>(null);
/**
 * The actions at the foot of a phone's bottom sheet, or of an item that is the page, share one height, whatever size they
 * ask for. Set by the footer.
 */
export const PluginUiPhoneSheetActionContext = createContext(false);
import {
  type PluginUiFocusTarget,
  usePluginUiFocusTargetBindingInternal,
} from './Focus.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';
import { resolveAuthorText } from './resolveAuthorText.js';
import type { HappierPageOperation, HappierPageOperationTextResolver } from '../presentation/layout/pageOperations.js';

/**
 * Happier's button for plugin surfaces.
 *
 * A thin adapter: the press lifecycle, pending state, reentry guard and
 * accessibility identity all live in the shared presentation owner Happier core
 * renders too (UI-T27). This adapter supplies only what a plugin surface owns —
 * the chrome resolved from its projected theme, and the author's translated
 * label.
 *
 * `primary` fills with the host's accent; `secondary` uses the host's control
 * fill; `plain` drops the chrome for a dense row. All three are the same
 * geometry, because a plugin's actions should read as the host's actions.
 * `destructive` keeps the secondary surface and uses the theme's danger tone.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'plain' | 'destructive';
export type ButtonSize = 'normal' | 'small';

type ButtonCommonProps = Readonly<{
  /** Literal label. It provides the accessible name when no override is supplied. */
  title?: string;
  /** A key from this plugin's declared translation bundle; `title` is its fallback. */
  titleKey?: string;
  /** A translation key for an explicit accessible-name override. */
  accessibilityLabelKey?: string;
  variant?: ButtonVariant;
  /**
   * `small` for an action inside a dense layout (a row's peek, a card, a detail header): the host's
   * desktop control height on a pointer, never under the touch floor on a phone. Defaults to `normal`.
   */
  size?: ButtonSize;
  disabled?: boolean;
  /** Accessible explanation and passive hover text for a disabled control. */
  disabledReason?: string | undefined;
  /**
   * Declare the pending state for work this button did not start. An `onPress`
   * that returns a promise already drives it.
   */
  busy?: boolean;
  /** While `busy`, the title stays readable beside the spinner: for a title that says how far the work is. */
  busyKeepsTitle?: boolean;
  /** Leading glyph. Sized and tinted by the caller. */
  icon?: ReactNode;
  /** The press opens a choice: a caret after the label says so, as on a Menu's own trigger. */
  opensChoice?: boolean;
  /** `secondary` only: the open question of this view, outlined in the text's ink until it is answered. */
  awaited?: boolean;
  /** The side this button shares with a Menu's caret in a split button (Fix | ⌄). */
  joinedEdge?: 'start' | 'end';
  /** The label stays on one line and ends in "…" where the row has no room (a phone's action band). */
  singleLine?: boolean;
  /** Logical focus target transferred by the mounted host after author state changes. */
  focusTarget?: PluginUiFocusTarget;
  testID?: string;
  onPress: () => unknown;
  children?: ReactNode;
}>;

/** A visible title is enough to derive the public control's accessible name. */
type ButtonWithVisibleTitleProps = ButtonCommonProps & Readonly<{
  title: string;
  /** An override is optional only because `title` already names the control. */
  accessibilityLabel?: string;
}>;

/**
 * Icon-only and custom-content buttons are still focusable controls, so their
 * action name must be explicit at the public boundary.
 */
type ButtonWithExplicitAccessibleNameProps = ButtonCommonProps & Readonly<{
  accessibilityLabel: string;
}>;

export type ButtonProps = ButtonWithVisibleTitleProps | ButtonWithExplicitAccessibleNameProps;

function requireAccessibleButtonName(
  accessibilityLabel: string | undefined,
  visibleLabel: string | undefined,
): string {
  const name = accessibilityLabel ?? visibleLabel;
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new Error('Button requires a non-empty accessible name through title or accessibilityLabel.');
  }
  return name;
}

export function Button({
  title,
  titleKey,
  accessibilityLabelKey,
  variant = 'primary',
  size = 'normal',
  disabled,
  disabledReason,
  busy,
  busyKeepsTitle,
  icon,
  joinedEdge,
  singleLine,
  opensChoice,
  awaited,
  accessibilityLabel,
  focusTarget,
  testID,
  onPress,
  children,
}: ButtonProps): ReactElement {
  const translate = usePluginTranslation();
  const label = resolveAuthorText(translate, title, titleKey);
  const resolvedAccessibilityLabel = resolveAuthorText(
    translate,
    accessibilityLabel,
    accessibilityLabelKey,
  );
  const accessibleName = requireAccessibleButtonName(resolvedAccessibilityLabel, label);
  const focusBinding = usePluginUiFocusTargetBindingInternal(focusTarget);
  const quietState = useContext(PluginUiQuietStateActionContext);
  const stateActionSize = useContext(PluginUiStateActionSizeContext);
  const awaitedColor = usePluginTheme().colors.secondaryText;
  const face = useButtonFace(quietState && variant === 'primary' ? 'secondary' : variant, stateActionSize ?? size, disabled === true, joinedEdge);

  return (
    <HappierPressable
      themeSurface={{ surface: 'button', part: 'root' }}
      testID={testID}
      accessibilityLabel={accessibleName}
      disabled={disabled}
      disabledReason={disabledReason}
      busy={busy}
      onPress={onPress}
      controlRef={focusBinding}
      style={awaited !== true || variant !== 'secondary' ? face.style
        : (state) => ({ ...face.style(state), borderWidth: AWAITED_BORDER_PX, borderColor: awaitedColor })}
    >
      {(state) => face.renderContent(state, {
        icon: busyKeepsTitle === true && state.busy
          ? <HappierSpinner size={BUSY_TITLE_SPINNER_PX} color={face.foreground} {...(testID ? { testID: `${testID}-spinner` } : {})} /> : icon,
        ...(busyKeepsTitle === true ? { keepContentWhileBusy: true } : {}),
        ...(opensChoice === true ? { opensChoice: { open: false } } : {}),
        ...(singleLine === true ? { singleLine: true } : {}),
        children: children ?? label,
        ...(testID ? { spinnerTestID: `${testID}-spinner` } : {}),
      })}
    </HappierPressable>
  );
}

// In a stretching column a labelled button keeps its own width on the leading edge (`isHappierInlineControl`).
Button.happierInlineControl = true as const;

// Page chrome consumes the same semantic operation from source and separately bundled plugins.
// The public adapter owns its author vocabulary; the host owns phone placement and row ordering.
Button.happierPageOperation = (
  props: ButtonProps,
  resolveText: HappierPageOperationTextResolver = value => value,
): HappierPageOperation | null => {
  const title = typeof props.children === 'string' ? props.children
    : resolveText(props.title, props.titleKey) ?? resolveText(props.accessibilityLabel, props.accessibilityLabelKey);
  if (!title?.trim()) return null;
  return {
    id: props.testID ?? title,
    title,
    ...(props.testID === undefined ? {} : { testID: props.testID }),
    ...(props.variant === 'destructive' ? { destructive: true } : {}),
    ...((props.variant ?? 'primary') === 'primary' ? { primary: true } : {}),
    ...(props.disabled ? { disabled: true } : {}),
    ...(props.busy ? { pending: true } : {}),
    onPress: props.onPress,
  };
};

/** The outline of a view's open question (lab `11-3`), a hair stronger than a control's own edge. */
const AWAITED_BORDER_PX = 1.5;
/** The spinner that stands where a leading glyph would. */
const BUSY_TITLE_SPINNER_PX = 14;
/** A busy button's content keeps its box but is not drawn under the spinner. */
const BUSY_HIDDEN_STYLE = Object.freeze({ opacity: 0 });
/** The spinner over a busy button's content, centred in its box, taking no room in the row. */
const BUSY_SPINNER_OVERLAY_STYLE = Object.freeze({
  position: 'absolute' as const, top: 0, right: 0, bottom: 0, left: 0,
  alignItems: 'center' as const, justifyContent: 'center' as const, pointerEvents: 'none' as const,
});

/**
 * @internal The face of a labelled button: its chrome in every press state, the fill's finish, the
 * leading glyph and the label. `Button` draws it, and so does every built-in trigger drawn as a button
 * (a `Popover` with `triggerAppearance="primary"`), so a primary that opens a choice is the same
 * button as one that acts — one face, never a second button style.
 */
export function useButtonFace(variant: ButtonVariant, requestedSize: ButtonSize, disabled: boolean, joinedEdge?: 'start' | 'end') {
  const size: HappierButtonChromeSize = useContext(PluginUiPhoneSheetActionContext) ? 'sheet' : requestedSize;
  const bindSurface = useThemeSurfaceBinder();
  const theme = usePluginTheme();
  const material = useHappierButtonMaterial(theme);
  const reducedMotion = useOptionalHappierUiAccessibility()?.reducedMotion ?? false;
  const palette = useOptionalHappierUiPalette(theme);
  const textEdge = useContext(HappierTextActionEdgeContext);
  const fill = useContext(PluginUiButtonFillContext);
  const keepsBusyLabel = useContext(PluginUiBusyLabelContext);
  const { foreground } = resolveHappierButtonChrome({ theme, variant, disabled, focused: false, ...material });
  const labelColor = variant === 'destructive' ? theme.statusText?.danger ?? foreground : foreground;
  const style = (state: HappierPressableStyleState): HappierPortableStyle => {
    const chrome = resolveHappierButtonChrome({
      theme, variant, size, disabled: state.disabled, focused: state.focused,
      pressed: state.pressed, gloss: palette?.accentGloss, ...material,
      ...(joinedEdge === undefined ? {} : { joinedEdge }),
    });
    return {
      ...chrome.style,
      // A button never runs past its container: in a narrow pane its label wraps
      // instead of overflowing the card or the pane edge.
      flexShrink: 1,
      maxWidth: '100%',
      ...(fill ? { alignSelf: 'stretch', width: '100%' } : {}),
      // A button with no resting fill on a text edge puts its label on that edge, keeping its box (the hit area)
      // the same size. On its own line under a section's text the box moves into the leading gutter by the padding
      // it gave up; the offset is visual only (not a negative margin): the section measures this button's box to
      // choose between inline and stacked, and a margin-narrowed box wrapped the label and made the section flip
      // between the two. Ending a row (Select at the end of a phone's search row) the box stays where it is and
      // its padding moves to the leading side: a box moved past the trailing edge would scroll its row sideways.
      ...(textEdge === 'start' && variant === 'plain' && typeof chrome.style.paddingHorizontal === 'number'
        ? { position: 'relative', left: -(chrome.style.paddingHorizontal + (typeof chrome.style.borderWidth === 'number' ? chrome.style.borderWidth : 0)) }
        : {}),
      ...(textEdge === 'end' && variant === 'plain' && typeof chrome.style.paddingHorizontal === 'number'
        ? { paddingLeft: chrome.style.paddingHorizontal * 2, paddingRight: 0 }
        : {}),
      opacity: state.disabled && !state.busy ? chrome.disabledOpacity : 1,
      // The shared press vocabulary: a discrete control scales under the finger
      // (an opacity dip under reduced motion), eased on web.
      ...happierDiscretePressStyle(state.pressed && !state.disabled, reducedMotion),
      ...happierInteractionTransitionStyle(state, ['transform', 'opacity'], reducedMotion),
    };
  };
  const renderContent = (
    state: HappierPressableStyleState,
    content: Readonly<{
      icon?: ReactNode;
      children: ReactNode;
      spinnerTestID?: string;
      singleLine?: boolean;
      opensChoice?: Readonly<{ open: boolean }>;
      keepContentWhileBusy?: boolean;
    }>,
  ): ReactElement => {
    const surfaceState = resolveThemeSurfaceState('button', state);
    const spinnerOver = state.busy && !keepsBusyLabel && !content.keepContentWhileBusy;
    const rootSurface = bindSurface({ surface: 'button', part: 'root', state: surfaceState });
    const labelSurface = bindSurface({ surface: 'button', part: 'label', state: surfaceState });
    const iconSurface = bindSurface({ surface: 'button', part: 'icon', state: surfaceState });
    return <>
      <HappierSurfaceGradientLayer overrideBackgroundColor={rootSurface.style?.backgroundColor} gradient={resolveHappierButtonChrome({ theme, variant, disabled: state.disabled, focused: state.focused, pressed: state.pressed }).gradient} borderRadius={theme.radii.control} />
      {/*
        The glyph and the label keep their boxes while busy instead of being replaced, and the spinner is laid over
        them, so the button does not change width the moment it is pressed or while it waits — a control that
        resizes under the pointer is the reason a second press lands somewhere else. Hidden, they stay named.
      */}
      {content.icon === undefined ? null : (
        <View style={spinnerOver ? BUSY_HIDDEN_STYLE : undefined}>
          <View {...{ dataSet: iconSurface.dataSet }} style={iconSurface.style}><PluginUiLeadingGlyphInkContext.Provider value={foreground}>{content.icon}</PluginUiLeadingGlyphInkContext.Provider></View>
        </View>
      )}
      {/* An icon alone is the whole content: an empty label would keep its gap and push the icon off the middle. */}
      {content.children === undefined && content.icon !== undefined ? null : <View style={spinnerOver ? { opacity: 0, flexShrink: 1 } : { flexShrink: 1 }}>
        {typeof content.children === 'string' || content.children === undefined ? (
          // One label for every labelled button, the host's inline actions included: the lab's `.btn`, whatever its size.
          <HappierText {...{ dataSet: labelSurface.dataSet }} variant="body" emphasis="semiBold" {...(content.singleLine === true ? { numberOfLines: 1 } : {})} style={[{ color: labelColor, textAlign: 'center' }, labelSurface.style]}>
            {content.children}
          </HappierText>
        ) : content.children}
      </View>}
      {content.opensChoice === undefined ? null : <View style={spinnerOver ? BUSY_HIDDEN_STYLE : undefined}>
        <HappierFieldBoxChevron open={content.opensChoice.open} color={theme.colors.secondaryText} size={12} />
      </View>}
      {spinnerOver ? (
        <View style={BUSY_SPINNER_OVERLAY_STYLE}
          {...(content.spinnerTestID === undefined ? {} : { testID: `${content.spinnerTestID}-overlay` })}>
          <HappierSpinner
            size={iconMatchedSpinnerSize(theme.typography.label.fontSize)}
            color={foreground}
            testID={content.spinnerTestID}
          />
        </View>
      ) : null}
    </>;
  };
  return { foreground, style, renderContent };
}

export type IconButtonProps = Readonly<{
  /** Icon-only controls always require an accessible action name. */
  accessibilityLabel: string;
  accessibilityLabelKey?: string;
  icon: ReactNode;
  disabled?: boolean;
  busy?: boolean;
  selected?: boolean;
  /** `well`: the round filled button a folded toolbar's Filters and ⋯ menus draw, for an action beside them. */
  appearance?: 'well';
  /** Logical focus target transferred by the mounted host after author state changes. */
  focusTarget?: PluginUiFocusTarget;
  testID?: string;

}> & (Readonly<{ action: PluginUiActionBinding<void>; onPress?: never }> | Readonly<{ action?: never; onPress: () => unknown }>);

/**
 * An icon button's fills (a well's rest, and every button's hover, press and open state): the control fill painted
 * through the containing material, so it stands on glass like the segmented control and search field beside it
 * when glass is on, and is the theme's control fill when it is off. IconButton and an icon Menu/Popover trigger
 * share it.
 */
export function usePluginIconButtonColors() {
  const theme = usePluginTheme();
  const paintColor = useHappierMaterialColorResolver();
  const control = paintColor(theme.colors.control);
  return { background: control, border: theme.colors.border, hover: control, pressed: control, selected: control, focus: theme.colors.focus };
}

/** At a phone's foot an icon's press frame is as tall as the buttons beside it; the square drawn inside keeps its size. */
export function usePhoneFootIconFrameStyle(): HappierPortableStyle | undefined {
  return useContext(PluginUiPhoneSheetActionContext) ? PHONE_FOOT_ICON_FRAME_STYLE : undefined;
}
const PHONE_FOOT_ICON_FRAME_STYLE: HappierPortableStyle = {
  width: HAPPIER_DEFAULT_MINIMUM_INTERACTIVE_TARGET_SIZE, height: HAPPIER_DEFAULT_MINIMUM_INTERACTIVE_TARGET_SIZE,
};

/** The public icon-only adapter over the same press/pending owner as core. */
export function IconButton(props: IconButtonProps): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  if (props.action) {
    if (host?.renderActionIconButton) return host.renderActionIconButton(props);
    const { action, ...local } = props;
    return <IconButtonLocal {...local} disabled onPress={() => undefined} />;
  }
  return <IconButtonLocal {...props} />;
}

IconButton.happierPageOperation = (
  props: IconButtonProps,
  resolveText: HappierPageOperationTextResolver = value => value,
): HappierPageOperation | null => {
  const title = resolveText(props.accessibilityLabel, props.accessibilityLabelKey);
  if (!props.onPress || !title?.trim()) return null;
  return {
    id: props.testID ?? title,
    title,
    testID: props.testID,
    disabled: props.disabled,
    pending: props.busy,
    iconOnly: true,
    onPress: props.onPress,
  };
};

function IconButtonLocal({
  accessibilityLabel,
  accessibilityLabelKey,
  icon,
  disabled,
  busy,
  selected,
  appearance,
  focusTarget,
  testID,
  onPress,
}: Omit<IconButtonProps, 'action' | 'onPress'> & Readonly<{ onPress: () => unknown }>): ReactElement {
  const bindSurface = useThemeSurfaceBinder();
  const theme = usePluginTheme();
  const accessibleName = requireAccessibleButtonName(
    resolveAuthorText(usePluginTranslation(), accessibilityLabel, accessibilityLabelKey),
    undefined,
  );
  const well = appearance === 'well';
  const titleControl = useContext(HappierTitleRowControlContext);
  const size = titleControl?.sizePx ?? (well ? HAPPIER_ICON_BUTTON_WELL_SIZE : HAPPIER_ICON_BUTTON_SIZE);
  const frameStyle = usePhoneFootIconFrameStyle() ?? { width: size, height: size };
  const colors = usePluginIconButtonColors();
  const chrome = (state: HappierPressableStyleState) => resolveHappierIconButtonChrome({
    size, variant: well ? 'well' : 'plain', selected: state.selected, hovered: state.hovered,
    pressed: state.pressed, focused: state.focused, disabled: state.disabled && !state.busy, colors,
  });
  const focusBinding = usePluginUiFocusTargetBindingInternal(focusTarget);
  return (
    <HappierPressable
      accessibilityLabel={accessibleName}
      disabled={disabled}
      busy={busy}
      selected={selected}
      testID={testID}
      onPress={onPress}
      controlRef={focusBinding}
      style={(state) => ({ ...chrome(state).frame, ...frameStyle })}
    >
      {/* The frame is the drawn square's box; a finger's hit area reaches past it (HappierPressable). */}
      {(state) => {
        const surfaceState = resolveThemeSurfaceState('button', state);
        const rootSurface = bindSurface({ surface: 'button', part: 'root', state: surfaceState });
        const iconSurface = bindSurface({ surface: 'button', part: 'icon', state: surfaceState });
        return <View {...{ dataSet: rootSurface.dataSet }} style={[chrome(state).surface, rootSurface.style]}>
          <View {...{ dataSet: iconSurface.dataSet }} style={iconSurface.style}>{state.busy ? <HappierSpinner size="small" color={theme.colors.secondaryText} /> : icon}</View>
        </View>;
      }}
    </HappierPressable>
  );
}
