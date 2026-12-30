import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceEntitledPageV1Schema, TeamCredentialUsageQueryResultV1Schema } from '@happier-dev/protocol/teams';
import { addUsageMeasuredTokens, aggregateUsageContributionCosts, createEmptyUsageCost, createEmptyUsageTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { StackedSeriesChart } from '@happier-dev/plugin-ui/presentation';
import { act } from 'react-test-renderer';
import { serializeUsageCostBasis, type UsageCostMode } from '@happier-dev/protocol/usage/usageCostFacts';

import { collectRenderedTestIds, createDeferred, renderScreen, standardCleanup, teamCapabilitiesFixture, teamCredentialResourceFixture, teamGroupFixture, teamMembershipFixture, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module,
});

const ENTITLED_PATH = '/v1/teams/credential-resources/entitled/list';
const { push: routerPush } = vi.hoisted(() => ({ push: vi.fn() }));
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
// Load real owners after HTTP installation, outside a timed per-case setup.
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
const { TeamCredentialUsageScreen } = await import('./TeamCredentialUsageScreen');
const { SelectionListFilterChip } = await import('@/components/ui/selectionList/SelectionListFilterChips');

vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const TEAM_GET_PATH = '/v1/teams/get';
const CREDENTIAL_GET_PATH = '/v1/teams/credential-resources/get';
const USAGE_QUERY_PATH = '/v1/teams/credential-resources/usage/query';
const GROUPS_LIST_PATH = '/v1/teams/groups/list';
const MEMBERS_LIST_PATH = '/v1/teams/members/list';

const NO_TOKENS = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
const NO_COST = { reportedUsd: 0, estimatedUsd: 0, currency: 'USD', costSource: 'pricing_estimate' };

function usageResult(overrides?: Readonly<{
    requestCount?: number;
    totalTokens?: number;
    costIncomplete?: boolean;
    estimatedUsd?: number | null;
    reportedUsd?: number | null;
    apiEquivalentUsd?: number;
    directRecordedUseOnly?: boolean;
    requestCountCoverage?: 'complete' | 'brokered_only';
    tokenCoverage?: 'complete' | 'partial' | 'unavailable';
    costCoverage?: 'complete' | 'partial' | 'unavailable';
    unobservedExternalRequestCount?: number;
    breakdown?: readonly {
        key: string;
        label?: string;
        privateLabel?: { content: { t: 'plain'; v: string }; recipientEnvelope: null };
        requestCount: number;
        tokens: number;
    }[];
    nextCursor?: string | null;
    series?: readonly { bucketStartMs: number; bucketEndMs: number; requestCount: number; tokens: number }[];
    limits?: readonly Record<string, unknown>[];
}>) {
    return TeamCredentialUsageQueryResultV1Schema.parse({
        v: 1,
        resourceDisplayName: teamCredentialResourceFixture().displayName,
        totals: {
            eventCount: 3,
            requestCount: overrides?.requestCount ?? 12,
            tokens: { ...NO_TOKENS, total: overrides?.totalTokens ?? 4200 },
            cost: {
                ...NO_COST,
                estimatedUsd: overrides?.estimatedUsd === undefined ? 0 : overrides.estimatedUsd,
                reportedUsd: overrides?.reportedUsd === undefined ? 0 : overrides.reportedUsd,
                ...(overrides?.apiEquivalentUsd === undefined ? {} : { apiEquivalentUsd: overrides.apiEquivalentUsd }),
            },
        },
        coverage: {
            requestAdmissionCount: overrides?.requestCount ?? 12,
            agentObservationCount: 3,
            externalTerminalObservationCount: 0,
            directRecordedUseOnly: overrides?.directRecordedUseOnly ?? false,
            requestCountCoverage: overrides?.requestCountCoverage
                ?? (overrides?.directRecordedUseOnly ? 'brokered_only' : 'complete'),
            tokenCoverage: overrides?.tokenCoverage ?? 'complete',
            costCoverage: overrides?.costCoverage
                ?? (overrides?.costIncomplete ? 'partial' : 'complete'),
            unobservedExternalRequestCount: overrides?.unobservedExternalRequestCount ?? 0,
        },
        series: (overrides?.series ?? []).map((entry) => ({
            bucketStartMs: entry.bucketStartMs,
            bucketEndMs: entry.bucketEndMs,
            totals: {
                eventCount: 1,
                requestCount: entry.requestCount,
                tokens: { ...NO_TOKENS, total: entry.tokens },
                cost: { ...NO_COST },
            },
        })),
        ...(overrides?.breakdown
            ? {
                breakdown: overrides.breakdown.map((entry) => ({
                    key: entry.key,
                    ...(entry.label === undefined ? {} : { label: entry.label }),
                    ...(entry.privateLabel === undefined ? {} : { privateLabel: entry.privateLabel }),
                    totals: {
                        eventCount: 1,
                        requestCount: entry.requestCount,
                        tokens: { ...NO_TOKENS, total: entry.tokens },
                        cost: { ...NO_COST },
                    },
                })),
            }
            : {}),
        nextCursor: overrides?.nextCursor ?? null,
        limits: overrides?.limits ?? [],
    });
}

async function renderUsage(serverId: string) {
    return renderScreen(
        <TeamCredentialUsageScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
    );
}

async function addHome(options?: Readonly<{ deliveryMode?: 'brokered' | 'direct' | 'both' }>): Promise<string> {
    const serverId = await harness.addHome({
        name: 'Home A',
        serverUrl: 'https://home-a.example',
        accountId: 'account-ada',
        teamsEnabled: true,
        credentialResourcesEnabled: true,
    });
    await harness.selectHomes([serverId]);
    harness.answer(serverId, TEAM_GET_PATH, {
        body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
    });
    harness.answer(serverId, CREDENTIAL_GET_PATH, {
        body: teamCredentialResourceFixture({
            allMembersAllowedRoutes: options?.deliveryMode === 'both'
                ? ['brokered', 'direct'] : [options?.deliveryMode ?? 'brokered'],
        }),
    });
    return serverId;
}

async function waitForTestId(
    screen: Awaited<ReturnType<typeof renderUsage>>,
    testID: string,
): Promise<void> {
    await vi.waitFor(() => {
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids, ids.join(' ')).toContain(testID);
    });
}

beforeEach(async () => {
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    resetTeamActionClientForTests();
    await harness.reset();
    await harness.selectHomes([]);
});

afterEach(() => {
    standardCleanup();
    vi.unstubAllGlobals();
    if (vi.isMockFunction(Date.now)) vi.mocked(Date.now).mockRestore();
});

async function addRecipientHome(): Promise<string> {
    const serverId = await harness.addHome({
        name: 'Home A',
        serverUrl: 'https://home-a.example',
        accountId: 'account-maya',
        teamsEnabled: true,
        credentialResourcesEnabled: true,
    });
    await harness.selectHomes([serverId]);
    harness.answer(serverId, TEAM_GET_PATH, {
        body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
    });
    harness.answer(serverId, CREDENTIAL_GET_PATH, {
        status: 404,
        body: { error: 'not_found_or_not_visible' },
    });
    harness.answer(serverId, ENTITLED_PATH, {
        body: TeamCredentialResourceEntitledPageV1Schema.parse({
            nextCursor: null,
            resources: [{
                id: 'resource-1', teamId: 'team-1', displayName: { content: { t: 'plain', v: 'Acme Provider' }, recipientEnvelope: null }, resourceRevision: 7,
                readiness: { kind: 'available' }, recoveryAction: null,
                mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered',
                sessionUsePolicy: 'personal_allowed', providerModels: [], connectedServiceSelections: [],
                usageCapabilities: {
                    inferenceRequests: 'available', totalTokens: 'available', costUsd: 'unavailable',
                    limitCoverage: 'brokered_only',
                },
                usageLimit: {
                    metric: 'cost_usd', remaining: '0', resetsAtUtc: '2026-09-15T00:00:00.000Z',
                },
                sourcePresentation: {
                    kind: 'provider',
                    provider: {
                        identity: { pluginId: 'happier.provider.openrouter', localId: 'openrouter' },
                        definitionRevision: 1,
                    },
                },
            }],
        }),
    });
    return serverId;
}

type RenderedUsage = Awaited<ReturnType<typeof renderScreen>>;

/** The chart's point for the bucket starting at `bucketStartMs` (points are keyed by their start, in seconds). */
function seriesPoint(screen: RenderedUsage, bucketStartMs: number): { y: number | null } | undefined {
    return screen.findByType(StackedSeriesChart).props.series[0].points
        .find((point: { id: string }) => point.id === String(bucketStartMs / 1000));
}

