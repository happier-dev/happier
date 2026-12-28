import * as React from 'react';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutomationDefinitionListItemSchema, AutomationV3RunListItemSchema } from '@happier-dev/protocol/automations/automationApiV3';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAutomationDefinitionSummary } from '@/sync/domains/automations/automationDefinitionProjection';
import type { AutomationDefinition, AutomationDefinitionRun } from '@/sync/domains/automations/automationTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { resetWorkflowLibraryReadsForTests } from '@/components/workflows/library/workflowLibraryReads';
import { t } from '@/text';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The Automations server, behind the sync orchestrator (the network boundary): what a refresh returns,
 * and each Automation's first Run page. Both land in the real store, as the real transport does.
 */
const server = vi.hoisted(() => ({
    automations: [] as unknown[],
    runsByAutomationId: {} as Record<string, unknown[]>,
    fail: false,
    pending: null as null | Promise<void>,
    refreshes: 0,
    forcedRefreshes: 0,
    runReads: [] as number[],
    pushed: [] as unknown[],
    featureState: 'enabled' as 'enabled' | 'disabled',
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: (route: unknown) => { server.pushed.push(route); } } }).module;
});
// The server's feature answer for Automations on this Home.
vi.mock('@/hooks/server/useFeatureDecision', () => ({
    useFeatureDecision: () => ({ state: server.featureState }),
}));
// The store boundary: a real zustand store running the real Automation and Run domains (the same
// harness the domain tests use), without the whole app store graph.
vi.mock('@/sync/domains/state/storageStore', async () => {
    const { create } = await import('zustand');
    const { createAutomationsDomain } = await import('@/sync/store/domains/automations');
    const { createWorkflowRunsDomain } = await import('@/sync/store/domains/workflowRuns');
    const { scopeStorageSubscriptions } = await import('@/sync/domains/state/scopedStorage');
    type DomainArgs = Parameters<typeof createAutomationsDomain>[0];
    type ScopedStoreApi = Parameters<typeof scopeStorageSubscriptions>[0];
    // The app store's own key-scoped hook (selector, scope, equality) over this store's state.
    const store = scopeStorageSubscriptions(create<Record<string, unknown>>()((set, get) => {
        const args = { set, get } as unknown as DomainArgs;
        return {
            isDataReady: true,
            // Row metrics read the reader's list density straight from the store's local settings.
            localSettings: { uiItemDensity: 'cozy' },
            ...createWorkflowRunsDomain(args as never),
            ...createAutomationsDomain(args),
        };
    }) as unknown as ScopedStoreApi);
    return { storage: store, getStorage: () => store, useStorage: store };
});
let lifetime: ServerAccountScopeLifetime;
let accountNumber = 0;
vi.mock('@/sync/domains/state/storage', async () => {
    const ReactModule = await import('react');
    const { storage: store } = await import('@/sync/domains/state/storageStore');
    const { resolveWorkflowRunRows } = await import('@/sync/store/domains/workflowRuns');
    const { useShallow } = await import('zustand/react/shallow');
    const { createStorageModuleStub, createUseLocalSettingMock } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        useLocalSetting: createUseLocalSettingMock({ values: { uiItemDensity: 'cozy' } }),
        storage: store,
        useActiveServerAccountScopeLifetime: () => lifetime,
        useWorkflowRunRows: (ids: readonly string[], scope: ServerAccountScopeLifetime['scope']) =>
            store(useShallow(state => resolveWorkflowRunRows(state.workflowRunsById, ids, scope))),
        useAutomations: () => {
            const byId = (store as unknown as (selector: (state: { automations: Record<string, AutomationDefinition> }) => unknown) => Record<string, AutomationDefinition>)(
                (state) => state.automations,
            );
            return ReactModule.useMemo(() => Object.values(byId), [byId]);
        },
    });
});
vi.mock('@/sync/sync', async () => {
    const { storage: store } = await import('@/sync/domains/state/storageStore');
    const ensureAutomationsRead = async (options?: { forceRefresh?: boolean }) => {
        if (options?.forceRefresh) server.forcedRefreshes += 1;
        server.refreshes += 1;
        if (server.pending) await server.pending;
        if (server.fail) {
            store.getState().setAutomationDefinitionRead({ lifetime, result: { kind: 'unavailable', reason: { code: 'offline' } } });
            throw new Error('offline');
        }
        store.getState().applyAutomations(server.automations as AutomationDefinition[], null);
        store.getState().setAutomationDefinitionRead({ lifetime, result: { kind: 'available' } });
    };
    return {
        sync: {
            // The orchestrator's not-yet-read path; its read-once reuse is covered by the Sync composed test.
            ensureAutomationsRead,
            readLatestAutomationRuns: async (_lifetime: ServerAccountScopeLifetime, limit: number) => {
                server.runReads.push(limit);
                if (server.fail) throw new Error('offline');
                const runs = (Object.values(server.runsByAutomationId).flat() as AutomationDefinitionRun[])
                    .sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id));
                return { runs: runs.slice(0, limit), nextCursor: runs.length > limit ? 'next' : null };
            },
        },
    };
});

