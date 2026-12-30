// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { PluginError } from '@happier-dev/plugin-sdk';
import { resolveTodoReadinessV1 } from '@happier-dev/protocol/actions';
import { projectInternalTaskScan, type TaskList } from '../../internalTasks/source.js';
import { createPluginClientTestkit, createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginClientTestkit, PluginUiTestkit, PluginUiTestkitHostHandlers } from '@happier-dev/plugin-sdk/testing';
import type { RenderSurface, PluginUiTargetedContributionsV1, PluginUiEntityDragDropStateV1, PluginUiUpdateEntityDragDropRequestV1 } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface, WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TriageConfiguredSourceInstanceV1Schema,
    type TriageScanResultV1,
} from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    listTriageEntries,
    type TriageAdmittedOperationExecutorV1,
    type TriageAdmittedSourceV1,
} from '../../actions/listEntries.js';
import { TriageReadSourceSessionLinksActionResultV1Schema, TriageReadSourceSessionLinksInputV1Schema } from '../../actions/sessionLinksProtocol.js';
import { TriageListEntriesInputV1Schema } from '../../actions/listEntriesProtocol.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../../corpus/collections/rowCodec.js';
import { createTestkitCorpusCollections, selectTestkitConfiguredSources } from '../../corpus/testkit/corpusCollections.test-support.js';
import {
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../../corpus/testkit/observations.test-support.js';
import { createTriageEphemeralSharedScopeOriginFixture } from '../window/ephemeralSharedScope.test-support.js';
import { invokeTriageMountedUiAction } from '../mountedActions.js';
import { renderSurface as renderLatestWidget, TriageLatestWidget } from './latestWidget.js';
import * as sections from '../list/sections.js';
import { renderSurface as renderSessionTasksWidget } from './sessionTasksWidget.js';
import { renderSurface as renderTasksWidget } from './tasksWidget.js';
import * as mountedUiActionArtifact from '../../actions/mountedUi.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../../internalTasks/contribution.js';
import { REVIEW_ACCOUNT_DATA_INSTANCE_V1 } from '../../reviews/source.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../internalTasks/configuration.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../../internalTasks/identity.js';
import { TriageMountedUiInputV1Schema, TriageMountedUiResultV1Schema } from '../../actions/mountedUiProtocol.js';
import { TRIAGE_ENTRY_DETAIL_DESTINATION_V1, TRIAGE_TASK_DETAIL_DESTINATION_V1 } from '../../composer/openEntryDetails.js';
import { TriageEntryDragReferenceV1Schema, triageTaskStatusDropTargetRuntime } from '../list/entryDragDrop.js';
import { readTriageTaskDraftLaunch } from '../taskDraftHandoff.js';

/**
 * **New for you** on Home.
 *
 * Home builds the widget only while it is focused and on screen, so the widget unmounts every
 * time the reader opens a page. The contract pinned here is what makes that cheap and calm: the
 * host keeps the one shared window while nothing shows it, coming back draws the last rows at
 * once — before the revalidation it starts has answered — and nothing runs in between.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });
const INSTANCE = '11111111-1111-4111-8111-111111111111';
const TITLE = 'Replace the duplicated normalizer';

function createListHarness(withTasks = false, mineFacts: Readonly<Record<string, unknown>> = {},
    withPersonal: boolean | (() => TaskList) = false,
    failing: Readonly<{ now: boolean; partial?: true; listed?: readonly string[] }> = { now: false }, morePullRequests = 0,
    /** The first pull request's own facts, as its source reports them. */
    pullRequest: Readonly<{ snapshot?: Record<string, unknown>; sourceUpdatedAtMs?: number; needsYou?: boolean; otherRepository?: string }> = {},
    /** The source is set up for the person (an Account-data instance, as Reviews is) and lists no row yet. */
    setupFree = false, readInternalTasks?: () => Promise<TaskList>) {
    const { collections, control } = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
    control.sourceInstances.seed(toCorpusStoredValue({
        instanceTag: `a${'0'.repeat(42)}`,
        sourceQualifiedId: `${SOURCE.pluginId}/${SOURCE.localId}`,
        lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
        configuredAtMs: 1,
        configured: TriageConfiguredSourceInstanceV1Schema.parse({
            v: 1,
            instance: { source: SOURCE, sourceInstanceId: INSTANCE },
            binding: {
                purpose: 'triage-source',
                account: { service: { pluginId: SOURCE.pluginId, localId: 'accounts' }, accountId: 'account-1' },
            },
            localInstanceKey: 'example/repository',
            configuration: { v: 1, token: 'routing-token' },
            locator: { v: 1, displayLabel: 'example/repository' },
        }),
    }));
    const admitted = [{
        contributor: { pluginId: SOURCE.pluginId, contributionId: SOURCE.localId, occurrenceId: 'generation-1', sourceCustody: { kind: 'development', registeredRootId: 'source-root' } },
        protocol: { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 },
        descriptor: {
            v: 1,
            purpose: 'triage-source',
            displayName: 'Example forge',
            ...(setupFree ? { purpose: 'reviews', accountDataInstance: REVIEW_ACCOUNT_DATA_INSTANCE_V1 } : {}),
            kinds: [{ id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request' },
                ...(withTasks ? [{ id: 'issue', workflowSubject: 'issue', displayName: 'Issue', task: true }] : [])],
        },
        operations: { listInstances: {}, scan: { role: 'scan' }, get: {} },
        surfaces: { detail: {} },
    } as unknown as TriageAdmittedSourceV1];
    const personalScan: object = { role: 'personal-scan' };
    if (withPersonal) admitted.push({ ...admitted[0]!,
        contributor: { ...admitted[0]!.contributor, pluginId: INTERNAL_TASK_SOURCE_V1.pluginId,
            contributionId: INTERNAL_TASK_SOURCE_V1.localId },
        descriptor: INTERNAL_TASK_DESCRIPTOR_V1,
        operations: { ...admitted[0]!.operations, scan: personalScan },
    } as unknown as TriageAdmittedSourceV1);
    const executeScan: TriageAdmittedOperationExecutorV1 = async (operation, input) =>
        operation === personalScan && typeof withPersonal === 'function' ? projectInternalTaskScan(input, withPersonal()) : failing.now && operation !== personalScan ? (failing.partial ? {
        kind: 'complete', observations: (failing.listed ?? []).map((title, index) => ({ kind: 'present' as const,
            localRef: { kindId: 'pull-request', collisionScope: 'example/repository', entryId: `${90 + index}` },
            locator: testkitLocator(), snapshot: testkitSnapshot({ title }), viewer: testkitViewer(), sourceUpdatedAtMs: 1_000 + index,
        })), evidence: { kind: 'partial', reason: 'lane-unresolved',
            failure: { class: 'transient', code: 'provider-busy' } },
    } : { kind: 'failed', failure: { class: 'transient', code: 'provider-busy' } }) satisfies TriageScanResultV1 : operation === personalScan ? {
        kind: 'complete', evidence: { kind: 'walkFinished' },
        observations: Array.from({ length: 6 }, (_, index) => ({ kind: 'present',
            localRef: internalTaskLocalRefV1(`personal-${index}`), locator: testkitLocator(),
            snapshot: testkitSnapshot({ title: `Personal task ${index}` }),
            viewer: testkitViewer({ involvement: ['assignee'] }), sourceUpdatedAtMs: 4_000 + index,
        })),
    } : setupFree ? { kind: 'complete', observations: [], evidence: { kind: 'walkFinished' } } satisfies TriageScanResultV1 : ({
        kind: 'complete',
        observations: [{
            kind: 'present',
            localRef: { kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' },
            locator: testkitLocator(),
            snapshot: testkitSnapshot({ title: TITLE, ...pullRequest.snapshot }),
            viewer: testkitViewer(pullRequest.needsYou ? { involvement: ['reviewRequested'] } : {}),
            sourceUpdatedAtMs: pullRequest.sourceUpdatedAtMs ?? 3_000,
        }, ...Array.from({ length: morePullRequests }, (_, index) => ({
            kind: 'present' as const,
            localRef: { kindId: 'pull-request', collisionScope: pullRequest.otherRepository ?? 'example/repository', entryId: `${20 + index}` },
            locator: testkitLocator(), snapshot: testkitSnapshot({ title: `Pull request ${index}`, scopeLabel: pullRequest.otherRepository ?? 'example/repository' }),
            viewer: testkitViewer(pullRequest.needsYou ? { involvement: ['reviewRequested'] } : {}), sourceUpdatedAtMs: 2_000 + index,
        })), ...(withTasks ? [true, false].map((mine, index) => ({
            kind: 'present' as const,
            localRef: { kindId: 'issue', collisionScope: 'example/repository', entryId: `issue-${index}` },
            locator: testkitLocator(), snapshot: { ...testkitSnapshot({ title: mine ? 'My assigned task' : 'Someone else’s task' }), ...(mine ? mineFacts : {}) },
            viewer: testkitViewer({ involvement: mine ? ['assignee'] : [] }), sourceUpdatedAtMs: 3_000,
        })) : [])],
        evidence: { kind: 'walkFinished' },
    } satisfies TriageScanResultV1);
    return {
        targetedContributions: {
            target: { pluginId: 'happier.triage', occurrenceId: 'triage-generation',
                sourceCustody: { kind: 'development', registeredRootId: 'triage-root' } },
            points: [{ pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocols: [{
                protocol: { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 },
                contributions: admitted.map((entry) => ({ contributor: entry.contributor, protocol: entry.protocol,
                    descriptor: entry.descriptor, operations: [], surfaces: [] })),
            }] }],
        } satisfies PluginUiTargetedContributionsV1,
        reads: 0,
        async executeAction(input: unknown) {
            this.reads += 1;
            const parsed = TriageListEntriesInputV1Schema.parse(input);
            // Enumerate exactly the source contributions this harness admits.
            return listTriageEntries({ ...parsed, sources: parsed.sources.kind === 'allConfigured'
                ? await selectTestkitConfiguredSources([INSTANCE,
                    ...(withPersonal ? [INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId] : [])], collections.sourceInstances) : parsed.sources }, {
                sourceInstances: collections.sourceInstances,
                readSourceSnapshot: async () => ({ contributions: admitted }),
                executeScan,
                readInternalTasks,
                nowMs: () => Date.now(),
            });
        },
    };
}

const mounted: PluginUiTestkit[] = [];
const opened: unknown[] = [];
const navigationFailures: unknown[] = [];
const navigationNotifications: string[] = [];
const clients: PluginClientTestkit[] = [];

async function mountWidget(
    scope: ReturnType<typeof createTriageEphemeralSharedScopeOriginFixture>,
    executeAction: (input: unknown) => Promise<unknown>,
    publishCurrentUiContext?: (enrichment: unknown) => void,
    options: Readonly<{ navigationFailure?: PluginError; surface?: RenderSurface; targetedContributions?: PluginUiTargetedContributionsV1; frameHeader?: boolean;
        target?: NonNullable<Parameters<typeof createSurfaceContextFixture>[0]>['target'];
        readSession?: PluginUiTestkitHostHandlers['readSession'];
        drag?: Pick<PluginUiTestkitHostHandlers, 'updateEntityDragDrop' | 'watchEntityDragDrop'>;
        onOpen?: PluginUiTestkitHostHandlers['openSurface'];
        textScale?: number;
        /** The host's own facts about this mount's Run on Machine (its offline band speaks when it cannot answer). */
        machine?: Readonly<{ machineExecutionReady: boolean; machineConnectionPending?: boolean }> }> = {},
): Promise<PluginUiTestkit> {
    let fixture!: PluginUiTestkit;
    const controls = options.drag && createPluginUiActionControlTestHost(async () => {
        throw new Error('Opening transition fields should not execute a write');
    });
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-latest-widget', mountNonce: `mount-${mounted.length}` },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: options.surface ?? renderLatestWidget,
            surfaceContext: createSurfaceContextFixture({
                ...(options.target === undefined ? {} : { target: options.target }),
                ...(options.targetedContributions === undefined ? {} : { targetedContributions: options.targetedContributions }),
                ...(options.textScale === undefined ? {} : { textScale: options.textScale }),
                ...options.machine,
            }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope.forExecutionOrigin('fixture'),
                ...(options.frameHeader === true ? { paneHeader: true } : {}),
                ...(controls === undefined ? {} : { overlays: true, actionBindings: controls }) }),
            handlers: {
                ...options.drag,
                ...(controls === undefined ? {} : { actionControl: controls.handler }),
                publishCurrentUiContext: ({ enrichment }) => { publishCurrentUiContext?.(enrichment); },
                executeAction: async ({ input }) => await executeAction(input),
                ...(options.readSession ? { readSession: options.readSession } : {}),
                openSurface: request => {
                    opened.push(request.view);
                    if (options.navigationFailure) throw options.navigationFailure;
                    return options.onOpen?.(request);
                },
                presentActionFailure: async ({ failure }) => { navigationFailures.push(failure); return { reason: 'Cannot open', nextStep: 'Try again', technicalDetails: [
                    { key: 'code', label: 'Code', value: failure.errorCode },
                    { key: 'requestId', label: 'Request ID', value: failure.requestId ?? '' },
                ] }; },
                notify: async ({ message }) => { navigationNotifications.push(message); },
            },
        });
    });
    mounted.push(fixture);
    return fixture;
}

