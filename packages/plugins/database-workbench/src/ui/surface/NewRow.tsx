import * as React from 'react';
import type { DatabaseColumnV1, DatabaseEditV1, DatabaseRelationV1 } from '@happier-dev/plugin-sdk/database';
import { Button, Field, Row, Select, SheetMenu, Stack, Text, TextField, usePluginTranslation } from '@happier-dev/plugin-ui';
import { parameterInput, readColumnValue } from '../consoleParameters.js';
import { useWorkbenchInstance } from '../hooks.js';

type Insert = Extract<DatabaseEditV1, { kind: 'insert' }>;
type FieldMode = 'default' | 'value' | 'null';
type Field = Readonly<{ mode: FieldMode; text: string }>;
const EMPTY_FIELD: Field = { mode: 'default', text: '' };

/** The values the fields stage, and the columns whose text does not read as their type. */
function readNewRow(columns: readonly DatabaseColumnV1[], fields: ReadonlyMap<string, Field>) {
  const values: Insert['values'] = [];
  const invalid = new Set<string>();
  for (const column of columns.filter(candidate => !candidate.generated)) {
    const field = fields.get(column.name);
    if (!field || field.mode === 'default') continue;
    const cell = field.mode === 'null' ? { type: 'null' as const } : readColumnValue(column, field.text);
    if (cell) values.push({ column: column.name, value: { kind: 'value', cell } });
    else invalid.add(column.name);
  }
  return { values, invalid };
}

/** The fields as they were staged; a column the row leaves out keeps its default. */
function stagedFields(values: Insert['values']): ReadonlyMap<string, Field> {
  return new Map(values.map(({ column, value }): [string, Field] => [column,
    value.kind === 'default' ? EMPTY_FIELD
      : value.cell.type === 'null' ? { mode: 'null', text: '' }
      : { mode: 'value', text: parameterInput(value.cell).text }]));
}

function NewRowFields(props: Readonly<{
  columns: readonly DatabaseColumnV1[];
  /** The anchored surface names itself; the phone sheet's own title band names it there. */
  heading: string | null;
  fields: ReadonlyMap<string, Field>;
  invalid: ReadonlySet<string>;
  onField: (name: string, field: Field) => void;
  onStage: () => void;
}>) {
  const translate = usePluginTranslation();
  const { fields, invalid } = props;
  const setField = props.onField;
  const stage = props.onStage;
  const writable = props.columns.filter(column => !column.generated);

  const modes = [
    { value: 'default' as const, label: translate('plugins.database.row.default', 'Default') },
    { value: 'value' as const, label: translate('plugins.database.row.value', 'Value') },
  ];
  const nullableModes = [...modes, { value: 'null' as const, label: translate('plugins.database.row.null', 'SQL NULL') }];

  return (
    <Stack gap="small">
      {props.heading === null ? null : <Text variant="heading" value={props.heading} />}
      {writable.map(column => {
        const field = fields.get(column.name) ?? EMPTY_FIELD;
        const options = column.nullable ? nullableModes : modes;
        return (
          // The column names its field and its type says what it takes (TRACKING 1360); the value and its mode share the row.
          <Field key={column.name} label={column.name}
            // Said, never enforced: a trigger may still fill a column that has no default of its own.
            description={column.nullable === false && column.defaultExpression == null
              ? translate('plugins.database.row.required', '{type}, required', { type: column.nativeType }) : column.nativeType}
            {...(invalid.has(column.name) ? { issue: translate(
              'plugins.database.row.invalidValue', 'Enter a valid {type} value', { type: column.nativeType },
            ) } : {})}>
            <Row gap="small" align="center">
              {/* The value takes the line and its mode stands at the end, at every width. */}
              <Stack grow>{column.allowedValues ? <Select
                presentation="field"
                label={column.name}
                options={column.allowedValues.map(value => ({ value, label: value || translate('plugins.database.cell.empty', 'empty') }))}
                value={field.mode === 'value' ? field.text : undefined}
                disabled={field.mode === 'null'}
                onChange={value => { if (typeof value === 'string') setField(column.name, { mode: 'value', text: value }); }}
              /> : <TextField
                presentation="field"
                label={column.name}
                value={field.mode === 'value' ? field.text : ''}
                {...(column.semanticType === 'binary' ? { placeholder: translate('plugins.database.row.base64', 'Base64') } : {})}
                disabled={field.mode === 'null'}
                autoCorrect={false}
                autoCapitalize="none"
                onChange={text => setField(column.name, { mode: 'value', text })}
                onSubmitEditing={stage}
              />}</Stack>
              <Select
                label={translate('plugins.database.row.valueMode', '{column} value mode', { column: column.name })}
                presentation="field"
                options={options}
                value={field.mode}
                onChange={mode => {
                  const selected = options.find(option => option.value === mode);
                  if (selected) setField(column.name, { mode: selected.value, text: field.text });
                }}
              />
            </Row>
          </Field>
        );
      })}
    </Stack>
  );
}