// Load the section's page graph outside a test deadline; each test still mounts the real section.
const { AutomationsLatestRunsSection } = await import('./AutomationsLatestRunsSection');

function automation(id: string, name: string, lastRunAt: number | null): AutomationDefinition {
    return createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
        id,
        name,
        description: null,
        enabled: true,
        triggers: [],
        targetType: 'newSession',
        existingSessionId: null,
        templateVersion: 1,
        lastRunAt,
        createdAt: 1,
        updatedAt: 1,
        assignments: [],
    }));
}

function run(id: string, automationId: string, at: number, state: AutomationDefinitionRun['state']): AutomationDefinitionRun {
    return AutomationV3RunListItemSchema.parse({
        id,
        automationId,
        revision: 1,
        triggerId: null,
        triggerRetired: false,
        state,
        cause: { kind: 'manual', invokedAt: at },
        dueAt: at,
        claimedAt: null,
        startedAt: null,
        finishedAt: null,
        claimedByMachineId: null,
        leaseExpiresAt: null,
        attempt: 0,
        errorCode: null,
        producedSessionId: null,
        executionDispatchState: null,
        executionAttempt: 0,
        replyHandoffState: 'none',
        replyHandoffAttempt: 0,
        replyHandoffDueAt: null,
        createdAt: at,
        updatedAt: at,
    });
}

function serveTwoAutomations() {
    server.automations = [automation('triage', 'Morning triage', 2_000), automation('deps', 'Nightly deps', 1_000)];
    server.runsByAutomationId = {
        triage: [run('t2', 'triage', 2_000, 'succeeded'), run('t1', 'triage', 500, 'succeeded')],
        deps: [run('d1', 'deps', 1_000, 'failed')],
    };
}

beforeEach(() => {
    lifetime = {
        scope: { serverId: 'widget-home', accountId: String(++accountNumber) },
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    };
});
function resetSectionStoreAndReaders() {
    resetWorkflowLibraryReadsForTests();
    act(() => {
        storage.getState().applyAutomations([], null);
        storage.setState({ workflowRunsById: {}, workflowRunListWindows: {} });
    });
}

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
    resetSectionStoreAndReaders();
    server.automations = [];
    server.runsByAutomationId = {};
    server.fail = false;
    server.pending = null;
    server.refreshes = 0;
    server.runReads = [];
    server.pushed = [];
    server.featureState = 'enabled';
});

async function renderSection() {
    const screen = await renderScreen(<AutomationsLatestRunsSection menu="menu:here" />);
    await flushHookEffects({ cycles: 4 });
    return screen;
}

