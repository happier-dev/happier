import { describe, expect, it, vi } from 'vitest';
import type { PluginUiTargetedContributionsV1 } from '@happier-dev/plugin-sdk/ui';
import * as triageProtocol from '@happier-dev/triage-protocol/v1';
import {
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
    TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
    type TriageEntryRefV1,
    type TriageSourceDescriptorV1,
} from '@happier-dev/triage-protocol/v1';

import { CORPUS_LANE } from '../corpus/fold/lane.js';
import {
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import {
    TRIAGE_LIST_NO_FILTERS_V1,
    triageEntryRowKey,
    triageFacetScopeKeyV1,
    type TriageListRowV1,
} from '../projection/listWindow.js';
import type { TriageListWindowSnapshotV1 } from '../projection/listWindowStore.js';
import {
    resolveTriageSourceDescriptorV1,
    resolveTriageSourceKindGlyphV1,
    resolveTriageSourceWorkflowSubjectV1,
} from '../ui/detail/sourceSurface.js';
import { planTriageFilterFacetsV1 } from '../ui/filters/plan.js';
import { projectTriageBulkSelectedEntriesV1 } from '../ui/list/bulkSelectionEntries.js';

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });
const MISSING_SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'missing-forge' });

const VALID_DESCRIPTOR: TriageSourceDescriptorV1 = {
    v: 1,
    purpose: 'triage-source',
    displayName: 'Example Forge',
    kinds: [{
        id: 'pull-request',
        displayName: 'Pull request',
        workflowSubject: 'pullRequest',
    }],
};

function makeTargetedContributions(descriptor: unknown = VALID_DESCRIPTOR): PluginUiTargetedContributionsV1 {
    const protocol = {
        id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
        version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    };
    const contributor = {
        pluginId: SOURCE.pluginId,
        contributionId: SOURCE.localId,
        occurrenceId: 'generation-1',
        sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' },
    };
    return {
        target: {
            pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
            occurrenceId: 'target-generation-1',
            sourceCustody: { kind: 'development', registeredRootId: 'triage-root' },
        },
        points: [{
            pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
            protocols: [{
                protocol,
                contributions: [{
                    contributor,
                    protocol,
                    descriptor: descriptor as never,
                    operations: [],
                    surfaces: [{
                        point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol },
                        contributor,
                        role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
                        presentation: 'content',
                    }],
                }],
            }],
        }],
    };
}

function makeRow(entryId: string, sourceInstanceId = '11111111-1111-4111-8111-111111111111'): TriageListRowV1 {
    const entryRef: TriageEntryRefV1 = {
        source: SOURCE,
        kindId: 'pull-request',
        collisionScope: 'example/repo',
        entryId,
    };
    const observation = {
        sourceInstanceId,
        observedAtMs: 1_000,
        outcome: {
            kind: 'present' as const,
            locator: testkitLocator(),
            snapshot: testkitSnapshot({ title: `Entry ${entryId}`, scopeLabel: 'example/repo' }),
            viewer: testkitViewer(),
        },
    };
    return {
        entryRef,
        content: observation,
        lane: CORPUS_LANE.open,
        sortAtMs: 1_000,
        presence: { kind: 'present', observedAtMs: 1_000 },
        attention: null,
        selected: { kind: 'selected', sourceInstanceId, reason: 'onlyPresent' },
        observations: [observation],
    };
}

