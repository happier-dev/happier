import * as fsPromises from 'node:fs/promises';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import type { PluginProjectionV2, ScmComparison } from '@happier-dev/protocol';
import type { WidgetInstanceV1 } from '@happier-dev/protocol/widgets';

import {
    createReviewCommentSnapshotResolver,
    resolveDeferredHostedPatchSide,
} from './snapshots';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { buildPluginProjectionV2 } from '@/plugins/projection/registry/projection/v2';
import { createStablePluginDeclarativeModel } from '@/plugins/runtime/invocation/services/declarativeModel';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import {
    readCliWidgetCatalogProjectionV1,
    readCliWidgetInstanceTitlesV1,
} from '@/session/actions/widgetCatalogProjection';
import { buildReviewEngineInventory } from '@/session/actions/inventory/buildReviewEngineInventoryItems';

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return {
        ...actual,
        lstat: vi.fn(actual.lstat),
        realpath: vi.fn(actual.realpath),
        readFile: vi.fn(actual.readFile),
    };
});

describe('W31-K CLI Reviews & Actions Loop Cost Contracts', () => {
    it('reuses per-materialization lstat/realpath/decoded-lines in createReviewCommentSnapshotResolver across 20 findings in the same file', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'w31k-snapshots-'));
        try {
            const lines = Array.from({ length: 200 }, (_, i) => `const line_${i + 1} = ${i + 1};`);
            await writeFile(join(dir, 'sample.ts'), `${lines.join('\n')}\n`, 'utf8');

            const resolver = createReviewCommentSnapshotResolver();
            vi.mocked(fsPromises.lstat).mockClear();
            vi.mocked(fsPromises.realpath).mockClear();
            vi.mocked(fsPromises.readFile).mockClear();
            const toStringSpy = vi.spyOn(Buffer.prototype, 'toString');

            const results = await Promise.all(
                Array.from({ length: 20 }, (_, i) => resolver({
                    cwd: dir,
                    anchor: { kind: 'line', filePath: 'sample.ts', line: (i + 1) * 5 },
                    now: () => 1_700_000_000_000,
                })),
            );

            expect(results.every(snap => snap?.kind === 'text')).toBe(true);
            expect(results[0]).toMatchObject({ kind: 'text', selectedLines: ['const line_5 = 5;'] });
            expect(results[19]).toMatchObject({ kind: 'text', selectedLines: ['const line_100 = 100;'] });

            // 20 findings in the same file: 1 lstat, <= 2 realpath (root + file), 1 readFile, 1 utf8 decode!
            expect(vi.mocked(fsPromises.lstat)).toHaveBeenCalledTimes(1);
            expect(vi.mocked(fsPromises.realpath).mock.calls.length).toBeLessThanOrEqual(2);
            expect(vi.mocked(fsPromises.readFile)).toHaveBeenCalledTimes(1);
            const utf8Calls = toStringSpy.mock.calls.filter(([enc]) => enc === 'utf8');
            expect(utf8Calls.length).toBeLessThanOrEqual(1);
            toStringSpy.mockRestore();
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('indexes PR inventory files once in resolveDeferredHostedPatchSide instead of O(F × K) linear filtering', () => {
        let inventoryReads = 0;
        const files = Array.from({ length: 300 }, (_, i) => ({
            path: `src/module_${i}.ts`,
            changeKind: 'modified' as const,
            evidence: { state: 'deferred' as const, reason: 'sizeLimit' as const },
            occurrences: [{
                before: { startLine: 1, lineCount: 20 },
                after: { startLine: 1, lineCount: 20 },
            }],
        }));
        const trackedFiles = new Proxy(files, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                    inventoryReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });
        const comparison = {
            source: { kind: 'pullRequest' as const },
            repository: { rootPath: '/repo' },
            endpoints: {},
            inventory: { files: trackedFiles },
        } as unknown as ScmComparison;

        for (let i = 0; i < 60; i += 1) {
            const side = resolveDeferredHostedPatchSide({
                comparison,
                anchor: { kind: 'line', filePath: `src/module_${i * 5}.ts`, line: 10 },
            });
            expect(side).toBe('after');
        }

        // O(F) single index build (300 element reads) instead of O(F × K) = 18,000 reads!
        expect(inventoryReads).toBeLessThanOrEqual(files.length + 5);
    });

    it('indexes resourcesById and widget candidates once in widgetCatalogProjection instead of O(W × R × K) and O(I × C)', async () => {
        const pluginId = 'test.w31k.widgets';
        const resourceCount = 80;
        const widgetCount = 30;

        let resourceObjectValuesCalls = 0;
        const rawResources: Record<string, { pluginId: string; id: string; kind: string }> = {};
        for (let r = 0; r < resourceCount; r += 1) {
            rawResources[`${pluginId}/res-${r}`] = { pluginId, id: `res-${r}`, kind: 'kv' };
        }
        const trackedResources = new Proxy(rawResources, {
            ownKeys(target) {
                resourceObjectValuesCalls += 1;
                return Reflect.ownKeys(target);
            },
        });

        const parsed = ingestCanonicalPluginManifest(JSON.stringify({
            schemaVersion: 2,
            id: pluginId,
            version: '1.0.0',
            displayName: 'W31K Widgets',
            engines: { happier: '^0.3.0' },
            runtime: { apiVersion: 1 },
            entrypoints: { daemon: './daemon.mjs' },
            contributes: {
                ui: {
                    views: Array.from({ length: widgetCount }, (_, w) => ({
                        id: `widget-${w}`,
                        container: 'widget',
                        target: { kind: 'app' },
                        renderer: 'content',
                        title: `Widget ${w}`,
                        sizeDeclaration: { sizes: ['small', 'medium', 'wide', 'full', 'tall', 'large'], defaultSize: 'medium' },
                    })),
                    renderers: [{ id: 'content', kind: 'declarative', root: { kind: 'text', text: 'Widget' } }],
                },
            },
        }), { sourceProvenance: 'registryCustodied' });
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
        const loaded: LoadedPlugin = {
            pluginId,
            pluginRootPath: '/plugins/w31k-widgets',
            manifestPath: '/plugins/w31k-widgets/.happier-plugin/plugin.json',
            daemonEntryPath: '/plugins/w31k-widgets/daemon.mjs',
            devDaemonEntryPath: null,
            sourceSpec: { kind: 'path', locator: '/plugins/w31k-widgets', trustPolicy: 'local_trusted', installPolicy: 'link' },
            manifest: parsed.manifest,
        };
        const declarations = projectLoadedPluginContributes({ loadResult: { loadedPlugins: [loaded], diagnosticsByPluginId: {} }, provenance: 'first_party' });
        const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
        const registry = createResolvedContributionRegistry({ ...declarations, occurrenceIdsByPluginId: { [pluginId]: occurrenceId } });
        const model = createStablePluginDeclarativeModel({
            pluginId, occurrenceId,
            renderer: { id: 'content', kind: 'declarative', root: { kind: 'text', text: 'Widget' } },
            settings: [], actions: [],
        });
        const baseProjection = buildPluginProjectionV2({
            registry, generation: 1,
            pluginUiHostRuntime: { declarative: { modelsByRendererKey: { [`${pluginId}\0content`]: model } } },
        });
        // Attach resource requirements onto each projected widget entry and wrap resourcesById in a counting Proxy.
        const entriesById = Object.fromEntries(
            Object.entries(baseProjection.familiesById.pluginUi?.entriesById ?? {}).map(([key, entry], idx) => [
                key,
                { ...entry, resources: [{ pluginId, localId: `res-${idx}` }, { pluginId, localId: `res-${idx + 1}` }] },
            ]),
        );
        const projection = {
            ...baseProjection,
            familiesById: {
                ...baseProjection.familiesById,
                pluginUi: { ...baseProjection.familiesById.pluginUi!, entriesById },
            },
            resourcesById: trackedResources,
        } as unknown as PluginProjectionV2;

        const catalog = readCliWidgetCatalogProjectionV1(projection);
        const installed = catalog.filter(entry => 'surface' in entry && entry.surface?.pluginId === pluginId);
        expect(installed).toHaveLength(widgetCount);
        expect(installed[0]).toMatchObject({
            resourceDeclarations: expect.arrayContaining([expect.objectContaining({ pluginId })]),
        });
        // resourcesById must be enumerated ONCE instead of once per widget (30 -> 1)!
        expect(resourceObjectValuesCalls).toBeLessThanOrEqual(1);

        // readCliWidgetInstanceTitlesV1: O(I + C) instead of O(I × C)
        const candidates = Array.from({ length: 60 }, (_, i) => ({
            surface: { pluginId, localId: `widget_${i}` },
            title: `Widget Title ${i}`,
        }));
        let candidateElementReads = 0;
        const trackedCandidates = new Proxy(candidates, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) candidateElementReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });
        const instances: WidgetInstanceV1[] = Array.from({ length: 40 }, (_, i) => ({
            id: `inst_${i}`,
            definition: { kind: 'installed', surface: { pluginId, localId: `widget_${i}` } },
        })) as unknown as WidgetInstanceV1[];

        const titles = await readCliWidgetInstanceTitlesV1({
            instances,
            readSummaries: async () => [],
            readCandidates: async () => trackedCandidates as never,
        });
        expect(titles.size).toBe(40);
        expect(titles.get('inst_39')).toBe('Widget Title 39');
        // Indexing candidates once reads each candidate once (60 reads) instead of O(I × C) = ~800+ reads!
        expect(candidateElementReads).toBeLessThanOrEqual(candidates.length * 2 + 10);
    });

    it('indexes roster by engineId/value in buildReviewEngineInventory instead of O(S × R) linear scans', async () => {
        const agentDefinitionsById = new Map();
        const engineCount = 30;
        for (let i = 0; i < engineCount; i += 1) {
            const id = `agent_${i}`;
            agentDefinitionsById.set(id, {
                id,
                richDefinition: {
                    definition: {
                        id,
                        title: `Agent ${i}`,
                        primary: 'executionRuns',
                        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } },
                    },
                },
                definition: {},
            });
        }
        const profileSelections = Array.from({ length: 30 }, (_, i) => ({
            engineId: `agent_${engineCount - 1 - i}`,
            profileId: `profile_${i}`,
        }));

        const findSpy = vi.spyOn(Array.prototype, 'find');
        const result = await buildReviewEngineInventory({
            acpCatalogSnapshot: { status: 'ready', revision: 1, record: { v: 1, definitions: [] } },
            registrySnapshot: { agentDefinitionsById, executionRunProfiles: new Map() } as never,
            includeNarrationCapabilities: false,
            profileSelections: profileSelections as never,
        });
        const rosterFindCalls = findSpy.mock.calls.length;
        findSpy.mockRestore();

        expect(result.items).toHaveLength(engineCount);
        expect(result.selectionItems).toHaveLength(30);
        // Should not call Array.prototype.find once per profileSelection (30 -> <= 5).
        expect(rosterFindCalls).toBeLessThanOrEqual(5);
    });
});
