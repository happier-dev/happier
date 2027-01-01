// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createHash } from 'node:crypto';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTargetedContributionsV1 } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
} from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    TESTKIT_SOURCE_INSTANCE_ID,
    testkitEntryRef,
    testkitLocator,
    testkitObservation,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import { foldTriageListWindow, TRIAGE_LIST_DEFAULT_LENS_V1 } from '../projection/listWindow.js';
import { TriageListPreviewBadge, TriageListPreviewBadges } from '../ui/list/previewBadges.js';
import { useTriageListAnatomyV1 } from '../ui/list/rows.js';
import { planTriageListItemsV1, type TriageListItemV1 } from '../ui/list/sections.js';
import { indexTriageListItems, resolveEffectiveConfiguredSourcesV1, TriageListShell } from '../ui/shell/root.js';
import { createTriageEphemeralSharedScopeFixture } from '../ui/window/ephemeralSharedScope.test-support.js';
import { refreshTriageListWindow } from '../ui/window/mountedWindow.js';
import * as windowState from '../ui/shell/windowState.js';
import { TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1, TriageListEntriesResultV1Schema } from '../actions/listEntriesProtocol.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
    await act(async () => {
        for (const fixture of mounted.splice(0)) await fixture.dispose();
    });
});

function sourceFacts(): PluginUiTargetedContributionsV1 {
    const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
    return {
        target: { pluginId: 'happier.triage', occurrenceId: 'target-1', sourceCustody: { kind: 'development', registeredRootId: 'target-root' } },
        points: [{
            pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
            protocols: [{
                protocol,
                contributions: [{
                    contributor: {
                        pluginId: testkitEntryRef().source.pluginId,
                        contributionId: testkitEntryRef().source.localId,
                        occurrenceId: 'source-1',
                        sourceCustody: { kind: 'development', registeredRootId: 'source-root' },
                    },
                    protocol,
                    descriptor: {
                        v: 1,
                        purpose: 'triage-source',
                        displayName: 'Example forge',
                        kinds: [{ id: 'pull-request', displayName: 'Pull request', workflowSubject: 'pullRequest' }],
                    },
                    operations: [],
                    surfaces: [],
                }],
            }],
        }],
    };
}

function makeItem(entryId: string, withPreview = false): TriageListItemV1 {
    return {
        key: `entry-${entryId}`,
        group: 'everythingElse',
        statusGroup: 'everythingElse',
        summary: null,
        signal: null,
        agent: null,
        row: {
            key: `entry-${entryId}`,
            entryRef: { ...testkitEntryRef(), entryId },
            title: `Entry ${entryId}`,
            scopeLabel: 'example/repository',
            detail: null,
            tone: 'neutral',
            detailKind: null,
            detailIcon: null,
            authorLabel: null,
            designation: null,
            lifecyclePresentation: 'active',
            activityAtMs: null,
            kindId: 'pull-request',
            lifecycleLabel: 'Open',
            observedAtMs: 1_000,
            stale: false,
            pinned: false,
            materialized: true,
            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            ...(withPreview ? {
                preview: {
                    key: `pr-${entryId}`,
                    headSha: 'abc123',
                    repository: { kind: 'github', deployment: 'github.com', repository: 'example/repository' },
                },
            } : {}),
        },
    };
}

