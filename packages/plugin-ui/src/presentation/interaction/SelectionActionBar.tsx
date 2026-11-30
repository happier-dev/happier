import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Animated, View, type LayoutChangeEvent } from 'react-native';

import { useOptionalHappierUiAccessibility, useOptionalHappierUiPlatform } from '../../environment/context.js';
import { useHappierTouchPrimaryPointer } from '../../environment/interactiveTarget.js';
import type { HappierPortableStyle, HappierStyleProp } from '../portableTypes.js';
import { HAPPIER_MOTION_V1 } from './motion.js';
import { HappierPressable } from './Pressable.js';
import { HAPPIER_PRESS_FEEDBACK_V1 } from './pressFeedback.js';
import { HappierMaterialSurface, type HappierSurfaceProps } from '../layout/Surface.js';
import { useOptionalPluginUiPresentationHost } from '../../presentationHost/context.js';
import { HAPPIER_FOCUS_RING_DELEGATED_STYLE, happierFocusRingStyle } from './focusVisible.js';

/**
 * The ONE selection action bar (ui-primitives-audit §4): what every "N selected · actions · ✕" surface
 * draws — a plugin's `List.SelectionActionBar`, the transcript's and a conversation's message selection,
 * and the session list's bulk actions. It owns chrome only: the floating material, the count (a chip that
 * offers Select all), one primary action in the inverted fill beside quiet ones, whether labels show, the ⋯
 * fold, the ✕, and a short enter/exit. It owns no selection, no execution, no confirmation and no progress —
 * each consumer keeps those and hands the bar a label and actions for the state it is in.
 */
export type HappierSelectionActionBarAction = Readonly<{
  id: string;
  /** Already-translated. Printed while the bar's labels show; always the action's spoken name and help text. */
  label: string;
  accessibilityLabel?: string;
  /** One `primary` per bar; `destructive` for the irreversible one. Everything else is quiet. */
  emphasis?: 'primary' | 'secondary' | 'destructive';
  disabled?: boolean;
  /** Work this action started is in flight; the press is refused until it settles. */
  busy?: boolean;
  testID?: string;
  /** The action's glyph in the ink and size the bar asks for: before its label, or alone when labels give way. */
  renderIcon: (color: string, size: number) => ReactNode;
  /** The keyboard command this action also runs: the host's hint shows its keys (help text, held-modifier badge). */
  shortcutCommandId?: string;
  /** The action's owning menu is open, so its help yields to that menu. */
  hintHidden?: boolean;
  /** `menu`: a rare action that always waits under ⋯, so the frequent ones keep their room. */
  placement?: 'inline' | 'menu';
  /**
   * The bar hosts a choice (a finding's decision) rather than verbs on a selection: the chosen option wears the
   * primary fill and is announced as the checked radio. Options of one choice are all `secondary`.
   */
  selected?: boolean;
  /** Under ⋯, a rule sets this row apart from the verbs above it: the bar's own setting (Customize bar…), not a verb. */
  separated?: boolean;
  onPress: () => unknown;
  /**
   * A held finger or a right-click on the verb: its runtime's placement menu (keep in bar, move to ⋯, customize).
   * `anchor` is the held verb's own box, so the menu opens at that verb rather than at the middle of the bar.
   */
  onLongPress?: (anchor: Readonly<{ current: unknown }>) => void;
}>;

/** One row under ⋯: the folded action's name, glyph and keys, as the bar would have drawn it. */
export type HappierSelectionActionBarOverflowItem = Readonly<{
  id: string;
  label: string;
  disabled?: boolean;
  destructive?: boolean;
  testID?: string;
  renderIcon?: (color: string, size: number) => ReactNode;
  shortcutCommandId?: string;
  /** A rule above this row sets it apart from the verbs (the bar's own setting). */
  separated?: boolean;
}>;

/**
 * What the embedding runtime supplies, so the bar keeps each runtime's own typography (core's font
 * scale, a plugin's environment text), glyph set, anchored menu and help text without the bar owning a second one.
 */
