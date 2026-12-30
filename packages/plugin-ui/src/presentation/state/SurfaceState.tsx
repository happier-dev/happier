import { Fragment, useState, type ReactNode } from 'react';
import { View } from 'react-native';

import { HappierDisclosureToggle, type HappierDisclosureToggleProps } from '../collection/DisclosureToggle.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_TYPE_SCALE } from '../text/typeScale.js';
import { HAPPIER_RADIUS_V1 } from '../../environment/radius.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import {
  HAPPIER_STATE_LINE_METRICS,
  HAPPIER_STATE_SIZE_METRICS,
  HappierStateDetails,
  HappierStateLine,
  HappierSurfaceStateFrame,
  resolveHappierStateAnnouncement,
  type HappierStateSize,
  type HappierSurfaceStateKind,
} from './InfoState.js';

/** One way forward from a state: already-translated label, the press, and caller-owned pending work. */
export type HappierSurfaceStateAction = Readonly<{
  label: string;
  onPress: (event?: unknown) => void | Promise<unknown>;
  testID?: string;
  disabled?: boolean;
  /** Pending work owned by the caller; a returned promise also drives the shared pending behaviour. */
  busy?: boolean;
  /**
   * The next step continues the person's work (open the page again, go where it now lives) rather
   * than retrying a failure, so as the primary action it takes the filled tone whatever the kind.
   * `false` says the step is not an invitation (an empty state that only points to where its content
   * comes from, "Review guard settings"), so it takes the quiet secondary tone. Unset, the kind decides.
   */
  invitation?: boolean;
  /** A step that opens a panel in place (a recovery line's Details): whether that panel is open, for assistive technology. */
  expanded?: boolean;
}>;

/** A present-tense line under the copy ("Reconnecting · next try in 8 s"); `busy` draws a working ring. */
export type HappierSurfaceStateLive = Readonly<{
  text: string;
  busy?: boolean;
}>;

/** The container step a state sits in, or `line`: one quiet sentence on a list's rows' edge. */
export type HappierSurfaceStateSize = HappierStateSize | 'line';

/** Type metrics of the quiet copy for the state's size step. */
export type HappierSurfaceStateQuietMetrics = Readonly<{
  fontSize: number;
  lineHeight: number;
}>;

/**
 * The text roles the composition draws through the host's typography:
 * `line` the sentence of a line state, `lineAction` its inline recovery, `live` the present and the
 * action caption, `quiet` the note under the actions, `quietLink` its "How it works" link and
 * `details` the quiet meta label of the Details disclosure (the button carries its name, so the text
 * is not a second accessible element).
 */
export type HappierSurfaceStateTextRole =
  | 'line'
  /** A door-width notice's title over its second line: the line's words in the ink of a heading line. */
  | 'lineTitle'
  /** A cause block's headline cause (`lineAppearance: 'cause'`): the label step in ink. */
  | 'causeTitle'
  | 'lineAction'
  | 'live'
  | 'quiet'
  | 'quietLink'
  | 'details';

/**
 * What a host or plugin adapter supplies: its typography, button, spinner and tile, never layout.
 * The composition (what appears, in which order, with which spacing and announcement) is this owner's.
 */
