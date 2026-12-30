import { readDatabaseValueDraft, type DatabaseColumnV1, type DatabaseValueDraft, type DatabaseValueV1 } from '@happier-dev/plugin-sdk/database';

export { readDatabaseValueDraft as readConsoleParameter, toDatabaseValueDraft as parameterInput,
    type DatabaseValueDraft as ConsoleParameterInput } from '@happier-dev/plugin-sdk/database';

export type ConsoleParameterInputs = readonly (DatabaseValueDraft | undefined)[];

/** The value typed text gives a column, or undefined when it does not read as the column's type. */
export function readColumnValue(column: Pick<DatabaseColumnV1, 'nativeType' | 'semanticType' | 'allowedValues'>, text: string): DatabaseValueV1 | undefined {
    if (column.allowedValues !== undefined && !column.allowedValues.includes(text)) return undefined;
    return readDatabaseValueDraft({ type: column.semanticType === 'unknown' ? 'text' : column.semanticType, text, nativeType: column.nativeType });
}
