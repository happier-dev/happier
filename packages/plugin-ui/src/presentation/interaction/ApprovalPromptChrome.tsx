import { Children, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, ScrollView, TextInput, View, type ViewProps } from 'react-native';

import { useOptionalHappierUiTypography } from '../../environment/context.js';
import { HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE, useHappierTouchTargetSize } from '../../environment/interactiveTarget.js';
import type { HappierUiTypography } from '../../environment/types.js';
import { resolveHappierTextStepStyle } from '../layout/pageText.js';
import type { HappierPortableStyle, HappierStyleProp } from '../portableTypes.js';
import { HappierText } from '../text/Text.js';
import { resolveHappierWorkStatusSurfaceStyle, type HappierWorkStatusColors, type HappierWorkStatusTone } from '../work/workStatus.js';
import { resolveHappierWorkTextStep } from '../work/workTheme.js';
import { HappierApprovalFirstFactContext } from './approvalFirstFact.js';
import { HappierApprovalFactsRevealContext, resolveHappierFactsRevealOffset, type HappierFactsRevealTarget } from './approvalFactsReveal.js';

export type HappierApprovalPromptTextRender = (input: Readonly<{
  role: 'eyebrow' | 'title' | 'subtitle';
  text: string;
  style: HappierStyleProp;
  numberOfLines?: number;
}>) => ReactNode;

export type HappierApprovalPromptChromeProps = Readonly<{
  title: string;
  subtitle?: string | null;
  titleNumberOfLines?: number;
  subtitleNumberOfLines?: number;
  icon?: ReactNode;
  headerAccessory?: ReactNode;
  /**
   * `card` (default): the anatomy Session chat draws. `inline`: a settled prompt with no card. `compact`: where the
   * request has little room (the notch's island, a popover row): a small card with no ring, filled by `surfaceStyle`,
   * with a mark sized by itself and the facts and decision on the head's own edge.
   */
  chrome?: 'card' | 'inline' | 'compact';
  /** The source line above the title ("Bash"): who asks, when the title doesn't already say. */
  eyebrow?: string | null;
  /** `compact`: the host's own fill for the small card (the notch's whisper tint), over the elevated surface default. */
  surfaceStyle?: HappierStyleProp;
  /**
   * `attention` is a request that needs the person: the card wears the shared needs-you ring and tint
   * (`resolveHappierWorkStatusSurfaceStyle`), the same as a Work card that needs you. `danger` is an approved
   * request whose effect failed, in the same ring and tint as a Work card in trouble. Neither grants anything.
   */
  tone?: HappierWorkStatusTone;
  /** Portable form of the incumbent host View's role vocabulary. */
  accessibilityRole?: 'none' | 'button' | 'togglebutton' | 'link' | 'search' | 'image' | 'keyboardkey'
    | 'text' | 'adjustable' | 'imagebutton' | 'header' | 'summary' | 'alert' | 'checkbox' | 'combobox'
    | 'menu' | 'menubar' | 'menuitem' | 'progressbar' | 'radio' | 'radiogroup' | 'scrollbar' | 'spinbutton'
    | 'switch' | 'tab' | 'tabbar' | 'tablist' | 'timer' | 'list' | 'toolbar';
  children?: ReactNode;
  footer?: ReactNode;
  /** One decision prerequisite. It moves as a unit into the facts when it would leave too little room for them. */
  decisionContext?: Readonly<{ content: ReactNode; reveal?: boolean }>;
  testID?: string;
  /** The adapter's themed approval-card radius. */
  cardRadius: number;
  /**
   * The most height the card may take (a composer attention tray). Bounded, the facts scroll inside the card
   * and the decision stays pinned beneath them, so it is always visible without scrolling.
   */
  maxHeight?: number;
  /**
   * Bounded: the height the card would take unbounded (head, all facts, decision) and the least it can take
   * (head and decision), for a host sharing its room between cards. A card with no decision to pin is never
   * cut (its least is its whole height), so the host scrolls between whole cards; it asks for no more than its
   * head (`comfortable`), so a failed card never makes the host grow. `comfortable` is otherwise the least that
   * also keeps its first fact (the field a request asks for) and its decision's explanation in view at once: what a
   * host with room to spare gives it. `floor` is what it can never give up, its head and decision: a host whose room
   * is below the minimum gives it at least that, and the kept first fact scrolls instead of pushing the decision out.
   */
  onMeasure?: (heights: Readonly<{ natural: number; minimum: number; comfortable: number; floor: number }>) => void;
  /**
   * Bounded: the facts window an input inside it has the focus of, `null` once it loses it. A host whose own room is
   * tighter than the card scrolls that window into view; the card's own scroll cannot reach past the host's edge.
   */
  onFocusedFacts?: (window: HappierFactsRevealTarget | null) => void;
  /** Host bodies that already carry their own trailing space can keep their established inset. */
  bodyBottomInset?: number;
  /** `status`: the host's Work status colours, which the attention ring and tint are drawn from. */
  colors: Readonly<{ border: string; surface: string; title: string; subtitle: string; status: HappierWorkStatusColors }>;
  /** The host's spacing steps: `medium` insets the card, `small` separates its header, facts and decision. */
  spacing: Readonly<{ small: number; medium: number }>;
  /** The host's type faces; omitted, the mounted environment's (a numeric weight without either). */
  typography?: HappierUiTypography | null;
  renderText?: HappierApprovalPromptTextRender;
  /**
   * Bounded facts that do not fit fade at the edge that hides more (the host's own scroll-edge fade), drawn over
   * the facts, instead of the hard cut a hairline over the decision marks. Omitted, the hairline stays. `fill` is
   * the card's own fill (its tone wash included) so the fade melts into the card in every theme; `null` for an
   * inline or compact prompt, whose fill is its host's. `depth` is how deep the fade reaches: the card's inset,
   * less than a fact line, so it softens the cut line and says "more this way" without washing out a line.
   */
  renderFactsEdgeFade?: (edges: HappierApprovalFactsEdges, fill: string | null, depth: number) => ReactNode;
}>;

