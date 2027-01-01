import { resolveThemeSurfaceState, useThemeSurfaceBinding } from '../themeSurfaceBinding.js';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useLayoutEffect,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import {
  Platform,
  StyleSheet,
  TextInput as ReactNativeTextInput,
  View,
} from 'react-native';

import type { HappierUiTheme } from '../../environment/types.js';
import { resolveHappierFieldTextColors } from './fieldColors.js';
import type { HappierFocusable } from '../portableTypes.js';
import {
  useOptionalHappierUiAccessibility,
  useOptionalHappierUiLocalization,
  resolveHappierUiPalette,
  useOptionalHappierUiPalette,
} from '../../environment/context.js';
import {
  resolveHappierInteractiveTargetFloor,
  useHappierNativeMinimumInteractiveTargetSize,
  type HappierHitReach,
} from '../../environment/interactiveTarget.js';
import { HappierLabel } from '../content/Foundation.js';
import { HAPPIER_PAGE_METRICS, isHappierPageRowNarrow } from '../layout/pageMetrics.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import { HAPPIER_STACKED_FIELD_LAYOUT, HappierPageRowFieldLayoutContext } from '../layout/pageRowField.js';
import {
  HappierItemGroupBehavior,
  useHappierItemGroupItemBehavior,
} from '../collection/ItemGroup.js';
import { happierFocusRingStyle, HAPPIER_TEXT_INPUT_FOCUS_RESET_STYLE, HAPPIER_TEXT_INPUT_WEB_MARKER } from '../interaction/focusVisible.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { forwardUnhandledHappierTextFieldEscape, HAPPIER_TEXT_FIELD_ESCAPE_DATA } from '../interaction/textEntryTarget.js';
import { useOptionalPluginUiPresentationHost } from '../../presentationHost/context.js';
import { settleHappierRaisedEdge } from '../layout/raisedEdge.js';
import type {
  HappierAccessibilityLiveRegion,
  HappierStyleProp,
  HappierTextSelection,
} from '../portableTypes.js';
import { HappierText, useHappierTextPresentation } from '../text/Text.js';
import { scaleTextStyleMetrics } from '../text/textStyleScale.js';
import { useHappierTypeRoleStyle } from '../text/typeRole.js';
import { resolveHappierLongTextDirection } from '../text/longText.js';
import { HAPPIER_PRESS_FEEDBACK_V1 } from '../interaction/pressFeedback.js';
import { HappierSwitch, HappierSwitchNative, type HappierSwitchProps } from './Switch.js';
import { useHappierMaterialColorResolver } from '../layout/Surface.js';
import {
  HAPPIER_FIELD_TEXT_METRICS,
  HappierFieldTextBox,
  HappierSearchFieldBox,
  resolveHappierFieldTextInputMetrics,
  type HappierFieldBoxColors,
} from './FieldBox.js';
import type { HappierFieldKeyboardType } from './fieldValueDraft.js';
import { HappierFieldReadOnlyContext, useHappierFieldReadOnly } from './fieldReadOnly.js';

function resolveMinimumTouchTarget(
  requested: number | undefined,
  nativeMinimum: number | undefined,
): number | undefined {
  return resolveHappierInteractiveTargetFloor(requested, nativeMinimum);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  if (value === null) return false;
  const valueType = typeof value;
  if (valueType !== 'object' && valueType !== 'function') return false;
  return typeof (value as Readonly<{ then?: unknown }>).then === 'function';
}

export type HappierFormPendingInput = Readonly<{
  /** Work declared by the form's lifecycle owner. */
  busy?: boolean;
  /** Work started by the public Form submit callback. */
  implicitPending?: boolean;
}>;

/**
 * The single semantic pending fact consumed by public and core Action forms.
 *
 * A caller that already owns submission passes `busy`; `FormRoot` additionally
 * supplies its returned-promise lifecycle. Consumers never choose between the
 * two facts, so editability, busy chrome, and cancellation cannot drift.
 */
export function resolveHappierFormPending({
  busy,
  implicitPending,
}: HappierFormPendingInput): boolean {
  return busy === true || implicitPending === true;
}

/**
 * Owns the promise lifecycle created by the public Form submit callback.
 *
 * Core forms retain their existing Action-form lifecycle owner and consume
 * {@link resolveHappierFormPending}; this hook exists only where the public
 * callback itself is the producer of the returned promise.
 */
export function useHappierFormSubmission(busy?: boolean): Readonly<{
  pending: boolean;
  submit: (operation: () => unknown) => void;
}> {
  const [implicitPending, setImplicitPending] = useState(false);
  const pendingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const submit = useCallback((operation: () => unknown) => {
    if (busy === true || pendingRef.current) return;

    const result = operation();
    if (!isThenable(result)) return;

    pendingRef.current = true;
    setImplicitPending(true);
    void Promise.resolve(result).catch(() => undefined).finally(() => {
      pendingRef.current = false;
      if (mountedRef.current) setImplicitPending(false);
    });
  }, [busy]);

  return {
    pending: resolveHappierFormPending({ busy, implicitPending }),
    submit,
  };
}

export type HappierFormProps = Readonly<{
  children?: ReactNode;
  /**
   * The form mixes required and optional fields, so each optional field's label ends with a quiet "optional". A form whose
   * fields are all required (or all optional) marks none. Requiredness itself stays in each field's semantics.
   * Typed-hints renderers pass {@link happierFormMarksOptionalFields} of their visible fields.
   */
  marksOptionalFields?: boolean;
  accessibilityLabel?: string;
  /** The form lifecycle owner has pending work; this does not create one. */
  busy?: boolean;
  /** Every field stands under its label across the form's width, selects included (a sheet's form, not a page row). */
  stacked?: boolean;
  testID?: string;
  style?: HappierStyleProp;
}>;

/** Whether a form's fields mix required and optional ones: only then do the optional ones carry a mark. */
export function happierFormMarksOptionalFields(fields: readonly Readonly<{ required?: boolean }>[]): boolean {
  return fields.some(field => field.required === true) && fields.some(field => field.required !== true);
}

/** Set by the enclosing {@link HappierForm}; a field outside a form marks nothing. */
const HappierFormOptionalMarksContext = createContext(false);

/** The structural owner for a bounded action form, without draft or submit authority. */
export function HappierForm({ children, accessibilityLabel, busy, testID, style, marksOptionalFields = false, stacked = false }: HappierFormProps) {
  const outerLayout = useContext(HappierPageRowFieldLayoutContext);
  return (
    <HappierFormOptionalMarksContext.Provider value={marksOptionalFields}>
    <HappierPageRowFieldLayoutContext.Provider value={stacked ? HAPPIER_STACKED_FIELD_LAYOUT : outerLayout}>
    <View
      role="form"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={busy ? { busy: true } : undefined}
      aria-busy={busy || undefined}
      testID={testID}
      style={[{ width: '100%', minWidth: 0 }, style]}
    >
      {children}
    </View>
    </HappierPageRowFieldLayoutContext.Provider>
    </HappierFormOptionalMarksContext.Provider>
  );
}

export type HappierFormActionsProps = Readonly<{
  children?: ReactNode;
  /**
   * Actions pushed to the cluster's far edge, after the others: the irreversible one (Delete, Leave)
   * at the end of a page section. They wrap with the rest on a narrow width.
   */
  trailing?: ReactNode;
  /**
   * One line under the actions: the consequence of the destructive action, or a form's refusal. A
   * string is drawn in the meta role; a host passes its own typed text node.
   */
  footnote?: ReactNode;
  /** `danger` is a refusal, announced as it appears; `secondary` (default) is a static consequence note. */
  footnoteTone?: 'secondary' | 'danger';
  footnoteTestID?: string;
  testID?: string;
  style?: HappierStyleProp;
}>;