describe('Automations · Latest runs on Home', () => {
    it('honors Plain through the exported Home section while retaining its runs', async () => {
        serveTwoAutomations();
        const screen = await renderScreen(<AutomationsLatestRunsSection frameStyle="plain" />);
        await flushHookEffects({ cycles: 4 });
        const surface = screen.tree.root.findAll(node => node.props.testID === 'home-automations' && 'materialRole' in node.props)[0];
        expect(surface).toBeTruthy();
        expect(surface?.props.materialRole).toBeUndefined();
        expect(screen.findByTestId('home-automations.run.t2')).toBeTruthy();
    });
    it('draws a done Run quietly in the ink, a failed one (glyph and line) in rose, one to look at in attention amber', async () => {
        const { LatestRunsBody } = await import('./AutomationsLatestRunsSection');
        const { projectLatestAutomationRuns } = await import('./latestAutomationRuns');
        const { lightTheme } = await import('@/theme');
        const glyphOf = async (state: AutomationDefinitionRun['state'], glyph: string) => {
            const rows = projectLatestAutomationRuns({
                automations: [{ id: 'triage', name: 'Morning triage', targetType: 'newSession' }],
                runs: [run(state, 'triage', 1_000, state)],
                count: 1,
            });
            const screen = await renderScreen(
                <LatestRunsBody rows={rows} historyComplete onOpen={() => {}} />,
            );
            const icon = screen.tree.root.findAll((node) => node.props.name === glyph)[0];
            const item = screen.tree.root.findAll((node) => node.props.testID === `home-automations.run.${state}` && 'subtitle' in node.props)[0];
            return { color: icon?.props.color as string | undefined, subtitleStyle: item?.props.subtitleStyle as { color?: string } | undefined };
        };

        const done = await glyphOf('succeeded', 'check-circle');
        expect(done.color).toBe(lightTheme.colors.text.secondary);
        expect(done.subtitleStyle).toBeUndefined();
        const failed = await glyphOf('failed', 'x-circle');
        expect(failed.color).toBe(lightTheme.colors.state.danger.foreground);
        expect(failed.subtitleStyle?.color).toBe(lightTheme.colors.state.danger.textForeground);
        expect((await glyphOf('outcome_uncertain', 'warning-circle')).color).toBe(lightTheme.colors.state.attention.foreground);
    });

    it('keeps the Small Run summary and ribbon in the default row of three Home cards', async () => {
        const { LatestRunsBody } = await import('./AutomationsLatestRunsSection');
        const { projectLatestAutomationRuns } = await import('./latestAutomationRuns');
        const { WidgetSummary } = await import('@/components/widgets/frame/WidgetSummary');
        const { TickRibbon } = await import('@happier-dev/plugin-ui/presentation');
        const { WidgetPresentationProvider } = await import('@happier-dev/plugin-ui');
        const { resolveHomeHubCardPresentation } = await import('@/components/hub/HomeHubSectionList');
        const now = Date.now();
        const timed = (id: string, state: AutomationDefinitionRun['state'], startedAt: number, ms: number) =>
            ({ ...run(id, 'triage', startedAt, state), startedAt, finishedAt: startedAt + ms });
        const rows = projectLatestAutomationRuns({
            automations: [{ id: 'triage', name: 'Morning triage', targetType: 'newSession' }],
            runs: [timed('a', 'succeeded', now - 60_000, 720_000), timed('b', 'failed', now - 120_000, 60_000)],
            count: 4,
        });
        const draw = (size: 'small' | 'medium', inRowOfThree: boolean) => renderScreen(
            <WidgetPresentationProvider value={resolveHomeHubCardPresentation(size, { ownsRow: false, inRowOfThree, leads: false })}>
                <LatestRunsBody rows={rows} historyComplete onOpen={() => {}} />
            </WidgetPresentationProvider>,
        );
        const small = await draw('small', true);
        const summary = small.findAllByType(WidgetSummary)[0]?.props;
        expect(summary?.figure).toBe(t('homeWidgets.latestRunsSummaryOf', { succeeded: 1, total: 2 }));
        expect(summary?.unit).toBe(t('homeWidgets.latestRunsWentWell', { period: 'today', total: 2 }));
        const { formatElapsedDuration } = await import('@/components/machines/durationWords');
        expect(summary?.sentence).toBe(t('homeWidgets.latestRunsLongest', { duration: formatElapsedDuration(720_000) }));
        expect(small.findAllByType(TickRibbon)[0]?.props.ticks).toHaveLength(2);
        expect(small.findByTestId('home-automations.run.a')).toBeNull();
        await small.unmount();
        // The list keeps four Runs; the count speaks for every Run the card has read.
        const many = Array.from({ length: 6 }, (_, index) => timed(`m${index}`, 'succeeded', now - (index + 1) * 60_000, 60_000));
        const counted = await renderScreen(
            <WidgetPresentationProvider value={resolveHomeHubCardPresentation('small', { ownsRow: false, inRowOfThree: true, leads: false })}>
                <LatestRunsBody rows={rows} countedRows={projectLatestAutomationRuns({ automations: [], runs: many, count: many.length })} historyComplete onOpen={() => {}} />
            </WidgetPresentationProvider>);
        expect(counted.findAllByType(WidgetSummary)[0]?.props.figure).toBe(t('homeWidgets.latestRunsSummaryOf', { succeeded: 6, total: 6 }));
        await counted.unmount();
        const medium = await draw('medium', false);
        expect(medium.findAllByType(WidgetSummary)).toHaveLength(0);
        expect(medium.findByTestId('home-automations.run.a')).toBeTruthy();
        await medium.unmount();
    });
    it('keeps run times short and relative, in the rows\' meta column rather than inside the state line', async () => {
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now);
        server.automations = [automation('triage', 'Morning triage', now - 12 * 60_000)];
        server.runsByAutomationId = { triage: [run('recent', 'triage', now - 12 * 60_000, 'succeeded')] };
        const screen = await renderSection();
        // The compact age is localized (5bb16238b9a); the text testkit renders its key.
        const age = t('time.compactAge.minutes', { count: 12 });
        expect(screen.getTextContent()).toContain(age);
        const item = screen.tree.root.findAll((node) => node.props.testID === 'home-automations.run.recent' && 'subtitle' in node.props)[0];
        expect(item?.props.detail).toBe(age);
        expect(String(item?.props.subtitle)).not.toContain(age);
    });
    it('shows the newest Runs across Automations, with when they were read and a way to Automations', async () => {
        serveTwoAutomations();
        const screen = await renderSection();

        const text = screen.getTextContent();
        expect(text.indexOf('Morning triage')).toBeLessThan(text.indexOf('Nightly deps'));
        expect(screen.findByTestId('home-automations.run.t2')).toBeTruthy();
        expect(screen.findByTestId('home-automations.run.d1')).toBeTruthy();
        expect(screen.findByTestId('home-automations.run.t1')).toBeTruthy();
        expect(screen.findByTestId('home-automations.asOf')).toBeTruthy();
        expect(server.runReads).toEqual([4]);

        screen.pressByTestId('home-automations.open');
        expect(server.pushed).toEqual(['/automations']);
        screen.pressByTestId('home-automations.run.d1');
        const destination = new URL(String(server.pushed.at(-1)), 'https://happier.test');
        expect(destination.pathname).toBe('/workflows/runs/d1');
        expect(Object.fromEntries(destination.searchParams)).toMatchObject({
            target: 'occurrence',
            automationId: 'deps',
        });
    });

    it('includes the newest occurrence even when its Automation has no started Run', async () => {
        serveTwoAutomations();
        const older = ['third', 'fourth'].map((id, index) => automation(id, id, 5_000 + index));
        server.automations = [...server.automations, ...older, automation('skipped', 'Skipped Automation', null)];
        for (const [index, item] of older.entries()) {
            server.runsByAutomationId[item.id] = [run(item.id, item.id, 100 + index, 'succeeded')];
        }
        server.runsByAutomationId.skipped = [run('newest', 'skipped', 4_000, 'skipped')];
        const screen = await renderSection();

        expect(screen.findByTestId('home-automations.run.newest')).toBeTruthy();
        expect(screen.findByTestId('home-automations.run.t2')).toBeTruthy();
        expect(screen.findByTestId('home-automations.run.d1')).toBeTruthy();
        expect(screen.findByTestId('home-automations.run.t1')).toBeTruthy();
        expect(screen.findByTestId('home-automations.run.fourth')).toBeFalsy();
    });

    it('opens managed history directly in the canonical Workflow Run', async () => {
        server.automations = [automation('triage', 'Morning triage', 2_000)];
        server.runsByAutomationId = { triage: [AutomationV3RunListItemSchema.parse({
            ...run('managed-run', 'triage', 2_000, 'succeeded'), workflowRunState: 'succeeded',
        })] };
        const screen = await renderSection();
        screen.pressByTestId('home-automations.run.managed-run');
        expect(server.pushed).toEqual(['/workflows/runs/managed-run?target=occurrence&automationId=triage']);
    });

    it('reserves its rows until the first read answers, then says what will appear when nothing has run', async () => {
        let release: () => void = () => {};
        server.pending = new Promise<void>((resolve) => { release = resolve; });
        server.automations = [automation('fresh', 'Weekly notes', null)];
        const screen = await renderSection();
        expect(screen.findByTestId('home-automations.loading')).toBeTruthy();

        await act(async () => { release(); });
        await flushHookEffects({ cycles: 4 });
        expect(screen.findByTestId('home-automations.loading')).toBeNull();
        expect(screen.findByTestId('home-automations.empty')).toBeTruthy();
    });

    // P03-ANDROID-FIX-2: Home hides through Activity, so every return re-presents this widget and refreshes it.
    // With no workflow yet, each return put the answered card back into its loading rows until the refresh answered.
    it('keeps its answered empty card while a return to Home refreshes it', async () => {
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const home = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active={presented} presentationActive={presented}>
            <AutomationsLatestRunsSection menu="menu:here" />
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(home(true));
        await flushHookEffects({ cycles: 4 });
        expect(screen.findByTestId('home-automations.empty')).toBeTruthy();
        await screen.update(home(false));
        server.pending = new Promise<void>(() => {});
        await screen.update(home(true));
        await flushHookEffects({ cycles: 4 });
        expect(screen.findByTestId('home-automations.loading')).toBeNull();
        expect(screen.findByTestId('home-automations.empty')).toBeTruthy();
    });

    it('with no workflows yet, hands the frame its scene and one way to a new workflow', async () => {
        server.automations = [];
        const screen = await renderSection();

        const state = screen.tree.root.findAll((node) => node.props.testID === 'home-automations.empty' && 'kind' in node.props)[0];
        expect(state?.props.scene).toBe('noAutomations');
        // The frame step sizes it: the body names no size.
        expect(state?.props.size).toBeUndefined();
        // One action on the card: the footer's Open does not compete with it.
        expect(screen.findByTestId('home-automations.open')).toBeNull();
        screen.pressByTestId('home-automations.empty-action');
        expect(server.pushed).toEqual(['/workflows/new']);
    });

    it('with workflows that have not run yet, keeps the way to them instead of offering a new one', async () => {
        server.automations = [automation('fresh', 'Weekly notes', null)];
        const screen = await renderSection();

        expect(screen.findByTestId('home-automations.empty')).toBeTruthy();
        expect(screen.findByTestId('home-automations.empty-action')).toBeNull();
        screen.pressByTestId('home-automations.open');
        expect(server.pushed).toEqual(['/automations']);
    });

    it('answers from Automations this device already knows while its refresh is still out', async () => {
        server.pending = new Promise<void>(() => {});
        act(() => {
            storage.getState().applyAutomations([automation('known', 'Weekly notes', null)], null);
        });
        const screen = await renderSection();
        // Nothing has run: that is known now, so no skeleton stands in for it.
        expect(screen.findByTestId('home-automations.loading')).toBeNull();
        expect(screen.findByTestId('home-automations.empty')).toBeTruthy();
    });

    it('draws today\'s next scheduled run after Now, and none that is off, past or on another day', async () => {
        const { resolveNextRunToday } = await import('./latestAutomationRuns');
        const now = new Date(2026, 11, 23, 11, 0).getTime();
        const hour = 3_600_000;
        const schedule = (id: string, nextRunAt: number | null, options: { on?: boolean; triggerOn?: boolean } = {}) => ({
            enabled: options.on ?? true, triggers: [{ kind: 'schedule' as const, id, enabled: options.triggerOn ?? true, nextRunAt }],
        });
        expect(resolveNextRunToday([schedule('a', now + 9 * hour), schedule('b', now + 4 * hour)], now)).toBe(now + 4 * hour);
        expect(resolveNextRunToday([schedule('off', now + hour, { on: false }), schedule('paused', now + hour, { triggerOn: false }),
            schedule('past', now - hour), schedule('none', null), schedule('tomorrow', now + 20 * hour), { enabled: true, triggers: [{ kind: 'pluginEvent' as const }] }], now)).toBeNull();

        const { LatestRunsBody } = await import('./AutomationsLatestRunsSection');
        const { projectLatestAutomationRuns } = await import('./latestAutomationRuns');
        const { resolveHomeHubCardPresentation } = await import('@/components/hub/HomeHubSectionList');
        const { TickRibbon } = await import('@happier-dev/plugin-ui/presentation');
        const { WidgetPresentationProvider } = await import('@happier-dev/plugin-ui');
        const at = Date.now();
        const rows = projectLatestAutomationRuns({ automations: [], count: 4,
            runs: [{ ...run('a', 'triage', at - 60_000, 'succeeded'), startedAt: at - 60_000, finishedAt: at - 30_000 }] });
        const ribbon = async (nextRunAt: number | null) => {
            const screen = await renderScreen(
                <WidgetPresentationProvider value={resolveHomeHubCardPresentation('small', { ownsRow: false, inRowOfThree: true, leads: false })}>
                    <LatestRunsBody rows={rows} nextRunAt={nextRunAt} historyComplete onOpen={() => {}} />
                </WidgetPresentationProvider>);
            const props = screen.findAllByType(TickRibbon)[0]!.props;
            await screen.unmount();
            return props;
        };
        const next = await ribbon(at + hour);
        expect(next.domain.end).toBe(at + hour);
        expect(next.ticks.at(-1)).toMatchObject({ at: at + hour, outlined: true });
        expect(next.guides).toMatchObject([{ label: t('homeWidgets.latestRunsNow') }]);
        const without = await ribbon(null);
        expect(without.endLabel).toBe(t('homeWidgets.latestRunsNow'));
        expect(without.ticks).toHaveLength(1);
    });

    it('presented in Home\'s row of smalls, holds the same body room as a small widget there, empty or not (owner 24(2))', async () => {
        const { getWidgetSizeFootprintV1 } = await import('@happier-dev/protocol/widgets');
        const { readHomeHubCardSizeV1 } = await import('@happier-dev/protocol/home');
        const { resolveHomeHubCardPresentation } = await import('@/components/hub/HomeHubSectionList');
        const { WidgetFrame } = await import('@/components/widgets/frame/WidgetFrame');
        const placement = { ownsRow: false, inRowOfThree: true, leads: false };
        // The built-in card's declared size, through the same placement rule a Small widget beside it goes through.
        const declared = readHomeHubCardSizeV1({ kind: 'builtin', id: 'automations', hidden: false, hideable: true });
        expect(declared).toBe('small');
        const presentation = resolveHomeHubCardPresentation(declared!, placement);
        // One row, one footprint: a built-in card and a Small widget there both take the row's regular height.
        expect(presentation.footprint).toEqual(resolveHomeHubCardPresentation('small', placement, { sizes: ['small', 'medium'], defaultSize: 'small' }).footprint);
        expect(presentation.footprint).toEqual(getWidgetSizeFootprintV1('home', 'medium'));
        const room = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) => {
            const style = StyleSheet.flatten(screen.findByTestId(`${id}.viewport`)?.props.style);
            return style?.height ?? style?.minHeight ?? null;
        };
        const widget = await renderScreen(<WidgetFrame testID="small-widget" frameStyle="card" placement="home" fill title="Local services"
            widgetPresentation={presentation} body={{ kind: 'empty', title: 'Nothing running', reason: 'Local services show here.' }} />);
        await flushHookEffects({ cycles: 2 });
        const widgetRoom = room(widget, 'small-widget');
        // A Home card hugs what it shows (owner 2026-11-18): no reserved footprint for either card.
        expect(widgetRoom).toBeNull();
        await standardCleanup();
        resetSectionStoreAndReaders();
        // No workflows yet: the scene and its action follow the same rule as the Small beside it.
        server.automations = [];
        const empty = await renderScreen(<AutomationsLatestRunsSection widgetPresentation={presentation} />);
        await flushHookEffects({ cycles: 4 });
        expect(empty.findByTestId('home-automations.empty')).toBeTruthy();
        expect(room(empty, 'home-automations')).toBe(widgetRoom);
        await standardCleanup();
        resetSectionStoreAndReaders();
        serveTwoAutomations();
        const withRuns = await renderScreen(<AutomationsLatestRunsSection widgetPresentation={presentation} />);
        await flushHookEffects({ cycles: 4 });
        expect(withRuns.findByTestId('home-automations.summary')).toBeTruthy();
        expect(room(withRuns, 'home-automations')).toBe(widgetRoom);
    });

    it('reserves room for the Runs it has, not for rows that will never come', async () => {
        const reservedHeight = (screen: Awaited<ReturnType<typeof renderSection>>, rowTestId: string) => {
            for (let node = screen.findByTestId(rowTestId)?.parent ?? null; node; node = node.parent) {
                const minHeight = StyleSheet.flatten(node.props?.style)?.minHeight;
                if (typeof minHeight === 'number') return minHeight;
            }
            return null;
        };
        server.automations = [automation('deps', 'Nightly deps', 1_000)];
        server.runsByAutomationId = { deps: [run('d1', 'deps', 1_000, 'failed')] };
        const oneRun = reservedHeight(await renderSection(), 'home-automations.run.d1');
        await standardCleanup();
        resetSectionStoreAndReaders();

        serveTwoAutomations();
        const threeRuns = reservedHeight(await renderSection(), 'home-automations.run.t2');
        expect(oneRun).not.toBeNull();
        expect(threeRuns).toBe(oneRun! * 3);
    });

    it('shows a settled definition failure and recovery while its background retry is still pending', async () => {
        server.pending = new Promise<void>(() => {});
        const screen = await renderSection();
        expect(screen.findByTestId('home-automations.error-action')).toBeNull();

        await act(async () => storage.getState().setAutomationDefinitionRead({
            lifetime, result: { kind: 'unavailable', reason: { code: 'offline' } },
        }));
        expect(screen.findByTestId('home-automations.error-action')).not.toBeNull();

        await act(async () => storage.getState().setAutomationDefinitionRead({ lifetime, result: { kind: 'available' } }));
        expect(screen.findByTestId('home-automations.error-action')).toBeNull();
        expect(screen.findByTestId('home-automations.empty')).not.toBeNull();
    });

    it('offers Try again when the first read fails, and recovers in place', async () => {
        server.fail = true;
        const screen = await renderSection();
        expect(screen.findByTestId('home-automations.error')).toBeTruthy();

        server.fail = false;
        serveTwoAutomations();
        screen.pressByTestId('home-automations.error-action');
        await flushHookEffects({ cycles: 6 });
        expect(screen.findByTestId('home-automations.error')).toBeNull();
        expect(screen.findByTestId('home-automations.run.t2')).toBeTruthy();
    });

    it('keeps the last-known Runs when its refresh fails, with the reason and Retry in place of Open', async () => {
        serveTwoAutomations();
        const screen = await renderSection();
        server.fail = true;
        await act(async () => {
            publishHomeAccountChange(lifetime.scope.serverId, ['automation:triage'], { changeKinds: ['automation'] });
        });
        await flushHookEffects({ cycles: 4 });

        expect(screen.findByTestId('home-automations.loading')).toBeNull();
        expect(screen.findByTestId('home-automations.run.t2')).toBeTruthy();
        expect(screen.findByTestId('home-automations.stale')).toBeTruthy();
        expect(screen.findByTestId('home-automations.open')).toBeNull();

        server.fail = false;
        screen.pressByTestId('home-automations.stale-action');
        await flushHookEffects({ cycles: 6 });
        expect(screen.findByTestId('home-automations.stale')).toBeNull();
        expect(screen.findByTestId('home-automations.open')).toBeTruthy();
    });

    it('is absent where this Home has Automations turned off', async () => {
        server.featureState = 'disabled';
        serveTwoAutomations();
        const screen = await renderSection();
        expect(screen.findByTestId('home-automations')).toBeNull();
        expect(server.refreshes).toBe(0);
    });

    it('does not permanently force refreshAutomations on subsequent Home returns after one Retry (W2-15)', async () => {
        server.forcedRefreshes = 0;
        server.fail = true;
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const screen = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <AutomationsLatestRunsSection />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        await flushHookEffects({ cycles: 4 });
        expect(server.forcedRefreshes).toBe(0);

        server.fail = false;
        serveTwoAutomations();
        screen.pressByTestId('home-automations.error-action');
        await flushHookEffects({ cycles: 6 });
        expect(server.forcedRefreshes).toBe(1);

        // Hide and re-present Home: should call ensureAutomationsRead, NOT refreshAutomations again.
        await screen.update(
            <PluginSurfaceFocusEligibilityProvider active={false}>
                <AutomationsLatestRunsSection />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        await flushHookEffects({ cycles: 2 });
        await screen.update(
            <PluginSurfaceFocusEligibilityProvider active>
                <AutomationsLatestRunsSection />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        await flushHookEffects({ cycles: 4 });
        expect(server.forcedRefreshes).toBe(1);
    });
});
