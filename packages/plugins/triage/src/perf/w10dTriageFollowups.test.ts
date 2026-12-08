import { describe, expect, it, vi } from 'vitest';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import {
    TRIAGE_TESTKIT_SOURCE,
    testkitEntryRef,
    testkitObservation,
    testkitPresentOutcome,
    testkitSnapshot,
} from '../corpus/testkit/observations.test-support.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../internalTasks/contribution.js';
import { deriveTriageComposerEntryAttachmentKey } from '../composer/attachmentValue.js';
import type { TriageAttachedEntryV1 } from '../composer/attachedEntries.js';
import { buildTriagePickerView, type TriagePickerCorpusFactsV1, type TriagePickerCorpusRowV1 } from '../composer/pickerModel.js';
import {
    foldTriageListWindow,
    TRIAGE_LIST_DEFAULT_LENS_V1,
    triageEntryRowKey,
} from '../projection/listWindow.js';
import { createTriageListWindowStore } from '../projection/listWindowStore.js';
import {
    groupLaneObservationsFromWire,
    laneObservationsFromWire,
    toTriageListWireRows,
} from '../projection/listWindowWire.js';
import { planTriageListItemsV1 } from '../ui/list/sections.js';
import * as taskGroupMembership from '../ui/list/taskGroupMembership.js';
import { buildTriageRouteSubPathV1, readTriageRouteLensV1 } from '../ui/navigation/location.js';
import { applyTriageSettledSubPathV1, type TriageRouteRowIndexV1 } from '../ui/shell/settledLocation.js';
import { TRIAGE_SURFACE_INITIAL_STATE_V1 } from '../ui/state/surface.js';
import type { TriageListEntriesResultV1 } from '../actions/listEntriesProtocol.js';
import type { TriageListDisplayRowV1 } from '../ui/marks/pinnedRows.js';

const INSTANCE_ID = '11111111-1111-4111-8111-111111111111';

