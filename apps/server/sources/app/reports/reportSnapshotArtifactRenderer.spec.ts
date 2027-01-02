import { decodeBase64 } from 'privacy-kit';
import { expect, it } from 'vitest';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { projectWidgetSnapshotPreviewV1 } from '@happier-dev/protocol/widgets/widgetSnapshotV1';
import { renderReportSnapshotArtifact } from './reportSnapshotArtifactRenderer';

const preview = projectWidgetSnapshotPreviewV1({
  document: { version: 1, root: { kind: 'stack', children: [{
    kind: 'metric', label: 'Revenue', data: { kind: 'value', value: 7 }, value: { path: [], type: 'number' },
  }, {
    kind: 'chart', label: 'Daily revenue', style: 'line', data: { kind: 'value', value: [{ day: 'Mon', total: 7 }] },
    rows: [], x: { path: ['day'], type: 'string' }, y: { path: ['total'], type: 'number' },
  }] } },
  frozenByPath: new Map(),
  asOf: '2026-12-07T10:00:00.000Z',
  provenance: [{ label: 'Machine' }],
});

if (!preview) throw new Error('Expected report fixture snapshot');

it('renders exactly one plain Artifact snapshot and refuses encrypted Artifact bytes', async () => {
  const snapshot = {
    v: 1,
    board: { id: 'board-a', revision: { headerVersion: 2, bodyVersion: 3 } },
    asOf: '2026-12-07T10:00:00.000Z',
    widgets: [{ kind: 'snapshot', ref: { surface: { serverId: 'home-a', accountId: 'account-a', owner: { kind: 'workBoard', boardId: 'board-a' } }, instanceId: 'widget-a' }, title: 'Sales', preview }],
  };
  const render = (snapshot: unknown) => renderReportSnapshotArtifact({ encryptionMode: 'plain',
    body: decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(snapshot) })) });
  const expected = {
    kind: 'rendered', html: expect.stringContaining('Sales'), attachments: [expect.objectContaining({ cid: 'board-report-chart.png', mime: 'image/png' })],
  };
  await expect(render(snapshot)).resolves.toMatchObject(expected);
  await expect(render({ ...snapshot, caption: 'Daily', board: { ...snapshot.board, caption: 'Board' } })).resolves.toMatchObject(expected);
  await expect(render({ ...snapshot, caption: 'Daily', board: { ...snapshot.board,
    revision: { ...snapshot.board.revision, unknownRevision: 4 } } })).resolves.toEqual({
    kind: 'unavailable', errorCode: 'report_snapshot_unavailable',
  });
  await expect(renderReportSnapshotArtifact({ encryptionMode: 'e2ee', body: new Uint8Array([1, 2, 3]) })).resolves.toEqual({
    kind: 'unavailable', errorCode: 'report_render_disclosure_required',
  });
});