afterEach(async () => {
    vi.useRealTimers();
    opened.splice(0);
    navigationFailures.splice(0);
    navigationNotifications.splice(0);
    for (const fixture of mounted.splice(0)) await fixture.dispose();
    for (const client of clients.splice(0)) await client.dispose();
});

describe('the New for you widget', () => {
    it('reuses unchanged display items when a mounted refresh changes one pull request', async () => {
        // Observe the actual planner results without replacing the projection or its source.
        const plan = vi.spyOn(sections, 'planTriageListItemsV1');
        try {
            const scope = createTriageEphemeralSharedScopeOriginFixture();
            const updatedTitle = 'Use the shared normalizer';
            const pullRequest = { snapshot: { title: TITLE }, sourceUpdatedAtMs: 3000 };
            const harness = createListHarness(false, {}, false, { now: false }, 4, pullRequest);
            let published: unknown;
            const widget = await mountWidget(scope, input => harness.executeAction(input),
                enrichment => { published = enrichment; }, { targetedContributions: harness.targetedContributions });
            await vi.waitFor(() => widget.getByText(TITLE));
            const plannedItems = () => plan.mock.results.flatMap(result => result.type === 'return' ? [result.value] : []);
            const before = plannedItems().filter(items => items.some(item => item.row.title === TITLE)).at(-1);
            expect(before).toHaveLength(5);

            const mountId = (published as { detail?: { mountedAction?: { mountId?: string } } })?.detail?.mountedAction?.mountId;
            if (!mountId) throw new Error('Expected widget mountedAction');
            pullRequest.snapshot = { title: updatedTitle };
            pullRequest.sourceUpdatedAtMs += 1;
            await act(async () => {
                await invokeTriageMountedUiAction(scope.forExecutionOrigin('fixture'), mountId, { kind: 'refresh' }, new AbortController().signal);
            });
            await vi.waitFor(() => widget.getByText(updatedTitle));
            const after = plannedItems().filter(items => items.some(item => item.row.title === updatedTitle)).at(-1);
            expect(after).toHaveLength(5);
            expect(after?.filter(item => item !== before?.find(prior => prior.key === item.key)).map(item => item.row.title))
                .toEqual([updatedTitle]);
        } finally {
            plan.mockRestore();
        }
    });
    it('presents a linked row navigation refusal with its Code and Request ID', async () => {
        const harness = createListHarness();
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), input => harness.executeAction(input), undefined,
            { targetedContributions: harness.targetedContributions,
                navigationFailure: new PluginError({ code: 'destination_unavailable', details: { requestId: 'widget-open-17' } }) });
        await vi.waitFor(() => widget.getByText(TITLE));
        await act(async () => {
            const row = (await widget.getAllByRole('button')).find(target => target.name?.includes(TITLE));
            if (row === undefined) throw new Error('The linked entry row button was not found');
            await widget.press(row);
        });
        await vi.waitFor(() => expect(navigationNotifications.join(' ')).toContain('widget-open-17'));
        expect(navigationFailures).toEqual([expect.objectContaining({ errorCode: 'destination_unavailable', requestId: 'widget-open-17' })]);
        expect(navigationNotifications.join(' ')).toContain('destination_unavailable');
        expect(navigationNotifications.join(' ')).toContain('widget-open-17');
    });
    it('shows personal tasks while an external source waits, then names its refusal beside those rows', async () => {
        const harness = createListHarness(false, {}, true);
        let release = (): void => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), async input => {
            const parsed = TriageListEntriesInputV1Schema.parse(input);
            // Hold/refuse the source's Action transport, keeping the real
            // mounted store, aggregate and internal-task projection beneath it.
            if (parsed.sources.kind === 'selected' && parsed.sources.sourceInstances.map(source => source.sourceInstanceId).includes(INSTANCE)) {
                await held;
                throw new PluginError({ code: 'unavailable', retryable: true });
            }
            return harness.executeAction(input);
        }, undefined, { surface: renderTasksWidget, targetedContributions: harness.targetedContributions });
        try {
            await vi.waitFor(() => widget.getByText('Personal task 5'));
            await expect(widget.queryByText('Loading the latest entries')).resolves.toBeUndefined();
        } finally {
            release();
        }
        await vi.waitFor(() => widget.getByText('Example forge · example/repository could not be read'));
        await expect(widget.getByText('Personal task 5')).resolves.toBeDefined();
    });

    it.each([
        ['no row', [] as readonly string[]],
        ['some rows', ['Listed before the failure'] as readonly string[]],
    ])('claims neither nothing new nor an old list while a failed source with %s waits for its sibling, then names it and recovers', async (_label, listed) => {
        const failing: { now: boolean; partial: true; listed: readonly string[] } = { now: true, partial: true, listed };
        const harness = createListHarness(false, {}, true, failing);
        const siblingId = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId;
        let release = (): void => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        let answered = false;
        let published: unknown;
        const scope = createTriageEphemeralSharedScopeOriginFixture();
        const widget = await mountWidget(scope, async input => {
            const parsed = TriageListEntriesInputV1Schema.parse(input);
            const reads = (id: string) => parsed.sources.kind === 'selected' && parsed.limit > 0
                && parsed.sources.sourceInstances.some(source => source.sourceInstanceId === id);
            if (reads(siblingId)) await held;
            const result = await harness.executeAction(input);
            if (reads(INSTANCE)) answered = true;
            return result;
        }, enrichment => { published = enrichment; }, { targetedContributions: harness.targetedContributions });
        try {
            await vi.waitFor(() => expect(answered).toBe(true));
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
            await expect(widget.queryByText('Nothing new right now')).resolves.toBeUndefined();
            await expect(widget.queryByText('Showing the last known list')).resolves.toBeUndefined();
            await expect(listed[0] ? widget.getByText(listed[0]) : widget.getByRole('progressbar', { name: 'Loading the latest entries' }))
                .resolves.toBeDefined();
        } finally {
            release();
        }
        await vi.waitFor(() => widget.getByText('Example forge · example/repository could not be read'));

        failing.now = false;
        const mountId = (published as { detail?: { mountedAction?: { mountId?: string } } })?.detail?.mountedAction?.mountId;
        if (!mountId) throw new Error('Expected widget mountedAction');
        await act(async () => {
            await invokeTriageMountedUiAction(scope.forExecutionOrigin('fixture'), mountId, { kind: 'refresh' }, new AbortController().signal);
        });
        await vi.waitFor(() => widget.getByText(TITLE));
        await expect(widget.queryByText('Example forge · example/repository could not be read')).resolves.toBeUndefined();
    });

    it('fills the PR glance from its own view even when newer personal tasks exceed the glance size', async () => {
        const harness = createListHarness(false, {}, true);
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), input => harness.executeAction(input));
        await vi.waitFor(() => widget.getByText(TITLE));
        await expect(widget.queryByText('Personal task 5')).resolves.toBeUndefined();
    });
    it('offers source setup when only the built-in task source exists', async () => {
        const { collections } = createTestkitCorpusCollections();
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), input => listTriageEntries(
            TriageListEntriesInputV1Schema.parse(input), { sourceInstances: collections.sourceInstances,
                readSourceSnapshot: async () => ({ contributions: [] }), executeScan: async () => { throw new Error('No source should be scanned'); },
                nowMs: () => 3_000,
            }));
        await expect(widget.getByText('No sources connected yet')).resolves.toBeDefined();
        // The one next step is named for what it does, and leads to the page's own source tiles.
        await act(async () => { await widget.press(await widget.getByRole('button', { name: 'Connect a source' })); });
        expect(opened).toEqual([{ ...TRIAGE_ENTRY_DETAIL_DESTINATION_V1 }]);
    });
    it('keeps the first step while only a setup-free source is configured and lists no row, as the page does (QB-63)', async () => {
        const harness = createListHarness(false, {}, false, { now: false }, 0, {}, true);
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), input => harness.executeAction(input), undefined,
            { targetedContributions: harness.targetedContributions });
        await vi.waitFor(() => widget.getByText('No sources connected yet'));
    });
    it('says the host\'s one line, not a second first step, when no Machine can run it and no source is set up (owner 1111)', async () => {
        // A fresh Account: no Machine and no source. The host's line (add a machine) is the first step; the card does
        // not draw "Connect a source" beneath it as a second cause.
        const { collections } = createTestkitCorpusCollections();
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), input => listTriageEntries(
            TriageListEntriesInputV1Schema.parse(input), { sourceInstances: collections.sourceInstances,
                readSourceSnapshot: async () => ({ contributions: [] }), executeScan: async () => { throw new Error('No source should be scanned'); },
                nowMs: () => 3_000,
            }), undefined, { machine: { machineExecutionReady: false } });
        await expect(widget.getByText('The latest entries could not be read')).resolves.toBeDefined();
        await expect(widget.queryByText('No sources connected yet')).resolves.toBeUndefined();
        await expect(widget.queryByRole('button', { name: 'Connect a source' })).resolves.toBeUndefined();
    });
    it('names the source it could not read instead of claiming nothing is new', async () => {
        const harness = createListHarness(false, {}, false, { now: true });
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), input => harness.executeAction(input));
        await vi.waitFor(() => widget.getByText('Example forge · example/repository could not be read'));
        await expect(widget.queryByText('Nothing new right now')).resolves.toBeUndefined();
    });
    it('keeps the last rows and says, in one line under them, which source failed', async () => {
        const scope = createTriageEphemeralSharedScopeOriginFixture();
        const failing = { now: false };
        const harness = createListHarness(false, {}, false, failing);
        const first = await mountWidget(scope, input => harness.executeAction(input));
        await vi.waitFor(() => first.getByText(TITLE));
        await first.dispose();
        mounted.splice(mounted.indexOf(first), 1);
        failing.now = true;
        let published: unknown;
        const second = await mountWidget(scope, input => harness.executeAction(input), enrichment => { published = enrichment; });
        await vi.waitFor(() => second.getByText(TITLE));
        const mountId = (published as { detail?: { mountedAction?: { mountId?: string } } })?.detail?.mountedAction?.mountId;
        if (!mountId) throw new Error('Expected widget mountedAction');
        await act(async () => {
            await invokeTriageMountedUiAction(scope.forExecutionOrigin('fixture'), mountId, { kind: 'refresh' }, new AbortController().signal);
        });
        await vi.waitFor(() => second.getByText('Example forge · example/repository could not be read'));
        await expect(second.getByText(TITLE)).resolves.toBeDefined();
    });
    it('leaves the outage to the host\'s line while its Machine cannot answer: the last rows, no second cause line', async () => {
        const scope = createTriageEphemeralSharedScopeOriginFixture();
        const failing = { now: false };
        const harness = createListHarness(false, {}, false, failing);
        const first = await mountWidget(scope, input => harness.executeAction(input));
        await vi.waitFor(() => first.getByText(TITLE));
        await first.dispose();
        mounted.splice(mounted.indexOf(first), 1);
        failing.now = true;
        let settled = 0;
        let published: unknown;
        const second = await mountWidget(scope, async input => { try { return await harness.executeAction(input); } finally { settled += 1; } },
            enrichment => { published = enrichment; }, { machine: { machineExecutionReady: false } });
        await vi.waitFor(() => second.getByText(TITLE));
        const mountId = (published as { detail?: { mountedAction?: { mountId?: string } } })?.detail?.mountedAction?.mountId;
        if (!mountId) throw new Error('Expected widget mountedAction');
        await act(async () => {
            await invokeTriageMountedUiAction(scope.forExecutionOrigin('fixture'), mountId, { kind: 'refresh' }, new AbortController().signal);
        });
        // Same read failure as the test above, but the host already says its Machine is out: one voice for one cause.
        await vi.waitFor(() => expect(settled).toBeGreaterThan(0));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        await expect(second.queryByText('Example forge · example/repository could not be read')).resolves.toBeUndefined();
        await expect(second.queryByText('Some sources could not be read')).resolves.toBeUndefined();
    });
    it('says no second failure under the host\'s outage line when no rows could be read', async () => {
        const harness = createListHarness(false, {}, false, { now: true });
        let settled = 0;
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(),
            async input => { try { return await harness.executeAction(input); } finally { settled += 1; } },
            undefined, { machine: { machineExecutionReady: false } });
        await vi.waitFor(() => expect(settled).toBeGreaterThan(0));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        await expect(widget.queryByText('Example forge · example/repository could not be read')).resolves.toBeUndefined();
        await expect(widget.queryByText('Nothing new right now')).resolves.toBeUndefined();
        // Nothing is cached for this card: its one line is a failure state, which claims the host's offline
        // sentence and Retry where the host offers them (here, no host notice: its own words).
        await expect(widget.getByText('The latest entries could not be read')).resolves.toBeDefined();
    });
    it('draws no loading rows under the host\'s outage line when nothing loaded, but keeps them while it connects', async () => {
        const never = new Promise<never>(() => {});
        const out = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), async () => await never, undefined,
            { machine: { machineExecutionReady: false } });
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        await expect(out.queryByRole('progressbar', { name: 'Loading the latest entries' })).resolves.toBeUndefined();
        await expect(out.getByText('The latest entries could not be read')).resolves.toBeDefined();
        const connecting = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), async () => await never, undefined,
            { machine: { machineExecutionReady: false, machineConnectionPending: true } });
        await vi.waitFor(() => connecting.getByRole('progressbar', { name: 'Loading the latest entries' }));
    });
    it.each(['no source set up', 'a failed read'] as const)('says neither a failure nor a first step while the host is still connecting (%s)', async fixture => {
        const harness = fixture === 'a failed read' ? createListHarness(false, {}, false, { now: true })
            : createListHarness(false, {}, false, { now: false }, 0, {}, true);
        let settled = 0;
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(),
            async input => { try { return await harness.executeAction(input); } finally { settled += 1; } }, undefined,
            { targetedContributions: harness.targetedContributions, machine: { machineExecutionReady: false, machineConnectionPending: true } });
        await vi.waitFor(() => expect(settled).toBeGreaterThan(0));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        await expect(widget.getByRole('progressbar', { name: 'Loading the latest entries' })).resolves.toBeDefined();
        await expect(widget.queryByText('The latest entries could not be read')).resolves.toBeUndefined();
        await expect(widget.queryByText('No sources connected yet')).resolves.toBeUndefined();
    });
    it.each(['small', 'medium', 'full'] as const)('uses the frame size to present shared rows at %s', async (size) => {
        // Give Collection the same roomy box in all cases: the frame's footprint must choose the rail on small and medium.
        const measure = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1100);
        try {
            const wide = size === 'full';
            const harness = createListHarness(false, {}, false, { now: false }, 0, {
                snapshot: { designation: '#17' }, needsYou: true,
                sourceUpdatedAtMs: Date.now() - 2 * 60 * 60 * 1000,
            });
            const presentation = { size, footprint: { columns: 2, columnSpan: wide ? 2 : 1, rowSpan: 1,
                height: 'compact' as const, width: wide ? 'full' as const : 'half' as const } };
            const surface = defineUiSurface(() => <WidgetPresentationProvider value={presentation}><TriageLatestWidget /></WidgetPresentationProvider>);
            const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), input => harness.executeAction(input),
                undefined, { surface, targetedContributions: harness.targetedContributions });
            await vi.waitFor(() => widget.getByText(TITLE));
            await expect(widget.getByText('2h')).resolves.toBeDefined();
            // Collection marks its static headers aria-hidden on web. Inspect the rendered columns.
            const rows = document.querySelector('[data-testid="triage-latest-widget.rows"]');
            expect(rows).not.toBeNull();
            const labels = Array.from(rows!.querySelectorAll('*'), element => element.textContent);
            expect(labels).toContain('Review requested');
            for (const label of ['Entry', 'Where', 'Why it’s here', 'Age']) {
                expect(labels.includes(label), label).toBe(wide);
            }
            expect(labels).not.toContain('Signal');
        } finally {
            measure.mockRestore();
        }
    });
    it('leads with how many need the person, keeps that count out of the footer and the header', async () => {
        const harness = createListHarness(false, {}, false, { now: false }, 4, { needsYou: true });
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), input => harness.executeAction(input),
            undefined, { frameHeader: true });
        await vi.waitFor(() => widget.getByText(TITLE));
        expect(document.querySelector('[data-testid="triage-latest-widget.summary"]')?.textContent).toBe('5need you');
        const footer = await widget.getByRole('link', { name: 'Open PRs & Issues' });
        expect(document.querySelector('[aria-label="Pane header"]')?.textContent).not.toMatch(/5 needs? you/);
        await act(async () => { await widget.press(footer); });
        expect(opened).toEqual([TRIAGE_ENTRY_DETAIL_DESTINATION_V1]);
    });
    it('uses the shared window for My tasks without showing PRs or uninvolved tasks', async () => {
        const harness = createListHarness(true);
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), (input) => harness.executeAction(input),
            undefined, { surface: renderTasksWidget, targetedContributions: harness.targetedContributions });
        await vi.waitFor(() => widget.getByText('My assigned task'));
        await expect(widget.getByText(TITLE)).rejects.toBeDefined();
        await expect(widget.getByText('Someone else’s task')).rejects.toBeDefined();
    });
    it('shows only the whole rows its frame has room for, never a row cut at the card foot', async () => {
        const harness = createListHarness(false, {}, false, { now: false }, 5);
        // A medium card declares four body rows (two per grid row); the page holds the rest.
        const medium = { size: 'medium' as const, bodyAllowance: 144 };
        const surface = defineUiSurface(() => <WidgetPresentationProvider value={medium}><TriageLatestWidget /></WidgetPresentationProvider>);
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), (input) => harness.executeAction(input), undefined, { surface });
        const titles = [TITLE, ...[0, 1, 2, 3, 4].map((index) => `Pull request ${index}`)];
        const shownRows = async () => (await Promise.all(titles.map((title) => widget.queryByText(title)))).filter(Boolean).length;
        await vi.waitFor(async () => expect(await shownRows()).toBeGreaterThan(0));
        expect(await shownRows()).toBe(4);
    });
    it('reserves the enlarged summary before fitting PRs in a compact frame', async () => {
        const presentation = { size: 'medium' as const, bodyAllowance: 170, geometry: { width: 280, height: 170 } };
        const surface = defineUiSurface(() => <WidgetPresentationProvider value={presentation}><TriageLatestWidget /></WidgetPresentationProvider>);
        const titles = [TITLE, ...[0, 1, 2, 3].map(index => `Pull request ${index}`)];
        const visibleRows = async (textScale: number) => {
            const harness = createListHarness(false, {}, false, { now: false }, 4, { needsYou: true });
            const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), input => harness.executeAction(input),
                undefined, { surface, targetedContributions: harness.targetedContributions, textScale });
            try {
                await vi.waitFor(() => widget.getByText('need you'));
                return (await Promise.all(titles.map(title => widget.queryByText(title)))).filter(Boolean);
            } finally { await widget.dispose(); }
        };
        expect((await visibleRows(1)).length).toBeGreaterThan(0);
        expect(await visibleRows(2)).toHaveLength(0);
    });
    it('fills a tall frame with more than five admitted PRs when whole rows fit', async () => {
        const harness = createListHarness(false, {}, false, { now: false }, 7);
        const presentation = { size: 'tall' as const, bodyAllowance: 410,
            footprint: { columns: 2, columnSpan: 1, rowSpan: 5, height: 'tall' as const, width: 'half' as const } };
        const surface = defineUiSurface(() => <WidgetPresentationProvider value={presentation}><TriageLatestWidget /></WidgetPresentationProvider>);
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), input => harness.executeAction(input),
            undefined, { surface, targetedContributions: harness.targetedContributions });
        await vi.waitFor(() => widget.getByText('Pull request 6'));
    });
    it('borrows Session links only when the selected widget view uses Agent activity', async () => {
        const harness = createListHarness(false, {}, false, { now: false }, 7);
        let setView: ((view: string) => void) | undefined;
        const surface = defineUiSurface(() => {
            const [view, update] = React.useState('byRepository');
            setView = update;
            return <TriageLatestWidget launchInput={{ view }} />;
        });
        const sessionId = 'linked-work-session';
        const linkRequests: string[][] = [];
        // The installed host supplies current Session state for the link the Action returned.
        const readSession = vi.fn<NonNullable<PluginUiTestkitHostHandlers['readSession']>>(() => ({
            sessionId, lifecycle: 'active', runtime: 'working', operational: 'working',
            pendingPermissions: [],
            workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
        }));
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), input => {
            const links = TriageReadSourceSessionLinksInputV1Schema.safeParse(input);
            if (!links.success || !('entries' in links.data)) return harness.executeAction(input);
            linkRequests.push(links.data.entries.map(({ entryRef }) => entryRef.entryId));
            return Promise.resolve(TriageReadSourceSessionLinksActionResultV1Schema.parse({
                kind: 'entries', entries: links.data.entries.map(({ entryRef, sourceInstanceId }) => ({
                    entryRef, sourceInstanceId, result: { kind: 'complete',
                        links: entryRef.entryId === '17' ? [{ entryRef, sessionId, sourceInstanceId, linkedAtMs: 1,
                            displayPath: 'example/repository' }] : [],
                        lanes: entryRef.entryId === '17' ? [{ source: SOURCE, sourceInstanceId: INSTANCE,
                            displayLabel: 'Example forge', kindIds: ['pull-request'], health: { kind: 'complete' } }] : [],
                    },
                })),
            }));
        }, undefined, { surface, targetedContributions: harness.targetedContributions, readSession });
        await vi.waitFor(() => widget.getByText(TITLE));
        expect(linkRequests).toEqual([]);
        expect(readSession).not.toHaveBeenCalled();
        await act(async () => { setView?.('needsYou'); });
        await vi.waitFor(() => expect(readSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId })));
        expect(linkRequests).toHaveLength(1);
        expect(linkRequests[0]).toContain('17');
        await expect(widget.getByText(TITLE)).resolves.toBeDefined();
        await act(async () => { setView?.('byRepository'); });
        expect(linkRequests).toHaveLength(1);
        expect(readSession).toHaveBeenCalledTimes(1);
    });

    it('regroups the held PR window by repository without reading it again', async () => {
        const harness = createListHarness(false, {}, false, { now: false }, 1, { otherRepository: 'example/docs' });
        let setView: ((view: string) => void) | undefined;
        const surface = defineUiSurface(() => {
            const [view, update] = React.useState<string>();
            setView = update;
            return <TriageLatestWidget launchInput={view === undefined ? undefined : { view }} />;
        });
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), input => harness.executeAction(input),
            undefined, { surface, targetedContributions: harness.targetedContributions });
        await vi.waitFor(() => widget.getByText('Pull request 0'));
        expect(await widget.queryByText('example/docs')).toBeUndefined();
        const reads = harness.reads;
        await act(async () => { setView?.('byRepository'); });
        await expect(widget.getByText('example/docs')).resolves.toBeDefined();
        await expect(widget.getByText(TITLE)).resolves.toBeDefined();
        expect(harness.reads).toBe(reads);
    });
    it('fits its inline notice and rows inside the same declared room', async () => {
        const scope = createTriageEphemeralSharedScopeOriginFixture();
        const failing = { now: false };
        const harness = createListHarness(false, {}, false, failing, 5);
        const medium = { size: 'medium' as const, bodyAllowance: 144 };
        const surface = defineUiSurface(() => <WidgetPresentationProvider value={medium}><TriageLatestWidget /></WidgetPresentationProvider>);
        const titles = [TITLE, ...[0, 1, 2, 3, 4].map((index) => `Pull request ${index}`)];
        const first = await mountWidget(scope, (input) => harness.executeAction(input), undefined, { surface });
        await vi.waitFor(() => first.getByText(TITLE));
        await first.dispose();
        mounted.splice(mounted.indexOf(first), 1);
        failing.now = true;
        let published: unknown;
        const second = await mountWidget(scope, (input) => harness.executeAction(input), enrichment => { published = enrichment; }, { surface });
        await vi.waitFor(() => second.getByText(TITLE));
        const mountId = (published as { detail?: { mountedAction?: { mountId?: string } } })?.detail?.mountedAction?.mountId;
        if (!mountId) throw new Error('Expected widget mountedAction');
        await act(async () => {
            await invokeTriageMountedUiAction(scope.forExecutionOrigin('fixture'), mountId, { kind: 'refresh' }, new AbortController().signal);
        });
        await vi.waitFor(() => second.getByText('Example forge · example/repository could not be read'));
        const shownRows = async () => (await Promise.all(titles.map((title) => second.queryByText(title)))).filter(Boolean).length;
        expect(await shownRows()).toBe(3);
    });
    it('names the part of the plugin each widget comes from in its frame, not the whole plugin', async () => {
        const harness = createListHarness(true);
        const tasks = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), (input) => harness.executeAction(input),
            undefined, { surface: renderTasksWidget, targetedContributions: harness.targetedContributions, frameHeader: true });
        await vi.waitFor(() => tasks.getByText('My assigned task'));
        // The frame header (a sibling of the body): "My tasks · Tasks", with its plus (lab `tasks-widget`).
        await expect(tasks.getByRole('group', { name: 'Pane header' })).resolves.toBeDefined();
        expect(document.querySelector('[aria-label="Pane header"]')?.textContent).toContain('Tasks');
        await expect(tasks.getByRole('button', { name: 'New task' })).resolves.toBeDefined();
        const noAttention = createListHarness();
        const latest = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), (input) => noAttention.executeAction(input),
            undefined, { targetedContributions: noAttention.targetedContributions, frameHeader: true });
        await vi.waitFor(() => latest.getByText(TITLE));
        await expect(latest.getByRole('link', { name: 'Open PRs & Issues' })).resolves.toBeDefined();
    });
    it('hands a blank draft from My tasks to a separate Tasks page scope', async () => {
        const scope = createTriageEphemeralSharedScopeOriginFixture();
        const harness = createListHarness(true);
        let launchInput: unknown;
        const widget = await mountWidget(scope, input => harness.executeAction(input), undefined, {
            surface: renderTasksWidget, frameHeader: true, targetedContributions: harness.targetedContributions,
            onOpen: ({ input }) => { launchInput = input; },
        });
        await vi.waitFor(() => widget.getByText('My assigned task'));
        await act(async () => { await widget.press(await widget.getByRole('button', { name: 'New task' })); });
        expect(opened).toEqual([TRIAGE_TASK_DETAIL_DESTINATION_V1]);
        expect(readTriageTaskDraftLaunch(scope.forExecutionOrigin('tasks-page'), launchInput))
            .toEqual({ status: 'ready', fields: {}, discard: expect.any(Function) });
    });
    it('clears Blocked after the last dependency finishes and My tasks refreshes', async () => {
        const scope = createTriageEphemeralSharedScopeOriginFixture();
        const account = { serverId: 'home', accountId: 'account' };
        let dependencyState: 'unstarted' | 'completed' = 'unstarted';
        const task = { id: 'dependent', title: 'Dependent task', done: false, state: 'unstarted' as const,
            createdAt: 1, updatedAt: 2, owner: account.accountId, blockedBy: ['dependency'] };
        const harness = createListHarness(false, {}, () => ({
            status: 'ok', scope: account, undoneOrder: [task.id], completedOrder: [],
            todos: [{ ...task, readiness: resolveTodoReadinessV1(task, { blockerState: () => dependencyState, hold: () => undefined }) }],
        }));
        let mountId: string | undefined;
        const widget = await mountWidget(scope, input => harness.executeAction(input), enrichment => {
            mountId = (enrichment as { detail?: { mountedAction?: { mountId?: string } } }).detail?.mountedAction?.mountId;
        }, { surface: renderTasksWidget, targetedContributions: harness.targetedContributions });
        await vi.waitFor(() => widget.getByText('Blocked'));

        dependencyState = 'completed';
        const mountedAction = mountId;
        if (mountedAction === undefined) throw new Error('Expected widget mountedAction');
        await act(async () => {
            await invokeTriageMountedUiAction(scope.forExecutionOrigin('fixture'), mountedAction, { kind: 'refresh' }, new AbortController().signal);
        });
        expect(await widget.getByText(task.title)).toBeDefined();
        expect(await widget.queryByText('Blocked')).toBeUndefined();
    });
    it('says an overdue task as its one loud fact, ahead of a blocker', async () => {
        const blocker = { source: SOURCE, kindId: 'issue', collisionScope: 'example/repository', entryId: 'issue-9' };
        // Six newer personal tasks fill the prefix; urgency must select this overdue source task first.
        const harness = createListHarness(true, { dueDate: '2000-01-03', relations: { blockedBy: [blocker] },
            taskReadiness: { ready: false, reason: 'blocker_not_terminal' } }, true);
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), (input) => harness.executeAction(input),
            undefined, { surface: renderTasksWidget, targetedContributions: harness.targetedContributions });
        await vi.waitFor(() => widget.getByText('My assigned task'));
        // The date is the reader's locale's ("3 Jan", "Jan 3"); the blocker is not said beside it.
        expect(document.body.textContent).toMatch(/Overdue · /);
        expect(document.body.textContent).not.toContain('Blocked');
    });
    it('leaves a task that is already done off My tasks', async () => {
        // My tasks is the most pressing work (lab `tasks-widget`); Done lives behind the page's collapsed band.
        const harness = createListHarness(true, { state: { presentation: 'resolved', nativeLabel: 'Done' } });
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), (input) => harness.executeAction(input),
            undefined, { surface: renderTasksWidget, targetedContributions: harness.targetedContributions });
        // Settled either way: the row, or the widget's own empty line.
        await vi.waitFor(() => expect(document.body.textContent).toMatch(/My assigned task|No tasks here/));
        await expect(widget.queryByText('My assigned task')).resolves.toBeUndefined();
    });
    it('stays quiet about an old but healthy list, as the page does', async () => {
        // Age alone is not a failure: the page's warning is failure-only (`ui/shell/windowState.ts`), and My tasks
        // reads the same rule rather than its own age threshold.
        const scope = createTriageEphemeralSharedScopeOriginFixture();
        const harness = createListHarness(true);
        const options = { surface: renderTasksWidget, targetedContributions: harness.targetedContributions };
        const first = await mountWidget(scope, (input) => harness.executeAction(input), undefined, options);
        await vi.waitFor(() => first.getByText('My assigned task'));
        await first.dispose();
        mounted.splice(mounted.indexOf(first), 1);

        // A minute later the reader is back on Home; the retained window is old and its revalidation is in flight.
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + 60_000);
        const second = await mountWidget(scope, () => new Promise<never>(() => {}), undefined, options);
        expect(await second.queryByText('My assigned task')).toBeDefined();
        await expect(second.queryByText('Showing the last known list')).resolves.toBeUndefined();
    });
    it('retries a failed first demand through the addressed mounted refresh owner', async () => {
        const scope = createTriageEphemeralSharedScopeOriginFixture();
        const harness = createListHarness();
        let unavailable = true;
        let published: unknown;
        const widget = await mountWidget(scope, async input => {
            if (unavailable) throw new PluginError({ code: 'unavailable', retryable: true });
            return harness.executeAction(input);
        }, enrichment => { published = enrichment; });
        await vi.waitFor(() => widget.getByRole('button', { name: 'Try again' }));
        expect(published).toMatchObject({ detail: { view: 'latest-widget', mountedAction: {
            action: { pluginId: 'happier.triage', localId: 'ui/mounted-v1' },
        } } });
        const address = published as { detail: { mountedAction: { mountId: string } } };
        const declaration = PLUGIN_MANIFEST.contributes.actions.find(action => action.id === 'ui/mounted-v1');
        if (declaration?.execution.target !== 'client') throw new Error('Missing mounted client Action');
        const target = { ...declaration.execution.client, platform: 'web' as const };
        const client = await createPluginClientTestkit({ manifest: PLUGIN_MANIFEST, target, activate: mountedUiActionArtifact.activate });
        clients.push(client);
        const handler = client.registration('actions', declaration.id);
        if (!handler) throw new Error('Missing registered mounted Action');
        const invoke = async (mountId: string) => {
            const input = TriageMountedUiInputV1Schema.parse({ mountId, operation: { kind: 'refresh' } });
            let result;
            await act(async () => { result = await handler(input, {
                plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
                contribution: { id: declaration.id, qualifiedId: `${PLUGIN_MANIFEST.id}/actions/${declaration.id}` },
                invocationSurface: 'agent', signal: new AbortController().signal,
                ui: widget.context.hostApi, ephemeralSharedScope: scope.forExecutionOrigin('fixture'),
            }); });
            return TriageMountedUiResultV1Schema.parse(result);
        };
        unavailable = false;
        expect(await invoke(`${address.detail.mountedAction.mountId}-wrong`)).toEqual({ status: 'unavailable' });
        expect(await invoke(address.detail.mountedAction.mountId)).toEqual({ status: 'applied' });
        await vi.waitFor(() => widget.getByText(TITLE));
        await widget.dispose();
        expect(await invoke(address.detail.mountedAction.mountId)).toEqual({ status: 'unavailable' });
    });

    it('shows the newest entries its own mount asked for', async () => {
        const harness = createListHarness();
        const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), (input) => harness.executeAction(input));

        await vi.waitFor(() => widget.getByText(TITLE));
        expect(harness.reads).toBeGreaterThan(0);
    });

    it('comes back warm after Home was left, and holds no timer while nothing shows it', async () => {
        const scope = createTriageEphemeralSharedScopeOriginFixture();
        const harness = createListHarness();
        const first = await mountWidget(scope, (input) => harness.executeAction(input));
        await vi.waitFor(() => first.getByText(TITLE));

        // The reader opens a page: Home unmounts the widget.
        vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
        await first.dispose();
        mounted.splice(mounted.indexOf(first), 1);
        expect(vi.getTimerCount()).toBe(0);
        vi.useRealTimers();

        // Back on Home. The revalidation it starts never answers here, so only the retained
        // window can draw the row — at once, not after a loading state.
        const unanswered = new Promise<never>(() => {});
        const second = await mountWidget(scope, () => unanswered);
        expect(await second.queryByText(TITLE)).toBeDefined();
        await expect(second.queryByText('Loading the latest entries')).resolves.toBeUndefined();

        // The host retiring the scope (Account change, plugin occurrence) is what ends retention.
        await second.dispose();
        mounted.splice(mounted.indexOf(second), 1);
        scope.retire();
        const cold = await mountWidget(scope, () => unanswered);
        await expect(cold.queryByText(TITLE)).resolves.toBeUndefined();
    });
});


