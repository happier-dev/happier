import { describe, expect, it, vi } from 'vitest';
import { WidgetDefinitionV1Schema } from '@happier-dev/protocol/widgets/widgetDefinitionV1';
import { WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ReportsBoardDigestInputV1Schema } from '@happier-dev/protocol/reports/reportDigestActionV1';
import type { BoardReportSnapshotV1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { prepareBoardDigest } from './reportBoardDigest';

const periodInputSchema = { type: 'object', properties: { period: { type: 'string' } }, required: ['period'], additionalProperties: false };

const definition = WidgetDefinitionV1Schema.parse({
  v: 1, id: 'sales-definition', name: 'Sales', sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
  inputs: { fields: [{ path: 'period', title: 'Period', widget: 'text', required: true }] }, inputSchema: periodInputSchema,
  provenance: { source: { kind: 'authored' } },
  body: { kind: 'declarative', document: { version: 1, root: { kind: 'stack', children: [{
    kind: 'metric', label: 'Revenue', data: { kind: 'resource', resource: { pluginId: 'acme.sales', localId: 'summary' },
      inputSchema: periodInputSchema,
      outputSchema: { type: 'object', properties: { total: { type: 'number' } }, required: ['total'], additionalProperties: false } },
    value: { path: ['total'], type: 'number' },
  }] } } },
});

const board = WorkBoardV1Schema.parse({
  id: 'revenue', name: 'Revenue', source: { picked: [] }, positionsByItemRef: {}, pinnedInSessions: false,
  widgets: [{ kind: 'widget', ref: { surface: { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId: 'revenue' } }, instanceId: 'sales' },
    instance: { v: 1, id: 'sales', definition: { kind: 'inline', definition }, bindings: { period: { kind: 'value', value: 'week' } } }, size: 'medium' }],
});

