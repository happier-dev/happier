import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { HAPPIER_REPLAY_MIN_SEED_CHARS } from '@happier-dev/protocol/sessions/replay-seed-budget';
import { renderScreen as renderBaseScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { settingsParse } from '@/sync/domains/settings/settings';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createAccountTokenForTests, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';
import { SESSION_RESUME_SETTINGS } from '@/components/settings/session/sessionResumeSettings';
import {
    installSessionSettingsEntryModuleMocks,
    resetSessionSettingsEntryState,
    sessionSettingsEntryState,
} from './sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installSessionSettingsEntryModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            useWindowDimensions: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }),
        });
    },
});
installDisconnectedServerSocketBoundary(socket => configureConnectedServerSocketBoundary(socket));
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } =
    await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
const { LlmTaskRunnerPicker } = await import('@/components/settings/llmTasks/LlmTaskRunnerPicker');
await import('@/app/(app)/settings/session/resume');
await import('@/sync/ops/actions/defaultActionExecutor');
let account: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | undefined;

async function renderScreen(element: React.ReactElement, home?: Pick<NonNullable<Parameters<typeof createSecretSettingsTestHarness>[0]>, 'serverUrl' | 'serverIdentityId' | 'handleRequest'>) {
    account = await createSecretSettingsTestHarness({ ...home, token: createAccountTokenForTests('account-a', { currentAccount: true }), settings: settingsParse({
        ...sessionSettingsEntryState.settingsState,
        experiments: true,
        featureToggles: { 'execution.runs': executionRunsEnabledState.enabled },
    }), sharedEnabled: false });
    const credentials = account.credentials;
    const serverId = account.scope.serverId;
    let binding: ReturnType<typeof useServerCredentialAccountScopeBinding>['binding'] = null;
    let canWriteSeedBudget: () => boolean;
    function SeedBudgetReadiness() {
        const writer = useSettingActionWriter();
        canWriteSeedBudget = () => writer.isCurrent(SESSION_RESUME_SETTINGS.settings.maxSeedChars);
        return null;
    }
    function wrapper({ children }: React.PropsWithChildren) {
        const state = useServerCredentialAccountScopeBinding(serverId);
        binding = state.binding;
        return (
            <InjectedAuthProvider credentials={credentials}>
                <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={state}>
                    <SeedBudgetReadiness />
                    {children}
                </ServerCredentialAccountScopeBindingProvider>
            </InjectedAuthProvider>
        );
    }
    const screen = await renderBaseScreen(element, { wrapper });
    await vi.waitFor(() => {
        expect(binding?.isCurrent()).toBe(true);
        expect(storage.getState().profileScope).toMatchObject({ serverId, accountId: account?.scope.accountId });
        expect(canWriteSeedBudget?.()).toBe(true);
    });
    return screen;
}

const executionRunsEnabledState = { enabled: true };

vi.mock('@/agents/hooks/useEnabledAgentIds', () => ({
    useEnabledAgentIds: () => ['claude'],
}));

vi.mock('@/components/sessions/new/hooks/screenModel/useNewSessionPreflightModelsState', () => ({
    useNewSessionPreflightModelsState: () => ({
        modelOptions: [],
        probe: { phase: 'idle', refresh: vi.fn() },
    }),
}));

beforeEach(() => {
    resetSessionSettingsEntryState();
    executionRunsEnabledState.enabled = true;
    sessionSettingsEntryState.settingsState.sessionReplayEnabled = true;
    sessionSettingsEntryState.settingsState.sessionReplayStrategy = 'summary_plus_recent';
    sessionSettingsEntryState.settingsState.sessionReplayRecentMessagesCount = 100;
    sessionSettingsEntryState.settingsState.sessionReplayMaxSeedChars = 50_000;
    sessionSettingsEntryState.settingsState.sessionReplaySummaryRunnerV1 = null;
});

