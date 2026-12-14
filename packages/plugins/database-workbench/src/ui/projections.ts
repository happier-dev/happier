import type {
    DatabaseColumnV1,
    DatabaseForeignKeyV1,
    DatabaseRowsResultV1,
    DatabaseRelationStructureV1,
} from '@happier-dev/plugin-sdk/database';

const cellKinds = { text: 'text', boolean: 'bool', integer: 'number', decimal: 'number', float: 'number',
    json: 'json', binary: 'bytes', temporal: 'time', unknown: 'text' } as const;

type IndexedStructure = Readonly<{
    enumColumns: ReadonlyMap<string, DatabaseRelationStructureV1['columns'][number]>;
    primaryKey: ReadonlySet<string>;
    foreignKeysByColumn: ReadonlyMap<string, Readonly<{ foreign: DatabaseForeignKeyV1; targetColumn: string }>>;
}>;

function indexRelationStructure(structure: DatabaseRelationStructureV1): IndexedStructure {
    const primaryKey = new Set(structure.primaryKey);
    const foreignKeysByColumn = new Map<string, Readonly<{ foreign: DatabaseForeignKeyV1; targetColumn: string }>>();
    for (const foreign of structure.foreignKeys) {
        const columns = foreign.columns;
        const targetColumns = foreign.targetColumns;
        for (let index = 0; index < columns.length; index += 1) {
            const columnName = columns[index]!;
            const targetColumn = targetColumns[index];
            // Match Array.prototype.find semantics: first foreign key declaring this column wins.
            if (targetColumn !== undefined && !foreignKeysByColumn.has(columnName)) {
                foreignKeysByColumn.set(columnName, { foreign, targetColumn });
            }
        }
    }
    const enumColumns = new Map(structure.columns.filter(column => column.allowedValues !== undefined).map(column => [column.name, column]));
    return { primaryKey, foreignKeysByColumn, enumColumns };
}

function projectColumnWithIndex(column: DatabaseColumnV1, indexed?: IndexedStructure) {
    const match = indexed?.foreignKeysByColumn.get(column.name);
    const enumColumn = indexed?.enumColumns.get(column.name);
    const foreign = match?.foreign;
    const foreignColumn = match?.targetColumn;
    // Arbitrary SELECTs expose labels, while Browse already has the relation's actual constraints.
    const identifierLabel = indexed === undefined && column.semanticType === 'integer'
        && (/(?:^|_)(?:id|key)$/i.test(column.name) || /[a-z0-9](?:Id|ID|Key)$/.test(column.name));
    return { name: column.name, typeLabel: column.nativeType, semanticType: column.semanticType, kind: cellKinds[column.semanticType],
        primaryKey: indexed?.primaryKey.has(column.name), identifierLabel, nullable: enumColumn?.nullable ?? (column.nullable !== false),
        ...(enumColumn?.allowedValues === undefined ? {} : { allowedValues: enumColumn.allowedValues }),
        ...(foreign && foreignColumn ? { foreignKey: { ...foreign, schema: foreign.target.schema, table: foreign.target.name, column: foreignColumn } } : {}) };
}

export function projectColumn(column: DatabaseColumnV1, structure?: DatabaseRelationStructureV1) {
    if (!structure) return projectColumnWithIndex(column);
    const foreign = structure.foreignKeys.find(key => key.columns.includes(column.name));
    const foreignColumn = foreign?.targetColumns[foreign.columns.indexOf(column.name)];
    return { name: column.name, typeLabel: column.nativeType, semanticType: column.semanticType, kind: cellKinds[column.semanticType],
        primaryKey: structure.primaryKey.includes(column.name), identifierLabel: false, nullable: column.nullable !== false,
        ...(foreign && foreignColumn ? { foreignKey: { ...foreign, schema: foreign.target.schema, table: foreign.target.name, column: foreignColumn } } : {}) };
}

/** Pre-indexes relation keys once so wide-table projection stays O(C + FK + PK). */
export function projectRelationColumns(columns: readonly DatabaseColumnV1[], structure?: DatabaseRelationStructureV1) {
    const indexed = structure ? indexRelationStructure(structure) : undefined;
    return columns.map(column => projectColumnWithIndex(column, indexed));
}

export function projectRelationPage(result: DatabaseRowsResultV1, structure: DatabaseRelationStructureV1) {
    return { columns: projectRelationColumns(result.columns, structure),
        rows: result.rows.map((row, index) => ({ rowKey: row.identity ? JSON.stringify(row.identity.key) : `position:${index}`, cells: row.cells, identity: row.identity })),
        completeness: result.completeness };
}
