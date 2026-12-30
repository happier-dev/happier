// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import {
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
} from '@happier-dev/triage-protocol/v1';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1, TriageReadEntryDetailInputV1Schema } from '../../actions/entryDetailProtocol.js';
import { testkitEntryRef, testkitObservation, testkitPresentOutcome, testkitViewer } from '../../corpus/testkit/observations.test-support.js';
import { selectObservationInstance } from '../../corpus/selection/selectObservationInstance.js';
import { foldTriageListWindow, TRIAGE_LIST_DEFAULT_LENS_V1 } from '../../projection/listWindow.js';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../../settings/actions.js';
import { TRIAGE_UNREAD_ACTIONS_V1 } from '../actions/actionsCommand.js';
import type { TriageMountedActionsV1 } from '../actions/useTriageActions.js';
import { projectTriageWindowRow } from '../marks/pinnedRows.js';
import { createTriageEphemeralSharedScopeFixture } from '../window/ephemeralSharedScope.test-support.js';
import { readTriageSelectedObservationV1 } from '../window/selectedObservation.js';
import { TriageDetailRegion } from './region.js';
import { TriageSessionPanel } from './sessionPanel.js';
import { useTriageEntryDetail, useTriageEntryDetailPrefetch } from './useTriageEntryDetail.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
    await act(async () => {
        for (const fixture of mounted.splice(0)) await fixture.dispose();
    });
});

function createFixtureRow(sourceUpdatedAtMs: number, authorInstanceId?: string) {
    const fixture = createTriageSourceV1Fixture();
    const prKind = fixture.descriptor.kinds.find((kind) => kind.workflowSubject === 'pullRequest') ?? fixture.descriptor.kinds[0]!;
    const entryRef = testkitEntryRef({
        source: fixture.configuredInstance.instance.source,
        kindId: prKind.id,
    });
    const observation = testkitObservation({
        sourceInstanceId: fixture.configuredInstance.instance.sourceInstanceId,
        observedAtMs: 1_760_000_100_000,
        outcome: testkitPresentOutcome({ sourceUpdatedAtMs }),
    });
    const authorObservation = authorInstanceId === undefined ? [] : [{
        ...testkitObservation({
            sourceInstanceId: authorInstanceId,
            outcome: testkitPresentOutcome({ viewer: testkitViewer({ involvement: ['author'] }) }),
        }),
        entryRef,
    }];
    const activeSourceInstanceIds = [observation.sourceInstanceId, ...authorObservation.map((author) => author.sourceInstanceId)];
    const row = foldTriageListWindow({
        observations: [{ ...observation, entryRef }, ...authorObservation],
        lanes: [],
        configuredSourcesStatus: 'complete',
        activeSourceInstanceIds,
        lens: TRIAGE_LIST_DEFAULT_LENS_V1,
        assembledAtMs: 1_760_000_100_000,
    }).rows[0]!;
    return { fixture, entryRef, row, activeSourceInstanceIds };
}

