import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderSettingsView as renderBaseSettingsView, standardCleanup } from '@/dev/testkit';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storageStore';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import {
    installSessionSettingsEntryModuleMocks,
    resetSessionSettingsEntryState,
    sessionSettingsEntryState,
} from './sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

installSessionSettingsEntryModuleMocks();
installDisconnectedServerSocketBoundary();
let account: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | undefined;

async function renderSettingsView(element: React.ReactElement) {
    const features = createRootLayoutFeaturesResponse({ features: {
        sessions: { enabled: true, usageLimitRecovery: { enabled: true } },
    } });
    account = await createSecretSettingsTestHarness({
        settings: settingsParse(sessionSettingsEntryState.settingsState), features, sharedEnabled: false,
    });
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } =
        await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const { useSettingActionWriter } = await import('@/components/settings/catalog/useSettingActionWriter');
    const { credentials, scope: { serverId } } = account;
    let isCurrent: (() => boolean) | undefined;

    function Ready() {
        isCurrent = useSettingActionWriter().isCurrent;
        return null;
    }

    function AccountSettingsBoundary({ children }: React.PropsWithChildren) {
        const state = useServerCredentialAccountScopeBinding(serverId);
        return <InjectedAuthProvider credentials={credentials}>
            <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={state}>
                <Ready />
                {children}
            </ServerCredentialAccountScopeBindingProvider>
        </InjectedAuthProvider>;
    }

    const screen = await renderBaseSettingsView(element, { wrapper: AccountSettingsBoundary });
    await vi.waitFor(() => expect(isCurrent?.()).toBe(true));
    return screen;
}

afterEach(async () => {
    await standardCleanup();
    await account?.dispose();
    account = undefined;
    resetSessionSettingsEntryState();
});

type SettingsScreen = Awaited<ReturnType<typeof renderSettingsView>>;

/** The real resume-prompt row exposes its segmented control as the right element. */
function resumePromptChoice(screen: SettingsScreen) {
    const row = screen.findAllByType(Item).find(node => node.props?.testID === 'settings-session-usage-limit-recovery-resume-prompt');
    if (!row) throw new Error('Missing the resume prompt choice');
    return row;
}