it('starts Session tasks in List and switches to Board using only the admitted Session rows', async () => {
    const scope = createTriageEphemeralSharedScopeOriginFixture();
    const account = { serverId: 'home', accountId: 'account' };
    const session = { ...account, sessionId: 'session-one' };
    function task(id: string, title: string, linkedSession: typeof session) {
        const todo = { id, title, done: false, state: 'unstarted' as const, ownerAccountId: account.accountId,
            createdAt: 1, updatedAt: 2, linkedSessions: { [linkedSession.sessionId]: { title: 'Session', linkedAt: 2, session: linkedSession } } };
        return { ...todo, readiness: resolveTodoReadinessV1(todo, { blockerState: () => undefined, hold: () => undefined }) };
    }
    const todos = [task('selected', 'Linked to this Session', session),
        task('other', 'Linked to another Session', { ...session, sessionId: 'session-two' })];
    const readTasks = (): TaskList => ({ status: 'ok', scope: account, todos, undoneOrder: [], completedOrder: [] });
    const harness = createListHarness(false, {}, readTasks, { now: false }, 0, {}, false, async () => readTasks());
    const widget = await mountWidget(scope, input => harness.executeAction(input), undefined, {
        surface: renderSessionTasksWidget,
        target: { kind: 'session', sessionId: session.sessionId, agentId: 'codex' },
        targetedContributions: harness.targetedContributions,
    });
    expect(await widget.getByRole('button', { name: 'Linked to this Session' })).toBeDefined();
    expect(await widget.queryByText('Linked to another Session')).toBeUndefined();
    const stage = document.querySelector('[data-testid="triage-session-tasks.rows:stage"]');
    const onLayout: unknown = stage === null ? undefined : Reflect.get(stage, '__reactLayoutHandler');
    if (typeof onLayout !== 'function') throw new Error('Missing RNW Collection layout boundary');
    await act(async () => { onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 480 } } }); });
    expect(document.querySelector('[data-testid="triage-session-tasks.rows:column:unstarted"]')).toBeNull();
    const chooseView = async (view: 'list' | 'board') => {
        const segment = document.querySelector<HTMLElement>(`[data-testid="triage-session-tasks.${view}"]`);
        if (!segment) throw new Error(`Missing ${view} view segment`);
        await act(async () => { segment.click(); });
    };
    const reads = harness.reads;
    await chooseView('board');
    await vi.waitFor(() => expect(document.querySelector('[data-testid="triage-session-tasks.rows:column:unstarted"]')).not.toBeNull());
    expect(await widget.getByText('Linked to this Session')).toBeDefined();
    expect(await widget.queryByText('Linked to another Session')).toBeUndefined();
    expect(harness.reads).toBe(reads);
    await chooseView('list');
    expect(await widget.getByRole('button', { name: 'Linked to this Session' })).toBeDefined();
    await act(async () => { await widget.press(await widget.getByRole('button', { name: 'Linked to this Session' })); });
    expect(opened).toEqual([TRIAGE_TASK_DETAIL_DESTINATION_V1]);
});

