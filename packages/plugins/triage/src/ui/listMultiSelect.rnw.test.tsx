// @vitest-environment jsdom
import { act, cloneElement, createElement, Profiler, type ProfilerOnRenderCallback, type ReactElement } from 'react';
import { openToolbarMenu, pressToolbarMenuItem } from './shell/toolbarMenus.test-support.js';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import type { PluginUiDataClient } from '@happier-dev/plugin-ui/data';
import type { SessionServerStartSpawnDraftV1 } from '@happier-dev/plugin-sdk/sessions';
import type {
    PluginUiContextEnrichmentV1,
    PluginUiTargetedContributionContributorV1,
    PluginUiTargetedContributionOperationV1,
    RenderSurface,
    SessionStateV1,
} from '@happier-dev/plugin-sdk/ui';
import {
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
    TriageConfiguredSourceInstanceV1Schema,
    type TriageConfiguredSourceInstanceV1,
    type TriageEntryRepositoryRefV1,
    type TriageScanResultV1,
} from '@happier-dev/triage-protocol/v1';
import { PluginError, type JsonValue, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { mergeAbortSignals } from '@happier-dev/plugin-sdk/async';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
    listTriageEntries,
    type TriageAdmittedOperationExecutorV1,
    type TriageAdmittedSourceV1,
} from '../actions/listEntries.js';
import { TriageListEntriesInputV1Schema } from '../actions/listEntriesProtocol.js';
import { readTriageActionsForSurface } from '../actions/actionsCatalog.js';
import {
    TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1,
    TriageReadActionsInputV1Schema,
} from '../actions/actionsCatalogProtocol.js';
import { listTriagePinnedEntries } from '../actions/userMarks.js';
import { reobserveTriageEntry } from '../actions/reobserveEntry.js';
import { readTriageEntryDetail } from '../actions/readEntryDetail.js';
import { createTestkitSourceSessionRelations, readTestkitSourceSessionLinks, testkitTriageActionId } from '../sessions/testkit/entrySessionTestkit.test-support.js';
import { TriageReobserveEntryInputV1Schema } from '../actions/reobserveEntryProtocol.js';
import { TriageReadEntryDetailInputV1Schema } from '../actions/entryDetailProtocol.js';
import { toTriageWireObservation } from '../projection/listWindowWire.js';
import {
    TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
    TriageListPinnedEntriesInputV1Schema,
} from '../actions/userMarksProtocol.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { findConfiguredSourceInstanceRow } from '../corpus/configuration/administerConfiguredSourceInstance.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import type { CorpusSourceInstanceRowV1 } from '../corpus/collections/rows.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import {
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import { mutateTriageAction, TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1, TRIAGE_DEFAULT_ACTIONS_V1 } from '../settings/actions.js';
import { createTestkitAccountKv } from '../settings/testkit/accountKv.test-support.js';
import type { TriageSessionActionInvokerV1 } from '../sessions/entrySessionOpen.js';
import type { TriageProjectCandidateV1 } from '../sessions/launchPlacement.js';
import { linkEntryToSession } from '../sessions/entrySessionLinks.js';
import { readTriageListWindowSnapshot, subscribeToTriageListWindow } from './window/mountedWindow.js';
import { createTriageEphemeralSharedScopeFixture } from './window/ephemeralSharedScope.test-support.js';
import { renderSurface as renderShellSurface } from './surface.js';
import { createTriageMountedUiActionHandler } from '../actions/mountedUi.js';
import { TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1, TriageMountedUiInputV1Schema, type TriageMountedUiOperationV1, type TriageMountedUiResultV1 } from '../actions/mountedUiProtocol.js';

/**
 * Keyed MULTI-selection on the PRs & Issues list, driven through the real
 * mounted vertical.
 *
 * The surface reducer's `focus` and `selection` are two independent SINGLE
 * cursors and stay that way: a bulk set is a THIRD fact, owned by the shared
 * `List`'s selection store, and building one must never open a detail or write
 * a location. These cases fail if the capability is not mounted, if it is
 * mounted over a Triage-local copy of the reducer, or if a modified press
 * collapses the set back into the detail cursor.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The composed host runs daemon owners in jsdom, whose AbortSignal lacks Node's
// `any`. Preserve the daemon cancellation contract through the SDK's composer.
const abortSignalAnyDescriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
beforeAll(() => {
    if (abortSignalAnyDescriptor !== undefined) return;
    Object.defineProperty(AbortSignal, 'any', {
        configurable: true,
        value: (signals: AbortSignal[]): AbortSignal => mergeAbortSignals(signals).signal ?? new AbortController().signal,
    });
});
afterAll(() => {
    if (abortSignalAnyDescriptor === undefined) Reflect.deleteProperty(AbortSignal, 'any');
});

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });
const INSTANCE = '11111111-1111-4111-8111-111111111111';
const SOURCE_PROTOCOL = Object.freeze({
    id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
});
const SOURCE_CONTRIBUTOR = Object.freeze({
    pluginId: SOURCE.pluginId,
    contributionId: SOURCE.localId,
    occurrenceId: 'example-forge-occurrence',
    sourceCustody: { kind: 'managed', immutableGenerationId: 'example-forge-generation', installSource: 'npm' },
} as const) satisfies PluginUiTargetedContributionContributorV1;
const PREPARE_REVIEW_WORKSPACE_OPERATION = Object.freeze({
    point: {
        pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
        protocol: SOURCE_PROTOCOL,
    },
    contributor: SOURCE_CONTRIBUTOR,
    role: 'prepareReviewWorkspace',
    action: { pluginId: SOURCE.pluginId, localId: 'prepare-review-workspace' },
}) satisfies PluginUiTargetedContributionOperationV1;

/**
 * The host-projected source snapshot for this list mount. Bulk planning only
 * admits entries whose source currently declares the matching workflow
 * subject; the generic testkit snapshot intentionally contains no sources.
 */
const SOURCE_TARGETED_CONTRIBUTIONS = {
    target: {
        pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
        occurrenceId: 'triage-list-target-occurrence',
        sourceCustody: { kind: 'managed', immutableGenerationId: 'triage-list-target-generation', installSource: 'npm' },
    },
    points: [{
        pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
        protocols: [{
            protocol: SOURCE_PROTOCOL,
            contributions: [{
                contributor: SOURCE_CONTRIBUTOR,
                protocol: SOURCE_PROTOCOL,
                descriptor: {
                    v: 1,
                    purpose: 'triage-source',
                    displayName: 'Example forge',
                    kinds: [{
                        id: 'pull-request',
                        workflowSubject: 'pullRequest',
                        displayName: 'Pull request',
                    }, {
                        id: 'issue',
                        workflowSubject: 'issue',
                        displayName: 'Issue',
                    }],
                },
                operations: [PREPARE_REVIEW_WORKSPACE_OPERATION],
                surfaces: [],
            }],
        }],
    }],
} satisfies NonNullable<ReturnType<typeof createSurfaceContextFixture>['targetedContributions']>;

function configuredInstance(): TriageConfiguredSourceInstanceV1 {
    return TriageConfiguredSourceInstanceV1Schema.parse({
        v: 1,
        instance: { source: SOURCE, sourceInstanceId: INSTANCE },
        binding: {
            purpose: 'triage-source',
            account: { service: { pluginId: SOURCE.pluginId, localId: 'accounts' }, accountId: 'account-1' },
        },
        localInstanceKey: 'example/repository',
        configuration: { v: 1, token: 'routing-token' },
        locator: { v: 1, displayLabel: 'example/repository' },
    });
}

function instanceRow(): CorpusSourceInstanceRowV1 {
    return {
        instanceTag: `a${'0'.repeat(42)}`,
        sourceQualifiedId: `${SOURCE.pluginId}/${SOURCE.localId}`,
        lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
        configuredAtMs: 1,
        configured: configuredInstance(),
    };
}