describe('Session settings (prompt personalization)', () => {
    it('round-trips the Account compaction switch while preserving title and response preferences', async () => {
        sessionSettingsEntryState.settingsState.codingPromptBehaviorV1 = {
            v: 1, sessionTitleUpdates: 'ongoing', responseOptions: 'disabled',
        };
        const { default: SessionSettingsScreen } = await import('@/app/(app)/settings/session');
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));
        const compaction = () => screen.findAllByType(Item).find(node => node.props.testID === 'settings-session-compaction-nudge');
        expect(compaction()).toBeTruthy();
        expect(compaction()!.props.rightElement.props.value).toBe(false);
        await act(async () => {
            compaction()!.props.rightElement.props.onValueChange(true);
            await vi.waitFor(() => expect(storage.getState().settings.codingPromptBehaviorV1).toEqual({
                v: 1, sessionTitleUpdates: 'ongoing', responseOptions: 'disabled', sessionCompactionNudge: true,
                planStepsGuidance: true, workingWithHelpersGuidance: true, visualSuggestions: true, sessionStatusGuidance: true, decisionRequests: true,
            }));
        });
        await act(async () => {
            compaction()!.props.onPress();
            await vi.waitFor(() => expect(storage.getState().settings.codingPromptBehaviorV1).toMatchObject({
                sessionTitleUpdates: 'ongoing', responseOptions: 'disabled', sessionCompactionNudge: false,
            }));
        });
    });

    it.each([
        ['planStepsGuidance', 'settings-session-plan-steps-guidance'],
        ['workingWithHelpersGuidance', 'settings-session-working-with-helpers'],
        ['visualSuggestions', 'settings-session-visual-suggestions'],
        ['sessionStatusGuidance', 'settings-session-status-guidance'],
        ['decisionRequests', 'settings-session-decision-requests'],
    ] as const)('renders the %s switch on by default and writes the Account setting', async (key, testID) => {
        sessionSettingsEntryState.settingsState.codingPromptBehaviorV1 = {
            v: 1, sessionTitleUpdates: 'ongoing', responseOptions: 'disabled',
        };
        const { default: SessionSettingsScreen } = await import('@/app/(app)/settings/session');
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));
        const row = () => screen.findAllByType(Item).find(node => node.props.testID === testID);
        expect(row()).toBeTruthy();
        expect(row()!.props.rightElement.props.value).toBe(true);
        await act(async () => {
            row()!.props.rightElement.props.onValueChange(false);
            await vi.waitFor(() => expect(storage.getState().settings.codingPromptBehaviorV1).toMatchObject({
                sessionTitleUpdates: 'ongoing', responseOptions: 'disabled', [key]: false,
            }));
        });
        expect(row()!.props.rightElement.props.value).toBe(false);
        await act(async () => {
            row()!.props.onPress();
            await vi.waitFor(() => expect(storage.getState().settings.codingPromptBehaviorV1).toMatchObject({ [key]: true }));
        });
    });

    it('renders prompt personalization controls on the root session settings screen', async () => {
        sessionSettingsEntryState.settingsState.codingPromptBehaviorV1 = {
            v: 1,
            sessionTitleUpdates: 'ongoing',
            responseOptions: 'agent',
        };
        sessionSettingsEntryState.settingsState.usageLimitRecoverySettingsV1 = {
            v: 1,
            mode: 'ask',
        };

        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        const groupTitles = screen.findAllByType(ItemGroup).map((group) => group.props.title);
        expect(groupTitles).toContain('settingsSession.rootGroups.agentPersonalization.title');
        expect(screen.findRowByTitle('settingsSession.promptPersonalization.askAgentToRenameSessionsTitle')).toBeNull();
        expect(screen.findRowByTitle('settingsSession.promptPersonalization.askAgentToSuggestReplyOptionsTitle')).toBeTruthy();
    });

    it('selects the custom resume prompt mode while preserving the saved custom text', async () => {
        sessionSettingsEntryState.settingsState.usageLimitRecoverySettingsV1 = {
            v: 1,
            mode: 'auto_wait',
            promptMode: 'standard',
            resumePromptMode: 'standard',
            customResumePrompt: 'Pick the task back up.',
        };

        const mod = await import('@/app/(app)/settings/session/provider-limits');
        const ProviderLimitsSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(ProviderLimitsSettingsScreen));

        const resumePrompt = resumePromptChoice(screen);
        expect(resumePrompt.props.title).toBe('settingsSession.usageLimitRecovery.resumePromptTitle');
        expect(resumePrompt.props.rightElement.props.activeTabId).toBe('standard');
        expect(resumePrompt.props.rightElement.props.tabs.map((tab: any) => tab.id)).toEqual(['standard', 'custom', 'off']);

        await act(async () => {
            resumePrompt.props.rightElement.props.onSelectTab('custom');
        });

        await vi.waitFor(() => expect(storage.getState().settings.usageLimitRecoverySettingsV1).toEqual({
            v: 1,
            mode: 'auto_wait',
            promptMode: 'standard',
            resumePromptMode: 'custom',
            customResumePrompt: 'Pick the task back up.',
        }));
    });

    it('shows the inline custom prompt input when custom mode is selected and commits trimmed text', async () => {
        sessionSettingsEntryState.settingsState.usageLimitRecoverySettingsV1 = {
            v: 1,
            mode: 'auto_wait',
            promptMode: 'standard',
            resumePromptMode: 'custom',
        };

        const mod = await import('@/app/(app)/settings/session/provider-limits');
        const ProviderLimitsSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(ProviderLimitsSettingsScreen));

        const inputRow = screen.findRowByTitle('settingsSession.usageLimitRecovery.customResumePromptTitle');
        expect(inputRow).toBeTruthy();
        const input = () => screen.findByTestId('settings-session-usageLimitRecovery-customResumePrompt-input')!;
        expect(input().props.placeholder).toBe('settingsSession.usageLimitRecovery.customResumePromptPlaceholder');
        expect(input().props.maxLength).toBeUndefined();

        await act(async () => { input().props.onChangeText('  Resume exactly where you stopped.  '); });
        // The draft is local state; commit happens on blur/submit.
        await act(async () => { input().props.onBlur(); });

        await vi.waitFor(() => expect(storage.getState().settings.usageLimitRecoverySettingsV1).toEqual({
            v: 1,
            mode: 'auto_wait',
            promptMode: 'standard',
            resumePromptMode: 'custom',
            customResumePrompt: 'Resume exactly where you stopped.',
        }));
    });

    it('hides the inline custom prompt input when custom mode is not selected', async () => {
        sessionSettingsEntryState.settingsState.usageLimitRecoverySettingsV1 = {
            v: 1,
            mode: 'auto_wait',
            promptMode: 'standard',
            resumePromptMode: 'standard',
        };

        const mod = await import('@/app/(app)/settings/session/provider-limits');
        const ProviderLimitsSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(ProviderLimitsSettingsScreen));

        expect(screen.findRowByTitle('settingsSession.usageLimitRecovery.customResumePromptTitle')).toBeFalsy();
    });
});
