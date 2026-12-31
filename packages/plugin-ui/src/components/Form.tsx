import { useContext, useMemo, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { View } from 'react-native';
import type { PluginUiActionBinding } from '@happier-dev/plugin-sdk/ui';

import {
  actionInputOptionValueKey,
  type ActionFormHints,
  isSameActionInputOptionValue,
  normalizeActionInputByFieldHints,
  readActionInputOptionValue,
  resolveEffectiveActionInputFields,
  seedInputByFieldHints,
  type ActionInputOptionValue,
} from '@happier-dev/plugin-sdk/actions';

import {
  HappierField,
  HappierForm,
  happierFormMarksOptionalFields,
  HappierFormActions,
  HappierSelect,
  HappierTextField,
  type HappierTextFieldProps,
  HappierToggle,
  HappierValidationMessage,
  planHappierSelectOptions,
  resolveHappierFieldTextColors,
  useHappierFormSubmission,
  useHappierIsWithinField,
} from '../presentation/form/Fields.js';
import {
  readHappierActionInputPath,
  writeHappierActionInputPath,
} from '../presentation/form/actionInputFields.js';
import { HappierInputField } from '../presentation/form/InputField.js';
import { HappierPageRowFieldLayoutContext, isHappierFieldNamedByRow } from '../presentation/layout/pageRowField.js';
import { HAPPIER_SEGMENTED_METRICS, HappierSegmentedChoice } from '../presentation/form/SegmentedChoice.js';
import { resolveHappierSegmentedChoiceRow } from '../presentation/form/SegmentedChoiceRow.js';
import { HAPPIER_SEARCH_FIELD_METRICS } from '../presentation/form/FieldBox.js';
import { PluginUiIconGlyph, type IconName } from './Icon.js';
import {
  resolveHappierFieldKeyboardType,
  useHappierFieldValueDraft,
  type HappierFieldValueKind,
} from '../presentation/form/fieldValueDraft.js';
import type { HappierTextSelection } from '../presentation/portableTypes.js';
import { resolveHappierUiPalette, useOptionalHappierUiPalette } from '../environment/context.js';
import { Button } from './Button.js';
import { Heading } from './Foundation.js';
import {
  type PluginUiFocusTarget,
  usePluginUiFocusTargetBindingInternal,
} from './Focus.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';
import { HappierLocalDateTimeField } from '../presentation/form/LocalDateTimeField.js';
import type { HappierLocalDateTimeDraft } from '../presentation/form/localDateTimeValue.js';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { resolveAuthorText } from './resolveAuthorText.js';
import { Row, Stack } from './Layout.js';
import { Text } from './Text.js';
import { DictationButton, type DictationButtonProps } from './Voice.js';
import { DropdownTriggerInternal, type MenuItem } from './Overlay.js';
import { OverlayFieldTriggerContext } from './overlayFieldTrigger.js';

const FORM_SUBMIT_TRANSLATION_KEY = 'happier.plugin-ui.form.submit';
const FORM_CANCEL_TRANSLATION_KEY = 'happier.plugin-ui.form.cancel';

type FormOptionValue = ActionInputOptionValue;

// Action declarations keep their canonical vocabulary; FormProps narrows the
// presentation inputs supported by an author Form.
export type { ActionFormFieldHint, ActionFormHints } from '@happier-dev/plugin-sdk/actions';

type FormOption = Readonly<{
  value: FormOptionValue;
  label: string;
  description?: string;
  unavailableReason?: string;
  /**
   * A segmented option's or chosen chip's leading icon ("List" with its rows); decorative, the label names the option.
   * A `compact` segmented Select shows it alone.
   */
  icon?: IconName;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
}>;


export type FieldProps = Readonly<{
  label: string;
  description?: string;
  required?: boolean;
  disabled?: boolean;
  issue?: string;
  testID?: string;
  children?: ReactNode;
}>;

export function Field(props: FieldProps): ReactElement {
  return <HappierField {...props} theme={usePluginTheme()} />;
}

/**
 * A caret (`start === end`) or a selected range inside a text field.
 *
 * The author holds this between renders, so it carries a public name rather
 * than only appearing inline in a prop signature.
 */
export type TextSelection = HappierTextSelection;

export type TextFieldProps = Readonly<{
  label: string;
  labelKey?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  placeholderKey?: string;
  disabled?: boolean;
  required?: boolean;
  secure?: boolean;
  /** Independent host Dictation. Receives editable words; the author decides insertion, never submission. */
  dictation?: Omit<DictationButtonProps, 'disabled'>;
  multiline?: boolean;
  keyboardType?: 'default' | 'url' | 'numeric';
  /**
   * Replaces the prose-entry capitalization this field otherwise derives from
   * `secure` and `keyboardType`. A search query is not a sentence.
   */
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  /** Replaces the derived autocorrection, which also silences spellchecking. */
  autoCorrect?: boolean;
  /**
   * The caret or range this field shows. A controlled field whose value is
   * rewritten between keystrokes otherwise puts the caret at the end of the new
   * value, so the author keeps it here instead of losing the reader's place.
   */
  selection?: TextSelection;
  onSelectionChange?: (selection: TextSelection) => void;
  /**
   * Commits the field. It is composition-aware, so confirming an IME candidate
   * with Enter settles the composition rather than submitting a partial query.
   */
  onSubmitEditing?: () => void;
  /** Reports IME start/end without exposing a platform event. */
  onCompositionChange?: (isComposing: boolean) => void;
  /** Returns true when Escape was handled after the active composition yielded it. */
  onEscape?: () => boolean;
  /** The keyboard starts in this field, for a sheet that asks one thing. */
  autoFocus?: boolean;
  /** Logical focus target transferred by the mounted host after author state changes. */
  focusTarget?: PluginUiFocusTarget;
  /**
   * `form` (default): a form field with its visible label. `field`: the
   * configuration page's bordered field box, placed as an `Item` row's
   * `accessory` — the row's title names it, so `label` is its accessible name
   * only — exactly like Happier's own page text fields. `search`: the quiet
   * well that narrows what stands under it, with its glass. `document`: text
   * written in place in a document (a task draft's title and notes), with no
   * well or box; its placeholder says what goes there and `label` is its
   * accessible name.
   */
  presentation?: 'form' | 'field' | 'search' | 'document';
  /** `document` only: the document's `title` (title type, wraps as one paragraph) or its `body` (reading type, the default). */
  documentRole?: 'title' | 'body';
  /**
   * `field` only: typed in place and saved on leaving. The field keeps a local
   * draft (reported through `onChange`) and calls this once when focus leaves
   * or on submit, only when the draft differs from `value`. Return the text to
   * show afterwards (a clamped number, the saved value when refused), or
   * nothing to keep the draft. Return a promise for a saved edit, resolving
   * to false if it was declined and the draft can be submitted again.
   */
  onCommit?: (draft: string) => string | void | Promise<boolean>;
  /** `field` with `onCommit`: `integer` and `decimal` keep the draft to digits and open a number keyboard. */
  kind?: 'text' | 'integer' | 'decimal';
  /** A number that may be left empty ("not set"); otherwise an emptied number returns to `value`. */
  allowEmpty?: boolean;
  /** `field` with `onCommit`: text is trimmed when saved unless this is `false` (a stored value whose spaces count). */
  trim?: boolean;
  /** `field` only: the value is an identifier, path or header value, set in the host's mono face once typed. */
  monospace?: boolean;
  /** `multiline` `field` or `document`: starts this many lines tall and grows with what is typed (a one-line comment box). */
  minLines?: number;
  /** `field` only: the field's refusal, shown beneath the box and announced. */
  error?: string;
  /**
   * A fixed mark inside the field before the value, which the value continues (the `/` of a
   * shortcut field). It is decoration: assistive technology reads the field's `label`.
   */
  leading?: ReactNode;
  /** A decorative mark inside the field after the value (a key hint), hidden from assistive technology. */
  trailing?: ReactNode;
  testID?: string;
}>;

export function TextField({ dictation, ...props }: TextFieldProps): ReactElement {
  return <Row gap="small" align="flex-start">
    <View style={{ flex: 1, minWidth: 0 }}><TextFieldControl {...props} /></View>
    {dictation === undefined ? null : <DictationButton {...dictation} disabled={props.disabled} />}
  </Row>;
}

function TextFieldControl(props: Omit<TextFieldProps, 'dictation'>): ReactElement {
  const {
    onChange,
    focusTarget,
    label,
    labelKey,
    placeholder,
    placeholderKey,
    presentation = 'form',
    documentRole,
    onCommit,
    kind,
    allowEmpty,
    trim,
    error,
    ...rest
  } = props;
  const translate = usePluginTranslation();
  const focusBinding = usePluginUiFocusTargetBindingInternal(focusTarget);
  const theme = usePluginTheme();
  const palette = useOptionalHappierUiPalette(theme);
  const withinField = useHappierIsWithinField();
  const namedByRow = isHappierFieldNamedByRow(useContext(HappierPageRowFieldLayoutContext));
  const resolvedLabel = resolveAuthorText(translate, label, labelKey) ?? label;
  const resolvedPlaceholder = resolveAuthorText(translate, placeholder, placeholderKey);
  if (presentation === 'document') {
    return (
      <HappierTextField
        {...rest}
        appearance="document"
        documentRole={documentRole ?? 'body'}
        label={resolvedLabel}
        placeholder={resolvedPlaceholder}
        onChangeText={onChange}
        controlRef={focusBinding}
        theme={theme}
      />
    );
  }
  if (presentation === 'search') {
    return (
      <HappierTextField
        {...rest}
        appearance="search"
        leading={rest.leading ?? <PluginUiIconGlyph name="search" size={HAPPIER_SEARCH_FIELD_METRICS.iconSizePx} tone="secondary" />}
        label={resolvedLabel}
        placeholder={resolvedPlaceholder}
        onChangeText={onChange}
        controlRef={focusBinding}
        theme={theme}
      />
    );
  }
  if (presentation === 'field' && palette !== null) {
    const fieldColors = resolveHappierFieldTextColors(palette, theme);
    if (onCommit !== undefined) {
      return (
        <CommittingFieldTextField
          {...rest}
          label={resolvedLabel}
          placeholder={resolvedPlaceholder}
          onChange={onChange}
          onCommit={onCommit}
          kind={kind ?? 'text'}
          allowEmpty={allowEmpty}
          trim={trim}
          error={error}
          fieldColors={fieldColors}
          controlRef={focusBinding}
        />
      );
    }
    return (
      <HappierTextField
        {...rest}
        appearance="field"
        fieldColors={fieldColors}
        error={error}
        label={resolvedLabel}
        placeholder={resolvedPlaceholder}
        onChangeText={onChange}
        controlRef={focusBinding}
        theme={theme}
      />
    );
  }
  const control = (
    <HappierTextField
      {...rest}
      label={resolvedLabel}
      placeholder={resolvedPlaceholder}
      onChangeText={onChange}
      controlRef={focusBinding}
      theme={theme}
    />
  );
  // A form field draws its own name, as `Select` does; inside a Field or a page row, that owner already names it.
  if (withinField || namedByRow) return control;
  return (
    <HappierField label={resolvedLabel} required={rest.required} disabled={rest.disabled} theme={theme}>
      {control}
    </HappierField>
  );
}

/** A page field that keeps a local draft and saves it on leaving, through the shared draft owner. */
function CommittingFieldTextField(props: Omit<TextFieldProps, 'dictation' | 'labelKey' | 'placeholderKey' | 'focusTarget' | 'presentation'> & Readonly<{
  onCommit: (draft: string) => string | void | Promise<boolean>;
  kind: HappierFieldValueKind;
  fieldColors: NonNullable<HappierTextFieldProps['fieldColors']>;
  controlRef: HappierTextFieldProps['controlRef'];
}>): ReactElement {
  const { value, onChange, onCommit, kind, allowEmpty, trim, error, fieldColors, controlRef, onSubmitEditing, onEscape, ...rest } = props;
  const theme = usePluginTheme();
  const field = useHappierFieldValueDraft({ value, onCommit, onDraftChange: onChange, kind, allowEmpty, trim });
  return (
    <HappierTextField
      {...rest}
      appearance="field"
      fieldColors={fieldColors}
      error={error}
      value={field.draft}
      onChangeText={field.change}
      onBlur={field.commit}
      onSubmitEditing={() => { field.commit(); onSubmitEditing?.(); }}
      onEscape={() => { field.cancel(); return onEscape?.() ?? true; }}
      keyboardType={resolveHappierFieldKeyboardType(kind) ?? rest.keyboardType}
      controlRef={controlRef}
      theme={theme}
    />
  );
}

type ToggleCommonProps = Readonly<{
  size?: ComponentProps<typeof HappierToggle>['size'];
  label: string;
  accessibilityLabel?: string;
  value: boolean;
  disabled?: boolean;
  testID?: string;
}>;

type ToggleLocalProps = ToggleCommonProps & Readonly<{
  onChange: (value: boolean) => void;
}>;

export type ToggleProps = ToggleCommonProps & (
  | Readonly<{ onChange: ToggleLocalProps['onChange']; action?: never }>
  | Readonly<{ action: PluginUiActionBinding<boolean>; onChange?: never }>
);

export function Toggle(props: ToggleProps): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  if (props.action !== undefined) {
    if (host?.renderActionToggle) return <>{host.renderActionToggle(props)}</>;
    const { action, ...local } = props;
    return <ToggleLocal {...local}
      accessibilityLabel={action.accessibilityLabel ?? local.accessibilityLabel}
      disabled onChange={() => undefined} />;
  }
  return <ToggleLocal {...props} />;
}