afterEach(async () => {
    await standardCleanup();
    await account?.dispose();
    account = undefined;
    executionRunsEnabledState.enabled = true;
    resetSessionSettingsEntryState();
});

const MAX_SEED_CHARS_FIELD_TEST_ID = 'settings-session-replay-maxSeedChars-input';

type ScreenLike = Pick<Awaited<ReturnType<typeof renderBaseScreen>>, 'findByTestId'>;

function maxSeedCharsField(screen: ScreenLike) {
    const field = screen.findByTestId(MAX_SEED_CHARS_FIELD_TEST_ID);
    if (!field) throw new Error('Missing the max seed chars field');
    return field.props;
}

describe('Session resume settings (Replay summary runner controls)', () => {
    it('renders summary runner inputs when replay is enabled, strategy is summary_plus_recent, and execution runs are enabled', async () => {
        executionRunsEnabledState.enabled = true;
        sessionSettingsEntryState.settingsState.sessionReplayEnabled = true;
        sessionSettingsEntryState.settingsState.sessionReplayStrategy = 'summary_plus_recent';

        const mod = await import('@/app/(app)/settings/session/resume');
        const SessionResumeSettingsScreen = mod.default;

        const screen = await renderScreen(React.createElement(SessionResumeSettingsScreen));
        // The page also carries the Side questions runner; this test reads the Replay summary runner only.
        const summaryRunnerPickers = screen.findAllByType(LlmTaskRunnerPicker)
            .filter(picker => picker.props.task === 'session_replay_summary');

        expect(summaryRunnerPickers).toHaveLength(1);
        expect(summaryRunnerPickers[0]?.props).toMatchObject({ task: 'session_replay_summary', value: null });
    });

    it('does not render summary runner inputs when execution runs are disabled', async () => {
        executionRunsEnabledState.enabled = false;
        sessionSettingsEntryState.settingsState.sessionReplayEnabled = true;
        sessionSettingsEntryState.settingsState.sessionReplayStrategy = 'summary_plus_recent';

        const mod = await import('@/app/(app)/settings/session/resume');
        const SessionResumeSettingsScreen = mod.default;

        const screen = await renderScreen(React.createElement(SessionResumeSettingsScreen));
        const summaryRunnerPickers = screen.findAllByType(LlmTaskRunnerPicker);

        expect(summaryRunnerPickers).toHaveLength(0);
    });

    it.each([
        { typed: String(HAPPIER_REPLAY_MIN_SEED_CHARS), stored: HAPPIER_REPLAY_MIN_SEED_CHARS },
        { typed: String(HAPPIER_REPLAY_MIN_SEED_CHARS + 500), stored: HAPPIER_REPLAY_MIN_SEED_CHARS + 500 },
        { typed: '524288', stored: 524288 },
    ])('retains the selected structurally complete seed budget $typed', async ({ typed, stored }) => {
        sessionSettingsEntryState.settingsState.sessionReplayEnabled = true;

        const mod = await import('@/app/(app)/settings/session/resume');
        const screen = await renderScreen(React.createElement(mod.default));
        const fixture = account!;

        await act(async () => {
            maxSeedCharsField(screen).onChangeText(typed);
        });
        expect(maxSeedCharsField(screen).value).toBe(typed);
        await act(async () => {
            maxSeedCharsField(screen).onBlur();
        });

        await waitForHomeGovernance(() => {
            expect(fixture.settingsWrites.length).toBe(1);
            expect(fixture.persistedSettings.sessionReplayMaxSeedChars).toBe(stored);
            expect(storage.getState().settings.sessionReplayMaxSeedChars).toBe(stored);
        });
    });

    // Integer draft filtering and the mobile numeric keyboard remain the
    // shared field owner's contract; empty/non-number drafts return to saved.
    it.each([String(HAPPIER_REPLAY_MIN_SEED_CHARS - 1), '0', 'NaN', 'Infinity', 'invalid'])(
        'leaves the saved budget unchanged for invalid draft %s', async (typed) => {
            const mod = await import('@/app/(app)/settings/session/resume');
            const screen = await renderScreen(React.createElement(mod.default));
            await act(async () => { maxSeedCharsField(screen).onChangeText(typed); });
            await act(async () => { maxSeedCharsField(screen).onBlur(); });
            expect(storage.getState().settings.sessionReplayMaxSeedChars).toBe(50_000);
            expect(account?.persistedSettings.sessionReplayMaxSeedChars).toBe(50_000);
            expect(maxSeedCharsField(screen).value).toBe('50000');
        },
    );

    it('names the field programmatically and connects its description', async () => {
        sessionSettingsEntryState.settingsState.sessionReplayEnabled = true;

        const mod = await import('@/app/(app)/settings/session/resume');
        const screen = await renderScreen(React.createElement(mod.default));

        const row = screen.findAllByType(FieldValueItem).find(field => field.props.fieldTestID === MAX_SEED_CHARS_FIELD_TEST_ID);
        expect(row?.props.title).toBe('settingsSessionPages.resume.maxSeedCharsTitle');
        expect(maxSeedCharsField(screen).accessibilityLabel).toBe('settingsSessionPages.resume.maxSeedCharsTitle');
        expect(maxSeedCharsField(screen).accessibilityHint).toBe(row?.props.subtitle);
    });
});

