import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionBackgroundProgramV1 } from '@happier-dev/protocol/local/services/inventory/v1';
import { createLocalServiceInventoryAnnotationsFileStore } from './annotationsFile';
import { normalizeLocalServiceScan } from './scanner';
import { createLocalServiceInventoryRoutes } from './routes';
import { projectLocalServiceInventorySnapshotDeltaV1, projectLocalServiceInventorySnapshotV1 } from './wire';

import {
    createLocalServiceInventoryRegistry,
    type LocalServiceInventoryAnnotationStore,
    type LocalServiceInventoryAnnotationsV1,
} from './registry';

/** In-memory stand-in for the daemon's annotations file — the one genuine boundary here. */
function createAnnotationStoreDouble(): LocalServiceInventoryAnnotationStore & { written: number } {
    let stored: LocalServiceInventoryAnnotationsV1 | null = null;
    const store = {
        written: 0,
        read: () => stored,
        write: (annotations: LocalServiceInventoryAnnotationsV1) => {
            stored = annotations;
            store.written += 1;
        },
    };
    return store;
}

const snapshot = {
    v: 1,
    machineId: 'machine-a',
    generatedAt: 1_000,
    refreshState: 'idle',
    diagnostics: [],
    entries: [{
        id: 'entry-1',
        machineId: 'machine-a',
        address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
        port: 5173,
        protocol: 'tcp',
        detectedAt: 1_000,
        lastSeenAt: 1_000,
        state: 'listening',
        source: 'detected',
        labels: [],
        confidence: 'high',
        processOwnershipConfidence: 'medium',
        workspaceAssociationConfidence: 'high',
        diagnostics: [],
    }],
} as const;

