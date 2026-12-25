import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createHomeHubArtifactPortV1 } from '@happier-dev/protocol/home';
import { createDeferred, renderHook, renderScreen, standardCleanup, teamCapabilitiesFixture, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const homes = createHomeGovernanceHarness();
// Only HTTP, socket and native storage boundaries are substituted. Directory,
// Home Artifact persistence and Action dispatch remain their production owners.
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storage');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { bindPresentUserActionConfirmation } = await import('@/sync/ops/actions/presentUserConfirmation');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { useTeamSetupPlan } = await import('@/components/teams/setup/useTeamSetupPlan');
const { useTeamSetupOffers } = await import('./useTeamSetupOffers');
const { presentReadyHome } = await import('../homeArrival');
const { HubSetupSection } = await import('../HubSetupSection');
const { HomeHubSectionList, resolveHomeHubFirstRunLeadId } = await import('../HomeHubSectionList');
const { ListPresentationProvider, PageColumnProvider } = await import('@/components/ui/lists/listPresentation');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let restoreActions: (() => void) | undefined;
let withdrawHome: (() => void) | undefined;
afterEach(async () => {
    standardCleanup();
    withdrawHome?.();
    withdrawHome = undefined;
    restoreActions?.();
    restoreActions = undefined;
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
});

it('starts reading Team setup offers after Home arrives and keeps the read through Machines lead changes', async () => {
    const serverUrl = 'https://team-setup-arrival.test';
    const serverId = await homes.addHome({ name: 'Studio', serverUrl, accountId: 'member', teamsEnabled: true, active: true });
    await homes.selectHomes([serverId]);
    const teamListPath = '/v1/teams/list';
    const reply = createDeferred<void>();
    const signals: Array<AbortSignal | null | undefined> = [];
    homes.answer(serverId, teamListPath, { select: (_input, request) => {
        signals.push(request.signal);
        return {
            respondAfter: reply.promise,
            body: { items: [
                teamSummaryFixture({ id: 'team-a', name: 'Studio Team', viewerJoinedAt: 100, hasSetup: true, capabilities: teamCapabilitiesFixture({}) }),
            ], nextCursor: null },
        };
    } });
    connection = await restoreServerAccountForTest({ serverUrl, accountId: 'member', request: homes.request });
    installHomeGovernanceBoundaries(homes);
    restoreActions = await installRealActionExecutorModuleLoader();
    const scope = { serverId, accountId: 'member' };
    storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope });
    const sections = [
        { kind: 'builtin', id: 'setup', hidden: false, hideable: true },
        { kind: 'widget', id: 'machines', hidden: false, hideable: true, size: 'small', instance: {
            v: 1, id: 'machines', definition: { kind: 'builtin', id: 'machine_fleet' }, bindings: {},
        } },
        { kind: 'builtin', id: 'automations', hidden: false, hideable: true },
    ] as const;
    const render = (leadCardId: string | null) => (
        <InjectedAuthProvider credentials={connection!.credentials}>
            <ListPresentationProvider value="page">
                <PageColumnProvider value="dashboard">
                    <HomeHubSectionList sections={sections} leadCardId={leadCardId} renderSection={section =>
                        section.id === 'setup' ? <HubSetupSection /> : null}
                    />
                </PageColumnProvider>
            </ListPresentationProvider>
        </InjectedAuthProvider>
    );
    const screen = await renderScreen(render(null));
    const teamTileId = `hub-setup.team:${serverId}:team-a`;
    expect(screen.findByTestId(teamTileId)).toBeNull();
    expect(homes.requestsFor(teamListPath)).toEqual([]);
    await act(async () => { withdrawHome = presentReadyHome(); });
    await waitForHomeGovernance(() => expect(signals).toHaveLength(1));
    expect(signals[0]?.aborted).toBe(false);
    try {
        await screen.update(render(resolveHomeHubFirstRunLeadId(sections)));
        expect.soft(signals[0]?.aborted).toBe(false);
        await screen.update(render(null));
        expect.soft(signals[0]?.aborted).toBe(false);
    } finally {
        reply.resolve();
    }
    await waitForHomeGovernance(() => expect(screen.findByTestId(teamTileId)).toBeTruthy());
    expect(homes.requestsFor(teamListPath)).toEqual([
        expect.objectContaining({ serverId, method: 'POST', input: expect.objectContaining({ scope: 'member', archived: 'active' }) }),
    ]);
    await screen.unmount();
});