describe('W10-D Triage UI hot-loop cost contracts', () => {
    it('W10-D #1: caches admitTriageSourceDescriptorV1 per immutable targetedContributions snapshot (900 -> 1)', () => {
        const snapshotA = makeTargetedContributions();
        const snapshotB = makeTargetedContributions();
        const entryRef: TriageEntryRefV1 = {
            source: SOURCE,
            kindId: 'pull-request',
            collisionScope: 'example/repo',
            entryId: '42',
        };
        const spy = vi.spyOn(triageProtocol, 'admitTriageSourceDescriptorV1');
        try {
            for (let i = 0; i < 300; i += 1) {
                expect(resolveTriageSourceDescriptorV1(snapshotA, SOURCE)?.displayName).toBe('Example Forge');
                expect(resolveTriageSourceWorkflowSubjectV1(snapshotA, entryRef)).toBe('pullRequest');
                expect(resolveTriageSourceKindGlyphV1(snapshotA, entryRef)).toBeNull();
            }
            expect(spy).toHaveBeenCalledTimes(1);

            // Absent sources cache null without invoking admitTriageSourceDescriptorV1.
            for (let i = 0; i < 50; i += 1) {
                expect(resolveTriageSourceDescriptorV1(snapshotA, MISSING_SOURCE)).toBeNull();
            }
            expect(spy).toHaveBeenCalledTimes(1);

            // A distinct snapshot object admits independently.
            expect(resolveTriageSourceDescriptorV1(snapshotB, SOURCE)?.displayName).toBe('Example Forge');
            expect(spy).toHaveBeenCalledTimes(2);
        } finally {
            spy.mockRestore();
        }
    });

    it('W10-D #2 (projection): projectTriageBulkSelectedEntriesV1 skips row indexing when keys is empty', () => {
        const rows = Array.from({ length: 200 }, (_, i) => makeRow(`entry-${i}`));
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const empty = projectTriageBulkSelectedEntriesV1({ rows, keys: [] });
            expect(empty.entries).toEqual([]);
            expect(empty.unavailableKeys).toEqual([]);
            expect(stringifySpy).toHaveBeenCalledTimes(0);
        } finally {
            stringifySpy.mockRestore();
        }
    });

    it('W10-D #3: planTriageFilterFacetsV1 indexes sources & collisionScopes in O(M + S) (<= 600 JSON.stringify on 60 sources + 60 scopes)', () => {
        const configuredSources: TriageListWindowSnapshotV1['configuredSources'] = Array.from({ length: 60 }, (_, i) => ({
            sourceInstanceId: `inst-${i}`,
            configurationRowId: `inst-${i}`,
            source: { pluginId: `happier.source.${i}`, localId: 'items' },
            displayLabel: `Source ${i}`,
            available: true,
            scope: {
                unit: { singularLabel: 'Repo', pluralLabel: 'Repos' },
                projection: {
                    kind: 'page' as const,
                    status: 'complete' as const,
                    selection: { kind: 'selected' as const, unitIds: [`unit-${i}`] },
                    units: [{ id: `unit-${i}`, label: `Repo ${i}`, collisionScope: `org/repo-${i}` }],
                },
            },
        })) as unknown as TriageListWindowSnapshotV1['configuredSources'];

        const censusScopes = Array.from({ length: 60 }, (_, i) => ({
            source: { pluginId: `happier.source.${i}`, localId: 'items' },
            sourceInstanceId: `inst-${i}`,
            collisionScope: i < 30 ? `org/repo-${i}` : `org/extra-${i}`,
        }));
        const scopeNames: Record<string, string> = {};
        for (let i = 0; i < 60; i += 1) {
            const source = { pluginId: `happier.source.${i}`, localId: 'items' };
            scopeNames[triageFacetScopeKeyV1(source, i < 30 ? `org/repo-${i}` : `org/extra-${i}`)] = `Scope ${i}`;
        }

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const plan = planTriageFilterFacetsV1({
                configuredSources,
                facetCensus: {
                    types: [],
                    scopes: censusScopes,
                    scopeNames,
                    labels: [],
                    coverage: 'complete',
                },
                filters: TRIAGE_LIST_NO_FILTERS_V1,
            });
            const calls = stringifySpy.mock.calls.length;
            expect(calls).toBeLessThanOrEqual(600);

            const sourcesFacet = plan.find((facet) => facet.facet === 'sources');
            const scopesFacet = plan.find((facet) => facet.facet === 'scopes');
            expect(sourcesFacet?.options).toHaveLength(60);
            // 60 configured units + 30 non-colliding census scopes (first 30 deduped by collisionScope)
            expect(scopesFacet?.options).toHaveLength(90);
        } finally {
            stringifySpy.mockRestore();
        }
    });
});
