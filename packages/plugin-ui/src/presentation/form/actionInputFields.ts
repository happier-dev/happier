import { readInputPath, writeInputPath, type InputFieldHint } from '@happier-dev/plugin-sdk/actions/input-hints';
import { filterHappierFieldDraft } from './fieldValueDraft.js';

type InputRecord = Readonly<Record<string, unknown>>;

/**
 * Presentation-only projection of the canonical Action field descriptor.
 *
 * The adapter in `components/Form.tsx` accepts the SDK's full descriptor and
 * passes it through structurally. Keeping this narrow contract here preserves
 * the dependency direction: presentation never imports host/SDK transport.
 */
export type HappierActionInputField = Pick<InputFieldHint, 'widget'>
  & Partial<Pick<InputFieldHint, 'multiline' | 'unit' | 'listSeparator' | 'inputType' | 'options' | 'optionsSourceId' | 'connectedAccountOptions' | 'allowCustomValue'>>
  & Readonly<{
    /** The number an emptied number field stores, and the words the empty field reads as while it holds it. */
    emptyValue?: Readonly<{ value: number; label: string }>;
  }>;

export function readHappierActionInputPath(input: InputRecord, path: string): unknown {
  return readInputPath(input, path);
}

export function writeHappierActionInputPath(input: InputRecord, path: string, value: unknown): Record<string, unknown> {
  return writeInputPath(input, path, value);
}

/** Patch shape consumed by the existing core Action editor. */
export function patchHappierActionInputPath(input: InputRecord, path: string, value: unknown): Record<string, unknown> {
  const top = path.split('.').map((segment) => segment.trim()).filter(Boolean)[0];
  if (!top) return {};
  return { [top]: writeHappierActionInputPath(input, path, value)[top] };
}

export type HappierActionFieldPresentation<OptionValue = unknown> =
  | Readonly<{ kind: 'toggle'; value: boolean }>
  | Readonly<{ kind: 'structured'; widget: 'date_range' | 'database_values'; value: unknown }>
  | Readonly<{
      kind: 'select';
      value: OptionValue | readonly OptionValue[] | undefined;
      multiple: boolean;
    }>
  | Readonly<{
      kind: 'text';
      value: string;
      secure: boolean;
      multiline: boolean;
      keyboardType: 'default' | 'url' | 'numeric';
      unitLabel?: string;
      /** The words of a held `emptyValue`. */
      emptyLabel?: string;
      parseText(text: string): unknown;
    }>;

/** The most choices a fixed single choice shows as one segmented control. */
export const HAPPIER_SEGMENTED_CHOICES_MAX = 4;
/**
 * The most steps a short ordinal scale (Low · Medium · High · XHigh · Max · Ultra, Codex's six) shows as one
 * segmented row: more than the general cap, because ordered steps read as one scale (owner rulings 2026-11-04
 * and 2026-11-05). A row too narrow for them still falls back to the field select, by measure.
 */
const HAPPIER_SEGMENTED_ORDINAL_CHOICES_MAX = 6;
/**
 * The longest label a segment carries ("API equivalent"): longer ones would squeeze four segments past
 * a row's control column, so the choice stays a list ("long labels: bordered field select").
 */
export const HAPPIER_SEGMENTED_LABEL_MAX_CHARS = 14;

/**
 * How a fixed choice is drawn, decided once for every typed form (Action fields, Workflow inputs,
 * widget setup, plugin Forms): two to four short choices that need no explanation are one segmented
 * control; more, long or explained ones and several values are the one compact choice field
 * (`'list'`: a field box naming the reading that opens its rows; DESIGN.md control table, lab
 * `dashboards` IN "Plain inputs"). `ordinal` marks the choices as steps of one ordered scale (thinking
 * effort), which stays segmented up to five short steps.
 */
export function resolveHappierChoiceControl(
  presentation: HappierActionFieldPresentation,
  options: readonly Readonly<{ label: string; description?: string }>[],
  scale?: Readonly<{ ordinal?: boolean }>,
): 'segmented' | 'list' | null {
  if (presentation.kind !== 'select') return null;
  return !presentation.multiple
    && options.length >= 2
    && options.length <= (scale?.ordinal === true ? HAPPIER_SEGMENTED_ORDINAL_CHOICES_MAX : HAPPIER_SEGMENTED_CHOICES_MAX)
    && options.every((option) => option.description === undefined && option.label.length <= HAPPIER_SEGMENTED_LABEL_MAX_CHARS)
    ? 'segmented'
    : 'list';
}

function readTextList(value: unknown): readonly string[] {
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === 'string')) return [];
  return value.map((item) => item.trim()).filter(Boolean);
}