function ToggleLocal(props: ToggleLocalProps): ReactElement {
  const withinField = useHappierIsWithinField();
  const namedByRow = isHappierFieldNamedByRow(useContext(HappierPageRowFieldLayoutContext));
  const control = <HappierToggle {...props} theme={usePluginTheme()} />;
  // A field or a row names the switch it places; standing alone, the switch says what it is for.
  if (withinField || namedByRow) return control;
  return (
    <Row gap="small" align="center">
      {control}
      <View style={TOGGLE_LABEL_STYLE}><Text variant="label" value={props.label} /></View>
    </Row>
  );
}

const TOGGLE_LABEL_STYLE = Object.freeze({ flexShrink: 1, minWidth: 0 });

export type SelectOption = FormOption;
export type SelectProps = Readonly<{
  label: string;
  options: readonly SelectOption[];
  value?: FormOptionValue | readonly FormOptionValue[];
  multiple?: boolean;
  maxSelections?: number;
  minimumSelections?: number;
  required?: boolean;
  onChange: (value: FormOptionValue | readonly FormOptionValue[]) => void;
  disabled?: boolean;
  /**
   * `inline` (the default) lays every option out as its own control — right
   * for a form where comparing a few described choices is the task. `menu`
   * shows one compact trigger naming the field and its current choice (quiet
   * words with a caret), and opens the options in the shared menu — right for toolbar pickers such as
   * a view, a sort order or a filter facet. `field` is a settings-page row's
   * select: a field box showing the chosen option (or asking for one) that
   * opens the same menu; the row's title names the field, so `label` is only
   * its accessible name. `segmented` is a settings-page row's two-to-four-way
   * choice of short labels on one track; it chooses exactly one value and
   * rejects `multiple`. `chip` is a compact pill showing the choice among a composer's or card's own
   * controls, opening the same menu. Every presentation applies the same selection rules.
   */
  presentation?: 'inline' | 'menu' | 'field' | 'segmented' | 'chip';
  /**
   * Segmented only: fit a narrow toolbar (List | Board on a phone). Each option with an `icon`
   * shows the icon alone and its label becomes its accessible name; an option without an icon
   * keeps its label. The control keeps its height, its radio-group semantics and its keys.
   */
  compact?: boolean;
  /**
   * Segmented only: take the container's whole width, the options sharing it equally (a panel's
   * level choice that leads what follows). Without it the track is as wide as its labels.
   */
  fill?: boolean;
  /** Logical focus target for this Select's trigger or active option. */
  focusTarget?: PluginUiFocusTarget;
  testID?: string;
}>;

