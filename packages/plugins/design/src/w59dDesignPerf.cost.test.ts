import { afterEach, describe, expect, it, vi } from 'vitest';
import { definePlugin, type JsonValue } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1, DESIGN_PREVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './actions/designActionIds.js';
import { designAccountStorageAccess } from './actions/designActions.js';
import { designPreviewActions } from './actions/designPreviewActions.js';
import { designPreviewSources } from './actions/designPreviewSources.js';
import { placeDesignBlock, refreshDesignBlockInstance } from './artifacts/designBlocks.js';
import { importDesignHtml } from './artifacts/designMarkup.js';
import { editLayers } from './artifacts/designWorkV1.js';
import { DESIGN_COLLECTION_MIGRATIONS } from './collectionMigrations.js';

afterEach(() => vi.restoreAllMocks());

describe('W59-D Design performance cost contracts', () => {
    it('refreshDesignBlockInstance avoids O(N^2) base tree re-walks and JSON.stringify slot comparisons', () => {
        const count = 40;
        const v1Html = `<section>${Array.from(
            { length: count },
            (_, i) => `<div data-design-param="slot_${i}"><p>Default ${i}</p></div>`,
        ).join('')}</section>`;
        const v1Block = { id: 'grid', title: 'Grid', revision: 1, layerTree: importDesignHtml(v1Html) };
        let seq = 0;
        const placed = placeDesignBlock(v1Block, 'sys', () => `n${++seq}`);
        const rootId = placed.layerTree.roots[0]!;
        const rootNode = placed.layerTree.nodes[rootId]!;
        if (rootNode.kind !== 'element') throw new Error('expected root element');

        // Replace every child with a fresh local node id at the same positional path
        // to trigger the base-parent lookup branch in refreshDesignBlockInstance.
        const mutatedNodes: typeof placed.layerTree.nodes = { ...placed.layerTree.nodes };
        const deleteSubtree = (id: string) => {
            const node = mutatedNodes[id];
            delete mutatedNodes[id];
            if (node?.kind === 'element') {
                for (const childId of node.children) deleteSubtree(childId);
            }
        };
        const newChildren: string[] = [];
        for (let i = 0; i < rootNode.children.length; i += 1) {
            const oldChildId = rootNode.children[i]!;
            const oldChild = mutatedNodes[oldChildId]!;
            if (oldChild.kind !== 'element') continue;
            const localId = `local-div-${i}`;
            const localPId = `local-p-${i}`;
            const localTextId = `local-text-${i}`;
            const oldAttrs = { ...oldChild.attributes };
            deleteSubtree(oldChildId);
            mutatedNodes[localTextId] = { kind: 'text', text: `Edited ${i}` };
            mutatedNodes[localPId] = {
                kind: 'element',
                namespace: 'html',
                tag: 'p',
                children: [localTextId],
                attributes: {},
                styles: {},
            };
            mutatedNodes[localId] = {
                kind: 'element',
                namespace: 'html',
                tag: 'div',
                children: [localPId],
                attributes: oldAttrs,
                styles: { color: 'red' },
            };
            newChildren.push(localId);
        }
        mutatedNodes[rootId] = { ...rootNode, children: newChildren };
        const workTree = { roots: placed.layerTree.roots, nodes: mutatedNodes };

        const v2Html = `<section>${Array.from(
            { length: count },
            (_, i) => `<div data-design-param="slot_${i}"><p>V2 ${i}</p></div>`,
        ).join('')}</section>`;
        const v2Block = { id: 'grid', title: 'Grid', revision: 2, layerTree: importDesignHtml(v2Html) };

        let mapSetCalls = 0;
        const origMapSet = Map.prototype.set;
        vi.spyOn(Map.prototype, 'set').mockImplementation(function (this: Map<unknown, unknown>, k: unknown, v: unknown) {
            mapSetCalls += 1;
            return origMapSet.call(this, k, v);
        });
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        const refreshed = refreshDesignBlockInstance(workTree, rootId, v2Block, 'sys');
        const refreshStringifyCalls = stringifySpy.mock.calls.length;
        const refreshMapSets = mapSetCalls;
        stringifySpy.mockRestore();

        // Exact correctness: all 40 edited slots preserved
        expect(refreshed.preservedSlots).toHaveLength(count);
        const frame = { frameId: 'f', frameRevision: 1, layerTree: workTree, stylesheet: '', styles: {} };
        const edited = editLayers(frame, refreshed.operations, 2);
        expect(Object.values(edited.frame.layerTree.nodes)).toContainEqual({ kind: 'text', text: 'Edited 0' });
        expect(Object.values(edited.frame.layerTree.nodes)).toContainEqual({ kind: 'text', text: `Edited ${count - 1}` });

        // Cost contracts:
        // On HEAD: JSON.stringify is called 172 times (base + 4 * 40 slot deep-equals); after: 12 constant calls (0 slot deep-equals).
        expect(refreshStringifyCalls).toBeLessThanOrEqual(20);
        // On HEAD: nodePaths(base.tree) runs 41x over ~121 nodes => ~5,000+ Map.set calls; after: O(N) (< 1,200).
        expect(refreshMapSets).toBeLessThan(1200);
    });

    it('previewList reads preview-source rows through one Collection query without a per-row get, newest first', async () => {
        let getCalls = 0;
        let queryCalls = 0;
        const selectedHeaderRequests: string[][] = [];
        const items = Array.from({ length: 12 }, (_, index) => ({
            artifactId: `preview-${index}`,
            ownerAccountId: 'acct-1', access: 'owner', publicAudience: 'none',
            headerVersion: 1, seq: index + 1, createdAt: 1000 + index * 10, updatedAt: 1000 + index * 10,
            header: { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1 },
        }));
        const associations = new Map<string, { id: string; workArtifactId: string }>(
            items.map((item, index) => [
                item.artifactId,
                { id: item.artifactId, workArtifactId: index % 2 === 0 ? 'work-1' : 'other-work' },
            ]),
        );
        const plugin = definePlugin({
            id: DESIGN_PLUGIN_ID,
            version: '0.0.0',
            hostAccess: { required: [designAccountStorageAccess] },
            actions: { [DESIGN_ACTION_IDS.previewList]: designPreviewActions[DESIGN_ACTION_IDS.previewList] },
            accountCollections: { [designPreviewSources.id]: designPreviewSources },
        });
        const actions = {
            async execute(id: string, value: JsonValue) {
                if (id !== 'artifact.list') throw new Error(`Unexpected action ${id}`);
                const { artifactIds } = ArtifactActionInputSchemasV1['artifact.list'].parse(value);
                if (!artifactIds) return ArtifactActionOutputSchemasV1[id].parse({ items });
                selectedHeaderRequests.push([...artifactIds]);
                const selectedIds = new Set(artifactIds);
                return ArtifactActionOutputSchemasV1[id].parse({ items: items.filter((item) => selectedIds.has(item.artifactId)) });
            },
        } as unknown as ActionsService;
        const storage = {
            account: {
                kv: { async get() { return null; } },
                collection: () => ({
                    async get() {
                        getCalls += 1;
                        return null;
                    },
                    async query(request: { order: 'asc' | 'desc'; limit?: number }) {
                        queryCalls += 1;
                        const rows = [...associations.values()].map((value) => ({ revision: 1, value }));
                        if (request.order === 'desc') rows.reverse();
                        return { rows: request.limit === undefined ? rows : rows.slice(0, request.limit) };
                    },
                }),
            },
        } as unknown as StorageService;

        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { actions, storage } });
        try {
            const result = await kit.invokeAction(
                DESIGN_ACTION_IDS.previewList,
                { ref: { serverId: 'home', artifactId: 'work-1' } },
                { accountScope: { serverId: 'home', accountId: 'acct-1' }, surface: 'ui' },
            ) as { previews: Array<{ artifactId: string }> };

            expect(result.previews.map((p) => p.artifactId)).toEqual([
                'preview-10', 'preview-8', 'preview-6', 'preview-4', 'preview-2', 'preview-0',
            ]);
            expect(selectedHeaderRequests).toHaveLength(1);
            expect(selectedHeaderRequests[0]).toHaveLength(6);
            expect(new Set(selectedHeaderRequests[0])).toEqual(new Set(result.previews.map((preview) => preview.artifactId)));
            // One query reads every association; the per-row get (the old N+1) is never issued.
            expect(queryCalls).toBe(1);
            expect(getCalls).toBe(0);
        } finally {
            await kit.dispose();
        }
    });

    it('DESIGN_COLLECTION_MIGRATIONS reuses a module-hoisted Zod schema across rows', () => {
        const migration = DESIGN_COLLECTION_MIGRATIONS['preview-sources'][0];
        let last: unknown;
        // Run 200 migrations and assert zero per-row schema construction in source
        for (let i = 0; i < 200; i += 1) {
            last = migration.migrate({ id: `p-${i}`, workArtifactId: `w-${i}` }, { currentRevision: 1 });
        }
        expect(last).toEqual({ id: 'p-199', workArtifactId: 'w-199' });
        expect(migration.migrate.toString()).not.toContain('z.strictObject');
    });
});