describe('detail open and action click overlap cost contracts', () => {
    it('starts read-detail-v1 while exactRead is null and does not re-fetch on sourceUpdatedAtMs change', async () => {
        const { fixture, entryRef, row: initialRow } = createFixtureRow(1000);
        const selection = { sectionId: null, entryRef, sourceInstanceId: fixture.configuredInstance.instance.sourceInstanceId };
        const catalog: TriageMountedActionsV1 = {
            read: TRIAGE_UNREAD_ACTIONS_V1,
            revision: null,
            actions: [],
            loaded: true,
            busy: false,
            notice: null,
            unavailableReason: null,
            retry() {},
            resolveForExecution: async () => ({ status: 'missing' }),
            administer: async () => null,
        };

        let detailReads = 0;
        let updateRow!: (nextUpdatedAtMs: number) => void;
        let setExactReadReady!: () => void;

        const Surface = defineUiSurface(() => {
            const [updatedAtMs, setUpdatedAtMs] = React.useState(1000);
            const [exactRead, setExactRead] = React.useState<null | Readonly<{ detailData?: JsonValue }>>(null);
            updateRow = setUpdatedAtMs;
            setExactReadReady = () => setExactRead({});
            const currentRow = React.useMemo(
                () => (updatedAtMs === 1000 ? initialRow : createFixtureRow(updatedAtMs).row),
                [updatedAtMs],
            );
            return (
                <TriageDetailRegion
                    row={currentRow}
                    rows={[currentRow]}
                    lanes={[]}
                    completePostMutation={async () => {}}
                    exactRead={exactRead}
                    connectionLabel="Fixture"
                    target={{ kind: 'entry', ...selection }}
                    actions={catalog}
                    originComposer={null}
                    pin={{ row: projectTriageWindowRow(currentRow, new Map()), handlers: { busyKey: null, unavailableReason: null, onSetPinned() {} } }}
                    tabSelection={{ value: 'overview', onChange() {} }}
                    sessionSelection={{ value: null, onChange() {}, onAvailableSessionsChange() {}, onLoadMore() {} }}
                />
            );
        });

        let testkit!: PluginUiTestkit;
        await act(async () => {
            testkit = await createPluginUiTestkit({
                identity: { instanceId: 'detail-unblock', mountNonce: 'detail-unblock-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: Surface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({
                    ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
                    sessions: true,
                }),
                handlers: {
                    executeAction: async ({ action }) => {
                        const id = typeof action === 'string' ? action : action.localId;
                        if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
                            detailReads += 1;
                            return {
                                kind: 'read',
                                instance: fixture.configuredInstance,
                                linkedSessions: [],
                            } as unknown as JsonValue;
                        }
                        throw new Error(`Unexpected action: ${id}`);
                    },
                },
            });
        });
        mounted.push(testkit);

        // read-detail-v1 must start immediately even while exactRead is still null.
        await vi.waitFor(() => expect(detailReads).toBe(1));

        // Settling exactRead and updating sourceUpdatedAtMs must NOT trigger a second read-detail-v1.
        await act(async () => {
            setExactReadReady();
            updateRow(2000);
        });
        await act(async () => { await Promise.resolve(); });
        expect(detailReads).toBe(1);
    });

    it('opens Review on the selected connection and overlaps its comparison read with action resolution', async () => {
        const authorInstanceId = '11111111-1111-4111-8111-111111111111';
        const { fixture, entryRef, row: folded, activeSourceInstanceIds } = createFixtureRow(1000, authorInstanceId);
        const source = fixture.configuredInstance.instance.source;
        const selection = { sectionId: null, entryRef, sourceInstanceId: fixture.configuredInstance.instance.sourceInstanceId };

        expect(folded.content?.sourceInstanceId).toBe(authorInstanceId);
        const row = {
            ...folded,
            selected: selectObservationInstance(folded.observations, activeSourceInstanceIds, null, {
                overrideSourceInstanceId: selection.sourceInstanceId,
            }),
        };

        const resolveGate = Promise.withResolvers<void>();
        const comparisonStarted = Promise.withResolvers<void>();
        let comparisonStartedBeforeResolveSettled = false;
        let resolveSettled = false;

        const reviewAction = TRIAGE_DEFAULT_ACTIONS_V1.find((action) => action.target.kind === 'reviewStart')!;

        const catalog: TriageMountedActionsV1 = {
            read: { kind: 'parsed', value: { v: 1, actions: TRIAGE_DEFAULT_ACTIONS_V1 }, revision: 'rev-1' },
            revision: 'rev-1',
            actions: TRIAGE_DEFAULT_ACTIONS_V1,
            loaded: true,
            busy: false,
            notice: null,
            unavailableReason: null,
            retry() {},
            resolveForExecution: async () => {
                await resolveGate.promise;
                resolveSettled = true;
                return { status: 'missing' };
            },
            administer: async () => null,
        };

        const protocol = {
            id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
            version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
        };
        const target = {
            pluginId: 'happier.triage',
            occurrenceId: 'triage-review',
            sourceCustody: { kind: 'development' as const, registeredRootId: 'triage-root' },
        };
        const contributor = {
            pluginId: source.pluginId,
            contributionId: source.localId,
            occurrenceId: 'source-review',
            sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' },
        };
        const point = { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol };
        const getOp = {
            point,
            contributor,
            role: 'get' as const,
            action: { pluginId: source.pluginId, localId: 'source-get-v1' },
        };
        const prepareReviewOp = {
            point,
            contributor,
            role: 'prepareReviewWorkspace' as const,
            action: { pluginId: source.pluginId, localId: 'source-prepare-review-v1' },
        };

        const Surface = defineUiSurface(() => (
            <TriageDetailRegion
                row={row}
                rows={[row]}
                lanes={[]}
                completePostMutation={async () => {}}
                exactRead={{}}
                connectionLabel="Fixture"
                target={{ kind: 'entry', ...selection }}
                actions={catalog}
                originComposer={null}
                pin={{ row: projectTriageWindowRow(row, new Map()), handlers: { busyKey: null, unavailableReason: null, onSetPinned() {} } }}
                tabSelection={{ value: 'overview', onChange() {} }}
                sessionSelection={{ value: null, onChange() {}, onAvailableSessionsChange() {}, onLoadMore() {} }}
            />
        ));

        let testkit!: PluginUiTestkit;
        await act(async () => {
            testkit = await createPluginUiTestkit({
                identity: { instanceId: 'review-overlap', mountNonce: 'review-overlap-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: Surface,
                surfaceContext: createSurfaceContextFixture({
                    targetedContributions: {
                        target,
                        points: [{
                            pointId: point.pointId,
                            protocols: [{
                                protocol,
                                contributions: [{
                                    contributor,
                                    protocol,
                                    descriptor: fixture.descriptor,
                                    operations: [getOp, prepareReviewOp],
                                    surfaces: [],
                                }],
                            }],
                        }],
                    },
                }),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({
                    ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
                    sessions: true,
                }),
                handlers: {
                    executeAction: async ({ action, input }) => {
                        const id = typeof action === 'string' ? action : action.localId;
                        if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
                            expect(TriageReadEntryDetailInputV1Schema.parse(input).sourceInstanceId)
                                .toBe(selection.sourceInstanceId);
                            return {
                                kind: 'read',
                                instance: fixture.configuredInstance,
                                linkedSessions: [],
                            } as unknown as JsonValue;
                        }
                        if (id === 'source-get-v1') {
                            comparisonStartedBeforeResolveSettled = !resolveSettled;
                            comparisonStarted.resolve();
                            return { kind: 'unavailable' } as unknown as JsonValue;
                        }
                        throw new Error(`Unexpected action: ${id}`);
                    },
                },
            });
        });
        mounted.push(testkit);

        const reviewButton = await vi.waitFor(async () => {
            const button = await testkit.getByRole('button', { name: reviewAction.label });
            expect(button.state?.disabled).not.toBe(true);
            return button;
        });
        await act(async () => {
            await testkit.press(reviewButton);
        });

        await Promise.race([
            comparisonStarted.promise,
            new Promise((resolve) => setTimeout(resolve, 100)),
        ]);
        resolveGate.resolve();
        await act(async () => { await Promise.resolve(); });

        expect(comparisonStartedBeforeResolveSettled).toBe(true);
    });

    it('skips session activity reads on Overview and reuses shared session states in LinkedSessionRow (P0-2)', async () => {
        const { fixture, entryRef, row } = createFixtureRow(1000);
        const selection = { sectionId: null, entryRef, sourceInstanceId: fixture.configuredInstance.instance.sourceInstanceId };
        const catalog: TriageMountedActionsV1 = {
            read: TRIAGE_UNREAD_ACTIONS_V1,
            revision: null,
            actions: [],
            loaded: true,
            busy: false,
            notice: null,
            unavailableReason: null,
            retry() {},
            resolveForExecution: async () => ({ status: 'missing' }),
            administer: async () => null,
        };

        const sessionReads: Array<Readonly<{ sessionId: string; includeActivity: boolean | undefined }>> = [];
        let switchTab!: (next: string) => void;

        const Surface = defineUiSurface(() => {
            const [tab, setTab] = React.useState('overview');
            switchTab = setTab;
            return (
                <TriageDetailRegion
                    row={row}
                    rows={[row]}
                    lanes={[]}
                    completePostMutation={async () => {}}
                    exactRead={{}}
                    connectionLabel="Fixture"
                    target={{ kind: 'entry', ...selection }}
                    actions={catalog}
                    originComposer={null}
                    pin={{ row: projectTriageWindowRow(row, new Map()), handlers: { busyKey: null, unavailableReason: null, onSetPinned() {} } }}
                    tabSelection={{ value: tab, onChange: setTab }}
                    sessionSelection={{ value: null, onChange() {}, onAvailableSessionsChange() {}, onLoadMore() {} }}
                />
            );
        });

        let testkit!: PluginUiTestkit;
        await act(async () => {
            testkit = await createPluginUiTestkit({
                identity: { instanceId: 'overview-session-activity', mountNonce: 'overview-session-activity-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: Surface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({
                    ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
                    sessions: true,
                }),
                handlers: {
                    readSession: ({ sessionId, includeActivity }) => {
                        sessionReads.push({ sessionId, includeActivity });
                        return {
                            sessionId,
                            title: `Session ${sessionId}`,
                            lifecycle: 'active',
                            runtime: 'waiting',
                            operational: 'ready',
                            workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' },
                            pendingPermissions: [],
                        };
                    },
                    executeAction: async ({ action }) => {
                        const id = typeof action === 'string' ? action : action.localId;
                        if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
                            return {
                                kind: 'read',
                                instance: fixture.configuredInstance,
                                linkedSessions: [
                                    { sessionId: 'sess-1', updatedAtMs: 1000 },
                                    { sessionId: 'sess-2', updatedAtMs: 2000 },
                                ],
                            } as unknown as JsonValue;
                        }
                        throw new Error(`Unexpected action: ${id}`);
                    },
                },
            });
        });
        mounted.push(testkit);

        await vi.waitFor(() => expect(sessionReads.length).toBeGreaterThanOrEqual(2));
        // On Overview, zero calls may request activity/messages, and LinkedSessionRow must reuse the shared read.
        expect(sessionReads.every((call) => call.includeActivity === false)).toBe(true);
        expect(sessionReads).toHaveLength(2);

        // Switching to Activity tab requests includeActivity: true.
        await act(async () => { switchTab('activity'); });
        await vi.waitFor(() => expect(sessionReads.some((call) => call.includeActivity === true)).toBe(true));
    });

    it('overlaps read-detail-v1 while observation is still pending on direct detail open without issuing a duplicate read', async () => {
        const { fixture, entryRef, row } = createFixtureRow(1000);
        const sourceInstanceId = fixture.configuredInstance.instance.sourceInstanceId;
        const observation = readTriageSelectedObservationV1(row)!.observation;
        let detailReads = 0;
        let resolveDetail!: (value: JsonValue) => void;
        let deliverObservation!: () => void;
        let observedState: ReturnType<typeof useTriageEntryDetail> = null;

        const Surface = defineUiSurface(() => {
            const [hasObservation, setHasObservation] = React.useState(false);
            deliverObservation = () => setHasObservation(true);
            observedState = useTriageEntryDetail({
                selection: { entryRef, sourceInstanceId },
                observation: hasObservation ? observation : undefined,
            });
            return <span>{observedState?.kind ?? 'null'}</span>;
        });

        let testkit!: PluginUiTestkit;
        await act(async () => {
            testkit = await createPluginUiTestkit({
                identity: { instanceId: 'direct-detail-overlap', mountNonce: 'direct-detail-overlap-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: Surface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({
                    ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
                    sessions: true,
                }),
                handlers: {
                    executeAction: async ({ action }) => {
                        const id = typeof action === 'string' ? action : action.localId;
                        if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
                            detailReads += 1;
                            return await new Promise<JsonValue>((resolve) => { resolveDetail = resolve; });
                        }
                        throw new Error(`Unexpected action: ${id}`);
                    },
                },
            });
        });
        mounted.push(testkit);

        // read-detail-v1 MUST start immediately even while observation is still undefined (e.g. get-github-entry in flight).
        await vi.waitFor(() => expect(detailReads).toBe(1));
        expect(observedState?.kind).toBe('reading');

        // Settling read-detail-v1 and then delivering the observation must produce 'ready' with ZERO duplicate reads.
        await act(async () => {
            resolveDetail({
                kind: 'read',
                instance: fixture.configuredInstance,
                linkedSessions: [],
            } as unknown as JsonValue);
        });
        await act(async () => { deliverObservation(); });
        await vi.waitFor(() => expect(observedState?.kind).toBe('ready'));
        expect(detailReads).toBe(1);
    });

    it('adopts prefetched read-detail-v1 when TriageDetailRegion mounts after direct-route get-entry settles', async () => {
        const { fixture, entryRef, row } = createFixtureRow(1000);
        const sourceInstanceId = fixture.configuredInstance.instance.sourceInstanceId;
        const observation = readTriageSelectedObservationV1(row)!.observation;
        let detailReads = 0;
        let resolveDetail!: (value: JsonValue) => void;
        let mountDetail!: () => void;
        let detailState: ReturnType<typeof useTriageEntryDetail> = null;

        function MountedDetail() {
            detailState = useTriageEntryDetail({ selection: { entryRef, sourceInstanceId }, observation });
            return <span>{detailState?.kind ?? 'null'}</span>;
        }

        const Surface = defineUiSurface(() => {
            const [rowReady, setRowReady] = React.useState(false);
            mountDetail = () => setRowReady(true);
            useTriageEntryDetailPrefetch(rowReady ? null : { entryRef, sourceInstanceId });
            return rowReady ? <MountedDetail /> : <span>loading-entry</span>;
        });

        let testkit!: PluginUiTestkit;
        await act(async () => {
            testkit = await createPluginUiTestkit({
                identity: { instanceId: 'prefetch-detail-adopt', mountNonce: 'prefetch-detail-adopt-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: Surface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({
                    ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
                    sessions: true,
                }),
                handlers: {
                    executeAction: async ({ action }) => {
                        const id = typeof action === 'string' ? action : action.localId;
                        if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
                            detailReads += 1;
                            return await new Promise<JsonValue>((resolve) => { resolveDetail = resolve; });
                        }
                        throw new Error(`Unexpected action: ${id}`);
                    },
                },
            });
        });
        mounted.push(testkit);

        // Prefetch starts read-detail-v1 before MountedDetail even mounts.
        await vi.waitFor(() => expect(detailReads).toBe(1));
        await act(async () => {
            resolveDetail({
                kind: 'read',
                instance: fixture.configuredInstance,
                linkedSessions: [],
            } as unknown as JsonValue);
        });
        // Mounting MountedDetail adopts the prefetched read without firing a 2nd read-detail-v1.
        await act(async () => { mountDetail(); });
        await vi.waitFor(() => expect(detailState?.kind).toBe('ready'));
        expect(detailReads).toBe(1);
    });

    it('reads linked session states in TriageSessionPanel with includeActivity: false', async () => {
        const sessionReads: Array<Readonly<{ sessionId: string; includeActivity: boolean | undefined }>> = [];
        const Surface = defineUiSurface(() => (
            <TriageSessionPanel
                sessions={[
                    { sessionId: 'sess-panel-1', updatedAtMs: 1000 },
                    { sessionId: 'sess-panel-2', updatedAtMs: 2000 },
                ]}
                hasMore={false}
            />
        ));
        let testkit!: PluginUiTestkit;
        await act(async () => {
            testkit = await createPluginUiTestkit({
                identity: { instanceId: 'session-panel-no-activity', mountNonce: 'session-panel-no-activity-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: Surface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({ sessions: true }),
                handlers: {
                    readSession: ({ sessionId, includeActivity }) => {
                        sessionReads.push({ sessionId, includeActivity });
                        return {
                            sessionId,
                            title: `Session ${sessionId}`,
                            lifecycle: 'active',
                            runtime: 'waiting',
                            operational: 'ready',
                            workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' },
                            pendingPermissions: [],
                        };
                    },
                },
            });
        });
        mounted.push(testkit);

        await vi.waitFor(() => expect(sessionReads.length).toBeGreaterThanOrEqual(2));
        expect(sessionReads.every((call) => call.includeActivity === false)).toBe(true);
    });
});
