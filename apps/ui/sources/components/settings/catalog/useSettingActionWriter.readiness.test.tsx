import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { createDeferred, createMachineFixture, pressTestInstanceAsync, renderHook, renderScreen } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountSettingsHttpBoundary } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installConnectedServicesCommonModuleMocks } from '@/components/settings/connectedServices/connectedServicesTestHelpers';

installConnectedServicesCommonModuleMocks();
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return { ...original, createFrontDoorActionExecute:
        (await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary')).createFrontDoorActionExecuteForVitest(original) };
});
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { Switch } = await import('@/components/ui/forms/Switch');
const { MachineFavoriteStar } = await import('@/components/sessions/new/components/machineSelection/MachineSelectionRowAccessory');
const { AccountMemoryDefaultsSection } = await import('@/components/settings/prompts/context/AccountMemoryDefaultsSection');
const { useMachineFavorites } = await import('@/sync/store/settingsWriters');
const { readSettingWithPreview } = await import('@/sync/store/settingsPreview');
const { useSettingActionFeedback } = await import('@/components/settings/shell/useSettingActionFeedback');
const { useSettingActionWriter } = await import('./useSettingActionWriter');
const { subscribeScopedAccountSettings } = await import('@/sync/ops/account/scopedAccountSettings');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { storage } = await import('@/sync/domains/state/storageStore');
const { Modal } = await import('@/modal');

const newMachine = createMachineFixture({ id: 'new-computer' });
const favoriteSetting = { anchor: 'session.favoriteMachines' };

function FavoriteControl() {
    const [favorites, toggle] = useMachineFavorites();
    return <MachineFavoriteStar machine={newMachine} isFavorite={favorites.includes(newMachine.id)} onToggleFavorite={machine => toggle(machine.id)} />;
}

function settingsBoundary(accountId: string, delayed: boolean) {
    const retry = createDeferred<boolean>();
    let reads = 0;
    const versionsAtWrite: (number | null)[] = [];
    let allowNewReads = !delayed;
    let http: ReturnType<typeof createAccountSettingsHttpBoundary> | undefined;
    return {
        answer: { select: async (_input: unknown, request: { url: string; init?: RequestInit }) => {
            if ((request.init?.method ?? 'GET') === 'GET') {
                reads += 1;
                if (delayed && reads === 1) return { status: 503, body: { error: 'unavailable' } };
                if (!allowNewReads && !(await retry.promise)) return { status: 503, body: { error: 'unavailable' } };
            } else versionsAtWrite.push(storage.getState().settingsVersion);
            http ??= createAccountSettingsHttpBoundary({ serverUrl: request.url, initialAccounts: [{
                accountId, snapshot: { version: 1, content: { t: 'plain', v: {
                    favoriteMachines: [`${accountId}-original`], memoryUseInNewSessions: false,
                    toolViewDetailLevelByToolName: { Read: 'summary' },
                } } },
            }] });
            const response = http.handle(request.url, request.init)!;
            return { status: response.status, body: await response.json() };
        } },
        versionsAtWrite,
        waitForFrontRetry: () => vi.waitFor(() => expect(reads).toBeGreaterThan(1), { timeout: 10_000 }),
        allowActionReads: () => { allowNewReads = true; },
        failPendingRead: () => { allowNewReads = true; retry.resolve(false); },
        resume: () => { allowNewReads = true; retry.resolve(true); },
    };
}

async function restoreFront(delayed: boolean) {
    const accountId = 'front';
    const settings = settingsBoundary(accountId, delayed);
    const { serverId } = await account.restore({ accountId, httpAnswers: { '/v2/account/settings': settings.answer } });
    if (delayed) {
        await settings.waitForFrontRetry();
        expect(storage.getState().settingsVersion).toBeNull();
    } else await vi.waitFor(() => expect(storage.getState().settingsVersion).toBe(1));
    return { ...settings, serverId };
}

function writes(serverId: string) {
    return account.home.requestsFor('/v2/account/settings').filter(request => request.serverId === serverId && request.method === 'POST');
}

afterEach(async () => { vi.mocked(Modal.alert).mockClear(); await account.reset(); });