/**
 * A named action cluster that cannot acquire a second submit/pending lifecycle: a form's Save and
 * Cancel, or the quiet leave-and-destroy actions that close a page section. Buttons wrap on narrow
 * widths; submission state stays with the caller.
 */
export function HappierFormActions({ children, trailing, footnote, footnoteTone, footnoteTestID, testID, style }: HappierFormActionsProps) {
  const toolbar = (
    <View
      role="toolbar"
      testID={testID}
      style={[{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: HAPPIER_FORM_ACTIONS_GAP_PX }, footnote ? null : style]}
    >
      {children}
      {trailing ? <View style={{ flexGrow: 1 }} /> : null}
      {trailing}
    </View>
  );
  if (!footnote) return toolbar;
  const refusal = footnoteTone === 'danger';
  return (
    <View style={[{ gap: HAPPIER_FORM_ACTIONS_GAP_PX }, style]}>
      {toolbar}
      <View
        testID={footnoteTestID}
        // A refusal is announced as soon as it appears; a consequence note is static.
        role={refusal ? 'alert' : undefined}
        accessibilityRole={refusal ? 'alert' : undefined}
        accessibilityLiveRegion={refusal ? 'assertive' : undefined}
        aria-live={refusal ? 'assertive' : undefined}
      >
        {typeof footnote === 'string' ? (
          <HappierText variant="meta" tone={refusal ? 'danger' : 'secondary'}>{footnote}</HappierText>
        ) : footnote}
      </View>
    </View>
  );
}

const HAPPIER_FORM_ACTIONS_GAP_PX = 8;

export type HappierValidationMessageProps = Readonly<{
  message: string;
  theme: HappierUiTheme;
  testID?: string;
  /** Stable identity for a control's web error-message relationship. */
  nativeID?: string;
  /** The host or enclosing field owns when feedback is announced. */
  accessibilityLiveRegion?: HappierAccessibilityLiveRegion;
  /** `center` where the message sits in a centred footer (a flow sheet's answer); fields keep the start edge. */
  align?: 'start' | 'center';
}>;

export function HappierValidationMessage({
  message,
  theme,
  testID,
  nativeID,
  accessibilityLiveRegion,
  align = 'start',
}: HappierValidationMessageProps) {
  const captionStyle = useHappierTypeRoleStyle('micro', theme);
  return (
    <HappierText
      accessibilityRole="alert"
      accessibilityLiveRegion={accessibilityLiveRegion}
      nativeID={nativeID}
      testID={testID}
      style={{ ...captionStyle, color: theme.statusText?.danger ?? theme.colors.danger, ...(align === 'center' ? { textAlign: 'center' as const } : null) }}
    >
      {message}
    </HappierText>
  );
}

/** The empty line an issue will take: the validation message's own type role, drawn blank and hidden from readers. */
function HappierIssueSlot({ theme }: Readonly<{ theme: HappierUiTheme }>) {
  const captionStyle = useHappierTypeRoleStyle('micro', theme);
  return (
    <View testID="happier-field-issue-slot" aria-hidden>
      <HappierText style={captionStyle}>{'\u00A0'}</HappierText>
    </View>
  );
}

export type HappierFieldProps = Readonly<{
  label: string;
  /**
   * A quiet fact set beside the label on its line (a flow's tile group: "In the cloud" · "your account is billed"):
   * the meta role in the muted ink. It never replaces the description.
   */
  aside?: string;
  /**
   * One quiet action at the trailing end of the label's line, where the value comes from (a key form's
   * "Create one on Vercel ↗", lab credentials crConnect). The label keeps the rest of the line and wraps before it.
   */
  labelAction?: ReactNode;
  /** What to enter, before the control. */
  description?: string;
  /**
   * One short fact under the control (a flow's "Railpack found Next.js 15", "Marked as production wherever it
   * appears"): the meta role in the quiet ink, a small step below the box.
   */
  hint?: string;
  required?: boolean;
  /** The field cannot be used right now: it recedes (label, value and control). */
  disabled?: boolean;
  /**
   * The value can be read but not changed right now (a saved draft's Setup while its ask is open): label and value
   * stay at full ink, and the control it holds shows no caret and takes no press, focus or edit (R4-2).
   */
  readOnly?: boolean;
  issue?: string;
  /**
   * A required field keeps the one line its issue will take, so a form that says what is missing on a press does
   * not grow under the person's hands (a step keeps its size).
   */
  reserveIssue?: boolean;
  /** The field's root, including its label and companion controls. */
  viewRef?: Ref<View>;
  children?: ReactNode;
  theme: HappierUiTheme;
  testID?: string;
  style?: HappierStyleProp;
}>;

type HappierFieldIssueSemantics = Readonly<{
  invalid: boolean;
  issueId?: string;
  issueHint?: string;
  descriptionId?: string;
  descriptionHint?: string;
}>;

const HappierFieldIssueContext = createContext<HappierFieldIssueSemantics>({ invalid: false });

/**
 * Whether a control is rendered inside a {@link HappierField}, which already
 * draws the visible name. A standalone control draws its own instead, so a
 * name is on screen exactly once either way.
 */
const HappierFieldScopeContext = createContext(false);

export function useHappierIsWithinField(): boolean {
  return useContext(HappierFieldScopeContext);
}

/** The enclosing field's issue and description identities, for every control a field draws. */
export function useHappierFieldIssueSemantics(): HappierFieldIssueSemantics {
  return useContext(HappierFieldIssueContext);
}

function combineAccessibilityHints(...hints: readonly (string | undefined)[]): string | undefined {
  const present = hints.filter((hint): hint is string => Boolean(hint));
  if (present.length === 0) return undefined;
  return present.reduce((combined, hint) => {
    if (combined === '') return hint;
    return /[.!?\u2026:;]\s*$/u.test(combined) ? `${combined} ${hint}` : `${combined}. ${hint}`;
  }, '');
}

/** The label and its aside share one line of text: a space parts them, so they wrap and read as one name. */
const HAPPIER_FIELD_ASIDE_SEPARATOR = '\u2002';

/** The label's line when it carries an action: the label takes the room left, the action sits at the far end on its baseline. */
const FIELD_LABEL_LINE_STYLE = { flexDirection: 'row', alignItems: 'baseline', gap: HAPPIER_SPACE_STEPS.s12 } as const;
const FIELD_LABEL_TEXT_STYLE = { flex: 1, minWidth: 0 } as const;

/** How far a field that cannot be used right now (disabled, or waiting on its choices) recedes. */
export const HAPPIER_FIELD_DISABLED_OPACITY = 0.5;