function parseNumericDraft(widget: 'number' | 'integer', text: string): number | string | undefined {
  // A whole number keeps digits (and one leading minus) only, as every typed-in-place number field does.
  const trimmed = widget === 'integer' ? filterHappierFieldDraft('integer', text.trim(), true) : text.trim();
  if (trimmed === '') return undefined;
  const complete = widget === 'integer'
    ? /^[+-]?\d+$/.test(trimmed)
    : /^[+-]?(?:\d+|\d+\.\d+|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed);
  if (!complete) return widget === 'integer' ? trimmed : text;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : text;
}

export const HAPPIER_BYTES_PER_GIB = 1024 ** 3;

/** Display units for stored integers; the field converts exactly once in each direction. */
const scaledIntegerUnits = {
  bytes: { unitLabel: 'GiB', scale: HAPPIER_BYTES_PER_GIB, pattern: /^\d+(\.\d+)?$/ },
  milliseconds: { unitLabel: 'h', scale: 60 * 60 * 1000, pattern: /^(?:\d+|\d+\.\d+|\.\d+)(?:[eE][+-]?\d+)?$/ },
} satisfies Record<NonNullable<HappierActionInputField['unit']>, { unitLabel: string; scale: number; pattern: RegExp }>;

function displayScalarDraft(field: HappierActionInputField, value: unknown, scale: number): string {
  // Numeric parsing keeps incomplete edits as text so the person can finish typing.
  if (typeof value === 'string') return value;
  if ((field.widget !== 'number' && field.widget !== 'integer') || typeof value !== 'number' || !Number.isFinite(value)) return '';
  return String(value / scale);
}

function parseScaledIntegerDraft(text: string, unit: { scale: number; pattern: RegExp }): number | string | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  if (!unit.pattern.test(trimmed)) return text;
  // Fractional display values land on the nearest integer in the stored unit.
  const stored = Math.round(Number(trimmed) * unit.scale);
  return Number.isSafeInteger(stored) ? stored : text;
}

/**
 * One widget/display/text-parser decision shared by public Form and core Actions.
 *
 * Selection values are already normalized by the calling Action-form adapter.
 * Presentation deliberately does not parse SDK/host option contracts.
 */
export function resolveHappierActionFieldPresentation<OptionValue = unknown>(
  field: HappierActionInputField,
  value: unknown,
  selection?: OptionValue | readonly OptionValue[],
): HappierActionFieldPresentation<OptionValue> {
  if (field.widget === 'boolean') return { kind: 'toggle', value: value === true };
  if (field.widget === 'date_range' || field.widget === 'database_values') return { kind: 'structured', widget: field.widget, value };
  if (field.widget === 'select') {
    return {
      kind: 'select',
      value: selection,
      multiple: false,
    };
  }
  if (field.widget === 'multiselect') {
    return {
      kind: 'select',
      value: Array.isArray(selection) ? selection : [],
      multiple: true,
    };
  }

  const isJson = field.widget === 'json';
  const isList = field.widget === 'text_list';
  const newlineList = isList && field.listSeparator === 'newline';
  const unit = field.widget === 'integer' && field.unit ? scaledIntegerUnits[field.unit] : undefined;
  const display = isJson
    ? value === undefined || Array.isArray(value) && value.length === 0
      ? ''
      : (() => { try { return JSON.stringify(value, null, 2); } catch { return ''; } })()
    : isList
      ? readTextList(value).join(newlineList ? '\n' : ', ')
      : displayScalarDraft(field, value, unit?.scale ?? 1);

  const emptyLabel = field.emptyValue !== undefined && value === field.emptyValue.value ? field.emptyValue.label : undefined;

  return {
    kind: 'text',
    value: emptyLabel === undefined ? display : '',
    ...(emptyLabel === undefined ? {} : { emptyLabel }),
    secure: field.widget === 'secret',
    // A secret declared multiline (a pasted document) keeps its custody; only the box changes.
    multiline: field.widget === 'textarea' || isJson || newlineList || field.multiline === true,
    ...(unit ? { unitLabel: unit.unitLabel } : {}),
    keyboardType: field.widget === 'url'
      ? 'url'
      : field.widget === 'number' || field.widget === 'integer'
        ? 'numeric'
        : 'default',
    parseText(text: string): unknown {
      if (field.emptyValue !== undefined && text.trim() === '') return field.emptyValue.value;
      if (unit) return parseScaledIntegerDraft(text, unit);
      if (field.widget === 'number' || field.widget === 'integer') {
        return parseNumericDraft(field.widget, text);
      }
      if (isList) {
        return text.split(newlineList ? '\n' : ',').map((item) => item.trim()).filter(Boolean);
      }
      if (isJson) {
        if (text.trim() === '' && Array.isArray(value)) return [];
        try { return JSON.parse(text); } catch { return text; }
      }
      return text;
    },
  };
}