describe('prepareBoardDigest', () => {
  it('only reads selected widgets and removes excluded visible fields from the delivered snapshot', async () => {
    const literal = board.widgets![0]!;
    const tableDefinition = WidgetDefinitionV1Schema.parse({ ...definition, body: { kind: 'declarative', document: { version: 1,
      root: { kind: 'table', rows: [], columns: [
        { label: 'Revenue', field: { path: ['total'], type: 'number' } },
        { label: 'Customer', field: { path: ['name'], type: 'string' } },
      ], data: { kind: 'resource', resource: { pluginId: 'acme.sales', localId: 'rows' }, inputSchema: periodInputSchema,
        outputSchema: { type: 'array', items: { type: 'object', required: ['total', 'name'],
          properties: { total: { type: 'number' }, name: { type: 'string' } }, additionalProperties: false } } },
      } } } });
    const table = { ...literal, instance: { ...literal.instance, definition: { kind: 'inline' as const, definition: tableDefinition } } };
    const excludedWidget = { ...literal, ref: { ...literal.ref, instanceId: 'exclude-me' },
      instance: { ...literal.instance, id: 'exclude-me' } };
    const selection = ReportsBoardDigestInputV1Schema.parse({ boardId: 'revenue', widgets: [{ widgetId: 'sales', excludeFields: [['name']] }] });
    const selectedBoard = WorkBoardV1Schema.parse({ ...board, widgets: [table, excludedWidget] });
    const readResource = vi.fn(async () => ({ kind: 'success' as const, output: [{ total: 42, name: 'private-customer-canary' }] }));
    const persistSnapshot = vi.fn(async (_snapshot: BoardReportSnapshotV1) => ({ kind: 'success' as const, artifactId: 'snapshot-artifact' }));
    const renderArtifact = vi.fn(async () => ({ kind: 'success' as const, html: '<p>Revenue</p>', attachments: [] }));
    const request = { ...selection, asOf: '2026-12-07T10:00:00.000Z',
      readBoardAccess: async () => ({ board: selectedBoard, revision: { headerVersion: 4, bodyVersion: 7 } }),
      readWidgetDefinition: async () => null, readResource, persistSnapshot, renderArtifact };
    expect(await prepareBoardDigest(request)).toMatchObject({ kind: 'ready' });
    expect(readResource.mock.calls).toHaveLength(1);
    const frozen = persistSnapshot.mock.calls[0]?.[0];
    expect(frozen).toMatchObject({ widgets: [expect.objectContaining({ kind: 'snapshot', ref: literal.ref })] });
    const body = JSON.stringify(frozen);
    expect(body).toContain('Revenue');
    expect(body).toContain('42');
    expect(body).not.toContain('Customer');
    expect(body).not.toContain('private-customer-canary');
    expect(renderArtifact).toHaveBeenCalledWith('snapshot-artifact', frozen);
    expect(await prepareBoardDigest({ ...request, widgets: [{ widgetId: 'unknown' }] }))
      .toEqual({ kind: 'failure', errorCode: 'report_widget_unavailable' });
    expect(persistSnapshot).toHaveBeenCalledOnce();
    expect(await prepareBoardDigest({ ...request, widgets: [{ widgetId: 'sales', excludeFields: [['renamed']] }] }))
      .toMatchObject({ kind: 'ready' });
    expect(persistSnapshot.mock.calls[1]?.[0]).toMatchObject({ widgets: [
      { kind: 'failure', errorCode: 'widget_report_field_unavailable' },
    ] });
    expect(readResource).toHaveBeenCalledOnce();
  });

  it('keeps sending the other chosen widgets after one is removed from the Board', async () => {
    const persistSnapshot = vi.fn(async (_snapshot: BoardReportSnapshotV1) => ({ kind: 'success' as const, artifactId: 'snapshot-artifact' }));
    const saved = ReportsBoardDigestInputV1Schema.parse({ boardId: 'revenue', widgets: [{ widgetId: 'sales' }, { widgetId: 'removed-since' }] });
    expect(await prepareBoardDigest({ ...saved, asOf: '2026-12-07T10:00:00.000Z',
      readBoardAccess: async () => ({ board, revision: { headerVersion: 4, bodyVersion: 8 } }),
      readWidgetDefinition: async () => null, persistSnapshot,
      readResource: async () => ({ kind: 'success' as const, output: { total: 42 } }),
      renderArtifact: async () => ({ kind: 'success' as const, html: '<p>Revenue</p>', attachments: [] }) })).toMatchObject({ kind: 'ready', unavailableWidgets: 1 });
    expect(persistSnapshot.mock.calls[0]?.[0].widgets).toEqual([
      expect.objectContaining({ kind: 'snapshot', ref: board.widgets![0]!.ref, title: 'Sales' }),
      { kind: 'failure', ref: { ...board.widgets![0]!.ref, instanceId: 'removed-since' }, title: 'Widget', errorCode: 'report_widget_unavailable' },
    ]);
  });

  it('captures an installed analytics view from its declared document Resource', async () => {
    const installed = WorkBoardV1Schema.parse({ ...board, widgets: [{ kind: 'widget', ref: board.widgets![0]!.ref,
      instance: { v: 1, id: 'sales', definition: { kind: 'installed', surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'saved-view' } },
        bindings: { artifactId: { kind: 'value', value: 'saved-query' } } }, size: 'medium' }] });
    const persistSnapshot = vi.fn(async () => ({ kind: 'success' as const, artifactId: 'snapshot-artifact' }));
    const readResource = vi.fn(async () => ({ kind: 'success' as const, output: { version: 1, root: {
      kind: 'metric', label: 'Revenue', data: { kind: 'value', value: 42 }, value: { path: [], type: 'number' },
    } } }));
    const result = await prepareBoardDigest({ boardId: 'revenue', asOf: '2026-12-07T10:00:00.000Z',
      readBoardAccess: async () => ({ board: installed, revision: { headerVersion: 4, bodyVersion: 7 } }),
      readWidgetDefinition: async () => null,
      readInstalledWidget: async () => ({ title: 'Analytics view', availability: 'available',
        inputs: { fields: [{ path: 'artifactId', title: 'Saved view', widget: 'text', required: true }] },
        inputSchema: { type: 'object', additionalProperties: false, required: ['artifactId'], properties: { artifactId: { type: 'string', minLength: 1 } } },
        documentSource: { kind: 'resource', resourceId: 'view-document' } }),
      readResource, persistSnapshot,
      renderArtifact: async () => ({ kind: 'success', html: '<p>Revenue</p>', attachments: [] }),
    });
    expect(result.kind).toBe('ready');
    expect(readResource).toHaveBeenCalledWith(expect.objectContaining({ path: 'document',
      resource: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'view-document' }, input: { artifactId: 'saved-query' } }));
    expect(persistSnapshot).toHaveBeenCalledWith(expect.objectContaining({ widgets: [expect.objectContaining({
      kind: 'snapshot', title: 'Analytics view', preview: expect.any(Object),
    })] }));
  });

  it('captures one frozen Board snapshot, persists it once, and builds one canonical notification payload', async () => {
    const persistSnapshot = vi.fn(async () => ({ kind: 'success' as const, artifactId: 'snapshot-artifact' }));
    const renderArtifact = vi.fn(async () => ({ kind: 'success' as const, html: '<p>Revenue</p>', attachments: [{
      cid: 'chart', filename: 'chart.png', mime: 'image/png', bytesBase64: 'AQID',
    }] }));
    const result = await prepareBoardDigest({ boardId: 'revenue', channels: ['email-primary'], message: ' ', asOf: '2026-12-07T10:00:00.000Z',
      readBoardAccess: async () => ({ board, revision: { headerVersion: 4, bodyVersion: 7 } }),
      readWidgetDefinition: async () => null,
      readResource: async () => ({ kind: 'success', output: { total: 42 } }),
      persistSnapshot, renderArtifact,
    });

    expect(result).toEqual({ kind: 'ready', artifactId: 'snapshot-artifact', notification: {
      title: 'Revenue digest', message: 'Revenue digest is ready.', html: '<p>Revenue</p>', channels: ['email-primary'],
      attachments: [{ cid: 'chart', filename: 'chart.png', mime: 'image/png', bytesBase64: 'AQID' }],
    } });
    expect(persistSnapshot).toHaveBeenCalledOnce();
    expect(persistSnapshot).toHaveBeenCalledWith(expect.objectContaining({
      board: { id: 'revenue', name: 'Revenue', revision: { headerVersion: 4, bodyVersion: 7 } },
      widgets: [expect.objectContaining({ kind: 'snapshot', title: 'Sales', preview: expect.objectContaining({ document: expect.any(Object) }) })],
    }));
    expect(renderArtifact).toHaveBeenCalledWith('snapshot-artifact', expect.objectContaining({
      v: 1, board: { id: 'revenue', name: 'Revenue', revision: { headerVersion: 4, bodyVersion: 7 } },
    }));
  });

  it('only refuses the widget that follows a viewer-bound Board slot', async () => {
    const literal = board.widgets![0]!;
    const pinned = { ...literal,
      ref: { ...literal.ref, instanceId: 'period-follower' },
      instance: { ...literal.instance, id: 'period-follower', bindings: { period: { kind: 'context', slot: 'period' } } },
    };
    const follower = { ...literal,
      ref: { ...literal.ref, instanceId: 'connection-follower' },
      instance: { ...literal.instance, id: 'connection-follower', definition: { kind: 'inline', definition: {
        ...definition,
        inputs: { fields: [{ path: 'connection', title: 'Connection', widget: 'select', connectedAccountOptions: true }] },
        inputSchema: { type: 'object', properties: { connection: { type: 'string' } }, required: ['connection'] },
      } }, bindings: { connection: { kind: 'context', slot: 'warehouse' } } },
    };
    const mixed = WorkBoardV1Schema.parse({ ...board, widgets: [literal, pinned, follower],
      context: { warehouse: { kind: 'viewer', purpose: 'read' }, period: { kind: 'value', value: 'month' },
        currency: { kind: 'value', value: 'USD' } },
    });
    let contextScans = 0;
    const accessedSlots = new Set<PropertyKey>();
    const context = new Proxy(mixed.context!, {
      ownKeys(target) {
        contextScans += 1;
        return Reflect.ownKeys(target);
      },
      get(target, key, receiver) {
        accessedSlots.add(key);
        return Reflect.get(target, key, receiver);
      },
    });
    const persistSnapshot = vi.fn(async () => ({ kind: 'success' as const, artifactId: 'snapshot-artifact' }));
    const readResource = vi.fn(async () => ({ kind: 'success' as const, output: { total: 42 } }));
    const result = await prepareBoardDigest({ boardId: 'revenue', asOf: '2026-12-07T10:00:00.000Z',
      readBoardAccess: async () => ({ board: { ...mixed, context }, revision: { headerVersion: 4, bodyVersion: 7 } }),
      readWidgetDefinition: async () => null,
      readResource, persistSnapshot,
      renderArtifact: async () => ({ kind: 'success', html: '<p>Revenue</p>', attachments: [] }),
    });

    expect(result.kind).toBe('ready');
    expect.soft(persistSnapshot).toHaveBeenCalledWith(expect.objectContaining({ widgets: [
      expect.objectContaining({ kind: 'snapshot', ref: literal.ref }),
      expect.objectContaining({ kind: 'snapshot', ref: pinned.ref }),
      expect.objectContaining({ kind: 'failure', ref: follower.ref, errorCode: 'widget_viewer_binding_unavailable' }),
    ] }));
    expect.soft(contextScans).toBe(0);
    expect.soft(accessedSlots).toEqual(new Set(['period', 'warehouse']));
    expect(readResource).toHaveBeenCalledTimes(2);
    expect(readResource).toHaveBeenCalledWith(expect.objectContaining({ ref: literal.ref, input: { period: 'week' } }));
    expect(readResource).toHaveBeenCalledWith(expect.objectContaining({ ref: pinned.ref, input: { period: 'month' } }));
  });
});