/** A framed field's control sits beneath its label, so on a narrow form it spans the field like every stacked control. */
export function HappierField(props: HappierFieldProps) {
  const hintStyle = useHappierTypeRoleStyle('meta', props.theme);
  const marksOptional = useContext(HappierFormOptionalMarksContext);
  const localization = useOptionalHappierUiLocalization();
  // A field inside a page row takes that row's placement. A free-standing one (a dialog's form) measures its own
  // room: wide, its select keeps the desktop field width; narrow, it spans the field as its text inputs do.
  const rowLayout = useContext(HappierPageRowFieldLayoutContext);
  const [narrow, setNarrow] = useState(false);
  const handleLayout = useCallback((event: Readonly<{ nativeEvent: Readonly<{ layout: Readonly<{ width: number }> }> }>) => {
    const next = isHappierPageRowNarrow(event.nativeEvent.layout.width);
    setNarrow(current => (current === next ? current : next));
  }, []);
  const generatedIssueId = useId();
  const generatedDescriptionId = useId();
  const issue = props.issue || undefined;
  const description = props.description || undefined;
  const hint = props.hint || undefined;
  const describedBy = description ?? hint;
  const issueSemantics: HappierFieldIssueSemantics = {
    invalid: issue !== undefined,
    ...(describedBy === undefined ? {} : {
      descriptionId: `happier-field-description-${generatedDescriptionId}`,
      descriptionHint: combineAccessibilityHints(description, hint),
    }),
    ...(issue === undefined ? {} : {
      issueId: `happier-field-issue-${generatedIssueId}`,
      issueHint: issue,
    }),
  };
  const label = (
    <HappierLabel theme={props.theme}>
      {props.label}
      {/* Required fields carry no mark; in a mixed form the optional ones say so, quietly, after their name. */}
      {marksOptional && !props.required ? (
        <HappierText style={{ color: props.theme.colors.mutedText }}>
          {` ${localization?.translate('happier.plugin-ui.form.optional', 'optional') ?? 'optional'}`}
        </HappierText>
      ) : null}
      {props.aside ? (
        <HappierText style={{ ...hintStyle, color: props.theme.colors.mutedText }}>
          {`${HAPPIER_FIELD_ASIDE_SEPARATOR}${props.aside}`}
        </HappierText>
      ) : null}
    </HappierLabel>
  );
  return (
    <HappierFieldIssueContext.Provider value={issueSemantics}>
      <HappierFieldScopeContext.Provider value>
      <HappierFieldReadOnlyContext.Provider value={props.readOnly === true}>
      <View
        ref={props.viewRef}
        testID={props.testID}
        {...(rowLayout === null ? { onLayout: handleLayout } : {})}
        style={[{ gap: props.theme.spacing.xsmall, opacity: props.disabled ? HAPPIER_FIELD_DISABLED_OPACITY : 1 }, props.style]}
      >
        {props.labelAction ? (
          <View style={FIELD_LABEL_LINE_STYLE}>
            <View style={FIELD_LABEL_TEXT_STYLE}>{label}</View>
            {props.labelAction}
          </View>
        ) : label}
        {description ? (
          <HappierText nativeID={issueSemantics.descriptionId} style={{
            ...hintStyle,
            color: props.theme.colors.secondaryText,
          }}>
            {description}
          </HappierText>
        ) : null}
        {rowLayout === null
          // One stable provider, so a field crossing the width keeps its control mounted (and an open menu open).
          ? <HappierPageRowFieldLayoutContext.Provider value={narrow ? HAPPIER_STACKED_FIELD_LAYOUT : null}>{props.children}</HappierPageRowFieldLayoutContext.Provider>
          : props.children}
        {hint ? (
          <HappierText nativeID={description === undefined ? issueSemantics.descriptionId : undefined} style={{
            ...hintStyle,
            color: props.theme.colors.mutedText,
          }}>
            {hint}
          </HappierText>
        ) : null}
        {issue ? (
          <HappierValidationMessage
            message={issue}
            nativeID={issueSemantics.issueId}
            theme={props.theme}
            accessibilityLiveRegion="polite"
          />
        ) : props.reserveIssue && props.required ? <HappierIssueSlot theme={props.theme} /> : null}
      </View>
      </HappierFieldReadOnlyContext.Provider>
      </HappierFieldScopeContext.Provider>
    </HappierFieldIssueContext.Provider>
  );
}

/** A field row's geometry (coherence lab r3e `.pair`, deploy-flow-final `.pair` / `.pair.stackp`). */
export const HAPPIER_FIELD_ROW_METRICS = Object.freeze({
  /** Between the two fields sharing a line. */
  columnGapPx: HAPPIER_SPACE_STEPS.s12,
  /** Between the two fields once they stack: the gap between a flow's stacked fields. */
  rowGapPx: HAPPIER_SPACE_STEPS.s16,
  /** `compactStart`: the first field's width beside a wide one (a kind select with its glyph beside an address). */
  compactStartWidthPx: 148,
  /**
   * A row that stacks (`stack="narrow"`, and every `compactStart` row) stacks below this width: under the md flow
   * sheet's 512 px body column, above a phone's. An even pair shares its line at every width, a phone's included
   * (deploy-flow-final f-d1 at 390; owner ruling 2026-12-03).
   */
  stackBelowWidthPx: 480,
});

/**
 * A compact first field's share of the free room. Sharing a line with the wide field it takes next to none of it, so it
 * keeps its own width; alone on its line once the row stacks, it is the only claimant and fills the line.
 */
const COMPACT_START_GROW = 0.0001;

/** Each field's basis, so two of them and the gap fill exactly the stack breakpoint: narrower, the second wraps. */
const FIELD_ROW_EVEN_BASIS_PX = (HAPPIER_FIELD_ROW_METRICS.stackBelowWidthPx - HAPPIER_FIELD_ROW_METRICS.columnGapPx) / 2;
const FIELD_ROW_WIDE_END_BASIS_PX =
  HAPPIER_FIELD_ROW_METRICS.stackBelowWidthPx - HAPPIER_FIELD_ROW_METRICS.columnGapPx - HAPPIER_FIELD_ROW_METRICS.compactStartWidthPx;

const FIELD_ROW_STYLES = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    columnGap: HAPPIER_FIELD_ROW_METRICS.columnGapPx,
    rowGap: HAPPIER_FIELD_ROW_METRICS.rowGapPx,
    width: '100%',
    minWidth: 0,
  },
  /** Two equal halves that never wrap. */
  shared: { flexBasis: 0, flexGrow: 1, flexShrink: 1, minWidth: 0 },
  even: { flexBasis: FIELD_ROW_EVEN_BASIS_PX, flexGrow: 1, flexShrink: 1, minWidth: 0 },
  compactStart: { flexBasis: HAPPIER_FIELD_ROW_METRICS.compactStartWidthPx, flexGrow: COMPACT_START_GROW, flexShrink: 0, minWidth: 0 },
  wideEnd: { flexBasis: FIELD_ROW_WIDE_END_BASIS_PX, flexGrow: 1, flexShrink: 1, minWidth: 0 },
  /** Two thirds beside a `shared` third, on one line at every width. */
  wideStart: { flexBasis: 0, flexGrow: 2, flexShrink: 1, minWidth: 0 },
});

export type HappierFieldRowProps = Readonly<{
  /** Exactly two short, related fields: never three on a line. */
  children: readonly [ReactNode, ReactNode];
  /**
   * `even` (default): two fields of one width. `compactStart`: a compact first field (a kind select with its glyph,
   * {@link HAPPIER_FIELD_ROW_METRICS}`.compactStartWidthPx`) beside a wide one (the address it qualifies). `wideStart`: a first field twice as wide as
   * the second, whose label needs the room (how many at once, beside with whom).
   */
  proportion?: 'even' | 'compactStart' | 'wideStart';
  /**
   * `never` (default for `even`): the pair shares its line at every width. `narrow`: below
   * `HAPPIER_FIELD_ROW_METRICS.stackBelowWidthPx` the second field wraps under the first, for a pair whose control
   * needs the room (a two-word segmented choice beside a branch). A `compactStart` row always stacks when narrow,
   * a `wideStart` row never does.
   */
  stack?: 'never' | 'narrow';
  testID?: string;
  style?: HappierStyleProp;
}>;