export function Select(props: SelectProps): ReactElement {
  const { focusTarget, presentation = 'inline', ...rest } = props;
  const focusBinding = usePluginUiFocusTargetBindingInternal(focusTarget);
  const theme = usePluginTheme();
  const withinField = useHappierIsWithinField();
  const namedByRow = isHappierFieldNamedByRow(useContext(HappierPageRowFieldLayoutContext));
  if (presentation === 'menu') return <SelectMenu {...props} appearance="menu" controlRef={focusBinding} />;
  if (presentation === 'chip') return <SelectMenu {...props} appearance="chip" controlRef={focusBinding} />;
  if (presentation === 'field') {
    const box = <SelectMenu {...props} appearance="field" controlRef={focusBinding} />;
    // The box shows only the choice; inside a Field or a page row that owner names it, otherwise the Select does.
    if (withinField || namedByRow) return box;
    return (
      <HappierField label={props.label} required={props.required} disabled={props.disabled} theme={theme}>
        {box}
      </HappierField>
    );
  }
  if (presentation === 'segmented') return <SelectSegmented {...props} controlRef={focusBinding} />;
  const control = (
    <HappierSelect
      {...rest}
      value={props.value}
      controlRef={focusBinding}
      theme={theme}
      isEqual={isSameActionInputOptionValue}
      keyForOption={(option) => actionInputOptionValueKey(option.value)}
    />
  );
  // Inside a Field the Field draws the name; standalone, the Select must, or
  // its options read as unlabeled tiles.
  if (withinField) return control;
  return (
    <HappierField label={props.label} required={props.required} disabled={props.disabled} theme={theme}>
      {control}
    </HappierField>
  );
}

