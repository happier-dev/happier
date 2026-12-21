// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import type { DatabaseCellV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginTranslate } from '@happier-dev/plugin-ui';
import { presentCell } from './cells.js';
import { useGridAnatomy, type GridColumn, type GridRow } from './grid.js';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const translate: PluginTranslate = (_key, fallback) => fallback ?? '';

describe('data grid column widths', () => {
  it('fits a key and reference column to its header and figures, so the lab invoices grid shows its first seven columns whole', async () => {
    // The lab's invoices table (dbBrowse/grid): its first seven columns stand whole in a 1440 window beside the rail.
    const columns: GridColumn[] = [
      {
        name: 'id',
        typeLabel: 'bigint',
        kind: 'number',
        primaryKey: true,
      } as GridColumn,
      { name: 'number', typeLabel: 'text', kind: 'text' },
      {
        name: 'customer_id',
        typeLabel: 'bigint',
        kind: 'number',
        foreignKey: {},
      } as unknown as GridColumn,
      {
        name: 'subscription_id',
        typeLabel: 'bigint',
        kind: 'number',
        foreignKey: {},
      } as unknown as GridColumn,
      { name: 'status', typeLabel: 'invoice_status', kind: 'text' },
      { name: 'amount_cents', typeLabel: 'integer', kind: 'number' },
      { name: 'currency', typeLabel: 'text', kind: 'text' },
      { name: 'due_at', typeLabel: 'timestamptz', kind: 'time' },
    ];
    const rows: GridRow[] = Array.from({ length: 20 }, (_, index) => ({
      rowKey: String(index),
      cells: [
        { type: 'integer', value: String(48212 - index) },
        { type: 'text', value: `INV-2026-0${4812 - index}` },
        { type: 'integer', value: String(3301 + index) },
        { type: 'integer', value: String(2210 + index) },
        { type: 'text', value: index % 3 === 0 ? 'uncollectible' : 'paid' },
        { type: 'integer', value: '124000' },
        { type: 'text', value: 'EUR' },
        { type: 'temporal', nativeType: 'timestamptz', value: '2026-11-30 23:59' },
      ] satisfies DatabaseCellV1[],
    }));
    let anatomy: ReturnType<typeof useGridAnatomy<GridRow>> | undefined;
    function Probe() {
      anatomy = useGridAnatomy(columns, translate, () => null, true, { rows });
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(createElement(Probe)));
      const widths = [
        anatomy!.titleMinWidth!,
        ...anatomy!.fields!.map((field) => field.minWidth),
      ];
      // Reference columns carry the arrow, and only they (lab dbBrowse/grid "customer_id ↗").
      expect(anatomy!.fields!.filter((field) => field.reference).map((field) => field.key)).toEqual(['customer_id', 'subscription_id']);
      // A reference column is no wider than its name needs: "customer_id" over four-digit keys.
      expect(widths[2]).toBeLessThanOrEqual(96);
      // Seven columns and their gaps fit the grid's room in a 1440 window beside the rail (about 800 px), as in the lab.
      const seven = widths.slice(0, 7);
      expect(
        seven.reduce((sum, width) => sum + width, 0) + 12 * (seven.length - 1),
      ).toBeLessThanOrEqual(800);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('names a JSON value by its type on a phone row, and leaves the cell itself whole', async () => {
    // DESIGN-ACCEPT-DBW-1214 round 4 (13): "Rotterdam · delivered · {"dock": 7, "fragile": true}".
    const columns: GridColumn[] = [
      { name: 'id', typeLabel: 'bigint', kind: 'number', primaryKey: true } as GridColumn,
      { name: 'city', typeLabel: 'text', kind: 'text' }, { name: 'extras', typeLabel: 'jsonb', kind: 'json' }, { name: 'status', typeLabel: 'text', kind: 'text' },
    ];
    const json = { type: 'json', value: '{"dock": 7, "fragile": true}' } as const;
    const row: GridRow = { rowKey: '1', cells: [{ type: 'integer', value: '1' }, { type: 'text', value: 'Rotterdam' }, json, { type: 'text', value: 'delivered' }] };
    let anatomy: ReturnType<typeof useGridAnatomy<GridRow>> | undefined;
    function Probe() {
      anatomy = useGridAnatomy(columns, translate, () => null, true, { rows: [row] });
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(createElement(Probe)));
      expect(anatomy!.byline!(row, { fieldColumns: false })).toBe('Rotterdam · JSON · delivered');
      expect(presentCell(json, translate).text).toBe(json.value);
    } finally { await act(async () => root.unmount()); }
  });

  it('widens a column for a longer staged value, so the new value reads whole, and keeps the others', async () => {
    const columns: GridColumn[] = [
      { name: 'id', typeLabel: 'bigint', kind: 'number' },
      { name: 'number', typeLabel: 'text', kind: 'text' },
      { name: 'status', typeLabel: 'text', kind: 'text' },
    ];
    const rows: GridRow[] = [{
      rowKey: '3',
      cells: [
        { type: 'integer', value: '3' },
        { type: 'text', value: 'INV-2026-00003' },
        { type: 'text', value: 'open' },
      ] satisfies DatabaseCellV1[],
    }];
    const read = async (stagedLengths?: readonly number[]) => {
      let anatomy: ReturnType<typeof useGridAnatomy<GridRow>> | undefined;
      function Probe() {
        anatomy = useGridAnatomy(columns, translate, () => null, true, { rows, ...(stagedLengths ? { stagedLengths } : {}) });
        return null;
      }
      const root = createRoot(document.createElement('div'));
      await act(async () => root.render(createElement(Probe)));
      const widths = [anatomy!.titleMinWidth!, ...anatomy!.fields!.map((field) => field.minWidth)];
      await act(async () => root.unmount());
      return widths;
    };
    const loaded = await read();
    const staged = await read([0, 'INV-2026-00003-R2'.length, 0]);
    expect(staged[1]!).toBeGreaterThan(loaded[1]!);
    expect([staged[0], staged[2]]).toEqual([loaded[0], loaded[2]]);
  });
});