/**
 * Two short related fields on one line, on the left edge of the fields around them, in a flow sheet or a create
 * page. An even pair keeps its line on a phone; a pair that asks (`stack="narrow"`) wraps its second field under the
 * first below `HAPPIER_FIELD_ROW_METRICS.stackBelowWidthPx`, each then taking the whole line. The fields wrap by their
 * own bases, so the row is right on its first frame: nothing is measured and nothing moves when it arrives.
 */
export function HappierFieldRow(props: HappierFieldRowProps) {
  const compact = props.proportion === 'compactStart';
  const wideStart = props.proportion === 'wideStart';
  const stacks = compact || (props.stack === 'narrow' && !wideStart);
  const [start, end] = props.children;
  return (
    <View testID={props.testID} style={[FIELD_ROW_STYLES.row, props.style]}>
      <View style={compact ? FIELD_ROW_STYLES.compactStart : wideStart ? FIELD_ROW_STYLES.wideStart : stacks ? FIELD_ROW_STYLES.even : FIELD_ROW_STYLES.shared}>{start}</View>
      <View style={compact ? FIELD_ROW_STYLES.wideEnd : stacks ? FIELD_ROW_STYLES.even : FIELD_ROW_STYLES.shared}>{end}</View>
    </View>
  );
}

export type HappierTextFieldProps = Readonly<{
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  /**
   * Confidential text: never autocorrected or capitalized, and masked while it is one line. A several-line box
   * (a pasted document) cannot be masked on every platform, so it shows its text.
   */
  secure?: boolean;
  multiline?: boolean;
  keyboardType?: 'default' | 'url' | 'numeric' | HappierFieldKeyboardType;
  /**
   * `well` (default): the form's field. Where the host supplies the field palette it is the one bordered field box
   * (the box a select trigger and Happier core's `FieldTextInput` draw); without one, a well on the control surface.
   * `field`: that box in the caller's `fieldColors`, with `error` beneath it.
   */
  appearance?: 'well' | 'field' | 'search' | 'document';
  /**
   * `document` only: the text's place in a document being written in place (a task draft) — its `title`, or its
   * `body` (the default). No well, box or edge: the caret is the field's focus, and the text grows with what is typed.
   */
  documentRole?: 'title' | 'body';
  fieldColors?: HappierFieldBoxColors & Readonly<{ errorColor: string; errorTextColor?: string }>;
  /** `field` only: the field's refusal, shown beneath the box and announced. */
  error?: string;
  /** Fires when focus leaves the field (a draft that commits on leaving). */
  onBlur?: () => void;
  /**
   * Overrides the prose-entry capitalization this field derives from `secure`
   * and `keyboardType`. A query, an identifier or a code is not a sentence.
   */
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  /** Overrides the derived autocorrection, which also silences spellchecking. */
  autoCorrect?: boolean;
  /** `field` only: an identifier, path or header value set in the host's mono face once typed. */
  monospace?: boolean;
  /**
   * `multiline` `field` or `document` body: it starts this many lines tall and grows with what is typed (a comment box
   * that opens as one line). Absent: the field's fixed multiline height, or a document body's room for a few lines.
   */
  minLines?: number;
  /**
   * The caret or range this field must show. A controlled field whose value is
   * rewritten between keystrokes otherwise lands the caret at the end of the
   * new value, which makes editing anywhere but the tail impossible.
   */
  selection?: HappierTextSelection;
  onSelectionChange?: (selection: HappierTextSelection) => void;
  /**
   * The field's own commit key. Composition-aware on every platform this
   * package ships to: an IME candidate confirmed with Enter settles the
   * composition instead of submitting a half-typed query.
   */
  onSubmitEditing?: () => void;
  autoFocus?: boolean;
  /** Reports the platform IME lifecycle without exposing a host event. */
  onCompositionChange?: (isComposing: boolean) => void;
  /** Returns true when Escape was handled and must not reach an outer owner. */
  onEscape?: () => boolean;
  /**
   * A hit area the host asks for beyond the environment's finger target. It never grows the drawn field:
   * a search well reaches it invisibly, and a bordered field is focusable across its whole drawn box.
   */
  minimumTouchTarget?: number;
  /** Private semantic focus binding supplied by the public TextField adapter; disabled fields report no target. */
  controlRef?: (instance: HappierFocusable | null) => void;
  /**
   * A decorative glyph drawn inside the field's well before the text (the
   * List's search field uses it), or in a bordered `field` box the mark the
   * value continues (a shortcut's `/`). It is hidden from assistive
   * technology; the field's name stays its `label`.
   */
  leading?: ReactNode;
  /** A decorative mark at the end of the well (the field's keyboard shortcut), hidden from assistive technology. */
  trailing?: ReactNode;
  /**
   * A search field's own control at the very end of its well, after `trailing` (the funnel that opens the list's
   * filters). It stays reachable and named; the field's own name stays its `label`.
   */
  action?: ReactNode;
  theme: HappierUiTheme;
  testID?: string;
}>;


/**
 * The configuration field box a typed value sits in: the border, fill and raised edge a choice field's
 * trigger draws, so a text field and a select in one form read as the same kind of box.
 */
export { resolveHappierFieldTextColors } from './fieldColors.js';

/** The key cap and the field's own control share the well's end, a small step apart. */
const SEARCH_FIELD_END_STYLE = { flexDirection: 'row', alignItems: 'center', gap: 6 } as const;

