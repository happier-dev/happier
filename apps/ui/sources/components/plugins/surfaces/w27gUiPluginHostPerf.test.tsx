import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResourceContent } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiResourceStore, type PluginUiResourceEntry } from '@happier-dev/plugin-ui/advanced';
import type { PluginUiResourceProjection } from '@happier-dev/plugin-ui/hostApi';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { DaemonPluginUiTargetedSurfaceMountV1Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { createPluginDeclarativeModelFixture } from '@/dev/testkit/fixtures/pluginDeclarativeModelFixture';
import { createPluginSurfaceHostReadStore } from './pluginSurfaceHostReadStore';
import { prepareTargetedSurfaceMountsReusing } from './mountedTargetedContributions';

afterEach(() => {
    vi.restoreAllMocks();
});

const jsonResource = (value: unknown, digest: string): ResourceContent => ({
    contentType: 'application/json',
    digest,
    bytes: new TextEncoder().encode(JSON.stringify(value)),
});

function createWireMount(index: number, occurrenceId = 'occ-1') {
    const pluginId = `acme.plugin-${index}`;
    const localId = `panel-${index}`;
    const sourceCustody = { kind: 'development', registeredRootId: `root-${index}` } as const;
    return DaemonPluginUiTargetedSurfaceMountV1Schema.parse({
        kind: 'targetedSurface',
        target: { pluginId: 'acme.host', occurrenceId, sourceCustody },
        point: { pointId: `point-${index}`, protocol: { id: 'acme/point', version: 1 } },
        contributor: { pluginId, contributionId: localId, occurrenceId, sourceCustody },
        role: 'detail',
        presentation: 'content',
        inputSchema: defineProtocolObject({}, { policy: 'closed' }).jsonSchema,
        rendererChain: [{ pluginId, localId }],
        selectedRenderer: {
            identity: { pluginId, localId },
            renderer: {
                kind: 'declarative',
                contributionId: localId,
                model: createPluginDeclarativeModelFixture({
                    pluginId,
                    localId,
                    occurrenceId,
                    document: { version: 1, root: { kind: 'state', state: 'empty', title: `Item ${index}` } },
                }),
            },
            availability: { state: 'available', reason: 'available', diagnostics: [] },
        },
        executionOrigin: {
            serverIdentityId: 'srv_mounted',
            materializationRef: {
                materializationId: `mat-${index}`,
                machineId: 'machine-1',
                pluginId,
            },
        },
        resourceCapability: { readable: true, dynamic: false },
        contributorTargetedContributions: {
            target: { pluginId, occurrenceId, sourceCustody },
            points: [],
        },
    });
}

describe('W27-G UI Plugin Host performance contracts', () => {
    it('caches host-read source selections instead of calling source.select() on every getSnapshot()', async () => {
        const accountStore = createPluginUiResourceStore({
            client: {
                readResource: async () => jsonResource({ ok: true, count: 7 }, 'd-1'),
            },
        });
        const hostRef = { hostRead: 'machines.services.list' as const, input: { serverId: 'srv-1', machineId: 'm-1' } };
        const rawUnderlying = accountStore.getEntry(hostRef);
        let selectCalls = 0;
        const wrappedUnderlying: PluginUiResourceEntry = {
            getSnapshot: () => rawUnderlying.getSnapshot(),
            subscribe: (listener, live) => rawUnderlying.subscribe(listener, live),
            refresh: (options) => rawUnderlying.refresh(options),
            select: (projection, selector) => {
                selectCalls += 1;
                return rawUnderlying.select(projection, selector);
            },
        };

        const lifetime = new AbortController();
        const hostReadStore = createPluginSurfaceHostReadStore({
            nativeEntry: () => wrappedUnderlying,
            admit: async () => wrappedUnderlying,
            isCurrent: () => true,
            lifetimeSignal: lifetime.signal,
        });

        try {
            const entry = hostReadStore.getEntry(hostRef);
            const projection: PluginUiResourceProjection<{ ok: boolean; count: number }> = {
                decode: (content) => JSON.parse(new TextDecoder().decode(content.bytes)) as { ok: boolean; count: number },
            };
            const selector = vi.fn((snapshot: { value?: { count: number }; pending: string }) => ({
                count: snapshot.value?.count ?? 0,
                pending: snapshot.pending,
            }));
            const selection = entry.select(projection, selector);
            const unsubscribe = selection.subscribe(() => {}, false);
            try {
                await vi.waitFor(() => expect(selection.getSnapshot().count).toBe(7));
                selectCalls = 0;
                selector.mockClear();

                const first = selection.getSnapshot();
                for (let i = 0; i < 40; i += 1) {
                    expect(selection.getSnapshot()).toBe(first);
                }

                // BEFORE: 41 calls to underlying.select() and 41 calls to selector() for an unchanged snapshot!
                expect(selectCalls).toBe(0);
                expect(selector).toHaveBeenCalledTimes(0);
            } finally {
                unsubscribe();
            }
        } finally {
            hostReadStore.dispose();
            accountStore.dispose();
        }
    });

    it('reuses prepared targeted surface mounts in O(M) instead of O(M^2) deep JSON scans', () => {
        const mountCount = 40;
        const initialMounts = Array.from({ length: mountCount }, (_, i) => createWireMount(i));
        const firstPass = prepareTargetedSurfaceMountsReusing(initialMounts, []);
        expect(firstPass.prepared).toHaveLength(mountCount);

        let wireReads = 0;
        const countedPrevious = firstPass.wires.map((entry) => ({
            prepared: entry.prepared,
            get wire() {
                wireReads += 1;
                return entry.wire;
            },
        }));

        const nextMounts = Array.from({ length: mountCount }, (_, i) => createWireMount(i));
        const secondPass = prepareTargetedSurfaceMountsReusing(nextMounts, countedPrevious);

        expect(secondPass.prepared).toHaveLength(mountCount);
        for (let i = 0; i < mountCount; i += 1) {
            expect(secondPass.prepared[i]).toBe(firstPass.prepared[i]);
        }
        // BEFORE: previous.find() scans O(M^2) -> 820 entry.wire reads for M=40.
        // AFTER: bucket indexing reads each previous entry once during indexing + once on match = 80 (<= 3*M).
        expect(wireReads).toBeLessThanOrEqual(mountCount * 3);
    });
});