// "Summary + recent" without a chosen runner, or with execution runs off,
// silently receives recent-only. The screen has to say so.
describe('Session resume settings (summary strategy discloses its requirement)', () => {
    async function renderResume(home?: Parameters<typeof renderScreen>[1]) {
        const mod = await import('@/app/(app)/settings/session/resume');
        return renderScreen(React.createElement(mod.default), home);
    }

    // Unset means no summary: the screen asks for a runner (Auto or a model).
    it('discloses the unmet summary-model requirement when no runner is chosen', async () => {
        executionRunsEnabledState.enabled = true;
        sessionSettingsEntryState.settingsState.sessionReplayEnabled = true;
        sessionSettingsEntryState.settingsState.sessionReplayStrategy = 'summary_plus_recent';
        sessionSettingsEntryState.settingsState.sessionReplaySummaryRunnerV1 = null;

        const screen = await renderResume();

        expect(screen.findByTestId('settings-session-replay-summaryRunner-requirement')).toBeTruthy();
        expect(screen.getTextContent()).toContain('settingsSession.replayResume.summaryRunner.requiresModelNotice');
        expect(screen.findAllByType(LlmTaskRunnerPicker).find(picker => picker.props.task === 'session_replay_summary')?.props)
            .toMatchObject({ value: null, unsetMeansAuto: false });
    });

    it('uses the reachable desktop for both runner controls when the recent laptop is offline', async () => {
        onTestFinished(await installRealActionExecutorModuleLoader());
        sessionSettingsEntryState.settingsState.sessionReplayEnabled = true;
        sessionSettingsEntryState.settingsState.sessionReplayStrategy = 'summary_plus_recent';
        sessionSettingsEntryState.settingsState.sessionReplaySummaryRunnerV1 = { v: 1, mode: 'auto' };
        const serverUrl = 'https://resume-runner.example.test';
        const serverIdentityId = 'srv_resume_runner';
        const laptop = createAnsweredMachineFixture({ id: 'recent-laptop', active: false, activeAt: 1 });
        const desktop = createAnsweredMachineFixture({ id: 'online-desktop', active: true, activeAt: Date.now() });
        const runnerRequests: unknown[] = [];
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId: 'account-a',
            machineId: desktop.id, actionId: 'agents.models.list', tokenEpoch: 0,
            execute(input) {
                runnerRequests.push(input);
                return { items: [], llmTaskRunner: { ok: false, errorCode: 'LLM_TASK_RUNNER_UNAVAILABLE', reason: 'no_ready_agent' } };
            } });
        const transport: string[] = [];
        const screen = await renderResume({ serverUrl, serverIdentityId,
            async handleRequest(path, init) {
                const url = new URL(path, serverUrl);
                const response = await boundary.handle(url, init);
                if (url.pathname.startsWith('/v1/actions/agents.models.list') || url.pathname.startsWith('/v1/machines')) {
                    transport.push(`${url.pathname} ${response?.status ?? 'unhandled'}`);
                }
                return response;
            } });
        const { serverId } = account!.scope;
        await act(async () => {
            storage.getState().applyMachines([laptop, desktop], true,
                { sourceServerId: serverId, sourceAccountId: account!.scope.accountId });
            storage.getState().applyAuthoringMemory({ recentMachinePaths: [{ machineId: laptop.id, path: '/recent' }] });
        });

        const pickers = screen.findAllByType(LlmTaskRunnerPicker);
        expect(pickers.find(picker => picker.props.task === 'session_replay_summary')?.props)
            .toMatchObject({ machineId: desktop.id, serverId, value: { mode: 'auto' } });
        expect(pickers.find(picker => picker.props.task === 'side_question')?.props)
            .toMatchObject({ machineId: desktop.id, serverId });
        await waitForHomeGovernance(() => expect(runnerRequests, transport.join(', ')).toContainEqual(expect.objectContaining({
            purpose: 'llm_task_runner', task: 'session_replay_summary', machineId: desktop.id,
            choice: expect.objectContaining({ mode: 'auto' }),
        })));
    });

    it('counts an explicit Auto choice as a configured summary runner', async () => {
        executionRunsEnabledState.enabled = true;
        sessionSettingsEntryState.settingsState.sessionReplayEnabled = true;
        sessionSettingsEntryState.settingsState.sessionReplayStrategy = 'summary_plus_recent';
        sessionSettingsEntryState.settingsState.sessionReplaySummaryRunnerV1 = { v: 1, mode: 'auto' };

        const screen = await renderResume();

        expect(screen.findByTestId('settings-session-replay-summaryRunner-requirement')).toBeNull();
    });

    it('stops disclosing once a summary model is configured', async () => {
        executionRunsEnabledState.enabled = true;
        sessionSettingsEntryState.settingsState.sessionReplayEnabled = true;
        sessionSettingsEntryState.settingsState.sessionReplayStrategy = 'summary_plus_recent';
        sessionSettingsEntryState.settingsState.sessionReplaySummaryRunnerV1 = { v: 1, modelSelection: {
            agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'default',
        } };

        const screen = await renderResume();

        expect(screen.findByTestId('settings-session-replay-summaryRunner-requirement')).toBeNull();
    });

    // Execution runs off is the worse case: the picker is not even rendered, so
    // without this the screen offers a strategy with no way to make it work.
    it('discloses that the strategy cannot run at all when execution runs are off', async () => {
        executionRunsEnabledState.enabled = false;
        sessionSettingsEntryState.settingsState.sessionReplayEnabled = true;
        sessionSettingsEntryState.settingsState.sessionReplayStrategy = 'summary_plus_recent';

        const screen = await renderResume();

        expect(screen.findByTestId('settings-session-replay-summaryRunner-requirement')).toBeTruthy();
        expect(screen.getTextContent()).toContain('settingsSession.replayResume.summaryRunner.requiresExecutionRunsNotice');
        expect(screen.getTextContent()).not.toContain('settingsSession.replayResume.summaryRunner.requiresModelNotice');
    });

    it('says nothing about a summary model under the recent-messages strategy', async () => {
        executionRunsEnabledState.enabled = true;
        sessionSettingsEntryState.settingsState.sessionReplayEnabled = true;
        sessionSettingsEntryState.settingsState.sessionReplayStrategy = 'recent_messages';

        const screen = await renderResume();

        expect(screen.findByTestId('settings-session-replay-summaryRunner-requirement')).toBeNull();
    });
});