/** Chooses an offered cost basis through the filter strip's chip (the chip's own chooser is its owner's). */
async function chooseCostBasisOption(screen: RenderedUsage, option: string, beforeChoose?: () => void) {
    await waitForTestId(screen, 'team-credential-usage-filters.costBasis');
    const chip = () => screen.findAllByType(SelectionListFilterChip).find((node) => node.props.filter.id === 'costBasis')!.props.filter;
    await vi.waitFor(() => expect(chip().options.map((entry: { id: string }) => entry.id)).toContain(option));
    beforeChoose?.();
    await act(async () => { chip().onChange(option); });
}

describe('TeamCredentialUsageScreen', () => {
    it('settles one Home read per mounted period switch for the visible control and the Session Action', async () => {
        const serverId = await addHome();
        await harness.switchAccount(serverId, 'account-ada', { currentAccount: true });
        await harness.selectHomes([serverId]);
        const page = <TeamCredentialUsageScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />;
        const home = harness.findByServerUrl('https://home-a.example');
        if (!home?.token) throw new Error('Expected Team Home credentials');
        const { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } =
            await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        installDisconnectedServerSocketBoundary();
        const connection = await restoreServerAccountForTest({
            serverUrl: home.serverUrl, accountId: 'account-ada', credentials: { token: home.token },
            request: (input, init) => harness.request(input, init),
        });
        try {
            const { getStorage } = await import('@/sync/domains/state/storage');
            const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
            const { createPlainSessionByIdResponseFixture, createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
            const { expectHomePageReadCosts } = await import('@/dev/testkit/harness/expectHomePageReadCosts');
            const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
            const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } =
                await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
            const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
            const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const { CurrentUiContextSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/currentUiContext');
            const { getUsagePeriodDefinition } = await import('@/sync/api/account/usagePeriods');
            const { t } = await import('@/text');
            const store = getStorage().getState();
            store.applyMachines(Array.from({ length: 600 }, (_, i) => createMachineFixture({ id: `machine-${i}` })),
                true, { sourceServerId: serverId, sourceAccountId: 'account-ada' });
            const sessions = Array.from({ length: 1000 }, (_, i) => createSessionFixture({ id: `session-${i}`, serverId }));
            store.applySessions(sessions);
            const requesterSession = sessions[0]!;
            harness.answer(serverId, `/v2/sessions/${requesterSession.id}`, { body: createPlainSessionByIdResponseFixture(requesterSession) });
            const initial = usageResult({ totalTokens: 4200 });
            const switched = usageResult({ totalTokens: 8400 });
            let respondAfter: Promise<void> | undefined;
            harness.answer(serverId, USAGE_QUERY_PATH, { select: input => ({
                body: (input as { granularity: string }).granularity === 'hour' ? switched : initial,
                respondAfter,
            }) });
            function Publication() {
                const commands = useCurrentUiContextComposedCommands();
                const enrichment = React.useMemo(() => ({ commands }), [commands]);
                usePublishCurrentUiContext(enrichment);
                return null;
            }
            const presented = (visible: boolean) => (
                <CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}>
                    <Publication />
                    {visible ? page : null}
                </CurrentUiContextCommandsProvider>
            );
            const screen = await expectHomePageReadCosts({
                // The connected Account also refreshes App-wide catalog data.
                // Only this Usage projection belongs to the mounted period's budget.
                home: { get requests() { return harness.requestsFor(USAGE_QUERY_PATH).map(({ path }) => ({ path })); } },
                mount: () => renderMountedCurrentUiContext(presented(true)),
                leave: <>{presented(false)}</>,
                returnTo: <>{presented(true)}</>,
                settled: view => expect(view.findAllByTestId('team-credential-usage-export')[0]?.props.disabled).toBe(false),
                cold: { [USAGE_QUERY_PATH]: 1 },
                returning: { [USAGE_QUERY_PATH]: 1 },
                checkIdleTimers: false,
            });

            const executor = createDefaultActionExecutor();
            const origin = { serverId, surface: 'agent', authority: 'account_automation',
                actionCaller: { kind: 'session', sessionId: requesterSession.id, starterDepth: 0, turnDepth: 0 },
                defaultSessionId: requesterSession.id } as const;
            const inventory = await executor.execute('ui.current_context.read', {}, origin);
            if (!inventory.ok) throw new Error(`Expected Team Usage context (${inventory.errorCode})`);
            const byPeriod = (period: 'today' | '30days') => CurrentUiContextSnapshotV1Schema.parse(inventory.result).commands
                .find(command => command.title === t(getUsagePeriodDefinition(period).translationKey));
            expect(byPeriod('today'), 'the mounted period choice').toBeDefined();
            const press = async () => {
                const before = harness.requestsFor(USAGE_QUERY_PATH).length;
                await act(async () => { screen.pressByTestId('team-credential-usage-filters.period:today'); });
                await vi.waitFor(() => {
                    expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(before + 1);
                    expect(screen.findAllByTestId('team-credential-usage-export')[0]?.props.disabled).toBe(false);
                });
                return harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input;
            };
            const invoke = async (period: 'today' | '30days') => {
                const command = byPeriod(period);
                if (!command) throw new Error('Expected mounted period command');
                const before = harness.requestsFor(USAGE_QUERY_PATH).length;
                const held = createDeferred<void>();
                respondAfter = held.promise;
                let settled = false;
                let outcome: Awaited<ReturnType<typeof executor.execute>> | undefined;
                await act(async () => {
                    const running = executor.execute('ui.current_context.command.invoke', { commandId: command.id }, origin)
                        .then(result => { settled = true; return result; });
                    try {
                        await vi.waitFor(() => expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(before + 1));
                        expect(settled, 'the command awaits the Home').toBe(false);
                    } finally { held.resolve(undefined); respondAfter = undefined; }
                    outcome = await running;
                });
                expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(before + 1);
                return outcome;
            };
            const clickInput = await press();
            expect(await invoke('30days')).toMatchObject({ ok: true, result: { value: initial } });
            expect(await invoke('today')).toMatchObject({ ok: true, result: { value: switched } });
            expect(harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input).toEqual(clickInput);
        } finally {
            await connection.dispose();
        }
    });

    it('settles mounted Team Usage controls under the agent’s admission', async () => {
        const serverId = await addHome();
        const bucketStartMs = Math.floor(Date.now() / 3600000) * 3600000;
        const bucket = { bucketStartMs, bucketEndMs: bucketStartMs + 3600000, requestCount: 2, tokens: 120 };
        const initialUsage = usageResult({ series: [bucket] });
        await harness.switchAccount(serverId, 'account-ada', { currentAccount: true });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, USAGE_QUERY_PATH, { body: initialUsage });
        const home = harness.findByServerUrl('https://home-a.example');
        if (!home?.token) throw new Error('Expected Team Home credentials');
        const { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } =
            await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        installDisconnectedServerSocketBoundary();
        const connection = await restoreServerAccountForTest({
            serverUrl: home.serverUrl, accountId: 'account-ada', credentials: { token: home.token },
            request: (input, init) => harness.request(input, init),
        });
        try {
            const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
            const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } =
                await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
            const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
            const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const { CurrentUiContextSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/currentUiContext');
            const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
            const { getStorage } = await import('@/sync/domains/state/storage');
            const { getUsagePeriodDefinition } = await import('@/sync/api/account/usagePeriods');
            const { t } = await import('@/text');
            function Publication() {
                const commands = useCurrentUiContextComposedCommands();
                const enrichment = React.useMemo(() => ({ commands }), [commands]);
                usePublishCurrentUiContext(enrichment);
                return null;
            }
            const screen = await renderMountedCurrentUiContext(
                <CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}>
                    <Publication />
                    <TeamCredentialUsageScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />
                </CurrentUiContextCommandsProvider>,
            );
            await waitForTestId(screen, 'team-credential-usage-export');
            const executor = createDefaultActionExecutor();
            const origin = { surface: 'agent', authority: 'account_automation' } as const;
            const { CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID } = await import('@happier-dev/protocol/actions/actionIds');
            const { readCurrentUiContextActionReader } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
            async function invoke(title: string, ok = true, pending?: Readonly<{
                release(): void;
                requests: number;
            }>): Promise<boolean> {
                const inventory = readCurrentUiContextActionReader(origin)?.readCurrentUiContext();
                if (!inventory) throw new Error('Expected Team Usage context');
                const command = inventory.commands.find(candidate => candidate.title === title);
                expect.soft(command, `mounted Team Usage command: ${title}`).toBeDefined();
                if (!command) return false;
                if (pending) {
                    const commandResult = executor.execute(CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, { commandId: command.id }, origin);
                    try {
                        await act(async () => {
                            await vi.waitFor(() => expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(pending.requests));
                        });
                    } finally {
                        await act(async () => {
                            pending.release();
                            expect(await commandResult).toMatchObject({ ok });
                        });
                    }
                } else {
                    await act(async () => {
                        expect(await executor.execute(CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, { commandId: command.id }, origin))
                            .toMatchObject({ ok });
                    });
                }
                return true;
            }
            const beforeMetric = harness.requestsFor(USAGE_QUERY_PATH).length;
            if (await invoke(t('usage.cost'))) {
                expect(screen.findByType(StackedSeriesChart).props.series[0]).toMatchObject({ id: 'cost' });
                expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(beforeMetric);
            }
            harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult({
                series: [bucket], nextCursor: 'usage-page-2',
                breakdown: [{ key: 'account-maya', label: 'Maya Chen', requestCount: 7, tokens: 900 }],
            }) });
            const { usageBreakdownLabel } = await import('./teamCredentialPresentation');
            const beforeBreakdown = harness.requestsFor(USAGE_QUERY_PATH).length;
            if (await invoke(usageBreakdownLabel('member'))) {
                expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(beforeBreakdown + 1);
                expect(harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input).toMatchObject({ breakdown: 'member' });
                expect(screen.getTextContent()).toContain('Maya Chen');
                harness.answer(serverId, USAGE_QUERY_PATH, { status: 503, body: { error: 'unavailable' } });
                if (await invoke(t('homeGovernance.loadMore'), false)) {
                    expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(beforeBreakdown + 2);
                    expect(harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input)
                        .toMatchObject({ breakdown: 'member', cursor: 'usage-page-2' });
                    expect(screen.getTextContent()).toContain('Maya Chen');
                    await waitForTestId(screen, 'team-credential-usage-load-more-retry');
                    const retry = createDeferred<void>();
                    harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult({
                        breakdown: [{ key: 'account-lin', label: 'Lin Park', requestCount: 4, tokens: 600 }],
                    }), respondAfter: retry.promise });
                    if (await invoke(t('teams.unavailable.retry'), true, {
                        requests: beforeBreakdown + 3, release: () => retry.resolve(),
                    })) {
                        expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(beforeBreakdown + 3);
                        expect(harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input)
                            .toMatchObject({ breakdown: 'member', cursor: 'usage-page-2' });
                        expect(screen.getTextContent()).toContain('Maya Chen');
                        expect(screen.getTextContent()).toContain('Lin Park');
                    }
                }
            }
            harness.answer(serverId, USAGE_QUERY_PATH, { body: initialUsage });
            const beforeRefresh = harness.requestsFor(USAGE_QUERY_PATH).length;
            if (await invoke(t('common.refresh'))) expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(beforeRefresh + 1);
            const before = harness.requestsFor(USAGE_QUERY_PATH).length;
            const inventory = await executor.execute('ui.current_context.read', {}, origin);
            if (!inventory.ok) throw new Error('Expected Team Usage context');
            const period = CurrentUiContextSnapshotV1Schema.parse(inventory.result).commands
                .find(command => command.title === t(getUsagePeriodDefinition('7days').translationKey));
            expect(period).toBeDefined();
            const storage = getStorage();
            const settings = storage.getState().settings;
            try {
                storage.setState({ settings: { ...settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
                    v: 1, actions: { 'teams.credentials.usage.query': { disabledSurfaces: ['agent'] } },
                }) } });
                await act(async () => {
                    expect(await executor.execute('ui.current_context.command.invoke', { commandId: period!.id }, origin))
                        .toMatchObject({ ok: false, errorCode: 'action_disabled' });
                });
                await waitForTestId(screen, 'team-credential-usage-error');
                expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(before);
            } finally { storage.setState({ settings }); }
        } finally { await connection.dispose(); }
    });

    it('shows previously observed usage while the return query refreshes and waits to offer exports', async () => {
        const serverId = await addHome();
        const exportId = 'team-credential-usage-export';
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult({ totalTokens: 8400 }) });
        const first = await renderUsage(serverId);
        await waitForTestId(first, exportId);
        expect(first.getTextContent()).toContain('8,400');
        await first.unmount();

        const observedRequests = harness.requestsFor(USAGE_QUERY_PATH).length;
        const fresh = createDeferred<void>();
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({ totalTokens: 9600 }), respondAfter: fresh.promise,
        });
        const returned = await renderUsage(serverId);
        await vi.waitFor(() => expect(harness.requestsFor(USAGE_QUERY_PATH).length).toBeGreaterThan(observedRequests));
        expect(returned.getTextContent()).toContain('8,400');
        expect(returned.findByTestId('team-credential-usage-totals-loading')).toBeNull();
        expect(returned.findAllByTestId(exportId)[0]?.props.disabled).toBe(true);
        await act(async () => fresh.resolve());
        await vi.waitFor(() => expect(returned.getTextContent()).toContain('9,600'));
        expect(returned.findAllByTestId(exportId)[0]?.props.disabled).toBeFalsy();
        await returned.unmount();
    });

    it('offers aggregate usage in the Home administration destination owner only for administrators', async () => {
        const { resolveHomeConsoleDestinations } = await import('@/components/settings/home/governance/homeConsoleDestinations');
        const { homeGovernanceProjectionFixture } = await import('@/dev/testkit/fixtures/homeGovernanceFixtures');
        const admin = homeGovernanceProjectionFixture();
        const destination = resolveHomeConsoleDestinations(admin).flat().find(row => row.id === 'usage');
        expect(destination?.path('home-1')).toBe('/settings/home/home-1/usage');
        expect(resolveHomeConsoleDestinations({ ...admin, capabilities: { ...admin.capabilities, viewAdministration: false } })
            .flat().some(row => row.id === 'usage')).toBe(false);
    });

    it.each([{ kind: 'team', teamId: 'team-1' }, { kind: 'home' }] as const)(
        'reads the $kind aggregate through the existing usage Action without resource reads', async (subject) => {
            const serverId = await addHome();
            const { homeGovernanceProjectionFixture } = await import('@/dev/testkit/fixtures/homeGovernanceFixtures');
            harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture() });
            harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult({ totalTokens: 8400 }) });
            const screen = await renderScreen(<TeamCredentialUsageScreen serverId={serverId} subject={subject} />);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('8,400'));
            expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(1);
            expect(harness.requestsFor(USAGE_QUERY_PATH)[0]?.input).toMatchObject({ subject });
            expect(harness.requestsFor(USAGE_QUERY_PATH)[0]?.input).not.toHaveProperty('resourceId');
            expect(harness.requestsFor(CREDENTIAL_GET_PATH)).toHaveLength(0);
            expect(harness.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(0);
        },
    );

    it.each([
        { status: 400, error: 'invalid_resource_input', label: 'teams.credentials.usage.invalidQuery' },
        { status: 404, error: 'not_found_or_not_visible', label: 'teams.credentials.detail.notFound' },
        { status: 403, error: 'team_authentication_required', label: 'teams.credentials.errors.teamAuthenticationRequired', action: 'sign-in' },
        { status: 503, error: 'team_authentication_policy_unavailable', label: 'teams.credentials.externalApi.authenticationUnavailable' },
        { status: 503, error: 'feature_disabled', label: 'teams.credentials.errors.featureDisabled' },
        { status: 400, error: 'cost_limit_unavailable', label: 'teams.credentials.limits.costReadUnavailable' },
        { status: 503, error: 'temporarily_unavailable', label: 'teams.errors.loadFailed', action: 'retry' },
    ] as const)('shows the usage query refusal $error and its recovery', async (scenario) => {
        routerPush.mockClear();
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { status: scenario.status, body: { error: scenario.error } });
        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-error');
        const action = 'action' in scenario ? scenario.action : null;
        expect(screen.getTextContent()).toContain(scenario.label);
        expect(screen.findByTestId('team-credential-usage-retry') !== null).toBe(action === 'retry');
        expect(screen.findByTestId('team-credential-usage-sign-in') !== null).toBe(action === 'sign-in');
        if (action === 'sign-in') {
            await screen.pressByTestIdAsync('team-credential-usage-sign-in');
            expect(routerPush).toHaveBeenCalledWith(expect.stringContaining(`/teams/team-1/sign-in?serverId=${serverId}`));
        } else if (action === 'retry') {
            harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });
            await screen.pressByTestIdAsync('team-credential-usage-retry');
            await waitForTestId(screen, 'team-credential-usage.requests');
        }
    });

    it.each([
        { subject: { kind: 'team', teamId: 'team-1' }, status: 404, error: 'not_found_or_not_visible', title: 'teams.credentials.detail.notFound' },
        { subject: { kind: 'home' }, status: 404, error: 'not_found_or_not_visible', title: 'teams.credentials.detail.notFound' },
        { subject: { kind: 'home' }, status: 403, error: 'forbidden', title: 'teams.credentials.forbidden' },
    ] as const)('renders the $subject.kind aggregate query owner refusal ($error) as denied rather than empty usage', async ({ subject, status, error, title }) => {
        const serverId = await addHome();
        const { homeGovernanceProjectionFixture } = await import('@/dev/testkit/fixtures/homeGovernanceFixtures');
        harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture() });
        harness.answer(serverId, USAGE_QUERY_PATH, { status, body: { error } });
        const screen = await renderScreen(<TeamCredentialUsageScreen serverId={serverId} subject={subject} />);
        await waitForTestId(screen, 'team-credential-usage-error');
        expect(screen.findAllByTestId('team-credential-usage-error').some(node => node.props.kind === 'denied')).toBe(true);
        expect(screen.getTextContent()).toContain(title);
        expect(screen.getTextContent()).toContain(subject.kind === 'home'
            ? 'teams.credentials.usage.homeAdminRequired'
            : 'teams.credentials.usage.teamCredentialManagerRequired');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credential-usage.tokens');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credential-usage-series.chart');
    });

    it.each([{ kind: 'team', teamId: 'team-1' }, { kind: 'home' }] as const)(
        'refreshes the $kind aggregate only on relevant usage writes delivered over a real socket', async subject => {
            const { handleEphemeralSocketUpdate } = await import('@/sync/engine/socket/socket');
            const { createServer } = await import('node:http');
            const { Server } = await import('socket.io');
            // Exercise the actual network boundary rather than the app's socket test double.
            const { io } = await vi.importActual<typeof import('socket.io-client')>('socket.io-client');
            const deliver = async (sourceServerId: string, teamId: string) => {
                const http = createServer();
                const server = new Server(http);
                await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
                const address = http.address();
                if (!address || typeof address === 'string') throw new Error('Expected loopback socket address');
                const client = io(`http://127.0.0.1:${address.port}`, { transports: ['websocket'], reconnection: false });
                try {
                    const delivered = new Promise<void>((resolve, reject) => {
                        client.once('connect_error', reject);
                        client.once('ephemeral', update => {
                            void handleEphemeralSocketUpdate({
                                update, sourceServerId,
                                addActivityUpdate: () => {}, addMachineActivityUpdate: () => {},
                                getSessionEncryption: () => null, getSession: () => undefined, applyMessages: () => {},
                            }).then(resolve, reject);
                        });
                    });
                    // Exact content-free producer payload from ef7348272bfc / eventPayloadBuilders.ts.
                    server.once('connection', socket => socket.emit('ephemeral', {
                        type: 'team-credential-usage-changed', resourceId: 'resource-not-loaded', teamId,
                    }));
                    await delivered;
                } finally {
                    client.disconnect();
                    await new Promise<void>(resolve => server.close(() => resolve()));
                }
            };
            const serverId = await addHome();
            const { homeGovernanceProjectionFixture } = await import('@/dev/testkit/fixtures/homeGovernanceFixtures');
            harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture() });
            harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult({ totalTokens: 4200 }) });
            const screen = await renderScreen(<TeamCredentialUsageScreen serverId={serverId} subject={subject} />);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('4,200'));
            const reads = harness.requestsFor(USAGE_QUERY_PATH).length;
            await deliver('other-home', 'team-1');
            if (subject.kind === 'team') await deliver(serverId, 'other-team');
            expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(reads);
            harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult({ totalTokens: 8400 }) });
            await deliver(serverId, 'team-1');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('8,400'));
            expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(reads + 1);
        },
    );

    it('withdraws retained aggregate totals when a refresh is refused', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult({ totalTokens: 4200 }) });
        const screen = await renderScreen(<TeamCredentialUsageScreen serverId={serverId} subject={{ kind: 'team', teamId: 'team-1' }} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('4,200'));
        harness.answer(serverId, USAGE_QUERY_PATH, { status: 403, body: { error: 'forbidden' } });
        screen.pressByTestId('team-credential-usage-refresh');
        await waitForTestId(screen, 'team-credential-usage-error');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credential-usage.tokens');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credential-usage-export');
    });

    it('names the Group or person each limit governs, says a Group allowance is shared, and lists the tightest first', async () => {
        const serverId = await addHome();
        harness.answer(serverId, GROUPS_LIST_PATH, {
            body: { items: [teamGroupFixture({ id: 'group-devs', name: 'Developers' })], nextCursor: null },
        });
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: { items: [teamMembershipFixture({ id: 'membership-grace', accountId: 'account-grace' })], nextCursor: null },
        });
        const window = { recorded: '10', resetsAtUtc: '2026-10-01T00:00:00.000Z' };
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({
                limits: [
                    { id: 'limit-group', subjectKind: 'team_group', subjectId: 'group-devs', period: 'month', metric: 'inference_requests', maximum: '100', enabled: true, currentWindow: window },
                    { id: 'limit-member', subjectKind: 'team_member', subjectId: 'account-grace', period: 'month', metric: 'inference_requests', maximum: '12', enabled: true, currentWindow: window },
                    { id: 'limit-each', subjectKind: 'each_member', subjectId: '', period: 'month', metric: 'inference_requests', maximum: '1', enabled: true, currentWindow: { ...window, recorded: '0' } },
                    { id: 'limit-resource', subjectKind: 'resource', subjectId: '', period: 'month', metric: 'inference_requests', maximum: '1000', enabled: true, currentWindow: window },
                ],
            }),
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-limit:limit-group');
        // The declared row carries the projection; the painted host only carries its text.
        const declaredRow = (testID: string) => screen.findAllByTestId(testID)[0];
        await vi.waitFor(() => expect(String(declaredRow('team-credential-usage-limit:limit-group')?.props.title)).toContain('Developers'));

        const groupRow = declaredRow('team-credential-usage-limit:limit-group');
        expect(String(groupRow?.props.title)).not.toContain('teams.credentials.limits.subject.group');
        // The Group's remaining amount is one shared allowance, not a private per-member one.
        expect(String(groupRow?.props.subtitle)).toContain('teams.credentials.limits.groupShared');
        await vi.waitFor(() => expect(String(declaredRow('team-credential-usage-limit:limit-member')?.props.title)).toContain('Ada'));
        expect(String(declaredRow('team-credential-usage-limit:limit-member')?.props.subtitle))
            .not.toContain('teams.credentials.limits.groupShared');

        expect(String(declaredRow('team-credential-usage-limit:limit-each')?.props.subtitle)).toContain('teams.members.you');
        expect(String(groupRow?.props.subtitle)).not.toContain('teams.members.you');

        // Most restrictive first: 1 remaining, then 2, 90 and 990.
        const order = collectRenderedTestIds(screen.tree.toJSON())
            .filter((testID) => testID.startsWith('team-credential-usage-limit:'));
        expect(order).toEqual([
            'team-credential-usage-limit:limit-each',
            'team-credential-usage-limit:limit-member',
            'team-credential-usage-limit:limit-group',
            'team-credential-usage-limit:limit-resource',
        ]);
    });

    it('mounts the canonical time series instead of discarding the Home buckets', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({
                series: [
                    { bucketStartMs: Date.UTC(2026, 8, 1), bucketEndMs: Date.UTC(2026, 8, 2), requestCount: 2, tokens: 120 },
                    { bucketStartMs: Date.UTC(2026, 8, 2), bucketEndMs: Date.UTC(2026, 8, 3), requestCount: 1, tokens: 80 },
                ],
            }),
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-series.chart');

        // The whole period is one chart fitted to its width, as on the account Usage page (D-D): one bar per
        // day of the 30-day range, recorded or not, no fixed-width strip, and a quiet day rests at the baseline.
        const chart = screen.findByType(StackedSeriesChart);
        const starts = chart.props.series[0].points.map((point: { id: string }) => Number(point.id));
        expect(starts.length).toBeGreaterThanOrEqual(30);
        expect(starts.every((start: number, index: number) => index === 0 || start - starts[index - 1] === 86_400)).toBe(true);
        expect(chart.props.barWidth).toBeUndefined();
        expect(chart.props.barSlotWidth).toBeUndefined();
        expect(chart.props.barMinHeight).toBe(0);
        const recorded = chart.props.series[0].points.filter((point: { y: number | null }) => (point.y ?? 0) > 0);
        expect(recorded.map((point: { y: number }) => point.y)).toEqual([120, 80]);

        // Its exact values are the chart's own one table behind its one toggle, never a second list.
        expect(screen.findAllHostsByTestId('team-credential-usage-series-list-toggle')).toHaveLength(0);
        expect(screen.findAllHostsByTestId('team-credential-usage-series.chart-values-toggle')).toHaveLength(1);
    });

    it.each(['parts', 'mixed'] as const)('renders measured %s tokens in totals, chart, table and breakdown', async kind => {
        const serverId = await addHome();
        const parts = { ...createEmptyUsageTokens(), input: 300 };
        const measured = kind === 'parts' ? parts
            : addUsageMeasuredTokens({ ...NO_TOKENS, input: 100, total: 100 }, parts);
        const expected = kind === 'parts' ? 300 : 400;
        const base = usageResult({
            series: [{ bucketStartMs: Date.UTC(2026, 8, 1), bucketEndMs: Date.UTC(2026, 8, 2), requestCount: 1, tokens: 0 }],
            breakdown: [{ key: 'measured-model', requestCount: 1, tokens: 0 }],
        });
        const body = TeamCredentialUsageQueryResultV1Schema.parse({
            ...base,
            totals: { ...base.totals, tokens: measured },
            series: base.series.map(row => ({ ...row, totals: { ...row.totals, tokens: measured } })),
            breakdown: base.breakdown?.map(row => ({ ...row, totals: { ...row.totals, tokens: measured } })),
        });
        harness.answer(serverId, USAGE_QUERY_PATH, { body });
        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-series.chart');
        expect.soft(screen.findAllByTestId('team-credential-usage.tokens')[0]?.props.value).toBe(expected);
        expect.soft(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credential-usage-filters.metric:tokens');
        if (collectRenderedTestIds(screen.tree.toJSON()).includes('team-credential-usage-filters.metric:tokens')) {
            await screen.pressByTestIdAsync('team-credential-usage-filters.metric:tokens');
            expect.soft(seriesPoint(screen, Date.UTC(2026, 8, 1))?.y).toBe(expected);
        }
        await screen.pressByTestIdAsync('team-credential-usage-breakdown-trigger');
        await waitForTestId(screen, 'team-credential-usage-breakdown:model');
        await screen.pressByTestIdAsync('team-credential-usage-breakdown:model');
        await waitForTestId(screen, 'team-credential-usage-slice:measured-model');
        const subtitle = screen.findAllByTestId('team-credential-usage-slice:measured-model')[0]?.props.subtitle;
        expect.soft(subtitle).toContain(`tokenCount=${expected}`);
        expect(subtitle).toContain(`tokens=${expected}`);
    });

    it('reports an unpriced period as unavailable rather than as nothing spent', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({ costIncomplete: true, estimatedUsd: null, reportedUsd: null }),
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.cost');

        const text = screen.getTextContent();
        expect(screen.findAllByTestId('team-credential-usage.cost')[0]?.props.value).toBe('—');
        // A missing price is not a free request, so no zero amount may appear; the figure says why.
        expect(text).not.toContain('$0.00');
        expect(text).toContain('teams.credentials.usage.costPartialShort');
    });

    it('offers the API-equivalent cost mode when the totals carry it and asks the Home for it', async () => {
        const serverId = await addHome();
        const base = usageResult({ reportedUsd: 2, apiEquivalentUsd: 9 });
        const body = (mode: UsageCostMode) => ({
            ...base,
            totals: { ...base.totals, cost: serializeUsageCostBasis(aggregateUsageContributionCosts([base.totals], mode), mode) },
        });
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: body('auto'),
        });

        const screen = await renderUsage(serverId);
        await chooseCostBasisOption(screen, 'api_equivalent', () => {
            harness.answer(serverId, USAGE_QUERY_PATH, { body: body('api_equivalent') });
        });
        await vi.waitFor(() => {
            expect(harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input).toMatchObject({ costMode: 'api_equivalent' });
        });
        await vi.waitFor(() => {
            expect(screen.findAllByTestId('team-credential-usage.cost')[0]?.props.caption)
                .toBe('usage.board.page.basisApiEquivalent');
        });
    });

    it('labels the Home-selected cost even when the response retains an overlapping estimate', async () => {
        const serverId = await addHome();
        const estimate = { ...createEmptyUsageCost(), estimatedUsd: 3, costSource: 'pricing_estimate' as const,
            reportedTotalId: 'report' };
        const report = { ...createEmptyUsageCost(), reportedUsd: 2, estimatedUsd: 0,
            costSource: 'provider_reported' as const, reportedTotalContributionIds: ['reply'] };
        const rows = [{ id: 'reply', cost: estimate }, { id: 'report', cost: report }];
        const base = usageResult();
        const body = (mode: UsageCostMode) => ({
            ...base,
            totals: { ...base.totals, cost: serializeUsageCostBasis(aggregateUsageContributionCosts(rows, mode), mode) },
        });
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: body('auto'),
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-filters.costBasis');
        expect(screen.findAllByTestId('team-credential-usage.cost')[0]?.props.caption).toBe('usage.reported');
        expect(screen.findAllByTestId('team-credential-usage.cost')[0]?.props.value).toBe(2);
        expect(harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input).toMatchObject({ costMode: 'auto' });

        harness.answer(serverId, USAGE_QUERY_PATH, { body: body('estimated') });
        await chooseCostBasisOption(screen, 'estimated');
        await vi.waitFor(() => {
            expect(harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input).toMatchObject({ costMode: 'estimated' });
        });
        await vi.waitFor(() => {
            expect(screen.findAllByTestId('team-credential-usage.cost')[0]?.props.caption).toBe('usage.estimated');
        });
        expect(screen.findAllByTestId('team-credential-usage.cost')[0]?.props.value).toBe(3);

        harness.answer(serverId, USAGE_QUERY_PATH, { body: body('reported') });
        await chooseCostBasisOption(screen, 'reported');
        await vi.waitFor(() => {
            expect(harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input).toMatchObject({ costMode: 'reported' });
        });
        await vi.waitFor(() => {
            expect(screen.findAllByTestId('team-credential-usage.cost')[0]?.props.caption).toBe('usage.reported');
        });
        expect(screen.findAllByTestId('team-credential-usage.cost')[0]?.props.value).toBe(2);
    });

    it('keeps a real zero a real zero when the Home priced the whole period', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({ costIncomplete: false, estimatedUsd: 0 }),
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.cost');

        expect(screen.getTextContent()).toContain('$0.00');
        expect(screen.getTextContent()).toContain('teams.credentials.usage.recordedByHappier');
    });

    // TH-VISUAL-ACCEPT-8 N5: a partly priced period's cost is unknown (a dash and why), never "$0.00";
    // a partial token total stays a floor that says so.
    it('keeps a partial token floor but never shows a partly priced cost as zero', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({ costIncomplete: true, estimatedUsd: 0, totalTokens: 0, tokenCoverage: 'partial' }),
        });
        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.cost');
        expect(screen.getTextContent()).not.toContain('$0.00');
        expect(screen.findAllByTestId('team-credential-usage.cost')[0]?.props.value).toBe('—');
        expect(screen.findAllByTestId('team-credential-usage.tokens')[0]?.props.value).toBe(0);
        expect(screen.findAllByTestId('team-credential-usage.tokens')[0]?.props.caption).toBe('teams.credentials.usage.tokenPartialShort');
    });

    it('retains empty-population zeros without claiming observation coverage', async () => {
        const serverId = await addHome();
        const empty = usageResult({
            requestCount: 0, totalTokens: 0, reportedUsd: 0, estimatedUsd: 0,
            tokenCoverage: 'unavailable', costCoverage: 'unavailable',
        });
        // Mirrors the serialized queryTeamCredentialUsage empty-population result:
        // arithmetic zero is known even though no observation supplies coverage.
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: {
                ...empty,
                totals: { ...empty.totals, eventCount: 0,
                    cost: serializeUsageCostBasis(aggregateUsageContributionCosts([], 'auto'), 'auto') },
                coverage: { ...empty.coverage, agentObservationCount: 0 },
                series: [], breakdown: [], limits: [],
            },
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.tokens');

        expect(screen.findAllByTestId('team-credential-usage.tokens')[0]?.props.value).toBe(0);
        expect(screen.findAllByTestId('team-credential-usage.cost')[0]?.props.value).toBe(0);
        const testIds = collectRenderedTestIds(screen.tree.toJSON());
        expect(testIds).toContain('team-credential-usage-filters.metric:tokens');
        expect(testIds).toContain('team-credential-usage-filters.metric:cost');
    });

    it('says direct use is missing from the totals when the audience receives material', async () => {
        const serverId = await addHome({ deliveryMode: 'both' });
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({
                directRecordedUseOnly: true,
                requestCountCoverage: 'brokered_only',
                tokenCoverage: 'partial',
                costCoverage: 'partial',
            }),
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.requests');

        // Happier records nothing that happens on a recipient's own machine, so
        // presenting these totals as complete would be a lie.
        expect(screen.getTextContent()).toContain('teams.credentials.usage.directIncomplete');
        expect(screen.getTextContent()).not.toContain('teams.credentials.usage.recordedByHappier');
    });

    it('keeps historical direct-use incompleteness visible after the resource becomes broker-only', async () => {
        const serverId = await addHome({ deliveryMode: 'brokered' });
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({ directRecordedUseOnly: true }),
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.tokens');

        expect(screen.getTextContent()).toContain('teams.credentials.usage.directIncomplete');
        expect(screen.getTextContent()).not.toContain('teams.credentials.usage.recordedByHappier');
    });

    it('asks the Home for the chosen dimension and renders the slices it named', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.requests');

        expect(screen.findAllHostsByTestId('team-credential-usage-breakdown:member')).toHaveLength(0);
        await screen.pressByTestIdAsync('team-credential-usage-breakdown-trigger');
        await waitForTestId(screen, 'team-credential-usage-breakdown:member');
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({
                breakdown: [
                    { key: 'account-maya', label: 'Maya Chen', requestCount: 7, tokens: 900 },
                    { key: 'account-unnamed', requestCount: 2, tokens: 100 },
                    { key: 'account-ada', requestCount: 3, tokens: 200 },
                ],
            }),
        });
        screen.pressByTestId('team-credential-usage-breakdown:member');

        await waitForTestId(screen, 'team-credential-usage-slice:account-maya');
        const last = harness.requestsFor(USAGE_QUERY_PATH).at(-1);
        expect((last?.input as { breakdown?: string } | undefined)?.breakdown).toBe('member');
        expect(screen.getTextContent()).toContain('Maya Chen');
        expect(screen.findAllByTestId('team-credential-usage-slice:account-unnamed')[0]?.props.title).toBe('accountDisplay.unnamed');
        expect(screen.findAllByTestId('team-credential-usage-slice:account-unnamed')[0]?.props.subtitle).toContain('accountDisplay.shortId');
        expect(screen.findAllByTestId('team-credential-usage-slice:account-ada')[0]?.props.title).toBe('accountDisplay.yours');
        expect(screen.findAllByTestId('team-credential-usage-slice:account-ada')[0]?.props.subtitle).not.toContain('accountDisplay.shortId');
        expect(screen.getTextContent()).not.toContain('account-unnamed');
        expect(screen.getTextContent()).not.toContain('account-ada');
        expect(screen.findAllHostsByTestId('team-credential-usage-breakdown:member')).toHaveLength(0);

        await screen.pressByTestIdAsync('team-credential-usage-breakdown-trigger');
        await waitForTestId(screen, 'team-credential-usage-breakdown:model');
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({ breakdown: [{ key: 'model-without-label', requestCount: 1, tokens: 100 }] }),
        });
        await screen.pressByTestIdAsync('team-credential-usage-breakdown:model');
        await waitForTestId(screen, 'team-credential-usage-slice:model-without-label');
        expect(screen.findAllByTestId('team-credential-usage-slice:model-without-label')[0]?.props.title).toBe('model-without-label');
    });

    it('opens the recipient-projected external-key label instead of rendering an opaque transport value', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });
        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.requests');

        await screen.pressByTestIdAsync('team-credential-usage-breakdown-trigger');
        await waitForTestId(screen, 'team-credential-usage-breakdown:external_api_key');
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({
                breakdown: [{
                    key: '550e8400-e29b-41d4-a716-446655440000',
                    privateLabel: { content: { t: 'plain', v: 'CI runner' }, recipientEnvelope: null },
                    requestCount: 3,
                    tokens: 200,
                }],
            }),
        });
        await screen.pressByTestIdAsync('team-credential-usage-breakdown:external_api_key');
        await waitForTestId(screen, 'team-credential-usage-slice:550e8400-e29b-41d4-a716-446655440000');
        expect(screen.findAllByTestId('team-credential-usage-slice:550e8400-e29b-41d4-a716-446655440000')[0]?.props.title)
            .toBe('CI runner');
    });

    it('finishes loading usage pages when the Home announces new usage', async () => {
        const { handleEphemeralSocketUpdate } = await import('@/sync/engine/socket/socket');
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.requests');

        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({
                breakdown: [{ key: 'account-maya', label: 'Maya Chen', requestCount: 7, tokens: 900 }],
                nextCursor: 'usage-page-2',
            }),
        });
        await screen.pressByTestIdAsync('team-credential-usage-breakdown-trigger');
        await waitForTestId(screen, 'team-credential-usage-breakdown:member');
        await screen.pressByTestIdAsync('team-credential-usage-breakdown:member');
        await waitForTestId(screen, 'team-credential-usage-load-more');

        let releaseSecondPage!: () => void;
        const secondPageGate = new Promise<void>((resolve) => { releaseSecondPage = resolve; });
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({
                breakdown: [{ key: 'account-lin', label: 'Lin Park', requestCount: 4, tokens: 600 }],
                nextCursor: null,
            }),
            respondAfter: secondPageGate,
        });
        screen.pressByTestId('team-credential-usage-load-more');

        await vi.waitFor(() => {
            expect(harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input).toMatchObject({
                cursor: 'usage-page-2',
            });
        });
        expect(screen.getTextContent()).toContain('Maya Chen');
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({ breakdown: [{ key: 'account-maya', label: 'Maya Chen', requestCount: 8, tokens: 1000 }],
                nextCursor: 'refreshed-page-2' }),
        });
        try {
            await act(async () => {
                await handleEphemeralSocketUpdate({
                    update: { type: 'team-credential-usage-changed', resourceId: 'resource-1' },
                    sourceServerId: serverId,
                    addActivityUpdate: () => {},
                    addMachineActivityUpdate: () => {},
                    getSessionEncryption: () => null,
                    getSession: () => undefined,
                    applyMessages: () => {},
                });
            });
        } finally {
            releaseSecondPage();
        }

        await waitForTestId(screen, 'team-credential-usage-slice:account-lin');
        expect(screen.getTextContent()).toContain('Maya Chen');
        expect((harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input as { cursor?: string }).cursor)
            .toBe('usage-page-2');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credential-usage-load-more');
    });

    it('keeps a partial page visible and retries its exact cursor after a failure', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.requests');
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({
                breakdown: [{ key: 'account-maya', label: 'Maya Chen', requestCount: 7, tokens: 900 }],
                nextCursor: 'usage-page-2',
            }),
        });
        await screen.pressByTestIdAsync('team-credential-usage-breakdown-trigger');
        await waitForTestId(screen, 'team-credential-usage-breakdown:member');
        await screen.pressByTestIdAsync('team-credential-usage-breakdown:member');
        await waitForTestId(screen, 'team-credential-usage-load-more');

        harness.answer(serverId, USAGE_QUERY_PATH, { status: 503, body: { error: 'unavailable' } });
        screen.pressByTestId('team-credential-usage-load-more');
        await waitForTestId(screen, 'team-credential-usage-load-more-retry');
        expect(screen.getTextContent()).toContain('Maya Chen');

        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({
                breakdown: [{ key: 'account-lin', label: 'Lin Park', requestCount: 4, tokens: 600 }],
                nextCursor: null,
            }),
        });
        screen.pressByTestId('team-credential-usage-load-more-retry');
        await waitForTestId(screen, 'team-credential-usage-slice:account-lin');
        expect((harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input as { cursor?: string }).cursor)
            .toBe('usage-page-2');
    });

    it('restarts a rejected usage cursor at the first page of the same breakdown', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });
        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.requests');

        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({
                breakdown: [{ key: 'account-maya', label: 'Maya Chen', requestCount: 7, tokens: 900 }],
                nextCursor: 'expired-page',
            }),
        });
        await screen.pressByTestIdAsync('team-credential-usage-breakdown-trigger');
        await waitForTestId(screen, 'team-credential-usage-breakdown:member');
        await screen.pressByTestIdAsync('team-credential-usage-breakdown:member');
        await waitForTestId(screen, 'team-credential-usage-load-more');

        harness.answer(serverId, USAGE_QUERY_PATH, { status: 400, body: { error: 'invalid_resource_input' } });
        await screen.pressByTestIdAsync('team-credential-usage-load-more');
        await waitForTestId(screen, 'team-credential-usage-refresh');
        expect(screen.getTextContent()).toContain('teams.errors.listCursorExpired');
        expect(screen.findByTestId('team-credential-usage-retry')).toBeNull();

        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({ breakdown: [{ key: 'account-lin', label: 'Lin Park', requestCount: 4, tokens: 600 }] }),
        });
        await screen.pressByTestIdAsync('team-credential-usage-refresh');
        await waitForTestId(screen, 'team-credential-usage-slice:account-lin');
        const fresh = harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input;
        expect(fresh).toMatchObject({ breakdown: 'member' });
        expect(fresh).not.toHaveProperty('cursor');
    });

    it('names a mixed resource’s request total as the brokered part it actually measured', async () => {
        const serverId = await addHome({ deliveryMode: 'both' });
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({
                directRecordedUseOnly: true,
                requestCountCoverage: 'brokered_only',
                tokenCoverage: 'partial',
                costCoverage: 'partial',
            }),
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.requests');

        // Requests come from broker admission, so a resource that also hands
        // out material has requests Happier never saw. Calling the total
        // "requests" would present a partial measurement as the whole.
        expect(screen.findAllByTestId('team-credential-usage.requests')[0]?.props.label)
            .toBe('teams.credentials.usage.recordedRequests');
    });

    it('omits the request metric entirely for a resource shared only as material', async () => {
        const serverId = await addHome({ deliveryMode: 'direct' });
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({ requestCount: 0, directRecordedUseOnly: true }),
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.tokens');

        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credential-usage.requests');
        expect(screen.getTextContent()).toContain('teams.credentials.usage.requestIncomplete');
    });

    it('shows request-only external admission without rendering absent token or cost observations as zero', async () => {
        const serverId = await addHome({ deliveryMode: 'brokered' });
        const requestOnly = usageResult({
            requestCount: 3,
            requestCountCoverage: 'complete',
            tokenCoverage: 'unavailable',
            costCoverage: 'unavailable',
            unobservedExternalRequestCount: 3,
        });
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: { ...requestOnly, totals: { ...requestOnly.totals,
                tokens: createEmptyUsageTokens(), cost: createEmptyUsageCost() } },
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.requests');

        expect(screen.findAllByTestId('team-credential-usage.requests')[0]?.props.value).toBe(3);
        expect(screen.findAllByTestId('team-credential-usage.tokens')[0]?.props.value).toBe('—');
        expect(screen.findAllByTestId('team-credential-usage.cost')[0]?.props.value).toBe('—');
        expect(screen.findAllByTestId('team-credential-usage.cost')[0]?.props.caption)
            .toBe('teams.credentials.usage.costUnavailable');
        expect(screen.getTextContent()).toContain('teams.credentials.usage.externalObservationsIncomplete');
    });

    it('reads recipient usage without treating the manager-only 404 as resource unavailability or exposing withheld dimensions', async () => {
        const serverId = await addRecipientHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-breakdown-trigger');
        expect(harness.requestsFor(CREDENTIAL_GET_PATH)).toHaveLength(1);
        expect(harness.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(0);
        expect(harness.requestsFor(ENTITLED_PATH).map(request => request.input)).toEqual([
            { teamId: 'team-1', resourceId: 'resource-1', limit: 50 },
        ]);
        expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(1);
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credential-usage-resource-error');
        expect(harness.requestsFor(GROUPS_LIST_PATH)).toHaveLength(0);
        expect(harness.requestsFor(MEMBERS_LIST_PATH)).toHaveLength(0);
        await screen.pressByTestIdAsync('team-credential-usage-breakdown-trigger');
        await waitForTestId(screen, 'team-credential-usage-breakdown:member');

        // The usage owner drops these two for an ordinary recipient, so an
        // offered control would answer with an empty list — which reads as
        // "nothing was used" rather than "not shown to you".
        const rendered = collectRenderedTestIds(screen.tree.toJSON());
        expect(rendered).not.toContain('team-credential-usage-breakdown:source_member');
        expect(rendered).not.toContain('team-credential-usage-breakdown:broker_machine');
        expect(rendered).toContain('team-credential-usage-breakdown:model');
        expect(screen.getTextContent()).toContain('teams.credentials.usage.breakdownRestricted');
        expect(screen.findAllByTestId('team-credential-usage-recipient-limit')[0]?.props.detail).toBe('0');
        expect(screen.getTextContent()).toContain('teams.credentials.limits.resetsUtc');
    });

    it('retains a retryable administration failure even when discovery includes the resource', async () => {
        const serverId = await addRecipientHome();
        harness.answer(serverId, CREDENTIAL_GET_PATH, { status: 503, body: { error: 'unavailable' } });
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-resource-retry');

        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credential-usage-resource-error');
    });

    it('retains the recipient usage refusal when discovery still includes the resource', async () => {
        const serverId = await addRecipientHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { status: 403, body: { error: 'forbidden' } });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-error');

        expect(screen.findAllByTestId('team-credential-usage-error').some(node => node.props.kind === 'denied')).toBe(true);
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credential-usage.tokens');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credential-usage-export');
    });

    it('offers every dimension to the viewer who administers the resource', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-breakdown-trigger');
        await screen.pressByTestIdAsync('team-credential-usage-breakdown-trigger');
        await waitForTestId(screen, 'team-credential-usage-breakdown:source_member');

        expect(collectRenderedTestIds(screen.tree.toJSON()))
            .toContain('team-credential-usage-breakdown:broker_machine');
        expect(screen.getTextContent()).not.toContain('teams.credentials.usage.breakdownRestricted');
    });

    it('reads the chosen metric in the chart and in its table alternative', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({
                series: [
                    { bucketStartMs: Date.UTC(2026, 8, 1), bucketEndMs: Date.UTC(2026, 8, 2), requestCount: 2, tokens: 120 },
                ],
            }),
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-series.chart');
        // The chart's exact-values table reads the same series and label the bars draw.
        expect(screen.findByType(StackedSeriesChart).props.label).toBe('usage.tokens');

        await screen.pressByTestIdAsync('team-credential-usage-filters.metric:cost');

        // The chart and its table must show the same measurement; a chart-only
        // metric is not reachable without sight.
        expect(screen.findByType(StackedSeriesChart).props.series[0]).toMatchObject({ id: 'cost' });
        expect(seriesPoint(screen, Date.UTC(2026, 8, 1))).toMatchObject({ y: 0 });
        expect(screen.findByType(StackedSeriesChart).props.label).toBe('usage.cost');
    });

    it('offers recorded requests in the chart and table only when that request metric is honest', async () => {
        const serverId = await addHome({ deliveryMode: 'brokered' });
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({
                series: [
                    { bucketStartMs: Date.UTC(2026, 8, 1), bucketEndMs: Date.UTC(2026, 8, 2), requestCount: 2, tokens: 120 },
                ],
            }),
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-series.chart');
        await screen.pressByTestIdAsync('team-credential-usage-filters.metric:requests');

        expect(screen.findByType(StackedSeriesChart).props.series[0]).toMatchObject({ id: 'requests' });
        expect(seriesPoint(screen, Date.UTC(2026, 8, 1))).toMatchObject({ y: 2 });
        expect(screen.findByType(StackedSeriesChart).props.label).not.toBe('usage.tokens');
    });

    it('refreshes through a current end time while preserving the previous snapshot', async () => {
        const now = vi.spyOn(Date, 'now');
        now.mockReturnValue(Date.UTC(2026, 8, 14, 10));
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult({ totalTokens: 4200 }) });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-refresh');
        const firstEndMs = (harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input as { endMs: number }).endMs;

        let releaseRefresh!: () => void;
        const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
        now.mockReturnValue(Date.UTC(2026, 8, 14, 11));
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({ totalTokens: 8400 }),
            respondAfter: refreshGate,
        });
        screen.pressByTestId('team-credential-usage-refresh');

        await vi.waitFor(() => {
            const latest = harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input as { endMs: number } | undefined;
            expect(latest?.endMs).toBeGreaterThan(firstEndMs);
        });
        expect(screen.getTextContent()).toContain('4,200');
        expect(screen.findAllByTestId('team-credential-usage-export')[0]?.props.disabled).toBe(true);
        releaseRefresh();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('8,400'));
        now.mockRestore();
    });

    it('rereads through a current end time when the Home says this resource recorded usage, coalescing wakes while a read is in flight', async () => {
        const { handleEphemeralSocketUpdate } = await import('@/sync/engine/socket/socket');
        const deliver = (update: unknown, sourceServerId: string) => handleEphemeralSocketUpdate({
            update,
            sourceServerId,
            addActivityUpdate: () => {},
            addMachineActivityUpdate: () => {},
            getSessionEncryption: () => null,
            getSession: () => undefined,
            applyMessages: () => {},
        });
        const now = vi.spyOn(Date, 'now');
        now.mockReturnValue(Date.UTC(2026, 8, 14, 10));
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult({ totalTokens: 4200 }) });

        const screen = await renderUsage(serverId);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('4,200'));
        const readsAfterMount = harness.requestsFor(USAGE_QUERY_PATH).length;
        const firstEndMs = (harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input as { endMs: number }).endMs;

        // Another resource, or the same resource id on another Home, is not this view.
        now.mockReturnValue(Date.UTC(2026, 8, 14, 11));
        await deliver({ type: 'team-credential-usage-changed', resourceId: 'resource-2' }, serverId);
        await deliver({ type: 'team-credential-usage-changed', resourceId: 'resource-1' }, 'another-home');
        expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(readsAfterMount);

        let releaseRead!: () => void;
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({ totalTokens: 8400 }),
            respondAfter: new Promise<void>((resolve) => { releaseRead = resolve; }),
        });
        await deliver({ type: 'team-credential-usage-changed', resourceId: 'resource-1' }, serverId);
        await vi.waitFor(() => expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(readsAfterMount + 1));
        expect((harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input as { endMs: number }).endMs)
            .toBeGreaterThan(firstEndMs);
        expect(screen.getTextContent()).toContain('4,200');

        // Two more writes land while that read is in flight: one trailing read covers both.
        now.mockReturnValue(Date.UTC(2026, 8, 14, 12));
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult({ totalTokens: 9000 }) });
        await deliver({ type: 'team-credential-usage-changed', resourceId: 'resource-1' }, serverId);
        await deliver({ type: 'team-credential-usage-changed', resourceId: 'resource-1' }, serverId);
        expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(readsAfterMount + 1);
        releaseRead();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('9,000'));
        expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(readsAfterMount + 2);
        now.mockRestore();
    });

    it('withholds the previous breakdown while a selected dimension fails and recovers', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });
        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.requests');
        await screen.pressByTestIdAsync('team-credential-usage-breakdown-trigger');
        await waitForTestId(screen, 'team-credential-usage-breakdown:model');
        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({ breakdown: [{ key: 'model-before-retry', requestCount: 1, tokens: 100 }] }),
        });
        await screen.pressByTestIdAsync('team-credential-usage-breakdown:model');
        await waitForTestId(screen, 'team-credential-usage-slice:model-before-retry');

        await screen.pressByTestIdAsync('team-credential-usage-breakdown-trigger');
        await waitForTestId(screen, 'team-credential-usage-breakdown:member');
        const failure = createDeferred<void>();
        harness.answer(serverId, USAGE_QUERY_PATH, { status: 503, body: { error: 'unavailable' }, respondAfter: failure.promise });
        screen.pressByTestId('team-credential-usage-breakdown:member');
        await vi.waitFor(() => {
            expect(harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input).toMatchObject({ breakdown: 'member' });
        });
        expect.soft(screen.findByTestId('team-credential-usage-slice:model-before-retry')).toBeNull();

        failure.resolve();
        await waitForTestId(screen, 'team-credential-usage-retry');
        expect.soft(screen.findByTestId('team-credential-usage-slice:model-before-retry')).toBeNull();
        expect(screen.findByTestId('team-credential-usage-breakdown-empty')).toBeNull();

        harness.answer(serverId, USAGE_QUERY_PATH, {
            body: usageResult({ breakdown: [{ key: 'account-maya', label: 'Maya Chen', requestCount: 7, tokens: 900 }] }),
        });
        await screen.pressByTestIdAsync('team-credential-usage-retry');
        await waitForTestId(screen, 'team-credential-usage-slice:account-maya');
    });

    it('withholds the chart and export until the selected period has answered', async () => {
        const serverId = await addHome();
        const day = Date.UTC(2026, 8, 14);
        vi.spyOn(Date, 'now').mockReturnValue(day + 12 * 3_600_000);
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult({ totalTokens: 4200, series: [
            { bucketStartMs: day, bucketEndMs: day + 86_400_000, requestCount: 2, tokens: 4200 },
        ] }) });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-export');
        expect(seriesPoint(screen, day)?.y).toBe(4200);
        expect(screen.findAllByTestId('team-credential-usage-export')[0]?.props.disabled).toBeFalsy();

        const failure = createDeferred<void>();
        harness.answer(serverId, USAGE_QUERY_PATH, { status: 503, body: { error: 'unavailable' }, respondAfter: failure.promise });
        screen.pressByTestId('team-credential-usage-filters.period:today');
        await vi.waitFor(() => {
            expect(harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input).toMatchObject({ granularity: 'hour' });
        });
        expect.soft(screen.findAllByType(StackedSeriesChart)).toHaveLength(0);
        failure.resolve();
        await waitForTestId(screen, 'team-credential-usage-retry');

        expect.soft(screen.findAllByType(StackedSeriesChart)).toHaveLength(0);
        expect(screen.findAllByTestId('team-credential-usage-export')[0]?.props.disabled).toBe(true);
        const failureText = screen.getTextContent();
        expect(failureText).toMatch(/teams\.unavailable\.retry[\s\S]*usage\.last30Days[\s\S]*4,200/);

        const hour = day + 3_600_000;
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult({ totalTokens: 180, series: [
            { bucketStartMs: hour, bucketEndMs: hour + 3_600_000, requestCount: 1, tokens: 180 },
        ] }) });
        await screen.pressByTestIdAsync('team-credential-usage-retry');
        await waitForTestId(screen, 'team-credential-usage-series.chart');
        expect(seriesPoint(screen, hour)?.y).toBe(180);
    });

    it('asks the Home for the canonical period the reader selected', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage.requests');

        screen.pressByTestId('team-credential-usage-filters.period:today');
        await vi.waitFor(() => {
            expect(harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input).toMatchObject({ granularity: 'hour' });
        });
    });

    it('offers the visible period as a file once the Home has answered', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-export');

        expect(screen.findAllByTestId('team-credential-usage-export')[0]?.props.disabled).toBeFalsy();
    });

    it('reauthorizes the shown usage query through export before delivering the CSV', async () => {
        const serverId = await addHome();
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });
        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-export');
        const shownQuery = harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input;
        const reads = harness.requestsFor(USAGE_QUERY_PATH).length;
        const click = vi.fn();
        // Browser document is the export boundary; loading feedback also mounts styles in it.
        vi.stubGlobal('document', {
            createElement: () => ({ click, remove: vi.fn(), style: {} }),
            getElementById: () => null,
            head: { appendChild: vi.fn() },
            body: { appendChild: vi.fn() },
        });
        vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test-usage-export');
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        screen.pressByTestId('team-credential-usage-export');
        await vi.waitFor(() => expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(reads + 1));
        expect(harness.requestsFor(USAGE_QUERY_PATH).at(-1)?.input).toEqual(shownQuery);
        await vi.waitFor(() => expect(click).toHaveBeenCalled());

        harness.answer(serverId, USAGE_QUERY_PATH, { status: 403, body: { error: 'not_found_or_not_visible' } });
        click.mockClear();
        screen.pressByTestId('team-credential-usage-export');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.credentials.usage.exportFailed'));
        expect(click).not.toHaveBeenCalled();
    });

    it('opens no usage read at all when this Home has shared credentials turned off', async () => {
        const serverId = await harness.addHome({
            name: 'Home B',
            serverUrl: 'https://home-b.example',
            accountId: 'account-ada',
            teamsEnabled: true,
            credentialResourcesEnabled: false,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-unavailable');

        expect(harness.requestsFor(USAGE_QUERY_PATH)).toHaveLength(0);
    });

    it('settles an initial resource-list failure and retries without pretending it is still loading', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIAL_GET_PATH, { status: 503, body: { error: 'unavailable' } });
        harness.answer(serverId, USAGE_QUERY_PATH, { body: usageResult() });

        const screen = await renderUsage(serverId);
        await waitForTestId(screen, 'team-credential-usage-resource-retry');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credential-usage-loading');

        harness.answer(serverId, CREDENTIAL_GET_PATH, {
            body: teamCredentialResourceFixture({ allMembersAllowedRoutes: ['brokered'] }),
        });
        screen.pressByTestId('team-credential-usage-resource-retry');

        await waitForTestId(screen, 'team-credential-usage.requests');
    });
});
