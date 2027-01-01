import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Animated, I18nManager, View, type ScrollView, type LayoutChangeEvent } from 'react-native';

import { useOptionalHappierUiAccessibility, useOptionalHappierUiLocalization, useOptionalHappierUiPlatform } from '../../environment/context.js';
import { useHappierTouchPrimaryPointer } from '../../environment/interactiveTarget.js';
import type { HappierPortableStyle, HappierStyleProp } from '../portableTypes.js';
import { resolveHappierBarFit } from '../navigation/barFit.js';
import { resolveHappierTabKeySelection } from '../navigation/Tabs.js';
import { resolveHappierCollectionSpaceStripRevealX } from '../collection/CollectionSpacesStrip.js';
import { HappierScrollArea } from '../layout/Layout.js';
import { createNumberFormatter } from '../data/numberFormatter.js';
import { HAPPIER_MOTION_V1 } from './motion.js';
import { HappierPressable } from './Pressable.js';
import { HAPPIER_PRESS_FEEDBACK_V1 } from './pressFeedback.js';
import { HappierMaterialSurface, type HappierSurfaceProps } from '../layout/Surface.js';
import { useOptionalPluginUiPresentationHost } from '../../presentationHost/context.js';
import { HAPPIER_FOCUS_RING_DELEGATED_STYLE, happierFocusRingStyle } from './focusVisible.js';
import { SelectionActionBarCards, type HappierSelectionActionBarPicture } from './SelectionActionBarCards.js';

/**
 * The ONE selection action bar (ui-primitives-audit §4): what every "N selected · actions · ✕" surface
 * draws — a plugin's `List.SelectionActionBar`, the transcript's and a conversation's message selection,
 * and the session list's bulk actions. It owns chrome only: the floating material, the count (a chip that
 * offers Select all), one primary action in the inverted fill beside quiet ones, whether labels show, the ⋯
 * scrolling strip, the ✕, and a short enter/exit. It owns no selection, no execution, no confirmation and no progress
 * state — each consumer keeps those and hands the bar a label and actions for the state it is in. It only draws a progress
 * fraction it is handed, as a hairline on its bottom edge.
 */
export type HappierSelectionActionBarAction = Readonly<{
  id: string;
  /** Already-translated. Printed while the bar's labels show; always the action's spoken name and help text. */
  label: string;
  accessibilityLabel?: string;
  /**
   * `glyph`: a small companion of the main verb (Copy) that never prints its words; its help text still names it.
   * `label`: what the selection was made for; where the others are left with their glyphs, it stands with its words alone.
   */
  presentation?: 'label' | 'glyph';
  /** For how many of the picked things it works, when that isn't all: quiet beside the words (and in ⋯), a small number on a lone glyph. */
  fits?: Readonly<{ words: string; count: string }>;
  /** One line under the name, where ⋯ lists it. */
  description?: string;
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
  /** What the verb opens beside the bar: whether it is open now. The verb looks pressed meanwhile. */
  expanded?: boolean;
  /** Under ⋯, a rule sets this row apart from the verbs above it: the bar's own setting (Customize bar…), not a verb. */
  separated?: boolean;
  /**
   * An answer to the bar's `question`: a card under it with a picture and what it means. The other verbs then wait
   * under ⋯.
   */
  card?: Readonly<{ picture: HappierSelectionActionBarPicture; description: string }>;
  /** Pressing the verb opens these beside it (Later: when). Waiting under ⋯ it runs `onPress` instead. */
  choices?: Readonly<{ items: readonly HappierSelectionActionBarOverflowItem[]; onSelect: (id: string) => void }>;
  onPress: () => unknown;
  /**
   * A held finger or a right-click on the verb: its runtime's placement menu (keep in bar, move to ⋯, customize).
   * `anchor` is the held verb's own box, so the menu opens at that verb rather than at the middle of the bar.
   */
  onLongPress?: (anchor: Readonly<{ current: unknown }>) => void;
}>;

