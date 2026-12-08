import { describe, expect, it, vi } from 'vitest';
import { WidgetDefinitionV1Schema } from '@happier-dev/protocol/widgets/widgetDefinitionV1';
import { WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { prepareBoardDigest } from './reportBoardDigest';

const definition = WidgetDefinitionV1Schema.parse({
  v: 1, id: 'sales-definition', name: 'Sales', sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
  inputs: { fields: [] }, inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  provenance: { source: { kind: 'authored' } },
  body: { kind: 'declarative', document: { version: 1, root: { kind: 'stack', children: [{
    kind: 'metric', label: 'Revenue', data: { kind: 'resource', resource: { pluginId: 'acme.sales', localId: 'summary' },
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: { type: 'object', properties: { total: { type: 'number' } }, required: ['total'], additionalProperties: false } },
    value: { path: ['total'], type: 'number' },
  }] } } },
});

const board = WorkBoardV1Schema.parse({
  id: 'revenue', name: 'Revenue', source: { picked: [] }, positionsByItemRef: {}, pinnedInSessions: false,
  widgets: [{ kind: 'widget', ref: { surface: { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId: 'revenue' } }, instanceId: 'sales' },
    instance: { v: 1, id: 'sales', definition: { kind: 'inline', definition }, bindings: {} }, size: 'medium' }],
});

describe('prepareBoardDigest', () => {
  it('captures one frozen Board snapshot, persists it once, and builds one canonical notification payload', async () => {
    const persistSnapshot = vi.fn(async () => ({ kind: 'success' as const, artifactId: 'snapshot-artifact' }));
    const renderArtifact = vi.fn(async () => ({ kind: 'success' as const, html: '<p>Revenue</p>', attachments: [{
      cid: 'chart', filename: 'chart.png', mime: 'image/png', bytesBase64: 'AQID',
    }] }));
    const result = await prepareBoardDigest({ boardId: 'revenue', channels: ['email-primary'], asOf: '2026-12-07T10:00:00.000Z',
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
      board: { id: 'revenue', revision: { headerVersion: 4, bodyVersion: 7 } },
      widgets: [expect.objectContaining({ kind: 'snapshot', title: 'Sales', preview: expect.objectContaining({ document: expect.any(Object) }) })],
    }));
    expect(renderArtifact).toHaveBeenCalledWith('snapshot-artifact', expect.objectContaining({
      v: 1, board: { id: 'revenue', revision: { headerVersion: 4, bodyVersion: 7 } },
    }));
  });
});