const EMPTY_FIELDS: ReadonlyMap<string, Field> = new Map();

export function NewRow(props: Readonly<{
  columns: readonly DatabaseColumnV1[];
  targetKey: string;
  relation: DatabaseRelationV1;
  /** Opened from elsewhere (a phone's navigation actions), its own trigger hidden (lab dbBrowse/gridp). */
  control?: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void; triggerHidden: boolean }>;
  /** A new row that is already staged: it opens with its own values and replaces itself. */
  staged?: Readonly<{ rowKey: string; values: Insert['values'] }>;
}>) {
  const translate = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const [ownOpen, setOwnOpen] = React.useState(false);
  const open = props.control?.open ?? ownOpen;
  const setOpen = props.control?.onOpenChange ?? setOwnOpen;
  const { staged } = props;
  const initialFields = React.useMemo(() => staged ? stagedFields(staged.values) : EMPTY_FIELDS, [staged]);
  const [editedFields, setFields] = React.useState<ReadonlyMap<string, Field> | null>(null);
  const fields = editedFields ?? initialFields;
  const controlId = React.useId();
  const nextRow = React.useRef(0);
  const label = translate('plugins.database.row.new', 'New row');
  const row = open ? readNewRow(props.columns, fields) : null;
  const stage = () => {
    if (!row || row.invalid.size > 0) return;
    const proposal = {
      targetKey: props.targetKey,
      relation: props.relation,
      rowKey: staged?.rowKey ?? `insert:${controlId}:${nextRow.current++}`,
      label,
      change: { kind: 'insert' as const, values: row.values },
    };
    // Taking the staged row back first also retires the refusal that answered its old values.
    if (staged) instance.takeBackChanges(proposal, [staged.rowKey]);
    instance.drafts.stage(instance.draftKey(proposal), proposal);
    setFields(null);
    setOpen(false);
  };
  // Stage row is the sheet's footer: the phone sheet pins it under the fields however many columns there are, and the
  // anchored surface ends with it (design review D11). The sheet keeps its own title band and close (N3).
  const footer = row && <Button size="small" title={staged
    ? translate('plugins.database.row.update', 'Update row') : translate('plugins.database.row.stage', 'Stage row')}
    disabled={row.invalid.size > 0} onPress={stage} />;
  return (
    // A row starts from its staged values, or empty, each time it is offered, however the sheet was opened.
    <SheetMenu open={open} onOpenChange={next => { if (!next) setFields(null); setOpen(next); }}
      trigger={staged ? translate('plugins.database.row.edit', 'Edit') : label}
      triggerAccessibilityLabel={staged ? translate('plugins.database.row.editRow', 'Edit {row}', { row: label }) : label}
      triggerHidden={props.control?.triggerHidden === true}
      triggerAppearance="control" triggerSize="small" placement="auto" sheet={{ title: label, footer }}
      content={({ sheet }) => row && <NewRowFields columns={props.columns}
        heading={sheet ? null : label} fields={fields} invalid={row.invalid}
        onField={(name, field) => setFields(current => new Map(current ?? initialFields).set(name, field))} onStage={stage} />} />
  );
}
