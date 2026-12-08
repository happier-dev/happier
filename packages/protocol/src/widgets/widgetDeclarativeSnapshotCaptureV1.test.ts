import { describe, expect, it, vi } from 'vitest';
import { WidgetDefinitionV1Schema } from './widgetDefinitionV1.js';
import { WidgetInstanceV1Schema } from './widgetInstanceV1.js';
import { captureWidgetDeclarativeSnapshotV1 } from './widgetDeclarativeSnapshotCaptureV1.js';

const definition = WidgetDefinitionV1Schema.parse({
  v: 1,
  id: 'sales',
  name: 'Sales',
  sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
  inputs: { fields: [{ path: 'period', title: 'Period', widget: 'text', required: true }] },
  inputSchema: { type: 'object', properties: { period: { type: 'string' } }, required: ['period'], additionalProperties: false },
  provenance: { source: { kind: 'authored' } },
  body: { kind: 'declarative', document: { version: 1, root: { kind: 'stack', children: [{
    kind: 'metric', label: 'Revenue', value: { path: ['total'], type: 'number' },
    data: { kind: 'resource', resource: { pluginId: 'acme.sales', localId: 'summary' }, input: { period: 'week' },
      inputSchema: { type: 'object', properties: { period: { type: 'string' } }, required: ['period'], additionalProperties: false },
      outputSchema: { type: 'object', properties: { total: { type: 'number' }, privateToken: { type: 'string' } },
        required: ['total', 'privateToken'], additionalProperties: false } },
  }] } } },
});

const instance = WidgetInstanceV1Schema.parse({
  v: 1,
  id: 'sales-widget',
  definition: { kind: 'inline', definition },
  bindings: { period: { kind: 'value', value: 'week' } },
});

describe('unattended declarative Widget snapshot capture', () => {
  it('reads each declared Resource once and freezes only the rendered projection', async () => {
    const readResource = vi.fn(async () => ({ kind: 'success' as const, output: { total: 42, privateToken: 'never-copy' } }));

    const captured = await captureWidgetDeclarativeSnapshotV1({
      definition,
      instance,
      surface: { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId: 'revenue' } },
      asOf: '2026-12-07T10:00:00.000Z',
      provenance: [{ label: 'acme sales' }],
      readResource,
    });

    expect(captured).toMatchObject({ kind: 'snapshot', preview: {
      asOf: '2026-12-07T10:00:00.000Z',
      document: { root: { kind: 'stack', children: [{ kind: 'metric', label: 'Revenue',
        data: { kind: 'value', value: 42 }, value: { path: [], type: 'number' } }] } },
    } });
    expect(readResource).toHaveBeenCalledOnce();
    expect(readResource).toHaveBeenCalledWith({ path: 'root.children[0]', ref: {
      surface: { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId: 'revenue' } }, instanceId: 'sales-widget',
    }, resource: { pluginId: 'acme.sales', localId: 'summary' }, input: { period: 'week' } });
    expect(JSON.stringify(captured)).not.toContain('never-copy');
  });

  it('refuses viewer-bound Widgets before a Machine attempts a Resource read', async () => {
    const readResource = vi.fn();
    const captured = await captureWidgetDeclarativeSnapshotV1({
      definition,
      instance: { ...instance, bindings: { period: { kind: 'viewer', purpose: 'sales' } } },
      surface: { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId: 'revenue' } },
      asOf: '2026-12-07T10:00:00.000Z',
      provenance: [],
      readResource,
    });

    expect(captured).toEqual({ kind: 'unavailable', errorCode: 'widget_viewer_binding_unavailable' });
    expect(readResource).not.toHaveBeenCalled();
  });
});