export type HappierApprovalFactsEdges = Readonly<{ top: boolean; bottom: boolean }>;

/** Which edges of bounded facts hide more: a few pixels of the body's own inset (`threshold`) never count as hidden. */
export function resolveHappierApprovalFactsEdges(input: Readonly<{
  viewport: number; content: number; offset: number; threshold: number;
}>): HappierApprovalFactsEdges {
  const hidden = input.content - input.viewport;
  if (hidden <= input.threshold) return NO_FACTS_EDGES;
  return { top: input.offset > 1, bottom: input.offset < hidden - 1 };
}

const NO_FACTS_EDGES: HappierApprovalFactsEdges = Object.freeze({ top: false, bottom: false });

// The mark's slot and its gap to the words (the pixel-locked 18 | 10 | 1fr approval head):
// with the card inset they set the column an inline prompt's facts start on, so they line up under its title.
const ICON_SIZE = 18;
const ICON_TEXT_GAP = 10;
/** How far an inline prompt's words and facts stand in from its inset; a band that spans the prompt reaches back by it. */
export const HAPPIER_APPROVAL_PROMPT_MARK_COLUMN = ICON_SIZE + ICON_TEXT_GAP;
// A compact card's own rhythm: its head, facts and decision stand this far apart, and its mark this far from the words.
const COMPACT_PART_GAP = 6;
const COMPACT_MARK_GAP = 8;

const renderDefaultText: HappierApprovalPromptTextRender = (input) => (
  <HappierText style={input.style} numberOfLines={input.numberOfLines}>{input.text}</HappierText>
);

type FocusedFact = HTMLElement | NonNullable<ReturnType<typeof TextInput.State.currentlyFocusedInput>>;