export type HappierSurfaceStateBindings = Readonly<{
  renderText: (
    input: Readonly<{
      role: HappierSurfaceStateTextRole;
      metrics?: HappierSurfaceStateQuietMetrics;
      /** `start` for copy that stands on a left edge (an inline state); a centred state centres its quiet copy. */
      align?: 'start' | 'center';
      testID?: string;
      onPress?: () => void;
      children: ReactNode;
    }>,
  ) => ReactNode;
  /**
   * `emphasis: 'primary'` is the one next step; `tone` is `filled` for an invitation (empty, success)
   * and `secondary` for a recovery. `compact` is a pointer pane's mini control; `fullWidth` a phone's.
   */
  renderButton: (
    input: Readonly<{
      action: HappierSurfaceStateAction;
      emphasis: 'primary' | 'secondary';
      tone: 'filled' | 'secondary';
      compact: boolean;
      fullWidth: boolean;
      testID?: string;
    }>,
  ) => ReactNode;
  renderSpinner: (sizePx: number) => ReactNode;
  /**
   * The glyph, title and reason in the host's typography, over the shared info tile. `action` is the
   * composed slot under the copy (live, body, caption, actions); `inline` places it beside the copy.
   */
  renderTile: (
    input: Readonly<{
      layout: 'centered' | 'inline';
      size?: HappierStateSize;
      /** `null` for an inline state, which draws its glyph in a column of its own beside the whole state. */
      glyph: ReactNode;
      /** A loading state's words read as one quiet line, not a heading: a wait is not an event. */
      quietTitle: boolean;
      titleTestID?: string;
      reasonTestID?: string;
      action?: ReactNode;
    }>,
  ) => ReactNode;
  /**
   * The "Details" disclosure's compact caret for its open state; its label is the `details` text role and the
   * toggle itself is the shared `HappierDisclosureToggle`.
   */
  renderDetailsCaret: (open: boolean) => ReactNode;
  /** The opened code; `start` on a line's sentence edge, `center` (default) under a centred card. */
  renderDetailsCode?: (details: string, align?: 'start' | 'center') => ReactNode;
  /** Bind the existing disclosure intent; the shared composition retains its open state. */
  renderDetailsToggle?: (props: HappierDisclosureToggleProps) => ReactNode;
  detailsLabel: string;
  /** The keyboard focus ring's ink; absent, the environment theme's. */
  focusRing?: string;
  /** Fill under a pressed or hovered inline recovery. */
  pressedFill: string;
  /** The light failure tint behind a cause block (`lineAppearance: 'cause'`); absent, the block stands untinted. */
  causeFill?: string;
  /**
   * A door-width notice's one recovery as a round icon button (`retry` for Try again, `forward` for the alternative
   * choice); the action's label is its accessible name. Absent, the notice keeps its recovery as words.
   */
  renderRoundAction?: (input: Readonly<{ action: HappierSurfaceStateAction; glyph: 'retry' | 'forward'; testID?: string }>) => ReactNode;
}>;

export type HappierSurfaceStateProps = Readonly<{
  testID?: string;
  kind: HappierSurfaceStateKind;
  size?: HappierSurfaceStateSize;
  /** `inline` is the state inside a sheet among other content; whole-pane states stay centred. */
  layout?: 'centered' | 'inline';
  /** A whole-surface state under a page's own header and tabs stands at the top (`start`); see `HappierSurfaceStateFrame`. */
  placement?: 'center' | 'start';
  /** The line's sentence (title · reason), already composed by the adapter. */
  lineText?: ReactNode;
  /**
   * A door-width notice: the quiet second line under `lineText`, which then reads as the notice's title (icon, title
   * and this line on the leading edge, the recovery flush on the trailing edge; first-open notices).
   */
  lineSubtitle?: ReactNode;
  /**
   * The notice's recovery as a round icon button on the line's end: `retry` (Try again) or `forward` (the alternative
   * choice). Drawn through `bindings.renderRoundAction`; a line that offers Details keeps its words.
   */
  lineActionGlyph?: 'retry' | 'forward';
  /**
   * `after`: the line's way forward follows its sentence ("3 viewed files hidden · Show"), on the same line while both
   * fit and beneath the words only when the sentence needs the row. Default: the recovery on the line's trailing edge.
   */
  lineActionPlacement?: 'after';
  /**
   * `cause`: a flow step's failure under its fields (lab o-fail): the headline cause over one line of detail
   * (`lineSubtitle`) in a lightly tinted block with no glyph; Details and the recovery stay as words under them.
   */
  lineAppearance?: 'cause';
  /** The glyph for this size step (a spinner while loading), already themed by the adapter. */
  glyph?: ReactNode;
  /** A line that replaces a body sits in the middle of the room it holds. */
  fillsContainer?: boolean;
  /** `menu`: a line among a transient menu's rows takes their height, inset and label edge. */
  lineDensity?: 'menu' | 'catalog';
  /** The present; a caller-owned node (a ticking "Still waiting") replaces the model. */
  live?: HappierSurfaceStateLive | ReactNode;
  /** Caller-owned domain summary, after copy and live, before the actions. Lines omit it. */
  body?: ReactNode;
  /** Quiet context for the next action, after the body. */
  actionCaption?: string;
  action?: HappierSurfaceStateAction;
  secondaryAction?: HappierSurfaceStateAction;
  /** A custom action node for adapters whose way forward is not one button. */
  actionSlot?: ReactNode;
  /** A quiet line under the actions: a prerequisite or a reassurance. */
  note?: string;
  /** Caller-owned controls that belong with the action: a choice it affects, or why it cannot proceed. Lines omit it. */
  actionFooter?: ReactNode;
  /**
   * A second way forward that stands apart from the state: after its note, across the state's measure (a handoff row
   * such as "Add telemetry to this app"). Lines omit it.
   */
  alternative?: ReactNode;
  learnMore?: HappierSurfaceStateAction;
  /** Raw machine code: a collapsed disclosure on a failure, a testID marker otherwise. Never the sentence. */
  diagnosticCode?: string | null;
  /** Sanitized diagnostics or correlation shown with the code inside Details. Never spoken or the sentence. */
  diagnosticDetail?: string | null;
  accessibilitySemantics?: 'status' | 'alert';
  bindings: HappierSurfaceStateBindings;
}>;