describe('Round-2 Packet 2: render-storm & hot-loop cost contracts', () => {
    it('R2-1: useTriageListAnatomyV1 retains anatomy identity when taskItems changes and skips JSON.stringify when targetedContributions is unchanged', async () => {
        let observed: CollectionAnatomy<TriageListItemV1> | undefined;
        let setTaskItems!: React.Dispatch<React.SetStateAction<readonly TriageListItemV1[]>>;
        const probe = defineUiSurface(() => {
            const [taskItems, updateTaskItems] = React.useState<readonly TriageListItemV1[]>(() => [makeItem('1')]);
            setTaskItems = updateTaskItems;
            observed = useTriageListAnatomyV1({
                tasks: true,
                taskItems,
            });
            return <span>probe</span>;
        });

        const contributions = sourceFacts();
        const initialContext = createSurfaceContextFixture({ targetedContributions: contributions });
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'r2-1-anatomy', mountNonce: 'r2-1-anatomy-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: probe,
                surfaceContext: initialContext,
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            });
        });
        mounted.push(fixture);
        const firstAnatomy = observed;
        expect(firstAnatomy).toBeDefined();

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            await act(async () => {
                setTaskItems([makeItem('1'), makeItem('2')]);
            });
            expect(observed).toBe(firstAnatomy);
            expect(stringifySpy).not.toHaveBeenCalled();
        } finally {
            stringifySpy.mockRestore();
        }
    });

    it('R2-9: planTriageListItemsV1 retains item identity without calling JSON.stringify and detects task/signal/agent mutations', () => {
        const entryRef = { ...testkitEntryRef(), kindId: 'issue', entryId: '42' };
        const baseObs = testkitObservation();
        const makeObs = (nativeLabel: string) => ({
            ...baseObs,
            entryRef,
            outcome: {
                kind: 'present' as const,
                locator: baseObs.outcome.kind === 'present' ? baseObs.outcome.locator : undefined!,
                snapshot: testkitSnapshot({
                    title: 'Task 42',
                    state: { presentation: 'active', stage: 'started', nativeLabel },
                    assigneeLabel: 'alice',
                    dueDate: '2026-12-01',
                    relations: { blockedBy: [{ ...entryRef, entryId: '41' }] },
                    taskCapabilities: {
                        transitions: [{ id: 'done', label: 'Done', state: { presentation: 'resolved', nativeLabel: 'Done' } }],
                        completingTransitionId: 'done',
                    },
                }),
                viewer: testkitViewer({ involvement: ['assignee'] }),
            },
        });
        const obs = makeObs('In Progress');
        const lane = {
            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            source: entryRef.source,
            health: { kind: 'walkFinished' as const },
            exhausted: true,
        };
        const folded = foldTriageListWindow({
            observations: [obs],
            lanes: [lane],
            activeSourceInstanceIds: [TESTKIT_SOURCE_INSTANCE_ID],
            configuredSourcesStatus: 'complete',
            lens: TRIAGE_LIST_DEFAULT_LENS_V1,
            assembledAtMs: 1_000,
        });
        const agentState = {
            lifecycle: 'active' as const,
            operational: 'ready' as const,
            workStatus: { state: 'thinking' as const, bucket: 'working' as const, tone: 'info' as const },
            agent: { id: 'codex', displayName: 'Codex' },
            title: 'Working on 42',
        };
        const input = {
            rows: folded.rows,
            pins: [],
            workflowSubjectOf: () => 'issue' as const,
            agentStatesOf: () => [agentState],
            tasks: { audience: 'everyone' as const, hasSessions: () => true, isTask: () => true },
        };

        const first = planTriageListItemsV1(input);
        expect(first).toHaveLength(1);
        expect(first[0]?.task).not.toBeNull();
        expect(first[0]?.agent).not.toBeNull();

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const second = planTriageListItemsV1(input, first);
            expect(second).toBe(first);
            expect(stringifySpy).not.toHaveBeenCalledWith(first[0]!.task);
            expect(stringifySpy).not.toHaveBeenCalledWith(first[0]!.signal);
            expect(stringifySpy).not.toHaveBeenCalledWith(first[0]!.agent);
            expect(stringifySpy.mock.calls.every(([arg]) => Array.isArray(arg))).toBe(true);
        } finally {
            stringifySpy.mockRestore();
        }

        // Mutating agent state must produce a new item (no false equality)
        const third = planTriageListItemsV1({
            ...input,
            agentStatesOf: () => [{ ...agentState, workStatus: { state: 'permission_required' as const, bucket: 'needs_you' as const, tone: 'warning' as const } }],
        }, first);
        expect(third).not.toBe(first);
        expect(third[0]).not.toBe(first[0]);

        // Mutating task statusLabel must produce a new item
        const mutatedFolded = foldTriageListWindow({
            observations: [makeObs('In Review')],
            lanes: [lane],
            activeSourceInstanceIds: [TESTKIT_SOURCE_INSTANCE_ID],
            configuredSourcesStatus: 'complete',
            lens: TRIAGE_LIST_DEFAULT_LENS_V1,
            assembledAtMs: 1_000,
        });
        const fourth = planTriageListItemsV1({ ...input, rows: mutatedFolded.rows }, first);
        expect(fourth).not.toBe(first);
        expect(fourth[0]?.task?.statusLabel).toBe('In Review');
    });

    it('R2-12: TriageListPreviewBadges retains Query/Map context identity when the demand array changes with an identical preview set', async () => {
        const previewItem = makeItem('17', true);
        const itemsRef: { current: readonly TriageListItemV1[] } = { current: [previewItem] };
        const stableText = (key: string, fallback?: string) => fallback ?? key;
        let badgeRenders = 0;

        const MemoBadge = React.memo(function MemoBadge() {
            return (
                <React.Profiler id="preview-badge" onRender={() => { badgeRenders += 1; }}>
                    <TriageListPreviewBadge preview={previewItem.row.preview!} text={stableText} />
                </React.Profiler>
            );
        });

        const probe = defineUiSurface(() => (
            <TriageListPreviewBadges demand={itemsRef.current.map(item => item.row.preview!)} serverId="srv-1">
                <MemoBadge />
            </TriageListPreviewBadges>
        ));

        const initialContext = createSurfaceContextFixture();
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'r2-12-previews', mountNonce: 'r2-12-previews-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: probe,
                surfaceContext: initialContext,
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            });
        });
        mounted.push(fixture);
        const rendersAfterMount = badgeRenders;
        expect(rendersAfterMount).toBeGreaterThan(0);

        // Replace items with a new array reference containing the exact same preview key & repository
        itemsRef.current = [makeItem('17', true)];
        await act(async () => {
            await fixture.updateSurface(createSurfaceContextFixture());
        });
        expect(badgeRenders).toBe(rendersAfterMount);
    });

    it('R2-8: indexTriageListItems emits entries in TRIAGE_LIST_GROUPS_V1 order in a single O(N) pass', () => {
        const items: TriageListItemV1[] = [
            { ...makeItem('else'), group: 'everythingElse', statusGroup: 'everythingElse' },
            { ...makeItem('pin'), group: 'pinned', statusGroup: 'needsYou' },
            { ...makeItem('review'), group: 'inReview', statusGroup: 'inReview' },
            { ...makeItem('needs'), group: 'needsYou', statusGroup: 'needsYou' },
            { ...makeItem('agent'), group: 'withAgent', statusGroup: 'withAgent' },
        ];
        const indexed = indexTriageListItems(items);
        expect([...indexed.keys()]).toEqual(['entry-pin', 'entry-needs', 'entry-agent', 'entry-review', 'entry-else']);
        expect(indexed.get('entry-pin')?.sectionId).toBe('pinned');
        expect(indexed.get('entry-agent')?.sectionId).toBe('withAgent');
    });

    it('Opus L1: resolveEffectiveConfiguredSourcesV1 checks canonical descriptor kinds availability when targetedContributions is present', () => {
        const presentSource = { pluginId: 'happier.github', localId: 'github' };
        const missingSource = { pluginId: 'happier.linear', localId: 'linear' };
        const sources = [
            {
                sourceInstanceId: 'inst-1',
                configurationRowId: 'row-1',
                configured: { instance: { source: presentSource } },
                displayLabel: 'GitHub',
            },
            {
                sourceInstanceId: 'inst-2',
                configurationRowId: 'row-2',
                configured: { instance: { source: missingSource } },
                displayLabel: 'Linear',
            },
        ];
        const readSourceDescriptor = (source: { pluginId: string; localId: string }) =>
            source.pluginId === 'happier.github' ? { kinds: [{ id: 'pull-request' }] } : undefined;

        const withContributions = resolveEffectiveConfiguredSourcesV1({
            configuredSourcesReady: false,
            snapshotConfiguredSources: [],
            loaded: true,
            sources,
            targetedContributions: sourceFacts(),
            readSourceDescriptor,
        });
        expect(withContributions.map((s) => [s.sourceInstanceId, s.available])).toEqual([
            ['inst-1', true],
            ['inst-2', false],
        ]);

        const withoutContributions = resolveEffectiveConfiguredSourcesV1({
            configuredSourcesReady: false,
            snapshotConfiguredSources: [],
            loaded: true,
            sources,
            targetedContributions: undefined,
            readSourceDescriptor,
        });
        expect(withoutContributions.map((s) => [s.sourceInstanceId, s.available])).toEqual([
            ['inst-1', true],
            ['inst-2', true],
        ]);
    });

    it('R2-UI-8: 60s read-age clock ticks inside the leaf toolbar with 0 TriageShellRoot re-renders at settled idle', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-11-29T12:00:00.000Z'));
        const spy = vi.spyOn(windowState, 'resolveTriageListRefreshV1');
        try {
            const scope = createTriageEphemeralSharedScopeFixture();
            const entryRef = testkitEntryRef();
            const shellSurface = defineUiSurface(() => <TriageListShell subPath="/" />);
            let fixture!: PluginUiTestkit;
            await act(async () => {
                fixture = await createPluginUiTestkit({
                    identity: { instanceId: 'r2-ui-8-shell', mountNonce: 'r2-ui-8-shell-1' },
                    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                    surface: shellSurface,
                    surfaceContext: createSurfaceContextFixture(),
                    targetedContributions: sourceFacts(),
                    adapter: createPluginUiRnwSemanticSurfaceAdapter({
                        ephemeralSharedScope: scope,
                    }),
                    handlers: {
                        executeAction: async ({ action }) => {
                            if (action === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1) {
                                return TriageListEntriesResultV1Schema.parse({
                                    v: 1,
                                    configuredSources: [{
                                        sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                                        configurationRowId: TESTKIT_SOURCE_INSTANCE_ID,
                                        source: entryRef.source,
                                        available: true,
                                    }],
                                    configuredSourcesStatus: 'complete',
                                    window: {
                                        v: 1,
                                        coverage: 'complete',
                                        assembledAtMs: Date.now(),
                                        rows: [{
                                            entryRef,
                                            lane: '1-open',
                                            sortAtMs: Date.now(),
                                            presence: { kind: 'present', observedAtMs: Date.now() },
                                            selected: { kind: 'selected', sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID, reason: 'onlyPresent' },
                                            observation: {
                                                sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                                                observedAtMs: Date.now(),
                                                outcome: {
                                                    kind: 'present',
                                                    locator: testkitLocator(),
                                                    snapshot: testkitSnapshot({ title: 'PR #1' }),
                                                    viewer: testkitViewer(),
                                                },
                                            },
                                            otherObservations: [],
                                            observedByCount: 1,
                                        }],
                                        lanes: [{
                                            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                                            source: entryRef.source,
                                            health: { kind: 'walkFinished' },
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
            for (let tick = 0; tick < 8; tick += 1) {
                await act(async () => {
                    await vi.advanceTimersByTimeAsync(1);
                });
            }
            expect(document.body.textContent).toContain('Updated just now');
            spy.mockClear();

            for (let minute = 1; minute <= 3; minute += 1) {
                await act(async () => {
                    vi.advanceTimersByTime(60_000);
                    await Promise.resolve();
                });
            }
            expect(spy).toHaveBeenCalledTimes(0);
            expect(document.body.textContent).toMatch(/Updated 3 min/);
        } finally {
            spy.mockRestore();
            vi.useRealTimers();
        }
    });

    it('TriageListShell holds preview watches through search and releases withdrawn membership', async () => {
        const scope = createTriageEphemeralSharedScopeFixture();
        const headSha = 'a'.repeat(40);
        const initial = ['Alpha feature', 'Beta bugfix', 'Gamma feature', 'Delta fix'].map((title, index) => ({
            entryRef: testkitEntryRef({ entryId: String(17 + index), collisionScope: `example/repo-${index}` }),
            title,
        }));
        const pr1 = initial[0]!.entryRef;
        let entries = initial;
        let servingSha = 'b'.repeat(40);
        const sessionLinkCalls: unknown[] = [];
        const previewCalls: unknown[] = [];
        const previewWatches: AbortSignal[] = [];

        function previewResponse(items: readonly unknown[]) {
            const bytes = new TextEncoder().encode(JSON.stringify({ items }));
            return { contentType: 'application/json', bytes, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` };
        }
        const empty = previewResponse([]);
        const shellSurface = defineUiSurface(() => <TriageListShell subPath="/" />);
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'cut89b-search-typing', mountNonce: 'cut89b-search-typing-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: shellSurface,
                surfaceContext: createSurfaceContextFixture({ accountScope: { accountId: 'account-1', serverId: 'srv-1' } }),
                targetedContributions: sourceFacts(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({
                    ephemeralSharedScope: scope,
                }),
                handlers: {
                    replacePageLocation: ({ subPath }) => subPath,
                    readResource: ({ resource }) => {
                        if (typeof resource !== 'string' && 'hostRead' in resource && resource.hostRead === 'deployments.environments.list') {
                            previewCalls.push(resource.input);
                            if (resource.input.previewRepository?.repository === pr1.collisionScope) {
                                return previewResponse([{
                                    environment: createDeploymentEnvironmentHeaderV1({ purpose: 'preview', previewTemplateEnvironmentId: 'template',
                                        previewTargetLinkId: 'template-link', previewRepositoryId: 'repository', previewPullRequestId: pr1.entryId }),
                                    runtimeTargetLink: createDeploymentTargetLinkHeaderV1(),
                                    currentDeployment: { ...createDeploymentReceiptHeaderV1(), source: { kind: 'repository', sha: servingSha } },
                                    liveAddress: 'https://preview.example.test',
                                }]);
                            }
                        }
                        return empty;
                    },
                    watchResource: ({ resource, signal }) => {
                        if (typeof resource !== 'string' && 'hostRead' in resource && resource.hostRead === 'deployments.environments.list') {
                            previewWatches.push(signal);
                        }
                        return { digest: empty.digest };
                    },
                    executeAction: async ({ action, input }) => {
                        if (action === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1) {
                            return TriageListEntriesResultV1Schema.parse({
                                v: 1,
                                configuredSources: [{
                                    sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                                    configurationRowId: TESTKIT_SOURCE_INSTANCE_ID,
                                    source: pr1.source,
                                    available: true,
                                }],
                                configuredSourcesStatus: 'complete',
                                window: {
                                    v: 1,
                                    coverage: 'complete',
                                    assembledAtMs: Date.now(),
                                    rows: entries.map(({ entryRef, title }, index) => ({
                                        entryRef,
                                        lane: '1-open',
                                        sortAtMs: Date.now() - index * 1000,
                                        presence: { kind: 'present', observedAtMs: Date.now() },
                                        selected: { kind: 'selected', sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID, reason: 'onlyPresent' },
                                        observation: {
                                            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                                            observedAtMs: Date.now(),
                                            outcome: {
                                                kind: 'present',
                                                locator: testkitLocator(),
                                                snapshot: testkitSnapshot({ title, previewKey: entryRef.entryId,
                                                    reviewRevision: { baseSha: 'b'.repeat(40), headSha, nativeRevision: headSha } }),
                                                repository: { kind: 'github', deployment: 'https://github.com', repository: entryRef.collisionScope },
                                                viewer: testkitViewer(),
                                            },
                                        },
                                        otherObservations: [],
                                        observedByCount: 1,
                                    })),
                                    lanes: [{
                                        sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                                        source: pr1.source,
                                        health: { kind: 'walkFinished' },
                                        exhausted: true,
                                    }],
                                },
                            });
                        }
                        if (action === 'sessions/read-source-links-v1') {
                            sessionLinkCalls.push(input);
                            const entries = (input as { entries: Array<{ entryRef: typeof pr1 }> }).entries;
                            return {
                                kind: 'entries',
                                entries: entries.map(({ entryRef }) => ({
                                    entryRef,
                                    result: {
                                        kind: 'failed',
                                        links: [],
                                        lanes: [{
                                            source: entryRef.source,
                                            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                                            displayLabel: 'Example forge',
                                            kindIds: [entryRef.kindId],
                                            health: { kind: 'unavailable' },
                                        }],
                                    },
                                })),
                            };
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
        for (let tick = 0; tick < 6; tick += 1) {
            await act(async () => { await Promise.resolve(); });
        }
        await expect(fixture.getByText('Alpha feature')).resolves.toBeDefined();
        await expect(fixture.getByText('Beta bugfix')).resolves.toBeDefined();

        await expect(fixture.getByText('Preview behind')).resolves.toBeDefined();
        await vi.waitFor(() => expect(previewWatches).toHaveLength(4));

        const baselineSessionCalls = sessionLinkCalls.length;
        const baselinePreviewCalls = previewCalls.length;
        expect(baselineSessionCalls).toBeGreaterThan(0);

        const searchInput = document.querySelector<HTMLInputElement>('input[aria-label="Search PRs & Issues"]');
        expect(searchInput).not.toBeNull();
        async function search(query: string) {
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(searchInput, query);
                searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
            });
        }
        for (const query of ['A', 'Al', 'Alp', 'Alph', 'Alpha', 'No matching PR']) await search(query);
        await expect(fixture.queryByText('Alpha feature')).resolves.toBeUndefined();
        await search('Alpha');
        await expect(fixture.getByText('Alpha feature')).resolves.toBeDefined();
        await expect(fixture.queryByText('Beta bugfix')).resolves.toBeUndefined();
        await search('');
        await expect(fixture.getByText('Beta bugfix')).resolves.toBeDefined();
        expect(sessionLinkCalls).toHaveLength(baselineSessionCalls);
        expect(previewCalls).toHaveLength(baselinePreviewCalls);
        expect(previewWatches).toHaveLength(4);
        expect(previewWatches.filter(signal => signal.aborted)).toHaveLength(0);

        const refresh = () => act(async () => { await refreshTriageListWindow('manual', fixture.context.hostApi, scope); });
        entries = [];
        await refresh();
        await expect(fixture.queryByText('Alpha feature')).resolves.toBeUndefined();
        await vi.waitFor(() => expect(previewWatches.filter(signal => signal.aborted)).toHaveLength(4));
        expect(previewWatches).toHaveLength(4);

        entries = [{ entryRef: testkitEntryRef({ entryId: '21', collisionScope: 'example/new' }), title: 'New repository' }];
        await refresh();
        await expect(fixture.getByText('New repository')).resolves.toBeDefined();
        await vi.waitFor(() => expect(previewWatches).toHaveLength(5));
        expect(previewWatches[4]!.aborted).toBe(false);

        servingSha = headSha;
        entries = [...entries, initial[0]!];
        await refresh();
        await expect(fixture.getByText('Alpha feature')).resolves.toBeDefined();
        await expect(fixture.getByText('Preview ready')).resolves.toBeDefined();
        expect(previewWatches).toHaveLength(6);
        expect(previewWatches[4]!.aborted).toBe(false);
    });
});