export function HappierTextField(props: HappierTextFieldProps) {
  // In a read-only field the text is shown, not edited: full ink, no edit, no focus target.
  const readOnly = useHappierFieldReadOnly();
  const surfaceState = resolveThemeSurfaceState('input', { disabled: props.disabled });
  const rootAddress = { surface: 'input', part: 'root', state: surfaceState } as const;
  const rootSurface = useThemeSurfaceBinding(rootAddress);
  const textSurface = useThemeSurfaceBinding({ surface: 'input', part: 'text', state: surfaceState });
  const paintColor = useHappierMaterialColorResolver();
  const palette = useOptionalHappierUiPalette(props.theme);
  const searchInputRef = useRef<HappierFocusable | null>(null);
  const fieldIssue = useHappierFieldIssueSemantics();
  // One text-scale owner: the field's words take `styleScale`, its boxes grow with `metricScale` (the drawn scale).
  const scaleOwnership = useHappierTextPresentation({});
  const bodyStyle = useHappierTypeRoleStyle('meta', props.theme);
  const documentRole = props.appearance === 'document' ? props.documentRole ?? 'body' : null;
  const documentTypeStyle = useHappierTypeRoleStyle(props.documentRole === 'title' ? 'title' : 'reading', props.theme);
  // A document's text, and a field given `minLines`, grows with its content instead of scrolling inside a box.
  const [documentContentHeight, setDocumentContentHeight] = useState(0);
  const growingField = props.appearance === 'field' && props.multiline === true && props.minLines !== undefined;
  // The field's text follows the person's text scale like every other text here; the box and a multiline field's
  // lines are minimum heights, so scaled text grows them instead of clipping.
  const fieldTextMetrics = (input: Parameters<typeof resolveHappierFieldTextInputMetrics>[0]) => {
    const metrics = resolveHappierFieldTextInputMetrics(input);
    return { ...scaleTextStyleMetrics(metrics, scaleOwnership.styleScale),
      ...(input.multiline ? { minHeight: metrics.minHeight * scaleOwnership.metricScale } : {}) };
  };
  // A field is a well on the control surface, like the host's own inputs and
  // this package's control-appearance triggers. `border` is the outline of a
  // bounded *surface* and is transparent in the light theme, so a field that
  // relied on it for its edge rendered as bare text on the page.
  const textStyle = scaleTextStyleMetrics({
    color: props.theme.colors.text,
    backgroundColor: paintColor(props.theme.colors.control),
    fontSize: bodyStyle.fontSize,
    lineHeight: bodyStyle.lineHeight,
    ...(bodyStyle.fontFamily === undefined ? {} : { fontFamily: bodyStyle.fontFamily }),
  }, scaleOwnership.styleScale);
  const authorSelectionChange = props.onSelectionChange;
  const composingRef = useRef(false);
  const handleCompositionStart = useCallback(() => {
    if (composingRef.current) return;
    composingRef.current = true;
    props.onCompositionChange?.(true);
  }, [props.onCompositionChange]);
  const handleCompositionEnd = useCallback(() => {
    if (!composingRef.current) return;
    composingRef.current = false;
    props.onCompositionChange?.(false);
  }, [props.onCompositionChange]);
  const handleKeyPress = useCallback((event: Readonly<{
    key?: string;
    isComposing?: boolean;
    preventDefault?: () => void;
    stopPropagation?: () => void;
    nativeEvent?: Readonly<{ key?: string; isComposing?: boolean }>;
  }>) => {
    const key = event.key ?? event.nativeEvent?.key;
    const composing = event.isComposing ?? event.nativeEvent?.isComposing ?? composingRef.current;
    if (key !== 'Escape' || composing) return;
    const handled = props.onEscape?.() === true;
    if (!handled && !(Platform.OS === 'web' && forwardUnhandledHappierTextFieldEscape(event.nativeEvent ?? event))) return;
    event.preventDefault?.();
    event.stopPropagation?.();
  }, [props.onEscape]);
  const handleChange = useCallback((event: Readonly<{
    nativeEvent: Readonly<{ text?: string; isComposing?: boolean }>;
    target?: unknown;
  }>) => {
    const composing = event.nativeEvent.isComposing;
    if (typeof composing === 'boolean' && composing !== composingRef.current) {
      composingRef.current = composing;
      props.onCompositionChange?.(composing);
    }
    // A browser sends no selection event for typing, so a held selection would still be the range the typed text
    // replaced and React Native Web would select over the new text. The web input carries the caret it typed at.
    const caret = event.target as { selectionStart?: unknown; selectionEnd?: unknown } | null | undefined;
    if (authorSelectionChange !== undefined && typeof caret === 'object' && caret !== null
      && typeof caret.selectionStart === 'number' && typeof caret.selectionEnd === 'number') {
      authorSelectionChange({ start: caret.selectionStart, end: caret.selectionEnd });
    }
    if (typeof event.nativeEvent.text === 'string') props.onChangeText(event.nativeEvent.text);
  }, [authorSelectionChange, props.onChangeText, props.onCompositionChange]);
  const compositionTargetRef = useRef<Readonly<{
    addEventListener(type: string, listener: () => void): void;
    removeEventListener(type: string, listener: () => void): void;
  }> | null>(null);
  const setControlRef = useCallback((instance: unknown | null) => {
    const previous = compositionTargetRef.current;
    previous?.removeEventListener('compositionstart', handleCompositionStart);
    previous?.removeEventListener('compositionend', handleCompositionEnd);
    const candidate = Platform.OS === 'web' && instance && typeof instance === 'object'
      && 'addEventListener' in instance && typeof instance.addEventListener === 'function'
      && 'removeEventListener' in instance && typeof instance.removeEventListener === 'function'
      ? instance as typeof compositionTargetRef.current
      : null;
    compositionTargetRef.current = candidate;
    candidate?.addEventListener('compositionstart', handleCompositionStart);
    candidate?.addEventListener('compositionend', handleCompositionEnd);
    const focusTarget = instance && typeof instance === 'object'
      && 'focus' in instance && typeof instance.focus === 'function'
      ? instance as HappierFocusable
      : null;
    searchInputRef.current = focusTarget;
    props.controlRef?.(props.disabled === true || readOnly ? null : focusTarget);
  }, [handleCompositionEnd, handleCompositionStart, props.controlRef, props.disabled, readOnly]);
  const growsWithText = (documentRole !== null && props.multiline === true) || growingField;
  // A browser reports a text box's content as never shorter than the box itself, so the web measures the words with the
  // box's height released: after each change, and when a new width wraps them anew. The margin holds the room meanwhile,
  // so the page under a long text doesn't jump.
  const measureText = useCallback(() => {
    const box = searchInputRef.current as unknown as Readonly<{ style?: { height: string; marginBottom: string }; scrollHeight?: number }> | null;
    if (!box?.style || typeof box.scrollHeight !== 'number') return;
    const { height, marginBottom } = box.style;
    box.style.marginBottom = height;
    box.style.height = '0px';
    const content = box.scrollHeight;
    box.style.height = height;
    box.style.marginBottom = marginBottom;
    setDocumentContentHeight(content);
  }, []);
  useLayoutEffect(() => {
    if (growsWithText && Platform.OS === 'web') measureText();
  }, [growsWithText, measureText, props.value]);
  // React Native and React Native Web both report the caret inside the native
  // event; the portable selection is lifted out here so no caller has to know
  // the host event shape to keep a caret.
  const onSelectionChange = useCallback((event: Readonly<{
    nativeEvent: Readonly<{ selection?: HappierTextSelection }>;
  }>) => {
    const selection = event.nativeEvent.selection;
    if (selection) authorSelectionChange?.(selection);
  }, [authorSelectionChange]);
  // A bare text field is the one field box beside the selects of its form (lab deploy-flow-final `.box`: the field
  // fill with a hairline), in the caller's colours or the environment's field palette.
  const fieldAppearance = props.appearance === 'search' || props.appearance === 'document'
    ? null
    : props.fieldColors ?? resolveHappierFieldTextColors(palette ?? resolveHappierUiPalette(props.theme), props.theme);
  const fieldInvalid = fieldIssue.invalid || (fieldAppearance !== null && Boolean(props.error));
  const documentTextStyle = documentRole === null ? null : scaleTextStyleMetrics({
    ...documentTypeStyle,
    color: props.theme.colors.text,
  }, scaleOwnership.styleScale);
  const documentDrawnLineHeight = documentRole === null ? undefined
    : scaleTextStyleMetrics({ lineHeight: documentTypeStyle.lineHeight }, scaleOwnership.metricScale).lineHeight;
  const documentLineHeight = typeof documentDrawnLineHeight === 'number' ? documentDrawnLineHeight : 0;
  // A body leaves room for a few lines before anything is written (a comment box asks for one with `minLines`); a
  // title is one line until it wraps.
  const documentMinHeight = documentLineHeight * (documentRole === 'body' && props.multiline ? props.minLines ?? 3 : 1);
  const input = (
    <ReactNativeTextInput
      ref={setControlRef}
      accessibilityLabel={props.label}
      accessibilityHint={combineAccessibilityHints(fieldIssue.descriptionHint, fieldIssue.issueHint)}
      accessibilityState={props.disabled ? { disabled: true } : undefined}
      aria-required={props.required || undefined}
      aria-disabled={props.disabled || undefined}
      aria-readonly={(readOnly && !props.disabled) || undefined}
      aria-invalid={fieldInvalid || undefined}
      aria-errormessage={fieldIssue.issueId}
      aria-describedby={fieldIssue.descriptionId}
      value={props.value}
      onChange={handleChange as never}
      selection={props.selection}
      onSelectionChange={authorSelectionChange === undefined ? undefined : onSelectionChange}
      onSubmitEditing={props.onSubmitEditing}
      autoFocus={props.autoFocus}
      // A document title wraps like text but Enter still ends it rather than starting a second line.
      {...(documentRole === 'title' && props.multiline ? { blurOnSubmit: true } : {})}
      {...(!growsWithText ? {} : Platform.OS === 'web' ? { onLayout: measureText } : {
        onContentSizeChange: (event: Readonly<{ nativeEvent: Readonly<{ contentSize: Readonly<{ height: number }> }> }>) => {
          setDocumentContentHeight(event.nativeEvent.contentSize.height);
        },
      })}
      onBlur={props.onBlur}
      onKeyPress={handleKeyPress as never}
      placeholder={props.placeholder}
      placeholderTextColor={fieldAppearance?.placeholderColor ?? props.theme.colors.mutedText}
      editable={!props.disabled && !readOnly}
      secureTextEntry={props.secure && !props.multiline}
      // The derived values remain the default; an author's declaration is the
      // only thing that can replace them, so a field the author says nothing
      // about keeps behaving exactly as it did.
      autoCapitalize={props.autoCapitalize ?? (props.secure || props.keyboardType === 'url' ? 'none' : 'sentences')}
      autoCorrect={props.autoCorrect ?? (!props.secure && props.keyboardType !== 'url')}
      multiline={props.multiline}
      keyboardType={props.keyboardType}
      allowFontScaling={scaleOwnership.allowHostFontScaling}
      testID={props.testID}
      {...({
        onCompositionStart: handleCompositionStart,
        onCompositionEnd: handleCompositionEnd,
        ...(Platform.OS === 'web' && props.multiline ? { dir: resolveHappierLongTextDirection(props.value) } : {}),
        ...HAPPIER_TEXT_INPUT_WEB_MARKER,
        dataSet: {
          ...HAPPIER_TEXT_INPUT_WEB_MARKER.dataSet,
          ...textSurface.dataSet,
          ...(Platform.OS === 'web' && props.onEscape !== undefined ? HAPPIER_TEXT_FIELD_ESCAPE_DATA : undefined),
        },
      } as Record<string, unknown>)}
      style={[props.appearance === 'search' ? {
          ...textStyle, flex: 1, minWidth: 0,
          minHeight: 20, padding: 0, margin: 0, borderWidth: 0, backgroundColor: 'transparent',
        } : documentTextStyle !== null ? {
          ...documentTextStyle,
          padding: 0,
          margin: 0,
          borderWidth: 0,
          backgroundColor: 'transparent',
          textAlignVertical: 'top',
          minHeight: documentMinHeight,
          ...(props.multiline ? { height: Math.max(documentMinHeight, documentContentHeight) } : {}),
        } : fieldAppearance !== null
        ? {
            ...fieldTextMetrics({ multiline: props.multiline, ...(props.minLines === undefined ? {} : { minLines: props.minLines }) }),
            ...(growingField ? { height: Math.max(
              fieldTextMetrics({ multiline: true, minLines: props.minLines }).minHeight, documentContentHeight) } : {}),
            ...(bodyStyle.fontFamily === undefined ? {} : { fontFamily: bodyStyle.fontFamily }),
            // Mono reads a step larger than the field's face, so it steps half a point down (as core's fields do).
            ...(props.monospace && props.value !== '' && props.theme.typography.code.fontFamily
              ? {
                  fontFamily: props.theme.typography.code.fontFamily,
                  fontSize: fieldTextMetrics({ multiline: props.multiline }).fontSize - 0.5 * scaleOwnership.styleScale,
                }
              : {}),
            color: fieldAppearance.valueColor,
            backgroundColor: 'transparent',
            borderWidth: 0,
          }
        : null, HAPPIER_TEXT_INPUT_FOCUS_RESET_STYLE, textSurface.style]}
    />
  );
  if (props.appearance === 'search') return (
    <HappierSearchFieldBox
      themeSurface={rootAddress}
      testID={props.testID}
      radius={palette?.searchFieldRadiusPx ?? props.theme.radii.control}
      minimumTargetSize={props.minimumTouchTarget}
      colors={{
        backgroundColor: palette?.fieldBackground ?? props.theme.colors.surface,
        borderColor: palette?.sheetBorder ?? props.theme.colors.border,
        edge: palette?.searchFieldEdge,
      }}
      onFocusInput={() => searchInputRef.current?.focus()}
      leading={props.leading}
      trailing={props.trailing === undefined && props.action === undefined ? undefined : (
        <View style={SEARCH_FIELD_END_STYLE}>
          {props.trailing === undefined ? null : (
            <View aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
              {props.trailing}
            </View>
          )}
          {props.action ?? null}
        </View>
      )}
    >
      {input}
    </HappierSearchFieldBox>
  );
  if (fieldAppearance !== null) {
    return (
      <HappierFieldTextBox
        themeSurface={rootAddress}
        multiline={props.multiline}
        // The marks are decoration around the value; the field's name stays its `label`.
        leading={props.leading === undefined ? undefined : (
          <View aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>{props.leading}</View>
        )}
        trailing={props.trailing === undefined ? undefined : (
          <View aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>{props.trailing}</View>
        )}
        colors={{
          borderColor: props.error ? fieldAppearance.errorColor : fieldAppearance.borderColor,
          backgroundColor: fieldAppearance.backgroundColor,
          edge: settleHappierRaisedEdge(fieldAppearance.edge, { invalid: Boolean(props.error) }),
        }}
        error={props.error ? (
          <HappierText
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            testID={props.testID ? `${props.testID}.error` : undefined}
            style={{
              ...bodyStyle,
              fontSize: HAPPIER_FIELD_TEXT_METRICS.errorFontSizePx,
              lineHeight: HAPPIER_FIELD_TEXT_METRICS.errorLineHeightPx,
              color: fieldAppearance.errorTextColor ?? fieldAppearance.errorColor,
            }}
          >
            {props.error}
          </HappierText>
        ) : undefined}
      >
        {input}
      </HappierFieldTextBox>
    );
  }
  return <View {...{ dataSet: rootSurface.dataSet }} style={rootSurface.style}>{input}</View>;
}

