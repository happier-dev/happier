import * as React from 'react';
import { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { serveAccountHomes, installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { encodeBase64 } from '@/encryption/base64';
import { subscribeAccountSettingsPersistenceMutations } from '@/sync/domains/state/accountSettingsPersistenceSubscriptions';
import { storage } from '@/sync/domains/state/storageStore';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { Modal } from '@/modal';
import { t } from '@/text';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);

import { SettingsHistorySection } from './SettingsHistorySection';

describe('SettingsHistorySection Action composition', () => {
    let home: Awaited<ReturnType<typeof serveAccountHomes>>;
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    let restoreLoader: () => void;
    const initial = storage.getState();

    beforeEach(async () => {
        restoreLoader = await installRealActionExecutorModuleLoader();
        vi.mocked(Modal.confirm).mockClear();
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        vi.mocked(Modal.alert).mockClear();
    });

    afterEach(async () => {
        await screen?.unmount();
        screen = undefined;
        await home?.dispose();
        restoreLoader();
        storage.setState(initial, true);
        vi.restoreAllMocks();
    });

    async function open(expanded = true, policy?: ReturnType<typeof ActionsSettingsV1Schema.parse>, holdHistory?: Promise<void>, activeKeys = false) {
        const credentialsWithKeys = {
            token: createAccountTokenForTests('account-a'),
            secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url'),
        };
        const historyPath = '/v2/account/settings/history';
        // A device looks once through each Account's earlier Settings for the tags 0.2 left there. This device has done so
        // before the page opens: its look finds nothing, and the requests counted below are the page's own.
        let lookedForEarlierTags = false;
        home = await serveAccountHomes({
            homes: [{ key: 'a', serverUrl: `https://settings-history-${crypto.randomUUID()}.test`, accountId: 'account-a', currentAccount: true,
                ...(policy ? { settings: { actionsSettingsV1: policy } } : {}),
                ...(activeKeys ? { accountMode: 'e2ee', credentials: credentialsWithKeys,
                    encryptionCurrentness: () => createAccountEncryptionCurrentnessFixtureForCredentials(credentialsWithKeys),
                } : {}),
            }],
            route: async request => {
                if (request.path === historyPath && !(lookedForEarlierTags && request.accountId === 'account-a')) return Response.json({ snapshots: [] });
                if (request.path === historyPath && holdHistory) await holdHistory;
                if (request.path === historyPath) return Response.json({ snapshots: [
                    { version: 3, createdAt: '2026-01-01T00:00:00.000Z', contentKind: 'plain', byteLength: 50 },
                ] });
                if (request.path === '/v2/account/settings/history/3') return Response.json({ version: 3,
                    createdAt: '2026-01-01T00:00:00.000Z', content: { t: 'plain', v: { preferredLanguage: 'de' } } });
                if (request.path === '/v1/account/entity-rows/profiles/transfer') return Response.json({ status: 'absent' });
                return undefined;
            },
        });
        // With the keys missing here, this device can't look yet.
        if (!activeKeys) await vi.waitFor(() => expect(home.httpRequests.some(row => row.path === historyPath)).toBe(true));
        lookedForEarlierTags = true;
        home.httpRequests.length = 0;
        home.requests.length = 0;
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.homes.a!.serverUrl);
        screen = await renderScreen(<SettingsHistorySection credentials={credentials} />);
        if (expanded) await act(async () => {
            screen!.findByTestId('settings-account-history')!.findByProps({ accessibilityRole: 'button' }).props.onPress();
        });
        return screen;
    }

    it('restores through the real Action front door and one-shot CAS, then refreshes history', async () => {
        const view = await open();
        await vi.waitFor(() => expect(view.findByTestId('settings-account-history-restore-3')).not.toBeNull());
        await view.pressByTestIdAsync('settings-account-history-restore-3');
        await vi.waitFor(() => expect(storage.getState().settings.preferredLanguage).toBe('de'));
        expect(home.httpRequests.filter(row => row.path === '/v2/account/settings' && row.method === 'POST')).toHaveLength(1);
        await vi.waitFor(() => expect(home.requests.filter(row => row.path === '/v2/account/settings/history').length).toBeGreaterThan(1));

        const historyReads = home.httpRequests.filter(row => row.path === '/v2/account/settings/history').length;
        await view.pressByTestIdAsync('settings-account-history-restore-3');
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenLastCalledWith(
            t('settingsAccount.history.restoredTitle'), t('settingsAccount.history.unchangedBody'),
        ));
        await vi.waitFor(() => expect(view.findByType(RoundButton).props.disabled).toBe(false));
        expect(home.httpRequests.filter(row => row.path === '/v2/account/settings/history/3')).toHaveLength(2);
        expect(home.httpRequests.filter(row => row.path === '/v2/account/settings' && row.method === 'POST')).toHaveLength(1);
        expect(home.httpRequests.filter(row => row.path === '/v2/account/settings/history')).toHaveLength(historyReads);
    });

    it('leaves Settings untouched when the Action confirmation is declined', async () => {
        vi.mocked(Modal.confirm).mockResolvedValue(false);
        const view = await open();
        await vi.waitFor(() => expect(view.findByTestId('settings-account-history-restore-3')).not.toBeNull());
        await view.pressByTestIdAsync('settings-account-history-restore-3');
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalled());
        await vi.waitFor(() => expect(view.findByType(RoundButton).props.disabled).toBe(false));
        expect(home.httpRequests.filter(row => row.path === '/v2/account/settings/history')).toHaveLength(1);
        expect(home.requests.some(row => row.path === '/v2/account/settings/history/3')).toBe(false);
        expect(home.httpRequests.some(row => row.path === '/v2/account/settings' && row.method === 'POST')).toBe(false);
    });

    it('publishes and commits only for the observed preference during Settings restore', async () => {
        const view = await open();
        await vi.waitFor(() => {
            expect(view.findByTestId('settings-account-history-restore-3')).not.toBeNull();
            expect(storage.getState().settingsVersion).not.toBeNull();
        });
        const { settingsScope, settings, settingsVersion } = storage.getState();
        if (!settingsScope || settingsVersion === null) throw new Error('Expected hydrated Account Settings');
        expect(settings.preferredLanguage).not.toBe('de');

        function LanguagePreference() {
            return <Text>{useSetting('preferredLanguage') ?? ''}</Text>;
        }
        let commits = 0;
        let publications = 0;
        const preference = await renderScreen(<React.Profiler id="preferredLanguage" onRender={() => { commits += 1; }}>
            <LanguagePreference />
        </React.Profiler>);
        const unsubscribe = subscribeAccountSettingsPersistenceMutations(() => { publications += 1; },
            { scope: settingsScope, keys: ['preferredLanguage'] });
        try {
            commits = 0;
            const showLineNumbers = !settings.showLineNumbers;
            const version = settingsVersion + 1;
            home.replaceAccountSettings('a', { settings: { showLineNumbers }, version });
            await act(async () => {
                storage.getState().applySettingsForScope(settingsScope, { ...settings, showLineNumbers }, version);
            });
            expect(storage.getState().settings.showLineNumbers).toBe(showLineNumbers);
            expect({ publications, commits }).toEqual({ publications: 0, commits: 0 });

            await view.pressByTestIdAsync('settings-account-history-restore-3');
            await vi.waitFor(() => expect(preference.getTextContent()).toBe('de'));
            expect({ publications, commits }).toEqual({ publications: 1, commits: 1 });
        } finally {
            unsubscribe();
            await preference.unmount();
        }
    });

    it('shows the existing encryption refusal for a Plain snapshot while Account keys are active', async () => {
        const view = await open(true, undefined, undefined, true);
        await vi.waitFor(() => expect(view.findByTestId('settings-account-history-restore-3')).not.toBeNull());
        await view.pressByTestIdAsync('settings-account-history-restore-3');
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(
            t('common.error'), t('machineDetailPage.recovery.enrollmentRequired'),
        ));
        expect(home.requests.some(row => row.path === '/v2/account/settings/history/3')).toBe(true);
        expect(home.httpRequests.some(row => row.path === '/v2/account/settings' && row.method === 'POST')).toBe(false);
    });

    it('cannot bypass disabled settings.invoke through the restore control', async () => {
        const policy = ActionsSettingsV1Schema.parse({
            v: 1, actions: { 'settings.invoke': { enabled: false } },
        });
        const view = await open(true, policy);
        await vi.waitFor(() => expect(view.findByTestId('settings-account-history-restore-3')).not.toBeNull());
        expect(storage.getState().settings.actionsSettingsV1.actions?.['settings.invoke']?.enabled).toBe(false);
        await view.pressByTestIdAsync('settings-account-history-restore-3');
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(
            t('common.error'), t('actionConfirmations.turnedOffUnnamedMessage'),
        ));
        expect(home.requests.some(row => row.path === '/v2/account/settings/history/3')).toBe(false);
    });

    it('does not restore into an Account selected during confirmation', async () => {
        vi.mocked(Modal.confirm).mockImplementationOnce(async () => { await home.switchAccount('a', 'account-b'); return true; });
        const view = await open();
        await vi.waitFor(() => expect(view.findByTestId('settings-account-history-restore-3')).not.toBeNull());
        await view.pressByTestIdAsync('settings-account-history-restore-3');
        await vi.waitFor(() => expect(storage.getState().settingsScope?.accountId).toBe('account-b'));
        expect(home.requests.some(row => row.path === '/v2/account/settings/history/3')).toBe(false);
    });

    it('says loading once, in the header, while the open body holds the versions\' place', async () => {
        let release!: () => void;
        const view = await open(true, undefined, new Promise<void>(resolve => { release = resolve; }));
        try {
            await vi.waitFor(() => expect(view.findByTestId('settings-account-history-loading')).not.toBeNull());
            expect(view.getTextContent().split('Loading history…').length - 1).toBe(1);
        } finally { await act(async () => { release(); }); }
        await vi.waitFor(() => expect(view.findByTestId('settings-account-history-restore-3')).not.toBeNull());
        expect(view.findByTestId('settings-account-history-loading')).toBeNull();
    });

    it('requests the history list only when the user opens the disclosure', async () => {
        const view = await open(false);
        const historyReads = () => home.httpRequests.filter(row => row.path.startsWith('/v2/account/settings/history'));
        expect.soft(historyReads()).toHaveLength(0);
        expect(view.findByTestId('settings-account-history-restore-3')).toBeNull();
        await act(async () => {
            view.findByTestId('settings-account-history')!.findByProps({ accessibilityRole: 'button' }).props.onPress();
        });
        await vi.waitFor(() => expect(view.findByTestId('settings-account-history-restore-3')).not.toBeNull());
        expect(historyReads().map(row => row.path)).toEqual(['/v2/account/settings/history']);
    });
});
