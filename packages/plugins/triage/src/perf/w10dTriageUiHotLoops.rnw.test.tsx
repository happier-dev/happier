// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createPluginUiTestkit,
    createSurfaceContextFixture,
    type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTargetedContributionsV1 } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface, Text } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
    TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
    type TriageEntryRefV1,
} from '@happier-dev/triage-protocol/v1';

import {
    TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1,
    TriageListEntriesResultV1Schema,
} from '../actions/listEntriesProtocol.js';
import { TriageMountedUiInputV1Schema } from '../actions/mountedUiProtocol.js';
import { createTriageMountedUiActionHandler } from '../actions/mountedUi.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import {
    TESTKIT_SOURCE_INSTANCE_ID,
    testkitEntryRef,
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import type { InternalTaskListProjection } from '../internalTasks/listProjection.js';
import * as listWindow from '../projection/listWindow.js';
import * as bulkSelectionEntries from '../ui/list/bulkSelectionEntries.js';
import { useTriageListSessionActivityV1 } from '../ui/list/useListSessionActivity.js';
import { TriageListShell } from '../ui/shell/root.js';
import { createTriageEphemeralSharedScopeFixture } from '../ui/window/ephemeralSharedScope.test-support.js';
import {
    readTriageListWindowSnapshot,
    subscribeToTriageListWindow,
} from '../ui/window/mountedWindow.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
});

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });

