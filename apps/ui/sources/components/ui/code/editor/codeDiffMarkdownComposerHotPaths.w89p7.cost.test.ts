import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSyncConflictInspectRpcResultV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import type { MarketplaceCatalogDiscoveryV1 } from '@happier-dev/protocol/marketplace';

import {
    buildEditorChangeMarkers,
    rederiveEditorChangeMarkers,
} from './editorChangeMarkers';
import {
    buildReviewedWorkspaceSyncResolution,
    isReviewedWorkspaceSyncResolutionCurrent,
} from '@/sync/domains/sessionHandoff/workspaceSyncConflictReviewModel';
import {
    serializeMarkdownTableAlignedText,
    serializeMarkdownTableHtml,
} from '@/components/markdown/table/serializeMarkdownTable';
import { buildProseChangedLines } from '@/components/ui/code/diff/prose/proseChangedWords';
import { buildRecipientMultiSelectModel } from '@/components/sessions/agentInput/routing/recipientMultiSelectModel';
import {
    findStoreDiscoverCategory,
    findStoreDiscoverJob,
} from '@/components/store/discover/storeDiscoverModel';

describe('W89-P7 code/diff, markdown, sync-conflict & composer/store hot-path cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('W7: rederiveEditorChangeMarkers avoids per-marker draftLines.slice allocations and O(M*E) edit scans', () => {
        const blockCount = 120;
        const seedLines: string[] = [];
        const diffChunks: string[] = [
            'diff --git a/file.ts b/file.ts',
            '--- a/file.ts',
            '+++ b/file.ts',
        ];
        for (let i = 0; i < blockCount; i += 1) {
            const baseLine = i * 5 + 1;
            seedLines.push(
                `const a${i} = ${i};`,
                `const b${i} = ${i};`,
                `const changed${i} = "new-${i}";`,
                `const c${i} = ${i};`,
                `const d${i} = ${i};`,
            );
            diffChunks.push(
                `@@ -${baseLine + 1},3 +${baseLine + 1},3 @@`,
                ` const b${i} = ${i};`,
                `-const changed${i} = "old-${i}";`,
                `+const changed${i} = "new-${i}";`,
                ` const c${i} = ${i};`,
            );
        }
        const seedText = `${seedLines.join('\n')}\n`;
        const draftLines = [...seedLines];
        for (let i = 0; i < blockCount; i += 2) {
            draftLines[i * 5 + 3] = `const c${i} = ${i + 1000};`;
        }
        const draftText = `${draftLines.join('\n')}\n`;
        const markers = buildEditorChangeMarkers('file.ts', 'unstaged', `${diffChunks.join('\n')}\n`);
        expect(markers.length).toBe(blockCount);

        const joinSpy = vi.spyOn(Array.prototype, 'join');
        let rederived: ReturnType<typeof rederiveEditorChangeMarkers> = null;
        let joinCalls = 0;
        try {
            rederived = rederiveEditorChangeMarkers(seedText, draftText, markers);
            joinCalls = joinSpy.mock.calls.length;
        } finally {
            joinSpy.mockRestore();
        }
        expect(rederived).not.toBeNull();
        expect(rederived!.length).toBe(blockCount);
        // Line-by-line comparison avoids calling `draftLines.slice(...).join('')` + `hunk.lines...join('')` per marker (240+ join calls on HEAD).
        expect(joinCalls).toBeLessThanOrEqual(5);
    });

    it('W8: workspaceSyncConflictReviewModel avoids O(T*E) and O(A^2*P^2) scans', () => {
        const endpointCount = 60;
        let endpointIdReads = 0;
        const endpoints = Array.from({ length: endpointCount }, (_, i) => {
            const workspaceRefId = `ws-${i}`;
            const observation = {
                kind: 'file' as const,
                digest: i.toString(16).padStart(40, '0'),
                executable: false,
                size: 100 + i,
            };
            const ep = {
                workspaceRefId,
                outcome: 'observed' as const,
                observation,
                selections: [],
            };
            Object.defineProperty(ep, 'workspaceRefId', {
                enumerable: true,
                get() {
                    endpointIdReads += 1;
                    return workspaceRefId;
                },
            });
            return ep;
        });
        const targetIds = Array.from({ length: endpointCount - 1 }, (_, i) => `ws-${i + 1}`);
        const versions = endpoints.map((ep, i) => ({
            entry: ep.observation,
            endpointWorkspaceRefIds: [`ws-${i}`],
        }));
        const propagation = Array.from({ length: 30 }, (_, i) => `prop-${i}`);
        const preservationOptions = targetIds.map((wsId, idx) => ({
            status: 'available' as const,
            source: {
                workspaceRefId: wsId,
                expected: endpoints[idx + 1]!.observation,
            },
            destination: {
                workspaceRefId: wsId,
                path: `conflict-copy-${idx}.txt`,
                expected: { kind: 'missing' as const },
            },
            consequence: {
                propagatingToWorkspaceRefIds: propagation,
            },
        }));

        const inspection = {
            controllerMachineId: 'machine-1',
            hubWorkspaceRefId: 'ws-0',
            path: 'notes.md',
            endpoints,
            versions,
            preservationOptions,
            coverage: { complete: true },
        } as unknown as WorkspaceSyncConflictInspectRpcResultV1;

        const includesSpy = vi.spyOn(Array.prototype, 'includes');
        let resolved: ReturnType<typeof buildReviewedWorkspaceSyncResolution> = null;
        let isCurrent = false;
        let includesCalls = 0;
        try {
            resolved = buildReviewedWorkspaceSyncResolution({
                inspection,
                sourceWorkspaceRefId: 'ws-0',
                selectedTargetWorkspaceRefIds: targetIds,
                relationshipIds: ['rel-1'],
                strategy: 'keep_both',
            });
            if (resolved) {
                isCurrent = isReviewedWorkspaceSyncResolutionCurrent(inspection, resolved);
            }
            includesCalls = includesSpy.mock.calls.length;
        } finally {
            includesSpy.mockRestore();
        }
        expect(resolved).not.toBeNull();
        expect(isCurrent).toBe(true);
        // Indexed lookup reads each endpoint once per build (2 builds = ~120–240 reads, vs 60*60*2 = 7,200+).
        expect(endpointIdReads).toBeLessThanOrEqual(endpointCount * 8);
        expect(includesCalls).toBe(0);
    });

    it('W9: serializeMarkdownTable avoids per-cell regex tests on ASCII tables and proseChangedWords avoids split-per-part chains', () => {
        const table = {
            headers: ['Name', 'Status', 'Duration', 'Tokens'],
            alignments: ['left', 'center', 'right', 'right'] as const,
            rows: Array.from({ length: 200 }, (_, i) => [
                `Task ${i}`,
                i % 2 === 0 ? 'passed' : 'running',
                `${i * 10}ms`,
                `${1000 + i}`,
            ]),
        };
        const regexTestSpy = vi.spyOn(RegExp.prototype, 'test');
        let aligned = '';
        let html: ReturnType<typeof serializeMarkdownTableHtml> | null = null;
        let regexTestCalls = 0;
        try {
            aligned = serializeMarkdownTableAlignedText(table);
            html = serializeMarkdownTableHtml(table);
            regexTestCalls = regexTestSpy.mock.calls.length;
        } finally {
            regexTestSpy.mockRestore();
        }
        expect(aligned).toContain('Task 199');
        expect(html).not.toBeNull();
        expect(html!.html).toContain('>Task 199</td>');
        // ASCII displayWidth fast-path uses charCode loop instead of RegExp.test on every cell (804+ calls on HEAD).
        expect(regexTestCalls).toBeLessThanOrEqual(10);

        const baseLines = Array.from({ length: 300 }, (_, i) => `Unchanged line number ${i} with sample prose words.`);
        const sideLines = [...baseLines];
        sideLines[150] = 'Changed line number 150 with updated prose words.';
        const baseText = baseLines.join('\n');
        const sideText = sideLines.join('\n');
        const splitSpy = vi.spyOn(String.prototype, 'split');
        let changed: ReturnType<typeof buildProseChangedLines> = [];
        let splitCalls = 0;
        try {
            changed = buildProseChangedLines(baseText, sideText);
            splitCalls = splitSpy.mock.calls.length;
        } finally {
            splitSpy.mockRestore();
        }
        expect(changed.length).toBe(1);
        expect(changed[0]!.some((run) => run.changed && run.text.includes('Changed'))).toBe(true);
        expect(splitCalls).toBe(0);
    });

    it('W10: recipientMultiSelectModel calls key() once per entry and storeDiscoverModel avoids projecting unreferenced catalog items', () => {
        const targets = Array.from({ length: 80 }, (_, i) => ({
            id: `t-${i}`,
            label: `Target ${i}`,
            recipient: { id: `r-${i}` },
        }));
        const recipients = targets.slice(0, 40).map((t) => t.recipient);
        let keyCalls = 0;
        const onChange = vi.fn();
        const model = buildRecipientMultiSelectModel({
            targets,
            recipients,
            key: (recipient) => {
                keyCalls += 1;
                return recipient.id;
            },
            onChange,
        });
        expect(model.selectedIds.length).toBe(40);
        // Must call key() once per target + once per recipient (80 + 40 = 120), not 3x each (360).
        expect(keyCalls).toBe(targets.length + recipients.length);

        const findSpy = vi.spyOn(Array.prototype, 'find');
        let findCalls = 0;
        try {
            model.toggle('t-10');
            findCalls = findSpy.mock.calls.length;
        } finally {
            findSpy.mockRestore();
        }
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(findCalls).toBe(0);

        // Store discover single-category and single-job lookups must not project or JSON.stringify all 400 catalog items.
        const itemCount = 400;
        const items = Array.from({ length: itemCount }, (_, i) => ({
            id: `item-${i}`,
            title: `Item ${i}`,
            description: `Description ${i}`,
            reference: {
                type: 'registryItem' as const,
                kind: 'skill' as const,
                sourceId: 'src-1',
                itemId: `item-${i}`,
            },
        }));
        const discovery = {
            v: 1,
            items,
            categories: [
                { id: 'cat-small', title: 'Small Category', items: ['item-5', 'item-10'] },
            ],
            jobs: [
                {
                    id: 'job-small',
                    title: 'Small Job',
                    description: 'Do a small job',
                    glyph: 'sparkle',
                    groups: [{ title: 'Group 1', items: ['item-5', 'item-10'] }],
                },
            ],
        } as unknown as MarketplaceCatalogDiscoveryV1;

        let unreferencedReads = 0;
        const unreferencedRef = items[300]!.reference;
        Object.defineProperty(items[300]!, 'reference', {
            enumerable: true,
            get() {
                unreferencedReads += 1;
                return unreferencedRef;
            },
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        let category: ReturnType<typeof findStoreDiscoverCategory> = null;
        let job: ReturnType<typeof findStoreDiscoverJob> = null;
        let stringifyCalls = 0;
        try {
            category = findStoreDiscoverCategory([{ sourceId: 'src-1', discovery }], 'cat-small');
            job = findStoreDiscoverJob([{ sourceId: 'src-1', discovery }], 'job-small');
            stringifyCalls = stringifySpy.mock.calls.length;
        } finally {
            stringifySpy.mockRestore();
        }
        expect(category?.items.length).toBe(2);
        expect(job?.ways).toBe(2);
        // Unreferenced catalog items must never be projected; only storeEditorialGroupKey uses JSON.stringify (<= 2 vs 801 on HEAD).
        expect(unreferencedReads).toBe(0);
        expect(stringifyCalls).toBeLessThanOrEqual(2);
    });
});
