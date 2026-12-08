import { describe, expect, it, vi } from 'vitest';

import type { CorpusQualifiedObservationV1 } from '../corpus/fold/qualify.js';
import {
    TRIAGE_TESTKIT_SOURCE,
    testkitEntryRef,
    testkitLocator,
    testkitPresentOutcome,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import {
    MAX_TRIAGE_LIST_WINDOW_ROWS_V1,
    TRIAGE_LIST_DEFAULT_LENS_V1,
    createTriageListFoldBaselineV1,
    createTriageListLensMatcherV1,
    foldTriageListWindow,
    type SurfaceFilterSelectionV1,
    type TriageListLaneV1,
    type TriageListLensV1,
} from '../projection/listWindow.js';
import { createTriageListWindowStore } from '../projection/listWindowStore.js';
import {
    createNoPersistenceTriageFixture,
    NO_PERSISTENCE_EXTERNAL_INSTANCE_IDS,
} from '../projection/noPersistence.test-support.js';

const INSTANCE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_INSTANCE_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_SOURCE = Object.freeze({ pluginId: 'happier.example.tracker', localId: 'example-issues' });

function makeObservations(count: number): CorpusQualifiedObservationV1[] {
    return Array.from({ length: count }, (_, index) => ({
        entryRef: testkitEntryRef({
            source: index % 2 === 0 ? TRIAGE_TESTKIT_SOURCE : OTHER_SOURCE,
            kindId: index % 3 === 0 ? 'issue' : 'pull_request',
            collisionScope: `org/repo-${index % 20}`,
            entryId: String(index + 1),
        }),
        sourceInstanceId: index % 2 === 0 ? INSTANCE_ID : OTHER_INSTANCE_ID,
        observedAtMs: 1_760_000_000_000 + index,
        outcome: testkitPresentOutcome({
            snapshot: testkitSnapshot({
                title: `Entry ${index + 1} alpha beta`,
                scopeLabel: `org/repo-${index % 20}`,
                scopeUnitId: `unit-${index % 20}`,
                labels: [`label-${index % 15}`, 'shared'],
                createdAtMs: 1_760_000_000_000 + index,
            }),
        }),
    }));
}

function makeLanes(): TriageListLaneV1[] {
    return [
        {
            source: TRIAGE_TESTKIT_SOURCE,
            sourceInstanceId: INSTANCE_ID,
            exhausted: true,
            health: { kind: 'ok' },
            observedCount: 100,
        },
        {
            source: OTHER_SOURCE,
            sourceInstanceId: OTHER_INSTANCE_ID,
            exhausted: true,
            health: { kind: 'ok' },
            observedCount: 100,
        },
    ];
}

describe('W10-D Triage projection & store hot-path cost contracts', () => {
    it('reuses previousCensus on search/filter re-folds when unfilteredRows and censusCoverage match', () => {
        const count = 200;
        const observations = makeObservations(count);
        const lanes = makeLanes();
        const baseline = createTriageListFoldBaselineV1();

        const initial = foldTriageListWindow({
            observations,
            lanes,
            configuredSourcesStatus: 'complete',
            activeSourceInstanceIds: [INSTANCE_ID, OTHER_INSTANCE_ID],
            lens: { ...TRIAGE_LIST_DEFAULT_LENS_V1, limit: count },
            assembledAtMs: 1_760_000_001_000,
            baseline,
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const queries = ['a', 'al', 'alp', 'alph', 'alpha'];
            for (const [step, query] of queries.entries()) {
                const next = foldTriageListWindow({
                    observations,
                    lanes,
                    configuredSourcesStatus: 'complete',
                    activeSourceInstanceIds: [INSTANCE_ID, OTHER_INSTANCE_ID],
                    lens: { ...TRIAGE_LIST_DEFAULT_LENS_V1, query, limit: count },
                    assembledAtMs: 1_760_000_002_000 + step,
                    baseline,
                });
                expect(next.facetCensus).toBe(initial.facetCensus);
            }
            // Without census reuse, each keystroke rebuilds facetCensus (~4N-5N JSON.stringify calls -> ~5,000+ total).
            // With census reuse, only observation grouping calls triageEntryRowKey (N per fold = 1,000 total).
            expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(count * queries.length + 50);
        } finally {
            stringifySpy.mockRestore();
        }

        // Invalidation check: coverage change must rebuild facetCensus with updated coverage.
        const partial = foldTriageListWindow({
            observations,
            lanes,
            configuredSourcesStatus: 'truncated',
            activeSourceInstanceIds: [INSTANCE_ID, OTHER_INSTANCE_ID],
            lens: { ...TRIAGE_LIST_DEFAULT_LENS_V1, query: 'alpha', limit: count },
            assembledAtMs: 1_760_000_010_000,
            baseline,
        });
        expect(partial.facetCensus).not.toBe(initial.facetCensus);
        expect(partial.facetCensus.coverage).toBe('partial');

        // Invalidation check: row change must rebuild facetCensus with new label.
        const updatedObservations = [...observations];
        updatedObservations[0] = {
            ...updatedObservations[0]!,
            observedAtMs: 1_760_000_020_000,
            outcome: testkitPresentOutcome({
                snapshot: testkitSnapshot({
                    title: 'Entry 1 alpha beta',
                    scopeLabel: 'org/repo-0',
                    scopeUnitId: 'unit-0',
                    labels: ['brand-new-label'],
                    createdAtMs: 1_760_000_000_000,
                }),
            }),
        };
        const afterRowUpdate = foldTriageListWindow({
            observations: updatedObservations,
            lanes,
            configuredSourcesStatus: 'truncated',
            activeSourceInstanceIds: [INSTANCE_ID, OTHER_INSTANCE_ID],
            lens: { ...TRIAGE_LIST_DEFAULT_LENS_V1, query: 'alpha', limit: count },
            assembledAtMs: 1_760_000_020_000,
            baseline,
        });
        expect(afterRowUpdate.facetCensus.labels).toContain('brand-new-label');
    });

    it('pre-compiles Set/Map lookups in createTriageListLensMatcherV1 instead of linear per-row scans', () => {
        const count = 200;
        const observations = makeObservations(count);
        const initial = foldTriageListWindow({
            observations,
            lanes: makeLanes(),
            configuredSourcesStatus: 'complete',
            activeSourceInstanceIds: [INSTANCE_ID, OTHER_INSTANCE_ID],
            lens: { ...TRIAGE_LIST_DEFAULT_LENS_V1, limit: count },
            assembledAtMs: 1_760_000_001_000,
        });

        const filters: SurfaceFilterSelectionV1 = {
            sources: [
                ...Array.from({ length: 50 }, (_, i) => ({
                    source: { pluginId: 'other.plugin', localId: `src-${i}` },
                })),
                { source: TRIAGE_TESTKIT_SOURCE, sourceInstanceId: INSTANCE_ID },
            ],
            types: [
                ...Array.from({ length: 50 }, (_, i) => ({
                    source: { pluginId: 'other.plugin', localId: `src-${i}` },
                    kindId: 'other',
                })),
                { source: TRIAGE_TESTKIT_SOURCE, kindId: 'issue' },
            ],
            scopes: [
                ...Array.from({ length: 50 }, (_, i) => ({
                    source: TRIAGE_TESTKIT_SOURCE,
                    sourceInstanceId: INSTANCE_ID,
                    unitId: `missing-unit-${i}`,
                })),
                { source: TRIAGE_TESTKIT_SOURCE, sourceInstanceId: INSTANCE_ID, unitId: 'unit-0' },
            ],
            labels: [
                ...Array.from({ length: 100 }, (_, i) => `missing-label-${i}`),
                'label-0',
            ],
            states: ['open'],
            attention: ['none', 'suggested', 'required'],
        };

        const lens: Pick<TriageListLensV1, 'query' | 'filters' | 'releasedClaimVersions'> = {
            query: '',
            filters,
        };
        const matcher = createTriageListLensMatcherV1(lens);

        const includesSpy = vi.spyOn(Array.prototype, 'includes');
        let matched = 0;
        let includesCalls = 0;
        try {
            for (const row of initial.rows) {
                if (matcher(row, ['entry', 'alpha', 'beta'])) matched += 1;
            }
            includesCalls = includesSpy.mock.calls.length;
        } finally {
            includesSpy.mockRestore();
        }
        expect(matched).toBeGreaterThan(0);
        // Pre-compiled Sets avoid per-row Array.prototype.includes scans (was 410 calls).
        expect(includesCalls).toBe(0);
    });

    it('short-circuits identical row/entryRef checks in listWindowStore publish without calling JSON.stringify', async () => {
        const [sourceInstanceId] = NO_PERSISTENCE_EXTERNAL_INSTANCE_IDS;
        const fixture = createNoPersistenceTriageFixture({ sourceInstanceIds: [sourceInstanceId], externalOnly: true });
        const count = MAX_TRIAGE_LIST_WINDOW_ROWS_V1;
        const nowMs = 1_760_000_000_000;

        fixture.setScan(async () => ({
            kind: 'complete',
            evidence: { kind: 'walkFinished' },
            observations: Array.from({ length: count }, (_, index) => ({
                kind: 'present' as const,
                localRef: { kindId: 'pull-request', collisionScope: 'example/repository', entryId: String(index + 1) },
                locator: testkitLocator(),
                snapshot: testkitSnapshot({
                    title: `Item ${index + 1}`,
                    createdAtMs: nowMs + index,
                }),
                viewer: testkitViewer(),
                sourceUpdatedAtMs: nowMs + index,
            })),
        }));

        const store = createTriageListWindowStore({
            readEntries: fixture.readEntries,
            nowMs: () => nowMs + count + 1,
            initialLens: { ...TRIAGE_LIST_DEFAULT_LENS_V1, limit: count },
        });

        try {
            await store.refresh('view');
            expect(store.getSnapshot().window?.rows.length).toBe(count);

            const stringifySpy = vi.spyOn(JSON, 'stringify');
            try {
                // Trigger publish() with snapshotChanged=true while window.rows are identical references.
                store.setSourceMachineReadiness({ pending: false, ready: false });
                store.setSourceMachineReadiness({ pending: false, ready: true });
                // Without identity short-circuit, publish() calls triageEntryRowKey 2*N times per publish.
                expect(stringifySpy.mock.calls.length).toBe(0);
            } finally {
                stringifySpy.mockRestore();
            }
        } finally {
            store.dispose();
        }
    });
});
