import '@/unistyles';
import '@/agents/backendCatalog/agentCatalogProjection';
// The browser build leaves dynamic chunks out; the story's commands load this one.
import '@/sync/ops/actions/defaultActionExecutor';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { UnistylesRuntime } from 'react-native-unistyles';
import type { UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { UsageRecapComposed } from '@happier-dev/protocol/usage/usageRecap';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { registerCurrentUiContextActionPort } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { CurrentUiContextProvider, useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createCurrentUiContextVoiceToolPort } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import { RecapStorySurface } from '@/components/settings/usage/widgets/recap/RecapStorySurface';
import { Modal } from '@/modal/ModalManager';
import { ModalProvider } from '@/modal/ModalProvider';
import { buildUsageAnalyticsViewModel } from '@/sync/api/account/usageAnalytics';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createWorkflowActionHttpTransport } from '../fixtures/workflowActionHttpTransport';
import { WorkspaceBrowserPresentation } from './WorkspaceBrowserPresentation';

const DAY_MS = 86_400_000;
const END_MS = Date.UTC(2026, 11, 13);
const START_MS = END_MS - 90 * DAY_MS;

const tokensOf = (total: number) => ({ input: total * 0.7, output: total * 0.28, reasoning: 0, cacheRead: total * 0.02, cacheWrite: 0, total });
const breakdown = (key: string, label: string, total: number, eventCount: number) => ({ key, label, eventCount, tokens: tokensOf(total),
    cost: { reportedUsd: total / 3e5, estimatedUsd: 0, currency: 'USD' } });

/** A 90-day Account with four measured Agents and two rest days in the last two weeks. */
const calendarDays = Array.from({ length: 62 }, (_, index) => ({ index, weight: 4 + (index * 7) % 13 }))
    .filter(day => day.index !== 50 && day.index !== 57)
    .map(day => ({ date: new Date(END_MS - (62 - day.index) * DAY_MS).toISOString().slice(0, 10), eventCount: day.weight }));

