import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { loadPendingAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { storage } from '@/sync/domains/state/storage';
import { renderHook, renderSettingsView, standardCleanup } from '@/dev/testkit';
import { createAccountSettingsHttpBoundary } from '@/dev/testkit/harness/actionHomesHttpHarness';
import type { HomeDomainAnswer } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const account = createProviderSettingsAccountHarness();
const serverUrl = 'https://provider-settings-account.test';
const settingsPath = '/v2/account/settings';
await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
const { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } =
    await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { useSessionListViewOptionWriter } = await import('@/components/sessions/shell/useSessionListViewOptionWriter');
const { SubAgentSettingsView } = await import('../subAgent/SubAgentSettingsView');
const { CoordinationSettingsView } = await import('../coordination/CoordinationSettingsView');
const { Switch } = await import('@/components/ui/forms/Switch');
const { resetAccountSettingsRawSnapshotsForTests } = await import('@/sync/engine/settings/accountSettingsRawSnapshot');

afterEach(async () => {
    standardCleanup();
    await account.reset();
    // Each test's Account starts at version 1 again, and an older version never replaces a newer one.
    resetAccountSettingsRawSnapshotsForTests();
});

async function renderView(view: React.ReactElement) {
    const serverId = account.serverId;
    const owner = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
    await vi.waitFor(() => expect(owner.getCurrent().binding).not.toBeNull());
    return renderSettingsView(view, { wrapper: ({ children }) => (
        <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={owner.getCurrent()}>
            {children}
        </ServerCredentialAccountScopeBindingProvider>
    ) });
}

async function installSettingsBoundary(settings: Record<string, unknown>) {
    const http = createAccountSettingsHttpBoundary({ serverUrl, initialAccounts: [{
        accountId: 'account-a', snapshot: { version: 1, content: { t: 'plain', v: settings } },
    }] });
    let offline = false;
    const answer: HomeDomainAnswer = { select: async (_input, request) => {
        if (offline && request.init?.method?.toUpperCase() === 'POST') return { status: 503, body: {} };
        const response = http.handle(request.url, request.init);
        if (!response) throw new Error('Missing Account Settings HTTP response');
        return { status: response.status, body: await response.json() };
    } };
    const restore = () => account.restore({ machines: [], httpAnswers: { [settingsPath]: answer } });
    await restore();
    return {
        restore,
        setOffline(value: boolean) { offline = value; },
        async expectPersisted(delta: Record<string, unknown>) {
            const token = account.home.findByServerUrl(serverUrl)?.token;
            if (!token) throw new Error('Expected the mounted Account to be signed in');
            await vi.waitFor(async () => {
                const response = http.handle(new URL(settingsPath, serverUrl), { headers: { Authorization: `Bearer ${token}` } });
                expect(await response?.json()).toMatchObject({ content: { t: 'plain', v: delta } });
            });
        },
    };
}

function findSwitch(screen: Awaited<ReturnType<typeof renderView>>, testId: string) {
    const node = screen.findRow(testId);
    if (!node) throw new Error(`Missing Settings control: ${testId}`);
    return node.findByType(Switch);
}

it('restores a changed Sub-agent work depth and report and review choices from Account Settings', async () => {
    const settings = await installSettingsBoundary({
        workDepthLimit: 4, executionRunsNotifyParentOnCompletionDefault: false, approvalReviewerEnabled: false,
    });
    const screen = await renderView(<SubAgentSettingsView />);
    const reportId = 'settings.subAgent.notifyParentOnCompletion';
    const reviewerId = 'settings.subAgent.approvalReviewerEnabled';
    expect(findSwitch(screen, reportId).props.value).toBe(false);
    expect(findSwitch(screen, reviewerId).props.value).toBe(false);
    await screen.pressByTestIdAsync('settings.subAgent.workDepthLimit:2');
    await screen.pressByTestIdAsync(reportId);
    await screen.pressByTestIdAsync(reviewerId);
    await settings.expectPersisted({
        workDepthLimit: 2, executionRunsNotifyParentOnCompletionDefault: true, approvalReviewerEnabled: true,
    });

    standardCleanup();
    await settings.restore();
    const reopened = await renderView(<SubAgentSettingsView />);
    expect(reopened.findByTestId('settings.subAgent.ladder-node-level.2')).not.toBeNull();
    expect(reopened.findByTestId('settings.subAgent.ladder-node-level.3')).toBeNull();
    expect(findSwitch(reopened, reportId).props.value).toBe(true);
    expect(findSwitch(reopened, reviewerId).props.value).toBe(true);
});

it('restores independent Coordination defaults after changing a mounted switch', async () => {
    const settings = await installSettingsBoundary({
        coordinationCoordinatorSuggestProjectRule: true, coordinationCoordinatorSuggestHomeRule: true,
        coordinationCoordinatorAnswersWorkerQuestions: false,
    });
    const screen = await renderView(<CoordinationSettingsView />);
    const projectRule = 'settings-coordination-suggest-project-rule';
    const homeRule = 'settings-coordination-suggest-home-rule';
    const answersWorkerQuestions = 'settings-coordination-answers-worker-questions';
    await vi.waitFor(() => expect(findSwitch(screen, projectRule).props.value).toBe(true));
    await act(async () => {
        const changeProjectRule = findSwitch(screen, projectRule).props.onValueChange;
        const changeWorkerQuestions = findSwitch(screen, answersWorkerQuestions).props.onValueChange;
        if (!changeProjectRule || !changeWorkerQuestions) throw new Error('Expected editable coordination settings');
        changeProjectRule(false);
        changeWorkerQuestions(true);
    });
    await settings.expectPersisted({ coordinationCoordinatorSuggestProjectRule: false,
        coordinationCoordinatorSuggestHomeRule: true, coordinationCoordinatorAnswersWorkerQuestions: true });

    standardCleanup();
    await settings.restore();
    const reopened = await renderView(<CoordinationSettingsView />);
    await vi.waitFor(() => expect(findSwitch(reopened, projectRule).props.value).toBe(false));
    expect(findSwitch(reopened, homeRule).props.value).toBe(true);
    expect(findSwitch(reopened, answersWorkerQuestions).props.value).toBe(true);
});


it('retains a waiting list layout across reopening and sends the newer choice on reconnect', async () => {
    const home = await installSettingsBoundary({ sessionListLayoutV1: 'projects' });
    const mount = () => renderHook(useSessionListViewOptionWriter);
    const first = await mount();
    const scope = storage.getState().settingsScope;
    expect(scope).toMatchObject({ serverId: account.serverId, accountId: 'account-a' });
    home.setOffline(true);
    await act(async () => { await first.getCurrent()('layout:recent_activity'); });
    expect(loadPendingAccountSettings(scope!)).toMatchObject({ sessionListLayoutV1: 'recent_activity' });

    standardCleanup();
    await home.restore();
    const reopened = await mount();
    expect(storage.getState().settings.sessionListLayoutV1).toBe('recent_activity');
    await act(async () => { await reopened.getCurrent()('layout:projects'); });
    expect(loadPendingAccountSettings(scope!)).toMatchObject({ sessionListLayoutV1: 'projects' });

    standardCleanup();
    home.setOffline(false);
    await home.restore();
    await home.expectPersisted({ sessionListLayoutV1: 'projects' });
    await vi.waitFor(() => expect(loadPendingAccountSettings(scope!)).not.toHaveProperty('sessionListLayoutV1'));
    expect(storage.getState().settings.sessionListLayoutV1).toBe('projects');
});
