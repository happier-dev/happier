import * as React from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { SavedJobTrackerDestination } from '@happier-dev/triage-protocol/v1';
import { buildWorkBoardItemKeyV1, type BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import { buildTriageEntryRouteSegmentV1 } from '@happier-dev/triage-protocol/v1';

import { PresentedSessionTaskItemsContext, type PresentedSessionTaskItems } from '@/components/sessions/work/sessionWorkTaskItems';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';

import { PluginContributesV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import type { PluginClientApi } from '@happier-dev/plugin-sdk';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-triage/manifest';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { getInstalledPluginUiClientExecutableComposition } from '@/components/plugins/reactNative/clientExecutableContributions';
import { createPluginReactNativeBundleCache } from '@/components/plugins/reactNative/bundleCache';
import { EMPTY_PLUGIN_UI_PROJECTION, resolvePluginUiClientExecutablePlatform } from '@/sync/domains/plugins/ui/projection';
import { SessionSurfacePresenceProvider } from '@/components/sessions/shell/sessionSurfacePresence';
import { t } from '@/text';

import { PlanCard } from './PlanCard';
import type { PlanCardModel } from './planCardModel';
import { useOfferedPlanJob } from './useOfferedPlanJob';
import type { usePlanTaskSave } from './usePlanTaskSave';
import { useSavedPlanJob } from './useSavedPlanJob';

afterEach(standardCleanup);

it('reads tracked and untracked saved jobs from the same existing Work subscription', async () => {
    const scope = { accountId: 'owner', serverId: 'home' };
    const account = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const ref = (id: string): BoardItemRefV1 => ({ kind: 'task', qualifiedId: { serverId: scope.serverId, id }, pluginId: 'happier.triage' });
    const destination = {
        source: { pluginId: 'happier.linear', localId: 'issues' }, kindId: 'issue',
        sourceInstanceId: '199bcf49-ad27-419a-9954-7a2c661b313d',
    };
    const issueId = buildTriageEntryRouteSegmentV1({
        source: destination.source, kindId: destination.kindId, collisionScope: 'workspace', entryId: 'opaque',
    });
    const workTask = (id: string, title: string, facts: Partial<NonNullable<PluginWorkItemV1['task']>> = {}): PluginWorkItemV1 => ({
        title, category: null, linkedSessions: [],
        task: { address: { ownerAccountId: scope.accountId, taskId: id }, ...facts },
    });
    const rows = new Map<string, PluginWorkItemV1>([
        ['ordinary', workTask('ordinary', 'Untracked job', { group: true })],
        ['ordinary-part', workTask('ordinary-part', 'Ordinary part', { parent: { itemId: 'ordinary', title: 'Untracked job' } })],
        ['tracked', workTask('tracked', 'Tracked job', {
            group: true, sourceItemId: issueId, creationIntent: 'tracker_copy', savedPlanJobTaskId: 'tracked',
            trackerCopyAttempt: { ...destination, id: '39b209ca-cb55-4619-b89b-da329c057ad6' },
        })],
        ['tracked-part', {
            ...workTask('tracked-part', 'Tracked part', {
                state: 'completed', savedPlanJobTaskId: 'tracked',
                trackerCopyAttempt: { ...destination, id: 'f04b0748-cc47-4a2d-b5a3-030b12300fd7' },
                parent: { itemId: 'tracked', title: 'Tracked job' },
            }),
            categoryLabel: 'Done', page: { pageId: 'tasks', subPath: 'selected-task' },
        }],
        ['local', workTask('local', 'Never-sent plan part', { creationIntent: 'tracker_copy', savedPlanJobTaskId: 'tracked', parent: { itemId: 'tracked', title: 'Tracked job' } })],
        ['manual', workTask('manual', 'Hand-added part', { parent: { itemId: 'tracked', title: 'Tracked job' } })],
    ]);
    const refs = [...rows.keys()].map(ref);
    const value: PresentedSessionTaskItems = {
        sessionId: 'chat', scope, links: [],
        items: { refs, linkedRefs: refs, items: new Map(refs.map(row => [buildWorkBoardItemKeyV1(row), rows.get(row.qualifiedId.id)!])),
            complete: true, settled: true },
    };
    const trackerPress = { press: null, send: vi.fn() };
    const ordinary: Readonly<{ jobTaskId: string; trackerDestination?: SavedJobTrackerDestination }> = { jobTaskId: 'ordinary' };
    const { getCurrent, rerender } = await renderHook(
        ({ jobTaskId, trackerDestination }: typeof ordinary) =>
            useSavedPlanJob({ sessionId: 'chat', account, jobTaskId, trackerDestination, trackerPress }),
        {
            initialProps: ordinary,
            wrapper: ({ children }) => <PresentedSessionTaskItemsContext.Provider value={value}>{children}</PresentedSessionTaskItemsContext.Provider>,
        },
    );
    expect(getCurrent()).toMatchObject({
        job: { taskId: 'ordinary', title: 'Untracked job', issue: undefined },
        parts: [{ taskId: 'ordinary-part', title: 'Ordinary part', issue: undefined }],
        tracker: undefined,
    });
    const tracked = await rerender({ jobTaskId: 'tracked' });
    expect(tracked).toMatchObject({
        job: { taskId: 'tracked', title: 'Tracked job', issue: undefined },
        parts: [{ taskId: 'tracked-part', title: 'Tracked part', workState: 'done', statusLine: 'Done',
            href: expect.stringContaining('/tasks/selected-task'), issue: { kind: 'unknown' } },
        { taskId: 'local', title: 'Never-sent plan part', issue: { kind: 'missing' } },
        { taskId: 'manual', title: 'Hand-added part', issue: undefined }],
        tracker: { place: '', pluginId: 'happier.linear', total: 3, made: 1, news: [{ kind: 'unsent', titles: ['Never-sent plan part'] }, { kind: 'unknown', titles: ['Tracked part'] }] },
    });
    // Without the offer nobody knows the place to send to, and a part without an answer is never offered again.
    const pressable = (job: typeof tracked) => job?.tracker?.news?.filter(news => 'onSend' in news).map(news => news.kind);
    expect(pressable(tracked)).toEqual([]);
    const other = await rerender({ jobTaskId: 'tracked', trackerDestination: { ...destination, sourceInstanceId: '23beeb3e-d5db-45c5-ab66-1915f6462011' } });
    expect(pressable(other)).toEqual([]);
    const offer = { ...destination, placeId: 'shop' };
    const offered = await rerender({ jobTaskId: 'tracked', trackerDestination: offer });
    expect(pressable(offered)).toEqual(['unsent']);
    const notice = offered?.tracker?.news?.[0];
    if (notice?.kind === 'unsent') notice.onSend?.();
    expect(trackerPress.send).toHaveBeenCalledExactlyOnceWith(account, 'tracked', offer, { taskIds: ['local'] });
});

it('reads only missing numbers for a drawn job and retains the answers as its parts grow', async () => {
    const scope = { accountId: 'owner', serverId: 'home' };
    const account = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const planAccount = { ...account, scope: { ...scope } };
    const pluginId = PLUGIN_MANIFEST.id;
    const sourceRef = { pluginId: 'happier.linear', localId: 'issues' };
    const entryId = (id: string) => buildTriageEntryRouteSegmentV1({
        source: sourceRef, kindId: 'issue', collisionScope: 'shop', entryId: id,
    });
    const ref = (id: string): BoardItemRefV1 => ({ kind: 'task', pluginId, qualifiedId: { serverId: scope.serverId, id } });
    const requested: string[][] = [];
    const contributes = PluginContributesV2Schema.parse({ ...PLUGIN_MANIFEST.contributes, dragSources: [], dropTargets: [] });
    const definition = contributes.workItems[0]!;
    const platform = resolvePluginUiClientExecutablePlatform();
    const target = { ...definition.client, platform };
    const occurrenceId = 'plan-work-items';
    const cache = createPluginReactNativeBundleCache();
    const identity = { pluginId, contributionId: target.artifactId, artifactId: target.artifactId,
        artifactDigest: `sha256:${'b'.repeat(64)}` as const, platform };
    cache.putInstalledArtifact({ identity, format: 'plainJs', bytes: new TextEncoder().encode('// authored fixture') });
    const composition = getInstalledPluginUiClientExecutableComposition();
    onTestFinished(() => composition.reconcile([]).then(() => {}));
    expect(await composition.reconcile([{
        pluginId, pluginVersion: PLUGIN_MANIFEST.version, contributes, target, occurrenceId,
        executionOrigin: null, hostUiApiRange: '^1.0.0', accountLifetime: account, cache, identity,
        moduleReference: { exportName: target.exportName },
        backend: { backendId: 'commonJs', available: true, loadInstalledBundle: async () => (api: PluginClientApi) =>
            api.workItems.register(definition.id, {
                findLinked: async () => ({ itemIds: [], complete: true }),
                resolve: async ({ itemIds, includeNativeTaskFacts }) => {
                    expect(includeNativeTaskFacts).toBe(true);
                    requested.push([...itemIds]);
                    return Object.fromEntries(itemIds.map(id => [id, {
                        title: 'Linked issue', category: null, linkedSessions: [],
                        source: { tracker: 'Linear', designation: `SHOP-${['job', 'first', 'second'].findIndex(key => entryId(key) === id) + 43}` },
                    }]));
                },
            }) },
        authority: { kind: 'account', ...scope, custodyId: occurrenceId },
        isCurrent: account.isCurrent,
    }])).toMatchObject([{ result: { ok: true } }]);
    const source = { id: `${pluginId}/${definition.id}`, pluginId, pluginVersion: PLUGIN_MANIFEST.version, definition, occurrenceId,
        hostAccountOrigin: { ...scope, custodyId: occurrenceId, sourceCustody: { kind: 'bundled_first_party' as const,
            packagedRuntime: { kind: 'source_declaration' as const, packageName: '@happier-dev/plugins-triage' } } } };
    const projection = {
        pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, workItemsById: { [source.id]: source } },
        pluginBrowserProjection: null, phase: 'current' as const, interactionEnabled: true, machineId: null,
        serverId: scope.serverId, platform, accountLifetime: account, clientExecutableActivation: { status: 'ready' as const },
        reloadConnectedAccountProjection: () => {}, reloadClientExecutables: () => {},
    };
    const trackerPress = { press: null, send: vi.fn() };
    const saved = { state: { kind: 'saved', count: 2 }, account: planAccount, openHref: null, trackerPress, trackerDestination: undefined,
        saved: { jobTaskId: 'job', tasks: [] } } satisfies Pick<ReturnType<typeof usePlanTaskSave>, 'state' | 'account' | 'openHref' | 'trackerPress' | 'trackerDestination' | 'saved'>;

    function Card({ started }: { started: boolean }) {
        const job = useOfferedPlanJob('chat', saved);
        const model: PlanCardModel = { lead: null, options: [], primary: 'start',
            state: { kind: started ? 'started' : 'waiting' },
            content: { text: '', steps: [], groups: [], watchOut: [], checks: [] } };
        return <PlanCard model={model} savedJob={job} />;
    }
    const screenFor = (started: boolean, visible: boolean, extra: boolean) => {
        const ids = ['job', 'first', ...(extra ? ['second'] : [])];
        const refs = ids.map(ref);
        const items = new Map<string, PluginWorkItemV1>(ids.map(id => [buildWorkBoardItemKeyV1(ref(id)), {
            title: id, category: null, linkedSessions: [], task: {
                address: { ownerAccountId: scope.accountId, taskId: id }, savedPlanJobTaskId: 'job',
                creationIntent: 'tracker_copy', sourceItemId: entryId(id),
                ...(id === 'job' ? { group: true } : { parent: { itemId: 'job', title: 'job' } }),
            },
        }]));
        const work: PresentedSessionTaskItems = { sessionId: 'chat', scope, links: [],
            items: { refs, linkedRefs: refs, items, complete: true, settled: true } };
        return <AppShellPluginUiProjectionValueProvider value={projection}>
            <SessionSurfacePresenceProvider sessionId="chat" visibleOverride={visible} focusedOverride={visible}
                sceneActive={null} routeAnchorOverride={null} presentedWhileVisible>
                <PresentedSessionTaskItemsContext.Provider value={work}>
                    <Card started={started} />
                </PresentedSessionTaskItemsContext.Provider>
            </SessionSurfacePresenceProvider>
        </AppShellPluginUiProjectionValueProvider>;
    };
    const screen = await renderScreen(screenFor(false, true, false));
    expect(requested).toEqual([]);
    await screen.update(screenFor(true, false, false));
    expect(requested).toEqual([]);
    await screen.update(screenFor(true, true, false));
    await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain('SHOP-43');
        expect(screen.getTextContent()).toContain('SHOP-44');
        expect(screen.getTextContent()).toContain(t('session.planOutput.trackerIn', { place: 'Linear' }));
    });
    await screen.update(screenFor(true, true, true));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('SHOP-45'));
    expect(requested).toEqual([[entryId('job'), entryId('first')], [entryId('second')]]);
});
