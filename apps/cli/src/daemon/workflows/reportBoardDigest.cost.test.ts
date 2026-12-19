import { describe, expect, it, vi } from 'vitest';
import { ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import type { BoardReportSnapshotV1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { WidgetDefinitionV1Schema } from '@happier-dev/protocol/widgets/widgetDefinitionV1';
import { WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { prepareBoardDigest } from './reportBoardDigest';

function makeDefinition(id: string, name: string) {
  return WidgetDefinitionV1Schema.parse({
    v: 1,
    id,
    name,
    sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
    inputs: { fields: [] },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    provenance: { source: { kind: 'authored' } },
    body: {
      kind: 'declarative',
      document: {
        version: 1,
        root: {
          kind: 'stack',
          children: [
            {
              kind: 'metric',
              label: name,
              data: {
                kind: 'resource',
                resource: { pluginId: 'acme.bi', localId: id },
                inputSchema: { type: 'object', properties: {}, additionalProperties: false },
                outputSchema: {
                  type: 'object',
                  properties: { total: { type: 'number' } },
                  required: ['total'],
                  additionalProperties: false,
                },
              },
              value: { path: ['total'], type: 'number' },
            },
          ],
        },
      },
    },
  });
}

describe('prepareBoardDigest cost contracts', () => {
  it('coalesces duplicate widget definition artifact reads and captures board widgets concurrently in deterministic order', async () => {
    const widgetCount = 8;
    const defA = makeDefinition('def-a', 'Revenue');
    const defB = makeDefinition('def-b', 'Orders');
    const surface = { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard' as const, boardId: 'board-1' } };

    const board = WorkBoardV1Schema.parse({
      id: 'board-1',
      name: 'Executive Board',
      source: { picked: [] },
      positionsByItemRef: {},
      pinnedInSessions: false,
      widgets: Array.from({ length: widgetCount }, (_, index) => ({
        kind: 'widget' as const,
        ref: { surface, instanceId: `widget-${index}` },
        instance: {
          v: 1 as const,
          id: `widget-${index}`,
          displayName: `Card ${index}`,
          definition: { kind: 'artifact' as const, artifactId: index % 2 === 0 ? 'art-def-a' : 'art-def-b' },
          bindings: {},
        },
        size: 'medium' as const,
      })),
    });

    const readWidgetDefinition = vi.fn(async (artifactId: string) => {
      await Promise.resolve();
      return artifactId === 'art-def-a' ? defA : defB;
    });

    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];

    const digestPromise = prepareBoardDigest({
      boardId: 'board-1',
      asOf: '2026-12-07T10:00:00.000Z',
      readBoardAccess: async () => ({ board, revision: { headerVersion: 1, bodyVersion: 1 } }),
      readWidgetDefinition,
      readResource: async ({ ref }) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
          if (resolvers.length === widgetCount) {
            for (const release of resolvers) release();
          }
        });
        inFlight -= 1;
        return { kind: 'success', output: { total: Number(ref.instanceId.split('-')[1]) } };
      },
      persistSnapshot: async () => ({ kind: 'success', artifactId: 'snap-1' }),
      renderArtifact: async () => ({ kind: 'success', html: '<p>ok</p>', attachments: [] }),
    });

    const watchdog = setInterval(() => {
      while (resolvers.length > 0) resolvers.shift()!();
    }, 10);
    let persistedSnapshot: unknown;
    const persistSpy = vi.fn(async (snapshot: unknown) => {
      persistedSnapshot = snapshot;
      return { kind: 'success' as const, artifactId: 'snap-1' };
    });
    let outcome: Awaited<typeof digestPromise>;
    try {
      outcome = await digestPromise;
    } finally {
      clearInterval(watchdog);
    }

    expect(outcome.kind).toBe('ready');
    // 8 widgets sharing 2 artifact definitions -> exactly 2 definition reads (not 8).
    expect(readWidgetDefinition).toHaveBeenCalledTimes(2);
    // All 8 widgets captured concurrently (not serialized 1-by-1).
    expect(maxInFlight).toBe(widgetCount);
    expect(persistSpy).not.toHaveBeenCalled();
    void persistedSnapshot;
  });

  it('deduplicates concurrent readInstalledWidget RPCs per (boardSurface, installedSurface) within a single digest without cross-call caching (N -> 1)', async () => {
    const surfaceA = { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard' as const, boardId: 'board-1' } };
    const surfaceAReordered = { owner: { boardId: 'board-1', kind: 'workBoard' as const }, accountId: 'owner', serverId: 'home' };
    const surfaceB = { serverId: 'home', accountId: 'owner', artifactId: 'board-surface-alt', owner: { kind: 'workBoard' as const, boardId: 'board-1' } };
    const savedViewSurface = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'saved-view' };
    const kpiTileSurface = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'kpi-tile' };

    const installedArtifactDef = WidgetDefinitionV1Schema.parse({
      v: 1,
      id: 'art-installed-saved-view',
      name: 'Artifact Saved View',
      sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
      inputs: { fields: [] },
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      provenance: { source: { kind: 'authored' } },
      body: { kind: 'installed', surface: savedViewSurface },
    });

    const board = WorkBoardV1Schema.parse({
      id: 'board-1',
      name: 'BI Board',
      source: { picked: [] },
      positionsByItemRef: {},
      pinnedInSessions: false,
      widgets: [
        // 4 direct installed placements sharing (surfaceA, saved-view) — including reordered keys on index 2
        ...Array.from({ length: 4 }, (_, index) => ({
          kind: 'widget' as const,
          ref: { surface: index === 2 ? surfaceAReordered : surfaceA, instanceId: `direct-${index}` },
          instance: {
            v: 1 as const,
            id: `direct-${index}`,
            displayName: `Saved Direct ${index}`,
            definition: { kind: 'installed' as const, surface: savedViewSurface },
            bindings: { artifactId: { kind: 'value' as const, value: `query-${index}` } },
          },
          size: 'medium' as const,
        })),
        // 2 artifact-backed placements pointing to the exact same (surfaceA, saved-view)
        ...Array.from({ length: 2 }, (_, index) => ({
          kind: 'widget' as const,
          ref: { surface: surfaceA, instanceId: `artifact-${index}` },
          instance: {
            v: 1 as const,
            id: `artifact-${index}`,
            displayName: `Saved Artifact ${index}`,
            definition: { kind: 'artifact' as const, artifactId: 'art-installed-saved-view' },
            bindings: { artifactId: { kind: 'value' as const, value: `art-query-${index}` } },
          },
          size: 'medium' as const,
        })),
        // 1 distinct installed widget on surfaceA
        {
          kind: 'widget' as const,
          ref: { surface: surfaceA, instanceId: 'kpi-0' },
          instance: {
            v: 1 as const,
            id: 'kpi-0',
            displayName: 'KPI Tile',
            definition: { kind: 'installed' as const, surface: kpiTileSurface },
            bindings: { artifactId: { kind: 'value' as const, value: 'kpi-query' } },
          },
          size: 'medium' as const,
        },
        // 1 same saved-view installed widget on distinct board surfaceB
        {
          kind: 'widget' as const,
          ref: { surface: surfaceB, instanceId: 'alt-surface-0' },
          instance: {
            v: 1 as const,
            id: 'alt-surface-0',
            displayName: 'Alt Surface Saved View',
            definition: { kind: 'installed' as const, surface: savedViewSurface },
            bindings: { artifactId: { kind: 'value' as const, value: 'alt-query' } },
          },
          size: 'medium' as const,
        },
      ],
    });

    const readWidgetDefinition = vi.fn(async (artifactId: string) => {
      await Promise.resolve();
      return artifactId === 'art-installed-saved-view' ? installedArtifactDef : null;
    });
    const readInstalledWidget = vi.fn(async ({ surface }: Readonly<{ ref: unknown; surface: { pluginId: string; localId: string } }>) => {
      await Promise.resolve();
      return {
        title: surface.localId === 'kpi-tile' ? 'KPI' : 'Analytics view',
        availability: 'available' as const,
        inputs: { fields: [{ path: 'artifactId', title: 'Saved view', widget: 'text' as const, required: true }] },
        inputSchema: {
          type: 'object' as const,
          additionalProperties: false,
          required: ['artifactId'],
          properties: { artifactId: { type: 'string' as const, minLength: 1 } },
        },
        documentSource: { kind: 'resource' as const, resourceId: surface.localId === 'kpi-tile' ? 'kpi-document' : 'view-document' },
      };
    });
    const readResource = vi.fn(async ({ input }: Readonly<{ input: Readonly<Record<string, unknown>> }>) => ({
      kind: 'success' as const,
      output: {
        version: 1,
        root: {
          kind: 'metric',
          label: String(input.artifactId ?? 'metric'),
          data: { kind: 'value', value: 42 },
          value: { path: [], type: 'number' },
        },
      },
    }));
    const snapshots: BoardReportSnapshotV1[] = [];
    const runDigest = () => prepareBoardDigest({
      boardId: 'board-1',
      asOf: '2026-12-07T10:00:00.000Z',
      readBoardAccess: async () => ({ board, revision: { headerVersion: 1, bodyVersion: 1 } }),
      readWidgetDefinition,
      readInstalledWidget,
      readResource,
      persistSnapshot: async (snapshot) => {
        snapshots.push(snapshot);
        return { kind: 'success' as const, artifactId: `snap-${snapshots.length}` };
      },
      renderArtifact: async () => ({ kind: 'success' as const, html: '<p>ok</p>', attachments: [] }),
    });

    const first = await runDigest();
    expect(first.kind).toBe('ready');
    // 6 instances sharing (surfaceA, saved-view) -> 1 call, plus 1 for (surfaceA, kpi-tile), plus 1 for (surfaceB, saved-view) = 3 (not 8).
    expect(readInstalledWidget).toHaveBeenCalledTimes(3);
    expect(readWidgetDefinition).toHaveBeenCalledTimes(1);
    expect(readResource).toHaveBeenCalledTimes(8);
    expect(snapshots[0]?.widgets.map((widget) => ({ kind: widget.kind, instanceId: widget.ref.instanceId, title: widget.title }))).toEqual([
      { kind: 'snapshot', instanceId: 'direct-0', title: 'Saved Direct 0' },
      { kind: 'snapshot', instanceId: 'direct-1', title: 'Saved Direct 1' },
      { kind: 'snapshot', instanceId: 'direct-2', title: 'Saved Direct 2' },
      { kind: 'snapshot', instanceId: 'direct-3', title: 'Saved Direct 3' },
      { kind: 'snapshot', instanceId: 'artifact-0', title: 'Saved Artifact 0' },
      { kind: 'snapshot', instanceId: 'artifact-1', title: 'Saved Artifact 1' },
      { kind: 'snapshot', instanceId: 'kpi-0', title: 'KPI Tile' },
      { kind: 'snapshot', instanceId: 'alt-surface-0', title: 'Alt Surface Saved View' },
    ]);

    // Zero cross-call cache: a second digest invocation performs 3 fresh installed-widget reads.
    const second = await runDigest();
    expect(second.kind).toBe('ready');
    expect(readInstalledWidget).toHaveBeenCalledTimes(6);
  });

  it('preserves partial-failure isolation and abort/rejection propagation across deduplicated installed-widget reads', async () => {
    const surface = { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard' as const, boardId: 'board-1' } };
    const failingSurface = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'saved-view' };
    const healthySurface = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'kpi-tile' };

    const mixedBoard = WorkBoardV1Schema.parse({
      id: 'board-1',
      name: 'Partial Failure Board',
      source: { picked: [] },
      positionsByItemRef: {},
      pinnedInSessions: false,
      widgets: [
        ...Array.from({ length: 4 }, (_, index) => ({
          kind: 'widget' as const,
          ref: { surface, instanceId: `fail-${index}` },
          instance: {
            v: 1 as const,
            id: `fail-${index}`,
            displayName: `Failing ${index}`,
            definition: { kind: 'installed' as const, surface: failingSurface },
            bindings: { artifactId: { kind: 'value' as const, value: `q-${index}` } },
          },
          size: 'medium' as const,
        })),
        ...Array.from({ length: 2 }, (_, index) => ({
          kind: 'widget' as const,
          ref: { surface, instanceId: `ok-${index}` },
          instance: {
            v: 1 as const,
            id: `ok-${index}`,
            displayName: `Healthy ${index}`,
            definition: { kind: 'installed' as const, surface: healthySurface },
            bindings: { artifactId: { kind: 'value' as const, value: `ok-q-${index}` } },
          },
          size: 'medium' as const,
        })),
      ],
    });

    const partialReadInstalled = vi.fn(async ({ surface: target }: Readonly<{ ref: unknown; surface: { localId: string } }>) => {
      await Promise.resolve();
      if (target.localId === 'saved-view') return { ok: false as const, errorCode: 'plugin_unavailable' };
      return {
        title: 'KPI',
        availability: 'available' as const,
        inputs: { fields: [{ path: 'artifactId', title: 'Saved view', widget: 'text' as const, required: true }] },
        inputSchema: {
          type: 'object' as const,
          additionalProperties: false,
          required: ['artifactId'],
          properties: { artifactId: { type: 'string' as const, minLength: 1 } },
        },
        documentSource: { kind: 'resource' as const, resourceId: 'kpi-document' },
      };
    });
    let capturedSnapshot: BoardReportSnapshotV1 | undefined;
    const partialResult = await prepareBoardDigest({
      boardId: 'board-1',
      asOf: '2026-12-07T10:00:00.000Z',
      readBoardAccess: async () => ({ board: mixedBoard, revision: { headerVersion: 1, bodyVersion: 1 } }),
      readWidgetDefinition: async () => null,
      readInstalledWidget: partialReadInstalled,
      readResource: async () => ({
        kind: 'success' as const,
        output: {
          version: 1,
          root: { kind: 'metric', label: 'KPI', data: { kind: 'value', value: 7 }, value: { path: [], type: 'number' } },
        },
      }),
      persistSnapshot: async (snapshot) => {
        capturedSnapshot = snapshot;
        return { kind: 'success' as const, artifactId: 'snap-partial' };
      },
      renderArtifact: async () => ({ kind: 'success' as const, html: '<p>ok</p>', attachments: [] }),
    });

    expect(partialResult.kind).toBe('ready');
    // 4 failing + 2 healthy sharing 2 unique installed widgets -> 2 RPCs (not 6).
    expect(partialReadInstalled).toHaveBeenCalledTimes(2);
    expect(capturedSnapshot?.widgets.map((widget) => (
      widget.kind === 'failure'
        ? { kind: 'failure', instanceId: widget.ref.instanceId, errorCode: widget.errorCode }
        : { kind: 'snapshot', instanceId: widget.ref.instanceId }
    ))).toEqual([
      { kind: 'failure', instanceId: 'fail-0', errorCode: 'plugin_unavailable' },
      { kind: 'failure', instanceId: 'fail-1', errorCode: 'plugin_unavailable' },
      { kind: 'failure', instanceId: 'fail-2', errorCode: 'plugin_unavailable' },
      { kind: 'failure', instanceId: 'fail-3', errorCode: 'plugin_unavailable' },
      { kind: 'snapshot', instanceId: 'ok-0' },
      { kind: 'snapshot', instanceId: 'ok-1' },
    ]);

    const abortError = Object.assign(new Error('digest_aborted'), { name: 'AbortError' });
    const abortingReadInstalled = vi.fn(async () => {
      await Promise.resolve();
      throw abortError;
    });
    const abortBoard = WorkBoardV1Schema.parse({
      ...mixedBoard,
      widgets: mixedBoard.widgets!.slice(0, 4),
    });
    await expect(prepareBoardDigest({
      boardId: 'board-1',
      asOf: '2026-12-07T10:00:00.000Z',
      readBoardAccess: async () => ({ board: abortBoard, revision: { headerVersion: 1, bodyVersion: 1 } }),
      readWidgetDefinition: async () => null,
      readInstalledWidget: abortingReadInstalled,
      readResource: async () => { throw new Error('unexpected_resource_read'); },
      persistSnapshot: async () => { throw new Error('unexpected_persist'); },
      renderArtifact: async () => { throw new Error('unexpected_render'); },
    })).rejects.toBe(abortError);
    // 4 identical placements share 1 in-flight Promise and propagate the exact abort rejection without fan-out.
    expect(abortingReadInstalled).toHaveBeenCalledTimes(1);
  });
});