export type HappierSelectionActionBarHost = Readonly<{
  Text: ComponentType<Readonly<{
    children: string;
    style: HappierPortableStyle;
    numberOfLines?: number;
    testID?: string;
    accessibilityLabel?: string;
    /** Tabular figures, so a changing count does not jitter. `fontVariant` is host-private, not portable style. */
    tabularNumbers?: boolean;
  }>>;
  /** `expand`: the count chip's small chevron; a runtime without one returns null. */
  renderGlyph: (glyph: 'dismiss' | 'more' | 'expand', color: string, size: number) => ReactNode;
  OverflowMenu: ComponentType<Readonly<{
    items: readonly HappierSelectionActionBarOverflowItem[];
    onSelect: (id: string) => void;
    accessibilityLabel: string;
    renderTrigger: (open: () => void, isOpen?: boolean) => ReactNode;
  }>>;
  /**
   * The runtime's help text around one control: its name (labels can give way to glyphs) and the keys of its
   * command, as a tooltip and a held-modifier badge. A runtime without either omits it.
   */
  ActionHint?: ComponentType<Readonly<{ label: string; shortcutCommandId?: string; hidden?: boolean; children: ReactNode }>>;
}>;

export type HappierSelectionActionBarProps = Readonly<{
  /** The bar keeps its last content through the exit, so it never flashes empty while it leaves. */
  visible: boolean;
  /**
   * "2 selected", or the state the consumer is in ("Archiving 2 of 5", "Archive 3 sessions?"). Omitted when the bar
   * hosts one thing's choice (a finding's decision): the page above already names what it acts on.
   */
  label?: string;
  labelAccessibilityLabel?: string;
  labelTestID?: string;
  /**
   * How many are selected, when `label` says so. The count is what lets the bar trade labels for glyphs: it shortens
   * to the number when they give way. A bar without it (confirm, progress, a result, a choice) keeps every word.
   */
  count?: number;
  /** Offered from the count, which then becomes a chip that opens it. */
  selectAll?: Readonly<{ label: string; onPress: () => unknown; shortcutCommandId?: string; testID?: string }>;
  /** One quiet fact after the label ("Copied"). */
  status?: string | null;
  statusTestID?: string;
  actions: readonly HappierSelectionActionBarAction[];
  /** Omitted for a bar that stands for as long as its page does (a decision bar): nothing to leave. */
  dismiss?: Readonly<{
    /** Spoken name of the ✕; printed instead of the glyph with `presentation: 'label'`. */
    label: string;
    /** `label` when the one dismiss control does something other than clear (Stop, Done). */
    presentation?: 'glyph' | 'label';
    onPress: () => unknown;
    disabled?: boolean;
    testID?: string;
    shortcutCommandId?: string;
  }>;
  /** Accessible name of the ⋯ that holds folded actions. */
  moreLabel?: string;
  /**
   * `pill` floats over a column; `capsule` is a phone bar standing in the tab bar's slot and shape (taller, round,
   * spread across the width).
   */
  shape?: 'pill' | 'capsule';
  /** The bar's resolved placement, including verbs folded by its measured width. Changes publish once per placement. */
  onLayoutChange?: (layout: HappierSelectionActionBarLayout) => void;
  /**
   * `foreground`: the bar's ink on its floating material. `background`: the material's fill, for a runtime that
   * paints no material of its own. `primary`: the inverted pair the one primary action (or the chosen option) wears.
   */
  colors: Readonly<{
    foreground: string;
    background?: string;
    primary: Readonly<{ background: string; foreground: string }>;
    destructive?: string;
    destructiveText?: string;
  }>;
  host: HappierSelectionActionBarHost;
  /** Defaults to the environment's reduced-motion fact. */
  reducedMotion?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  style?: HappierStyleProp;
  gradient?: HappierSurfaceProps['gradient'];
  renderMaterialSurface?: HappierSurfaceProps['renderMaterialSurface'];
}>;

export type HappierSelectionActionBarLayout = Readonly<{
  /** Every inline action prints its label, or none does: the bar never shows some labels and drops others. */
  labels: 'shown' | 'hidden';
  folded: boolean;
  inline: readonly HappierSelectionActionBarAction[];
  overflow: readonly HappierSelectionActionBarAction[];
}>;

/** Sub-pixel layout rounding: a bar this close to its column's width is filling it. */
const FILL_EPSILON_PX = 0.5;

