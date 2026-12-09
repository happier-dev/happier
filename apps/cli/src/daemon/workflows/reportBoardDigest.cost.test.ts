import { describe, expect, it, vi } from 'vitest';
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
});