/** Joins a field name to its current choice on a compact trigger. */
const SELECT_MENU_SEPARATOR = ' · ';

const SELECT_FIELD_PLACEHOLDER_TRANSLATION_KEY = 'happier.plugin-ui.select.choose';
const SELECT_FIELD_COUNT_TRANSLATION_KEY = 'happier.plugin-ui.select.count';

type FormSelectPlanInputs = Readonly<{
  options: SelectProps['options']; value?: SelectProps['value'] | undefined; multiple?: SelectProps['multiple'] | undefined;
  maxSelections?: SelectProps['maxSelections'] | undefined; minimumSelections?: SelectProps['minimumSelections'] | undefined;
  required?: SelectProps['required'] | undefined;
}>;

function planFormSelect(props: FormSelectPlanInputs) {
  return planHappierSelectOptions({
    options: props.options,
    value: props.value,
    ...(props.multiple === undefined ? {} : { multiple: props.multiple }),
    ...(props.maxSelections === undefined ? {} : { maxSelections: props.maxSelections }),
    ...(props.minimumSelections === undefined ? {} : { minimumSelections: props.minimumSelections }),
    ...(props.required === undefined ? {} : { required: props.required }),
    isEqual: isSameActionInputOptionValue,
    keyForOption: (option) => actionInputOptionValueKey(option.value),
  });
}