/** The pill's and the phone capsule's measures (selection-bar lab D3): inset, action square, radii, glyph. */
const GEOMETRY = {
  pill: { inset: 4, action: 36, radius: 12, actionRadius: 8, glyph: 16 },
  touchPill: { inset: 6, action: 44, radius: 28, actionRadius: 22, glyph: 22 },
  capsule: { inset: 6, action: 44, radius: 28, actionRadius: 22, glyph: 22 },
} as const;
const ACTION_GAP = 2;

/**
 * What the bar shows, decided once from its own measured widths (the bar never grows past its column, so a bar
 * that fills it is the overflowing case):
 * - every listed action with its label when the labeled bar fits;
 * - else every action as a glyph alone when that fits, the count shortened to its number;
 * - else a glyph prefix that fits beside ⋯, the primary kept, the rest under ⋯.
 * A bar whose words are its state (`canHideLabels` false) keeps them and folds to its primary instead. Actions placed
 * in the `menu` are under ⋯ either way.
 */
export function resolveHappierSelectionActionBarLayout(input: Readonly<{
  actions: readonly HappierSelectionActionBarAction[];
  containerWidth: number;
  /** The bar's natural width with every listed action labeled. */
  labeledWidth: number;
  /** The bar's natural width with every listed action a glyph alone. */
  glyphWidth: number;
  canHideLabels: boolean;
  /** One glyph action and its gap; defaults to the pill's. */
  glyphSlotWidth?: number;
}>): HappierSelectionActionBarLayout {
  const listed = input.actions.filter((action) => action.placement !== 'menu');
  const menu = input.actions.filter((action) => action.placement === 'menu');
  const room = input.containerWidth - FILL_EPSILON_PX;
  const primary = listed.find((action) => action.emphasis === 'primary');
  if (input.containerWidth <= 0 || input.labeledWidth <= 0 || input.labeledWidth < room || listed.length === 0) {
    return { labels: 'shown', folded: false, inline: listed, overflow: menu };
  }
  if (!input.canHideLabels) {
    if (listed.length <= 1) return { labels: 'shown', folded: false, inline: listed, overflow: menu };
    const kept = primary ?? listed[0]!;
    return { labels: 'shown', folded: true, inline: [kept], overflow: [...listed.filter((action) => action !== kept), ...menu] };
  }
  if (input.glyphWidth <= 0 || input.glyphWidth < room) return { labels: 'hidden', folded: false, inline: listed, overflow: menu };
  const slot = input.glyphSlotWidth ?? GEOMETRY.pill.action + ACTION_GAP;
  const frame = input.glyphWidth - listed.length * slot - (menu.length > 0 ? slot : 0);
  const fits = Math.max(1, Math.min(listed.length, Math.floor((room - frame - slot) / slot)));
  let shown = listed.slice(0, fits);
  if (primary && !shown.includes(primary)) shown = [...shown.slice(0, -1), primary];
  return { labels: 'hidden', folded: true, inline: shown, overflow: [...listed.filter((action) => !shown.includes(action)), ...menu] };
}

/** Page reserves cover every supported bar shape, including a touch pill and the phone capsule. */
export const HAPPIER_SELECTION_ACTION_BAR_HEIGHT_PX = Math.max(...Object.values(GEOMETRY).map((geometry) => geometry.action + geometry.inset * 2));
/** Each action's hit area takes half of the gap to its neighbour, so two glyph actions never overlap. */
const ACTION_HIT_REACH = { left: ACTION_GAP / 2, right: ACTION_GAP / 2 } as const;
const DIVIDER_OPACITY = 0.16;
const LABEL_PADDING = 8;
const ENTER_OFFSET_Y = 8;

const labelTextStyle: HappierPortableStyle = { fontSize: 13, lineHeight: 18, fontWeight: '600' };
const capsuleLabelTextStyle: HappierPortableStyle = { fontSize: 15, lineHeight: 20, fontWeight: '600' };
const actionTextStyle: HappierPortableStyle = { fontSize: 13, lineHeight: 18, fontWeight: '500' };
const statusTextStyle: HappierPortableStyle = { fontSize: 12.5, lineHeight: 18 };
const CHEVRON_SIZE = 12;

/** Hidden from people and assistive tech, laid out at its natural width however narrow the column (lab D3 rule). */
const GHOST_CLIP: HappierPortableStyle = { position: 'absolute', left: 0, top: 0, width: 0, height: 0, overflow: 'hidden', opacity: 0 };
const GHOST_STAGE: HappierPortableStyle = { position: 'absolute', left: 0, top: 0, width: 10000, alignItems: 'flex-start' };

