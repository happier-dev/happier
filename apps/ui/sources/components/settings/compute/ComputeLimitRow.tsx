import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SCHEMA_FIELD_INPUT_STYLE, SchemaFieldRow, SchemaFieldStatusLine, SchemaFieldValueSlot } from '@/components/settings/schemaFields/SchemaFieldRow';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { ComputeChangeResult } from './computeOwner';
import { formatComputeHours, formatComputeUsd } from './computePresentation';

/** `count` starts at 1; an amount and hours may also be 0. */
type LimitKind = 'count' | 'usd' | 'hours';

/** Blank text is no limit; `undefined` is text that isn't a value. */
export function parseComputeLimit(text: string, kind: LimitKind): number | null | undefined {
  const typed = text.trim();
  if (!typed) return null;
  const value = Number(typed.replace(',', '.'));
  const isValid = kind === 'count' ? Number.isSafeInteger(value) && value >= 1 : Number.isFinite(value) && value >= 0;
  return isValid ? value : undefined;
}

/** One optional number of the compute settings, saved when the person leaves the field or presses Enter. */
export const ComputeLimitRow = React.memo(function ComputeLimitRow(props: Readonly<{
  testID: string;
  title: string;
  hint?: string;
  kind: LimitKind;
  value: number | undefined;
  disabled: boolean;
  /** Somebody else's to change: what it is, never a field that refuses. */
  readOnly?: boolean;
  /** Saves the value (null: none) and answers what came of it. */
  onCommit: (value: number | null) => Promise<ComputeChangeResult>;
  placeholder?: string;
  /** Whose limit it is, and what else can be done with it: for a limit of one person. */
  leading?: React.ReactNode;
  action?: React.ReactNode;
}>) {
  const saved = props.value ?? null;
  const savedText = saved === null ? '' : String(saved);
  /**
   * What the person typed, and the saved value it was typed over. Null: the field shows what is saved. `isSetAside`:
   * they closed what saving it asked for, or somebody has to approve it; only Enter or typing asks again.
   */
  const [draft, setDraft] = React.useState<Readonly<{ text: string; over: number | null; isSetAside?: true }> | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const text = draft?.text ?? savedText;
  const isSaved = draft !== null && parseComputeLimit(draft.text, props.kind) === saved;
  React.useEffect(() => { if (isSaved) { setDraft(null); setError(null); } }, [saved]);
  // Somebody else saved another value meanwhile: both stay in view, and only the person's own save replaces it.
  const isReplaced = draft !== null && !isSaved && draft.over !== saved;
  const placeholder = props.placeholder ?? t('homeGovernance.compute.noLimit');
  const shown = isReplaced ? t('homeGovernance.compute.changedMeanwhile', { value: savedText || placeholder }) : error;
  // Enter saves, and leaving the field right after must not save the same value again.
  const saving = React.useRef<number | null | undefined>(undefined);
  const commit = async () => {
    if (draft === null) return;
    const value = parseComputeLimit(draft.text, props.kind);
    if (value === undefined) {
      return setError(t(props.kind === 'count' ? 'homeGovernance.compute.wholeNumber'
        : props.kind === 'hours' ? 'homeGovernance.compute.hoursInvalid' : 'homeGovernance.compute.amountInvalid'));
    }
    if (value === saved) {
      setDraft(null);
      return setError(null);
    }
    if (saving.current === value) return;
    saving.current = value;
    try {
      const result = await props.onCommit(value);
      setError(result.kind === 'failed' ? result.failure.body : null);
      // Text typed on meanwhile stands over the value just saved.
      if (result.kind === 'saved') setDraft((current) => current && { ...current, over: value });
      else if (result.kind !== 'failed') setDraft((current) => current === draft ? { ...draft, isSetAside: true } : current);
    } finally { saving.current = undefined; }
  };
  if (props.readOnly) {
    return <Item testID={props.testID} mode="info" title={props.title} showChevron={false} detail={props.value === undefined ? placeholder
      : props.kind === 'usd' ? formatComputeUsd(props.value) : formatComputeHours(props.value)} />;
  }
  const input = (
    <SchemaFieldValueSlot kind="number">
      <FieldTextInput
        testID={`${props.testID}.input`}
        accessibilityLabel={props.title}
        accessibilityHint={shown ?? props.hint}
        value={text}
        onChangeText={(typed) => { setDraft({ text: typed, over: draft ? draft.over : saved }); setError(null); }}
        onBlur={() => { if (!isReplaced && !draft?.isSetAside) void commit(); }}
        onSubmitEditing={() => { void commit(); }}
        placeholder={placeholder}
        keyboardType={props.kind === 'count' ? 'number-pad' : 'decimal-pad'}
        inputMode={props.kind === 'count' ? 'numeric' : 'decimal'}
        leading={props.kind === 'usd' ? <Text variant="body">{text ? '$' : ''}</Text> : undefined}
        editable={!props.disabled}
        invalid={shown !== null}
        style={SCHEMA_FIELD_INPUT_STYLE}
      />
    </SchemaFieldValueSlot>
  );
  return (
    <SchemaFieldRow
      leading={props.leading}
      testID={props.testID}
      title={props.title}
      hint={props.hint}
      hintAccessory={shown ? <SchemaFieldStatusLine testID={`${props.testID}.input.error`} tone="danger">{shown}</SchemaFieldStatusLine> : undefined}
      layout="adaptive"
      control={props.action ? <View style={styles.withAction}>{input}{props.action}</View> : input}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  withAction: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
}));