function createHarness(options: Readonly<{
    scanFails?: boolean;
    /** Search/list observations may omit exact PR revisions; get supplies them. */
    omitScanReviewRevision?: boolean;
    kindId?: string;
    /** A stored `triage.actions` catalog replacing the shipped seed. */
    actions?: JsonValue;
    /** Launch Profile rows returned to the action-reference owner. */
    profiles?: JsonValue;
    projects?: readonly TriageProjectCandidateV1[];
    /** Host settlement returned for a New Session seed request. */
    newSessionSeedResult?: unknown;
    /** One-based spawn invocation whose transport answer is lost once. */
    failSpawnAttempt?: number;
    /** Optional exact repository identity projected by each observation. */
    repositories?: Readonly<Record<string, TriageEntryRepositoryRefV1>>;
    /** Holds the finite project read until the test releases its boundary. */
    deferProjectsRead?: boolean;
    sessionStates?: Record<string, SessionStateV1 | null>;
    /** An Account relation Action transport outage after an earlier successful read. */
    sessionLinkReadFails?: () => boolean;
    sessionLinkReadError?: () => Error | undefined;
}> = {}) {
    const kindId = options.kindId ?? 'pull-request';
    const { collections, control } = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
    const accountKv = createTestkitAccountKv(
        options.actions === undefined ? {} : { [TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1]: options.actions },
    );
    const referenceReads: string[] = [];
    const newSessionSeeds: unknown[] = [];
    const preparedNewSessionSelections: unknown[] = [];
    const lifecycle: string[] = [];
    const composerTransactions: unknown[] = [];
    const spawnInputs: unknown[] = [];
    const createdFolders: unknown[] = [];
    const sentInputs: unknown[] = [];
    const diagnostics: PluginDiagnosticData[] = [];
    const sessionLinkQueries: Parameters<typeof collections.sessionLinks.query>[0][] = [];
    const sessionLinkPageSizes: number[] = [];
    let nextSessionNumber = 1;
    let spawnAttempt = 0;
    let retired = false;
    let projectsSignal: AbortSignal | undefined;
    let releaseProjectsRead: (() => void) | undefined;
    let retireMounted: (() => Promise<void>) | null = null;
    control.sourceInstances.seed(toCorpusStoredValue(instanceRow()));
    const sessionLinksReader = {
        ...collections.sessionLinks,
        query: async (...args: Parameters<typeof collections.sessionLinks.query>) => {
            sessionLinkQueries.push(args[0]);
            const page = await collections.sessionLinks.query(...args);
            sessionLinkPageSizes.push(page.rows.length);
            return page;
        },
    };
    const collectionsById = new Map<string, unknown>([
        ['source-instances', collections.sourceInstances],
        ['session-links', sessionLinksReader],
        ['user-marks', collections.userMarks],
    ]);
    const dataClient = {
        collection(definition: Readonly<{ id: string }>) {
            const collection = collectionsById.get(definition.id);
            if (collection === undefined) throw new Error(`Undeclared Collection: ${definition.id}`);
            return collection as ReturnType<PluginUiDataClient['collection']>;
        },
        async openCollectionQuery() {
            throw new Error('This mounted journey opens no declared UI query.');
        },
        async watchAccountData() { return { dispose() {} }; },
        accountKv: accountKv.kv,
    } as unknown as PluginUiDataClient;

    // The actual Session-link writer runs below. This records its real durable
    // Collection boundary, including the primary link that travels inside the
    // start Action rather than through the secondary-link Action.
    const sessionLinks = {
        ...collections.sessionLinks,
        batch: async (...args: Parameters<typeof collections.sessionLinks.batch>) => {
            lifecycle.push('link');
            return await collections.sessionLinks.batch(...args);
        },
    };

    /**
     * The three generic Session Actions are the only external boundary the
     * real start owner crosses. `session.open` retires this exact mounted
     * fixture before it resolves, modelling the host navigation that made the
     * old bulk ordering lose the rest of its work.
     */
    const executeSessionAction: TriageSessionActionInvokerV1 = async (actionId, input) => {
        if (actionId === 'session.spawn_new') {
            lifecycle.push('session.spawn_new');
            spawnInputs.push(input);
            spawnAttempt += 1;
            if (spawnAttempt === options.failSpawnAttempt) {
                throw new Error('triage:test:spawnAnswerLost');
            }
            const sessionId = `session-${nextSessionNumber}`;
            nextSessionNumber += 1;
            return {
                type: 'success',
                disposition: 'created',
                sessionId,
                executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                organizationPlacement: { folderId: null, tagIds: [] },
                initialInput: { status: 'notRequested' },
            } as never;
        }
        if (actionId === 'session.message.send') {
            lifecycle.push('session.message.send');
            sentInputs.push(input);
            return { status: 'accepted', localId: `input-${sentInputs.length}` } as never;
        }
        lifecycle.push('session.open');
        retired = true;
        // Retire the host boundary synchronously, then physically retire the
        // React fixture as soon as this Action dispatch unwinds. Calling the
        // fixture's unmount reentrantly from the Action it is currently
        // dispatching makes the fixture wait on its own request; the next
        // microtask is the earliest real host lifecycle can dispose it.
        void Promise.resolve()
            .then(async () => await retireMounted?.())
            .catch(() => undefined);
        return null as never;
    };

    const admitted = [{
        contributor: SOURCE_CONTRIBUTOR,
        protocol: {
            id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
            version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
        },
        descriptor: {
            v: 1,
            purpose: 'triage-source',
            displayName: 'Example forge',
            kinds: [
                { id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request' },
                { id: 'issue', workflowSubject: 'issue', displayName: 'Issue' },
            ],
        },
        operations: { listInstances: {}, scan: { role: 'scan' }, get: {} },
        surfaces: { detail: {} },
    } as unknown as TriageAdmittedSourceV1];

    const executeScan: TriageAdmittedOperationExecutorV1 = async () => (options.scanFails === true
        ? ({
            kind: 'failed',
            // A REAL source failure, admitted by the published failure schema.
            // The predecessor fixture carried `{ class, message }`, which the
            // closed schema rejects — so the list result never parsed, the lane
            // never reported `failed`, and this case proved a transport
            // rejection while claiming to prove a failing source.
            failure: {
                class: 'transient',
                code: 'example/unreachable',
                detail: 'Example forge is not answering.',
            },
        } satisfies TriageScanResultV1)
        : ({
            kind: 'complete',
            observations: [{
                kind: 'present',
                localRef: { kindId, collisionScope: 'example/repository', entryId: '17' },
                ...(options.repositories?.['17'] === undefined
                    ? {}
                    : { repository: options.repositories['17'] }),
                locator: testkitLocator(),
                snapshot: {
                    ...testkitSnapshot({ title: 'Replace the duplicated normalizer' }),
                    ...(options.omitScanReviewRevision ? {} : {
                        reviewRevision: { baseSha: 'base', headSha: 'head-17', nativeRevision: 'rev-17' },
                    }),
                },
                viewer: testkitViewer(),
                sourceUpdatedAtMs: 3_000,
            }, {
                kind: 'present',
                localRef: { kindId, collisionScope: 'example/repository', entryId: '18' },
                ...(options.repositories?.['18'] === undefined
                    ? {}
                    : { repository: options.repositories['18'] }),
                locator: testkitLocator(),
                snapshot: {
                    ...testkitSnapshot({ title: 'Extract the selection reducer' }),
                    reviewRevision: { baseSha: 'base', headSha: 'head-18', nativeRevision: 'rev-18' },
                },
                viewer: testkitViewer(),
                sourceUpdatedAtMs: 2_000,
            }, {
                kind: 'present',
                localRef: { kindId, collisionScope: 'example/repository', entryId: '19' },
                ...(options.repositories?.['19'] === undefined
                    ? {}
                    : { repository: options.repositories['19'] }),
                locator: testkitLocator(),
                snapshot: {
                    ...testkitSnapshot({ title: 'Migrate the sessions list' }),
                    reviewRevision: { baseSha: 'base', headSha: 'head-19', nativeRevision: 'rev-19' },
                },
                viewer: testkitViewer(),
                sourceUpdatedAtMs: 1_000,
            }],
            evidence: { kind: 'walkFinished' },
        } satisfies TriageScanResultV1));

    async function executeAction(request: Readonly<{
        action: unknown;
        input: unknown;
        signal?: AbortSignal;
    }>) {
        const action = testkitTriageActionId(request.action);
        if (retired) throw new Error('triage:test:surfaceRetired');
        if (action === 'sessions/read-source-links-v1') {
            const error = options.sessionLinkReadError?.();
            if (error) throw error;
            if (options.sessionLinkReadFails?.()) throw new Error('Session links unavailable');
            return await readTestkitSourceSessionLinks(request.input, {
                collections: { ...collections, sessionLinks: sessionLinksReader }, contributions: admitted, signal: request.signal,
            });
        }
        if (action === 'entries/reobserve-v1') {
            const input = TriageReobserveEntryInputV1Schema.parse(request.input);
            const result = await reobserveTriageEntry(input, {
                readConfiguredInstance: async (sourceInstanceId, options) => {
                    const row = await findConfiguredSourceInstanceRow(collections.sourceInstances, sourceInstanceId, options);
                    return row?.value.lifecycle === CORPUS_SOURCE_INSTANCE_LIFECYCLE.active ? row.value.configured : null;
                },
                readSourceSnapshot: async () => ({ contributions: admitted }),
                executeGet: async () => ({
                    kind: 'present',
                    localRef: { kindId, collisionScope: input.entryRef.collisionScope, entryId: input.entryRef.entryId },
                    ...(options.repositories?.[input.entryRef.entryId] === undefined
                        ? {}
                        : { repository: options.repositories[input.entryRef.entryId] }),
                    locator: testkitLocator(),
                    snapshot: { ...testkitSnapshot(), reviewRevision: {
                        baseSha: 'base', headSha: `head-${input.entryRef.entryId}`, nativeRevision: `rev-${input.entryRef.entryId}`,
                    } },
                    viewer: testkitViewer(),
                }),
                nowMs: () => 4_000,
                signal: request.signal,
            });
            if (result.kind !== 'observed') return { kind: 'unavailable' };
            const { entryRef, ...observation } = result.observation;
            return { kind: 'observed', entryRef, observation: toTriageWireObservation(observation) };
        }
        if (action === 'entries/read-detail-v1') {
            return await readTriageEntryDetail(TriageReadEntryDetailInputV1Schema.parse(request.input), {
                sourceRelations: createTestkitSourceSessionRelations({ collections, contributions: admitted, signal: request.signal }),
                signal: request.signal,
            });
        }
        if (action === TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1) {
            return await readTriageActionsForSurface(
                TriageReadActionsInputV1Schema.parse(request.input),
                { catalog: accountKv.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1) },
            );
        }
        if (action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
            return await listTriagePinnedEntries(
                TriageListPinnedEntriesInputV1Schema.parse(request.input),
                { collections, nowMs: () => 2_000 },
            );
        }
        if (action === 'sessions/start-entry-v1') {
            const [{ startTriageEntrySession }, { TriageStartEntrySessionInputV1Schema }] = await Promise.all([
                import('../actions/entrySession.js'),
                import('../actions/entrySessionProtocol.js'),
            ]);
            return await startTriageEntrySession(
                TriageStartEntrySessionInputV1Schema.parse(request.input),
                {
                    linkSession: async (link) => {
                        const relations = createTestkitSourceSessionRelations({
                            collections: { ...collections, sessionLinks },
                            contributions: admitted,
                            signal: request.signal,
                        });
                        const result = await relations.write({ ...link, linked: true });
                        return { status: result.status === 'linked' ? 'linked' : 'failed' };
                    },
                    execute: executeSessionAction,
                    signal: request.signal,
                },
            );
        }
        if (action === 'sessions/link-entry-v1') {
            const { TriageLinkEntryToSessionInputV1Schema } = await import('../actions/sessionLinksProtocol.js');
            const linked = await linkEntryToSession({
                ...TriageLinkEntryToSessionInputV1Schema.parse(request.input),
                collections: { sessionLinks }, nowMs: 2_000,
            });
            return { v: 1, status: linked.status };
        }
        if (action === 'session.spawn_new' || action === 'session.message.send' || action === 'session.open') {
            return await executeSessionAction(action, request.input as never);
        }
        if (action === 'session.folders.create') {
            createdFolders.push(request.input);
            return { folder: {
                folderId: 'selection-folder', project: null, parentId: null, sortKey: null,
                displayState: { status: 'available', value: { name: 'Selection folder', icon: null } },
            } };
        }
        if (action === 'projects.list') {
            projectsSignal = request.signal;
            if (options.deferProjectsRead === true) {
                await new Promise<void>((resolve, reject) => {
                    releaseProjectsRead = resolve;
                    request.signal?.addEventListener('abort',
                        () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
                });
            }
            return { items: options.projects ?? [], truncated: false };
        }
        if (action === 'sessions.spawn.profiles.list') {
            referenceReads.push('sessions.spawn.profiles.list');
            return { items: options.profiles ?? [], truncated: false };
        }
        if (action === 'prompts.invocations.list') {
            referenceReads.push(action);
            return { items: [], truncated: false };
        }
        if (action === 'prompts.invocation.resolve') {
            referenceReads.push(action);
            return { status: 'resolved', text: 'Investigate the selected entries.' };
        }
        return await listTriageEntries(TriageListEntriesInputV1Schema.parse(request.input), {
            sourceInstances: collections.sourceInstances,
            readSourceSnapshot: async () => ({ contributions: admitted }),
            executeScan,
            nowMs: () => Date.now(),
        });
    }

    return {
        collections,
        sessionStates: options.sessionStates ?? {},
        dataClient,
        executeAction,
        newSessionSeeds,
        preparedNewSessionSelections,
        referenceReads,
        lifecycle,
        composerTransactions,
        spawnInputs,
        createdFolders,
        sentInputs,
        diagnostics,
        newSessionSeedResult: options.newSessionSeedResult,
        replaceActions: (actions: JsonValue) => {
            accountKv.seed(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1, actions);
        },
        deleteAction: (actionId: string) => mutateTriageAction({ catalog: accountKv.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1), mintActionId: () => 'unused' }, {
            kind: 'delete', actionId, expectedRevision: accountKv.revision(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1),
        }),
        sessionLinkQueries,
        sessionLinkPageSizes,
        get wasRetired() {
            return retired;
        },
        get projectsSignal() {
            return projectsSignal;
        },
        releaseProjectsRead: () => { releaseProjectsRead?.(); },
        setMountRetirement: (retire: () => Promise<void>) => {
            retireMounted = retire;
        },
    };
}

