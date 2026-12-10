import { describe, expect, it } from 'vitest';
import { BoardReportSnapshotV1Schema, ReportSnapshotV1Schema } from './reportSnapshotV1.js';

const widget = (boardId: string, instanceId = 'sales') => ({
  kind: 'snapshot',
  ref: { surface: { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId } }, instanceId },
  title: 'Sales',
  preview: { v: 1, asOf: '2026-12-07T10:00:00.000Z', provenance: [{ label: 'acme sales' }],
    document: { version: 1, root: { kind: 'metric', label: 'Revenue',
      data: { kind: 'value', value: 42 }, value: { path: [], type: 'number' } } } },
});

describe('ReportSnapshotV1', () => {
  it('binds every widget snapshot to the one captured Board revision', () => {
    const snapshot = BoardReportSnapshotV1Schema.parse({
      v: 1,
      board: { id: 'revenue', revision: { headerVersion: 4, bodyVersion: 7 } },
      asOf: '2026-12-07T10:00:00.000Z',
      widgets: [widget('revenue'), { kind: 'failure', ref: widget('revenue', 'broken').ref, title: 'Broken', errorCode: 'widget_viewer_binding_unavailable' }],
    });

    expect(snapshot.board.revision).toEqual({ headerVersion: 4, bodyVersion: 7 });
    expect(JSON.stringify(snapshot)).not.toContain('acme.sales');
  });

  it('rejects a widget from another Board rather than producing a mixed revision report', () => {
    expect(ReportSnapshotV1Schema.safeParse({
      v: 1,
      board: { id: 'revenue', revision: { headerVersion: 4, bodyVersion: 7 } },
      asOf: '2026-12-07T10:00:00.000Z',
      widgets: [widget('other-board')],
    }).success).toBe(false);
  });
});
