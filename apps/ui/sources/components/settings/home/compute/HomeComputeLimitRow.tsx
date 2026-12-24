import * as React from 'react';

import { SCHEMA_FIELD_INPUT_STYLE, SchemaFieldRow, SchemaFieldValueSlot } from '@/components/settings/schemaFields/SchemaFieldRow';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/** Blank text is no limit; `undefined` is text that isn't a value. */
export function parseHomeComputeLimit(text: string, kind: 'count' | 'usd'): number | null | undefined {
  const typed = text.trim();
  if (!typed) return null;
  const value = Number(typed.replace(',', '.'));
  const isValid = kind === 'count' ? Number.isSafeInteger(value) && value >= 1 : Number.isFinite(value) && value >= 0;
  return isValid ? value : undefined;
}

/** One optional number of the Home's compute settings, saved when the person leaves the field or presses Enter. */
export const HomeComputeLimitRow = React.memo(function HomeComputeLimitRow(props: Readonly<{
  testID: string;
  title: string;
  hint?: string;
  kind: 'count' | 'usd';
  value: number | undefined;
  disabled: boolean;
  /** Saves the value (null: none) and answers why it was refused, if it was. */
  onCommit: (value: number | null) => Promise<string | null>;
  placeholder?: string;
}>) {
  const saved = props.value === undefined ? '' : String(props.value);
  const [draft, setDraft] = React.useState(saved);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { setDraft(saved); setError(null); }, [saved]);
  // Enter saves, and leaving the field right after must not save the same value again.
  const saving = React.useRef<number | null | undefined>(undefined);
  const commit = async () => {
    const value = parseHomeComputeLimit(draft, props.kind);
    if (value === undefined) {
      return setError(t(props.kind === 'count' ? 'homeGovernance.compute.wholeNumber' : 'homeGovernance.compute.amountInvalid'));
    }
    if (value === (props.value ?? null)) {
      setDraft(saved);
      return setError(null);
    }
    if (saving.current === value) return;
    saving.current = value;
    try { setError(await props.onCommit(value)); } finally { saving.current = undefined; }
  };
  return (
    <SchemaFieldRow
      testID={props.testID}
      title={props.title}
      hint={props.hint}
      layout="adaptive"
      control={
        <SchemaFieldValueSlot kind="number">
          <FieldTextInput
            testID={`${props.testID}.input`}
            accessibilityLabel={props.title}
            accessibilityHint={props.hint}
            value={draft}
            onChangeText={(text) => { setDraft(text); setError(null); }}
            onBlur={() => { void commit(); }}
            onSubmitEditing={() => { void commit(); }}
            placeholder={props.placeholder ?? t('homeGovernance.compute.noLimit')}
            keyboardType={props.kind === 'count' ? 'number-pad' : 'decimal-pad'}
            inputMode={props.kind === 'count' ? 'numeric' : 'decimal'}
            leading={props.kind === 'usd' ? <Text variant="body">{draft ? '$' : ''}</Text> : undefined}
            editable={!props.disabled}
            error={error}
            style={SCHEMA_FIELD_INPUT_STYLE}
          />
        </SchemaFieldValueSlot>
      }
    />
  );
});