const NO_SELECT_MENU_ITEMS: readonly MenuItem[] = Object.freeze([]);

type SelectControl = Readonly<{ controlRef: ReturnType<typeof usePluginUiFocusTargetBindingInternal> }>;

function SelectMenu(props: SelectProps & SelectControl & Readonly<{ appearance: 'menu' | 'field' | 'chip' }>): ReactElement {
  const boxed = props.appearance !== 'menu';
  const [open, setOpen] = useState(false);
  const translate = usePluginTranslation();
  // The planner is the one judge of the choice (duplicates, floors, a held unavailable value). Its plan follows its own
  // inputs, so a form re-rendering around a closed Select (a rename beside it) neither replans nor re-describes rows.
  const { options, value, multiple, maxSelections, minimumSelections, required } = props;
  const plan = useMemo(() => planFormSelect({ options, value, multiple, maxSelections, minimumSelections, required }),
    [maxSelections, minimumSelections, multiple, options, required, value]);
  const chosen = useMemo(() => plan.options.filter((entry) => entry.selected), [plan]);
  // One choice is named; several are counted, so the trigger stays compact. A field box stands alone
  // beside its row title, so its count says what it counts; a toolbar menu's trailing number is enough.
  const summary = chosen.length === 0
    ? null
    : chosen.length === 1 ? chosen[0]!.option.label
      : boxed
        ? translate(SELECT_FIELD_COUNT_TRANSLATION_KEY, `${chosen.length} selected`, { count: chosen.length })
        : String(chosen.length);
  const placeholder = translate(SELECT_FIELD_PLACEHOLDER_TRANSLATION_KEY, 'Choose…');
  const trigger = boxed
    ? summary ?? placeholder
    : summary === null ? props.label : `${props.label}${SELECT_MENU_SEPARATOR}${summary}`;
  const accessibilityLabel = chosen.length === 0
    ? props.label
    : `${props.label}: ${chosen.map((entry) => entry.option.label).join(', ')}`;
  const radioGroupId = 'select';
  // The menu's rows exist only while it is open; the closed trigger needs the chosen names alone.
  const items = useMemo<readonly MenuItem[]>(() => !open ? NO_SELECT_MENU_ITEMS : plan.options.map((entry): MenuItem => (multiple
    ? { id: entry.key, label: entry.option.label, kind: 'checkbox', checked: entry.selected, disabled: entry.disabled }
    : { id: entry.key, label: entry.option.label, kind: 'radio', radioGroupId, disabled: entry.disabled })), [multiple, open, plan]);
  const hasChoices = plan.options.length > 0;
  const dropdown = (
    <DropdownTriggerInternal
      triggerControlRef={props.controlRef}
      open={open}
      onOpenChange={setOpen}
      trigger={trigger}
      // A field draws its own box around the control trigger; a toolbar menu is quiet words with a caret, the
      // same form as the toolbar's other pickers (a view, a filter), so a sort order is not a button face.
      {...(boxed
        ? { triggerAppearance: 'control' as const }
        : { triggerAppearance: 'text' as const, triggerDisclosure: true })}
      triggerAccessibilityLabel={accessibilityLabel}
      disabled={props.disabled || !hasChoices}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
      items={items}
      {...(props.multiple || !hasChoices
        ? {}
        : {
            radioGroups: [{
              id: radioGroupId,
              accessibilityLabel: props.label,
              selectedId: chosen[0]?.key ?? null,
            }],
          })}
      onSelect={(id) => {
        const entry = plan.options.find((candidate) => candidate.key === id);
        if (entry === undefined || entry.disabled) return;
        props.onChange(entry.nextValue());
      }}
    />
  );
  const chip = props.appearance === 'chip';
  const chipIcon = chip ? chosen[0]?.option.icon : undefined;
  const fieldTriggerContext = useMemo(
    () => chip ? {
      value: summary, placeholder, menuWidth: 'content' as const, density: 'chip' as const,
      ...(chipIcon === undefined ? {} : { leading: <PluginUiIconGlyph name={chipIcon} size={HAPPIER_SEGMENTED_METRICS.labelSlotPx.default} tone="secondary" /> }),
    } : { value: summary, placeholder, menuWidth: 'anchor' as const },
    [chip, chipIcon, placeholder, summary],
  );
  return boxed
    ? (
      <OverlayFieldTriggerContext.Provider value={fieldTriggerContext}>
        {dropdown}
      </OverlayFieldTriggerContext.Provider>
    )
    : dropdown;
}