it('keeps the existing favorites when the star is pressed before the first Settings read', async () => {
    const front = await restoreFront(true);
    const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><FavoriteControl /></InjectedAuthProvider>);
    const star = (label: string) => screen.tree.findAll(node => node.props.accessibilityLabel === `newSession.pathPicker.favorite${label}` && typeof node.props.onPress === 'function')[0];
    try {
        await vi.waitFor(() => expect(star('Add')).toBeDefined());
        front.allowActionReads();
        await pressTestInstanceAsync(star('Add'));
        await vi.waitFor(() => expect(vi.mocked(Modal.alert).mock.calls.length + writes(front.serverId).length).toBeGreaterThan(0), { timeout: 12_000 });
        expect(writes(front.serverId)).toHaveLength(0);
        expect(Modal.alert).toHaveBeenCalledWith('common.error', 'settings.writeContextChanged');
        expect(star('Add')).toBeDefined();

        await act(async () => front.resume());
        await vi.waitFor(() => expect(storage.getState().settings.favoriteMachines).toEqual(['front-original']));
        await pressTestInstanceAsync(star('Add'));
        await vi.waitFor(() => expect(storage.getState().settings.favoriteMachines).toEqual(['front-original', newMachine.id]));
        expect(writes(front.serverId)).toHaveLength(1);
        expect(star('Remove')).toBeDefined();
    } finally { front.resume(); await screen.unmount(); }
});

it('saves a scalar switch while the first Settings read is still pending', async () => {
    const front = await restoreFront(true);
    const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><AccountMemoryDefaultsSection /></InjectedAuthProvider>);
    try {
        front.allowActionReads();
        await act(async () => {
            const change = screen.findAllByType(Switch).find(node => node.props.testID === 'context.memoryDefaults.sessions.switch')!.props.onValueChange(true);
            front.failPendingRead();
            await change;
        });
        await vi.waitFor(() => expect(storage.getState().settings.memoryUseInNewSessions).toBe(true));
        expect(writes(front.serverId)).toHaveLength(1);
        expect(front.versionsAtWrite).toEqual([null]);
    } finally { front.resume(); await screen.unmount(); }
});

it('clears the optimistic preview after refusing a list', async () => {
    const front = await restoreFront(true);
    const hook = await renderHook(() => useSettingActionFeedback());
    try {
        front.allowActionReads();
        await vi.waitFor(() => expect(hook.getCurrent().ready).toBe(true));
        let result: boolean | undefined;
        await act(async () => {
            const write = hook.getCurrent().setSetting(favoriteSetting, [newMachine.id]);
            expect(readSettingWithPreview('favoriteMachines')).toEqual([newMachine.id]);
            result = await write;
        });
        expect(result).toBe(false);
        expect(readSettingWithPreview('favoriteMachines')).toEqual([]);
        expect(writes(front.serverId)).toHaveLength(0);
    } finally { front.resume(); await hook.unmount(); }
});

it.each([true, false])('uses the bound Home read even when the front is ready=%s', async frontReady => {
    const front = await restoreFront(!frontReady);
    const accountId = 'background';
    const settings = settingsBoundary(accountId, false);
    const serverId = await account.addHome({ name: 'Other Home', serverUrl: 'https://other-settings.example.test', accountId });
    account.home.answer(serverId, '/v1/account/encryption', { body: { mode: 'plain', updatedAt: 1 } });
    account.home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    account.home.answer(serverId, '/v2/account/settings', settings.answer);
    const context = await captureLazyActionAccountContext(serverId);
    let release = () => {};
    try {
        if (!frontReady) {
            const observed = createDeferred<readonly string[]>();
            release = subscribeScopedAccountSettings(context.accountLifetime, ['favoriteMachines'], value => {
                if (value) observed.resolve(value.favoriteMachines);
            });
            expect(await observed.promise).toEqual(['background-original']);
        }
        const hook = await renderHook(() => useSettingActionWriter({ serverId, accountLifetime: context.accountLifetime }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().ready).toBe(true));
            const result = await hook.getCurrent()(favoriteSetting, ['background-original', newMachine.id]);
            expect(result).toMatchObject(frontReady ? { ok: false, errorCode: 'setting_not_bound' } : { ok: true });
            expect(writes(serverId)).toHaveLength(frontReady ? 0 : 1);
            expect(writes(front.serverId)).toHaveLength(0);
            if (frontReady) {
                const edit = await hook.getCurrent()({ anchor: 'toolRendering.collapsedOverrides' },
                    { toolName: 'Bash', detailLevel: 'full' });
                expect(edit).toMatchObject({ ok: true });
                expect(writes(serverId)).toHaveLength(1);
                expect((await context.readRawSettingsSnapshot()).raw.toolViewDetailLevelByToolName)
                    .toEqual({ Read: 'summary', Bash: 'full' });
            }
        } finally { await hook.unmount(); }
    } finally { release(); context.dispose(); front.resume(); }
});