type Harness = ReturnType<typeof createHarness>;

const mounted: PluginUiTestkit[] = [];

async function mountShell(
    harness: Harness,
    options: Readonly<{ sourceContributions?: 'admitted' | 'absent'; onRender?: ProfilerOnRenderCallback; overlays?: boolean }> = {},
): Promise<Readonly<{
    shell: PluginUiTestkit;
    locations: readonly string[];
    invokeMounted: (operation: TriageMountedUiOperationV1) => Promise<TriageMountedUiResultV1>;
}>> {
    const locations: string[] = [];
    let published: PluginUiContextEnrichmentV1 | null = null;
    const ephemeralSharedScope = createTriageEphemeralSharedScopeFixture();
    const surfaceWithDataClient: RenderSurface = (context) => {
        const surface = cloneElement(
        // This visible semantic mount supplies the same host activity fact as
        // the real surface; the generic testkit RenderContext omits it.
        renderShellSurface({ ...context, activity: { active: true } }) as ReactElement<{
            dataClient?: PluginUiDataClient; ephemeralSharedScope?: typeof ephemeralSharedScope;
        }>,
        // The Profiler wraps the entry, so supply the same canonical host scope
        // explicitly rather than hiding the surface entry from adapter injection.
        { dataClient: harness.dataClient, ephemeralSharedScope },
        );
        return options.onRender === undefined ? surface : createElement(Profiler, { id: 'triage-list', onRender: options.onRender }, surface);
    };
    let fixture!: PluginUiTestkit;
    const executeMounted = async (input: unknown, invocationSurface: 'ui' | 'agent', signal = new AbortController().signal) => (
        await createTriageMountedUiActionHandler()(TriageMountedUiInputV1Schema.parse(input), {
            plugin: { id: 'happier.triage', version: '0.0.0' },
            contribution: { id: 'ui/mounted-v1', qualifiedId: 'happier.triage/actions/ui/mounted-v1' },
            invocationSurface, signal,
            ui: fixture.context.hostApi, ephemeralSharedScope,
        })
    );
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-187', mountNonce: 'fixture-mount-187' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: surfaceWithDataClient,
            surfaceContext: createSurfaceContextFixture(
                options.sourceContributions === 'absent'
                    ? { accountScope: { serverId: 'server-a', accountId: 'account-a' } }
                    : {
                        accountScope: { serverId: 'server-a', accountId: 'account-a' },
                        targetedContributions: SOURCE_TARGETED_CONTRIBUTIONS,
                    },
            ),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope, ...(options.overlays === undefined ? {} : { overlays: options.overlays }) }),
            handlers: {
                diagnostic: ({ data }) => { harness.diagnostics.push(data); },
                publishCurrentUiContext: ({ enrichment }) => { published = enrichment; },
                readSession: ({ sessionId }) => harness.sessionStates[sessionId] ?? null,
                watchSession: () => undefined,
                executeAction: async ({ action, input, signal }) => (
                    testkitTriageActionId(action) === TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1
                        ? await executeMounted(input, 'ui', signal)
                        : await harness.executeAction({ action, input, signal })
                ),
                openNewSession: async ({ request, preparedReviewWorkspace }) => {
                    harness.newSessionSeeds.push(request);
                    if (preparedReviewWorkspace !== undefined) {
                        harness.preparedNewSessionSelections.push(preparedReviewWorkspace);
                    }
                    if (harness.newSessionSeedResult !== undefined) throw harness.newSessionSeedResult;
                },
                selectActionInput: async ({ request }) => {
                    if ('operation' in request) {
                        return {
                            kind: 'submitted',
                            action: request.operation.action,
                            input: request.draft ?? {},
                            selection: {
                                target: {
                                    pluginId: SOURCE_TARGETED_CONTRIBUTIONS.target.pluginId,
                                    sourceCustody: SOURCE_TARGETED_CONTRIBUTIONS.target.sourceCustody,
                                },
                                point: request.operation.point,
                                contributor: {
                                    pluginId: request.operation.contributor.pluginId,
                                    contributionId: request.operation.contributor.contributionId,
                                    sourceCustody: request.operation.contributor.sourceCustody,
                                },
                            },
                            connectedAccount: { kind: 'none' },
                            // The host stamps what the reader actually saw
                            // beside their choice; the canonical result schema
                            // requires it.
                            presentation: { connectedAccountLabel: null, machineDisplayName: 'Development Mac' },
                        } as never;
                    }
                    return {
                        kind: 'serverStartDraft',
                        draft: {
                            executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                            agentTarget: {
                                kind: 'agent',
                                identity: { pluginId: 'happier.test.agent', localId: 'agent' },
                            },
                            directory: { kind: 'path', path: '/workspaces/example' },
                        } satisfies SessionServerStartSpawnDraftV1,
                    } as never;
                },
                readComposer: async ({ ref }) => {
                    if (harness.wasRetired) throw new Error('triage:test:surfaceRetired');
                    harness.lifecycle.push('composer.read');
                    return {
                        status: 'ready' as const,
                        snapshot: {
                            revision: 1,
                            ref,
                            text: '',
                            references: [],
                            attachments: [],
                            layout: 'wrap' as const,
                            capabilities: {
                                text: true,
                                references: true,
                                attachments: true,
                                submit: true,
                            },
                            state: {
                                focused: false,
                                editable: true,
                                submittable: true,
                                submitting: false,
                                running: false,
                            },
                        },
                    };
                },
                applyComposer: async ({ ref, transaction }) => {
                    if (harness.wasRetired) throw new Error('triage:test:surfaceRetired');
                    harness.lifecycle.push('composer.apply');
                    harness.composerTransactions.push({ ref, transaction });
                    return { status: 'applied' as const, revision: 2 };
                },
                // The host owns history and settlement; the surface only writes
                // the lens and consumes what settles. LIST-R2 also publishes
                // the opening route so the host can name its view.
                replacePageLocation: ({ subPath }) => {
                    locations.push(subPath);
                    return subPath;
                },
            },
        });
    });
    mounted.push(fixture);
    // `session.open` cannot resolve until this shell has actually retired. The
    // regression cases therefore fail if any bulk continuation is scheduled
    // after automatic open, just as it does in the live host.
    harness.setMountRetirement(async () => { await fixture.retire('session_opened'); });
    await act(async () => {
        const idle = () => readTriageListWindowSnapshot(fixture.context.hostApi, ephemeralSharedScope).pending === 'idle';
        if (idle()) return;
        await new Promise<void>(resolve => {
            let unsubscribe = () => {};
            const settleWindow = () => {
                if (!idle()) return;
                unsubscribe();
                resolve();
            };
            unsubscribe = subscribeToTriageListWindow(fixture.context.hostApi, settleWindow, ephemeralSharedScope);
            settleWindow();
        });
    });
    return { shell: fixture, locations, invokeMounted: async (operation) => {
        const command = published?.commands?.find((entry) => entry.command.kind === 'executeAction');
        if (command?.command.kind !== 'executeAction') throw new Error('Expected mounted action address');
        const address = TriageMountedUiInputV1Schema.parse(command.command.input);
        return await executeMounted({ mountId: address.mountId, operation }, 'agent');
    } };
}