/** A segment's leading icon: the label's own slot, in the label's own ink, so an icon never makes a segment taller. */
function segmentLeading(icon: IconName | undefined, selected: boolean): Readonly<{ leading?: ReactElement }> {
  if (icon === undefined) return {};
  return {
    leading: (
      <PluginUiIconGlyph name={icon} size={HAPPIER_SEGMENTED_METRICS.labelSlotPx.default} tone={selected ? 'neutral' : 'secondary'} />
    ),
  };
}

/** A single choice among a few short labels, drawn as a segmented control. */
function SelectSegmented(props: SelectProps & SelectControl): ReactElement {
  if (props.multiple) {
    throw new Error('Select presentation="segmented" chooses exactly one value; use "inline" or "menu" for a multiple Select.');
  }
  const theme = usePluginTheme();
  const palette = useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  const plan = planFormSelect(props);
  // The plan carries the shared option shape; a segment's icon is read back from the author's own option.
  const iconByKey = new Map(props.options.flatMap((option) => (
    option.icon === undefined ? [] : [[actionInputOptionValueKey(option.value), option.icon] as const]
  )));
  const model = resolveHappierSegmentedChoiceRow({
    options: plan.options.map((entry) => ({
      ...entry.option,
      id: entry.key,
      disabled: entry.disabled,
      ...segmentLeading(iconByKey.get(entry.key), entry.selected),
    })),
    value: plan.options.find((entry) => entry.selected)?.key ?? '',
  });
  return (
    <View>
    <HappierSegmentedChoice
      controlRef={props.controlRef}
      accessibilityLabel={props.label}
      segments={model.segments.map((segment, index) => ({
        ...segment,
        key: segment.id,
        testID: plan.options[index]?.option.testID,
      }))}
      onSelect={(index) => {
        const entry = plan.options[index];
        if (entry === undefined || model.segments[index]?.disabled || entry.selected) return;
        props.onChange(entry.nextValue());
      }}
      disabled={props.disabled}
      iconOnly={props.compact === true}
      fill={props.fill === true}
      colors={{
        track: palette.segmentTrack,
        thumb: palette.segmentThumb,
        thumbLift: palette.segmentThumbLift,
        label: theme.colors.secondaryText,
        activeLabel: theme.colors.text,
        focusRing: theme.colors.focus,
      }}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
    />
    {model.detail ? <Text variant="meta" tone="secondary" value={model.detail} /> : null}
    </View>
  );
}

