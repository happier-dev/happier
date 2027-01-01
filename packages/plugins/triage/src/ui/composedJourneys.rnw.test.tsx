// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import {
    createPluginUiTestkit,
    createSurfaceContextFixture,
    type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import {
    ComposerSnapshotV1Schema,
    ComposerTransactionV1Schema,
    type ComposerAttachmentViewV1,
    type ComposerSnapshotV1,
    type ComposerTransactionV1,
    type RenderContext,
} from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import type { PluginUiCollectionQuerySnapshot, PluginUiDataClient } from '@happier-dev/plugin-ui/data';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
    TriageConfiguredSourceInstanceV1Schema,
    type TriageConfiguredSourceInstanceV1,
    type TriageScanInputV1,
    type TriageScanResultV1,
    type TriageSourceScanObservationV1,
} from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1,
    TriageReadActionsInputV1Schema,
} from '../actions/actionsCatalogProtocol.js';
import { readTriageActionsForSurface } from '../actions/actionsCatalog.js';
import type { TriageDataActionContext } from '../actions/dataContext.js';
import {
    TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1,
    TriageReadEntryDetailInputV1Schema,
} from '../actions/entryDetailProtocol.js';
import {
    listTriageEntries,
    type TriageAdmittedOperationExecutorV1,
    type TriageAdmittedSourceV1,
} from '../actions/listEntries.js';
import {
    TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1,
    TriageListEntriesInputV1Schema,
} from '../actions/listEntriesProtocol.js';
import { createTriageMountedUiActionHandler } from '../actions/mountedUi.js';
import {
    TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1,
    TriageMountedUiInputV1Schema,
} from '../actions/mountedUiProtocol.js';
import { readTriageEntryDetail } from '../actions/readEntryDetail.js';
import { createTriageReobserveEntryActionHandler } from '../actions/reobserveEntry.js';
import {
    TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1,
    TriageReobserveEntryInputV1Schema,
} from '../actions/reobserveEntryProtocol.js';
import { readTriageSavedViewsForSurface } from '../actions/savedViews.js';
import {
    TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1,
    TriageReadSavedViewsInputV1Schema,
} from '../actions/savedViewsProtocol.js';
import { TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1 } from '../actions/sessionLinksProtocol.js';
import { listTriagePinnedEntries } from '../actions/userMarks.js';
import {
    TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
    TriageListPinnedEntriesInputV1Schema,
} from '../actions/userMarksProtocol.js';
import { TriageEntryPicker } from '../composer/entryPicker.js';
import {
    CORPUS_SESSION_LINKS_COLLECTION,
    CORPUS_SOURCE_INSTANCES_COLLECTION,
    CORPUS_USER_MARKS_COLLECTION,
} from '../corpus/collections/definitions.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import type { CorpusSourceInstanceRowV1 } from '../corpus/collections/rows.js';
import {
    createTestkitCorpusCollections,
    selectTestkitConfiguredSources,
} from '../corpus/testkit/corpusCollections.test-support.js';
import {
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import {
    createTestkitSourceSessionRelations,
    readTestkitSourceSessionLinks,
} from '../sessions/testkit/entrySessionTestkit.test-support.js';
import { TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } from '../settings/actions.js';
import { TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1 } from '../settings/savedViews.js';
import { createTestkitAccountKv } from '../settings/testkit/accountKv.test-support.js';
import { filterMenuItem } from './shell/toolbarMenus.test-support.js';
import { renderSurface as renderShellSurface } from './surface.js';
import { createTriageEphemeralSharedScopeFixture } from './window/ephemeralSharedScope.test-support.js';
import {
    readTriageListWindowSnapshot,
    refreshTriageListWindow,
    subscribeToTriageListWindow,
} from './window/mountedWindow.js';

/**
 * Composed multi-boundary regression journeys across Triage's real surface,
 * list-window, saved-view route, detail-read, and composer-picker owners.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE_A = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });
const SOURCE_B = Object.freeze({ pluginId: 'happier.other.source', localId: 'other-forge' });
const SOURCE_C = Object.freeze({ pluginId: 'happier.third.source', localId: 'third-forge' });

const INSTANCE_A = '11111111-1111-4111-8111-111111111111';
const INSTANCE_B = '22222222-2222-4222-8222-222222222222';
const INSTANCE_C = '33333333-3333-4333-8333-333333333333';

const LABEL_A = 'acme/widgets';
const LABEL_B = 'globex/service';
const LABEL_C = 'initech/core';

const VIEW_ID = '0000000a-0000-4000-8000-00000000000a';
const VIEW_LABEL = 'Needs my review';
const VIEW_QUERY = 'normalizer';

const COMPOSER_A = Object.freeze({ kind: 'session', sessionId: 'session-a' });

type ScanFn = (input: TriageScanInputV1) => Promise<TriageScanResultV1>;

function configuredInstance(
    source: Readonly<{ pluginId: string; localId: string }>,
    sourceInstanceId: string,
    displayLabel: string,
): TriageConfiguredSourceInstanceV1 {
    return TriageConfiguredSourceInstanceV1Schema.parse({
        v: 1,
        instance: { source, sourceInstanceId },
        binding: {
            purpose: 'triage-source',
            account: { service: { pluginId: source.pluginId, localId: 'accounts' }, accountId: 'account-1' },
        },
        localInstanceKey: displayLabel,
        configuration: { v: 1, token: 'routing-token' },
        locator: { v: 1, displayLabel },
    });
}

function instanceRow(
    tagSeed: string,
    source: Readonly<{ pluginId: string; localId: string }>,
    sourceInstanceId: string,
    configuredAtMs: number,
    displayLabel: string,
): CorpusSourceInstanceRowV1 {
    return {
        instanceTag: `${tagSeed}${'0'.repeat(43 - tagSeed.length)}`,
        sourceQualifiedId: `${source.pluginId}/${source.localId}`,
        lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
        configuredAtMs,
        configured: configuredInstance(source, sourceInstanceId, displayLabel),
    };
}

function presentObservation(input: Readonly<{
    entryId: string;
    title: string;
    scope?: string;
    kindId?: 'issue';
    sourceUpdatedAtMs: number;
}>): TriageSourceScanObservationV1 {
    const scope = input.scope ?? 'example/repository';
    return {
        kind: 'present',
        localRef: { kindId: input.kindId ?? 'pull-request', collisionScope: scope, entryId: input.entryId },
        locator: testkitLocator(),
        snapshot: testkitSnapshot({ title: input.title, scopeLabel: scope }),
        viewer: testkitViewer(),
        sourceUpdatedAtMs: input.sourceUpdatedAtMs,
    };
}

function admittedSource(
    source: Readonly<{ pluginId: string; localId: string }>,
    scanHandle: object,
    withDetailTabs = false,
    kind: 'pullRequest' | 'issue' = 'pullRequest',
): TriageAdmittedSourceV1 {
    return {
        contributor: {
            pluginId: source.pluginId,
            contributionId: source.localId,
            occurrenceId: 'generation-1',
            sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' },
        },
        protocol: {
            id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
            version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
        },
        descriptor: {
            v: 1,
            purpose: 'triage-source',
            displayName: 'Example forge',
            kinds: [{
                id: kind === 'issue' ? 'issue' : 'pull-request',
                workflowSubject: kind,
                displayName: kind === 'issue' ? 'Issue' : 'Pull request',
                ...(withDetailTabs ? { detailTabs: [{ kind: 'shared', id: 'overview' }, { kind: 'shared', id: 'activity' }] } : {}),
            }],
        },
        operations: { listInstances: {}, scan: scanHandle, get: {} },
        surfaces: { detail: {} },
    } as unknown as TriageAdmittedSourceV1;
}

function targetedContributionsContext(admitted: readonly TriageAdmittedSourceV1[]) {
    return createSurfaceContextFixture({
        mount: {
            kind: 'destination',
            destination: { pluginId: PLUGIN_MANIFEST.id, localId: 'triage' },
            container: 'appPage',
        },
        targetedContributions: {
            target: {
                pluginId: PLUGIN_MANIFEST.id,
                occurrenceId: 'triage-generation',
                sourceCustody: { kind: 'development', registeredRootId: 'triage-root' },
            },
            points: [{
                pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
                protocols: [{
                    protocol: {
                        id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
                        version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
                    },
                    contributions: admitted.map((source) => ({
                        contributor: source.contributor,
                        protocol: source.protocol,
                        descriptor: source.descriptor,
                        operations: [],
                        surfaces: source.descriptor.kinds.some((kind) => kind.detailTabs !== undefined)
                            ? [{
                                point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol: source.protocol },
                                contributor: source.contributor,
                                role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
                                presentation: 'content' as const,
                            }]
                            : [],
                    })),
                }],
            }],
        },
    });
}

async function settleWindow(
    trigger: 'view' | 'manual',
    fixture: PluginUiTestkit,
    scope: ReturnType<typeof createTriageEphemeralSharedScopeFixture>,
): Promise<void> {
    await act(async () => {
        if (trigger === 'manual') {
            await refreshTriageListWindow('manual', fixture.context.hostApi, scope);
            return;
        }
        const idle = () => readTriageListWindowSnapshot(fixture.context.hostApi, scope).pending === 'idle';
        if (idle()) return;
        await new Promise<void>((resolve) => {
            let unsubscribe = () => {};
            const settle = () => {
                if (!idle()) return;
                unsubscribe();
                resolve();
            };
            unsubscribe = subscribeToTriageListWindow(fixture.context.hostApi, settle, scope);
            settle();
        });
    });
}

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
    for (const fixture of mounted.splice(0)) {
        await act(async () => {
            await fixture.dispose();
        });
    }
});

describe('Triage composed multi-boundary journeys', () => {
    it('isolates 401 reconnect-required and 503 transient source failures while keeping healthy sources rendered, then recovers cleanly on 200', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        control.sourceInstances.seed(toCorpusStoredValue(instanceRow('a', SOURCE_A, INSTANCE_A, 1, LABEL_A)));
        control.sourceInstances.seed(toCorpusStoredValue(instanceRow('b', SOURCE_B, INSTANCE_B, 2, LABEL_B)));
        control.sourceInstances.seed(toCorpusStoredValue(instanceRow('c', SOURCE_C, INSTANCE_C, 3, LABEL_C)));

        const state = { sourceAAuthFailed: true, sourceBServiceUnavailable: true };
        const handleA = { role: 'scan', of: 'a' };
        const handleB = { role: 'scan', of: 'b' };
        const handleC = { role: 'scan', of: 'c' };
        const scans = new Map<object, ScanFn>([
            [handleA, async () => (state.sourceAAuthFailed
                ? { kind: 'failed', failure: { class: 'authentication', code: 'credential_reconnect_required' } }
                : {
                    kind: 'complete',
                    observations: [presentObservation({ entryId: 'a-1', title: 'Recovered auth PR', scope: LABEL_A, sourceUpdatedAtMs: 4_000 })],
                    evidence: { kind: 'walkFinished' },
                })],
            [handleB, async () => (state.sourceBServiceUnavailable
                ? { kind: 'failed', failure: { class: 'transient', code: 'service_unavailable' } }
                : {
                    kind: 'complete',
                    observations: [presentObservation({ entryId: 'b-1', title: 'Recovered transient PR', scope: LABEL_B, sourceUpdatedAtMs: 3_500 })],
                    evidence: { kind: 'walkFinished' },
                })],
            [handleC, async () => ({
                kind: 'complete',
                observations: [presentObservation({ entryId: 'c-1', title: 'Healthy repo PR', scope: LABEL_C, sourceUpdatedAtMs: 3_000 })],
                evidence: { kind: 'walkFinished' },
            })],
        ]);
        const admitted = [
            admittedSource(SOURCE_A, handleA),
            admittedSource(SOURCE_B, handleB),
            admittedSource(SOURCE_C, handleC),
        ];
        const executeScan: TriageAdmittedOperationExecutorV1 = async (operation, input) => {
            const scan = scans.get(operation as unknown as object);
            if (!scan) throw new Error('Unknown scan handle');
            return await scan(input);
        };

        const accountKv = createTestkitAccountKv();
        const ephemeralSharedScope = createTriageEphemeralSharedScopeFixture();
        const emptyQuery: PluginUiCollectionQuerySnapshot = { rows: [], hasMore: false, status: 'ready' };
        const dataClient = {
            collection: (definition: Readonly<{ id: string }>) => {
                const collection = definition.id === CORPUS_SOURCE_INSTANCES_COLLECTION.id ? collections.sourceInstances
                    : definition.id === CORPUS_SESSION_LINKS_COLLECTION.id ? collections.sessionLinks
                    : definition.id === CORPUS_USER_MARKS_COLLECTION.id ? collections.userMarks : null;
                if (collection) return collection;
                throw new Error(`Unexpected fixture collection ${definition.id}`);
            },
            accountKv: accountKv.kv,
            watchAccountData: async () => ({ dispose() {} }),
            openCollectionQuery: async () => ({
                getSnapshot: () => emptyQuery,
                subscribe: () => () => {},
                refresh: async () => {},
                loadMore: async () => {},
                dispose: () => {},
            }),
        } as unknown as PluginUiDataClient;
        const shellSurface = (context: RenderContext) => React.cloneElement(
            renderShellSurface(context) as unknown as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
            { dataClient },
        );
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'journey-fault-isolation', mountNonce: 'journey-fault-isolation-1' },
                authorPlugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
                surface: shellSurface,
                surfaceContext: targetedContributionsContext(admitted),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope, overlays: true }),
                handlers: {
                    publishCurrentUiContext: () => undefined,
                    replacePageLocation: ({ subPath }) => subPath,
                    executeAction: async ({ action, input, signal }) => {
                        const id = String(action);
                        if (id === TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1) {
                            return await createTriageMountedUiActionHandler()(TriageMountedUiInputV1Schema.parse(input), {
                                plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
                                contribution: {
                                    id: TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1,
                                    qualifiedId: `${PLUGIN_MANIFEST.id}/actions/${TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1}`,
                                },
                                invocationSurface: 'ui',
                                signal: signal ?? new AbortController().signal,
                                ui: fixture.context.hostApi,
                                ephemeralSharedScope,
                            }) as unknown as JsonValue;
                        }
                        if (id === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
                            return await listTriagePinnedEntries(TriageListPinnedEntriesInputV1Schema.parse(input), {
                                collections,
                                nowMs: () => Date.now(),
                            }) as unknown as JsonValue;
                        }
                        if (id === TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1) {
                            return await readTriageSavedViewsForSurface(TriageReadSavedViewsInputV1Schema.parse(input), {
                                catalog: accountKv.catalog(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1),
                                mintViewId: () => 'unused',
                            }) as unknown as JsonValue;
                        }
                        if (id === TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1) {
                            return await readTriageActionsForSurface(TriageReadActionsInputV1Schema.parse(input), {
                                catalog: accountKv.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1),
                            }) as unknown as JsonValue;
                        }
                        if (id === TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1) {
                            return readTestkitSourceSessionLinks(input, { collections, contributions: admitted }) as unknown as JsonValue;
                        }
                        if (id === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1) {
                            const parsed = TriageListEntriesInputV1Schema.parse(input);
                            return await listTriageEntries({
                                ...parsed,
                                sources: parsed.sources.kind === 'allConfigured'
                                    ? await selectTestkitConfiguredSources([INSTANCE_A, INSTANCE_B, INSTANCE_C], collections.sourceInstances)
                                    : parsed.sources,
                            }, {
                                sourceInstances: collections.sourceInstances,
                                readSourceSnapshot: async () => ({ contributions: admitted }),
                                executeScan,
                                nowMs: () => Date.now(),
                            }) as unknown as JsonValue;
                        }
                        throw new Error(`Unexpected action ${id}`);
                    },
                },
            });
        });
        mounted.push(fixture);
        await settleWindow('view', fixture, ephemeralSharedScope);

        // Phase 1: Healthy source stays rendered and unstarved while 401 + 503 surface in attention review.
        await expect(fixture.getByText('Healthy repo PR')).resolves.toBeDefined();
        expect(readTriageListWindowSnapshot(fixture.context.hostApi, ephemeralSharedScope).pending).toBe('idle');
        const attentionButton = await fixture.getByRole('button', { name: '2 sources need attention' });
        await act(async () => { await fixture.press(attentionButton); });

        await expect(fixture.getByText('Configured sources')).resolves.toBeDefined();
        const findSourceRowText = (label: string): string => {
            let node = document.querySelector<HTMLElement>(`[aria-label="More actions for ${label}"]`);
            while (node !== null && !node.textContent?.includes(label)) node = node.parentElement;
            return node?.textContent ?? '';
        };
        expect(findSourceRowText(LABEL_A)).toContain('Needs you to sign in again.');
        expect(findSourceRowText(LABEL_B)).toContain('Could not be reached just now.');
        expect(findSourceRowText(LABEL_C)).not.toContain('Needs you to sign in again.');
        expect(findSourceRowText(LABEL_C)).not.toContain('Could not be reached just now.');

        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Close' })); });

        // Phase 2: Both failing sources recover to 200 -> all rows render and the attention notice clears.
        state.sourceAAuthFailed = false;
        state.sourceBServiceUnavailable = false;
        await settleWindow('manual', fixture, ephemeralSharedScope);

        await expect(fixture.getByText('Healthy repo PR')).resolves.toBeDefined();
        await expect(fixture.getByText('Recovered auth PR')).resolves.toBeDefined();
        await expect(fixture.getByText('Recovered transient PR')).resolves.toBeDefined();
        await expect(fixture.queryByRole('button', { name: '2 sources need attention' })).resolves.toBeUndefined();
        await expect(fixture.queryByRole('button', { name: '1 source needs attention' })).resolves.toBeUndefined();
        expect(readTriageListWindowSnapshot(fixture.context.hostApi, ephemeralSharedScope).window?.rows).toHaveLength(3);
    });

    it.each(['single', 'firstPresent', 'fallback', 'notFound', 'refused', 'outage'] as const)(
      'restores a compact saved-view URL with an off-window entry (%s)', async (scenario) => {
        const multipleConnections = scenario !== 'single';
        let outcome = scenario;
        let boundConnectionUnavailable = false;
        const { collections, control } = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
        // The second connection observed the target; the first can only see another repository.
        const targetInstance = multipleConnections ? INSTANCE_B : INSTANCE_A;
        const coldInstance = scenario === 'firstPresent' ? INSTANCE_A : targetInstance;
        control.sourceInstances.seed(toCorpusStoredValue(instanceRow('a', SOURCE_A, targetInstance, 1, LABEL_A)));
        if (multipleConnections) {
            control.sourceInstances.seed(toCorpusStoredValue(instanceRow('b', SOURCE_A, INSTANCE_A, 1, LABEL_B)));
        }

        const accountKv = createTestkitAccountKv();
        accountKv.seed(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1, {
            v: 1,
            views: [{
                viewId: VIEW_ID,
                label: VIEW_LABEL,
                query: VIEW_QUERY,
                filters: { sources: [], types: [], scopes: [], states: ['open'], attention: [] },
                order: 'smart',
                smartPolicy: { v: 1, precedence: ['activity', 'attention'] },
            }],
            selectedViewId: null,
        });

        let scanGate: Promise<void> | null = null;
        const detailReads: string[] = [];
        let reobserveReads = 0;

        const handleA = { role: 'scan', of: 'a' };
        const admitted = [admittedSource(SOURCE_A, handleA, true, 'issue')];
        let targetInWindow = true;
        const providerReads: { connection: string; entryId: string }[] = [];
        const executeScan: TriageAdmittedOperationExecutorV1 = async (_operation, { instance }) => {
            if (scanGate !== null) await scanGate;
            return {
                kind: 'complete',
                observations: instance.instance.sourceInstanceId !== targetInstance
                    ? [presentObservation({ kindId: 'issue', entryId: '108', title: 'Different repository normalizer', scope: LABEL_B, sourceUpdatedAtMs: 3_000 })]
                    : [
                        ...(targetInWindow ? [presentObservation({ kindId: 'issue', entryId: '108', title: 'Replace the duplicated normalizer', scope: LABEL_A, sourceUpdatedAtMs: 4_000 })] : []),
                        presentObservation({ kindId: 'issue', entryId: '18', title: 'Unrelated maintenance', scope: LABEL_A, sourceUpdatedAtMs: 3_000 }),
                    ],
                evidence: { kind: 'walkFinished' },
            };
        };

        const mountShellAt = async (
            instanceId: string,
            subPath?: string,
        ): Promise<{
            fixture: PluginUiTestkit;
            locations: string[];
            scope: ReturnType<typeof createTriageEphemeralSharedScopeFixture>;
            refresh: () => Promise<unknown>;
        }> => {
            const scope = createTriageEphemeralSharedScopeFixture();
            const locations: string[] = [];
            let refreshInput: JsonValue | undefined;
            let fixture!: PluginUiTestkit;
            await act(async () => {
                fixture = await createPluginUiTestkit({
                    identity: { instanceId, mountNonce: `${instanceId}-mount` },
                    authorPlugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
                    surface: renderShellSurface,
                    surfaceContext: targetedContributionsContext(admitted),
                    ...(subPath === undefined ? {} : { subPath }),
                    adapter: createPluginUiRnwSemanticSurfaceAdapter({
                        ephemeralSharedScope: scope,
                        overlays: true,
                        sessions: true,
                    }),
                    handlers: {
                        publishCurrentUiContext: ({ enrichment }) => {
                            refreshInput = undefined;
                            for (const { command } of enrichment?.commands ?? []) {
                                if (command.kind !== 'executeAction') continue;
                                const parsed = TriageMountedUiInputV1Schema.safeParse(command.input);
                                if (parsed.success && parsed.data.operation.kind === 'refresh') refreshInput = command.input;
                            }
                        },
                        replacePageLocation: ({ subPath: written }) => {
                            locations.push(written);
                            return written;
                        },
                        executeAction: async ({ action, input, signal }) => {
                            const id = String(action);
                            if (id === 'agents.backends.list' || id === 'projects.list') {
                                throw new PluginError({ code: 'unavailable', retryable: false });
                            }
                            if (id === TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1) {
                                return await createTriageMountedUiActionHandler()(TriageMountedUiInputV1Schema.parse(input), {
                                    plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
                                    contribution: {
                                        id: TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1,
                                        qualifiedId: `${PLUGIN_MANIFEST.id}/actions/${TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1}`,
                                    },
                                    invocationSurface: 'ui',
                                    signal: signal ?? new AbortController().signal,
                                    ui: fixture.context.hostApi,
                                    ephemeralSharedScope: scope,
                                }) as unknown as JsonValue;
                            }
                            if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
                                const parsed = TriageReadEntryDetailInputV1Schema.parse(input);
                                detailReads.push(parsed.sourceInstanceId);
                                return await readTriageEntryDetail(parsed, {
                                    sourceRelations: createTestkitSourceSessionRelations({ collections, contributions: admitted }),
                                }) as unknown as JsonValue;
                            }
                            if (id === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
                                reobserveReads += 1;
                                const parsed = TriageReobserveEntryInputV1Schema.parse(input);
                                const ctx = {
                                    surface: 'ui',
                                    signal: signal ?? new AbortController().signal,
                                    services: {
                                        storage: { account: { collection: () => collections.sourceInstances } },
                                        targetedContributions: {
                                            observeForSelf: () => ({
                                                readCurrent: async () => ({ contributions: admitted }),
                                                dispose() {},
                                            }),
                                        },
                                        actions: {
                                            executeAdmittedTargetedOperation: async (_operation: unknown, get: {
                                                instance: TriageConfiguredSourceInstanceV1;
                                                localRef: Pick<typeof parsed.entryRef, 'kindId' | 'collisionScope' | 'entryId'>;
                                            }) => {
                                                const { localRef } = get;
                                                const connection = get.instance.instance.sourceInstanceId;
                                                providerReads.push({ connection, entryId: localRef.entryId });
                                                if (!targetInWindow && (connection === targetInstance ? boundConnectionUnavailable : outcome === 'outage')) {
                                                    return { kind: 'unresolved', localRef, failure: { class: 'transient', code: 'repository_temporarily_unavailable' } };
                                                }
                                                if (!targetInWindow && connection !== targetInstance && outcome === 'notFound') {
                                                    return { kind: 'absent', localRef };
                                                }
                                                if (connection !== (targetInWindow ? targetInstance : coldInstance) || (!targetInWindow && outcome === 'refused')) {
                                                    return { kind: 'unresolved', localRef, failure: { class: 'permission', code: 'repository_not_readable' } };
                                                }
                                                return presentObservation({
                                                    kindId: 'issue',
                                                    entryId: localRef.entryId,
                                                    title: 'Replace the duplicated normalizer',
                                                    scope: localRef.collisionScope,
                                                    sourceUpdatedAtMs: 4_000,
                                                });
                                            },
                                        },
                                    },
                                } as unknown as TriageDataActionContext;
                                return await createTriageReobserveEntryActionHandler()(parsed, ctx) as unknown as JsonValue;
                            }
                            if (id === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
                                return await listTriagePinnedEntries(TriageListPinnedEntriesInputV1Schema.parse(input), {
                                    collections,
                                    nowMs: () => Date.now(),
                                }) as unknown as JsonValue;
                            }
                            if (id === TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1) {
                                return await readTriageSavedViewsForSurface(TriageReadSavedViewsInputV1Schema.parse(input), {
                                    catalog: accountKv.catalog(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1),
                                    mintViewId: () => 'unused',
                                }) as unknown as JsonValue;
                            }
                            if (id === TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1) {
                                return await readTriageActionsForSurface(TriageReadActionsInputV1Schema.parse(input), {
                                    catalog: accountKv.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1),
                                }) as unknown as JsonValue;
                            }
                            if (id === TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1) {
                                return readTestkitSourceSessionLinks(input, { collections, contributions: admitted }) as unknown as JsonValue;
                            }
                            if (id === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1) {
                                const parsed = TriageListEntriesInputV1Schema.parse(input);
                                return await listTriageEntries({
                                    ...parsed,
                                    sources: parsed.sources.kind === 'allConfigured'
                                        ? await selectTestkitConfiguredSources(multipleConnections ? [INSTANCE_A, targetInstance] : [targetInstance], collections.sourceInstances)
                                        : parsed.sources,
                                }, {
                                    sourceInstances: collections.sourceInstances,
                                    readSourceSnapshot: async () => ({ contributions: admitted }),
                                    executeScan,
                                    nowMs: () => Date.now(),
                                }) as unknown as JsonValue;
                            }
                            throw new Error(`Unexpected action ${id}`);
                        },
                    },
                });
            });
            mounted.push(fixture);
            return { fixture, locations, scope, refresh: async () => {
                if (refreshInput === undefined) throw new Error('The mounted list did not offer Refresh');
                return fixture.context.hostApi.executeAction(TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1, refreshInput);
            } };
        };

        // Phase 1: Select saved view + select entry to produce the compact combined URL.
        const first = await mountShellAt('journey-saved-view-first');
        await settleWindow('view', first.fixture, first.scope);
        await act(async () => { await Promise.resolve(); });

        await act(async () => {
            await first.fixture.press(await filterMenuItem(first.fixture, 'menuitemradio', { name: VIEW_LABEL }));
        });
        expect((await first.fixture.getByRole('textbox')).value).toBe(VIEW_QUERY);
        await expect(first.fixture.queryByText('Unrelated maintenance')).resolves.toBeUndefined();

        await act(async () => {
            await first.fixture.press(await first.fixture.getByRole('button', { name: 'Replace the duplicated normalizer' }));
        });
        await vi.waitFor(() => expect(detailReads).toEqual([targetInstance]));

        expect(providerReads).toEqual([{ connection: targetInstance, entryId: '108' }]);
        const compactSubPath = first.locations.at(-1) ?? '';
        expect(compactSubPath).toContain(`sv,${VIEW_ID}`);
        expect(compactSubPath).toContain(`q,${VIEW_QUERY}`);
        expect(compactSubPath).toContain('e,');
        expect(compactSubPath).not.toContain(targetInstance);

        // Phase 2: Navigate away (dispose) and cold-reload from that exact compact URL while list scan is still in flight.
        await act(async () => { await first.fixture.dispose(); });
        mounted.splice(mounted.indexOf(first.fixture), 1);

        detailReads.length = 0;
        reobserveReads = 0;
        providerReads.length = 0;
        targetInWindow = !multipleConnections;
        let releaseScan!: () => void;
        scanGate = new Promise<void>((resolve) => { releaseScan = resolve; });

        const cold = await mountShellAt('journey-saved-view-cold', compactSubPath);
        if (!multipleConnections) {
            // A sole connection can answer immediately, without waiting for the list.
            await vi.waitFor(() => expect(providerReads).toEqual([{ connection: targetInstance, entryId: '108' }]));
            await vi.waitFor(() => expect(detailReads).toEqual([targetInstance]));
        }

        // In the mixed case the scan settles without #108 from the right repository.
        releaseScan();
        await settleWindow('view', cold.fixture, cold.scope);
        await act(async () => { await Promise.resolve(); });

        await expect(cold.fixture.getByRole('button', { name: 'PRs & Issues' })).resolves.toBeDefined();
        const attempts = (...connections: string[]) => connections.map(connection => ({ connection, entryId: '108' }));
        const expectReadFailure = async (code: string) => {
            await vi.waitFor(async () => expect(await cold.fixture.getByRole('button', { name: 'Retry' })).toBeDefined());
            await act(async () => { await cold.fixture.press(await cold.fixture.getByRole('button', { name: 'Details' })); });
            await expect(cold.fixture.getByText(code)).resolves.toBeDefined();
        };
        if (scenario === 'outage') {
            await expectReadFailure('repository_temporarily_unavailable');
            expect(providerReads).toEqual(attempts(INSTANCE_A));
        } else if (scenario === 'refused') {
            await expectReadFailure('repository_not_readable');
            expect(providerReads).toEqual(attempts(INSTANCE_A, INSTANCE_B));
            outcome = 'fallback';
            await act(async () => { await cold.fixture.press(await cold.fixture.getByRole('button', { name: 'Retry' })); });
            await vi.waitFor(async () => expect(await cold.fixture.getByText('Replace the duplicated normalizer')).toBeDefined());
            expect(providerReads).toEqual(attempts(INSTANCE_A, INSTANCE_B, INSTANCE_A, INSTANCE_B));
        } else {
            await vi.waitFor(() => expect(providerReads).toEqual(coldInstance === INSTANCE_B ? attempts(INSTANCE_A, INSTANCE_B) : attempts(INSTANCE_A)));
            await expect(cold.fixture.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();
        }
        if (scenario !== 'outage') {
            await vi.waitFor(() => expect(detailReads).toEqual([coldInstance]));
        }
        if (scenario === 'fallback') {
            boundConnectionUnavailable = true;
            await act(async () => { expect(await cold.refresh()).toEqual({ status: 'applied' }); });
            await vi.waitFor(async () => expect(await cold.fixture.getByRole('button', { name: 'Retry' })).toBeDefined());
            expect(providerReads).toEqual(attempts(INSTANCE_A, INSTANCE_B, INSTANCE_B));
            boundConnectionUnavailable = false;
            await act(async () => { await cold.fixture.press(await cold.fixture.getByRole('button', { name: 'Retry' })); });
            await vi.waitFor(async () => expect(await cold.fixture.queryByRole('button', { name: 'Retry' })).toBeUndefined());
            expect(providerReads).toEqual(attempts(INSTANCE_A, INSTANCE_B, INSTANCE_B, INSTANCE_B));
        }

        // Returning to the list reveals the restored saved-view query and lens intact, with zero KV writes.
        await act(async () => {
            await cold.fixture.press(await cold.fixture.getByRole('button', { name: 'PRs & Issues' }));
        });
        const returnedLocation = cold.locations.at(-1);
        expect(returnedLocation).toBeDefined();
        expect(returnedLocation).not.toContain('e,');
        // Publish the location the host accepted, including when there was no selected row to clear.
        await act(async () => { await cold.fixture.updatePageLocation(returnedLocation!); });
        expect((await cold.fixture.findByRole('textbox')).value).toBe(VIEW_QUERY);
        await expect(filterMenuItem(cold.fixture, 'menuitemradio', {
            name: VIEW_LABEL,
            state: { checked: true },
        })).resolves.toBeTruthy();
        await expect(cold.fixture.queryByText('Unrelated maintenance')).resolves.toBeUndefined();
        if (multipleConnections) {
            await expect(cold.fixture.getByRole('button', { name: 'Different repository normalizer' })).resolves.toBeDefined();
            await expect(cold.fixture.queryByRole('button', { name: 'Replace the duplicated normalizer' })).resolves.toBeUndefined();
        } else {
            await expect(cold.fixture.getByRole('button', { name: 'Replace the duplicated normalizer' })).resolves.toBeDefined();
        }
        expect(reobserveReads).toBe(providerReads.length);
        expect(accountKv.setCallCount()).toBe(0);
    });

    it('supports composer picker rovingFocus traversal, Attach/Remove round-trip, and Escape dismissal with focus return', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        control.sourceInstances.seed(toCorpusStoredValue(instanceRow('a', SOURCE_A, INSTANCE_A, 1, LABEL_A)));

        const handleA = { role: 'scan', of: 'a' };
        const admitted = [admittedSource(SOURCE_A, handleA)];
        const executeScan: TriageAdmittedOperationExecutorV1 = async () => ({
            kind: 'complete',
            observations: [
                presentObservation({ entryId: '42', title: 'Replace the duplicated normalizer', scope: LABEL_A, sourceUpdatedAtMs: 4_000 }),
                presentObservation({ entryId: '43', title: 'Older change', scope: LABEL_A, sourceUpdatedAtMs: 3_000 }),
            ],
            evidence: { kind: 'walkFinished' },
        });

        let attachments: ComposerAttachmentViewV1[] = [];
        let revision = 1;
        let nextAttachmentId = 1;

        const snapshot = (ref: unknown): ComposerSnapshotV1 => ComposerSnapshotV1Schema.parse({
            revision,
            ref,
            text: 'review these',
            references: [],
            attachments,
            layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
        });

        const applyCanonicalTransaction = (transaction: ComposerTransactionV1) => {
            if (transaction.expectedRevision !== revision) return { status: 'conflict' as const, currentRevision: revision };
            const attachmentInstanceIds: string[] = [];
            for (const op of transaction.operations) {
                if (op.kind === 'attachment.add') {
                    const instanceId = `triage-entry-${nextAttachmentId++}`;
                    attachments = [...attachments, {
                        v: 1,
                        instanceId,
                        attachment: { pluginId: 'happier.triage', localId: op.attachmentLocalId },
                        key: op.value.key,
                        value: op.value.value,
                        presentation: { ...op.value.presentation, typeLabel: 'PRs & Issues' },
                        availability: { status: 'ready' },
                    } as ComposerAttachmentViewV1];
                    attachmentInstanceIds.push(instanceId);
                } else if (op.kind === 'attachment.remove') {
                    attachments = attachments.filter((entry) => entry.instanceId !== op.instanceId);
                }
            }
            revision += 1;
            return { status: 'applied' as const, revision, attachmentInstanceIds };
        };

        // Host composer popover shell wrapping the real TriageEntryPicker surface:
        // handles un-prevented Escape dismissal and returns focus to its trigger.
        const HostComposerPopover = defineUiSurface((context: RenderContext) => {
            const [open, setOpen] = React.useState(false);
            const triggerRef = React.useRef<HTMLButtonElement | null>(null);
            const handleOverlayKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
                if (event.key === 'Escape' && !event.defaultPrevented) {
                    event.preventDefault();
                    setOpen(false);
                    triggerRef.current?.focus();
                }
            }, []);
            return (
                <div>
                    <button
                        ref={triggerRef}
                        type="button"
                        aria-label="Attach PR or issue"
                        aria-expanded={open}
                        onClick={() => setOpen((was) => !was)}
                    >
                        Attach PR or issue
                    </button>
                    {open ? (
                        <div role="dialog" aria-label="PRs & Issues picker" onKeyDown={handleOverlayKeyDown}>
                            <TriageEntryPicker {...context} />
                        </div>
                    ) : null}
                </div>
            );
        });

        const ephemeralSharedScope = createTriageEphemeralSharedScopeFixture();
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'journey-picker-roving-escape', mountNonce: 'journey-picker-roving-escape-1' },
                authorPlugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
                surface: HostComposerPopover,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope, overlays: true }),
                launchInput: {
                    v: 1,
                    role: 'attachmentPicker',
                    composer: COMPOSER_A,
                    attachmentLocalId: 'entry',
                    instances: [],
                } as never,
                handlers: {
                    publishCurrentUiContext: () => undefined,
                    executeAction: async ({ input }) => await listTriageEntries(TriageListEntriesInputV1Schema.parse(input), {
                        sourceInstances: collections.sourceInstances,
                        readSourceSnapshot: async () => ({ contributions: admitted }),
                        executeScan,
                        nowMs: () => Date.now(),
                    }) as unknown as JsonValue,
                    readComposer: ({ ref }) => ({ status: 'ready', snapshot: snapshot(ref) }) as never,
                    watchComposer: () => ({ dispose() {} }),
                    applyComposer: ({ transaction }) => applyCanonicalTransaction(ComposerTransactionV1Schema.parse(transaction)) as never,
                },
            });
        });
        mounted.push(fixture);

        const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Attach PR or issue"]')!;
        expect(trigger).toBeTruthy();
        await act(async () => { trigger.click(); });
        await act(async () => {
            await refreshTriageListWindow('view', fixture.context.hostApi, ephemeralSharedScope);
        });
        await act(async () => { await Promise.resolve(); });

        const rowNamed = (name: string) => document.querySelector<HTMLElement>(`[role="group"][aria-label="${name}"]`)!;
        const firstRow = rowNamed('Replace the duplicated normalizer');
        const secondRow = rowNamed('Older change');
        expect(firstRow).toBeTruthy();
        expect(secondRow).toBeTruthy();

        const pressKey = (target: HTMLElement, key: string) => act(() => {
            target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });

        // 1. Roving focus traverses rows without committing on Enter.
        act(() => firstRow.focus());
        pressKey(firstRow, 'ArrowDown');
        expect(document.activeElement).toBe(secondRow);
        pressKey(secondRow, 'Enter');
        expect(attachments).toHaveLength(0);

        // 2. Attach -> canonical snapshot -> Remove -> canonical snapshot round-trip.
        await fixture.press(await fixture.getByRole('button', { name: 'Attach Older change' }));
        await act(async () => {
            fixture.emitComposerSnapshot(COMPOSER_A, snapshot(COMPOSER_A));
            await Promise.resolve();
        });
        expect(attachments).toHaveLength(1);
        const removeButton = await fixture.findByRole('button', { name: 'Remove Older change' });
        expect(removeButton).toBeDefined();

        await fixture.press(removeButton);
        await act(async () => {
            fixture.emitComposerSnapshot(COMPOSER_A, snapshot(COMPOSER_A));
            await Promise.resolve();
        });
        expect(attachments).toHaveLength(0);
        await expect(fixture.findByRole('button', { name: 'Attach Older change' })).resolves.toBeDefined();

        // 3. Escape from an inner row button bubbles out of rovingFocus List, closes the popover, and returns focus to trigger.
        const attachSecondButton = document.querySelector<HTMLElement>('[aria-label="Attach Older change"]')!;
        act(() => attachSecondButton.focus());
        expect(document.activeElement).toBe(attachSecondButton);
        pressKey(attachSecondButton, 'Escape');

        expect(document.querySelector('[role="dialog"][aria-label="PRs & Issues picker"]')).toBeNull();
        expect(document.activeElement).toBe(trigger);
    });
});
