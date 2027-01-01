import * as React from 'react';
import {
  ContentInset,
  Menu,
  Row,
  Stack,
  Text,
  TextField,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  readConsoleParameter,
  type ConsoleParameterInput,
  type ConsoleParameterInputs,
} from '../consoleParameters.js';
import type { ConsoleParameterSlot, ConsoleStatementPlace } from '../consoleSelection.js';

const TYPES: readonly ConsoleParameterInput['type'][] = [
  'text',
  'integer',
  'decimal',
  'boolean',
  'null',
];

/** Wide enough for a value, and beside the name it belongs to rather than at the pane's far edge. */
const VALUE_FIELD = { width: 220, maxWidth: '100%' } as const;
const STATEMENT_BEGINNING = { flex: 1, minWidth: 0 } as const;

/** What the value fields are for, said once above them. */
export function ConsoleParametersLead(props: Readonly<{ value?: string }>) {
  const translate = usePluginTranslation();
  return (
    <Text
      variant="meta"
      tone="secondary"
      value={props.value ?? translate(
        'plugins.database.console.parametersLead',
        'Parameters · sent separately from the statement, never pasted into it',
      )}
    />
  );
}

/**
 * Console parameters (D27 #8, D41): one typed field per placeholder the statement holds, in its native bind order,
 * sent separately from the SQL so a query reruns with new values without editing it. The slots come from the
 * dialect lexer; the person picks each type, text by default, and nothing is
 * inferred. Values stay index-ordered by bind (`$3` is the third value), so a numbered gap keeps its place.
 */
export function ConsoleParameters(
  props: Readonly<{
    slots: readonly ConsoleParameterSlot[];
    inputs: ConsoleParameterInputs;
    onChange: (inputs: ConsoleParameterInputs) => void;
    lead?: string;
    /** One of several statements with values: its line and beginning head its fields; the lead stands once above them all. */
    statement?: ConsoleStatementPlace | undefined;
    /** A field after the slot's value (Save query names the parameter there). */
    renderNameField?: (slot: ConsoleParameterSlot) => React.ReactNode;
  }>,
) {
  const translate = usePluginTranslation();
  const typeOptions = React.useMemo(
    () =>
      TYPES.map((type) => ({
        value: type,
        label: type === 'null' ? 'NULL' : type,
      })),
    [],
  );
  if (props.slots.length === 0) return null;
  const line = props.statement === undefined ? undefined
    : translate('plugins.database.console.parametersLine', 'Line {line}', { line: String(props.statement.line) });
  // Tabbing from field to field, two statements' `$1` are told apart by their line too.
  const named = (label: string) => line === undefined ? label : `${label} · ${line}`;
  const inputAt = (slot: ConsoleParameterSlot) => props.inputs[slot.index - 1] ?? slot.defaultInput;
  const replace = (slot: ConsoleParameterSlot, next: ConsoleParameterInput) => {
    const inputs = props.inputs.slice();
    inputs[slot.index - 1] = next;
    props.onChange(inputs);
  };
  // The block's lead says what these are for (lab p7AddNow/params "Parameters · sent separately…"); then one wrapping
  // line of compact fields, each named by its placeholder, its type a quiet word before its value.
  return (
    // On the text edge of the title and the run bar, not on the framed editor's outer edge.
    <ContentInset><Stack gap="xsmall">
      {props.statement === undefined ? <ConsoleParametersLead value={props.lead} /> : (
        <Row gap="small" align="center">
          <Text variant="meta" tone="secondary" value={line} />
          <Stack style={STATEMENT_BEGINNING}><Text variant="code" numberOfLines={1} value={props.statement.beginning} /></Stack>
        </Row>
      )}
      {/* With a name the row can wrap on a phone, so more room keeps one parameter's lines together. */}
      <Stack gap={props.renderNameField ? 'medium' : 'small'}>
        {props.slots.map((slot) => {
          const input = inputAt(slot);
          const invalid =
            input.type !== 'null' &&
            input.text !== '' &&
            readConsoleParameter(input) === undefined;
          const type = (
            <Row gap="xsmall" align="center">
              <Text variant="code" tone="secondary" value={slot.placeholder} />
              <SlotType
                label={named(translate('plugins.database.console.parameterType', 'Type of {placeholder}', { placeholder: slot.placeholder }))}
                type={input.type}
                options={typeOptions}
                onChange={(type) => replace(slot, { ...input, type })}
              />
            </Row>
          );
          return (
            <Stack key={slot.index} gap="xsmall">
              {input.type === 'null' && !props.renderNameField ? type : (
                <Row gap="small" align="center" wrap>
                  {type}
                  {input.type === 'null' ? null : <Stack style={VALUE_FIELD}><TextField
                    presentation="field"
                    label={named(translate('plugins.database.console.parameterValue', 'Value of {placeholder}', {
                      placeholder: slot.placeholder,
                    }))}
                    placeholder={translate('plugins.database.console.parameterPlaceholder', 'Value')}
                    value={input.text}
                    onChange={(text) => replace(slot, { ...input, text })}
                    autoCorrect={false}
                    autoCapitalize="none"
                  /></Stack>}
                  {props.renderNameField?.(slot)}
                </Row>
              )}
              {invalid ? (
                <Text
                  variant="meta"
                  tone="danger"
                  value={translate('plugins.database.console.parameterInvalid', 'Not a valid {type}', { type: input.type })}
                />
              ) : null}
            </Stack>
          );
        })}
      </Stack>
    </Stack></ContentInset>
  );
}

/**
 * A slot's type: quiet words with a caret ("text ⌄") qualifying the value beside it, opening the shared menu of
 * types, rather than a field box that outweighs the value it qualifies.
 */
function SlotType(
  props: Readonly<{
    label: string;
    type: ConsoleParameterInput['type'];
    options: readonly Readonly<{ value: ConsoleParameterInput['type']; label: string }>[];
    onChange: (type: ConsoleParameterInput['type']) => void;
  }>,
) {
  const { label } = props;
  const [open, setOpen] = React.useState(false);
  const current = props.options.find((option) => option.value === props.type)?.label ?? props.type;
  return (
    <Menu
      open={open}
      onOpenChange={setOpen}
      trigger={current}
      triggerAccessibilityLabel={`${label}: ${current}`}
      triggerAppearance="text"
      triggerSize="small"
      triggerDisclosure
      groups={[{
        id: 'types',
        accessibilityLabel: label,
        items: props.options.map((option) => ({ id: option.value, kind: 'radio' as const, radioGroupId: 'type', label: option.label })),
      }]}
      radioGroups={[{ id: 'type', accessibilityLabel: label, selectedId: props.type }]}
      onSelect={(id) => {
        const type = TYPES.find((candidate) => candidate === id);
        if (type) props.onChange(type);
        setOpen(false);
      }}
    />
  );
}