/**
 * A local wall-clock reading: `YYYY-MM-DD` and `HH:mm` where the reader is. Read the instant it names
 * with `parseHappierLocalDateTime`, or `resolveHappierFutureLocalDateTime` when a future instant is required,
 * from `@happier-dev/plugin-ui/components`.
 */
export type LocalDateTimeValue = HappierLocalDateTimeDraft;

export type LocalDateTimeFieldProps = Readonly<{
  /** When supplied, the reading must be after this instant; omitted for historical readings. */
  nowMs?: number;
  value: LocalDateTimeValue;
  onChange: (value: LocalDateTimeValue) => void;
  disabled?: boolean;
  labels: Readonly<{ date: string; time: string; pastInstant: string }>;
  testIDPrefix: string;
}>;

/**
 * One local date and time, typed or picked (a lease's end, an expiry, a reminder). Each field opens the
 * host's own date or time picker where it has one; otherwise the reader types the reading.
 */
export function LocalDateTimeField(props: LocalDateTimeFieldProps): ReactElement {
  const picker = useOptionalPluginUiPresentationHost()?.localDateTimePicker;
  return <HappierLocalDateTimeField {...props} theme={usePluginTheme()} {...(picker ? { picker } : {})} />;
}

export type ValidationMessageProps = Readonly<{ message: string; testID?: string }>;

export function ValidationMessage({ message, testID }: ValidationMessageProps): ReactElement {
  return <HappierValidationMessage message={message} theme={usePluginTheme()} testID={testID} />;
}

export type FormActionsProps = Readonly<{
  children?: ReactNode;
  /** Actions at the cluster's far edge, after the others: the irreversible one (Delete, Leave). */
  trailing?: ReactNode;
  /** One line under the actions: the consequence of the destructive action, or why it was refused. */
  footnote?: string | null;
  /** A key from this plugin's declared translation bundle; `footnote` is its fallback. */
  footnoteKey?: string;
  /** `danger` is a refusal, announced as it appears; `secondary` (default) a static consequence. */
  footnoteTone?: 'secondary' | 'danger';
  footnoteTestID?: string;
  testID?: string;
}>;

/**
 * A row of buttons at the end of a form or page section: Save and Cancel, or the quiet
 * leave-and-destroy actions that close a page, with an optional consequence or refusal line beneath.
 * Pending and submit state stay with the buttons and their caller.
 */
function FormActions({ children, trailing, footnote, footnoteKey, footnoteTone, footnoteTestID, testID }: FormActionsProps): ReactElement {
  const translate = usePluginTranslation();
  return (
    <HappierFormActions
      trailing={trailing}
      footnote={resolveAuthorText(translate, footnote ?? undefined, footnoteKey)}
      footnoteTone={footnoteTone}
      footnoteTestID={footnoteTestID}
      testID={testID}
    >
      {children}
    </HappierFormActions>
  );
}

type FormCommonProps = Readonly<{
  // Custom-entry and several-line confidential hints belong to the host's shared input controls, rather than
  // author Form fields.
  hints: Omit<ActionFormHints, 'fields'> & Readonly<{
    fields: readonly Omit<ActionFormHints['fields'][number], 'allowCustomValue' | 'emptyValue' | 'multiline'>[];
  }>;
  value: Readonly<Record<string, unknown>>;
  onChange: (value: Record<string, unknown>) => void;
  onCancel?: () => unknown;
  /** Author override for the host-localized default Cancel label. */
  cancelLabel?: string;
  issues?: Readonly<Record<string, string | undefined>>;
  disabled?: boolean;
  /** Prevent submission of an incomplete draft while keeping fields and Cancel usable. */
  submitDisabled?: boolean;
  /** `secondary`: a form opened under an action row that already holds the view's one filled action. */
  submitVariant?: 'primary' | 'secondary';
  /** Accessible name of the physical submit control, when different from its visible label. */
  submitAccessibilityLabel?: string;
  busy?: boolean;
  testID?: string;
}>;

type FormLocalProps = FormCommonProps & Readonly<{
  onSubmit: (value: Record<string, unknown>) => unknown;
}>;

export type FormProps = FormCommonProps & (
  | Readonly<{ onSubmit: FormLocalProps['onSubmit']; action?: never }>
  | Readonly<{ action: PluginUiActionBinding<Record<string, unknown>>; onSubmit?: never }>
);