it('opens the Session Board field editor from the released column and keeps a view-only task immovable', async () => {
    const account = { serverId: 'home', accountId: 'account' };
    const session = { ...account, sessionId: 'session-one' };
    const todos = ['editable', 'view-only'].map(id => {
        const todo = { id, title: id, done: false, state: 'unstarted' as const, ownerAccountId: account.accountId,
            createdAt: 1, updatedAt: 2, ...(id === 'view-only' ? { access: 'view' as const } : {}),
            linkedSessions: { [session.sessionId]: { title: 'Session', linkedAt: 2, session } } };
        return { ...todo, readiness: resolveTodoReadinessV1(todo, { blockerState: () => undefined, hold: () => undefined }) };
    });
    const readTasks = (): TaskList => ({ status: 'ok', scope: account, todos, undoneOrder: [], completedOrder: [] });
    const harness = createListHarness(false, {}, readTasks, { now: false }, 0, {}, false, async () => readTasks());
    const targetedContributions = {
        ...harness.targetedContributions,
        points: harness.targetedContributions.points.map(point => ({ ...point, protocols: point.protocols.map(protocol => ({
            ...protocol,
            contributions: protocol.contributions.map(entry => {
                if (entry.contributor.pluginId !== INTERNAL_TASK_SOURCE_V1.pluginId
                    || entry.contributor.contributionId !== INTERNAL_TASK_SOURCE_V1.localId) return entry;
                return {
                    ...entry,
                    descriptor: { ...INTERNAL_TASK_DESCRIPTOR_V1, kinds: INTERNAL_TASK_DESCRIPTOR_V1.kinds.map(kind => {
                        const capabilities = kind.taskCapabilities;
                        return capabilities?.transitions === undefined ? kind : { ...kind, taskCapabilities: {
                            ...capabilities, transitions: capabilities.transitions.map(transition => transition.id === 'completed'
                                ? { ...transition, requiredFields: [{ id: 'resolution', label: 'Resolution note', kind: 'text' as const }] }
                                : transition),
                        } };
                    }) },
                    operations: [{
                        point: { pointId: point.pointId, protocol: protocol.protocol },
                        contributor: entry.contributor,
                        role: 'transition',
                        action: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, localId: 'internal/tasks/transition-v1' },
                    }],
                };
            }),
        })) })),
    } satisfies PluginUiTargetedContributionsV1;
    const requests: PluginUiUpdateEntityDragDropRequestV1[] = [];
    const publishByMount = new Map<string, (state: PluginUiEntityDragDropStateV1) => void>();
    const widget = await mountWidget(createTriageEphemeralSharedScopeOriginFixture(), input => harness.executeAction(input), undefined, {
        surface: renderSessionTasksWidget,
        target: { kind: 'session', sessionId: session.sessionId, agentId: 'codex' },
        targetedContributions,
        drag: {
            updateEntityDragDrop: ({ request }) => { requests.push(request); return { accepted: true }; },
            watchEntityDragDrop: ({ request, publish }) => {
                publishByMount.set(request.mountId, publish);
                return { dispose() { publishByMount.delete(request.mountId); } };
            },
        },
    });
    await vi.waitFor(() => expect(widget.getByText('editable')).resolves.toBeDefined());
    expect(publishByMount.size).toBe(0);
    const stage = document.querySelector('[data-testid="triage-session-tasks.rows:stage"]');
    const onLayout: unknown = stage === null ? undefined : Reflect.get(stage, '__reactLayoutHandler');
    if (typeof onLayout !== 'function') throw new Error('Missing RNW Collection layout boundary');
    await act(async () => { onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 480 } } }); });
    const board = document.querySelector<HTMLElement>('[data-testid="triage-session-tasks.board"]');
    if (!board) throw new Error('Missing Board view option');
    await act(async () => { board.click(); });
    const release = async (label: string) => {
        const sources = requests.filter(request => request.kind === 'mountSource');
        expect(sources.map(source => TriageEntryDragReferenceV1Schema.parse(source.reference).entryRef.entryId)).toEqual(['editable']);
        const source = sources[0]!;
        const resolve = (target: Extract<PluginUiUpdateEntityDragDropRequestV1, { kind: 'mountTarget' }>) =>
            triageTaskStatusDropTargetRuntime.resolve({
                item: { kind: 'plugin', scope: account, contribution: { pluginId: 'happier.triage', localId: source.sourceId },
                    reference: source.reference }, destination: null, targetInput: target.input ?? null, input: 'pointer',
            });
        const target = requests.filter(request => request.kind === 'mountTarget').find(request => {
            const input = request.input;
            return input != null && typeof input === 'object' && 'preview' in input
                && input.preview != null && typeof input.preview === 'object' && 'target' in input.preview && input.preview.target === label;
        });
        expect(target).toBeDefined();
        const admission = resolve(target!);
        if (admission.status !== 'refused') throw new Error('Expected the native transition to require a decision');
        const publish = publishByMount.get(source.mountId);
        if (!publish) throw new Error('Missing mounted card subscription');
        await act(async () => {
            publish({ current: true, phase: 'carrying', admission, outcome: null, destinations: [] });
            publish({ current: true, phase: 'settled', admission, outcome: { status: 'refused', reason: admission.reason }, destinations: [] });
        });
        return admission.reason;
    };
    await vi.waitFor(() => expect(publishByMount.size).toBeGreaterThan(1));
    await release('To do');
    // The App's own drag says a refusal; the widget doesn't say it a second time.
    expect(navigationNotifications).toEqual([]);
    expect(document.querySelector('input[aria-label="Resolution note"]')).toBeNull();
    const reads = harness.reads;
    expect((await release('Done')).code).toContain('completed');
    await vi.waitFor(() => expect(document.querySelector('input[aria-label="Resolution note"]')).not.toBeNull());
    expect(document.querySelector('[data-testid="triage-session-tasks.rows:column:unstarted"]')?.textContent).toContain('editable');
    expect(harness.reads).toBe(reads);
});