describe('createLocalServiceInventoryRegistry', () => {
    it('keeps observation metadata readable without publications or watch wakes for unchanged scans', async () => {
        const registry = createLocalServiceInventoryRegistry();
        const endpoint = { scheme: 'http', host: '127.0.0.1', port: 5173, probeState: 'ready', probedAt: 1_000 } as const;
        registry.replaceSnapshot({ ...snapshot, entries: [{ ...snapshot.entries[0], endpoint }] });
        const generation = registry.getSnapshot().generatedAt;
        let publications = 0;
        registry.subscribe(() => { publications++; });
        const routes = createLocalServiceInventoryRoutes({ registry });
        const cancellation = new AbortController();
        let wakes = 0;
        const watched = routes.watchSnapshot({ sinceGeneratedAt: generation, signal: cancellation.signal })
            .then(result => { if (result.changed) wakes++; });
        for (let index = 1; index <= 75; index++) {
            const observedAt = 1_000 + index * 10_000;
            registry.replaceSnapshot({ ...snapshot, generatedAt: observedAt,
                entries: [{ ...snapshot.entries[0], lastSeenAt: observedAt, endpoint: { ...endpoint, probedAt: observedAt } }] });
        }
        await new Promise<void>(resolve => setImmediate(resolve));
        cancellation.abort();
        await watched;
        expect({ publications, wakes }).toEqual({ publications: 0, wakes: 0 });
        expect(registry.getSnapshot()).toMatchObject({ generatedAt: generation,
            entries: [{ lastSeenAt: 751_000, endpoint: { probedAt: 751_000 } }] });
    });

    it('replaces only the changed background program when a sibling changes', () => {
        const registry = createLocalServiceInventoryRegistry();
        const api = {
            id: 'api', sessionId: 'session', workspacePath: '/project', pid: 101, command: 'api',
            label: 'API', uptimeMs: 1_000, status: 'running', ports: [],
            startedAtEpochMs: 1_000,
        } satisfies SessionBackgroundProgramV1 & { startedAtEpochMs: number };
        const worker: SessionBackgroundProgramV1 = {
            ...api, id: 'worker', pid: 102, command: 'worker', label: 'Worker',
        };
        registry.replaceSnapshot({ ...snapshot, generatedAt: 2_000, backgroundPrograms: [api, worker] });
        const base = registry.getSnapshot();
        const before = base.backgroundPrograms!;
        let published = 0;
        registry.subscribe(() => { published++; });

        registry.replaceSnapshot({ ...snapshot, generatedAt: 3_000, backgroundPrograms: [
            { ...api, uptimeMs: 2_000 },
            { ...worker, label: 'Worker ready' },
        ] });
        const next = registry.getSnapshot();
        const after = next.backgroundPrograms!;
        expect(after.map(program => program.label)).toEqual(['API', 'Worker ready']);
        expect({ published, replacedPrograms: after.filter((program, index) => program !== before[index]).length })
            .toEqual({ published: 1, replacedPrograms: 1 });

        registry.replaceSnapshot({ ...snapshot, backgroundPrograms: [
            { ...api, uptimeMs: 3_000 },
            { ...worker, label: 'Worker ready', uptimeMs: 3_000 },
        ] });
        expect(registry.getSnapshot().backgroundPrograms).toBe(after);
        expect(published).toBe(1);
        expect(projectLocalServiceInventorySnapshotV1(base).backgroundPrograms?.[0]?.uptimeMs).toBe(1_000);
        expect(projectLocalServiceInventorySnapshotV1(next).backgroundPrograms?.[0]?.uptimeMs).toBe(2_000);
        expect(projectLocalServiceInventorySnapshotDeltaV1(base, next).backgroundPrograms?.[0]?.uptimeMs).toBe(2_000);
    });

    it('uses the latest silent observation for disappearance, gone and removal deadlines', () => {
        const registry = createLocalServiceInventoryRegistry();
        const observe = (now: number, present: boolean) => registry.replaceSnapshot(normalizeLocalServiceScan({
            machineId: 'machine-a', now, previous: registry.getSnapshot(), staleAfterMs: 30_000,
            listeners: present ? [{ address: '127.0.0.1', port: 5173, protocol: 'tcp' }] : [],
            processes: new Map(), workspaces: [],
        }));
        observe(1_000, true);
        let publications = 0;
        registry.subscribe(() => { publications++; });
        observe(31_000, true);
        observe(41_000, false);
        expect(registry.getSnapshot().entries[0]).toMatchObject({ state: 'stale', lastSeenAt: 31_000 });
        observe(60_999, false);
        expect(registry.getSnapshot().entries[0]?.state).toBe('stale');
        observe(61_000, false);
        expect(registry.getSnapshot().entries[0]?.state).toBe('gone');
        observe(90_999, false);
        expect(registry.getSnapshot().entries).toHaveLength(1);
        observe(91_000, false);
        expect(registry.getSnapshot().entries).toEqual([]);
        expect(publications).toBe(3);
    });

    it('keeps private connection observations current without publishing them on the public inventory watch', () => {
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot(snapshot);
        let publications = 0;
        registry.subscribe(() => { publications++; });
        for (const establishedConnections of [0, 2, null]) {
            registry.replaceSnapshot({ ...snapshot, entries: [{ ...snapshot.entries[0], establishedConnections }] });
            expect(registry.getSnapshot().entries[0]?.establishedConnections).toBe(establishedConnections);
        }
        expect(publications).toBe(0);
    });

    it('advances the watch cursor for label, Forget and Undo mutations between a read and a watch', async () => {
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot(snapshot);
        const routes = createLocalServiceInventoryRoutes({ registry });
        const watchAfter = async (mutate: () => void) => {
            const sinceGeneratedAt = registry.getSnapshot().generatedAt;
            const cancellation = new AbortController();
            const pending = routes.watchSnapshot({ sinceGeneratedAt, signal: cancellation.signal });
            let result: Awaited<typeof pending> | undefined;
            void pending.then(watched => { result = watched; });
            try {
                mutate();
                await vi.waitFor(() => expect(result).toMatchObject({ changed: true }));
                if (!result?.changed || !result.base) throw new Error('Expected a delta from the held snapshot');
                return projectLocalServiceInventorySnapshotDeltaV1(result.base, result.snapshot);
            } finally {
                cancellation.abort();
                await pending;
            }
        };
        const labeled = await watchAfter(() => { registry.applyLabelPatch({ inventoryId: 'entry-1', text: 'Web', source: 'user', updatedAt: 1_000 }); });
        expect(labeled.upserts).toMatchObject([{ id: 'entry-1', labels: [{ text: 'Web' }] }]);
        let undoKey = '';
        const forgotten = await watchAfter(() => {
            const result = registry.forgetEntry({ inventoryId: 'entry-1', updatedAt: 1_000 });
            if (!result.ok) throw new Error('Expected known entry');
            undoKey = result.undoKey;
        });
        expect(forgotten.removedIds).toEqual(['entry-1']);
        const restored = await watchAfter(() => { registry.undoForget(undoKey); });
        expect(restored.upserts).toMatchObject([{ id: 'entry-1' }]);
    });

    it.each(['process', 'unattributed'] as const)('restores extended stored annotations and writes canonical %s suppression data', (kind) => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-inventory-extensions-'));
        try {
            const path = join(dir, 'annotations.json');
            const annotations = createLocalServiceInventoryAnnotationsFileStore({ path });
            const current = {
                ...snapshot,
                entries: [{ ...snapshot.entries[0], ...(kind === 'process' ? {
                    provenance: { process: { pid: 400, processStartTimeMs: 1_000, lineagePids: [400], command: 'vite', redacted: true as const } },
                } : {}) }],
            } as const;
            const first = createLocalServiceInventoryRegistry({ annotations });
            first.replaceSnapshot(current);
            first.applyLabelPatch({ inventoryId: 'entry-1', text: 'Storefront', source: 'user', updatedAt: 2_000 });
            const forgotten = first.forgetEntry({ inventoryId: 'entry-1', updatedAt: 3_000 });
            if (!forgotten.ok) throw new Error('Expected forgotten service');
            const canonical = annotations.read();
            if (!canonical) throw new Error('Expected stored annotations');
            const extended = {
                ...canonical, futureRoot: true,
                labelsByFallbackKey: canonical.labelsByFallbackKey.map(([key, labels]) => [key, labels.map((label) => ({ ...label, futureLabel: true }))]),
                forgottenFallbackKeys: canonical.forgottenFallbackKeys.map(([key, suppression]) => [key, {
                    ...suppression, futureSuppression: true, runIdentity: { ...suppression.runIdentity, futureIdentity: true },
                }]),
            };
            writeFileSync(path, JSON.stringify(extended));
            expect(annotations.read()).toEqual(canonical);
            const extendedWrite = { ...canonical, futureRoot: true };
            annotations.write(extendedWrite);
            expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(canonical);
            const restarted = createLocalServiceInventoryRegistry({ annotations });
            restarted.replaceSnapshot(current);
            expect(restarted.getSnapshot().entries).toEqual([]);
            expect(restarted.undoForget(forgotten.undoKey)).toEqual({ ok: true });
            restarted.replaceSnapshot(current);
            expect(restarted.getSnapshot().entries[0]?.labels.map((label) => label.text)).toEqual(['Storefront']);
            expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ ...canonical, forgottenFallbackKeys: [] });
            writeFileSync(path, JSON.stringify({ ...canonical, v: 2, futureRoot: true }));
            expect(annotations.read()).toBeNull();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('publishes snapshots and applies labels only to existing entries', () => {
        let publications = 0;
        const registry = createLocalServiceInventoryRegistry();
        const unsubscribe = registry.subscribe(() => { publications++; });

        registry.replaceSnapshot(snapshot);
        expect(registry.getSnapshot().entries[0]?.labels).toEqual([]);

        expect(registry.applyLabelPatch({
            inventoryId: 'entry-1',
            text: 'Web app',
            source: 'user',
            updatedAt: 1_500,
        })).toEqual({ ok: true });

        expect(registry.applyLabelPatch({
            inventoryId: 'missing',
            text: 'Missing',
            source: 'user',
            updatedAt: 1_600,
        })).toEqual({ ok: false, reason: 'unknown_inventory_entry' });
        expect(registry.getSnapshot().entries[0]?.labels.map((label) => label.text)).toEqual(['Web app']);
        expect(publications).toBe(2);

        unsubscribe();
    });

    it('retains labels by machine address and port when process-derived ids change', () => {
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot(snapshot);

        expect(registry.applyLabelPatch({
            inventoryId: 'entry-1',
            text: 'Web app',
            source: 'user',
            updatedAt: 1_500,
        })).toEqual({ ok: true });

        registry.replaceSnapshot({
            ...snapshot,
            entries: [{
                ...snapshot.entries[0],
                id: 'entry-2',
            }],
        });

        expect(registry.getSnapshot().entries[0]?.labels.map((label) => label.text)).toEqual(['Web app']);
    });

    it('stops suppressing a dismissed endpoint when a new process run owns the same port and inventory id', () => {
        const registry = createLocalServiceInventoryRegistry();
        const firstRun = {
            ...snapshot,
            entries: [{
                ...snapshot.entries[0],
                id: 'entry-pid-400-start-1000',
                provenance: {
                    process: {
                        pid: 400,
                        processStartTimeMs: 1_000,
                        lineagePids: [400],
                        command: 'npm run dev',
                        redacted: true,
                    },
                },
            }],
        } as const;
        registry.replaceSnapshot(firstRun);

        expect(registry.forgetEntry({ inventoryId: 'entry-pid-400-start-1000', updatedAt: 1_500 })).toMatchObject({ ok: true });
        expect(registry.getSnapshot().entries).toEqual([]);

        registry.replaceSnapshot({
            ...snapshot,
            generatedAt: 2_000,
            entries: [{
                ...snapshot.entries[0],
                id: 'entry-pid-400-start-1000',
                lastSeenAt: 2_000,
                provenance: {
                    process: {
                        pid: 400,
                        processStartTimeMs: 2_000,
                        lineagePids: [400],
                        command: 'npm run dev',
                        redacted: true,
                    },
                },
            }],
        });

        expect(registry.getSnapshot().entries.map((entry) => entry.id)).toEqual(['entry-pid-400-start-1000']);
    });

    it('retains forgotten services beyond the former count and time cutoffs across restart', () => {
        const annotations = createAnnotationStoreDouble();
        const registry = createLocalServiceInventoryRegistry({ annotations });
        const entryFor = (index: number) => ({
            ...snapshot.entries[0],
            id: `entry-${index}`,
            port: 5_170 + index,
        });

        for (let index = 1; index <= 513; index += 1) {
            registry.replaceSnapshot({
                ...snapshot,
                generatedAt: 1_000 + index,
                entries: [entryFor(index)],
            });
            expect(registry.forgetEntry({ inventoryId: `entry-${index}`, updatedAt: 1_100 + index })).toMatchObject({ ok: true });
        }

        const restarted = createLocalServiceInventoryRegistry({ annotations });
        restarted.replaceSnapshot({
            ...snapshot,
            generatedAt: 31 * 60_000,
            entries: [entryFor(1)],
        });

        expect(restarted.getSnapshot().entries).toEqual([]);
    });

    it('acknowledges label and Forget only after the latest complete annotations are on disk', () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-inventory-annotations-'));
        try {
            const annotations = createLocalServiceInventoryAnnotationsFileStore({ path: join(dir, 'annotations.json') });
            const registry = createLocalServiceInventoryRegistry({ annotations });
            registry.replaceSnapshot(snapshot);
            expect(registry.applyLabelPatch({ inventoryId: 'entry-1', text: 'First', source: 'user', updatedAt: 2_000 })).toEqual({ ok: true });
            expect(registry.applyLabelPatch({ inventoryId: 'entry-1', text: 'Latest', source: 'user', updatedAt: 3_000 })).toEqual({ ok: true });
            expect(registry.forgetEntry({ inventoryId: 'entry-1', updatedAt: 4_000 })).toMatchObject({ ok: true });
            const stored = annotations.read();
            expect(stored?.labelsByFallbackKey[0]?.[1][0]?.text).toBe('Latest');
            expect(stored?.forgottenFallbackKeys).toHaveLength(1);
            const restarted = createLocalServiceInventoryRegistry({ annotations });
            restarted.replaceSnapshot({ ...snapshot, generatedAt: 31 * 60_000 });
            expect(restarted.getSnapshot().entries).toEqual([]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('surfaces disk failure without publishing or retaining a failed annotation mutation', () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-inventory-annotations-failure-'));
        try {
            const blocker = join(dir, 'not-a-directory');
            writeFileSync(blocker, 'block writes');
            const annotations = createLocalServiceInventoryAnnotationsFileStore({ path: join(blocker, 'annotations.json') });
            const registry = createLocalServiceInventoryRegistry({ annotations });
            registry.replaceSnapshot(snapshot);
            let publications = 0;
            registry.subscribe(() => { publications++; });
            expect(() => registry.applyLabelPatch({ inventoryId: 'entry-1', text: 'Failed', source: 'user', updatedAt: 2_000 })).toThrow();
            expect(() => registry.forgetEntry({ inventoryId: 'entry-1', updatedAt: 3_000 })).toThrow();
            registry.replaceSnapshot(snapshot);
            expect(registry.getSnapshot().entries).toEqual(snapshot.entries);
            expect(publications).toBe(0); // Neither the failed mutation nor the unchanged census publishes.
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
    it('carries a user label across a daemon restart (tunnels audit 4.8)', () => {
        const annotations = createAnnotationStoreDouble();
        const first = createLocalServiceInventoryRegistry({ annotations });
        first.replaceSnapshot(snapshot);
        expect(first.applyLabelPatch({
            inventoryId: 'entry-1',
            text: 'Storefront',
            source: 'user',
            updatedAt: 2_000,
        })).toEqual({ ok: true });
        expect(annotations.written).toBeGreaterThan(0);

        // The daemon restarts: a brand-new registry, and the next scan re-mints inventory ids.
        const restarted = createLocalServiceInventoryRegistry({ annotations });
        restarted.replaceSnapshot({
            ...snapshot,
            generatedAt: 9_000,
            entries: [{ ...snapshot.entries[0]!, id: 'entry-1-rescanned', detectedAt: 9_000, lastSeenAt: 9_000 }],
        });

        expect(restarted.getSnapshot().entries[0]?.labels.map((label) => label.text)).toEqual(['Storefront']);
    });

    it('keeps a forgotten service hidden across a daemon restart', () => {
        const annotations = createAnnotationStoreDouble();
        const first = createLocalServiceInventoryRegistry({ annotations });
        first.replaceSnapshot(snapshot);
        expect(first.forgetEntry({ inventoryId: 'entry-1', updatedAt: 2_000 })).toMatchObject({ ok: true });
        expect(first.getSnapshot().entries).toHaveLength(0);

        const restarted = createLocalServiceInventoryRegistry({ annotations });
        restarted.replaceSnapshot({
            ...snapshot,
            generatedAt: 3_000,
            entries: [{ ...snapshot.entries[0]!, id: 'entry-1-rescanned' }],
        });

        // Same process, same address: the user's decision to hide it still holds.
        expect(restarted.getSnapshot().entries).toHaveLength(0);
    });

    it('works with no annotation store at all', () => {
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot(snapshot);
        expect(registry.applyLabelPatch({
            inventoryId: 'entry-1',
            text: 'Storefront',
            source: 'user',
            updatedAt: 2_000,
        })).toEqual({ ok: true });
        expect(registry.getSnapshot().entries[0]?.labels.map((label) => label.text)).toEqual(['Storefront']);
    });

    it('does not acknowledge a failed Undo write or revive an entry absent from the latest scan', () => {
        const stored = createAnnotationStoreDouble();
        let rejectWrites = false;
        const registry = createLocalServiceInventoryRegistry({ annotations: {
            read: stored.read,
            write: (next) => {
                if (rejectWrites) throw new Error('disk unavailable');
                stored.write(next);
            },
        } });
        registry.replaceSnapshot(snapshot);
        const forgotten = registry.forgetEntry({ inventoryId: 'entry-1', updatedAt: 2_000 });
        expect(forgotten.ok).toBe(true);
        if (!forgotten.ok) throw new Error('Forget must succeed');
        let publications = 0;
        registry.subscribe(() => { publications++; });
        rejectWrites = true;
        expect(() => registry.undoForget(forgotten.undoKey)).toThrow('disk unavailable');
        expect(publications).toBe(0);
        expect(stored.read()?.forgottenFallbackKeys).toHaveLength(1);
        registry.replaceSnapshot({ ...snapshot, generatedAt: 3_000, entries: [] });
        rejectWrites = false;
        expect(registry.undoForget(forgotten.undoKey)).toEqual({ ok: true });
        expect(registry.getSnapshot().entries).toEqual([]);
        expect(stored.read()?.forgottenFallbackKeys).toEqual([]);
        registry.replaceSnapshot(snapshot);
        expect(registry.getSnapshot().entries).toHaveLength(1);
    });
});