const response: UsageAnalyticsQueryResponse = {
    v: 1,
    totals: { eventCount: 620, tokens: tokensOf(6_300_000), cost: { reportedUsd: 21.4, estimatedUsd: 0, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' } },
    series: [],
    breakdowns: {
        agent: [breakdown('claude', 'Claude', 2_600_000, 260), breakdown('codex', 'Codex', 1_900_000, 190)],
        model: [breakdown('gpt-5.4', 'gpt-5.4', 2_394_000, 190), breakdown('claude-sonnet-4-5', 'claude-sonnet-4-5', 2_100_000, 260)],
        backendMode: [breakdown('codex', 'Codex', 1_900_000, 190)],
    },
    insights: {
        activeDays: 60, longestStreakDays: 50, sessionsUsed: 48, messagesUsed: 900, modelsTried: 4,
        favoriteModel: { key: 'gpt-5.4', label: 'gpt-5.4' }, favoriteModelChangeCount: 18,
        busiestMonth: { key: '2026-11', label: 'Nov 2026' }, busiestDay: { key: '2026-12-01', label: 'Tue' }, busiestHour: { key: '14', label: '2 PM' },
    },
    activity: { calendarDays, weekdayHourBuckets: [{ weekday: 2, hour: 14, eventCount: 64 }, { weekday: 4, hour: 10, eventCount: 47 }, { weekday: 1, hour: 16, eventCount: 31 }] },
    leaders: {
        agents: [{ key: 'claude', label: 'Claude', eventCount: 260 }], models: [{ key: 'gpt-5.4', label: 'gpt-5.4', eventCount: 190 }],
        sessions: [], projects: [], workspaces: [], engines: [{ key: 'codex', label: 'Codex', eventCount: 190 }],
    },
    messageStats: { sessionCount: 48, messageCount: 900 },
    costPresentation: { mode: 'auto', effectiveUsd: 21.4, currency: 'USD', source: 'provider_reported' },
};

const recap: UsageRecapComposed = {
    kind: 'composed', v: 1, style: 'daybreak', format: 'story', selectedFields: ['agentMix', 'work', 'night', 'parallel', 'coach'], unavailableFields: [],
    period: { startMs: START_MS, endMs: END_MS, timeZoneOffsetMinutes: 0 }, asOfMs: END_MS,
    coverage: { accounting: null, sourceCoverage: [], sourceStatuses: [], pending: false },
    facts: {
        agentMix: [{ agentId: 'claude', tokens: 2_600_000, events: 260 }, { agentId: 'codex', tokens: 1_900_000, events: 190 },
            { agentId: 'muse', tokens: 1_100_000, events: 110 }, { agentId: 'opencode', tokens: 700_000, events: 60 }],
        work: { linkedOutcomes: 24, allocatedContributions: 24, unallocatedContributions: 0 },
        night: { startHour: 22, endHour: 6, observedBusyMs: null, recordedActivityCount: 34 },
        parallel: { sumAgentMs: 7_200_000, unionElapsedMs: 3_600_000, maximumConcurrency: 6 },
        coach: { findings: [{ detectorId: 'long-context', evidenceCount: 3 }, { detectorId: 'idle-cache', evidenceCount: 1 }] },
    },
};

const CREDENTIALS = { token: 'header.eyJzdWIiOiJhY2NvdW50LWEifQ==.signature' };

/** The app shell's command port: every control in the story runs through it. */
function ActionPort() {
    const reader = useOptionalCurrentUiContextReader();
    React.useEffect(() => reader ? registerCurrentUiContextActionPort((surface, hostAction) => createCurrentUiContextVoiceToolPort({ reader,
        invocationSurface: surface, hostAction, readProjection: () => null, readNavigationBinding: () => null })) : undefined, [reader]);
    return null;
}

/** The Recap story as the widget opens it: the real Modal host, surface and commands over a fixed 90-day Account. */
export async function mountUsageRecapStory(input: Readonly<{ theme: 'light' | 'dark'; metric?: 'tokens' | 'cost' }>) {
    // The story's commands run through the Action executor, which needs a signed-in Home.
    const transport = createWorkflowActionHttpTransport({ accountId: () => 'account-a',
        fixtureResponse: async actionId => { throw new Error(`The story reads no ${actionId}`); } });
    setRuntimeFetch(transport.fetch);
    const home = await upsertAndActivateServer({ serverUrl: location.origin, name: 'Recap fixture' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    await TokenStorage.setCredentialsForServerUrl(location.origin, { serverId: home.id }, CREDENTIALS);
    storage.setState({ profileScope: { serverId: home.id, accountId: 'account-a' } });
    UnistylesRuntime.setAdaptiveThemes(false);
    UnistylesRuntime.setTheme(input.theme);
    const filters = { period: '90days', metric: input.metric ?? 'tokens', focus: null, costMode: 'auto' } as const;
    const query = normalizeUsageQuery({ period: { startMs: START_MS, endMs: END_MS }, timeZoneOffsetMinutes: 0 });
    const viewModel = buildUsageAnalyticsViewModel(response, filters, 0);
    let dismissals = 0;
    let modalId: string | null = null;
    const close = () => { dismissals += 1; if (modalId) Modal.hide(modalId); modalId = null; };
    // The provider registers the modal host in its own effect, after its children's.
    function Host() {
        const bridge = useCurrentUiContextCommandBridge();
        React.useEffect(() => {
            const timer = setTimeout(() => {
                modalId = Modal.show({ component: RecapStorySurface, phonePresentation: 'sheet', commandBridge: bridge, onRequestClose: close,
                    props: { viewModel, filters, query, cacheSavings: viewModel.cacheSavings, recap, onDismiss: close, onShare: () => {} } });
            });
            return () => clearTimeout(timer);
        }, []);
        return null;
    }
    createRoot(document.getElementById('root')!).render(
        <WorkspaceBrowserPresentation>
            <InjectedAuthProvider credentials={CREDENTIALS}>
                <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: innerWidth, height: innerHeight }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
                    <MainAppTabStateProvider><AppPaneProvider>
                        {/* The app's order: the commands read which modal is in front. */}
                        <ModalProvider><CurrentUiContextProvider>
                            <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                                <ActionPort /><Host />
                            </PluginSurfaceFocusEligibilityProvider>
                        </CurrentUiContextProvider></ModalProvider>
                    </AppPaneProvider></MainAppTabStateProvider>
                </SafeAreaProvider>
            </InjectedAuthProvider>
        </WorkspaceBrowserPresentation>,
    );
    return { readDismissals: () => dismissals };
}

Object.assign(globalThis, { mountUsageRecapStory });