/**
 * A form toggle: the shared switch Happier core's `Switch` renders — the drawn
 * {@link HappierSwitch} on web, the platform {@link HappierSwitchNative} on
 * iOS and Android — in the host's switch colours, carrying the enclosing
 * field's description and issue relationships.
 */
export function HappierToggle(props: Readonly<{
  label: string;
  /** Accessible switch name when its surrounding field uses a different label. */
  accessibilityLabel?: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  /** Additive host floor; the mounted environment's native target always wins. */
  minimumTouchTarget?: number;
  /** How far the switch's hit area may reach past it on each side (see `HappierSwitchProps.hitReach`). */
  hitReach?: HappierSwitchProps['hitReach'];
  controlRef?: HappierSwitchProps['controlRef'];
  size?: HappierSwitchProps['size'];
  theme: HappierUiTheme;
  testID?: string;
}>) {
  const nativeMinimumTouchTarget = useHappierNativeMinimumInteractiveTargetSize();
  const fieldIssue = useHappierFieldIssueSemantics();
  const accessibility = useOptionalHappierUiAccessibility();
  // An explicit theme always resolves a palette; the fallback only satisfies the optional return.
  const palette = useOptionalHappierUiPalette(props.theme) ?? resolveHappierUiPalette(props.theme);
  const minimumTouchTarget = resolveMinimumTouchTarget(
    props.minimumTouchTarget,
    nativeMinimumTouchTarget,
  );
  // The platform switch where the platform has one to offer; the drawn switch everywhere else.
  const SwitchHost = Platform.OS === 'ios' || Platform.OS === 'android' ? HappierSwitchNative : HappierSwitch;
  // Under a field's label the switch stands in the field's control row, so a hint under it lines up with the hint
  // under the field box beside it (deploy-flow-final f-d1 "Production").
  const withinField = useHappierIsWithinField();
  const readOnly = useHappierFieldReadOnly();
  const control = (
    <SwitchHost
      size={props.size}
      value={props.value}
      onValueChange={props.onChange}
      disabled={props.disabled}
      readOnly={readOnly}
      colors={{
        trackOn: palette.switchTrackOn,
        trackOff: palette.switchTrackOff,
        thumb: palette.switchThumb,
        thumbOff: palette.switchThumbOff,
        focusRing: props.theme.colors.focus,
      }}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityHint={combineAccessibilityHints(fieldIssue.descriptionHint, fieldIssue.issueHint)}
      describedById={fieldIssue.descriptionId}
      invalid={fieldIssue.invalid}
      errorMessageId={fieldIssue.issueId}
      reducedMotion={accessibility?.reducedMotion === true}
      minimumTouchTarget={minimumTouchTarget}
      hitReach={props.hitReach}
      testID={props.testID}
      controlRef={props.controlRef}
    />
  );
  return withinField
    ? <View style={{ minHeight: HAPPIER_PAGE_METRICS.controlHeightPx, justifyContent: 'center', alignItems: 'flex-start' }}>{control}</View>
    : control;
}