afterEach(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
});


const gridRows = () => Array.from(
    document.querySelectorAll<HTMLElement>('[role="grid"] [role="row"]'),
);
const rowNamed = (label: string) => gridRows().find(
    (row) => row.textContent?.includes(label),
);
const selectedLabels = () => gridRows()
    .filter((row) => row.getAttribute('aria-selected') === 'true')
    .map((row) => row.textContent ?? '');

async function pressRow(
    label: string,
    modifiers: Readonly<{ shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }> = {},
): Promise<void> {
    const row = rowNamed(label);
    const primaryAction = row?.querySelector<HTMLElement>('[role="gridcell"] [role="button"]');
    expect(row).toBeDefined();
    expect(primaryAction).not.toBeNull();
    await act(async () => {
        primaryAction?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...modifiers }));
    });
}

async function chooseRow(label: string): Promise<void> {
    const mode = document.querySelector<HTMLElement>('[data-testid="happier-list-selection-mode"]');
    if (mode?.textContent !== 'Done') {
        await act(async () => { mode?.click(); });
    }
    await pressRow(label);
}

/**
 * The bulk action picker: one compact menu ("Action · Ask") in the list toolbar beside "Done", so a live
 * selection never pushes an inline list of buttons into the rows. Read the way a reader does: open the menu, read
 * its radio rows, close it again.
 */