const UNSIZED_QUIET: HappierSurfaceStateQuietMetrics = Object.freeze({
  fontSize: 12,
  lineHeight: 17,
});
const UNSIZED_QUIET_GAP_PX = 12;
const ACTION_GAP_PX = 12;
const STACK_GAP_PX = 16;
const LINE_ACTION_RADIUS_PX = 6;
const LINE_ACTION_PADDING_PX = 6;
/**
 * A line's recoveries are words, not buttons: each pad reaches outward (its hit area and pressed fill) and the
 * words stand where the line puts them, so under the sentence the first label starts on its words and inline the
 * last one ends on the line's edge. Adjacent hit areas meet exactly, so two labels read as one pair.
 */
const LINE_ACTION_LABEL_GAP_PX = 2 * LINE_ACTION_PADDING_PX;
/** A failure block's one type: the body step, for its sentence, Details and recovery alike. */
const BLOCK_TEXT_METRICS: HappierSurfaceStateQuietMetrics = Object.freeze({
  fontSize: HAPPIER_TYPE_SCALE.body.fontSize,
  lineHeight: HAPPIER_TYPE_SCALE.body.lineHeight,
});
/** A cause block's headline: the label step (lab o-fail `.cause1 .r-label`). */
const CAUSE_TITLE_METRICS: HappierSurfaceStateQuietMetrics = Object.freeze({
  fontSize: HAPPIER_TYPE_SCALE.label.fontSize,
  lineHeight: HAPPIER_TYPE_SCALE.label.lineHeight,
});
/** A cause block's box (lab o-fail `.cause1`): the radius base, its insets and the gap between its lines. */
const CAUSE_BLOCK_METRICS = Object.freeze({
  radiusPx: HAPPIER_RADIUS_V1.lg,
  paddingVerticalPx: HAPPIER_SPACE_STEPS.s12,
  paddingHorizontalPx: HAPPIER_SPACE_STEPS.s14,
  gapPx: HAPPIER_SPACE_STEPS.s4,
});

function isLiveModel(value: unknown): value is HappierSurfaceStateLive {
  return (
    typeof value === 'object' &&
    value !== null &&
    !('$$typeof' in value) &&
    typeof (value as { text?: unknown }).text === 'string'
  );
}

/** Kinds whose diagnostic is a support detail behind a disclosure, not just a QA marker. */
function disclosesDiagnostic(kind: HappierSurfaceStateKind) {
  return kind === 'error' || kind === 'unavailable' || kind === 'warning';
}

function diagnosticText(code?: string | null, detail?: string | null) {
  return code && detail ? `${code}\n${detail}` : code || detail || '';
}

/** The present: a working ring (when busy) and one tabular line. */
export function HappierSurfaceStateLiveLine(
  props: Readonly<{
    testID?: string;
    live: HappierSurfaceStateLive;
    metrics: HappierSurfaceStateQuietMetrics;
    bindings: HappierSurfaceStateBindings;
  }>,
) {
  return (
    <View
      testID={props.testID ? `${props.testID}-live` : undefined}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
      }}
    >
      {props.live.busy
        ? props.bindings.renderSpinner(props.metrics.fontSize)
        : null}
      {props.bindings.renderText({
        role: 'live',
        metrics: props.metrics,
        children: props.live.text,
      })}
    </View>
  );
}

/** The quiet metrics and gap for a size step, shared by the composition and a caller's live leaf. */
export function resolveHappierSurfaceStateQuiet(
  size: HappierStateSize | undefined,
) {
  const metrics = size ? HAPPIER_STATE_SIZE_METRICS[size] : null;
  return {
    metrics: metrics ? metrics.quiet : UNSIZED_QUIET,
    gapPx: metrics?.quietGapPx ?? UNSIZED_QUIET_GAP_PX,
  };
}