function sourceFacts(): PluginUiTargetedContributionsV1 {
    const protocol = {
        id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
        version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    };
    const contributor = {
        pluginId: SOURCE.pluginId,
        contributionId: SOURCE.localId,
        occurrenceId: 'gen-1',
        sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' },
    };
    return {
        target: {
            pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
            occurrenceId: 'target-gen-1',
            sourceCustody: { kind: 'development', registeredRootId: 'triage-root' },
        },
        points: [{
            pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
            protocols: [{
                protocol,
                contributions: [{
                    contributor,
                    protocol,
                    descriptor: {
                        v: 1,
                        purpose: 'triage-source',
                        displayName: 'Example Forge',
                        kinds: [{ id: 'pull-request', displayName: 'Pull request', workflowSubject: 'pullRequest' }],
                    } as never,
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

describe('W10-D Triage UI RNW hot-loop cost contracts', () => {
    it('W10-D #2: bulk selecting K rows invokes projectTriageBulkSelectedEntriesV1 once (O(K), not O(K*N))', async () => {
        const N = 40;
        const entryRefs: TriageEntryRefV1[] = Array.from({ length: N }, (_, i) => ({
            ...testkitEntryRef(),
            source: SOURCE,
            kindId: 'pull-request',
            entryId: `pr-${i}`,
        }));
        const scope = createTriageEphemeralSharedScopeFixture();
        const publishedContexts: Array<{ commands?: ReadonlyArray<{ command: { kind: string; input?: unknown } }> }> = [];
        let fixture!: PluginUiTestkit;
        const shellSurface = defineUiSurface(() => <TriageListShell subPath="/" />);

        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'w10d-bulk-select', mountNonce: 'w10d-bulk-select-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: shellSurface,
                surfaceContext: createSurfaceContextFixture(),
                targetedContributions: sourceFacts(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope }),
                handlers: {
                    publishCurrentUiContext: ({ enrichment }) => {
                        publishedContexts.push(enrichment as never);
                    },
                    executeAction: async ({ action, input }) => {
                        if (action === 'ui/mounted-v1') {
                            return await createTriageMountedUiActionHandler()(TriageMountedUiInputV1Schema.parse(input), {
                                plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
                                contribution: { id: 'ui/mounted-v1', qualifiedId: `${PLUGIN_MANIFEST.id}/actions/ui/mounted-v1` },
                                invocationSurface: 'ui',
                                signal: new AbortController().signal,
                                ui: fixture.context.hostApi,
                                ephemeralSharedScope: scope,
                            });
                        }
                        if (action === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1) {
                            return TriageListEntriesResultV1Schema.parse({
                                v: 1,
                                configuredSources: [{
                                    sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                                    configurationRowId: TESTKIT_SOURCE_INSTANCE_ID,
                                    source: SOURCE,
                                    available: true,
                                }],
                                configuredSourcesStatus: 'complete',
                                window: {
                                    v: 1,
                                    coverage: 'complete',
                                    assembledAtMs: 1_000,
                                    rows: entryRefs.map((entryRef, idx) => ({
                                        entryRef,
                                        lane: '1-open' as const,
                                        sortAtMs: 1_000 - idx,
                                        presence: { kind: 'present' as const, observedAtMs: 1_000 },
                                        selected: {
                                            kind: 'selected' as const,
                                            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                                            reason: 'onlyPresent' as const,
                                        },
                                        observation: {
                                            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                                            observedAtMs: 1_000,
                                            outcome: {
                                                kind: 'present' as const,
                                                locator: testkitLocator(),
                                                snapshot: testkitSnapshot({ title: `PR #${idx}` }),
                                                viewer: testkitViewer(),
                                            },
                                        },
                                        otherObservations: [],
                                        observedByCount: 1,
                                    })),
                                    lanes: [{
                                        sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                                        source: SOURCE,
                                        health: { kind: 'walkFinished' as const },
                                        exhausted: true,
                                    }],
                                },
                            });
                        }
                        if (action === 'views/read-v1') return { v: 1, views: [] };
                        if (action === 'marks/list-pinned-v1') return { v: 1, entries: [], exhausted: true };
                        if (action === 'actions/read-v1') return { v: 1, actions: [] };
                        if (action === 'sources/read-configured-v1') return { v: 1, sources: [] };
                        return { v: 1 };
                    },
                },
            });
        });
        mounted.push(fixture);
        await act(async () => {
            const ready = () => {
                const snap = readTriageListWindowSnapshot(fixture.context.hostApi, scope);
                return snap.pending === 'idle' && snap.window !== undefined && snap.window.rows.length > 0;
            };
            if (!ready()) {
                await new Promise<void>((resolve) => {
                    let unsubscribe = () => {};
                    const settle = () => {
                        if (!ready()) return;
                        unsubscribe();
                        resolve();
                    };
                    unsubscribe = subscribeToTriageListWindow(fixture.context.hostApi, settle, scope);
                    settle();
                });
            }
        });
        await act(async () => {
            await Promise.resolve();
        });
        await expect(fixture.getByText('PR #0')).resolves.toBeDefined();

        const mountedCmd = publishedContexts
            .flatMap((ctx) => ctx.commands ?? [])
            .find((entry) => entry.command.kind === 'executeAction'
                && TriageMountedUiInputV1Schema.safeParse(entry.command.input).success);
        if (mountedCmd?.command.kind !== 'executeAction') throw new Error('Missing mounted ui command');
        const { mountId } = TriageMountedUiInputV1Schema.parse(mountedCmd.command.input);

        const projectSpy = vi.spyOn(bulkSelectionEntries, 'projectTriageBulkSelectedEntriesV1');
        try {
            await act(async () => {
                const res = await fixture.context.hostApi.executeAction('ui/mounted-v1', {
                    mountId,
                    operation: { kind: 'setSelection', entryRefs },
                });
                expect(res).toEqual({ status: 'applied' });
            });
            // Subscribe handler must batch all missingKeys into a single call instead of N per-key calls.
            expect(projectSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
            expect(projectSpy.mock.calls.length).toBeLessThanOrEqual(5);
            expect(projectSpy.mock.calls.every((call) => call[0].keys.length === N)).toBe(true);
        } finally {
            projectSpy.mockRestore();
        }
    });

    it('W10-D #4: useTriageListSessionActivityV1 computes relevantTaskProjectionSignature in O(N) without double key serialization or nested .some()', async () => {
        const N = 200;
        const entryRefs: TriageEntryRefV1[] = Array.from({ length: N }, (_, i) => ({
            ...testkitEntryRef(),
            entryId: `task-${i}`,
        }));
        const sourceInstanceIds = new Map(
            entryRefs.map((ref) => [listWindow.triageEntryRowKey(ref), TESTKIT_SOURCE_INSTANCE_ID]),
        );
        const taskProjection: InternalTaskListProjection = {
            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            entries: entryRefs.map((entryRef) => ({
                entryRef,
                result: {
                    kind: 'complete' as const,
                    links: [],
                    lanes: [{
                        source: entryRef.source,
                        sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                        displayLabel: 'Tasks',
                        kindIds: [entryRef.kindId],
                        health: { kind: 'complete' as const },
                    }],
                },
            })),
        };

        const rowKeySpy = vi.spyOn(listWindow, 'triageEntryRowKey');
        const someSpy = vi.spyOn(Array.prototype, 'some');
        try {
            const surface = defineUiSurface(() => {
                useTriageListSessionActivityV1({
                    entryRefs,
                    acquisition: 1,
                    active: false,
                    sourceInstanceIds,
                    taskProjection,
                });
                return <Text>ok</Text>;
            });
            let fixture!: PluginUiTestkit;
            await act(async () => {
                fixture = await createPluginUiTestkit({
                    identity: { instanceId: 'w10d-session-activity', mountNonce: 'w10d-session-activity-1' },
                    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                    surface,
                    surfaceContext: createSurfaceContextFixture(),
                    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                });
            });
            mounted.push(fixture);

            // keys memo (N) + relevantTaskProjectionSignature single loop (N) = 2*N = 400 (RED was 3*N = 600).
            expect(rowKeySpy.mock.calls.length).toBeLessThanOrEqual(2 * N);
            // Must not run N nested Array.prototype.some scans inside keys.some (RED was > 200 calls).
            expect(someSpy.mock.calls.length).toBeLessThan(50);
        } finally {
            rowKeySpy.mockRestore();
            someSpy.mockRestore();
        }
    });
});
