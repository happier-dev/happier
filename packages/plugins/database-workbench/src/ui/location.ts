import type {
    DatabaseRelationV1,
    DatabaseCellV1,
    DatabaseForeignKeyV1,
    DatabaseIncomingForeignKeyV1,
    DatabaseFilterV1,
    DatabaseNamedCellV1,
} from '@happier-dev/plugin-sdk/database';
import type { WorkbenchLocation } from './models.js';

export function sameRelation(left?: DatabaseRelationV1, right?: DatabaseRelationV1): boolean {
    return left === right || left !== undefined && right !== undefined
        && left.database === right.database && left.schema === right.schema && left.name === right.name;
}

export function sameWorkbenchRowQuery(left: WorkbenchLocation, right: WorkbenchLocation): boolean {
    return left.targetKey === right.targetKey && sameRelation(left.relation, right.relation)
        && left.conditions === right.conditions && left.sort === right.sort && left.columns === right.columns;
}

export function mergeWorkbenchLocation(previous: WorkbenchLocation, intent: Partial<WorkbenchLocation>): WorkbenchLocation {
    // The order, filter, projection and way back belong to one table; another table starts with its own.
    const { conditions, ...held } = previous;
    const next: WorkbenchLocation = intent.relation === undefined || sameRelation(intent.relation, previous.relation)
        ? { ...previous, ...intent } : { ...held, sort: [], columns: [], fkTrail: [], ...intent };
    return !intent.page && !sameWorkbenchRowQuery(next, previous)
        ? { ...next, page: { rows: previous.page.rows, offset: 0 } } : next;
}

export type ForeignKeyNavigation = Readonly<{ status: 'ready'; location: WorkbenchLocation }>
    | Readonly<{ status: 'unavailable'; reason: 'null_key' | 'missing_key' | 'partial_key' }>;

/** All parts of the declared constraint are bound; NULL has no referenced row. */
export function foreignKeyNavigation(location: WorkbenchLocation, foreignKey: DatabaseForeignKeyV1,
    columns: readonly string[], cells: readonly DatabaseCellV1[]): ForeignKeyNavigation {
    return navigateByKey(location, foreignKey.target, foreignKey.columns, foreignKey.targetColumns, columns, cells);
}

export function incomingForeignKeyNavigation(location: WorkbenchLocation, reference: DatabaseIncomingForeignKeyV1,
    columns: readonly string[], cells: readonly DatabaseCellV1[]): ForeignKeyNavigation {
    return navigateByKey(location, reference.source, reference.targetColumns, reference.sourceColumns, columns, cells);
}

export function keyEqualityFilter(key: readonly DatabaseNamedCellV1[]): DatabaseFilterV1 {
    const filters = key.map(({ column, value }): DatabaseFilterV1 => ({ kind: 'comparison', column, operator: 'eq', value }));
    return filters.length === 1 ? filters[0]! : { kind: 'and', filters };
}

function navigateByKey(location: WorkbenchLocation, destination: DatabaseRelationV1, currentKey: readonly string[],
    destinationKey: readonly string[], columns: readonly string[], cells: readonly DatabaseCellV1[]): ForeignKeyNavigation {
    const key: DatabaseNamedCellV1[] = [];
    for (const [index, column] of currentKey.entries()) {
        const value = cells[columns.indexOf(column)];
        if (!value) return { status: 'unavailable', reason: 'missing_key' };
        if (value.type === 'null') return { status: 'unavailable', reason: 'null_key' };
        if (value.type === 'partial') return { status: 'unavailable', reason: 'partial_key' };
        key.push({ column: destinationKey[index]!, value });
    }
    const { fkTrail, relation, ...source } = location;
    return { status: 'ready', location: { ...location, relation: destination, mode: 'data', columns: [], sort: [],
        conditions: keyEqualityFilter(key), page: { rows: location.page.rows, offset: 0 },
        fkTrail: relation ? [...fkTrail, { ...source, relation }] : fkTrail } };
}
export function foreignKeyBack(location: WorkbenchLocation): WorkbenchLocation | undefined {
    const previous = location.fkTrail.at(-1);
    if (!previous) return undefined;
    return { ...location, ...previous, conditions: previous.conditions, fkTrail: location.fkTrail.slice(0, -1) };
}