/**
 * The ONE full state composition (pane-states lab 0): empty that invites, loading, unavailable,
 * error with cause and recovery, permission denied, success, and the compact in-list line.
 *
 * Happier core's `SurfaceStateCard` and the public plugin `SurfaceState` / `ErrorState` are adapters
 * over it: they bind typography, buttons, glyphs and translation, and keep lifetimes (announcers,
 * timers) of their own. Reading order is fixed here: title · reason · live · body · caption ·
 * actions · note · details. One message per state; the container never resizes around it.
 */
export function HappierSurfaceState(props: HappierSurfaceStateProps) {
  const { bindings } = props;
  const liveRegionProps = resolveHappierStateAnnouncement(
    props.accessibilitySemantics,
  );
  const actions = [props.action, props.secondaryAction] as const;
  const diagnosticMarker = props.diagnosticCode ? (
    <View
      testID={
        props.testID
          ? `${props.testID}-diagnostic-${props.diagnosticCode}`
          : undefined
      }
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: 0, height: 0 }}
    />
  ) : null;
  const diagnosticDetails = props.diagnosticCode && disclosesDiagnostic(props.kind) ? (
    <HappierStateDetails
      testID={props.testID}
      markerTestID={props.testID ? `${props.testID}-diagnostic-${props.diagnosticCode}` : undefined}
      label={bindings.detailsLabel}
      align={props.layout === 'inline' ? 'start' : 'center'}
      details={diagnosticText(props.diagnosticCode, props.diagnosticDetail)}
      renderCaret={bindings.renderDetailsCaret}
      renderLabel={(label) => bindings.renderText({ role: 'details', children: label })}
      focusColor={bindings.focusRing}
      renderDetails={bindings.renderDetailsCode}
      renderToggle={bindings.renderDetailsToggle}
    />
  ) : diagnosticMarker;

  if (props.size === 'line') {
    return <HappierSurfaceStateLineView {...props} />;
  }

  const size = props.size;
  const metrics = size ? HAPPIER_STATE_SIZE_METRICS[size] : null;
  const fullWidth = metrics?.fullWidthActions === true;
  const quiet = resolveHappierSurfaceStateQuiet(size);
  const live = isLiveModel(props.live) ? (
    <HappierSurfaceStateLiveLine
      testID={props.testID}
      live={props.live}
      metrics={quiet.metrics}
      bindings={bindings}
    />
  ) : (
    (props.live ?? null)
  );

  const tone =
    props.kind === 'empty' || props.kind === 'success' ? 'filled' : 'secondary';
  const compact = size === 'pane' || size === 'details' || size === 'page';
  const actionButtons = actions.some(Boolean) ? (
    <View
      style={[
        {
          flexDirection: 'row',
          gap: ACTION_GAP_PX,
          alignItems: 'center',
          flexWrap: 'wrap',
          justifyContent: 'center',
        },
        fullWidth
          ? {
              flexDirection: 'column',
              // A wrapping column is only as wide as its buttons, so one alone would hug the start edge.
              flexWrap: 'nowrap',
              alignItems: 'stretch',
              alignSelf: 'stretch',
            }
          : null,
      ]}
    >
      {actions.map((action, index) =>
        action ? (
          <Fragment key={index}>
            {bindings.renderButton({
              action,
              emphasis: index === 0 ? 'primary' : 'secondary',
              tone: index === 0 ? (action.invitation === undefined ? tone : action.invitation ? 'filled' : 'secondary') : 'secondary',
              compact,
              fullWidth,
              testID:
                action.testID ??
                (props.testID
                  ? `${props.testID}-${index === 0 ? 'action' : 'secondary-action'}`
                  : undefined),
            })}
          </Fragment>
        ) : null,
      )}
    </View>
  ) : null;
  // A footer that continues the actions (a second way to add, the options under Start) stands right under them, in
  // the one action group, rather than below the tile's padding (OWNER-UI-1115B B4).
  // The group keeps one shape whether or not a footer shows, so a footer arriving never remounts the buttons.
  const footerInGroup = Boolean(actionButtons) && props.layout !== 'inline';
  const buttons = actionButtons ? (footerInGroup ? (
    <View style={[{ alignItems: 'center', gap: ACTION_GAP_PX }, fullWidth ? { alignSelf: 'stretch' } : null]}>
      {actionButtons}
      {props.actionFooter ?? null}
    </View>
  ) : actionButtons) : (props.actionSlot ?? null);
  const caption =
    props.actionCaption && buttons
      ? bindings.renderText({
          role: 'live',
          metrics: quiet.metrics,
          children: props.actionCaption,
        })
      : null;

  const quietLine =
    props.note || props.learnMore ? (
      <View style={{ marginTop: quiet.gapPx }}>
        {bindings.renderText({
          role: 'quiet',
          metrics: quiet.metrics,
          align: props.layout === 'inline' ? 'start' : 'center',
          testID: props.testID ? `${props.testID}-note` : undefined,
          children: (
            <>
              {props.note ?? null}
              {props.note && props.learnMore ? ' ' : null}
              {props.learnMore
                ? bindings.renderText({
                    role: 'quietLink',
                    testID: props.testID
                      ? `${props.testID}-learn-more`
                      : undefined,
                    onPress: () => {
                      void props.learnMore!.onPress();
                    },
                    children: props.learnMore.label,
                  })
                : null}
            </>
          ),
        })}
      </View>
    ) : null;
  const supplemental = (
    <>
      {/* Sits under the actions at the same step as the note, so a footer never touches the buttons. */}
      {props.actionFooter && !footerInGroup ? <View style={{ alignSelf: 'stretch', alignItems: 'center', marginTop: quiet.gapPx }}>{props.actionFooter}</View> : null}
      {quietLine}
      {diagnosticDetails}
      {props.alternative ? <View style={{ alignSelf: 'stretch', width: '100%', marginTop: metrics?.actionGapPx ?? STACK_GAP_PX }}>{props.alternative}</View> : null}
    </>
  );
  // The live region holds the state's sentence; a diagnostic disclosure stays outside it, so expanding
  // Details announces nothing new.
  const disclosure = Boolean(props.diagnosticCode) && disclosesDiagnostic(props.kind);
  const announceSentence = (content: ReactNode, centered = true) => disclosure && props.accessibilitySemantics
    ? <View {...liveRegionProps} style={centered ? { width: '100%', alignItems: 'center' } : undefined}>{content}</View>
    : content;
  const iconSlot = props.glyph ? (
    <View
      testID={props.testID ? `${props.testID}-icon` : undefined}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ alignItems: 'center', justifyContent: 'center' }}
    >
      {props.glyph}
    </View>
  ) : null;
  const titleTestID = props.testID ? `${props.testID}-title` : undefined;
  const reasonTestID = props.testID ? `${props.testID}-reason` : undefined;

  if (props.layout === 'inline') {
    // The glyph owns a leading column and everything the state says or offers — copy, present, body,
    // actions, the note — stands on the one edge to its right, so the actions line up under the
    // sentence they answer instead of under the glyph. The tile draws the copy only.
    return (
      <View
        testID={props.testID}
        {...(disclosure ? {} : liveRegionProps)}
        style={{ alignSelf: 'stretch', flexDirection: 'row', alignItems: 'flex-start', columnGap: STACK_GAP_PX }}
      >
        {iconSlot ? (
          <View style={{ height: HAPPIER_TYPE_SCALE.label.lineHeight, justifyContent: 'center' }}>{iconSlot}</View>
        ) : null}
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          {announceSentence(bindings.renderTile({
            layout: 'inline',
            size,
            glyph: null,
            quietTitle: props.kind === 'loading',
            titleTestID,
            reasonTestID,
          }), false)}
          {live ? <View style={{ alignItems: 'flex-start' }}>{live}</View> : null}
          {props.body}
          {buttons ? (
            <View
              style={[
                {
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                },
                fullWidth
                  ? { flexDirection: 'column', alignItems: 'stretch' }
                  : null,
              ]}
            >
              {caption}
              {buttons}
            </View>
          ) : null}
          {supplemental}
        </View>
      </View>
    );
  }

  // The present reads with the copy, before the way forward (lab 0: title · copy · live · action).
  const actionSlot = props.body ? (
    <View
      style={{
        alignItems: 'center',
        gap: STACK_GAP_PX,
        alignSelf: 'stretch',
        width: '100%',
      }}
    >
      {live}
      <View style={{ alignSelf: 'stretch', width: '100%' }}>{props.body}</View>
      {caption}
      {buttons}
    </View>
  ) : live && buttons ? (
    <View
      style={[
        { alignItems: 'center', gap: STACK_GAP_PX },
        fullWidth ? { alignSelf: 'stretch', width: '100%' } : null,
      ]}
    >
      {live}
      {buttons}
    </View>
  ) : (
    (live ?? buttons ?? undefined)
  );

  return (
    <HappierSurfaceStateFrame
      testID={props.testID}
      size={size}
      placement={props.placement}
      accessibilitySemantics={disclosure ? undefined : props.accessibilitySemantics}
    >
      {announceSentence(
        bindings.renderTile({
          layout: 'centered',
          size,
          glyph: iconSlot,
          quietTitle: props.kind === 'loading',
          titleTestID,
          reasonTestID,
          action: actionSlot,
        }),
      )}
      {supplemental}
    </HappierSurfaceStateFrame>
  );
}

