import type {
    DatabaseColumnV1,
    DatabaseForeignKeyV1,
    DatabaseRowsResultV1,
    DatabaseRelationStructureV1,
} from '@happier-dev/plugin-sdk/database';

const cellKinds = { text: 'text', boolean: 'bool', integer: 'number', decimal: 'number', float: 'number',
    json: 'json', binary: 'bytes', temporal: 'time', unknown: 'text' } as const;

type IndexedStructure = Readonly<{
    columnsByName: ReadonlyMap<string, DatabaseRelationStructureV1['columns'][number]>;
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
    const columnsByName = new Map(structure.columns.map(column => [column.name, column]));
    return { primaryKey, foreignKeysByColumn, columnsByName };
}

function projectColumnWithIndex(column: DatabaseColumnV1, indexed?: IndexedStructure) {
    const match = indexed?.foreignKeysByColumn.get(column.name);
    const structureColumn = indexed?.columnsByName.get(column.name);
    const foreign = match?.foreign;
    const foreignColumn = match?.targetColumn;
    // A query result, a view and a table without a key declare no identifier, so their labels tell.
    const identifierLabel = (indexed === undefined || indexed.primaryKey.size === 0) && column.semanticType === 'integer'
        && (/(?:^|_)(?:id|key)$/i.test(column.name) || /[a-z0-9](?:Id|ID|Key)$/.test(column.name));
    return { name: column.name, typeLabel: column.nativeType, semanticType: column.semanticType, kind: cellKinds[column.semanticType],
        primaryKey: indexed?.primaryKey.has(column.name), generated: structureColumn?.generated, identifierLabel,
        nullable: structureColumn?.allowedValues === undefined ? column.nullable !== false : structureColumn.nullable,
        ...(structureColumn?.allowedValues === undefined ? {} : { allowedValues: structureColumn.allowedValues }),
        ...(foreign && foreignColumn ? { foreignKey: { ...foreign, schema: foreign.target.schema, table: foreign.target.name, column: foreignColumn } } : {}) };
}

export const projectColumn = (column: DatabaseColumnV1) => projectColumnWithIndex(column);

/** Pre-indexes relation keys once so wide-table projection stays O(C + FK + PK). */
export function projectRelationColumns(columns: readonly DatabaseColumnV1[], structure?: DatabaseRelationStructureV1) {
    const indexed = structure ? indexRelationStructure(structure) : undefined;
    return columns.map(column => projectColumnWithIndex(column, indexed));
}

export function projectRelationPage(result: DatabaseRowsResultV1, structure: DatabaseRelationStructureV1) {
    let positionScope: string | undefined;
    return { columns: projectRelationColumns(result.columns, structure),
        rows: result.rows.map((row, index) => ({
            // Without a primary key a position only identifies a row in this result.
            rowKey: row.identity ? JSON.stringify(row.identity.key) : `position:${positionScope ??= globalThis.crypto.randomUUID()}:${index}`,
            cells: row.cells,
            identity: row.identity,
        })),
        completeness: result.completeness };
}
