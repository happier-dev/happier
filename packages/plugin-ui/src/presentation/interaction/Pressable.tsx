import type { SurfaceAddress } from '../themeSurface.js';
import { resolveThemeSurfaceAddress, useThemeSurfaceBinding } from '../themeSurfaceBinding.js';
import { useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  Platform,
  Text,
  Pressable as ReactNativePressable,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { useOptionalPluginUiPresentationHost } from '../../presentationHost/context.js';
import type { HappierHitReach } from '../../environment/interactiveTarget.js';
import { useHappierHitArea } from './hitArea.js';
import { useOptionalHappierUiAccessibility } from '../../environment/context.js';
import { happierHoverPaintTransitionStyle } from './pressFeedback.js';
import { isHappierFocusVisible } from './focusVisible.js';
import { useHappierFocusableRef } from './focusRef.js';
import { HappierControlsInTabOrderContext } from './hostedControlTabStop.js';
import { nativeCollectionItem } from '../collection/semantics.js';
import { HAPPIER_READ_ONLY_WEB_CURSOR_STYLE } from '../form/fieldReadOnly.js';
import type {
  HappierFocusable,
  HappierGestureResponderEvent,
  HappierStyleProp,
} from '../portableTypes.js';

/**
 * The single implementation owner for Happier's pressable interaction
 * (UI-T27) — the mechanism behind every button, icon button and plugin action.
 *
 * Extracted from `apps/ui/sources/components/ui/buttons/IconButton.tsx` and
 * `RoundButton.tsx`, which each carried their OWN copy of it: `IconButton`
 * detected a thenable with a local `isPromiseLike` and guarded reentry with a
 * `busyRef`, while `RoundButton` ran a separate `setLoading(true)` around its
 * `action` prop and left the same-tick reentry hole open. Two owners for one
 * press→pending machine had already drifted; this is the consolidation, not a
 * third copy.
 *
 * What it owns:
 *
 * - **Async-pending lifecycle.** A press handler that returns a thenable puts
 *   the control in a busy state until the promise SETTLES — resolve or reject
 *   alike. A rejection clears pending without fabricating an error status,
 *   because the caller, not the button, owns what a failure means.
 * - **Same-tick reentry.** The guard is a ref, not the rendered state: React has
 *   not committed `busy` yet when a second press arrives in the same tick, and a
 *   state-only guard fires the action twice.
 * - **Unmount safety.** A promise that settles after unmount must not set state.
 * - **Interaction state.** `pressed`/`hovered`/`focused` reach the style callback
 *   AND the children, so a control can react to hover without a second state.
 *   React Native Web reports `hovered`/`focused` in the press state; the
 *   `react-native` types do not model them, so they are merged here once rather
 *   than re-normalized by every caller.
 * - **Accessibility identity.** Role, label, hint and the composed
 *   `busy`/`disabled`/`selected` state, so a pending control announces itself as
 *   busy instead of silently ignoring presses.
 *
 * What it deliberately does NOT own: colour, chrome and typography. Those come
 * from the caller's `style` callback — Happier core resolves them from
 * Unistyles, a plugin surface from its projected theme (§3.10.2). One mechanism,
 * two chromes, is the split this seam exists to make; one chrome, two
 * mechanisms, is what it removes.
 */
/**
 * The interaction facts THIS owner holds, available to content and overlays.
 *
 * Native paint layers need the same press fact as CSS chrome. The existing
 * press-in/out boundary supplies it to content without changing its parent.
 */
export type HappierPressableState = Readonly<{
  pressed: boolean;
  hovered: boolean;
  focused: boolean;
  /** Composite-widget roving highlight; it is not a semantic selected value. */
  highlighted: boolean;
  selected: boolean;
  /** An async press is in flight, or the caller declared the control busy. */
  busy: boolean;
  /** Declared disabled, or disabled because a press is in flight. */
  disabled: boolean;
}>;

/** {@link HappierPressableState} plus the per-frame press flag. */
export type HappierPressableStyleState = HappierPressableState & Readonly<{ pressed: boolean }>;

export type HappierPressableRole = 'button' | 'checkbox' | 'link' | 'radio' | 'tab' | 'switch' | 'menuitem' | 'menuitemcheckbox' | 'menuitemradio' | 'option';

export type HappierPressableProps = Readonly<{
  /**
   * Runs on press. Return a thenable to get the pending lifecycle; return
   * anything else (including nothing) for an instantaneous action.
   */
  onPress: (event?: HappierGestureResponderEvent) => unknown;
  onPressIn?: (event?: HappierGestureResponderEvent) => void;
  /** A pointer press leaves focus with its current editor/input; keyboard traversal is unchanged. */
  preserveFocusOnPress?: boolean;
  /** The host preference for core controls outside a surface accessibility provider. */
  reducedMotion?: boolean;
  /** Pairs with `onPressIn`: fires when the press releases or is cancelled. */
  onPressOut?: (event?: HappierGestureResponderEvent) => void;
  /** Native touch context invocation; callers retain the semantic outcome. */
  onLongPress?: (event?: HappierGestureResponderEvent) => void;
  /** Web context invocation; this is absent from React Native's native prop model. */
  onContextMenu?: (event: unknown) => void;
  /** Framework-neutral keyboard hook used by compound selection owners; inactive while disabled or busy. */
  onKeyDown?: (key: string, event: unknown) => boolean;
  /**
   * Reports this control's own focus transitions to a composite owner.
   *
   * A tablist, listbox or menu has to know which of its controls currently
   * holds focus in order to recover it when that control is removed. Reading
   * `document.activeElement` after the removal cannot answer that — the node is
   * already gone and platforms disagree about where focus went — so the fact is
   * published while the control still exists. This is not a second focus state:
   * it is emitted from the one this owner already keeps.
   */
  onFocusChange?: (focused: boolean) => void;
  /** The pointer's hover entering and leaving, from the same hover fact the chrome uses (never touch). */
  onHoverChange?: (hovered: boolean) => void;
  /**
   * The control stays hovered while the pointer is on a control inside it. A row that shows its actions on hover
   * needs this: otherwise the row's hover ends on the action itself and takes it away.
   */
  hoverWithin?: boolean;
  disabled?: boolean;
  /**
   * The control shows a value that cannot be changed right now (a field read under its ask, `HappierField readOnly`):
   * it takes no press, key, hover or focus and is announced as read-only, but it is not disabled, so it never dims.
   */
  readOnly?: boolean;
  /**
   * A disabled control that can say why. When given, the control stays reachable while disabled:
   * it keeps its tab stop, hover and press, still announces itself disabled, and a press (pointer,
   * touch or keyboard) calls this instead of `onPress`, with the press event. The caller shows its
   * reason here, so a touch user who cannot hover still learns why the control does nothing.
   */
  onDisabledPress?: (event?: HappierGestureResponderEvent) => void;
  /**
   * Declare the busy state instead of deriving it from the press promise, for a
   * control whose work is owned elsewhere. A declared or derived true value
   * keeps the control busy; `false` cannot hide a promise this owner started.
   */
  busy?: boolean;
  /** An enclosing field has an invalid value. RNW receives `aria-invalid`. */
  invalid?: boolean;
  /** The enclosing field's validation message identity, when invalid. */
  errorMessageId?: string;
  /**
   * The identity of the element that DESCRIBES this control, beside its name.
   *
   * React Native Web has no `accessibilityHint` mapping at all, so a hint alone
   * reaches native assistive technology and nothing on the web. A caller that
   * owns a description renders it with a stable `nativeID` and names that id
   * here, which is the one description relationship RNW actually emits.
   */
  describedById?: string;
  /** Visual/current-row state owned by a composite widget's roving selection. */
  highlighted?: boolean;
  selected?: boolean;
  /**
   * Identifies the current item, or the current page for a navigation row. Maps to `aria-current`
   * on web and the selected state on native.
   */
  current?: true | 'page';
  expanded?: boolean;
  /** Position within a list-like composite role, projected to native/RNW ARIA. */
  accessibilityPositionInSet?: number;
  /** Total size for a list-like composite role, projected to native/RNW ARIA. */
  accessibilitySetSize?: number;
  hasPopup?: 'dialog' | 'menu' | 'listbox';
  /** Checked state; `mixed` announces a partially checked checkbox or checkbox menu item. */
  checked?: boolean | 'mixed';
  accessibilityRole?: HappierPressableRole;
  /**
   * ARIA-only composite role (a menu's checked items, a tree's items); native assistive tech uses
   * accessibilityRole.
   */
  webRole?: 'menuitemcheckbox' | 'menuitemradio' | 'treeitem';
  /** Nesting level of a tree item (1-based), projected to `aria-level`. */
  accessibilityLevel?: number;
  accessibilityLabel?: string;
  /** Pointer-only chart marks retain inspection without a duplicate accessible control. */
  accessible?: boolean;
  accessibilityHint?: string;
  disabledReason?: string | undefined;
  /** The control's current value, announced by native assistive technology and RNW ARIA. */
  accessibilityValue?: Readonly<{ min?: number; max?: number; now?: number; text?: string }>;
  /** Native assistive actions, supplied by the owning domain operation. */
  accessibilityActions?: readonly Readonly<{ name: string; label?: string }>[];
  onAccessibilityAction?: (event: Readonly<{ nativeEvent: Readonly<{ actionName: string }> }>) => void;
  /**
   * A precise pointer's extra press reach, forwarded as React Native `hitSlop`. Where the control has
   * a hit area (a finger, or a declared `hitTarget`), the hit area replaces it.
   */
  hitSlop?: number | Readonly<{ top?: number; bottom?: number; left?: number; right?: number }>;
  /**
   * The smallest hit area this control asks for, beyond the environment's touch target (44, 48 on
   * Android, under a finger). It never changes the drawn size: the hit area reaches past the drawn box
   * (native `hitSlop`, an invisible frame on the web).
   */
  hitTarget?: number;
  /**
   * How far the hit area may reach past the drawn box on each side: half the gap to a neighbour, or the
   * free space to a clipping edge. Omitted sides reach as far as the target needs; `0` keeps the hit
   * area on the drawn box (a control whose own frame already owns its reach).
   */
  hitReach?: HappierHitReach;
  testID?: string;
  themeSurface?: SurfaceAddress;
  /** Stable host data attributes, including the public theme surface address. */
  dataSet?: Readonly<Record<string, string>>;
  /** Internal composite-widget focus registration; disabled controls report no target. */
  controlRef?: (instance: HappierFocusable | null) => void;
  /** Web roving-tabindex projection for composite widgets. */
  tabIndex?: -1 | 0;
  /** Stable DOM/native identity for labelled relationships. */
  nativeID?: string;
  /** Web tab-to-panel relationship. */
  controls?: string;
  /** Web ARIA shortcut declaration for a composite row's owner-defined key. */
  keyboardShortcuts?: string;
  style?: HappierStyleProp | ((state: HappierPressableStyleState) => HappierStyleProp);
  /**
   * Rendered beside the pressable rather than inside it, in a relatively
   * positioned anchor.
   *
   * This exists for exactly one reason: a hover/focus affordance such as a
   * tooltip must read the control's interaction state but must NOT join its
   * accessibility subtree, or a screen reader announces the hint as part of the
   * button's own name. Without it, `IconButton` would have to keep a second
   * hover/focus state beside this one — which is the duplication this owner
   * removes. Callers that need no overlay pay nothing: the anchor is not
   * rendered at all.
   */
  overlay?: (state: HappierPressableState) => ReactNode;
  children?: ReactNode | ((state: HappierPressableState) => ReactNode);
}>;

/**
 * React Native Web reports hover and focus in the press state; the
 * `react-native` types stop at `pressed`.
 */
type WebPressState = Readonly<{ pressed: boolean; hovered?: boolean; focused?: boolean }>;

function isThenable(value: unknown): value is PromiseLike<unknown> {
  if (value === null) return false;
  const valueType = typeof value;
  if (valueType !== 'object' && valueType !== 'function') return false;
  return typeof (value as { then?: unknown }).then === 'function';
}

export function readKeyboardEventKey(event: unknown): string | null {
  if (!event || typeof event !== 'object') return null;
  const candidate = event as Readonly<{
    key?: unknown;
    nativeEvent?: Readonly<{ key?: unknown }>;
  }>;
  const key = candidate.nativeEvent?.key ?? candidate.key;
  return typeof key === 'string' ? key : null;
}

export function isKeyboardGeneratedClick(event: unknown): boolean {
  if (!event || typeof event !== 'object') return false;
  const candidate = event as Readonly<{
    detail?: unknown;
    nativeEvent?: Readonly<{ detail?: unknown }>;
  }>;
  return (candidate.nativeEvent?.detail ?? candidate.detail) === 0;
}

const anchorStyle: ViewStyle = { position: 'relative' };


function isTouchPointer(event: unknown): boolean {
  const native = (event as { nativeEvent?: { pointerType?: unknown } } | null)?.nativeEvent;
  return native?.pointerType === 'touch';
}

/** Whether this focus shows its ring: {@link isHappierFocusVisible} for the focused element. */
function isFocusVisible(event: unknown): boolean {
  return isHappierFocusVisible((event as { target?: unknown } | null)?.target);
}

export function HappierPressable({
  onPress,
  onPressIn,
  preserveFocusOnPress,
  reducedMotion: hostReducedMotion,
  onPressOut,
  onLongPress,
  onContextMenu,
  onKeyDown,
  onFocusChange,
  onHoverChange,
  hoverWithin,
  disabled,
  readOnly,
  onDisabledPress,
  busy,
  invalid,
  errorMessageId,
  describedById,
  highlighted,
  selected,
  current,
  expanded,
  accessibilityPositionInSet,
  accessibilitySetSize,
  hasPopup,
  checked,
  accessibilityRole = 'button',
  webRole,
  accessibilityLevel,
  accessibilityLabel,
  accessible,
  accessibilityHint,
  disabledReason,
  accessibilityValue,
  accessibilityActions,
  onAccessibilityAction,
  hitSlop,
  hitTarget,
  hitReach,
  testID,
  dataSet,
  themeSurface,
  controlRef,
  tabIndex,
  nativeID,
  controls,
  keyboardShortcuts,
  style,
  overlay,
  children,
}: HappierPressableProps) {
  const host = useOptionalPluginUiPresentationHost();
  const runPress = host?.runPress;
  const [pendingPress, setPendingPress] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const pointerWithin = useRef(false);
  const surfaceReducedMotion = useOptionalHappierUiAccessibility()?.reducedMotion;
  const reducedMotion = surfaceReducedMotion === true || hostReducedMotion === true;
  const [focused, setFocused] = useState(false);
  const inTabOrder = useContext(HappierControlsInTabOrderContext);
  // Web: losing focus commits after the focus move has settled. A focus-dependent overlay (a
  // tooltip, its anchor) that unmounted inside the blur event removed nodes while the document's
  // active element was briefly <body>; a trapped focus scope (the web modal's) reads that as "the
  // focused element was removed" and pulls focus to its container, so Tab never reached the next
  // control (composer chips after "Open prompts").
  const blurCommitRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (blurCommitRef.current !== null) clearTimeout(blurCommitRef.current);
  }, []);
  // Menu focus can blur RNW's responder after a hold; its compatibility mouse
  // press then clears RNW's long-press flag. Keep the context gesture consumed
  // until a new physical pointer or keyboard activation, including right-click.
  const contextPressRef = useRef(false);
  const pendingRef = useRef(false);
  const controlNodeRef = useRef<HappierFocusable | null>(null);
  // RNW's PressResponder processes keydown before its caller hook. A compound
  // widget that consumed Enter has already published its outcome, so ignore
  // the paired deferred press once: RNW calls it from document keyup for a
  // non-native control and the browser emits a detail-0 click for a native
  // button. This is intentionally a one-key fact, not a second lifecycle.
  const consumedKeyboardPressRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const isBusy = busy === true || pendingPress;
  const isDisabled = disabled === true || isBusy;
  // Read-only refuses everything a disabled control refuses, and also the tab stop and hover it keeps no reason for.
  const reasonId = useId();
  const reason = disabled === true ? disabledReason : undefined;
  const inert = isDisabled || readOnly === true;
  const readOnlyCursor = Platform.OS === 'web' && readOnly === true && !isDisabled ? HAPPIER_READ_ONLY_WEB_CURSOR_STYLE : null;
  // Disabled but explaining itself: reachable (focus, hover, press) while every action stays refused.
  const explainsDisabled = disabled === true && (reason !== undefined || (!isBusy && onDisabledPress !== undefined));
  // Admission may open a dialog asynchronously. Keep its opener focused so the modal owner
  // can capture it; the existing pending guard still refuses every repeated activation.
  const keepsDisabledReachable = explainsDisabled || (Platform.OS === 'web' && isBusy);
  // React Native Web writes `aria-disabled` from its own `disabled` prop, which stays false here so the
  // control keeps its tab stop and press. The element still has to announce itself disabled, so the
  // one attribute RNW overwrote is restored while the control is busy or explains its refusal.
  // On leaving that state the node gets the value the next render owns, read from a ref updated during
  // render (cleanup runs after the next commit).
  const isDisabledRef = useRef(isDisabled);
  isDisabledRef.current = isDisabled;
  useEffect(() => {
    if (Platform.OS !== 'web' || !keepsDisabledReachable) return;
    const node = controlNodeRef.current as unknown as { setAttribute?: (name: string, value: string) => void } | null;
    node?.setAttribute?.('aria-disabled', 'true');
    return () => node?.setAttribute?.('aria-disabled', String(isDisabledRef.current));
  }, [keepsDisabledReachable]);

  useEffect(() => {
    // StrictMode probes setup -> cleanup -> setup. Reasserting this in setup
    // keeps async settlement live after the probe.
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const registerControl = useCallback((node: HappierFocusable | null) => {
    controlNodeRef.current = node;
    controlRef?.(inert ? null : node);
  }, [controlRef, inert]);
  const setControlRef = useHappierFocusableRef(registerControl, inert);

  const handlePress = useCallback((event?: HappierGestureResponderEvent) => {
    if (contextPressRef.current) return;
    const key = readKeyboardEventKey(event);
    const consumedKey = consumedKeyboardPressRef.current;
    if (consumedKey !== null && (
      key === consumedKey
      || (consumedKey === 'Enter' && isKeyboardGeneratedClick(event))
    )) {
      consumedKeyboardPressRef.current = null;
      return;
    }
    // A pointer or an unrelated press cannot be the paired keyboard default;
    // never let a lost keyup suppress a later real action.
    consumedKeyboardPressRef.current = null;
    if (pendingRef.current || busy === true || readOnly === true) return;
    if (disabled === true) {
      onDisabledPress?.(event);
      return;
    }

    const result = runPress ? runPress(event, () => onPress(event)) : onPress(event);
    if (!isThenable(result)) return;

    pendingRef.current = true;
    setPendingPress(true);
    void Promise.resolve(result).catch(() => undefined).finally(() => {
      pendingRef.current = false;
      if (mountedRef.current) setPendingPress(false);
    });
  }, [busy, disabled, onDisabledPress, onPress, readOnly, runPress]);

  const handleKeyDown = useCallback((event: unknown) => {
    // RNW still forwards custom keys while disabled. Admit them through the
    // same pending/disabled guard as a press before a compound owner can edit.
    if (pendingRef.current || disabled === true || busy === true || readOnly === true) return;
    const candidate = event as Readonly<{
      preventDefault?: () => void;
      stopPropagation?: () => void;
    }>;
    const key = readKeyboardEventKey(event);
    if (key === null) return;
    contextPressRef.current = false;

    if (!onKeyDown?.(key, event)) {
      // RNW does not activate tabs, switches, checkboxes or radios with Space. Keep that press semantic
      // here; compound widgets that already handle it retain first refusal.
      if (Platform.OS === 'web' && (accessibilityRole === 'tab' || accessibilityRole === 'switch' || accessibilityRole === 'checkbox' || accessibilityRole === 'radio') && (key === ' ' || key === 'Spacebar')) {
        candidate.preventDefault?.();
        candidate.stopPropagation?.();
        handlePress({ nativeEvent: { key } });
        return;
      }
      if (Platform.OS === 'web' && key === 'Enter') consumedKeyboardPressRef.current = null;
      // RNW leaves Enter on a link to the browser, which only follows an element with an address.
      if (Platform.OS === 'web' && accessibilityRole === 'link' && key === 'Enter') {
        candidate.preventDefault?.();
        candidate.stopPropagation?.();
        handlePress(event as HappierGestureResponderEvent);
      }
      return;
    }

    // RNW 0.21.2 considers Enter valid for every pressable role and has
    // already armed its document keyup here. Space is only responder-owned
    // for a buttonish target, while our composite radio Space path is owned
    // by ItemGroup and never reaches that deferred press.
    if (Platform.OS === 'web' && key === 'Enter') consumedKeyboardPressRef.current = key;
    candidate.preventDefault?.();
    candidate.stopPropagation?.();
  }, [accessibilityRole, busy, disabled, handlePress, onKeyDown, readOnly]);

  const state: HappierPressableState = {
    pressed: pressed && !inert,
    hovered: hovered && readOnly !== true,
    focused: focused && readOnly !== true,
    highlighted: highlighted === true,
    selected: selected === true,
    busy: isBusy,
    disabled: isDisabled,
  };

  const surfaceBinding = useThemeSurfaceBinding(themeSurface === undefined ? undefined : resolveThemeSurfaceAddress(themeSurface, { ...state, checked: checked === true, expanded }));
  const renderedContent = typeof children === 'function' ? children(state) : children;
  const hitArea = useHappierHitArea({
    restingStyle: () => (typeof style === 'function' ? style({ ...state, pressed: false }) : style),
    hitTarget,
    hitReach,
    hitSlop,
  });
  const content = hitArea.frame === null ? renderedContent : <>{hitArea.frame}{renderedContent}</>;
  const webContextMenuProps = Platform.OS === 'web' && onContextMenu && !inert
    ? { onContextMenu: (event: unknown) => {
      contextPressRef.current = true;
      onContextMenu(event);
    } }
    : undefined;
  const nativeAccessibilityRole = accessibilityRole === 'option'
    ? undefined
    : accessibilityRole === 'menuitemcheckbox'
      ? 'checkbox'
      : accessibilityRole === 'menuitemradio'
        ? 'radio'
        : accessibilityRole;
  const webAccessibilityRole = webRole ?? accessibilityRole;
  const platformRoleProps = Platform.OS === 'web'
    ? { role: webAccessibilityRole }
    : { accessibilityRole: nativeAccessibilityRole };
  const semanticSelected = accessibilityRole === 'option' || accessibilityRole === 'tab' || webRole === 'treeitem'
    ? selected === true
    : Platform.OS !== 'web' && current !== undefined ? true : undefined;
  const semanticChecked = accessibilityRole === 'button' ? undefined : checked;
  // The `aria-posinset`/`aria-setsize` pair below is React Native Web only —
  // React Native maps neither on a device. Android's accessibility service reads
  // membership from `accessibilityCollectionItem`, which React Native's Android
  // view config accepts but its published types omit. Derived from the SAME two
  // values as the web aliases, so the two channels cannot disagree.
  const collectionItem = Platform.OS === 'web'
    || accessibilityPositionInSet === undefined
    || accessibilitySetSize === undefined
    ? undefined
    : nativeCollectionItem(accessibilityPositionInSet - 1);
  // Preserve a static style as a static host prop. Besides avoiding a needless
  // callback for declarative chrome that has no press-state variation, this
  // keeps the host's resolved semantic theme projection observable to the
  // renderer. Stateful callers still receive the complete shared interaction
  // state below.
  const pressableStyle = typeof style === 'function'
    ? (pressState: WebPressState) => {
      // React Native Web reports hover and focus here too. Merging them with
      // the locally tracked values keeps the chrome correct on a renderer that
      // reports only one of the two.
      const web = pressState as WebPressState;
      const styleState: HappierPressableStyleState = {
        ...state,
        hovered: readOnly !== true && (web.hovered === true || hovered),
        // On web RNW reports any focus, including the focus a pointer press leaves behind; the
        // ring follows the browser's focus-visible decision instead (keyboard focus only).
        focused: readOnly !== true && (Platform.OS === 'web' ? focused : web.focused === true || focused),
        pressed: readOnly !== true && pressState.pressed,
      };
      return style(styleState);
    }
    // Native Unistyles accepts an omitted static style, but enumerates null.
    // Callers may legitimately have no chrome (for example a delegated ring).
    : style ?? undefined;

  const pressable = (
    <ReactNativePressable
      ref={setControlRef}
      nativeID={nativeID}
      testID={testID}
      {...{ dataSet: surfaceBinding.dataSet ?? dataSet }}
      {...platformRoleProps}
      accessibilityLabel={accessibilityLabel}
      accessible={accessible}
      aria-hidden={accessible === false ? true : undefined}
      accessibilityHint={reason ?? accessibilityHint}
      accessibilityValue={accessibilityValue}
      // RNW ignores the native value object; project its fields from the same caller-owned value.
      aria-valuemin={accessibilityValue?.min}
      aria-valuemax={accessibilityValue?.max}
      aria-valuenow={accessibilityValue?.now}
      aria-valuetext={accessibilityValue?.text}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={inert ? undefined : onAccessibilityAction}
      // Emitted in BOTH prop shapes on purpose, from one computed fact.
      // `accessibilityState` is React Native's documented primary API and the
      // shape the app's existing renderer assertions read; React Native Web
      // drops it entirely and maps only the `aria-*` aliases to real DOM
      // attributes. Sending one shape would leave a pending control silent to a
      // screen reader on the other platform. React Native resolves the aliases
      // over the object, and both are derived here from the same values, so
      // they cannot disagree.
      accessibilityState={{ busy: isBusy, checked: semanticChecked, disabled: isDisabled, expanded,
        selected: Platform.OS === 'web' ? semanticSelected : selected }}
      aria-busy={isBusy || undefined}
      aria-disabled={isDisabled || undefined}
      aria-readonly={readOnly === true && !isDisabled ? true : undefined}
      aria-selected={Platform.OS === 'web' && current !== undefined ? undefined : semanticSelected}
      aria-pressed={webAccessibilityRole === 'button' ? selected : undefined}
      aria-current={current}
      aria-level={accessibilityLevel}
      aria-posinset={accessibilityPositionInSet}
      aria-setsize={accessibilitySetSize}
      // @ts-expect-error React Native's published types omit the Android-only collection-item prop its view config accepts.
      accessibilityCollectionItem={collectionItem}
      aria-checked={semanticChecked}
      aria-invalid={invalid || undefined}
      aria-errormessage={invalid ? errorMessageId : undefined}
      aria-describedby={reason === undefined ? describedById : [describedById, reasonId].filter(Boolean).join(' ')}
      aria-expanded={expanded}
      aria-haspopup={hasPopup}
      aria-controls={controls}
      aria-keyshortcuts={keyboardShortcuts}
      // React Native's View makes `tabIndex` its `focusable`, and only a focusable Android view takes the click that
      // Enter, Space and the D-pad centre fire. Native has no roving arrow keys (they are web key handlers), while
      // Android Tab still reaches the control through `accessible`; so a roving `-1` stays on the web and a native
      // control drops out of the keyboard only while it is disabled.
      tabIndex={(isDisabled && !keepsDisabledReachable) || readOnly === true ? -1 : Platform.OS === 'web' ? (inTabOrder ? tabIndex : -1) : undefined}
      disabled={isDisabled && !keepsDisabledReachable}
      // A touch target is a hit area, never a drawn size: native reaches it with hitSlop, the web
      // (whose Pressable ignores hitSlop) with the invisible frame above, and the box keeps its size.
      hitSlop={hitArea.hitSlop}
      onLayout={hitArea.onLayout}
      onPress={handlePress}
      onPointerDown={Platform.OS === 'web' ? event => {
        contextPressRef.current = false;
        // The pointer is now the input: a ring this control took from earlier keyboard focus goes with it, as a
        // pointer focus never shows one (`isHappierFocusVisible`); otherwise Tab-then-click kept the ring (R6 L-R6-2).
        setFocused(false);
        if (preserveFocusOnPress) event.preventDefault();
      } : undefined}
      onPressIn={(event) => { if (Platform.OS !== 'web') contextPressRef.current = false; setPressed(true); onPressIn?.(event); }}
      onPressOut={(event) => { setPressed(false); onPressOut?.(event); }}
      onLongPress={inert || !onLongPress ? undefined : (event) => {
        contextPressRef.current = true;
        onLongPress(event);
      }}
      {...webContextMenuProps}
      onKeyDown={Platform.OS === 'web' ? handleKeyDown : undefined}
      // A finger has no hover: a touch that RNW reports as a pointer entering never paints hover
      // chrome or opens a hover tooltip.
      onHoverIn={(event: unknown) => { if (isTouchPointer(event) || pointerWithin.current) return; setHovered(true); onHoverChange?.(true); }}
      onHoverOut={() => { if (pointerWithin.current) return; setHovered(false); onHoverChange?.(false); }}
      // React Native Web ends a control's hover when the pointer enters a control inside it; entering and leaving
      // the element itself does not.
      onPointerEnter={hoverWithin ? (event: unknown) => {
        if (isTouchPointer(event) || (isDisabled && !keepsDisabledReachable)) return;
        pointerWithin.current = true; setHovered(true); onHoverChange?.(true);
      } : undefined}
      onPointerLeave={hoverWithin ? () => { pointerWithin.current = false; setHovered(false); onHoverChange?.(false); } : undefined}
      onFocus={(event: unknown) => {
        if (blurCommitRef.current !== null) clearTimeout(blurCommitRef.current);
        blurCommitRef.current = null;
        setFocused(isFocusVisible(event));
        onFocusChange?.(true);
      }}
      onBlur={() => {
        if (Platform.OS === 'web') {
          if (blurCommitRef.current !== null) clearTimeout(blurCommitRef.current);
          blurCommitRef.current = setTimeout(() => {
            blurCommitRef.current = null;
            setFocused(false);
          }, 0);
        } else {
          setFocused(false);
        }
        onFocusChange?.(false);
      }}
      // A stateful control takes the shared hover timing (in at once, out over `hoverMs`) first, so one that eases its
      // press composes both through `happierInteractionTransitionStyle` and wins; the style is shared, not built.
      style={typeof pressableStyle === 'function' ? (state) => [
        happierHoverPaintTransitionStyle((state as WebPressState).hovered === true || hovered || state.pressed, reducedMotion),
        pressableStyle(state), surfaceBinding.style, readOnlyCursor,
      ] as StyleProp<ViewStyle> : [pressableStyle, surfaceBinding.style, readOnlyCursor] as StyleProp<ViewStyle>}
    >
      {content}
    </ReactNativePressable>
  );

  const explanation = reason === undefined || Platform.OS !== 'web' ? null : <>
    <Text nativeID={reasonId} style={{ display: 'none' }}>{reason}</Text>
    {hovered || focused ? host?.renderPassiveControlTooltip?.({
      anchorRef: controlNodeRef, label: reason, activationKey: reason, hovered, focused,
    }) : null}
  </>;
  if (!overlay) return <>{pressable}{explanation}</>;

  return (
    <View style={anchorStyle}>
      {pressable}
      {overlay(state)}
      {explanation}
    </View>
  );
}
