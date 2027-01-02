import type {
  PluginCollectionPage,
  PluginCollectionQuery,
  PluginCollectionRow,
} from '@happier-dev/plugin-sdk/collections';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { CollectionField } from '../components/Collection.js';

export type PluginUiCollectionTableField<Item = unknown> = Pick<CollectionField<Item>, 'key' | 'collectionIndex'>;

export type PluginUiCollectionTableSort = Readonly<{
  field: string;
  direction: 'ascending' | 'descending';
}>;

export type PluginUiCollectionTableQuerySnapshot<
  TValue extends Readonly<Record<string, JsonValue>>,
> = Readonly<{
  rows: readonly PluginCollectionRow<TValue>[];
  hasMore: boolean;
  status: 'idle' | 'loading' | 'ready' | 'error';
  sort: PluginUiCollectionTableSort;
  error?: unknown;
}>;

export type PluginUiCollectionTableQuery<
  TValue extends Readonly<Record<string, JsonValue>>,
> = Readonly<{
  getSnapshot(): PluginUiCollectionTableQuerySnapshot<TValue>;
  refresh(): Promise<void>;
  loadMore(): Promise<void>;
  setSort(field: string, direction: PluginUiCollectionTableSort['direction']): Promise<void>;
}>;

type Input<TValue extends Readonly<Record<string, JsonValue>>> = Readonly<{
  fields: readonly PluginUiCollectionTableField[];
  pageSize: number;
  initialSort: PluginUiCollectionTableSort;
  query: (request: PluginCollectionQuery) => Promise<PluginCollectionPage<TValue>>;
}>;

/** Page one again or the next page; `sort` only when the caller chose one, otherwise the one shown at its turn. */
type Operation = Readonly<{ reset: boolean; sort?: PluginUiCollectionTableSort }>;

function toWireOrder(direction: PluginUiCollectionTableSort['direction']): 'asc' | 'desc' {
  return direction === 'ascending' ? 'asc' : 'desc';
}

export function createPluginCollectionTableQuery<
  TValue extends Readonly<Record<string, JsonValue>>,
>(input: Input<TValue>): PluginUiCollectionTableQuery<TValue> {
  const indexByField = new Map(
    input.fields
      .filter((field): field is PluginUiCollectionTableField & { collectionIndex: string } => field.collectionIndex !== undefined)
      .map((field) => [field.key, field.collectionIndex]),
  );
  let sort = input.initialSort;
  let rows: readonly PluginCollectionRow<TValue>[] = [];
  let nextCursor: string | undefined;
  let status: PluginUiCollectionTableQuerySnapshot<TValue>['status'] = 'idle';
  let error: unknown;
  let last: Readonly<{ operation: Operation; settled: Promise<void> }> | undefined;

  const indexFor = (field: string): string => {
    const index = indexByField.get(field);
    if (index === undefined) throw new Error(`Collection field "${field}" has no declared index.`);
    return index;
  };

  const run = async (operation: Operation): Promise<void> => {
    // Read at the operation's turn: the one before it may have changed the sort or the cursor.
    const requestedSort = operation.sort ?? sort;
    const cursor = operation.reset ? undefined : nextCursor;
    if (!operation.reset && cursor === undefined) return;
    status = 'loading';
    error = undefined;
    try {
      const request: PluginCollectionQuery = {
        index: indexFor(requestedSort.field),
        order: toWireOrder(requestedSort.direction),
        ...(cursor === undefined ? {} : { cursor }),
        limit: input.pageSize,
      };
      const page = await input.query(request);
      rows = operation.reset ? page.rows : [...rows, ...page.rows];
      nextCursor = page.nextCursor;
      sort = requestedSort;
      status = 'ready';
    } catch (caught: unknown) {
      error = caught;
      status = 'error';
      throw caught;
    }
  };

  // Each request starts after the one before it has settled, in the order asked. Only a repeat of the last one joins it.
  const request = (operation: Operation): Promise<void> => {
    const before = last;
    if (before !== undefined && before.operation.reset === operation.reset
      && before.operation.sort?.field === operation.sort?.field
      && before.operation.sort?.direction === operation.sort?.direction) return before.settled;
    const settled = (before === undefined
      ? run(operation)
      : before.settled.catch(() => undefined).then(() => run(operation))
    ).finally(() => {
      if (last === entry) last = undefined;
    });
    const entry = { operation, settled };
    last = entry;
    return settled;
  };

  return {
    getSnapshot: () => ({
      rows,
      hasMore: nextCursor !== undefined,
      status,
      sort,
      ...(error === undefined ? {} : { error }),
    }),
    refresh: () => request({ reset: true }),
    loadMore: () => request({ reset: false }),
    setSort: async (field, direction) => {
      indexFor(field);
      await request({ reset: true, sort: { field, direction } });
    },
  };
}