/** In a row beside other controls the line still ends at its container's edge, so its sentence wraps instead of leaving the page. */
const LINE_BOUNDS = { minWidth: 0, maxWidth: '100%' } as const;

/**
 * One error, empty or waiting line (final-acceptance 10, owner 11-06): the cause on the leading edge and its
 * recovery on the trailing edge of the same row. A failure that carries Details is a small block instead (owner
 * 11-08): the glyph on the first line, the cause in the body face, then one row with Details and the recovery in
 * one type on the sentence's edge, and the opened code and opaque request id under them.
 */
function HappierSurfaceStateLineView(props: HappierSurfaceStateProps) {
  const { bindings } = props;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const liveRegionProps = resolveHappierStateAnnouncement(props.accessibilitySemantics);
  const actions = [props.action, props.secondaryAction] as const;
  const diagnosticMarker = props.diagnosticCode ? (
    <View
      testID={props.testID ? `${props.testID}-diagnostic-${props.diagnosticCode}` : undefined}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: 0, height: 0 }}
    />
  ) : null;
  // A line among a menu's rows stays one sentence; other failure lines disclose their diagnostics.
  const details = disclosesDiagnostic(props.kind) && props.lineDensity !== 'menu'
    ? diagnosticText(props.diagnosticCode, props.diagnosticDetail) || null
    : null;
  // With Details the sentence, Details and the recovery all read in the body face, so the block has one type.
  const cause = props.lineAppearance === 'cause';
  const textMetrics = details || cause ? BLOCK_TEXT_METRICS : HAPPIER_STATE_LINE_METRICS.text;
  const toggleProps: HappierDisclosureToggleProps = {
    testID: props.testID ? `${props.testID}-details-toggle` : undefined,
    label: bindings.detailsLabel,
    // Centred on the row like the recovery beside it, so Details and Retry share one baseline.
    align: 'center',
    open: detailsOpen,
    onPress: () => setDetailsOpen(value => !value),
    caret: bindings.renderDetailsCaret(detailsOpen),
    // The cause leads; its Details stays quiet in the same face, never in the recovery's ink weight.
    renderLabel: label => bindings.renderText({ role: 'quiet', align: 'start', metrics: textMetrics, children: label }),
    focusColor: bindings.focusRing,
  };
  const detailsToggle = details ? bindings.renderDetailsToggle
    ? bindings.renderDetailsToggle(toggleProps) : <HappierDisclosureToggle {...toggleProps} /> : null;
  const openedDetails = details && detailsOpen ? bindings.renderDetailsCode?.(details, 'start') ?? (
    <HappierText testID={props.testID ? `${props.testID}-details-code` : undefined} variant="code" tone="secondary" selectable>{details}</HappierText>
  ) : null;
  // A one-line diagnostic uses the room beside a lone disclosure toggle; a list of facts opens under it, at full width.
  const hasActions = actions.some(Boolean);
  const detailsBesideToggle = openedDetails && !details?.includes('\n') && !hasActions && !props.actionSlot;
  const roundAction = !cause && props.lineActionGlyph && props.action && !details && bindings.renderRoundAction
    ? bindings.renderRoundAction({
      action: props.action,
      glyph: props.lineActionGlyph,
      testID: props.action.testID ?? (props.testID ? `${props.testID}-action` : undefined),
    })
    : null;
  const lineActions = roundAction ?? (hasActions || detailsToggle ? (
    <View
      // A narrow column (a field inside a step card) wraps the recoveries rather than run them past its edge.
      style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: LINE_ACTION_LABEL_GAP_PX }}
    >
      {detailsToggle}
      {detailsBesideToggle ? <View style={{ flex: 1, minWidth: 0 }}>{openedDetails}</View> : null}
      {actions.map((action, index) =>
        action ? (
          <HappierPressable
            key={index}
            testID={
              action.testID ??
              (props.testID
                ? `${props.testID}-${index === 0 ? 'action' : 'secondary-action'}`
                : undefined)
            }
            accessibilityRole="button"
            accessibilityLabel={action.label}
            disabled={action.disabled}
            busy={action.busy}
            {...(action.expanded === undefined ? {} : { expanded: action.expanded })}
            onPress={action.onPress}
            // Under a block's sentence the recovery keeps its words' height (the shared hit area still reaches the
            // touch target), so the row sits close to the cause.
            style={({ hovered, pressed }) => ({
              minHeight: details || cause ? textMetrics.lineHeight : HAPPIER_STATE_LINE_METRICS.minHeightPx,
              justifyContent: 'center',
              paddingHorizontal: LINE_ACTION_PADDING_PX,
              marginHorizontal: -LINE_ACTION_PADDING_PX,
              borderRadius: LINE_ACTION_RADIUS_PX,
              backgroundColor:
                hovered || pressed ? bindings.pressedFill : undefined,
            })}
          >
            {bindings.renderText({
              role: 'lineAction',
              metrics: textMetrics,
              children: action.label,
            })}
          </HappierPressable>
        ) : null,
      )}
    </View>
  ) : (
    props.actionSlot
  ));
  const sentenceRegion = details && props.accessibilitySemantics ? liveRegionProps : undefined;
  const blockRegion = sentenceRegion ? undefined : liveRegionProps;
  if (cause) {
    const sentence = (
      <>
        {bindings.renderText({ role: 'causeTitle', metrics: CAUSE_TITLE_METRICS, children: props.lineText })}
        {props.lineSubtitle != null ? bindings.renderText({ role: 'line', metrics: textMetrics, children: props.lineSubtitle }) : null}
      </>
    );
    return (
      <View style={LINE_BOUNDS}>
        <View
          testID={props.testID}
          {...blockRegion}
          style={{
            backgroundColor: bindings.causeFill,
            borderRadius: CAUSE_BLOCK_METRICS.radiusPx,
            paddingVertical: CAUSE_BLOCK_METRICS.paddingVerticalPx,
            paddingHorizontal: CAUSE_BLOCK_METRICS.paddingHorizontalPx,
            gap: CAUSE_BLOCK_METRICS.gapPx,
          }}
        >
          {sentenceRegion ? <View {...sentenceRegion} style={{ gap: CAUSE_BLOCK_METRICS.gapPx }}>{sentence}</View> : sentence}
          {lineActions}
          {detailsBesideToggle ? null : openedDetails}
        </View>
        {details ? null : diagnosticMarker}
      </View>
    );
  }
  return (
    <View
      style={
        props.fillsContainer
          ? { ...LINE_BOUNDS, flexGrow: 1, justifyContent: 'center' }
          : LINE_BOUNDS
      }
    >
      <View {...blockRegion}>
        <HappierStateLine
          testID={props.testID}
          icon={props.glyph}
          action={lineActions}
          // One line (OWNER-UI-1115B A2): the recoveries stay beside the sentence where they fit and wrap under it,
          // on its words, where they don't. A failure that carries its code is the small block (owner 11-08).
          actionPlacement={details ? 'below' : roundAction ? 'end' : props.lineActionPlacement ?? 'trailing'}
          textLineHeightPx={textMetrics.lineHeight}
          density={props.lineDensity}
          below={detailsBesideToggle ? undefined : openedDetails}
        >
          {props.lineSubtitle != null ? (
            <View {...sentenceRegion}>
              {bindings.renderText({ role: 'lineTitle', metrics: textMetrics, children: props.lineText })}
              {bindings.renderText({ role: 'line', metrics: textMetrics, children: props.lineSubtitle })}
            </View>
          ) : sentenceRegion ? (
            <View {...sentenceRegion}>
              {bindings.renderText({ role: 'line', metrics: textMetrics, children: props.lineText })}
            </View>
          ) : bindings.renderText({ role: 'line', metrics: textMetrics, children: props.lineText })}
        </HappierStateLine>
      </View>
      {/* With Details offered the toggle is the QA handle; the code stays out of the tree until opened. */}
      {details ? null : diagnosticMarker}
    </View>
  );
}
