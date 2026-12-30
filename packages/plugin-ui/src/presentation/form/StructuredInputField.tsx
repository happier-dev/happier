import { useState } from 'react';
import { View } from 'react-native';
import {
  DatabaseValueV1Schema, readDatabaseValueDraft, toDatabaseValueDraft, type DatabaseValueDraft,
} from '@happier-dev/plugin-sdk/database/value-draft';
import { useOptionalHappierUiLocalization } from '../../environment/context.js';
import { HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE } from '../../environment/interactiveTarget.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { useOptionalPluginUiPresentationHost } from '../../presentationHost/context.js';
import type { HappierFocusable } from '../portableTypes.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { happierFocusRingStyle } from '../interaction/focusVisible.js';
import { HappierText } from '../text/Text.js';
import { useHappierTypeRoleStyle } from '../text/typeRole.js';
import { HappierChoiceField } from './ChoiceField.js';
import { HappierField, HappierFieldRow, HappierTextField, HappierToggle } from './Fields.js';
import { HappierLocalDateTimeField, type HappierLocalDateTimePickerHost } from './LocalDateTimeField.js';
import {
  parseHappierLocalDateTime, toHappierLocalDateTimeDraft, type HappierLocalDateTimeDraft,
} from './localDateTimeValue.js';

type FieldProps = Readonly<{
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
  controlRef?: (value: HappierFocusable | null) => void;
  testID: string;
  theme: HappierUiTheme;
}>;

function readLocalDateTimeDraft(value: unknown): HappierLocalDateTimeDraft {
  if (typeof value === 'number' && Number.isFinite(new Date(value).getTime())) {
    return toHappierLocalDateTimeDraft(new Date(value));
  }
  const draft = record(value);
  return { date: typeof draft.date === 'string' ? draft.date : '', time: typeof draft.time === 'string' ? draft.time : '' };
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
}

function FieldOperation(props: Readonly<{
  label: string; accessibilityLabel?: string; testID: string; onPress: () => void;
  controlRef?: FieldProps['controlRef']; disabled: boolean; theme: HappierUiTheme;
}>) {
  const textStyle = useHappierTypeRoleStyle('meta', props.theme);
  return <HappierPressable accessibilityRole="button" accessibilityLabel={props.accessibilityLabel ?? props.label}
    hitTarget={HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE}
    style={({ focused }) => ({ alignSelf: 'flex-start', ...happierFocusRingStyle({ visible: focused, color: props.theme.colors.focus }) })}
    testID={props.testID} disabled={props.disabled}
    controlRef={props.controlRef} onPress={props.onPress}>
    <HappierText style={{ ...textStyle, color: props.theme.colors.text }}>{props.label}</HappierText>
  </HappierPressable>;
}

function readDateRangeEndpoint(previous: HappierLocalDateTimeDraft, value: HappierLocalDateTimeDraft) {
  // Default a date selection. A subsequent time edit can still clear the time and keep the draft.
  if (value.date && value.time === '' && previous.time === '') {
    return parseHappierLocalDateTime({ ...value, time: '00:00' }) ?? value;
  }
  return parseHappierLocalDateTime(value) ?? value;
}

/** Local date/time edits emit the existing epoch-millisecond pair. Incomplete readings stay in the draft. */
export function HappierDateRangeField(props: FieldProps & Readonly<{ localDateTimePicker?: HappierLocalDateTimePickerHost }>) {
  const localization = useOptionalHappierUiLocalization();
  const host = useOptionalPluginUiPresentationHost();
  const picker = props.localDateTimePicker ?? host?.localDateTimePicker;
  const label = (key: string, fallback: string) => localization?.translate(`happier.plugin-ui.date-range.${key}`, fallback) ?? fallback;
  const draft = record(props.value);
  const from = readLocalDateTimeDraft(draft.from);
  const to = readLocalDateTimeDraft(draft.to);
  return <View style={{ gap: props.theme.spacing.small }}>
    <HappierLocalDateTimeField
      picker={picker} dateEntry="picker"
      labels={{ date: label('start-date', 'Start date'), time: label('start-time', 'Start time'), pastInstant: '' }}
      onChange={value => props.onChange({ ...draft, from: readDateRangeEndpoint(from, value) })}
      value={from} controlRef={props.controlRef} disabled={props.disabled}
      testIDPrefix={`${props.testID}-from`} theme={props.theme} />
    <HappierLocalDateTimeField
      picker={picker} dateEntry="picker"
      labels={{ date: label('end-date', 'End date'), time: label('end-time', 'End time'), pastInstant: '' }}
      onChange={value => props.onChange({ ...draft, to: readDateRangeEndpoint(to, value) })}
      value={to} disabled={props.disabled} testIDPrefix={`${props.testID}-to`} theme={props.theme} />
    {props.value !== undefined ? <FieldOperation label={label('clear', 'Clear period')} testID={`${props.testID}-reset`}
      onPress={() => props.onChange(undefined)} disabled={props.disabled} theme={props.theme} /> : null}
  </View>;
}

const databaseValueLabels = {
  text: 'Text', integer: 'Integer', decimal: 'Decimal', float: 'Floating point', boolean: 'Boolean',
  json: 'JSON value', binary: 'Binary (base64)', temporal: 'Date or time', null: 'NULL',
} satisfies Record<DatabaseValueDraft['type'], string>;
const defaultDatabaseDraft = { type: 'text', text: '' } as const;
function isDatabaseValueType(value: string): value is DatabaseValueDraft['type'] {
  return Object.hasOwn(databaseValueLabels, value);
}

