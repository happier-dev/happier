import type { DatabaseStatementReadSavedQueryInputV1, DatabaseStatementV1, DatabaseValueV1, SavedDatabaseQueryV1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

export {
    SavedDatabaseQueryRefV1Schema, type SavedDatabaseQueryRefV1,
    SavedDatabaseQueryTrustStatusV1Schema, type SavedDatabaseQueryTrustStatusV1,
    SavedDatabaseQueryV1Schema, type SavedDatabaseQueryV1,
    SavedDatabaseQueryReadResultV1Schema, type SavedDatabaseQueryReadResultV1,
    SavedDatabaseQueryStatementOperandV1Schema, type SavedDatabaseQueryStatementOperandV1,
    DatabaseStatementReadSavedQueryInputV1Schema, type DatabaseStatementReadSavedQueryInputV1,
} from '@happier-dev/plugin-sdk/database';

function rangeParameter(defaultValue: DatabaseValueV1 | undefined, instant: number): DatabaseValueV1 | undefined {
    if (defaultValue?.type === 'integer') return { type: 'integer', value: String(instant) };
    if (defaultValue?.type === 'temporal') {
        return { type: 'temporal', nativeType: defaultValue.nativeType, value: new Date(instant).toISOString() };
    }
    return undefined;
}

export function bindSavedDatabaseQueryParametersV1(
    input: Readonly<{
        parameters: readonly (DatabaseValueV1 | undefined)[];
        range?: DatabaseStatementReadSavedQueryInputV1['range'];
    }>,
    value: Pick<SavedDatabaseQueryV1, 'connectionRef' | 'sql' | 'parameters'>,
): Readonly<{ connectionRef: SavedDatabaseQueryV1['connectionRef']; statement: DatabaseStatementV1 }> {
    const { range } = input;
    let bindings: Map<number, DatabaseValueV1> | undefined;
    if (range) {
        bindings = new Map();
        for (const name of ['from', 'to'] as const) {
            const index = value.parameters.findIndex(parameter => parameter.name === name);
            const binding = rangeParameter(value.parameters[index]?.defaultValue, range[name]);
            if (binding === undefined || value.parameters.some((parameter, position) => position !== index && parameter.name === name)) {
                if (range.binding !== 'if-declared') throw new PluginError({ code: 'range_parameters_not_declared' });
                bindings = undefined;
                break;
            }
            bindings.set(index, binding);
        }
    }
    if (!bindings && input.parameters.length > value.parameters.length) {
        throw new PluginError({ code: 'database_saved_query_parameters_unexpected' });
    }
    const parameters = value.parameters.map((definition, index) => {
        const parameter = bindings?.get(index) ?? input.parameters[index] ?? definition.defaultValue;
        if (parameter === undefined) throw new PluginError({ code: 'database_saved_query_parameter_missing' });
        return parameter;
    });
    return { connectionRef: value.connectionRef, statement: { sql: value.sql, parameters } };
}
