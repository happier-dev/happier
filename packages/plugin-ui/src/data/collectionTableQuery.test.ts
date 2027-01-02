import { describe, expect, it, vi } from 'vitest';

import type { PluginCollectionPage, PluginCollectionQuery } from '@happier-dev/plugin-sdk/collections';

import { createPluginCollectionTableQuery } from './collectionTableQuery.js';

type Row = Readonly<{ age: number; label: string }>;

function page(rows: readonly Row[], nextCursor: string | undefined): PluginCollectionPage<Row> {
  return { rows: rows.map((value, index) => ({ rowId: `${value.label}-${index}`, revision: 1, value })), nextCursor, changeCursor: 1 };
}

describe('plugin collection table query', () => {
  it('continues paging in the displayed order after a replacement sort fails', async () => {
    const unavailable = new Error('Read failed');
    const requests: PluginCollectionQuery[] = [];
    const connector = createPluginCollectionTableQuery<Row>({
      fields: [{ key: 'age', collectionIndex: 'by-age' }],
      pageSize: 1,
      initialSort: { field: 'age', direction: 'ascending' },
      query: async (request) => {
        requests.push(request);
        if (request.order === 'desc' && request.cursor === undefined) throw unavailable;
        return request.cursor === undefined
          ? page([{ age: 1, label: 'a' }], 'asc-1')
          : page([{ age: 2, label: 'b' }], undefined);
      },
    });

    await connector.refresh();
    await expect(connector.setSort('age', 'descending')).rejects.toBe(unavailable);
    const failed = connector.getSnapshot();
    await connector.loadMore();
    expect(requests.at(-1)).toEqual({ index: 'by-age', order: 'asc', cursor: 'asc-1', limit: 1 });
    expect(failed).toMatchObject({ sort: { direction: 'ascending' }, status: 'error', hasMore: true });
    expect(connector.getSnapshot().rows.map((row) => row.value.label)).toEqual(['a', 'b']);
  });

  it('maps field indexes and preserves cursor paging in both directions', async () => {
    const requests: PluginCollectionQuery[] = [];
    const connector = createPluginCollectionTableQuery<Row>({
      fields: [{ key: 'age', collectionIndex: 'by-age' }],
      pageSize: 2,
      initialSort: { field: 'age', direction: 'ascending' },
      query: async (request) => {
        requests.push(request);
        if (request.order === 'asc' && request.cursor === undefined) return page([{ age: 1, label: 'a' }, { age: 2, label: 'b' }], 'asc-2');
        if (request.order === 'asc') return page([{ age: 3, label: 'c' }], undefined);
        if (request.cursor === undefined) return page([{ age: 3, label: 'c' }, { age: 2, label: 'b' }], 'desc-2');
        return page([{ age: 1, label: 'a' }], undefined);
      },
    });

    await connector.refresh();
    await connector.loadMore();
    expect(connector.getSnapshot().rows.map((row) => row.value.label)).toEqual(['a', 'b', 'c']);
    expect(requests).toEqual([
      { index: 'by-age', order: 'asc', limit: 2 },
      { index: 'by-age', order: 'asc', cursor: 'asc-2', limit: 2 },
    ]);

    await connector.setSort('age', 'descending');
    await connector.loadMore();
    expect(connector.getSnapshot().rows.map((row) => row.value.label)).toEqual(['c', 'b', 'a']);
    expect(requests.slice(2)).toEqual([
      { index: 'by-age', order: 'desc', limit: 2 },
      { index: 'by-age', order: 'desc', cursor: 'desc-2', limit: 2 },
    ]);
  });

  /** A provider whose answers the test gives, in the order it chooses. */
  function heldTable() {
    const requests: PluginCollectionQuery[] = [];
    const answers: Array<Readonly<{ resolve: (value: PluginCollectionPage<Row>) => void; reject: (cause: unknown) => void }>> = [];
    const connector = createPluginCollectionTableQuery<Row>({
      fields: [{ key: 'age', collectionIndex: 'by-age' }, { key: 'label', collectionIndex: 'by-label' }],
      pageSize: 1,
      initialSort: { field: 'age', direction: 'ascending' },
      query: (request) => {
        requests.push(request);
        return new Promise((resolve, reject) => { answers.push({ resolve, reject }); });
      },
    });
    const answer = async (index: number, value: PluginCollectionPage<Row> | Error) => {
      await vi.waitFor(() => expect(answers.length).toBeGreaterThan(index));
      if (value instanceof Error) answers[index]!.reject(value); else answers[index]!.resolve(value);
    };
    return { connector, requests, answer };
  }

  it('shows the last of two sorts chosen while the table still loads', async () => {
    const { connector, requests, answer } = heldTable();
    const first = connector.refresh();
    const older = connector.setSort('age', 'descending');
    const newer = connector.setSort('label', 'ascending');
    await answer(0, page([{ age: 1, label: 'b' }], undefined));
    await first;
    await answer(1, page([{ age: 2, label: 'a' }], 'age-next'));
    await older;
    await answer(2, page([{ age: 2, label: 'a' }], 'label-next'));
    await newer;
    expect(requests.map(({ index, order }) => `${index} ${order}`)).toEqual(['by-age asc', 'by-age desc', 'by-label asc']);
    expect(connector.getSnapshot()).toMatchObject({ status: 'ready', hasMore: true, sort: { field: 'label', direction: 'ascending' } });
    const more = connector.loadMore();
    await answer(3, page([{ age: 1, label: 'b' }], undefined));
    await more;
    expect(requests.at(-1)).toEqual({ index: 'by-label', order: 'asc', cursor: 'label-next', limit: 1 });
  });

  it('reads the first page again when Refresh is pressed while more rows load', async () => {
    const { connector, requests, answer } = heldTable();
    const first = connector.refresh();
    await answer(0, page([{ age: 1, label: 'old' }], 'next'));
    await first;
    const more = connector.loadMore();
    // A repeated press for the same next page asks once.
    const again = connector.loadMore();
    const refreshed = connector.refresh();
    await answer(1, page([{ age: 2, label: 'old-2' }], undefined));
    await Promise.all([more, again]);
    await answer(2, page([{ age: 1, label: 'fresh' }], 'fresh-next'));
    await refreshed;
    expect(requests.map(({ cursor }) => cursor)).toEqual([undefined, 'next', undefined]);
    expect(connector.getSnapshot()).toMatchObject({ status: 'ready', hasMore: true });
    expect(connector.getSnapshot().rows.map((row) => row.value.label)).toEqual(['fresh']);
  });

  it('gives each request its own answer when the one before it fails', async () => {
    const { connector, answer } = heldTable();
    const offline = new Error('offline');
    const first = connector.refresh();
    const sorted = connector.setSort('label', 'descending');
    const failed = expect(first).rejects.toBe(offline);
    await answer(0, offline);
    await failed;
    await answer(1, page([{ age: 1, label: 'z' }], undefined));
    await sorted;
    expect(connector.getSnapshot()).toMatchObject({ status: 'ready', sort: { field: 'label', direction: 'descending' } });
    // The end is reached: nothing to ask, nothing to report.
    await connector.loadMore();
    expect(connector.getSnapshot().status).toBe('ready');
  });

  it('asks again on Retry after a provider that throws at once', async () => {
    const offline = new Error('offline');
    let calls = 0;
    const connector = createPluginCollectionTableQuery<Row>({
      fields: [{ key: 'age', collectionIndex: 'by-age' }],
      pageSize: 1,
      initialSort: { field: 'age', direction: 'ascending' },
      query: () => {
        calls += 1;
        if (calls === 1) throw offline;
        return Promise.resolve(page([{ age: 1, label: 'a' }], undefined));
      },
    });
    await expect(connector.refresh()).rejects.toBe(offline);
    await connector.refresh();
    expect(calls).toBe(2);
    expect(connector.getSnapshot()).toMatchObject({ status: 'ready' });
  });
});