/** With several entries chosen the bar asks who looks after them; attaching waits under its ⋯. */
async function attachChosen(shell: PluginUiTestkit): Promise<void> {
    const more = document.querySelector<HTMLElement>('[data-testid="triage-bulk-action-bar"] [aria-label="More actions"]')!;
    await act(async () => { more.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    await act(async () => { await shell.press(await shell.getByRole('menuitem', { name: 'Attach to New Session' })); });
}

async function offeredBulkActionLabels(shell: PluginUiTestkit): Promise<readonly string[]> {
    await openToolbarMenu(shell, 'Action');
    const rows = await shell.getAllByRole('menuitemradio');
    const labels = rows.map((row) => row.name ?? '');
    await openToolbarMenu(shell, 'Action');
    const trigger = (await shell.getAllByRole('button')).find((candidate) => candidate.name?.startsWith('Action:') === true);
    if (trigger?.state?.expanded === true) await act(async () => { await shell.press(trigger); });
    return labels;
}

async function settle(): Promise<void> {
    for (let turn = 0; turn < 6; turn += 1) {
        await act(async () => { await Promise.resolve(); });
    }
}

async function chooseBulkAction(shell: PluginUiTestkit, label: string): Promise<void> {
    await pressToolbarMenuItem(shell, 'Action', 'menuitemradio', label);
    await settle();
}

describe('selecting several PRs & Issues rows', () => {
    it('reads only visible entry relations despite many unrelated Account link pages', async () => {
        const working: SessionStateV1 = {
            sessionId: 'visible-session', lifecycle: 'active', runtime: 'working', operational: 'working',
            pendingPermissions: [], workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
        };
        const harness = createHarness({ sessionStates: { 'visible-session': working } });
        const entryRef = { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' };
        for (let index = 0; index < 1002; index += 1) {
            const result = await linkEntryToSession({
                collections: harness.collections,
                entryRef: index === 0 ? entryRef : { ...entryRef, entryId: `unrelated-${index}` },
                sessionId: index === 0 ? 'visible-session' : `unrelated-session-${index}`,
                display: { locator: testkitLocator(), scopeLabel: 'example/repository' }, nowMs: index + 1,
            });
            expect(result.status).toBe('linked');
        }
        await mountShell(harness);
        await vi.waitFor(async () => {
            await settle();
            expect(document.body.textContent).toContain('With an agent');
        });
        // One exact entry-set query covers the three visible entries, regardless
        // of the many Account-wide pages an inventory walk would traverse.
        expect({
            exactRelations: harness.sessionLinkQueries.every(query => query.prefixes?.length
                === gridRows().filter(row => row.closest('[data-testid^="triage-entry-drag:"]')).length),
            continued: harness.sessionLinkQueries.some(query => query.cursor !== undefined),
            queries: harness.sessionLinkQueries.length,
            rowsRead: harness.sessionLinkPageSizes.reduce((sum, size) => sum + size, 0),
        }).toEqual({
            exactRelations: true, continued: false,
            queries: 1,
            rowsRead: 1,
        });
    });

    it('follows the visible relation cursor before publishing the linked work group', async () => {
        const sessionId = 'visible-200';
        const harness = createHarness({ sessionStates: { [sessionId]: {
            sessionId, lifecycle: 'active', runtime: 'working', operational: 'working',
            pendingPermissions: [], workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
        } } });
        for (let index = 0; index < 201; index += 1) {
            expect((await linkEntryToSession({
                collections: harness.collections,
                entryRef: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' },
                sessionId: `visible-${index}`,
                display: { locator: testkitLocator(), scopeLabel: 'example/repository' }, nowMs: index + 1,
            })).status).toBe('linked');
        }
        await mountShell(harness);
        await vi.waitFor(async () => {
            await settle();
            expect(document.body.textContent).toContain('With an agent');
        });
        const continuationReads = harness.sessionLinkQueries.filter(query => query.cursor !== undefined);
        expect(continuationReads).toHaveLength(1);
        expect(continuationReads[0]!.prefixes).toHaveLength(3);
        expect(harness.sessionLinkQueries.some(query => query.cursor === undefined
            && JSON.stringify(query.prefixes) === JSON.stringify(continuationReads[0]!.prefixes))).toBe(true);
        expect(harness.sessionLinkPageSizes.reduce((sum, size) => sum + size, 0)).toBe(201);
    });

    it('keeps one sequential row stop and named Move access in the composed Triage Collection', async () => {
        await mountShell(createHarness(), { overlays: true });
        await settle();
        const rows = gridRows().filter(row => row.closest('[data-testid^="triage-entry-drag:"]'));
        expect(rows.length).toBeGreaterThan(1);
        const primary = (row: HTMLElement) => row.querySelector<HTMLElement>('[role="gridcell"] [role="button"]')!;
        const secondary = (row: HTMLElement) => [
            row.closest<HTMLElement>('[data-testid^="triage-entry-drag:"]')!,
            ...(row.closest('[data-testid^="triage-entry-drag:"]')?.querySelectorAll<HTMLElement>('[aria-label="More actions"]') ?? []),
        ];
        const focused = rows[1]!;
        await act(async () => { primary(focused).focus(); });
        expect(secondary(focused).length).toBeGreaterThanOrEqual(1);
        expect(primary(focused).tabIndex).toBe(0);
        expect(secondary(focused).every(control => control.tabIndex === -1)).toBe(true);
        for (const row of rows.filter(row => row !== focused)) {
            expect(primary(row).tabIndex).toBe(-1);
            expect(secondary(row).every(control => control.tabIndex === -1)).toBe(true);
        }
        expect(secondary(focused).every(control => Boolean(control.getAttribute('aria-label')))).toBe(true);
        const sequential = rows.flatMap(row => Array.from(row.closest<HTMLElement>('[data-testid^="triage-entry-drag:"]')!
            .querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')))
            .filter(control => control.tabIndex >= 0 && !control.matches(':disabled'));
        expect(sequential).toEqual([primary(focused)]);
        expect(focused.querySelector('[data-testid$=":peek"]')).toBeNull();
        await act(async () => { primary(focused).dispatchEvent(new KeyboardEvent('keydown', {
            key: 'F10', shiftKey: true, bubbles: true, cancelable: true,
        })); });
        const menuLabels = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(item => item.textContent ?? '');
        expect(menuLabels.some(label => label.includes('Move item'))).toBe(true);
        expect(selectedLabels()).toEqual([]);
    });

    it('does not claim unreadable linked activity after an empty link read fails persistently', async () => {
        let unreachable = false;
        const harness = createHarness({ sessionLinkReadFails: () => unreachable });
        const { shell } = await mountShell(harness);
        await settle();
        unreachable = true;
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Refresh' })); });
        await settle();
        expect(document.body.textContent).not.toContain('Some linked Session activity could not be read.');
        expect(rowNamed('Replace the duplicated normalizer')).toBeDefined();
        expect(harness.diagnostics).toContainEqual(expect.objectContaining({
            code: 'triage_session_links_read_unavailable',
            details: { code: 'internal_error', retryable: false },
        }));
    });

    it('settles a retryable Account link refusal without replay and recovers only on explicit Retry', async () => {
        let failuresRemaining = 0;
        let relationAttempts = 0;
        const harness = createHarness({ sessionStates: { 'linked-session': {
            sessionId: 'linked-session', lifecycle: 'active', runtime: 'idle',
            operational: 'ready', pendingPermissions: [],
            workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' },
        } }, sessionLinkReadError: () => {
            relationAttempts += 1;
            if (failuresRemaining === 0) return undefined;
            failuresRemaining -= 1;
            return new PluginError({ code: 'plugin_account_storage_unavailable', retryable: true });
        } });
        await linkEntryToSession({
            collections: harness.collections,
            entryRef: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' },
            sessionId: 'linked-session',
            display: { locator: testkitLocator(), scopeLabel: 'example/repository' }, nowMs: 1,
        });
        const { shell } = await mountShell(harness);
        await settle();
        const initialAttempts = relationAttempts;
        failuresRemaining = 1;
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Refresh' })); });
        await settle();
        await vi.waitFor(async () => {
            await settle();
            expect(document.body.textContent).toContain('Some linked Session activity could not be read.');
        });
        expect(relationAttempts - initialAttempts).toBe(1);
        expect(failuresRemaining).toBe(0);
        expect(harness.diagnostics).toContainEqual(expect.objectContaining({
            code: 'triage_session_links_read_unavailable',
            details: { code: 'plugin_account_storage_unavailable', retryable: true },
        }));
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Retry' })); });
        await settle();
        expect(relationAttempts - initialAttempts).toBe(2);
        expect(document.body.textContent).not.toContain('Some linked Session activity could not be read.');
    });

    it('groups linked working Sessions live without opening a detail', async () => {
        const working: SessionStateV1 = {
            sessionId: 'working-session', lifecycle: 'active', runtime: 'working',
            operational: 'working', pendingPermissions: [],
            workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
        };
        const harness = createHarness({ sessionStates: { 'working-session': working } });
        await linkEntryToSession({
            collections: harness.collections,
            entryRef: { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' },
            sessionId: 'working-session',
            display: { locator: testkitLocator(), scopeLabel: 'example/repository' },
            nowMs: 1,
        });
        let commits = 0;
        const { shell, locations } = await mountShell(harness, { onRender: () => { commits += 1; } });
        await vi.waitFor(async () => {
            await act(async () => { await Promise.resolve(); });
            expect(document.body.textContent).toContain('With an agent');
        });
        expect(rowNamed('Replace the duplicated normalizer')).toBeDefined();
        expect(locations).toEqual(['']);

        await settle();
        const commitsBeforeTitle = commits;
        harness.sessionStates['working-session'] = { ...working, title: 'A different Session title' };
        await act(async () => { shell.invalidateSession('working-session', `sha256:${'1'.repeat(64)}`); });
        await settle();
        expect(commits - commitsBeforeTitle).toBe(0);

        harness.sessionStates['working-session'] = {
            ...working, runtime: 'idle', operational: 'ready',
            workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' },
        };
        await act(async () => { shell.invalidateSession('working-session', `sha256:${'2'.repeat(64)}`); });
        await vi.waitFor(async () => {
            await act(async () => { await Promise.resolve(); });
            expect(document.body.textContent).not.toContain('With an agent');
        });
        expect(rowNamed('Replace the duplicated normalizer')).toBeDefined();
    });

    it('retains known working groups during a link read failure and recovers through explicit retry', async () => {
        let unreachable = false;
        const harness = createHarness({
            sessionLinkReadFails: () => unreachable,
            sessionStates: { 'working-session': {
                sessionId: 'working-session', lifecycle: 'active', runtime: 'working',
                operational: 'working', pendingPermissions: [],
                workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
            } },
        });
        const entryRef = { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' };
        await linkEntryToSession({
            collections: harness.collections, entryRef, sessionId: 'working-session',
            display: { locator: testkitLocator(), scopeLabel: 'example/repository' }, nowMs: 1,
        });
        const { shell } = await mountShell(harness);
        await vi.waitFor(async () => {
            await act(async () => { await Promise.resolve(); });
            expect(document.body.textContent).toContain('With an agent');
        });

        unreachable = true;
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Refresh' })); });
        await vi.waitFor(async () => {
            await act(async () => { await Promise.resolve(); });
            expect(document.body.textContent).toContain('Some linked Session activity could not be read.');
        });
        expect(document.body.textContent).toContain('With an agent');

        unreachable = false;
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Retry' })); });
        await vi.waitFor(async () => {
            await act(async () => { await Promise.resolve(); });
            expect(document.body.textContent).not.toContain('Some linked Session activity could not be read.');
        });
        expect(document.body.textContent).toContain('With an agent');
    });

    it('enters the same selection mode from touch without opening a detail', async () => {
        const { locations } = await mountShell(createHarness());
        const before = locations.length;
        const enter = document.querySelector<HTMLElement>(
            '[data-testid="happier-list-selection-mode"]',
        );
        expect(enter).not.toBeNull();

        await act(async () => { enter?.click(); });
        await pressRow('Replace the duplicated normalizer');
        await pressRow('Migrate the sessions list');

        expect(selectedLabels()).toEqual([
            expect.stringContaining('Replace the duplicated normalizer'),
            expect.stringContaining('Migrate the sessions list'),
        ]);
        expect(document.querySelector('[data-testid="triage-bulk-action-bar"]')).not.toBeNull();
        expect(locations.slice(before)).toEqual([]);
    });

    it('builds a keyed set in explicit selection mode without opening a detail', async () => {
        const { locations } = await mountShell(createHarness());
        const before = locations.length;

        await chooseRow('Replace the duplicated normalizer');
        // Asserted before the second press so this states the contract rather
        // than reporting its consequence: a selection-mode press builds a set, and an
        // opened detail replaces the list in the stacked composition, which
        // would leave the next row unreachable.
        expect(locations.slice(before)).toEqual([]);

        await chooseRow('Migrate the sessions list');

        expect(selectedLabels()).toEqual([
            expect.stringContaining('Replace the duplicated normalizer'),
            expect.stringContaining('Migrate the sessions list'),
        ]);
        // The detail cursor never moved, so the route owner wrote nothing: a set
        // is not a selection, and collapsing the two would open an entry the
        // reader did not ask for.
        expect(locations.slice(before)).toEqual([]);
    });

    it('extends a contiguous run from the anchor with Shift', async () => {
        const { locations } = await mountShell(createHarness());
        const before = locations.length;

        await chooseRow('Replace the duplicated normalizer');
        expect(locations.slice(before)).toEqual([]);

        await pressRow('Migrate the sessions list', { shiftKey: true });

        expect(selectedLabels()).toHaveLength(3);
        expect(locations.slice(before)).toEqual([]);
    });

    it('offers direct destinations at once, and not for an action without an instruction', async () => {
        // Anti-dormancy: the bar, the action catalog it reads and the bulk
        // executor behind it are reachable from the mounted list, not just
        // present in the tree. Before this they were built and consumed by
        // nothing.
        const { shell, locations } = await mountShell(createHarness({
            repositories: {
                '17': {
                    kind: 'github',
                    deployment: 'https://example.test',
                    repository: 'example/repository',
                },
            },
        }), { overlays: true });
        const before = locations.length;

        expect(document.querySelector('[data-testid="triage-bulk-action-bar"]')).toBeNull();

        await chooseRow('Replace the duplicated normalizer');

        expect(document.querySelector('[data-testid="triage-bulk-action-bar"]')).not.toBeNull();
        // Before anything is chosen the bar stands on an action that works on the entry, so every way to begin is there.
        const missing = 'This action needs an instruction before it can start work.';
        expect(document.querySelector('[data-testid="triage-bulk-oneSessionForAllEntries"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="triage-bulk-oneSessionPerEntry"]')).not.toBeNull();
        expect(document.body.textContent).not.toContain(missing);

        // Ask deliberately opens an editable Composer without inventing a task
        // instruction. It can attach the selection, but it cannot direct-send
        // an empty task into one or several Sessions. Choosing it says why two buttons are gone.
        await chooseBulkAction(shell, 'Ask');
        expect(document.querySelector('[data-testid="triage-bulk-oneSessionForAllEntries"]')).toBeNull();
        expect(document.querySelector('[data-testid="triage-bulk-oneSessionPerEntry"]')).toBeNull();
        expect(document.querySelector('[data-testid="triage-bulk-attachAllToNewSession"]')).not.toBeNull();
        expect(document.body.textContent).toContain(missing);

        // Fix owns a shipped fallback instruction, so choosing it makes both
        // direct destinations real as well.
        await chooseBulkAction(shell, 'Fix');
        for (const destination of [
            'oneSessionForAllEntries',
            'oneSessionPerEntry',
            'attachAllToNewSession',
        ]) {
            expect(
                document.querySelector(`[data-testid="triage-bulk-${destination}"]`),
                destination,
            ).not.toBeNull();
        }
        // Building a set never opened a detail, so the bar cannot have arrived
        // by replacing the list.
        expect(locations.slice(before)).toEqual([]);
    });

    it('offers a shared Session with explicit project choice across different repositories', async () => {
        const harness = createHarness({
            actions: {
                v: 1,
                actions: [{
                    actionId: 'fix-repository',
                    label: 'Fix repository',
                    enabled: true,
                    appliesTo: ['pullRequest'],
                    profileId: null,
                    workspaceMode: 'repository',
                    target: {
                        kind: 'agent',
                        promptInvocationId: null,
                        seededFallbackInstruction: 'Start this entry.',
                        delivery: 'send',
                    },
                }],
            },
            repositories: {
                '17': { kind: 'github', deployment: 'https://example.test', repository: 'example/one' },
                '18': { kind: 'github', deployment: 'https://example.test', repository: 'example/two' },
            },
        });
        await mountShell(harness);

        await chooseRow('Replace the duplicated normalizer');
        await chooseRow('Extract the selection reducer');

        expect(document.querySelector('[data-testid="triage-bulk-oneSessionForAllEntries"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="triage-bulk-oneSessionPerEntry"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="triage-bulk-action-bar"] [aria-label="More actions"]')).not.toBeNull();
    });

    it('offers only the configured actions the selected subjects are offered', async () => {
        // `appliesTo` answers WHICH SUBJECTS an action is offered on
        // (`PLAN.md` §0a). The seeded `Review` action is pull-request-only, so
        // an issue-only set must not be offered it: a control whose every
        // reachable outcome is `actionInapplicable` is a dead end the offer
        // owner already knows about.
        const { shell } = await mountShell(createHarness({ kindId: 'issue' }), { overlays: true });

        await chooseRow('Replace the duplicated normalizer');

        const offered = await offeredBulkActionLabels(shell);
        expect(offered).toEqual(['Ask', 'Fix']);
    });

    it('still offers a pull-request-only action to a pull-request set', async () => {
        // The positive twin: the filter above must narrow by subject, not
        // simply stop offering the third action.
        const { shell } = await mountShell(createHarness(), { overlays: true });

        await chooseRow('Replace the duplicated normalizer');

        // The choice is one compact control; the list keeps its space (no inline group of full-width buttons).
        expect(document.querySelector('[role="radiogroup"][aria-label="Action"]')).toBeNull();
        const offered = await offeredBulkActionLabels(shell);
        expect(offered).toEqual(['Ask', 'Fix', 'Review', 'Explain this PR in chat']);
    });

    it('does not run a bulk action deleted from the authoritative catalog before the press', async () => {
        const harness = createHarness();
        const { shell } = await mountShell(harness, { overlays: true });
        await chooseRow('Replace the duplicated normalizer');
        expect(await offeredBulkActionLabels(shell)).toContain('Fix');
        await chooseBulkAction(shell, 'Fix');

        // Another device deletes the built-in after this mount rendered the
        // seeded action. The press must re-read Account KV before any profile,
        // prompt, project, Session or Composer work begins.
        expect(await harness.deleteAction('fix')).toMatchObject({ status: 'applied' });
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'A session each' }));
        });
        await settle();

        expect(harness.referenceReads).toEqual([]);
        expect(harness.lifecycle).toEqual([]);
        expect(harness.spawnInputs).toEqual([]);
        expect(harness.composerTransactions).toEqual([]);
        expect(await offeredBulkActionLabels(shell)).not.toContain('Fix');
    });

    it('keeps the count and the clear control when nothing configured applies', async () => {
        // Narrowing the offer must not be able to take the shared bar away: a
        // reader who has selected rows still has to see how many and be able to
        // let them go, and the reason nothing is offered is said rather than
        // left as an empty footer.
        const harness = createHarness({
            actions: {
                v: 1,
                actions: [{
                    actionId: 'triage-errors',
                    label: 'Triage errors',
                    enabled: true,
                    appliesTo: ['errorIssue'],
                    profileId: null,
                    workspaceMode: 'reference_only',
                    target: { kind: 'agent', promptInvocationId: null, delivery: 'compose' },
                }],
            },
        });
        for (const action of TRIAGE_DEFAULT_ACTIONS_V1) {
            expect(await harness.deleteAction(action.actionId)).toMatchObject({ status: 'applied' });
        }
        await mountShell(harness);

        await chooseRow('Replace the duplicated normalizer');

        expect(document.querySelector('[data-testid="triage-bulk-action-bar"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="triage-bulk-oneSessionForAllEntries"]')).toBeNull();
        expect(document.body.textContent).toContain('1 selected');
        expect(document.body.textContent).toContain('None of your configured actions');
    });

    it.each(['ui', 'agent'])('shows one truthful Stop control and stops later bulk work for the %s caller', async (caller) => {
        const harness = createHarness({ deferProjectsRead: true });
        const { shell, invokeMounted } = await mountShell(harness, { overlays: true });
        await chooseRow('Replace the duplicated normalizer');
        await chooseBulkAction(shell, 'Fix');

        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'A session each' }));
        });
        await settle();
        expect(harness.projectsSignal).toBeDefined();
        expect(harness.projectsSignal?.aborted).toBe(false);

        await act(async () => {
            const buttons = await shell.getAllByRole('button');
            expect(buttons.filter((button) => button.name === 'Stop')).toHaveLength(1);
            expect(buttons.some((button) => button.name === 'Clear selection')).toBe(false);
            if (caller === 'ui') await shell.press(await shell.getByRole('button', { name: 'Stop' }));
            else expect(await invokeMounted({ kind: 'cancelRun' })).toEqual({ status: 'applied' });
        });
        await settle();

        // Stop withdraws the bulk run; the finite reference read can finish
        // without admitting any later Session or Composer work (5ddd64b500).
        await act(async () => { harness.releaseProjectsRead(); });
        await settle();
        expect(harness.lifecycle).toEqual([]);
        expect(harness.newSessionSeeds).toEqual([]);
        expect(await shell.queryByRole('button', { name: 'Stop' })).toBeUndefined();
        expect(selectedLabels()).toHaveLength(1);
        expect(document.querySelector('[data-testid="triage-bulk-action-bar"]')).not.toBeNull();
    });

    it('settles applicability before it spends a host read on the action\u2019s references', async () => {
        // The reachable ordering case: the rows were retained from a source
        // contribution the host no longer admits, so no selected entry resolves
        // a workflow subject. Resolving the action's launch profile first spends
        // a host read on a press that can start nothing and then reports the
        // profile as the reason, which sends the reader to Configure actions to
        // fix something that is not what stopped them.
        const harness = createHarness({
            actions: {
                v: 1,
                actions: [{
                    actionId: 'ask',
                    label: 'Ask',
                    enabled: true,
                    appliesTo: ['issue', 'pullRequest', 'errorIssue', 'other'],
                    profileId: 'profile-that-is-gone',
                    workspaceMode: 'reference_only',
                    target: { kind: 'agent', promptInvocationId: 'prompt-1', delivery: 'send' },
                }],
            },
        });
        const { shell } = await mountShell(harness, { sourceContributions: 'absent' });

        await chooseRow('Replace the duplicated normalizer');
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'One session for all' }));
        });
        await settle();

        expect(harness.referenceReads).toEqual([]);
        expect(document.body.textContent).toContain('1 could not be used');
        expect(document.body.textContent).not.toContain('preset no longer exists');
    });

    it('hands every selected entry to the host-owned New Session seed', async () => {
        const harness = createHarness();
        const { shell, locations } = await mountShell(harness, { overlays: true });

        await chooseRow('Replace the duplicated normalizer');
        await chooseRow('Extract the selection reducer');

        await attachChosen(shell);
        await settle();

        // The plugin asks the host once; it does not create a Session, a link
        // or a second draft owner while the reader is still editing the seed.
        expect(harness.newSessionSeeds).toHaveLength(1);
        expect(harness.newSessionSeeds[0]).toMatchObject({
            attachments: [{
                value: {
                    value: { entryRef: expect.objectContaining({ entryId: '17' }) },
                },
            }, {
                value: {
                    value: { entryRef: expect.objectContaining({ entryId: '18' }) },
                },
            }],
        });
        expect(locations).toEqual(['']);
    });

    it('carries a Launch Profile worktree answer into the attach-all seed', async () => {
        const harness = createHarness({
            actions: {
                v: 1,
                actions: [{
                    actionId: 'attach-worktree',
                    label: 'Attach in worktree',
                    enabled: true,
                    appliesTo: ['pullRequest'],
                    profileId: 'profile-worktree',
                    workspaceMode: 'repository',
                    target: { kind: 'agent', promptInvocationId: null, delivery: 'compose' },
                }],
            },
            profiles: [{
                id: 'profile-worktree',
                name: 'Worktree repair',
                placement: 'automatic',
                checkout: 'create_worktree',
            }],
        });
        const { shell } = await mountShell(harness, { overlays: true });
        await chooseRow('Replace the duplicated normalizer');
        await chooseRow('Extract the selection reducer');
        await attachChosen(shell);
        await settle();

        expect(harness.newSessionSeeds).toHaveLength(1);
        expect(harness.newSessionSeeds[0]).toMatchObject({
            profileId: 'profile-worktree',
            checkoutIntent: 'createWorktree',
            attachments: [{
                value: { value: { entryRef: expect.objectContaining({ entryId: '17' }) } },
            }, {
                value: { value: { entryRef: expect.objectContaining({ entryId: '18' }) } },
            }],
        });
    });

    it('refuses a multi-PR prepared workspace before choosing one entry as the checkout owner', async () => {
        const harness = createHarness({
            actions: {
                v: 1,
                actions: [{
                    actionId: 'attach-prepared-review',
                    label: 'Attach in prepared review workspace',
                    enabled: true,
                    appliesTo: ['pullRequest'],
                    profileId: null,
                    workspaceMode: 'pull_request',
                    target: { kind: 'agent', promptInvocationId: null, delivery: 'compose' },
                }],
            },
        });
        const { shell, locations } = await mountShell(harness);

        await chooseRow('Replace the duplicated normalizer');
        await chooseRow('Extract the selection reducer');
        await settle();

        expect(await shell.queryByRole('button', { name: 'Attach to New Session' })).toBeUndefined();
        expect(harness.newSessionSeeds).toEqual([]);
        expect(harness.preparedNewSessionSelections).toEqual([]);
        expect(harness.lifecycle).toEqual([]);
        expect(harness.wasRetired).toBe(false);
        expect(locations).toEqual(['']);
        expect(document.body.textContent).toContain('Each pull request needs its own review workspace.');
        expect(document.body.textContent).not.toContain('could not be used');
    });

    it('carries one bulk-selected PR through the exact prepared-workspace operation', async () => {
        const repository = { kind: 'github', deployment: 'https://example.test', repository: 'example/repository' } as const;
        const harness = createHarness({
            omitScanReviewRevision: true,
            repositories: { '17': repository },
            projects: [{
                projectKey: { id: 'prepared-review-project' },
                serverId: 'server-a', machineId: 'machine-a', rootPath: '/workspaces/example',
                forge: repository, reachable: true, worktrees: [],
            }],
            actions: {
                v: 1,
                actions: [{
                    actionId: 'attach-prepared-review',
                    label: 'Attach in prepared review workspace',
                    enabled: true,
                    appliesTo: ['pullRequest'],
                    profileId: null,
                    workspaceMode: 'pull_request',
                    target: { kind: 'agent', promptInvocationId: null, delivery: 'compose' },
                }],
            },
        });
        const { shell } = await mountShell(harness);
        // Prepared checkout joins the current admitted source operation with
        // the durable configured-source row. Let that canonical Account read
        // settle before exercising the press.
        await settle();

        await chooseRow('Replace the duplicated normalizer');
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Attach to New Session' })); });
        await act(async () => { await vi.waitFor(() => {
            expect(harness.newSessionSeeds, document.body.textContent ?? '').toHaveLength(1);
        }); });

        expect(harness.newSessionSeeds).toEqual([
            expect.objectContaining({
                checkoutIntent: 'preparedReviewWorkspace',
            }),
        ]);
        expect((harness.newSessionSeeds[0] as { placement?: { directory?: string } })
            .placement?.directory).toBeUndefined();
        expect(harness.preparedNewSessionSelections).toEqual([
            expect.objectContaining({ operation: PREPARE_REVIEW_WORKSPACE_OPERATION }),
        ]);
        expect(harness.lifecycle).toEqual([]);
    });

    it('shows a refused bulk seed with the host code and request id', async () => {
        const harness = createHarness({
            newSessionSeedResult: new PluginError({ code: 'target_unavailable', details: { requestId: 'bulk-seed-request' } }),
        });
        const { shell } = await mountShell(harness, { overlays: true });
        await chooseRow('Replace the duplicated normalizer');
        await chooseRow('Extract the selection reducer');
        await attachChosen(shell);
        await settle();
        expect(harness.newSessionSeeds).toHaveLength(1);
        const details = await shell.queryByRole('button', { name: 'Details' });
        expect(details).toBeDefined();
        if (details === undefined) return;
        await act(async () => { await shell.press(details); });
        expect(document.body.textContent).toContain('target_unavailable');
        expect(document.body.textContent).toContain('bulk-seed-request');
    });

    it('honours a direct bulk destination even when the action defaults to compose', async () => {
        // The destination is an explicit reader choice. It overrides the
        // single-entry compose default and reaches the canonical structured
        // Session-input path; the default must not make two of three shipped
        // bulk destinations dead controls.
        const harness = createHarness({
            actions: {
                v: 1,
                actions: [{
                    actionId: 'compose-all',
                    label: 'Compose all',
                    enabled: true,
                    appliesTo: ['pullRequest'],
                    profileId: null,
                    workspaceMode: 'reference_only',
                    target: {
                        kind: 'agent',
                        promptInvocationId: 'prompt-1',
                        delivery: 'compose',
                    },
                }],
            },
        });
        const { shell } = await mountShell(harness);

        await chooseRow('Replace the duplicated normalizer');
        await chooseRow('Extract the selection reducer');
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'One session for all' }));
        });
        await settle();

        // Prompt resolution crosses an additional host round trip. Wait for
        // the real sequence's terminal boundary rather than a fixed tick count.
        await expect.poll(() => harness.lifecycle.at(-1)).toBe('session.open');
        expect(harness.lifecycle.filter((step) => step === 'session.spawn_new')).toHaveLength(1);
        expect(harness.lifecycle.filter((step) => step === 'session.message.send')).toHaveLength(1);
        expect(harness.lifecycle.at(-1)).toBe('session.open');
        expect(harness.spawnInputs).toHaveLength(1);
        expect(harness.sentInputs).toMatchObject([
            {
                message: 'Investigate the selected entries.',
                attachments: [
                    { value: { value: { entryRef: { entryId: '17' } } } },
                    { value: { value: { entryRef: { entryId: '18' } } } },
                ],
            },
        ]);
        expect(harness.composerTransactions).toEqual([]);
        expect(harness.wasRetired).toBe(true);
    });

    it('opens one coordinator for the exact selection with the default Ask action', async () => {
        const harness = createHarness();
        const { shell } = await mountShell(harness);

        await chooseRow('Replace the duplicated normalizer');
        await chooseRow('Extract the selection reducer');
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Let an agent organise it' }));
        });

        await expect.poll(() => harness.lifecycle.at(-1), { message: document.body.textContent ?? '' }).toBe('session.open');
        expect(harness.spawnInputs).toEqual([expect.objectContaining({
            roleId: 'orchestrator',
            initialTriggers: [expect.objectContaining({
                target: { kind: 'inline', definition: expect.objectContaining({ version: 1 }) },
            })],
        })]);
        expect(harness.createdFolders).toEqual([]);
        expect(harness.sentInputs).toMatchObject([{ attachments: [
            { value: { value: { entryRef: { entryId: '17' } } } },
            { value: { value: { entryRef: { entryId: '18' } } } },
        ] }]);
    });

    it('omits incompatible formal-review bulk destinations with an announced reason', async () => {
        // A formal review has one selected-PR scope and one prepared workspace.
        // A multi-entry bulk destination cannot truthfully choose either fact,
        // so V1 reports the refusal and leaves Attach to New Session available
        // without creating a Triage-local collection of drafts.
        const harness = createHarness({
            actions: {
                v: 1,
                actions: [{
                    actionId: 'formal-review',
                    label: 'Formal review',
                    enabled: true,
                    appliesTo: ['pullRequest'],
                    profileId: null,
                    workspaceMode: 'pull_request',
                    target: {
                        kind: 'reviewStart',
                        promptInvocationId: null,
                        seededFallbackInstruction: 'Review this change.',
                    },
                }],
            },
        });
        const { shell, locations } = await mountShell(harness);

        await chooseRow('Replace the duplicated normalizer');
        await chooseRow('Extract the selection reducer');

        await expect(shell.getByRole('button', { name: 'One session for all' })).rejects.toThrow();
        await expect(shell.getByRole('button', { name: 'A session each' })).rejects.toThrow();
        await expect(shell.getByRole('button', { name: 'Attach to New Session' })).rejects.toThrow();

        expect(harness.referenceReads).toEqual([]);
        expect(harness.lifecycle).toEqual([]);
        expect(harness.spawnInputs).toEqual([]);
        expect(harness.composerTransactions).toEqual([]);
        expect(harness.newSessionSeeds).toEqual([]);
        expect(harness.wasRetired).toBe(false);
        expect(locations).toEqual(['']);
        await expect(shell.getByRole('status', {
            name: 'A formal code review cannot be started in bulk from here, so nothing was started.',
        })).resolves.toBeDefined();
    });

    it('delivers every per-entry structured input through the canonical start owner', async () => {
        // The per-entry destination has no honest final destination to open:
        // guessing a first or last Session both retires the batch's owner and
        // drops the other units. Each unit therefore starts independently,
        // with its prompt and attachment admitted by the canonical start owner
        // after that owner's durable link. Bulk does not invent a second send
        // path and does not pick one unit as a navigation winner.
        const harness = createHarness({
            actions: {
                v: 1,
                actions: [{
                    actionId: 'send-each',
                    label: 'Send each',
                    enabled: true,
                    appliesTo: ['pullRequest'],
                    profileId: null,
                    workspaceMode: 'reference_only',
                    target: {
                        kind: 'agent',
                        promptInvocationId: 'prompt-1',
                        delivery: 'send',
                    },
                }],
            },
        });
        const { shell } = await mountShell(harness);

        await chooseRow('Replace the duplicated normalizer');
        await chooseRow('Extract the selection reducer');
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'A session each' }));
        });
        await settle();

        expect(harness.lifecycle.filter((step) => step === 'session.spawn_new'), document.body.textContent ?? '').toHaveLength(2);
        expect(harness.lifecycle.filter((step) => step === 'session.message.send')).toHaveLength(2);
        expect(harness.createdFolders).toEqual([{ name: 'Replace the duplicated normalizer +1' }]);
        expect(harness.spawnInputs).toMatchObject([
            { organizationPlacement: { sectionId: 'selection-folder' } },
            { organizationPlacement: { sectionId: 'selection-folder' } },
        ]);
        expect(harness.sentInputs).toMatchObject([
            {
                message: 'Investigate the selected entries.',
                attachments: [{ value: { value: { entryRef: expect.objectContaining({ entryId: '17' }) } } }],
            },
            {
                message: 'Investigate the selected entries.',
                attachments: [{ value: { value: { entryRef: expect.objectContaining({ entryId: '18' }) } } }],
            },
        ]);
        expect(harness.wasRetired).toBe(false);
        expect(document.body.textContent).toContain('2 started');
        expect(document.body.textContent).not.toMatch(/unconfirmed|not started|could not be used/u);
    });

    it('names the one Session a selection started, shows its agent on the row and opens it from there', async () => {
        const harness = createHarness({ sessionStates: { 'session-1': {
            sessionId: 'session-1', lifecycle: 'active', runtime: 'working', operational: 'working', pendingPermissions: [],
            workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
        } }, actions: { v: 1, actions: [{
            actionId: 'send-each', label: 'Send each', enabled: true, appliesTo: ['pullRequest'], profileId: null,
            workspaceMode: 'reference_only', target: { kind: 'agent', promptInvocationId: 'prompt-1', delivery: 'send' },
        }] } });
        const { shell } = await mountShell(harness);
        await chooseRow('Replace the duplicated normalizer');
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'A session each' })); });
        await settle();

        expect(document.body.textContent).toContain('Started · Replace the duplicated normalizer');
        await vi.waitFor(async () => {
            await act(async () => { await Promise.resolve(); });
            expect(document.body.textContent).toContain('With an agent');
        });
        expect(harness.lifecycle).not.toContain('session.open');
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Open' })); });
        await settle();
        expect(harness.lifecycle).toContain('session.open');
    });

    it.each([
        { caller: 'ui', deleted: false }, { caller: 'agent', deleted: false },
        { caller: 'ui', deleted: true }, { caller: 'agent', deleted: true },
    ] as const)('lets the $caller caller retry only offered unfinished per-entry units (deleted: $deleted)', async ({ caller, deleted }) => {
        const harness = createHarness({
            failSpawnAttempt: 2,
            actions: {
                v: 1,
                actions: [{
                    actionId: 'send-each',
                    label: 'Send each',
                    enabled: true,
                    appliesTo: ['pullRequest'],
                    profileId: null,
                    workspaceMode: 'reference_only',
                    target: {
                        kind: 'agent',
                        promptInvocationId: 'prompt-1',
                        delivery: 'send',
                    },
                }],
            },
        });
        const { shell, invokeMounted } = await mountShell(harness);

        await chooseRow('Replace the duplicated normalizer');
        await chooseRow('Extract the selection reducer');
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'A session each' }));
        });
        await settle();

        expect(harness.spawnInputs).toHaveLength(2);
        const firstCreationKey = (harness.spawnInputs[0] as { creationKey: string }).creationKey;
        const unfinishedCreationKey = (harness.spawnInputs[1] as { creationKey: string }).creationKey;
        const retry = await shell.getByRole('button', { name: 'Try again' });

        if (deleted) expect(await harness.deleteAction('send-each')).toMatchObject({ status: 'applied' });

        await act(async () => {
            if (caller === 'ui') await shell.press(retry);
            else expect(await invokeMounted({ kind: 'retryRun' })).toEqual({ status: 'applied' });
        });
        await settle();

        if (deleted) {
            expect(harness.spawnInputs).toHaveLength(2);
            expect(harness.wasRetired).toBe(false);
            return;
        }

        expect(harness.spawnInputs).toHaveLength(3);
        expect((harness.spawnInputs[2] as { creationKey: string }).creationKey).toBe(unfinishedCreationKey);
        expect((harness.spawnInputs[2] as { creationKey: string }).creationKey).not.toBe(firstCreationKey);
        expect(harness.createdFolders).toHaveLength(1);
        expect(harness.spawnInputs[2]).toMatchObject({ organizationPlacement: { sectionId: 'selection-folder' } });
        expect(document.body.textContent).toContain('2 started');
        expect(document.body.textContent).not.toMatch(/unconfirmed|not started|could not be used/u);
        if (caller === 'agent') {
            await act(async () => { expect(await invokeMounted({ kind: 'retryRun' })).toEqual({ status: 'unavailable' }); });
            expect(harness.spawnInputs).toHaveLength(3);
        }
    });

    it('still opens a detail on an unmodified press while no set is being built', async () => {
        const { locations } = await mountShell(createHarness());
        const before = locations.length;

        await pressRow('Replace the duplicated normalizer');

        expect(locations.slice(before).length).toBeGreaterThan(0);
    });
});