type Presented = Readonly<{
  label?: string;
  labelAccessibilityLabel?: string;
  labelTestID?: string;
  count?: number;
  selectAll?: HappierSelectionActionBarProps['selectAll'];
  status?: string | null;
  statusTestID?: string;
  actions: readonly HappierSelectionActionBarAction[];
  dismiss: HappierSelectionActionBarProps['dismiss'];
}>;

type Geometry = (typeof GEOMETRY)[keyof typeof GEOMETRY];

function actionBoxStyle(geometry: Geometry, labels: 'shown' | 'hidden'): HappierPortableStyle {
  return labels === 'shown'
    ? { height: geometry.action, minWidth: geometry.action, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, borderRadius: geometry.actionRadius }
    : { height: geometry.action, width: geometry.action, alignItems: 'center', justifyContent: 'center', borderRadius: geometry.actionRadius };
}

function formatCount(count: number): string {
  return count.toLocaleString();
}

export function HappierSelectionActionBar(props: HappierSelectionActionBarProps) {
  const accessibility = useOptionalHappierUiAccessibility();
  const platform = useOptionalHappierUiPlatform();
  const touchPrimaryPointer = useHappierTouchPrimaryPointer(platform?.platform);
  const reducedMotion = props.reducedMotion ?? accessibility?.reducedMotion ?? false;
  // One material for every bar: the host's selection-bar material (its floating edge and lift), the same one core's own
  // bars are handed; a host with only its general material paints that. Only a runtime with none fills the bar itself.
  const presentationHost = useOptionalPluginUiPresentationHost();
  const renderMaterialSurface = props.renderMaterialSurface ?? presentationHost?.renderSelectionBarMaterialSurface ?? presentationHost?.renderMaterialSurface;
  const [present, setPresent] = useState(props.visible);
  const presentedRef = useRef<Presented | null>(null);
  if (props.visible) {
    presentedRef.current = {
      label: props.label,
      labelAccessibilityLabel: props.labelAccessibilityLabel,
      labelTestID: props.labelTestID,
      count: props.count,
      selectAll: props.selectAll,
      status: props.status,
      statusTestID: props.statusTestID,
      actions: props.actions,
      dismiss: props.dismiss,
    };
  }
  const progress = useRef(new Animated.Value(props.visible ? 1 : 0)).current;
  const [containerWidth, setContainerWidth] = useState(0);
  const [labeledWidth, setLabeledWidth] = useState(0);
  const [glyphWidth, setGlyphWidth] = useState(0);
  // Each inline verb's own box, handed to its held menu as the anchor.
  const verbAnchors = useRef(new Map<string, { current: unknown }>()).current;
  const verbAnchor = (id: string) => {
    let anchor = verbAnchors.get(id);
    if (!anchor) { anchor = { current: null }; verbAnchors.set(id, anchor); }
    return anchor;
  };

  useEffect(() => {
    if (props.visible) setPresent(true);
    if (reducedMotion) {
      progress.setValue(props.visible ? 1 : 0);
      if (!props.visible) setPresent(false);
      return;
    }
    const animation = Animated.timing(progress, {
      toValue: props.visible ? 1 : 0,
      duration: HAPPIER_MOTION_V1.fastMs,
      useNativeDriver: false,
    });
    animation.start();
    // The bar leaves on the motion's own clock rather than on the animation callback, so the exit
    // lasts exactly the token's duration on every runtime.
    const exit = props.visible ? null : setTimeout(() => setPresent(false), HAPPIER_MOTION_V1.fastMs);
    return () => {
      animation.stop();
      if (exit !== null) clearTimeout(exit);
    };
  }, [progress, props.visible, reducedMotion]);

  const onContainerLayout = useCallback((event: LayoutChangeEvent) => {
    setContainerWidth(event.nativeEvent.layout.width);
  }, []);
  const onLabeledLayout = useCallback((event: LayoutChangeEvent) => {
    setLabeledWidth(event.nativeEvent.layout.width);
  }, []);
  const onGlyphLayout = useCallback((event: LayoutChangeEvent) => {
    setGlyphWidth(event.nativeEvent.layout.width);
  }, []);
  const presented = present || props.visible ? presentedRef.current : null;
  const shape = props.shape ?? 'pill';
  const geometry = shape === 'pill' && touchPrimaryPointer ? GEOMETRY.touchPill : GEOMETRY[shape];
  const layout = resolveHappierSelectionActionBarLayout({
    actions: presented?.actions ?? [],
    containerWidth,
    labeledWidth,
    glyphWidth,
    canHideLabels: presented?.count !== undefined,
    glyphSlotWidth: geometry.action + ACTION_GAP,
  });
  const reportedLayout = useRef<HappierSelectionActionBarLayout | null>(null);
  useEffect(() => {
    if (!props.visible || !props.onLayoutChange) return;
    const previous = reportedLayout.current;
    if (previous && previous.labels === layout.labels && previous.folded === layout.folded
      && previous.inline.length === layout.inline.length && previous.overflow.length === layout.overflow.length
      && previous.inline.every((action, index) => action.id === layout.inline[index]?.id)
      && previous.overflow.every((action, index) => action.id === layout.overflow[index]?.id)) return;
    reportedLayout.current = layout;
    props.onLayoutChange(layout);
  }, [layout, props.onLayoutChange, props.visible]);

  if (!presented) return null;
  const dismiss = presented.dismiss;
  const { foreground, primary } = props.colors;
  const Text = props.host.Text;
  const Hint = props.host.ActionHint;
  const capsule = shape === 'capsule';
  const fill = capsule || layout.folded;
  const listed = presented.actions.filter((action) => action.placement !== 'menu');
  const menuOnly = presented.actions.some((action) => action.placement === 'menu');
  const filled = (action: HappierSelectionActionBarAction) => action.emphasis === 'primary' || action.selected === true;
  const inkOf = (action: HappierSelectionActionBarAction) => filled(action)
    ? primary.foreground
    : action.emphasis === 'destructive' && props.colors.destructive ? props.colors.destructive : foreground;
  const labelInkOf = (action: HappierSelectionActionBarAction) => filled(action)
    ? primary.foreground
    : action.emphasis === 'destructive' ? props.colors.destructiveText ?? inkOf(action) : foreground;
  const hinted = (label: string, shortcutCommandId: string | undefined, key: string, node: ReactNode, hidden?: boolean) => (Hint
    ? <Hint key={key} label={label} shortcutCommandId={shortcutCommandId} hidden={hidden}>{node}</Hint>
    : node);
  const countText = (labels: 'shown' | 'hidden') => (labels === 'hidden' && presented.count !== undefined ? formatCount(presented.count) : presented.label ?? '');
  const countTextStyle = capsule ? capsuleLabelTextStyle : labelTextStyle;
  const chip = presented.selectAll !== undefined && presented.count !== undefined;

  // What both the bar and its two measuring ghosts draw for one action, so the measured width is the drawn one.
  const actionFace = (action: HappierSelectionActionBarAction, labels: 'shown' | 'hidden') => (
    <>
      {filled(action) ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: geometry.actionRadius, backgroundColor: primary.background }} />
      ) : null}
      {action.renderIcon(inkOf(action), geometry.glyph)}
      {labels === 'shown' ? <Text numberOfLines={1} style={{ ...actionTextStyle, color: labelInkOf(action) }}>{action.label}</Text> : null}
    </>
  );
  const countFace = (labels: 'shown' | 'hidden', testID?: string) => (
    <>
      <Text testID={testID} accessibilityLabel={chip ? undefined : presented.labelAccessibilityLabel} numberOfLines={1} tabularNumbers
        style={{ ...countTextStyle, color: foreground }}>{countText(labels)}</Text>
      {chip ? props.host.renderGlyph('expand', foreground, CHEVRON_SIZE) : null}
    </>
  );
  const countBoxStyle: HappierPortableStyle = chip
    ? { height: geometry.action, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: LABEL_PADDING, borderRadius: geometry.actionRadius }
    : { flexDirection: 'row', alignItems: 'center', paddingHorizontal: LABEL_PADDING };
  const divider = <View style={{ width: 1, height: 18, backgroundColor: foreground, opacity: DIVIDER_OPACITY, marginHorizontal: 2 }} />;
  const glyphBox: HappierPortableStyle = { height: geometry.action, minWidth: geometry.action, alignItems: 'center', justifyContent: 'center', borderRadius: geometry.actionRadius };
  const dismissBoxStyle: HappierPortableStyle = { ...glyphBox, paddingHorizontal: dismiss?.presentation === 'label' ? 10 : 0 };
  const dismissFace = dismiss ? (dismiss.presentation === 'label'
    ? <Text numberOfLines={1} style={{ ...actionTextStyle, color: foreground }}>{dismiss.label}</Text>
    : props.host.renderGlyph('dismiss', foreground, geometry.glyph)) : null;
  const rowStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: ACTION_GAP, paddingHorizontal: geometry.inset };

  // A measuring copy of the bar with every listed action inline, laid out at its natural width: never focusable,
  // never announced, never drawn. Its status is left out, since a status shrinks rather than folding the bar.
  const ghost = (labels: 'shown' | 'hidden', onLayout: (event: LayoutChangeEvent) => void) => (
    <View style={GHOST_STAGE}>
      <View onLayout={onLayout} style={rowStyle}>
        {presented.label !== undefined ? <View style={countBoxStyle}>{countFace(labels)}</View> : null}
        {presented.label !== undefined && presented.actions.length > 0 ? divider : null}
        {listed.map((action) => <View key={action.id} style={actionBoxStyle(geometry, labels)}>{actionFace(action, labels)}</View>)}
        {menuOnly ? <View style={glyphBox}>{props.host.renderGlyph('more', foreground, geometry.glyph)}</View> : null}
        {dismiss ? <View style={dismissBoxStyle}>{dismissFace}</View> : null}
      </View>
    </View>
  );

  const countNode = presented.label === undefined ? null : chip ? (
    <props.host.OverflowMenu
      accessibilityLabel={presented.labelAccessibilityLabel ?? presented.label}
      items={[{ id: 'select-all', label: presented.selectAll!.label, testID: presented.selectAll!.testID }]}
      onSelect={() => { presented.selectAll?.onPress(); }}
      renderTrigger={(open, isOpen) => hinted(presented.selectAll!.label, presented.selectAll!.shortcutCommandId, 'count', (
        <HappierPressable
          testID={presented.labelTestID}
          accessibilityLabel={presented.labelAccessibilityLabel ?? presented.label}
          hasPopup="menu"
          hitReach={ACTION_HIT_REACH}
          onPress={open}
          style={({ pressed, focused }) => ({ ...countBoxStyle, ...HAPPIER_FOCUS_RING_DELEGATED_STYLE,
            ...happierFocusRingStyle({ visible: focused, color: foreground, placement: 'inset' }), opacity: pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacity : 1 })}
        >
          {countFace(layout.labels)}
        </HappierPressable>
      ), isOpen)}
    />
  ) : (
    <View style={{ ...countBoxStyle, gap: 8, flexShrink: 1, minWidth: 0 }}>
      {countFace(layout.labels, presented.labelTestID)}
      {presented.status ? (
        <Text testID={presented.statusTestID} numberOfLines={1} style={{ ...statusTextStyle, color: foreground, opacity: 0.72 }}>
          {presented.status}
        </Text>
      ) : null}
    </View>
  );

  return (
    <View
      onLayout={onContainerLayout}
      pointerEvents={props.visible ? 'box-none' : 'none'}
      style={[{ width: '100%', alignItems: fill ? 'stretch' : 'center' }, props.style] as HappierStyleProp}
    >
      <View pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={GHOST_CLIP}>
        {ghost('shown', onLabeledLayout)}
        {presented.count !== undefined ? ghost('hidden', onGlyphLayout) : null}
      </View>
      <Animated.View
        role="toolbar"
        aria-label={props.accessibilityLabel}
        accessibilityLabel={props.accessibilityLabel}
        testID={props.visible ? props.testID : undefined}
        style={{
          maxWidth: '100%',
          opacity: progress,
          transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [ENTER_OFFSET_Y, 0] }) }],
        }}
      >
        <HappierMaterialSurface materialRole="floating" finishRole="floating" nested={false} gradient={props.gradient} renderMaterialSurface={renderMaterialSurface} style={{
          flexDirection: 'row', alignItems: 'center', justifyContent: fill ? 'space-between' : 'flex-start', gap: ACTION_GAP,
          maxWidth: '100%', padding: geometry.inset, borderRadius: geometry.radius,
          ...(props.colors.background === undefined || renderMaterialSurface ? {} : { backgroundColor: props.colors.background }),
        }}>
        {countNode}
        {presented.label !== undefined && chip && presented.status ? (
          <Text testID={presented.statusTestID} numberOfLines={1} style={{ ...statusTextStyle, color: foreground, opacity: 0.72, flexShrink: 1 }}>
            {presented.status}
          </Text>
        ) : null}
        {presented.label !== undefined && (layout.inline.length > 0 || layout.overflow.length > 0) ? divider : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: ACTION_GAP, ...(capsule ? { flex: 1, justifyContent: 'space-around' } : {}) }}>
          {layout.inline.map((action) => hinted(action.label, action.shortcutCommandId, action.id, (
            <View key={action.id} ref={(node) => { verbAnchor(action.id).current = node; }} collapsable={false}>
            <HappierPressable
              testID={action.testID}
              accessibilityLabel={action.accessibilityLabel ?? action.label}
              disabled={action.disabled}
              busy={action.busy}
              // One option of the bar's choice: announced as a radio, checked when chosen.
              {...(action.selected === undefined ? {} : { accessibilityRole: 'radio' as const, checked: action.selected })}
              hitReach={ACTION_HIT_REACH}
              onPress={action.onPress}
              {...(action.onLongPress ? {
                onLongPress: () => action.onLongPress?.(verbAnchor(action.id)),
                onContextMenu: (event: unknown) => {
                  (event as { preventDefault?: () => void }).preventDefault?.();
                  action.onLongPress?.(verbAnchor(action.id));
                },
              } : {})}
              // Rounded, never clipping: the hit area reaches past the pill, so its primary fill carries the radius itself.
              style={({ pressed, focused }) => ({
                ...actionBoxStyle(geometry, layout.labels),
                ...HAPPIER_FOCUS_RING_DELEGATED_STYLE,
                ...happierFocusRingStyle({ visible: focused, color: inkOf(action), placement: 'inset' }),
                opacity: action.disabled ? 0.45 : pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacity : 1,
              })}
            >
              {actionFace(action, layout.labels)}
            </HappierPressable>
            </View>
          ), action.hintHidden))}
          {layout.overflow.length > 0 ? (
            <props.host.OverflowMenu
              accessibilityLabel={props.moreLabel ?? ''}
              items={layout.overflow.map((action) => ({
                id: action.id,
                label: action.label,
                disabled: action.disabled || action.busy,
                destructive: action.emphasis === 'destructive',
                testID: action.testID,
                renderIcon: action.renderIcon,
                ...(action.shortcutCommandId === undefined ? {} : { shortcutCommandId: action.shortcutCommandId }),
                ...(action.separated ? { separated: true } : {}),
              }))}
              onSelect={(id) => { layout.overflow.find((action) => action.id === id)?.onPress(); }}
              renderTrigger={(open, isOpen) => hinted(props.moreLabel ?? '', undefined, 'more', (
                <HappierPressable
                  accessibilityLabel={props.moreLabel}
                  hasPopup="menu"
                  hitReach={ACTION_HIT_REACH}
                  onPress={open}
                  style={({ pressed, focused }) => ({ ...glyphBox, ...HAPPIER_FOCUS_RING_DELEGATED_STYLE,
                    ...happierFocusRingStyle({ visible: focused, color: foreground, placement: 'inset' }), opacity: pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacity : 1 })}
                >
                  {props.host.renderGlyph('more', foreground, geometry.glyph)}
                </HappierPressable>
              ), isOpen)}
            />
          ) : null}
          {dismiss ? hinted(dismiss.presentation === 'label' ? '' : dismiss.label, dismiss.shortcutCommandId, 'dismiss', (
          <HappierPressable
            testID={dismiss.testID}
            accessibilityLabel={dismiss.label}
            disabled={dismiss.disabled}
            hitReach={ACTION_HIT_REACH}
            onPress={dismiss.onPress}
            style={({ pressed, focused }) => ({ ...dismissBoxStyle, ...HAPPIER_FOCUS_RING_DELEGATED_STYLE,
              ...happierFocusRingStyle({ visible: focused, color: foreground, placement: 'inset' }), opacity: pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacity : 1 })}
          >
            {dismissFace}
          </HappierPressable>
          )) : null}
        </View>
        </HappierMaterialSurface>
      </Animated.View>
    </View>
  );
}