it('offers the latest eligible join per Home and retires it after an Action dismissal or completed setup', async () => {
    const serverUrl = 'https://team-home-offers.test';
    const serverId = await homes.addHome({ name: 'Studio', serverUrl, accountId: 'member', teamsEnabled: true, active: true });
    const otherHome = await homes.addHome({ name: 'Other', serverUrl: 'https://other-team-home.test', accountId: 'member', teamsEnabled: true });
    await homes.selectHomes([serverId, otherHome]);
    const logo = { path: 'public/teams/team-a/logo/image.png', url: 'https://team-home-offers.test/team-logo.png' };
    const capabilities = teamCapabilitiesFixture({});
    // Eleven memberships are the owner's observed Home census. The newest
    // join is deliberately not first in the alphabetically ordered directory.
    homes.answer(serverId, '/v1/teams/list', { body: { items: [
        ...Array.from({ length: 8 }, (_, index) => teamSummaryFixture({ id: `old-${index}`, name: 'A previous Team', viewerJoinedAt: index, hasSetup: true, capabilities })),
        teamSummaryFixture({ id: 'team-a', name: 'Same name', viewerJoinedAt: 100, hasSetup: true, logo, capabilities }),
        teamSummaryFixture({ id: 'empty-newest', name: 'New empty Team', viewerJoinedAt: 1000, hasSetup: false, capabilities }),
        teamSummaryFixture({ id: 'unknown-join', name: 'Z legacy Team', capabilities }),
    ], nextCursor: null } });
    homes.answer(otherHome, '/v1/teams/list', { body: { items: [
        teamSummaryFixture({ id: 'team-a', name: 'Same name', viewerJoinedAt: 200, hasSetup: true, capabilities }),
    ], nextCursor: null } });
    connection = await restoreServerAccountForTest({ serverUrl, accountId: 'member', request: homes.request });
    installHomeGovernanceBoundaries(homes);
    restoreActions = await installRealActionExecutorModuleLoader();
    const scope = { serverId, accountId: 'member' };
    storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope });
    const wrapper = ({ children }: React.PropsWithChildren) =>
        <InjectedAuthProvider credentials={connection!.credentials}>{children}</InjectedAuthProvider>;
    withdrawHome = presentReadyHome();
    let hook = await renderHook(useTeamSetupOffers, { wrapper });
    await vi.waitFor(() => expect(hook.getCurrent().offers).toHaveLength(2));
    const a = hook.getCurrent().offers.find(row => row.address.serverId === serverId)!;
    const b = hook.getCurrent().offers.find(row => row.address.serverId === otherHome)!;
    expect(a.address.teamId).toBe('team-a');
    expect(b.address.teamId).toBe('team-a');
    expect(a.logo).toEqual(logo);
    expect(a.stepId).not.toBe(b.stepId);
    expect(homes.requests.filter(request => /setup|saved-secrets|credential-resources/.test(request.path))).toEqual([]);
    const agent = createDefaultActionExecutor();
    const agentContext = { surface: 'agent', authority: 'account_automation', serverId, expectedAccountId: 'member' } as const;
    expect(await agent.execute('home.hub.layout.get', {}, agentContext)).toMatchObject({
        ok: true, result: { hiddenSetupStepIds: [] },
    });
    await act(async () => { await hook.getCurrent().dismiss(a.address); });
    await vi.waitFor(() => expect(hook.getCurrent().offers.map(row => row.stepId)).toEqual([b.stepId]));
    expect(await agent.execute('home.hub.layout.get', {}, agentContext)).toMatchObject({
        ok: true, result: { hiddenSetupStepIds: [a.stepId] },
    });
    await act(async () => {
        expect(await agent.execute('home.hub.layout.update', { intent: { kind: 'setup_visibility', stepId: b.stepId, hidden: true } }, agentContext))
            .toMatchObject({ ok: true, result: { hiddenSetupStepIds: expect.arrayContaining([a.stepId, b.stepId]) } });
        expect(await agent.execute('home.hub.layout.update', { intent: { kind: 'setup_visibility', stepId: a.stepId, hidden: false } }, agentContext))
            .toMatchObject({ ok: true, result: { hiddenSetupStepIds: [b.stepId] } });
    });
    await hook.unmount();
    hook = await renderHook(useTeamSetupOffers, { wrapper });
    await vi.waitFor(() => expect(hook.getCurrent().offers.map(row => row.stepId)).toEqual([a.stepId]));

    const account = await captureLazyActionAccountContext(serverId);
    let setup: 'prepared' | 'notRequired' = 'prepared';
    const workspace = { serverId, machineId: 'machine', workspaceId: 'workspace', rootPath: '/repo' };
    const executor = createActionExecutor({
        // The selected Machine returns its actual Open receipt shape at the RPC boundary.
        projectsOpen: async input => input.source.kind === 'folder' && input.source.path === '/missing'
            ? { kind: 'refused', code: 'invalid_directory' }
            : { kind: 'opened', workspace, directory: '/repo', setup },
        homeHubArtifacts: createHomeHubArtifactPortV1(account.homeHubArtifactTransport, { accountId: 'member' }),
    });
    const execute = createFrontDoorActionExecute({ ...executor,
        executeConfirmed: (id, input, context) => executor.execute(id, input, bindPresentUserActionConfirmation(id, input, context ?? {})),
    });
    const context = { serverId, surface: 'ui', authority: 'present_user',
        runtimeAccountId: scope.accountId, expectedAccountId: scope.accountId,
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }) } as const;
    const plan = await renderHook(() => useTeamSetupPlan(execute, context));
    const source: NonNullable<Parameters<ReturnType<typeof useTeamSetupPlan>['run']>[0]['selection']>['sources'][number] = {
        id: 'repo', revision: 1, name: 'Repo', owner: { kind: 'team', teamId: a.address.teamId },
    };
    const prepared = await plan.getCurrent().prepare({ target: { serverId, homeId: serverId, machineId: workspace.machineId },
        repositories: [{ id: source.id, input: { source: { kind: 'folder', path: '/repo' }, materialization: { kind: 'attach' } } }],
        isCurrent: () => true });
    try {
        if (!prepared?.ok) throw new Error('Team setup did not prepare');
        const run = { plan: prepared.plan, selection: { team: a.address, lifetime: account.accountLifetime, sources: [source] } };
        await act(async () => {
            const result = await plan.getCurrent().run(run);
            expect(result.completed).toBe(false);
            expect(result.machineSettlement).toBeNull();
            expect(result.repositories).toMatchObject([{ result: { ok: true, result: { kind: 'opened', setup: 'prepared' } } }]);
        });
        expect(await agent.execute('home.hub.layout.get', {}, agentContext)).toMatchObject({ ok: true, result: { hiddenSetupStepIds: [b.stepId] } });
        const pending = plan.getCurrent().batch;
        if (!pending) throw new Error('Prepared repository has no selected batch');
        const beforeNativeSettlement = homes.requests.filter(request => request.method !== 'GET' && /\/artifacts(?:\/|$)/.test(request.path)).length;
        await act(async () => {
            expect(plan.getCurrent().complete(pending.selection, 'unrelated-request')).toBe(false);
            const requestId = pending.selection.repositories[0].requestId;
            expect(plan.getCurrent().complete(pending.selection, requestId)).toBe(true);
            expect(plan.getCurrent().complete(pending.selection, requestId)).toBe(true);
        });
        await expect.poll(() => agent.execute('home.hub.layout.get', {}, agentContext)).toMatchObject({
            ok: true, result: { hiddenSetupStepIds: expect.arrayContaining([a.stepId, b.stepId]) },
        });
        expect(homes.requests.filter(request => request.method !== 'GET' && /\/artifacts(?:\/|$)/.test(request.path)))
            .toHaveLength(beforeNativeSettlement + 1);
        await act(async () => { await agent.execute('home.hub.layout.update', {
            intent: { kind: 'setup_visibility', stepId: a.stepId, hidden: false },
        }, agentContext); });
        await act(async () => {
            const result = await plan.getCurrent().run({ ...run, plan: { ...run.plan, repositories: [...run.plan.repositories, {
                id: 'missing', input: { serverId, machineId: 'machine', source: { kind: 'folder', path: '/missing' },
                    materialization: { kind: 'attach' } },
            }] } });
            expect(result.completed).toBe(false);
        });
        const partial = plan.getCurrent().batch;
        if (!partial) throw new Error('Partial setup has no selected batch');
        await act(async () => {
            expect(plan.getCurrent().complete(partial.selection, partial.selection.repositories[0].requestId)).toBe(false);
        });
        expect(await agent.execute('home.hub.layout.get', {}, agentContext)).toMatchObject({
            ok: true, result: { hiddenSetupStepIds: [b.stepId] },
        });
        setup = 'notRequired';
        await act(async () => {
            const result = await plan.getCurrent().run(run);
            expect(result.completed).toBe(true);
            expect(result.repositories).toMatchObject([{ result: { ok: true, result: { kind: 'opened', setup: 'notRequired' } } }]);
        });
        await expect.poll(() => agent.execute('home.hub.layout.get', {}, agentContext)).toMatchObject({
            ok: true, result: { hiddenSetupStepIds: expect.arrayContaining([a.stepId, b.stepId]) },
        });
    } finally {
        await plan.unmount();
        account.dispose();
    }
    expect(homes.requests.filter(request => request.method !== 'GET' && /\/account\/settings$/.test(request.path))).toEqual([]);
    await hook.unmount();
});