/** One decision-request anatomy. Facts, consent and the decision lifecycle belong to the caller. */
export function HappierApprovalPromptChrome(props: HappierApprovalPromptChromeProps) {
  const renderText = props.renderText ?? renderDefaultText;
  const inline = props.chrome === 'inline';
  const compact = props.chrome === 'compact';
  const hasBody = Children.toArray(props.children).length > 0;
  const environmentTypography = useOptionalHappierUiTypography();
  const typography = props.typography === undefined ? environmentTypography : props.typography;
  const inset = props.spacing.medium;
  const step = props.spacing.small;
  // A card's facts sit on the card inset beside its decision (lab mbAppr), so a full-width band (a diff) is
  // inset the same on both sides; an inline prompt keeps them under its title's text column.
  const factsStart = inline ? inset + HAPPIER_APPROVAL_PROMPT_MARK_COLUMN : inset;
  const hasFooter = Boolean(props.footer);
  const hasDecisionContext = Boolean(props.decisionContext);
  const bounded = typeof props.maxHeight === 'number';
  // Only a card with a decision to keep in view scrolls its facts under a bound. A failed or settled card
  // closes from its head, so cutting its facts would only slice a line in half: it keeps its whole height and
  // the room it shares scrolls between whole cards instead.
  const pinned = bounded && Boolean(props.footer);
  const onFocusedFacts = props.onFocusedFacts;
  // Bounded facts that do not fit show a hairline over the pinned decision: there is more above it.
  const [factsViewport, setFactsViewport] = useState(0);
  const [factsContent, setFactsContent] = useState(0);
  const [factsEdges, setFactsEdges] = useState(NO_FACTS_EDGES);
  // A fold opened inside the facts (Technical details) asks to be seen: the window and offset it is measured
  // against are read when it asks, so they live in refs rather than re-rendering the card on every scroll.
  const factsScrollRef = useRef<ScrollView>(null);
  const factsWindowRef = useRef<View>(null);
  const decisionContextRef = useRef<View>(null);
  const focusMovingToDecisionContext = useRef(false);
  const factsWindow = useRef({ viewport: 0, content: 0, offset: 0 });
  const focusedFact = useRef<FocusedFact | null>(null);
  const [focusedFactHeight, setFocusedFactHeight] = useState(0);
  const publishedFactsEdges = useRef(NO_FACTS_EDGES);
  const renderFade = props.renderFactsEdgeFade;
  const updateFactsEdges = useCallback(() => {
    const next = resolveHappierApprovalFactsEdges({ ...factsWindow.current, threshold: step });
    const current = publishedFactsEdges.current;
    if (current.top === next.top && current.bottom === next.bottom) return;
    publishedFactsEdges.current = next;
    setFactsEdges(next);
  }, [step]);
  useEffect(() => { if (renderFade) updateFactsEdges(); }, [renderFade, updateFactsEdges]);
  // The fade reaches the card's inset into the facts: never a whole fact line (K05, cut 52: a row-deep fade washed
  // out the first and last lines at rest). A revealed body rests clear of it.
  const fadeDepth = inset;
  const revealClearance = renderFade ? fadeDepth : 0;
  const revealFactsPosition = useCallback((top: number, height: number, offset = factsWindow.current.offset) => {
    const next = resolveHappierFactsRevealOffset({ top, height, viewport: factsWindow.current.viewport, offset, clearance: revealClearance });
    if (next !== null) factsScrollRef.current?.scrollTo({ y: next, animated: true });
  }, [revealClearance]);
  const revealFact = useCallback((target: HappierFactsRevealTarget | null) => {
    const scroll = factsScrollRef.current;
    const content = scroll?.getInnerViewRef?.() ?? scroll?.getInnerViewNode?.();
    if (content) target?.measureLayout?.(content, (_x, top, _width, height) => revealFactsPosition(top, height), () => {});
  }, [revealFactsPosition]);
  const revealFocusedFact = useCallback(() => {
    const target = focusedFact.current;
    const scroll = factsScrollRef.current;
    if (!target || !scroll) return;
    if (Platform.OS === 'web') {
      const scroller = scroll.getNativeScrollRef?.();
      if (!(target instanceof HTMLElement) || !(scroller instanceof HTMLElement) || target.ownerDocument.activeElement !== target) return;
      const field = target.getBoundingClientRect();
      setFocusedFactHeight(field.height);
      revealFactsPosition(field.top - scroller.getBoundingClientRect().top + scroller.scrollTop, field.height, scroller.scrollTop);
      return;
    }
    const focused = TextInput.State.currentlyFocusedInput();
    const content = scroll.getInnerViewRef();
    if (target !== focused || !content) return;
    focused.measureLayout(content, (_x, top, _width, height) => {
      if (focusedFact.current !== focused) return;
      setFocusedFactHeight(height);
      revealFactsPosition(top, height);
    }, () => {});
  }, [revealFactsPosition]);
  const onFactFocus = useCallback<NonNullable<ViewProps['onFocus']>>((event) => {
    const target: unknown = event.target;
    if (Platform.OS === 'web') {
      if (!(target instanceof HTMLElement) || !target.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable="true"]')) return;
      focusedFact.current = target;
    } else {
      focusedFact.current = TextInput.State.currentlyFocusedInput();
    }
    revealFocusedFact();
    onFocusedFacts?.(factsWindowRef.current as HappierFactsRevealTarget | null);
  }, [onFocusedFacts, revealFocusedFact]);
  const focusIsInDecisionContext = useCallback((target: unknown) => {
    const context = decisionContextRef.current;
    return Platform.OS === 'web' && context instanceof HTMLElement && target instanceof Node && context.contains(target);
  }, []);
  const onFactBlur = useCallback<NonNullable<ViewProps['onBlur']>>((event) => {
    if (Platform.OS === 'web' && focusedFact.current !== event.target) return;
    focusedFact.current = null;
    onFocusedFacts?.(null);
    // A prerequisite cannot move out from under a press or Tab from the field when it blurs.
    if (!hasDecisionContext) setFocusedFactHeight(0);
    focusMovingToDecisionContext.current = focusIsInDecisionContext('relatedTarget' in event ? event.relatedTarget : null);
  }, [focusIsInDecisionContext, hasDecisionContext, onFocusedFacts]);
  // Only real facts count as hidden; a few pixels of the body's own bottom inset do not.
  const factsClipped = pinned && factsContent - factsViewport > step;
  // With a fade the hidden facts say so themselves; the hairline marks the cut only when there is none.
  const factsRuled = factsClipped && !renderFade;
  // When the tray has less than a card's minimum, its host scrolls between cards.
  const [headHeight, setHeadHeight] = useState(0);
  // The decision's own content is what gets measured: a host reports a layout only when an element's content
  // changes, so measuring the padded, hairlined wrapper would miss the pad and rule the clipped state adds
  // and leave the facts one line short of the room they were counted for.
  const [decisionContent, setDecisionContent] = useState(0);
  const decisionHeight = decisionContent > 0 ? decisionContent + inset + (factsRuled ? step + 1 : 0) : 0;
  const [decisionContextHeight, setDecisionContextHeight] = useState(0);
  // The deciding fact (the facts' first row, as the shared fields table reports it) is never cut: the least the
  // card takes keeps it in view between its head and its decision. Further facts scroll beneath it.
  const [firstFactBottom, setFirstFactBottom] = useState(0);
  const reportFirstFact = useCallback((bottomPx: number) => setFirstFactBottom((current) => current === bottomPx ? current : bottomPx), []);
  // Custom facts have no reported first row. Keep a window that can scroll to one usable control.
  const targetHeight = useHappierTouchTargetSize() ?? HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE;
  // The focused control can use the minimum window even when both edge fades are present.
  const focusWindow = focusedFactHeight > 0 ? focusedFactHeight + revealClearance * 2 : 0;
  const firstFactWindow = firstFactBottom || targetHeight;
  // A remainder that is only the body's own inset is shown too, so the last fact keeps its gap over the decision.
  const clampToFacts = (height: number) => factsContent > 0 ? (factsContent - height <= step ? factsContent : height) : firstFactBottom;
  const comfortableFacts = clampToFacts(Math.max(focusWindow, firstFactWindow));
  // Where the decision also needs its explanation, a room the on-screen keyboard cuts short keeps the focused field
  // whole and lets the rest of the facts scroll.
  const minimumFacts = hasDecisionContext && focusWindow > 0 ? clampToFacts(focusWindow) : comfortableFacts;
  const boundedMinHeight = headHeight + minimumFacts + decisionHeight;
  const floorHeight = headHeight + decisionHeight;
  // The least the card holds to never exceeds the room it is given, down to its head and decision (J12 Team defaults):
  // a first fact taller than the room scrolls rather than push the decision out of it.
  const heldMinHeight = props.maxHeight === undefined ? boundedMinHeight
    : Math.min(boundedMinHeight, Math.max(floorHeight, props.maxHeight));
  const decisionContextFootprint = props.decisionContext ? decisionContextHeight + step : 0;
  // Independent of the context's placement, like the minimum: moving the context cannot change what the host gives.
  const comfortableHeight = Math.ceil(headHeight + comfortableFacts + decisionHeight + decisionContextFootprint);
  // The minimum leaves the context out, so a tight host gives the context no fixed room.
  const decisionContextInFacts = pinned && hasDecisionContext && boundedMinHeight + decisionContextFootprint > (props.maxHeight ?? Infinity);
  const shouldRevealDecisionContext = props.decisionContext?.reveal === true && decisionContextInFacts;
  const revealDecisionContext = useCallback(() => {
    const target: unknown = decisionContextRef.current;
    if (focusMovingToDecisionContext.current
      || (Platform.OS === 'web' && target instanceof HTMLElement && focusIsInDecisionContext(target.ownerDocument.activeElement))) return;
    revealFact(target as HappierFactsRevealTarget | null);
  }, [focusIsInDecisionContext, revealFact]);
  useEffect(() => {
    if (shouldRevealDecisionContext) revealDecisionContext();
  }, [shouldRevealDecisionContext, revealDecisionContext]);
  const decisionContext = props.decisionContext ? <View ref={decisionContextRef}
    onBlur={event => {
      focusMovingToDecisionContext.current = focusIsInDecisionContext('relatedTarget' in event ? event.relatedTarget : null);
    }}
    onLayout={bounded ? event => setDecisionContextHeight(event.nativeEvent.layout.height) : undefined}
    style={decisionContextInFacts ? undefined : { marginBottom: step }}>
    {props.decisionContext.content}
  </View> : null;
  const onMeasure = props.onMeasure;
  const naturalHeight = bounded && headHeight > 0 ? headHeight + decisionHeight + factsContent
    + (decisionContextInFacts ? 0 : decisionContextFootprint) : 0;
  useEffect(() => {
    if (naturalHeight > 0) onMeasure?.({ natural: naturalHeight, minimum: pinned ? boundedMinHeight : naturalHeight,
      comfortable: pinned ? comfortableHeight : headHeight, floor: pinned ? floorHeight : naturalHeight });
  }, [boundedMinHeight, comfortableHeight, floorHeight, headHeight, naturalHeight, onMeasure, pinned]);
  const surface: HappierPortableStyle = compact ? { overflow: 'hidden', borderRadius: props.cardRadius, backgroundColor: props.colors.surface } : {
    borderRadius: inline ? 0 : props.cardRadius,
    borderWidth: inline ? 0 : 1,
    borderColor: inline ? 'transparent' : props.colors.border,
    backgroundColor: inline ? 'transparent' : props.colors.surface,
    overflow: 'hidden',
  };
  // A settled (inline) prompt has no card to tint; only a card asks.
  const bodyStyle: HappierPortableStyle = compact
    ? { paddingHorizontal: inset, paddingBottom: hasFooter ? COMPACT_PART_GAP : step, gap: COMPACT_PART_GAP }
    : { paddingLeft: factsStart, paddingRight: inset, paddingBottom: props.bodyBottomInset ?? step, gap: step };
  // A compact card's fill is the host's; its mark already says it waits on the person.
  const toneSurface = !inline && !compact && props.tone ? resolveHappierWorkStatusSurfaceStyle(props.tone, props.colors.status) : null;
  return (
    <View testID={props.testID} accessibilityRole={props.accessibilityRole}
      style={[surface, toneSurface, compact ? props.surfaceStyle : null, pinned ? { maxHeight: props.maxHeight,
        ...(heldMinHeight > 0 ? { minHeight: heldMinHeight } : null) } : null]}>
      <View testID={props.testID ? `${props.testID}-head` : undefined}
        onLayout={bounded ? (event) => setHeadHeight(event.nativeEvent.layout.height) : undefined}
        // The mark sits on the title's line (its slot is that line's height), not between the title and the subtitle.
        style={{ flexShrink: 0, flexDirection: 'row', alignItems: compact ? 'center' : 'flex-start', gap: compact ? COMPACT_MARK_GAP : ICON_TEXT_GAP,
        paddingHorizontal: inset, paddingTop: compact ? step : inset, paddingBottom: compact ? (hasBody || hasFooter ? COMPACT_PART_GAP : step) : step }}>
        {compact ? props.icon : <View style={{ width: ICON_SIZE, height: ICON_SIZE, alignItems: 'center', justifyContent: 'center' }}>{props.icon}</View>}
        <View style={{ flex: 1, minWidth: 0 }}>
          {props.eyebrow ? renderText({ role: 'eyebrow', text: props.eyebrow, numberOfLines: 1,
            style: { ...resolveHappierTextStepStyle(resolveHappierWorkTextStep('cardWord'), typography), color: props.colors.subtitle } }) : null}
          {/* The Work card's head steps: an approval card and a Work card that needs you read as one family. */}
          {renderText({ role: 'title', text: props.title, numberOfLines: props.titleNumberOfLines,
            style: { ...resolveHappierTextStepStyle(resolveHappierWorkTextStep('cardTitle'), typography), color: props.colors.title } })}
          {props.subtitle ? renderText({ role: 'subtitle', text: props.subtitle, numberOfLines: props.subtitleNumberOfLines,
            style: { ...resolveHappierTextStepStyle(resolveHappierWorkTextStep('cardWord'), typography), color: props.colors.subtitle } }) : null}
        </View>
        {/* A control taller than the title's line reaches past it evenly, so its words share the title's centre. */}
        {!props.headerAccessory || compact ? props.headerAccessory
          : <View style={{ height: ICON_SIZE, justifyContent: 'center' }}>{props.headerAccessory}</View>}
      </View>
      {!hasBody && !decisionContextInFacts ? null : pinned ? (
        <View ref={factsWindowRef} style={{ flexShrink: 1, minHeight: 0 }} onFocus={onFactFocus} onBlur={onFactBlur}>
          <ScrollView testID={props.testID ? `${props.testID}-facts` : undefined} style={{ flexShrink: 1, minHeight: 0 }}
            contentContainerStyle={bodyStyle} nestedScrollEnabled keyboardShouldPersistTaps="handled"
            // Facts that fit draw no track: a few pixels of inset past the bound are not hidden facts.
            showsVerticalScrollIndicator={factsClipped}
            scrollEventThrottle={renderFade ? 16 : undefined}
            ref={factsScrollRef}
            onScroll={(event) => {
              factsWindow.current.offset = event.nativeEvent.contentOffset.y;
              if (renderFade) updateFactsEdges();
            }}
            onLayout={(event) => {
              factsWindow.current.viewport = event.nativeEvent.layout.height;
              setFactsViewport(event.nativeEvent.layout.height);
              if (renderFade) updateFactsEdges();
              if (shouldRevealDecisionContext) revealDecisionContext();
              else revealFocusedFact();
            }}
            onContentSizeChange={(_width, height) => {
              factsWindow.current.content = height;
              setFactsContent(height);
              if (renderFade) updateFactsEdges();
            }}>
            <HappierApprovalFirstFactContext.Provider value={reportFirstFact}>
              <HappierApprovalFactsRevealContext.Provider value={revealFact}>
                {props.children}
                {decisionContextInFacts ? decisionContext : null}
              </HappierApprovalFactsRevealContext.Provider>
            </HappierApprovalFirstFactContext.Provider>
          </ScrollView>
          {renderFade ? renderFade(factsClipped ? factsEdges : NO_FACTS_EDGES,
            inline || compact ? null : toneSurface?.backgroundColor ?? props.colors.surface, fadeDepth) : null}
        </View>
      ) : <View style={bodyStyle} onLayout={bounded ? (event) => setFactsContent(event.nativeEvent.layout.height) : undefined}>{props.children}</View>}
      {/* A card's decisions span it from its edge (lab mb B): a phone's stacked choices are full width, and an
          inline prompt's answers keep one row there (lab t3 `ca-dec`). */}
      {props.footer ? <View style={{ flexShrink: 0, paddingHorizontal: inset, paddingBottom: compact ? step : inset,
        ...(factsRuled ? { borderTopWidth: 1, borderTopColor: props.colors.border, paddingTop: step } : null) }}>
        {decisionContextInFacts ? null : decisionContext}
        <View testID={props.testID ? `${props.testID}-decision` : undefined}
          onLayout={bounded ? (event) => setDecisionContent(event.nativeEvent.layout.height) : undefined}>{props.footer}</View>
      </View> : null}
    </View>
  );
}