export type HappierSelectOption<Value = string> = Readonly<{
  value: Value;
  label: string;
  description?: string;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
}>;

type HappierSelectOptionControlProps<Value> = Readonly<{
  option: HappierSelectOption<Value>;
  selected: boolean;
  disabled: boolean | undefined;
  onPress: () => void;
  theme: HappierUiTheme;
  minimumTouchTarget: number | undefined;
  /** Half the gap to the options above and below, so stacked options' hit areas meet without overlapping. */
  hitReach: HappierHitReach;
  fieldIssue: ReturnType<typeof useHappierFieldIssueSemantics>;
  itemGroupRadioIndex?: number;
  accessibilityRole: 'checkbox' | 'radio';
  controlRef?: (instance: HappierFocusable | null) => void;
}>;

function HappierSelectOptionControl<Value>(props: HappierSelectOptionControlProps<Value>) {
  const host = useOptionalPluginUiPresentationHost();
  const paintColor = useHappierMaterialColorResolver();
  const labelStyle = useHappierTypeRoleStyle('label', props.theme);
  const captionStyle = useHappierTypeRoleStyle('micro', props.theme);
  const groupItem = useHappierItemGroupItemBehavior({
    role: props.accessibilityRole === 'radio' ? 'radio' : undefined,
    itemGroupRadioIndex: props.itemGroupRadioIndex,
    disabled: props.disabled,
  });
  const accessibilityLabel = props.option.accessibilityLabel
    ?? (props.option.description ? `${props.option.label}: ${props.option.description}` : props.option.label);
  const tabIndex = groupItem.grouped
    ? groupItem.tabStopIndex === props.itemGroupRadioIndex ? 0 : -1
    : undefined;
  const registerTarget = useCallback((target: HappierFocusable | null) => {
    groupItem.grouped && groupItem.targetRef?.(target);
    props.controlRef?.(target);
  }, [groupItem.grouped, groupItem.targetRef, props.controlRef]);

  const words = (
    <>
      <HappierText style={{ ...labelStyle, color: props.theme.colors.text }}>
        {props.option.label}
      </HappierText>
      {props.option.description ? (
        <HappierText style={{ ...captionStyle, color: props.theme.colors.secondaryText }}>
          {props.option.description}
        </HappierText>
      ) : null}
    </>
  );
  // Several can be chosen here, so each option carries the checkbox mark, not only a different edge.
  const mark = props.accessibilityRole === 'checkbox'
    ? host?.renderCheckboxMark?.({ state: props.selected ? 'checked' : 'unchecked', size: 'compact' }) ?? null
    : null;

  return (
    <HappierPressable
      accessibilityRole={props.accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={combineAccessibilityHints(
        props.fieldIssue.descriptionHint,
        props.fieldIssue.issueHint,
      )}
      describedById={props.fieldIssue.descriptionId}
      invalid={props.fieldIssue.invalid}
      errorMessageId={props.fieldIssue.issueId}
      checked={props.selected}
      disabled={props.disabled}
      controlRef={groupItem.grouped || props.controlRef !== undefined ? registerTarget : undefined}
      tabIndex={tabIndex}
      onKeyDown={groupItem.grouped ? groupItem.onKeyDown : undefined}
      onPress={props.onPress}
      testID={props.option.testID}
      // A touch target is a hit area: the option keeps its drawn size and reaches into the gaps around it.
      hitTarget={props.minimumTouchTarget}
      hitReach={props.hitReach}
      style={(state) => ({
        borderWidth: 1,
        borderColor: props.selected ? props.theme.colors.accent : props.theme.colors.border,
        ...happierFocusRingStyle({ visible: state.focused, color: props.theme.colors.focus }),
        borderRadius: props.theme.radii.control,
        paddingHorizontal: props.theme.spacing.medium,
        paddingVertical: props.theme.spacing.small,
        backgroundColor: paintColor(props.selected ? props.theme.colors.elevatedSurface : props.theme.colors.surface),
        opacity: state.disabled ? 0.4 : state.pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacity : 1,
      })}
    >
      {mark === null ? words : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: props.theme.spacing.small }}>
          {mark}
          <View style={{ flex: 1, minWidth: 0 }}>{words}</View>
        </View>
      )}
    </HappierPressable>
  );
}

function defaultHappierSelectOptionKey<Value>(option: HappierSelectOption<Value>, index: number): string {
  switch (typeof option.value) {
    case 'string':
    case 'number':
    case 'boolean':
      return `${typeof option.value}:${String(option.value)}`;
    default:
      // Object-shaped values have no intrinsic React key. The public Form
      // supplies a semantic key; this standalone fallback remains unique
      // instead of collapsing every bounded JSON value to `[object Object]`.
      return `index:${index}`;
  }
}

function retainLastSemanticSelections<Value>(
  values: readonly Value[],
  isEqual: (left: Value, right: Value) => boolean,
): Value[] {
  const retainedInReverseOrder: Value[] = [];
  for (let index = values.length - 1; index >= 0; index -= 1) {
    const value = values[index]!;
    if (!retainedInReverseOrder.some((retained) => isEqual(value, retained))) {
      retainedInReverseOrder.push(value);
    }
  }
  return retainedInReverseOrder.reverse();
}

export type HappierSelectPlanInput<Value, Option extends HappierSelectOption<Value> = HappierSelectOption<Value>> = Readonly<{
  options: readonly Option[];
  value: Value | readonly Value[] | undefined;
  multiple?: boolean;
  maxSelections?: number;
  minimumSelections?: number;
  required?: boolean;
  disabled?: boolean;
  isEqual?: (left: Value, right: Value) => boolean;
  keyForOption?: (option: Option, index: number) => string;
}>;

