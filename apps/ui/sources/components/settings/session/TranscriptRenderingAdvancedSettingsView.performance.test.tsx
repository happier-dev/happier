import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createDeferred,
    renderHook,
    renderSettingsView,
    standardCleanup,
} from '@/dev/testkit';
import { createAccountSettingsHttpBoundary } from '@/dev/testkit/harness/actionHomesHttpHarness';
import type { HomeDomainAnswer } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            TextInput: 'TextInput',
        });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
const { storage } = await import('@/sync/domains/state/storage');
const { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
const { Modal } = await import('@/modal');
await import('./TranscriptSettingsView');

beforeEach(async () => {
    await account.restore({ machines: [], settings: { transcriptStreamingCoalesceEnabled: true, transcriptStreamingCoalesceWindowMs: 16, transcriptToolCalls: 'shown' } });
});
afterEach(async () => {
    standardCleanup();
    await account.reset();
});

describe('Transcript advanced settings (performance)', () => {
    async function renderView() {
        const mod = await import('./TranscriptRenderingAdvancedSettingsView');
        const serverId = storage.getState().settingsScope!.serverId;
        const owner = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
        await vi.waitFor(() => expect(owner.getCurrent().binding).not.toBeNull());
        function AccountScope({ children }: React.PropsWithChildren) {
            return <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={owner.getCurrent()}>
                {children}
            </ServerCredentialAccountScopeBindingProvider>;
        }
        return renderSettingsView(React.createElement(mod.default), { wrapper: AccountScope });
    }

    it('toggles streaming coalescing enabled', async () => {
        const screen = await renderView();

        expect(screen.findRowByTitle('settingsSession.transcript.advanced.coalesceEnabledTitle')).toBeTruthy();

        await act(async () => {
            screen.pressRowByTitle('settingsSession.transcript.advanced.coalesceEnabledTitle');
        });

        await vi.waitFor(() => expect(storage.getState().settings.transcriptStreamingCoalesceEnabled).toBe(false));
    });

    it.each([
        { page: 'advanced', load: () => import('./TranscriptRenderingAdvancedSettingsView'),
            key: 'transcriptStreamingCoalesceEnabled' as const, before: true, after: false,
            choose: (screen: Awaited<ReturnType<typeof renderSettingsView>>) => screen.pressRowByTitle('settingsSession.transcript.advanced.coalesceEnabledTitle') },
        { page: 'transcript', load: () => import('./TranscriptSettingsView'),
            key: 'transcriptToolCalls' as const, before: 'shown', after: 'hidden',
            choose: (screen: Awaited<ReturnType<typeof renderSettingsView>>) => screen.pressByTestId('settings-session-transcript-tool-calls-choice:hidden') },
    ])('shows why the $page setting cannot apply until its credential binding resolves, then saves once', async ({ load, key, before, after, choose }) => {
        await resolveServerCredentialAccountScope(storage.getState().settingsScope!.serverId);
        const credentialsReady = createDeferred<void>();
        const credentialReadEntered = createDeferred<void>();
        const browserStorage = globalThis.window?.localStorage ?? globalThis.localStorage;
        const readItem = browserStorage.getItem.bind(browserStorage);
        const read = vi.spyOn(browserStorage, 'getItem').mockImplementation(key => {
            // Hold all credential readers on the real locked re-read path.
            if (key.startsWith('auth_credentials')) return null;
            return readItem(key);
        });
        const requestLock = navigator.locks.request.bind(navigator.locks);
        const lock = vi.spyOn(navigator.locks, 'request').mockImplementation(async (...args) => {
            credentialReadEntered.resolve();
            await credentialsReady.promise;
            return Reflect.apply(requestLock, navigator.locks, args);
        });
        try {
            const mod = await load();
            const screen = await renderSettingsView(React.createElement(mod.default));
            await act(async () => { await credentialReadEntered.promise; });
            vi.mocked(Modal.alert).mockClear();
            await act(async () => {
                choose(screen);
            });
            expect(storage.getState().settings[key]).toBe(before);
            expect(account.home.requests.filter(request => request.path === '/v2/account/settings' && request.method === 'POST')).toHaveLength(0);
            await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith('common.error', 'settings.writeContextChanged'));
            expect(Modal.alert).toHaveBeenCalledTimes(1);
            await act(async () => {
                read.mockRestore();
                credentialsReady.resolve();
                lock.mockRestore();
                await resolveServerCredentialAccountScope(storage.getState().settingsScope!.serverId);
            });
            await act(async () => {
                choose(screen);
            });
            await vi.waitFor(() => expect(storage.getState().settings[key]).toBe(after));
            expect(account.home.requests.filter(request => request.path === '/v2/account/settings' && request.method === 'POST')).toHaveLength(1);
        } finally {
            await act(async () => {
                credentialsReady.resolve();
                read.mockRestore();
                lock.mockRestore();
                await resolveServerCredentialAccountScope(storage.getState().settingsScope!.serverId);
            });
        }
    });

    it('omits the obsolete renderer menu without reading a writable renderer setting', async () => {
        const screen = await renderView();

        expect(screen.findRowByTitle('settingsSession.transcript.advanced.coalesceWindowPromptTitle')).toBeTruthy();
        expect(screen.findRowByTitle('settingsSession.transcript.advanced.listImplementationTitle')).toBeNull();
    });

    it('lets the same numeric draft be submitted again when settings.set is re-enabled', async () => {
        const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
        await act(async () => { storage.getState().applySettingsLocal({
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } }),
        }); });
        const screen = await renderView();
        const field = () => screen.findAll((node) =>
            String(node.type) === 'TextInput' && node.props.testID === 'settings-transcript-advanced-coalesce-window')[0]!;
        await act(async () => { field().props.onChangeText('900'); });
        await act(async () => { field().props.onBlur(); });
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(
            expect.stringContaining('actionConfirmations.turnedOffTitle'), 'actionConfirmations.turnedOffMessage', expect.any(Array),
        ));
        expect(storage.getState().settings.transcriptStreamingCoalesceWindowMs).toBe(16);

        await act(async () => { storage.getState().applySettingsLocal({
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1 }),
        }); });
        expect(field().props.value).toBe('900');
        await act(async () => { field().props.onBlur(); });
        await vi.waitFor(() => expect(storage.getState().settings.transcriptStreamingCoalesceWindowMs).toBe(900));
    });

    it('saves the full edited interval to its Account and restores it when Advanced Transcript is reopened', async () => {
        const serverUrl = 'https://provider-settings-account.test';
        const home = account.home.findByServerUrl(serverUrl);
        if (!home?.token) throw new Error('Advanced Transcript requires its restored Account');
        const settingsPath = '/v2/account/settings';
        const savedSettings = createAccountSettingsHttpBoundary({ serverUrl, initialAccounts: [{
            accountId: 'account-a', snapshot: { version: 1, content: { t: 'plain', v: {
                transcriptStreamingCoalesceEnabled: true, transcriptStreamingCoalesceWindowMs: 16,
            } } },
        }] });
        const answer: HomeDomainAnswer = { select: async (_input, request) => {
            const response = savedSettings.handle(request.url, request.init);
            if (!response) throw new Error('Missing Advanced Transcript settings HTTP response');
            return { status: response.status, body: await response.json() };
        } };
        account.home.answer(home.serverId, settingsPath, answer);

        const findField = (screen: Awaited<ReturnType<typeof renderView>>) => screen.findAll((node) =>
            String(node.type) === 'TextInput' && node.props.testID === 'settings-transcript-advanced-coalesce-window')[0];
        const screen = await renderView();
        expect(findField(screen).props.value).toBe('16');
        await act(async () => { findField(screen).props.onChangeText('900ms'); });
        expect(findField(screen).props.value).toBe('900');
        await act(async () => { findField(screen).props.onBlur(); });
        await vi.waitFor(async () => {
            const response = savedSettings.handle(new URL(settingsPath, serverUrl), {
                headers: { Authorization: `Bearer ${home.token}` },
            });
            expect(await response?.json()).toMatchObject({
                content: { t: 'plain', v: { transcriptStreamingCoalesceWindowMs: 900 } },
            });
        });

        standardCleanup();
        await account.restore({ accountId: 'account-b', machines: [], settings: { transcriptStreamingCoalesceWindowMs: 29 } });
        expect(findField(await renderView()).props.value).toBe('29');

        standardCleanup();
        await account.restore({ machines: [], httpAnswers: { [settingsPath]: answer } });
        expect(findField(await renderView()).props.value).toBe('900');
    });
});