/** One row under ⋯: the overflow-placed action's name, glyph and keys, as the bar would have drawn it. */
export type HappierSelectionActionBarOverflowItem = Readonly<{
  id: string;
  label: string;
  description?: string;
  accessibilityLabel?: string;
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
export type HappierSelectionActionBarGlyph = 'dismiss' | 'more' | 'expand' | 'collapse' | 'restore';

export type HappierSelectionActionBarHost = Readonly<{
  formatCount?: (count: number) => string;
  VerbStrip?: ComponentType<import('../layout/Layout.js').HappierScrollAreaProps & Readonly<{ scrolling: boolean }>>;
  Text: ComponentType<Readonly<{
    children: string;
    style: HappierPortableStyle;
    numberOfLines?: number;
    testID?: string;
    accessibilityLabel?: string;
    /** Tabular figures, so a changing count does not jitter. `fontVariant` is host-private, not portable style. */
    tabularNumbers?: boolean;
  }>>;
  /**
   * `expand`: the count chip's small chevron; a runtime without one returns null. `collapse` / `restore`: the bar's
   * hide and show chevrons (down and up) for what it stands above.
   */
  renderGlyph: (glyph: HappierSelectionActionBarGlyph, color: string, size: number) => ReactNode;
  OverflowMenu: ComponentType<Readonly<{
    items: readonly HappierSelectionActionBarOverflowItem[];
    onSelect: (id: string) => void;
    accessibilityLabel: string;
    /** What the menu is about, for a runtime that heads it on a phone: the picked count, or the verb it belongs to. */
    title?: string;
    /** The edge of its trigger the menu lines up with; the end when omitted. */
    align?: 'start' | 'end';
    renderTrigger: (open: () => void, isOpen?: boolean) => ReactNode;
  }>>;
  /**
   * The runtime's help text around one control: its name (labels can give way to glyphs) and the keys of its
   * command, as a tooltip and a held-modifier badge. Empty: the control's own words say it all. A runtime without
   * either omits it.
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
  /** What the bar asks about the picked things ("Who should look after them?"); its answers are the actions with a `card`. */
  question?: string;
  /** One quiet fact after the label ("Copied"). */
  status?: string | null;
  statusTestID?: string;
  /**
   * A running action's completed fraction (0..1), drawn as a hairline on the bar's bottom edge. Decorative: the label
   * speaks the progress ("Archive · 3 of 5"), so the track is hidden from assistive tech. Omitted when nothing runs.
   */
  progress?: number | null;
  actions: readonly HappierSelectionActionBarAction[];
  /** False leaves out the line between the label and the verbs, where a narrow bar needs its room for a name. */
  divided?: boolean;
  /**
   * A phone's bar whose verbs are all read whole: the name, its glyph verbs, ⋯ and ✕ stand on one line, the verbs with
   * words share the line under it. `if-needed`: the bar spans its container, and is stacked only where one line can't
   * hold the name and the verbs whole.
   */
  stacked?: boolean | 'if-needed';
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
  /**
   * A bar that can fold away what it stands above (a phone transcript's composer and tab bar): one chevron after ⋯ and
   * before ✕, outside the verb strip. `collapsed` turns it from hide (down) to show (up); it announces as expanded
   * while what it hides is shown.
   */
  collapse?: Readonly<{ collapsed: boolean; label: string; onPress: () => unknown; testID?: string }>;
  /** Accessible name of the ⋯ that holds overflow-placed actions. */
  moreLabel?: string;
  /**
   * `pill` floats over a column; `capsule` is a phone bar standing in the tab bar's slot and shape (taller, round,
   * spread across the width).
   */
  shape?: 'pill' | 'capsule';
  /**
   * What verbs that keep their words do on a bar too narrow for all of them. `scroll` (the default) keeps every one on
   * the strip; `more` moves the ones that don't fit whole into ⋯, for a few answers of which none may be cut. The
   * chosen answer stays on the bar.
   */
  overflowBehavior?: 'scroll' | 'more';
  /** The bar's resolved placement and scrolling presentation. Changes publish once per placement. */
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
  scrolling: boolean;
  inline: readonly HappierSelectionActionBarAction[];
  overflow: readonly HappierSelectionActionBarAction[];
}>;

/** The pill's and the phone capsule's measures (selection-bar lab D3): inset, action square, radii, glyph. */
const GEOMETRY = {
  pill: { inset: 4, action: 36, radius: 12, actionRadius: 8, glyph: 16 },
  touchPill: { inset: 6, action: 44, radius: 28, actionRadius: 22, glyph: 22 },
  capsule: { inset: 6, action: 44, radius: 28, actionRadius: 22, glyph: 22 },
} as const;
const ACTION_GAP = 2;

/** Pinned verbs stay inline; the shared bar owner chooses labels, glyphs, then horizontal scroll (or, when asked, ⋯). */
export function resolveHappierSelectionActionBarLayout(input: Readonly<{
  actions: readonly HappierSelectionActionBarAction[];
  containerWidth: number;
  labeledWidth: number;
  glyphWidth: number;
  canHideLabels: boolean;
  glyphSlotWidth?: number;
  overflowBehavior?: 'scroll' | 'more';
  /** Each verb's drawn width with its words, by id. Until every one is known the bar scrolls. */
  labeledVerbWidths?: ReadonlyMap<string, number>;
}>): HappierSelectionActionBarLayout {
  const pinned = input.actions.filter(action => action.placement !== 'menu');
  const widths = input.labeledVerbWidths;
  const folds = input.overflowBehavior === 'more' && !input.canHideLabels && pinned.every(action => widths?.has(action.id));
  const fitOf = (verbs: readonly HappierSelectionActionBarAction[]) => resolveHappierBarFit(verbs,
    input.actions.filter(action => action.placement === 'menu'), {
      availableSize: input.containerWidth, itemSize: input.glyphSlotWidth ?? GEOMETRY.pill.action + ACTION_GAP,
      overflowBehavior: folds ? 'more' : 'scroll', ...(folds ? { itemSizes: verbs.map(action => widths!.get(action.id)! + ACTION_GAP) } : {}),
      presentation: {
        labeledSize: input.labeledWidth, glyphSize: input.glyphWidth, canHideLabels: input.canHideLabels,
      },
    });
  let fit = fitOf(pinned);
  const chosen = folds ? fit.overflow.find(action => action.selected === true && action.placement !== 'menu') : undefined;
  if (chosen) {
    // The chosen answer takes the last place that fits it.
    const others = pinned.filter(action => action !== chosen);
    for (let place = fit.shown.length; place >= 0; place -= 1) {
      fit = fitOf([...others.slice(0, place), chosen, ...others.slice(place)]);
      if (fit.shown.includes(chosen)) break;
    }
  }
  // The verb the selection was made for is read whole: beside its words the glyphs that find no room wait under ⋯.
  if (fit.mode === 'scroll' && fit.labels === 'hidden' && pinned.some(action => action.presentation === 'label')) {
    const slot = input.glyphSlotWidth ?? GEOMETRY.pill.action + ACTION_GAP;
    const missing = input.glyphWidth - input.containerWidth + (fit.overflow.length === 0 ? slot : 0);
    const waiting = pinned.filter(action => action.presentation !== 'label').slice(-Math.ceil(missing / slot));
    return { labels: 'hidden', scrolling: waiting.length * slot < missing,
      inline: pinned.filter(action => !waiting.includes(action)), overflow: [...waiting, ...fit.overflow] };
  }
  return { labels: fit.labels, scrolling: fit.mode === 'scroll', inline: fit.shown, overflow: fit.overflow };
}

/** Page reserves cover every supported bar shape, including a touch pill and the phone capsule. */
export const HAPPIER_SELECTION_ACTION_BAR_HEIGHT_PX = Math.max(...Object.values(GEOMETRY).map((geometry) => geometry.action + geometry.inset * 2));
/** Each action's hit area takes half of the gap to its neighbour, so two glyph actions never overlap. */
const ACTION_HIT_REACH = { left: ACTION_GAP / 2, right: ACTION_GAP / 2 } as const;
/** A bar that asks: today's floating material around its question and one card per answer. */
const CARDS = { maxWidth: 760, radius: 20, inset: 14, gap: 9 } as const;
/** A bar on two lines on a phone: its verbs with words stand where a decision's buttons stand, and share the line by their words. */
const STACKED = { radius: 14, inset: 12, labelInset: 8, gap: 8, actionRadius: 10, actionInset: 6 } as const;
const DIVIDER_OPACITY = 0.16;
const EXPANDED_OPACITY = 0.06;
const LABEL_PADDING = 8;
const ENTER_OFFSET_Y = 8;

const labelTextStyle: HappierPortableStyle = { fontSize: 13, lineHeight: 18, fontWeight: '600' };
const capsuleLabelTextStyle: HappierPortableStyle = { fontSize: 15, lineHeight: 20, fontWeight: '600' };
const actionTextStyle: HappierPortableStyle = { fontSize: 13, lineHeight: 18, fontWeight: '500' };
/** Lab `.i6-v em`: "4 of 6" beside the words, and the number alone on a phone's glyph. */
const fitsTextStyle: HappierPortableStyle = { fontSize: 13, lineHeight: 18, fontWeight: '400', opacity: 0.68 };
const fitsBadgeTextStyle: HappierPortableStyle = { fontSize: 10, lineHeight: 16, fontWeight: '600' };
const statusTextStyle: HappierPortableStyle = { fontSize: 12.5, lineHeight: 18 };
/** The track reads as a faint rule under the fill, which is the bar's ink at full strength. */
const PROGRESS_TRACK_OPACITY = 0.18;
const CHEVRON_SIZE = 12;

/** Hidden from people and assistive tech, laid out at its natural width however narrow the column (lab D3 rule). */
const GHOST_CLIP: HappierPortableStyle = { position: 'absolute', left: 0, top: 0, width: 0, height: 0, overflow: 'hidden', opacity: 0 };
const GHOST_STAGE: HappierPortableStyle = { position: 'absolute', left: 0, top: 0, width: 10000, alignItems: 'flex-start' };

type Presented = Readonly<{
  label?: string;
  labelAccessibilityLabel?: string;
  labelTestID?: string;
  question?: string;
  count?: number;
  selectAll?: HappierSelectionActionBarProps['selectAll'];
  status?: string | null;
  statusTestID?: string;
  progress?: number | null;
  actions: readonly HappierSelectionActionBarAction[];
  collapse: HappierSelectionActionBarProps['collapse'];
  dismiss: HappierSelectionActionBarProps['dismiss'];
}>;

type Geometry = (typeof GEOMETRY)[keyof typeof GEOMETRY];

const wordsOf = (action: HappierSelectionActionBarAction, labels: 'shown' | 'hidden') =>
  action.presentation === 'glyph' ? 'hidden' : action.presentation === 'label' ? 'shown' : labels;

function actionBoxStyle(geometry: Geometry, labels: 'shown' | 'hidden'): HappierPortableStyle {
  return labels === 'shown'
    ? { height: geometry.action, minWidth: geometry.action, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, borderRadius: geometry.actionRadius }
    : { height: geometry.action, width: geometry.action, alignItems: 'center', justifyContent: 'center', borderRadius: geometry.actionRadius };
}

const formatCount = createNumberFormatter({ maximumFractionDigits: 3 });

export function HappierSelectionActionBar(props: HappierSelectionActionBarProps) {
  const accessibility = useOptionalHappierUiAccessibility();
  const platform = useOptionalHappierUiPlatform();
  const locale = useOptionalHappierUiLocalization()?.locale;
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
      question: props.question,
      count: props.count,
      selectAll: props.selectAll,
      status: props.status,
      statusTestID: props.statusTestID,
      progress: props.progress,
      actions: props.actions,
      collapse: props.collapse,
      dismiss: props.dismiss,
    };
  }
  const progress = useRef(new Animated.Value(props.visible ? 1 : 0)).current;
  const [containerWidth, setContainerWidth] = useState(0);
  const [labeledWidth, setLabeledWidth] = useState(0);
  const [glyphWidth, setGlyphWidth] = useState(0);
  const [labeledVerbWidths, setLabeledVerbWidths] = useState<ReadonlyMap<string, number>>(() => new Map());
  const onLabeledVerbLayout = props.overflowBehavior === 'more' ? (id: string, width: number) => {
    setLabeledVerbWidths(current => current.get(id) === width ? current : new Map(current).set(id, width));
  } : undefined;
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
  const cards = presented?.actions.filter(action => action.card !== undefined) ?? [];
  const asks = cards.length > 0;
  const spans = props.stacked === 'if-needed' && !asks;
  const stacked = !asks && (props.stacked === true || spans && containerWidth > 0 && labeledWidth > containerWidth);
  const layout = resolveHappierSelectionActionBarLayout({
    actions: asks ? presented!.actions.filter(action => action.card === undefined).map(action => ({ ...action, placement: 'menu' as const }))
      : presented?.actions ?? [],
    containerWidth,
    labeledWidth,
    glyphWidth,
    canHideLabels: presented?.count !== undefined,
    glyphSlotWidth: geometry.action + ACTION_GAP,
    overflowBehavior: props.overflowBehavior,
    labeledVerbWidths,
  });
  const reportedLayout = useRef<HappierSelectionActionBarLayout | null>(null);
  useEffect(() => {
    if (!props.visible || !props.onLayoutChange) return;
    const previous = reportedLayout.current;
    if (previous && previous.labels === layout.labels && previous.scrolling === layout.scrolling
      && previous.inline.length === layout.inline.length && previous.overflow.length === layout.overflow.length
      && previous.inline.every((action, index) => action.id === layout.inline[index]?.id)
      && previous.overflow.every((action, index) => action.id === layout.overflow[index]?.id)) return;
    reportedLayout.current = layout;
    props.onLayoutChange(layout);
  }, [layout, props.onLayoutChange, props.visible]);

  const [focusedVerb, setFocusedVerb] = useState<string | null>(null);
  const controls = useRef(new Map<string, View>());
  const scroller = useRef<ScrollView | null>(null);
  const verbLayouts = useRef(new Map<string, { x: number; width: number }>());
  const viewport = useRef(0);
  const offset = useRef(0);
  const reveal = (id: string) => {
    const box = verbLayouts.current.get(id);
    if (!box || viewport.current <= 0) return;
    const x = resolveHappierCollectionSpaceStripRevealX(box, { x: offset.current, width: viewport.current });
    if (x !== null) {
      offset.current = x;
      scroller.current?.scrollTo({ x, animated: false });
    }
  };
  const enabled = layout.inline.filter(action => !action.disabled && !action.busy);
  const tabStop = enabled.find(action => action.id === focusedVerb)?.id ?? enabled[0]?.id;

  if (!presented) return null;
  const dismiss = presented.dismiss;
  const collapse = presented.collapse;
  const { foreground, primary } = props.colors;
  const Text = props.host.Text;
  const VerbStrip = props.host.VerbStrip ?? HappierScrollArea;
  const Hint = props.host.ActionHint;
  const capsule = shape === 'capsule';
  const fill = capsule || spans || layout.scrolling;
  const listed = presented.actions.filter((action) => action.placement !== 'menu');
  const menuOnly = presented.actions.some((action) => action.placement === 'menu');
  const filled = (action: HappierSelectionActionBarAction) => action.emphasis === 'primary' || action.selected === true;
  // The number stands on the bar's own ink, so it takes the ink that reads on the inverted fill.
  const badgeInk = primary.foreground;
  const inkOf = (action: HappierSelectionActionBarAction) => filled(action)
    ? primary.foreground
    : action.emphasis === 'destructive' && props.colors.destructive ? props.colors.destructive : foreground;
  const labelInkOf = (action: HappierSelectionActionBarAction) => filled(action)
    ? primary.foreground
    : action.emphasis === 'destructive' ? props.colors.destructiveText ?? inkOf(action) : foreground;
  const hinted = (label: string, shortcutCommandId: string | undefined, key: string, node: ReactNode, hidden?: boolean) => (Hint
    ? <Hint key={key} label={label} shortcutCommandId={shortcutCommandId} hidden={hidden}>{node}</Hint>
    : node);
  const shortCount = presented.count === undefined
    ? undefined
    : props.host.formatCount?.(presented.count) ?? formatCount(presented.count, locale);
  const countText = (labels: 'shown' | 'hidden') => (labels === 'hidden' ? shortCount : undefined) ?? presented.label ?? '';
  const countTextStyle = capsule ? capsuleLabelTextStyle : labelTextStyle;
  const chip = presented.selectAll !== undefined && presented.count !== undefined;

  // What both the bar and its two measuring ghosts draw for one action, so the measured width is the drawn one.
  const actionFace = (action: HappierSelectionActionBarAction, barLabels: 'shown' | 'hidden') => {
    const labels = wordsOf(action, barLabels);
    return <>
      {filled(action) ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: stacked ? STACKED.actionRadius : geometry.actionRadius, backgroundColor: primary.background }} />
      ) : action.expanded ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: geometry.actionRadius, backgroundColor: foreground, opacity: EXPANDED_OPACITY }} />
      ) : stacked && labels === 'shown' ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: STACKED.actionRadius, borderWidth: 1, borderColor: foreground, opacity: DIVIDER_OPACITY }} />
      ) : null}
      {labels === 'shown' && barLabels === 'hidden' ? null : action.renderIcon(inkOf(action), geometry.glyph)}
      {labels === 'shown' ? <Text numberOfLines={1} style={{ ...actionTextStyle, ...(filled(action) || stacked || spans ? { fontWeight: '600' as const } : {}), color: labelInkOf(action) }}>{action.label}</Text> : null}
      {action.fits && labels === 'shown' ? <Text numberOfLines={1} tabularNumbers style={{ ...fitsTextStyle, color: labelInkOf(action) }}>{action.fits.words}</Text> : null}
      {action.fits && labels === 'hidden' ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: 3, right: 3, minWidth: 16, height: 16, paddingHorizontal: 4, borderRadius: 8, alignItems: 'center', backgroundColor: foreground }}>
          <Text numberOfLines={1} tabularNumbers style={{ ...fitsBadgeTextStyle, color: badgeInk }}>{action.fits.count}</Text>
        </View>
      ) : null}
    </>;
  };
  const countFace = (labels: 'shown' | 'hidden', testID?: string) => (
    <>
      <Text testID={testID} accessibilityLabel={chip ? undefined : presented.labelAccessibilityLabel ?? presented.label} numberOfLines={spans ? undefined : 1} tabularNumbers
        style={{ ...countTextStyle, color: foreground }}>{countText(labels)}</Text>
      {chip ? props.host.renderGlyph('expand', foreground, CHEVRON_SIZE) : null}
    </>
  );
  const countBoxStyle: HappierPortableStyle = chip
    ? { height: geometry.action, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: LABEL_PADDING, borderRadius: geometry.actionRadius }
    : { flexDirection: 'row', alignItems: 'center', paddingHorizontal: LABEL_PADDING };
  const divider = <View style={{ width: 1, height: 18, backgroundColor: foreground, opacity: DIVIDER_OPACITY, marginHorizontal: LABEL_PADDING / 2 }} />;
  const glyphBox: HappierPortableStyle = { height: geometry.action, minWidth: geometry.action, alignItems: 'center', justifyContent: 'center', borderRadius: geometry.actionRadius };
  const dismissBoxStyle: HappierPortableStyle = { ...glyphBox, paddingHorizontal: dismiss?.presentation === 'label' ? 10 : 0 };
  const dismissFace = dismiss ? (dismiss.presentation === 'label'
    ? <Text numberOfLines={1} style={{ ...actionTextStyle, color: foreground }}>{dismiss.label}</Text>
    : props.host.renderGlyph('dismiss', foreground, geometry.glyph)) : null;
  const rowStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: ACTION_GAP, paddingHorizontal: geometry.inset };
  const collapseFace = collapse ? props.host.renderGlyph(collapse.collapsed ? 'restore' : 'collapse', foreground, geometry.glyph) : null;

  const statusFace = (testID?: string) => presented.label !== undefined && presented.status ? (
    <Text testID={testID} numberOfLines={1} style={{ ...statusTextStyle, color: foreground, opacity: 0.72, flexShrink: 1 }}>
      {presented.status}
    </Text>
  ) : null;

  // A measuring copy of the bar with every listed action inline, laid out at its natural width: never focusable,
  // never announced, never drawn. Verbs give up their words before a status is cut; past that, the status shrinks.
  const ghost = (labels: 'shown' | 'hidden', onLayout: (event: LayoutChangeEvent) => void) => (
    <View style={GHOST_STAGE}>
      <View onLayout={onLayout} style={rowStyle}>
        {presented.label !== undefined ? <View style={countBoxStyle}>{countFace(labels)}</View> : null}
        {labels === 'shown' && presented.count !== undefined ? statusFace() : null}
        {props.divided !== false && presented.label !== undefined && presented.actions.length > 0 ? divider : null}
        {listed.map((action) => <View key={action.id} style={actionBoxStyle(geometry, wordsOf(action, labels))}
          {...(labels === 'shown' && onLabeledVerbLayout ? { onLayout: (event: LayoutChangeEvent) => onLabeledVerbLayout(action.id, event.nativeEvent.layout.width) } : {})}
        >{actionFace(action, labels)}</View>)}
        {menuOnly ? <View style={glyphBox}>{props.host.renderGlyph('more', foreground, geometry.glyph)}</View> : null}
        {collapse ? <View style={glyphBox}>{collapseFace}</View> : null}
        {dismiss ? <View style={dismissBoxStyle}>{dismissFace}</View> : null}
      </View>
    </View>
  );

  const countNode = presented.label === undefined ? null : asks ? (
    <View style={{ flex: 1, minWidth: 0, paddingHorizontal: 6 }}>
      <Text testID={presented.labelTestID} accessibilityLabel={presented.labelAccessibilityLabel} numberOfLines={1} tabularNumbers
        style={{ ...labelTextStyle, color: foreground }}>{presented.label}</Text>
      {presented.status || presented.question ? <Text testID={presented.status ? presented.statusTestID : undefined}
        style={{ ...actionTextStyle, fontWeight: '400', color: foreground }}>{presented.status || presented.question || ''}</Text> : null}
    </View>
  ) : chip ? (
    <props.host.OverflowMenu
      accessibilityLabel={presented.labelAccessibilityLabel ?? presented.label}
      items={[{ id: 'select-all', label: presented.selectAll!.label, testID: presented.selectAll!.testID }]}
      onSelect={() => { presented.selectAll?.onPress(); }}
      renderTrigger={(open, isOpen) => hinted(presented.selectAll!.label, presented.selectAll!.shortcutCommandId, 'count', (
        <HappierPressable
          testID={presented.labelTestID}
          accessibilityLabel={presented.labelAccessibilityLabel ?? presented.label}
          expanded={isOpen ?? false}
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
    // A name in words is cut short before a verb is: the strip only scrolls once the name has no room left to give.
    <View style={{ ...countBoxStyle, flexShrink: presented.count === undefined ? 1000 : 0, ...(spans ? { flexGrow: 1 } : {}), minWidth: 0 }}>
      {countFace(layout.labels, presented.labelTestID)}
    </View>
  );

  const wide = (action: HappierSelectionActionBarAction) => stacked && wordsOf(action, layout.labels) === 'shown';
  const verb = (action: HappierSelectionActionBarAction, menu?: Readonly<{ open: () => void; isOpen: boolean }>) => (
    // Words already on the verb need no help text of their own; its keys, or a lone glyph's name, do.
    hinted(wordsOf(action, layout.labels) === 'shown' && action.shortcutCommandId === undefined ? '' : action.label, action.shortcutCommandId, action.id, (
      <HappierPressable
        tabIndex={action.id === tabStop ? 0 : -1}
        controlRef={node => { if (node) controls.current.set(action.id, node as View); else controls.current.delete(action.id); }}
        onFocusChange={focused => { if (focused) { setFocusedVerb(action.id); reveal(action.id); } }}
        onKeyDown={key => {
          if (key === ' ' || key === 'Spacebar') return false;
          const next = resolveHappierTabKeySelection({ tabs: layout.inline.map(verb => ({ disabled: verb.disabled || verb.busy })),
            currentIndex: layout.inline.indexOf(action), key, rtl: I18nManager.isRTL });
          const verb = next === null ? undefined : layout.inline[next];
          if (!verb) return false;
          setFocusedVerb(verb.id); controls.current.get(verb.id)?.focus?.(); reveal(verb.id);
          return true;
        }}
        testID={action.testID}
        accessibilityLabel={action.accessibilityLabel ?? (action.fits ? `${action.label}, ${action.fits.words}` : action.label)}
        disabled={action.disabled}
        busy={action.busy}
        // One option of the bar's choice: announced as a radio, checked when chosen.
        {...(action.selected === undefined ? {} : { accessibilityRole: 'radio' as const, checked: action.selected })}
        hitReach={{ top: 0, bottom: 0, left: 0, right: 0 }}
        {...(menu ? { expanded: menu.isOpen, hasPopup: 'menu' as const, onPress: menu.open } : { expanded: action.expanded, onPress: action.onPress })}
        {...(action.onLongPress ? {
          onLongPress: () => action.onLongPress?.(verbAnchor(action.id)),
          onContextMenu: (event: unknown) => {
            (event as { preventDefault?: () => void }).preventDefault?.();
            action.onLongPress?.(verbAnchor(action.id));
          },
        } : {})}
        // Rounded, never clipping: the hit area reaches past the pill, so its primary fill carries the radius itself.
        style={({ pressed, focused }) => ({
          ...actionBoxStyle(geometry, wordsOf(action, layout.labels)),
          ...(wide(action) ? { justifyContent: 'center' as const, borderRadius: STACKED.actionRadius, paddingHorizontal: STACKED.actionInset } : {}),
          ...HAPPIER_FOCUS_RING_DELEGATED_STYLE,
          ...happierFocusRingStyle({ visible: focused, color: inkOf(action), placement: 'inset' }),
          opacity: action.disabled ? 0.45 : pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacity : 1,
        })}
      >
        {actionFace(action, layout.labels)}
      </HappierPressable>
    ), action.hintHidden || menu?.isOpen)
  );

  const inlineVerb = (action: HappierSelectionActionBarAction) => (
    <View key={action.id} onLayout={event => { verbLayouts.current.set(action.id, event.nativeEvent.layout); }} ref={(node) => { verbAnchor(action.id).current = node; }} collapsable={false} style={wide(action) ? { flexGrow: 1, flexShrink: 1, minWidth: 0 } : undefined}>
    {action.choices ? <props.host.OverflowMenu align="start" title={action.label} accessibilityLabel={action.label} items={action.choices.items}
      onSelect={action.choices.onSelect} renderTrigger={(open, isOpen) => verb(action, { open, isOpen: isOpen ?? false })} /> : verb(action)}
    </View>
  );

  const ends = <>
          {layout.overflow.length > 0 ? (
            <props.host.OverflowMenu
              accessibilityLabel={props.moreLabel ?? ''}
              title={presented.count === undefined ? undefined : presented.label}
              items={layout.overflow.map((action) => ({
                id: action.id,
                label: action.fits ? `${action.label} (${action.fits.words})` : action.label,
                ...(action.description === undefined ? {} : { description: action.description }),
                ...(action.accessibilityLabel === undefined ? {} : { accessibilityLabel: action.accessibilityLabel }),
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
                  expanded={isOpen ?? false}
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
          {collapse ? hinted(collapse.label, undefined, 'collapse', (
          <HappierPressable
            testID={collapse.testID}
            accessibilityLabel={collapse.label}
            expanded={!collapse.collapsed}
            hitReach={ACTION_HIT_REACH}
            onPress={collapse.onPress}
            style={({ pressed, focused }) => ({ ...glyphBox, ...HAPPIER_FOCUS_RING_DELEGATED_STYLE,
              ...happierFocusRingStyle({ visible: focused, color: foreground, placement: 'inset' }), opacity: pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacity : 1 })}
          >
            {collapseFace}
          </HappierPressable>
          )) : null}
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
  </>;

  return (
    <View
      onLayout={onContainerLayout}
      pointerEvents={props.visible ? 'box-none' : 'none'}
      style={[{ width: '100%', alignItems: fill ? 'stretch' : 'center' }, props.style] as HappierStyleProp}
    >
      {asks ? null : <View pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={GHOST_CLIP}>
        {ghost('shown', onLabeledLayout)}
        {presented.count !== undefined ? ghost('hidden', onGlyphLayout) : null}
      </View>}
      <Animated.View
        role="toolbar"
        aria-label={props.accessibilityLabel}
        accessibilityLabel={props.accessibilityLabel}
        testID={props.visible ? props.testID : undefined}
        style={{
          ...(asks || stacked ? { width: '100%', maxWidth: CARDS.maxWidth, alignSelf: 'center' } : { maxWidth: '100%' }),
          opacity: progress,
          transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [ENTER_OFFSET_Y, 0] }) }],
        }}
      >
        <HappierMaterialSurface materialRole="floating" finishRole="floating" nested={false} gradient={props.gradient} renderMaterialSurface={renderMaterialSurface} style={{
          ...(asks ? { flexDirection: 'column', alignItems: 'stretch', gap: CARDS.gap, borderRadius: CARDS.radius, paddingTop: 10, paddingHorizontal: CARDS.inset, paddingBottom: CARDS.inset }
            : stacked ? { flexDirection: 'column', alignItems: 'stretch', gap: STACKED.gap, borderRadius: STACKED.radius, paddingTop: STACKED.labelInset, paddingHorizontal: STACKED.labelInset, paddingBottom: STACKED.inset }
            : { flexDirection: 'row', alignItems: 'center', justifyContent: fill ? 'space-between' : 'flex-start', gap: ACTION_GAP, padding: geometry.inset, borderRadius: geometry.radius }),
          maxWidth: '100%',
          ...(props.colors.background === undefined || renderMaterialSurface ? {} : { backgroundColor: props.colors.background }),
        }}>
        {asks ? <>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: ACTION_GAP }}>{countNode}{ends}</View>
          <SelectionActionBarCards actions={cards} colors={props.colors} availableWidth={Math.min(containerWidth, CARDS.maxWidth)} Text={Text} />
        </> : stacked ? <>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: ACTION_GAP }}>
            <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' }}>{countNode}{statusFace(presented.statusTestID)}</View>
            {layout.inline.filter(action => !wide(action)).map(inlineVerb)}
            {ends}
          </View>
          <View testID={`${props.testID ?? 'selection-bar'}:verbs`} style={{ flexDirection: 'row', gap: STACKED.gap, marginHorizontal: STACKED.inset - STACKED.labelInset }}>{layout.inline.filter(wide).map(inlineVerb)}</View>
        </> : <>
        {countNode}
        {/* The status yields beside the count: it truncates, so ⋯ and ✕ stay inside the bar. */}
        {statusFace(presented.statusTestID)}
        {props.divided !== false && presented.label !== undefined && (layout.inline.length > 0 || layout.overflow.length > 0) ? divider : null}
        <VerbStrip scrolling={layout.scrolling} horizontal scrollerRef={scroller} testID={`${props.testID ?? 'selection-bar'}:verbs`}
          style={{ flexShrink: layout.scrolling ? 1 : 0, minWidth: 0, flexGrow: capsule ? 1 : 0 }}
          onLayout={event => { viewport.current = event.nativeEvent.layout.width; if (tabStop) reveal(tabStop); }}
          onScroll={event => {
            const x = (event.nativeEvent as { contentOffset?: { x?: unknown } } | null)?.contentOffset?.x;
            if (typeof x === 'number') offset.current = x;
          }} scrollEventThrottle={32}
          contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: ACTION_GAP, flexGrow: capsule && !layout.scrolling ? 1 : 0,
            justifyContent: capsule && !layout.scrolling ? 'space-around' : 'flex-start' }}>
          {layout.inline.map(inlineVerb)}
        </VerbStrip>
          {ends}
        </>}
          {typeof presented.progress === 'number' ? (
            // Decorative hairline along the bottom edge, inset past the corners; it steps with each update (scaleX
            // only, no transition), so reduced motion needs nothing extra.
            <View pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
              testID={props.testID ? `${props.testID}:progress` : undefined}
              style={{ position: 'absolute', left: geometry.radius, right: geometry.radius, bottom: 1, height: 2, borderRadius: 1, overflow: 'hidden' }}>
              <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: foreground, opacity: PROGRESS_TRACK_OPACITY }} />
              <View style={{ width: '100%', height: '100%', backgroundColor: foreground, transformOrigin: 'left',
                transform: [{ scaleX: Math.max(0, Math.min(1, presented.progress)) }] }} />
            </View>
          ) : null}
        </HappierMaterialSurface>
      </Animated.View>
    </View>
  );
}