export type HappierSelectOptionPlan<Value, Option extends HappierSelectOption<Value> = HappierSelectOption<Value>> = Readonly<{
  option: Option;
  /** Stable, unique React/menu identity for this option. */
  key: string;
  selected: boolean;
  disabled: boolean;
  /** The whole next field value one press on this option produces. */
  nextValue: () => Value | readonly Value[];
}>;

/**
 * The one owner of Select's selection rules — identity, duplicate rejection,
 * the required/minimum floor, the maximum cap and tail retention — for every
 * presentation of a Select (inline option controls or a menu). A presentation
 * renders the plan; it never re-derives which option is selected, disabled or
 * what a press emits.
 */
export function planHappierSelectOptions<Value, Option extends HappierSelectOption<Value> = HappierSelectOption<Value>>(input: HappierSelectPlanInput<Value, Option>): Readonly<{
  selected: readonly Value[];
  options: readonly HappierSelectOptionPlan<Value, Option>[];
}> {
  const isEqual = input.isEqual ?? Object.is;
  const selected = input.multiple
    ? retainLastSemanticSelections(Array.isArray(input.value) ? input.value : [], isEqual)
    : (input.value === undefined ? [] : [input.value as Value]);
  // Option identity belongs to this shared Select owner. In particular, a
  // caller-provided canonical comparator must reject semantically duplicate
  // values before React keys or selection state can split them into two
  // controls. Key suffixes are only a rendering fallback for unrelated
  // options; they must never hide duplicate semantic choices.
  for (let index = 0; index < input.options.length; index += 1) {
    const option = input.options[index]!;
    for (let previousIndex = 0; previousIndex < index; previousIndex += 1) {
      const previous = input.options[previousIndex]!;
      if (isEqual(previous.value, option.value)) {
        throw new Error(`Select options contain duplicate values at indexes ${previousIndex} and ${index}.`);
      }
    }
  }
  const declaredMinimumSelections = typeof input.minimumSelections === 'number'
    && Number.isFinite(input.minimumSelections)
    ? Math.max(0, Math.floor(input.minimumSelections))
    : 0;
  const minimumSelections = input.multiple
    ? Math.max(input.required ? 1 : 0, declaredMinimumSelections)
    : 0;
  const declaredMaxSelections = input.maxSelections === undefined || !Number.isFinite(input.maxSelections)
    ? undefined
    : Math.max(0, Math.floor(input.maxSelections));
  const maximumSelections = declaredMaxSelections === undefined
    ? undefined
    : Math.max(minimumSelections, declaredMaxSelections);
  const usedKeys = new Set<string>();
  const options = input.options.map((option, index): HappierSelectOptionPlan<Value, Option> => {
    const isSelected = selected.some((value) => isEqual(value, option.value));
    const selectionFloorReached = input.multiple
      && isSelected
      && selected.length <= minimumSelections;
    // At a selection cap, a newly pressed option replaces the oldest
    // retained selection below. Disabling it would make a required
    // max-one field impossible to change and would misreport that option
    // as unavailable to assistive technology.
    const selectionCeilingPreventsAddition = input.multiple
      && !isSelected
      && maximumSelections === 0;
    const disabled = input.disabled === true
      // An unavailable option cannot be added; one already chosen can still be taken off.
      || option.disabled === true && !(input.multiple && isSelected)
      || selectionFloorReached === true
      || selectionCeilingPreventsAddition === true;
    const baseKey = input.keyForOption?.(option, index) ?? defaultHappierSelectOptionKey(option, index);
    const key = usedKeys.has(baseKey) ? `${baseKey}:duplicate:${index}` : baseKey;
    usedKeys.add(key);
    return {
      option,
      key,
      selected: isSelected,
      disabled,
      nextValue: () => {
        if (!input.multiple) return option.value;
        const nextSelection = isSelected
          ? selected.filter((value) => !isEqual(value, option.value))
          : [...selected, option.value];
        // SDK-ACTION-FORM's submit normalization retains the tail, so
        // interactive replacement and submitted draft use one stable
        // retention order without giving this presentation authority
        // over Action input normalization.
        return maximumSelections === undefined
          ? nextSelection
          : maximumSelections === 0
            ? []
            : nextSelection.slice(-maximumSelections);
      },
    };
  });
  return { selected, options };
}

export function HappierSelect<Value = string>(props: Readonly<{
  label: string;
  options: readonly HappierSelectOption<Value>[];
  value: Value | readonly Value[] | undefined;
  multiple?: boolean;
  maxSelections?: number;
  /** A required multi-select keeps this many selected values available. */
  minimumSelections?: number;
  required?: boolean;
  onChange: (value: Value | readonly Value[]) => void;
  /** Declarative controls can carry bounded JSON values rather than strings. */
  isEqual?: (left: Value, right: Value) => boolean;
  /** Stable identity for values that are not themselves string keys. */
  keyForOption?: (option: HappierSelectOption<Value>, index: number) => string;
  /** Additive host floor; the mounted environment's native target always wins. */
  minimumTouchTarget?: number;
  disabled?: boolean;
  /** Receives the field's first enabled physical option. */
  controlRef?: (instance: HappierFocusable | null) => void;
  theme: HappierUiTheme;
  testID?: string;
}>) {
  const fieldIssue = useHappierFieldIssueSemantics();
  const localization = useOptionalHappierUiLocalization();
  const optionHitReach = { top: props.theme.spacing.small / 2, bottom: props.theme.spacing.small / 2 };
  const plan = planHappierSelectOptions(props);
  let focusTargetAssigned = false;
  const options = plan.options.map((entry) => {
    const controlRef = entry.disabled || focusTargetAssigned ? undefined : props.controlRef;
    if (!entry.disabled) focusTargetAssigned = true;
    return (
      <HappierSelectOptionControl
        key={entry.key}
        option={entry.option}
        selected={entry.selected}
        disabled={entry.disabled}
        accessibilityRole={props.multiple ? 'checkbox' : 'radio'}
        theme={props.theme}
        minimumTouchTarget={props.minimumTouchTarget}
        hitReach={optionHitReach}
        fieldIssue={fieldIssue}
        controlRef={controlRef}
        onPress={() => { props.onChange(entry.nextValue()); }}
      />
    );
  });
  const renderOptions = (children: ReactNode): ReactNode => (
    <View
      role={props.multiple ? 'group' : 'radiogroup'}
      accessibilityLabel={props.label}
      accessibilityHint={Platform.OS === 'web'
        ? undefined
        : combineAccessibilityHints(
            fieldIssue.descriptionHint,
            props.required
              ? localization?.translate('happier.plugin-ui.form.required', 'Required') ?? 'Required'
              : undefined,
          )}
      aria-describedby={fieldIssue.descriptionId}
      aria-required={Platform.OS === 'web' && props.required ? true : undefined}
      testID={props.testID}
      style={{ gap: props.theme.spacing.small }}
    >
      {children}
    </View>
  );
  if (props.multiple) return <>{renderOptions(options)}</>;
  return (
    <HappierItemGroupBehavior
      accessibilityRole="radiogroup"
      accessibilityLabel={props.label}
      selectableItemCount={props.options.length}
      renderContent={renderOptions}
    >
      {options}
    </HappierItemGroupBehavior>
  );
}