describe('W10-D Triage follow-up cost contracts', () => {
    it('1B: buildTriagePickerView indexes attached entries once in O(N + A) instead of O(N * A)', () => {
        const rowCount = 200;
        const attachedCount = 50;
        const rows: TriagePickerCorpusRowV1[] = Array.from({ length: rowCount }, (_, i) => {
            const entryRef = testkitEntryRef({ entryId: String(i + 1) });
            const title = `Picker entry ${i + 1}`;
            return {
                entryRef,
                title,
                scopeLabel: 'org/repo',
                identifierLabel: `#${i + 1}`,
                lifecycleLabel: 'Open',
                search: [title.toLowerCase(), 'org/repo', `#${i + 1}`, entryRef.entryId],
                locator: null,
                instance: { kind: 'selected', sourceInstanceId: INSTANCE_ID },
            };
        });

        let keyReads = 0;
        const attached: TriageAttachedEntryV1[] = Array.from({ length: attachedCount }, (_, i) => {
            // Attach the last 50 rows so linear scans walk through all 50 for the first 150 rows.
            const ref = rows[rowCount - attachedCount + i]!.entryRef;
            const actualKey = deriveTriageComposerEntryAttachmentKey(ref);
            const record: TriageAttachedEntryV1 = {
                instanceId: `att-${i}`,
                get key() {
                    keyReads += 1;
                    return actualKey;
                },
                identity: {
                    entryRef: ref,
                    sourceInstance: { source: ref.source, sourceInstanceId: INSTANCE_ID },
                },
                availability: { kind: 'available' },
                presentation: { title: `Picker entry ${rowCount - attachedCount + i + 1}` },
            };
            return record;
        });

        const facts: TriagePickerCorpusFactsV1 = {
            configuredSourceInstanceCount: 1,
            rows,
            coverage: 'complete',
            freshness: { kind: 'current' },
            refreshRunning: false,
            health: [],
            pacingBlock: null,
        };

        const view = buildTriagePickerView({ facts, query: '', attached });
        expect(view.rows).toHaveLength(rowCount);
        expect(view.rows[0]!.attachment).toEqual({ kind: 'notAttached' });
        expect(view.rows[rowCount - 1]!.attachment).toEqual({
            kind: 'attached',
            instanceId: `att-${attachedCount - 1}`,
        });
        // O(N + A): each attached record's key is read once to build the Map, not N times.
        expect(keyReads).toBeLessThanOrEqual(attachedCount);
    });

    it('2: taskGroupMembership collapses 5 status group scans into 1 single-pass bucket loop', () => {
        const capability = INTERNAL_TASK_DESCRIPTOR_V1.kinds[0]!.taskCapabilities!;
        const count = 200;
        const observations = Array.from({ length: count }, (_, i) => ({
            ...testkitObservation({
                observedAtMs: 1_760_000_000_000 + i,
                outcome: testkitPresentOutcome({
                    snapshot: testkitSnapshot({
                        title: `Task ${i + 1}`,
                    }),
                }),
            }),
            entryRef: testkitEntryRef({ kindId: 'task', entryId: String(i + 1) }),
        }));
        const rows = foldTriageListWindow({
            observations,
            lanes: [],
            configuredSourcesStatus: 'complete',
            activeSourceInstanceIds: [INSTANCE_ID],
            lens: TRIAGE_LIST_DEFAULT_LENS_V1,
            assembledAtMs: 1_760_000_000_500,
        }).rows;
        const items = planTriageListItemsV1({
            rows,
            pins: [],
            workflowSubjectOf: () => 'issue',
            tasks: {
                audience: 'everyone',
                isTask: () => true,
                hasSessions: () => false,
                capabilitiesOf: () => capability,
            },
        });

        let itemReads = 0;
        const trackedItems = new Proxy(items, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                    itemReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        const groups = [
            { key: 'started' as const, title: 'In progress' },
            { key: 'unstarted' as const, title: 'To do' },
            { key: 'backlog' as const, title: 'Backlog' },
            { key: 'completed' as const, title: 'Done' },
            { key: 'canceled' as const, title: 'Canceled' },
        ];
        const vocabulary = { verb: 'Change status', unavailableReason: 'Use the status menu.' };

        const assigned = taskGroupMembership.assignTriageTaskStatusGroups(groups, trackedItems, vocabulary);

        expect(assigned).toHaveLength(5);
        expect(items.length).toBeGreaterThan(0);
        // Single pass: items.length item reads, NOT 5 * items.length.
        expect(itemReads).toBe(items.length);

        // Exact semantic parity with single-group helper.
        for (let i = 0; i < groups.length; i += 1) {
            expect(assigned[i]).toEqual(
                taskGroupMembership.assignTriageTaskStatusGroup(groups[i]!, items, vocabulary),
            );
        }
    });

    it('3A: applyTriageSettledSubPathV1 looks up located entry in O(1) via rowsByKey.get instead of scanning rowsByKey.values', () => {
        const count = 300;
        const rowsByKey = new Map<string, Readonly<{ sectionId: string; row: TriageListDisplayRowV1 }>>();
        let targetRef!: TriageEntryRefV1;
        for (let i = 0; i < count; i += 1) {
            const entryRef = testkitEntryRef({ entryId: String(i + 1) });
            const key = triageEntryRowKey(entryRef);
            if (i === 249) targetRef = entryRef;
            rowsByKey.set(key, {
                sectionId: 'everythingElse',
                row: {
                    key,
                    entryRef,
                    sourceInstanceId: INSTANCE_ID,
                    materialized: true,
                    pinned: false,
                    title: `Row ${i + 1}`,
                    scopeLabel: 'org/repo',
                    identifierLabel: `#${i + 1}`,
                    lifecycleLabel: 'Open',
                    sortAtMs: 1_760_000_000_000 + i,
                    attention: null,
                    presence: { kind: 'present', observedAtMs: 1_760_000_000_000 + i },
                    observedByCount: 1,
                } as unknown as TriageListDisplayRowV1,
            });
        }

        const valuesSpy = vi.spyOn(rowsByKey, 'values');
        const getSpy = vi.spyOn(rowsByKey, 'get');
        const subPath = buildTriageRouteSubPathV1({
            ...readTriageRouteLensV1(TRIAGE_SURFACE_INITIAL_STATE_V1),
            selection: targetRef,
        });

        const settled = applyTriageSettledSubPathV1({
            candidate: TRIAGE_SURFACE_INITIAL_STATE_V1,
            previous: TRIAGE_SURFACE_INITIAL_STATE_V1,
            subPath,
            rowsByKey: rowsByKey as TriageRouteRowIndexV1,
        });

        expect(settled.selection).toEqual({
            sectionId: 'everythingElse',
            entryRef: targetRef,
            sourceInstanceId: INSTANCE_ID,
        });
        expect(valuesSpy).toHaveBeenCalledTimes(0);
        expect(getSpy).toHaveBeenCalledTimes(1);
    });

    it('4: listWindowStore rehydrates wire observations in one O(N) pass instead of O(M * N) per-source scans', async () => {
        const sourceCount = 12;
        const rowCount = 120;
        const sourceIds = Array.from(
            { length: sourceCount },
            (_, i) => `11111111-1111-4111-8111-${String(i + 1).padStart(12, '0')}`,
        );
        const lanes = sourceIds.map((sourceInstanceId) => ({
            sourceInstanceId,
            source: TRIAGE_TESTKIT_SOURCE,
            health: { kind: 'walkFinished' as const },
            exhausted: true,
        }));
        const observations = Array.from({ length: rowCount }, (_, i) => {
            const sourceInstanceId = sourceIds[i % sourceCount]!;
            return {
                ...testkitObservation({
                    sourceInstanceId,
                    observedAtMs: 1_760_000_000_000 + i,
                    outcome: testkitPresentOutcome({
                        snapshot: testkitSnapshot({
                            title: `Wire entry ${i + 1}`,
                            createdAtMs: 1_760_000_000_000 + i,
                        }),
                    }),
                }),
                entryRef: testkitEntryRef({ entryId: String(i + 1) }),
            };
        });
        const folded = foldTriageListWindow({
            observations,
            lanes,
            configuredSourcesStatus: 'complete',
            activeSourceInstanceIds: sourceIds,
            lens: TRIAGE_LIST_DEFAULT_LENS_V1,
            assembledAtMs: 1_760_000_001_000,
        });
        const wireRows = toTriageListWireRows(folded);
        let rowReads = 0;
        const trackedWireRows = new Proxy(wireRows, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                    rowReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        const wireResult: TriageListEntriesResultV1 = {
            v: 1,
            configuredSources: sourceIds.map((sourceInstanceId) => ({
                sourceInstanceId,
                configurationRowId: sourceInstanceId,
                source: TRIAGE_TESTKIT_SOURCE,
                available: true,
            })),
            configuredSourcesStatus: 'complete',
            window: {
                v: 1,
                rows: trackedWireRows,
                lanes,
                coverage: 'complete',
                assembledAtMs: 1_760_000_001_000,
            },
        };

        // Direct unit check: groupLaneObservationsFromWire scans wireRows once (1 * N = 56), not M * N = 672.
        const grouped = groupLaneObservationsFromWire(wireResult);
        expect(rowReads).toBe(wireRows.length);
        for (const sourceId of sourceIds) {
            expect(grouped.get(sourceId) ?? []).toEqual(laneObservationsFromWire(wireResult, sourceId));
        }

        // Mixed-batch listWindowStore check (explicit sort queries all M sources in one wire batch).
        let mixedBatchRowReads = 0;
        const store = createTriageListWindowStore({
            lens: { ...TRIAGE_LIST_DEFAULT_LENS_V1, sort: { field: 'updated', direction: 'desc' } },
            readEntries: async () => {
                rowReads = 0;
                return wireResult;
            },
            nowMs: () => 1_760_000_002_000,
        });

        await store.refresh('manual');
        mixedBatchRowReads = rowReads;
        const projected = store.getSnapshot().window;
        expect(projected?.rows).toHaveLength(wireRows.length);
        // 1 * N for orderedEntryKeys + 1 * N for groupLaneObservationsFromWire = 2 * N (112),
        // NOT (M + 1) * N = 13 * 56 = 728.
        expect(mixedBatchRowReads).toBe(wireRows.length * 2);
    });
});