function readParameterDraft(value: unknown): DatabaseValueDraft {
  const draft = record(value);
  if (typeof draft.type === 'string' && isDatabaseValueType(draft.type) && typeof draft.text === 'string') {
    return { type: draft.type, text: draft.text, ...(typeof draft.nativeType === 'string' ? { nativeType: draft.nativeType } : {}) };
  }
  const parsed = DatabaseValueV1Schema.safeParse(value);
  return parsed.success ? toDatabaseValueDraft(parsed.data) : defaultDatabaseDraft;
}

/** The list binds positional SQL values without coercing exact numbers or losing an incomplete edit. */
export function HappierDatabaseValuesField(props: FieldProps) {
  const localization = useOptionalHappierUiLocalization();
  const label = (key: string, fallback: string, values?: Record<string, string | number>) =>
    localization?.translate(`happier.plugin-ui.database-values.${key}`, fallback, values) ?? fallback;
  const drafts = Array.isArray(props.value) ? props.value.map(readParameterDraft) : [];
  const [floatEdit, setFloatEdit] = useState<Readonly<{ index: number; text: string; projectedText: string }> | null>(null);
  const write = (values: readonly DatabaseValueDraft[], editedFloatIndex?: number) => {
    let edit: typeof floatEdit = null;
    const binding = values.map((value, index) => {
      const parsed = readDatabaseValueDraft(value);
      if (index === editedFloatIndex && parsed?.type === 'float') {
        const projectedText = String(parsed.value);
        if (value.text !== projectedText) edit = { index, text: value.text, projectedText };
      }
      return parsed ?? value;
    });
    setFloatEdit(edit);
    props.onChange(binding);
  };
  const typeOptions = Object.entries(databaseValueLabels).map(([value, name]) => ({ value, label: label(`type.${value}`, name) }));
  return <View style={{ gap: props.theme.spacing.small }}>
    {drafts.map((draft, index) => {
      const position = index + 1;
      const testID = `${props.testID}-${position}`;
      const typeLabel = label('type', `Parameter ${position} type`, { position });
      const valueLabel = label('value', `Parameter ${position} value`, { position });
      const change = (next: DatabaseValueDraft, editedFloatIndex?: number) =>
        write(drafts.map((current, at) => at === index ? next : current), editedFloatIndex);
      // The binding stays numeric. Use the spelling from the active edit only while it describes that binding.
      const text = draft.type === 'float' && floatEdit?.index === index && floatEdit.projectedText === draft.text
        ? floatEdit.text : draft.text;
      const value = draft.type === 'boolean'
        ? <HappierToggle label={valueLabel} value={draft.text === 'true'} disabled={props.disabled}
          onChange={next => change({ ...draft, text: String(next) })}
          theme={props.theme} testID={`${testID}-value`} />
        : <HappierTextField label={valueLabel} value={text} disabled={props.disabled}
          autoCorrect={false} autoCapitalize="none"
          onChangeText={text => change({ ...draft, text }, draft.type === 'float' ? index : undefined)}
          onBlur={() => setFloatEdit(null)}
          theme={props.theme} testID={`${testID}-value`} />;
      return <View key={position} style={{ gap: props.theme.spacing.xsmall }}>
        <HappierFieldRow stack="narrow">
          <HappierField label={typeLabel} theme={props.theme}>
            <HappierChoiceField label={typeLabel} options={typeOptions} value={draft.type} disabled={props.disabled}
              controlRef={index === 0 ? props.controlRef : undefined} onChange={type => {
                if (typeof type === 'string' && isDatabaseValueType(type)) change({ type, text: type === 'boolean' ? 'false' : '' });
              }} theme={props.theme} testID={`${testID}-type`} />
          </HappierField>
          {draft.type !== 'null' ? <HappierField label={valueLabel} theme={props.theme}>{value}</HappierField> : null}
        </HappierFieldRow>
        {draft.type === 'temporal' ? <HappierField label={label('native-type', 'Database type')} theme={props.theme}>
          <HappierTextField label={label('native-type', 'Database type')} value={draft.nativeType ?? ''} disabled={props.disabled}
            autoCorrect={false} autoCapitalize="none" onChangeText={nativeType => change({ ...draft, nativeType })} theme={props.theme} />
        </HappierField> : null}
        <FieldOperation label={label('remove', 'Remove')} accessibilityLabel={label('remove-position', `Remove parameter ${position}`, { position })}
          testID={`${testID}-remove`} onPress={() => write(drafts.filter((_draft, at) => at !== index))}
          disabled={props.disabled} theme={props.theme} />
      </View>;
    })}
    <FieldOperation label={label('add', 'Add parameter')} testID={`${props.testID}-add`}
      controlRef={drafts.length === 0 ? props.controlRef : undefined}
      onPress={() => write([...drafts, defaultDatabaseDraft])} disabled={props.disabled} theme={props.theme} />
    {props.value !== undefined ? <FieldOperation label={label('clear', 'Clear parameters')} testID={`${props.testID}-reset`}
      onPress={() => { setFloatEdit(null); props.onChange(undefined); }} disabled={props.disabled} theme={props.theme} /> : null}
  </View>;
}