function readActionInputSelectionForPresentation(
  field: Pick<ActionFormHints['fields'][number], 'widget'>,
  value: unknown,
): FormOptionValue | readonly FormOptionValue[] | undefined {
  if (field.widget === 'select') {
    const optionValue = readActionInputOptionValue(value);
    return optionValue;
  }
  if (field.widget !== 'multiselect') return undefined;
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const optionValue = readActionInputOptionValue(item);
    return optionValue === undefined ? [] : [optionValue];
  });
}

function FormRoot(props: FormProps): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  if (props.action !== undefined) {
    if (host?.renderActionForm) return <>{host.renderActionForm(props)}</>;
    const { action, ...local } = props;
    return <FormLocal {...local}
      submitAccessibilityLabel={action.accessibilityLabel ?? local.submitAccessibilityLabel}
      submitDisabled onSubmit={() => undefined} />;
  }
  return <FormLocal {...props} />;
}

function FormLocal(props: FormLocalProps): ReactElement {
  const hints = props.hints;
  const spec = { inputHints: hints };
  // Defaults describe the opening draft. Later author replacements, including
  // clearing the form, stay authoritative rather than being seeded again.
  const [opening, setOpening] = useState<{ source: Readonly<Record<string, unknown>>; value: Record<string, unknown> } | null>(() => ({
    source: props.value,
    value: seedInputByFieldHints(spec, props.value),
  }));
  const useOpening = opening !== null
    && (opening.source === props.value || sameStrictJsonValue(opening.source, props.value, { omitUndefinedObjectMembers: true }));
  if (opening !== null && !useOpening) setOpening(null);
  const value = useOpening ? opening.value : props.value;
  const fields = resolveEffectiveActionInputFields(spec, value);
  const submission = useHappierFormSubmission(props.busy);
  const formDisabled = props.disabled === true || submission.pending;
  const patch = (path: string, next: unknown) => props.onChange(writeHappierActionInputPath(value, path, next));
  const translate = usePluginTranslation();
  const theme = usePluginTheme();
  const submitLabel = hints.submitLabel
    ?? translate(FORM_SUBMIT_TRANSLATION_KEY, 'Submit');
  const cancelLabel = props.cancelLabel
    ?? translate(FORM_CANCEL_TRANSLATION_KEY, 'Cancel');

  return (
    <HappierForm accessibilityLabel={hints.title} testID={props.testID} busy={submission.pending}
      marksOptionalFields={happierFormMarksOptionalFields(fields)}>
      <Stack gap="medium">
      {hints.title ? <Heading value={hints.title} level={2} /> : null}
      {hints.description ? <Text value={hints.description} tone="secondary" /> : null}
      {fields.map((field) => {
        const fieldValue = readHappierActionInputPath(value, field.path);
        return (
          <HappierInputField<FormOptionValue>
            key={field.path}
            field={field}
            value={fieldValue}
            selection={readActionInputSelectionForPresentation(field, fieldValue)}
            options={(field.options ?? []).map((option) => ({
              value: option.value,
              label: option.label,
              ...(option.description === undefined ? {} : { description: option.description }),
              ...(option.disabled === undefined ? {} : { disabled: option.disabled }),
            }))}
            disabled={formDisabled}
            issue={props.issues?.[field.path]}
            isEqual={isSameActionInputOptionValue}
            keyForOption={(option) => actionInputOptionValueKey(option.value)}
            theme={theme}
            onChange={(next) => patch(field.path, next)}
          />
        );
      })}
      <FormActions>
        <Button
          title={submitLabel}
          accessibilityLabel={props.submitAccessibilityLabel}
          {...(props.submitVariant === undefined ? {} : { variant: props.submitVariant })}
          busy={submission.pending}
          disabled={formDisabled || props.submitDisabled === true}
          onPress={() => submission.submit(() => props.onSubmit(
            normalizeActionInputByFieldHints(spec, { ...value }),
          ))}
        />
        {props.onCancel ? <Button title={cancelLabel} variant="secondary" disabled={props.disabled} onPress={props.onCancel} /> : null}
      </FormActions>
      </Stack>
    </HappierForm>
  );
}

export const Form = Object.assign(FormRoot, {
  Field: Field,
  TextField: TextField,
  Toggle: Toggle,
  Select: Select,
  ValidationMessage: ValidationMessage,
  Actions: FormActions,
});
