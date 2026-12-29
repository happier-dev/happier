import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, AttentionDeliveryPolicyV1Schema } from '@happier-dev/protocol/account/settings/accountSettings';
import { resolveAttentionDeliveryPolicyDecision } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicyDecision';
import { prepareLegacyNotificationChannelCatalogV1 } from '@happier-dev/protocol/account/settings/notificationChannelCatalogV1';
import { NotificationChannelCatalogRecordV1Schema, WebhookNotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';
import { readAccountNotificationPreference, updateAccountNotificationPreference } from './notificationPreferences';
import { loadNotificationsSettingsActionExecutorForTests, restoreNotificationsSettingsCatalog } from './notificationsSettingsCatalogTestHarness';
import { clearActiveUnsavedChangesGuard, runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionsSettingsV1Schema, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { SettingRef } from '@/components/settings/catalog/settingDeclarations';
import type { AppSwitchProps } from '@/components/ui/forms/Switch';

// Rendering, dialogs and Socket.IO are external SDK boundaries. The store,
// Settings writer, catalog loader and typed Action executor remain real.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Notifications settings do not render Markdown'); },
}));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installDisconnectedServerSocketBoundary();
installSettingsViewCommonModuleMocks({
    storage: 'real',
    reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Platform: { OS: 'web' } }),
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
        confirmResult: true, renderCustomModals: true, spies: { alert: modalAlert },
    }).module,
});
const modalAlert = vi.fn();
// Collect the real runtime graph after boundary setup, outside behavior deadlines.
const storage = (await import('@/sync/domains/state/storage')).storage;
await loadSyncSingletonForTests();
const disposeActionBridge = (await loadNotificationsSettingsActionExecutorForTests()).dispose;
await import('./NotificationsSettingsView');
const { SettingRow } = await import('@/components/settings/shell/SettingRow');
const { NOTIFICATIONS_SETTINGS } = await import('./notificationsSettings');
const { Modal, ModalProvider } = await import('@/modal');
afterAll(() => { disposeActionBridge(); });

let testScopeId: string;
beforeEach(({ task }) => { testScopeId = task.id; });

let disposeHome: (() => Promise<void>) | undefined;
let disposeScreen: (() => Promise<void>) | undefined;
let pendingCatalogOperation: Promise<unknown> | undefined;
afterEach(async () => {
    clearActiveUnsavedChangesGuard();
    await disposeScreen?.();
    disposeScreen = undefined;
    await disposeHome?.();
    disposeHome = undefined;
    await pendingCatalogOperation?.catch(() => undefined);
    pendingCatalogOperation = undefined;
    storage?.getState().clearSettingsScope();
    storage?.getState().clearProfileScope();
    modalAlert.mockReset();
    vi.mocked(Modal.show).mockClear();
});

type Membership = 'builtin' | 'empty' | 'deleted' | 'absent';
// These journeys exercise the present person's confirmation for the Account's explicit Ask-on-UI policy.
const catalogApprovalSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
    'notifications.expoPush.update': { approvalRequiredSurfaces: ['ui'] },
    'notifications.webhooks.add': { approvalRequiredSurfaces: ['ui'] },
    'notifications.webhooks.update': { approvalRequiredSurfaces: ['ui'] },
    'notifications.webhooks.remove': { approvalRequiredSurfaces: ['ui'] },
    'notifications.webhooks.signingSecret.clear': { approvalRequiredSurfaces: ['ui'] },
} });
async function openCatalogScreen(membership: Membership, independentlyEnabledPreferences = false, actionsSettingsV1?: ActionsSettingsV1,
    onRender?: React.ProfilerOnRenderCallback, options?: Readonly<{
        localSettings?: Readonly<Record<string, unknown>>;
        followingEnabled?: true;
        pushInitiallyEnabled?: true;
    }>) {
    const accountId = `notification-controls-${membership}-${testScopeId}`;
    const legacyNotifications = {
        v: 1, pushEnabled: options?.pushInitiallyEnabled === true, ready: false, permissionRequest: false, userActionRequest: false,
        connectedServiceAccountSwitch: false, connectedServiceQuotaBlocked: false, connectedServiceQuotaRecovered: false,
        readyIncludeMessageText: false, requestIncludeMessageText: false, foregroundBehavior: 'full',
    };
    const source = prepareLegacyNotificationChannelCatalogV1({ accountId,
        raw: { notificationsSettingsV1: legacyNotifications }, settingsSecretsReadKeys: [] });
    if (source.status !== 'ready') throw new Error('Expected the genuine unsigned predecessor source');
    const record = NotificationChannelCatalogRecordV1Schema.parse({ v: 1,
        channels: membership === 'builtin' ? source.record.channels : [] });
    const finitePreferences = independentlyEnabledPreferences ? { ...legacyNotifications,
        pushEnabled: true, ready: true, permissionRequest: true, userActionRequest: true,
        connectedServiceAccountSwitch: true, connectedServiceQuotaBlocked: true, connectedServiceQuotaRecovered: true,
        readyIncludeMessageText: true, requestIncludeMessageText: true,
    } : legacyNotifications;
    const derived = accountSettingsParse({ notificationsSettingsV1: finitePreferences }).attentionDeliveryPolicyV1;
    const policy = AttentionDeliveryPolicyV1Schema.parse({ ...derived,
        events: { ...derived.events, ready: { ...derived.events.ready, previewBehavior: 'status_only' } },
        channels: { ...derived.channels, webhook: { ...derived.channels.webhook, enabled: false } },
        mutePhoneWhenComputerFocused: true,
    });
    const raw: Record<string, unknown> = { notificationsSettingsV1: legacyNotifications, attentionDeliveryPolicyV1: policy,
        sessionRemoteAlertsEnabled: true, futurePreference: { retained: 'opaque sibling' },
        actionsSettingsV1: { ...catalogApprovalSettings, ...actionsSettingsV1,
            actions: { ...catalogApprovalSettings.actions, ...actionsSettingsV1?.actions } },
        ...(membership === 'absent' ? { notificationChannelsV1: [] } : {}),
    };
    const fixture = await restoreNotificationsSettingsCatalog({
        accountId, serverUrl: `https://${accountId}.example.test`, rawSettings: raw,
        ...(options?.followingEnabled ? { features: createRootLayoutFeaturesResponse({
            features: { sessions: { enabled: true, following: { enabled: true } } },
        }) } : {}),
        catalog: membership === 'deleted' || membership === 'absent' ? { status: membership } : { status: 'present', record },
    });
    disposeHome = fixture.dispose;
    if (options?.localSettings) await storage.getState().applyLocalSettings(options.localSettings);
    const { NotificationsSettingsView } = await import('./NotificationsSettingsView');
    const content = <NotificationsSettingsView />;
    const screen = await renderSettingsView(onRender ? <React.Profiler id="notifications" onRender={onRender}>{content}</React.Profiler> : content,
        { wrapper: ModalProvider });
    disposeScreen = screen.unmount;
    // Retrieve callbacks only after their real scoped source is ready/current.
    const { refreshNotificationChannelCatalog } = await import('@/sync/engine/settings/notificationChannelCatalogEngine');
    await act(async () => { await refreshNotificationChannelCatalog(fixture.scope); });
    const { getNotificationChannelCatalogValue } = await import('@/sync/store/settings/notificationChannelCatalogSnapshot');
    await vi.waitFor(() => {
        expect(getNotificationChannelCatalogValue(fixture.scope)).toMatchObject({ status: 'ready', stale: false });
    });
    return { ...fixture, screen, policy };
}

type CatalogScreenFixture = Awaited<ReturnType<typeof restoreNotificationsSettingsCatalog>> & Readonly<{
    screen: Awaited<ReturnType<typeof renderSettingsView>>;
}>;

/** The present person's own UI uses the real confirmation before its original Action can write. */
async function approveCatalogMutation(fixture: CatalogScreenFixture, actionId: ActionId,
    start: () => unknown, terminalStatus: 'executed' | 'failed' | 'canceled' = 'executed', whilePending?: () => Promise<void>,
    followUpReview?: ActionId) {
    const { screen } = fixture;
    const artifactsBefore = fixture.artifacts.list();
    const recordBefore = structuredClone(fixture.readRecord());
    const rawBefore = structuredClone(fixture.readRaw());
    const pairedBefore = fixture.pairedWrites.length;
    const settingsBefore = fixture.settingsWrites.length;
    const approve = 'actions.confirmation-review.decision-approve';
    const cancel = 'actions.confirmation-review.decision-reject';
    let operation!: Promise<unknown>;
    const previousModalCount = vi.mocked(Modal.show).mock.calls.length;
    try {
        await act(async () => { operation = Promise.resolve(start()); pendingCatalogOperation = operation; });
        await vi.waitFor(() => expect(screen.findHostByTestId(approve)).not.toBeNull());
        expect(vi.mocked(Modal.show).mock.calls[previousModalCount]?.[0]).toMatchObject({
            chrome: { testID: 'actions.confirmation-review.modal' }, props: { actionId },
        });
        expect(fixture.artifacts.list()).toEqual(artifactsBefore);
        expect(fixture.readRecord()).toEqual(recordBefore);
        expect(fixture.readRaw()).toEqual(rawBefore);
        expect(fixture.pairedWrites).toHaveLength(pairedBefore);
        expect(fixture.settingsWrites).toHaveLength(settingsBefore);
        expect(modalAlert.mock.calls).toEqual([]);
        await whilePending?.();
        await screen.pressByTestIdAsync(terminalStatus === 'canceled' ? cancel : approve);
        if (followUpReview) {
            await vi.waitFor(() => {
                expect(vi.mocked(Modal.show).mock.calls[previousModalCount + 1]?.[0]).toMatchObject({
                    chrome: { testID: 'actions.confirmation-review.modal' }, props: { actionId: followUpReview },
                });
                expect(screen.findHostByTestId(approve)).not.toBeNull();
            });
            expect(fixture.readRecord().channels[0]).toMatchObject({ enabled: true });
            await screen.pressByTestIdAsync(approve);
        }
        await act(async () => { await operation; });
        pendingCatalogOperation = undefined;
        expect(screen.findHostByTestId(approve)).toBeNull();
        expect(fixture.artifacts.list()).toEqual(artifactsBefore);
        if (terminalStatus === 'failed') expect(modalAlert).toHaveBeenCalled();
        if (terminalStatus === 'canceled') {
            expect(fixture.readRecord()).toEqual(recordBefore);
            expect(fixture.readRaw()).toEqual(rawBefore);
            expect(fixture.pairedWrites).toHaveLength(pairedBefore);
            expect(fixture.settingsWrites).toHaveLength(settingsBefore);
        }
    } finally {
        if (screen.findHostByTestId(cancel)) await screen.pressByTestIdAsync(cancel);
    }
}

function catalogControl(screen: CatalogScreenFixture['screen'], setting: SettingRef): AppSwitchProps {
    const row = screen.findAllByType(SettingRow).find(candidate => candidate.props.setting.anchor === setting.anchor);
    const control: unknown = row?.props.rightElement;
    if (!React.isValidElement<AppSwitchProps>(control)) throw new Error(`Missing notification switch for ${setting.anchor}`);
    return control.props;
}

async function setControl(fixture: CatalogScreenFixture, setting: SettingRef, value: boolean,
    terminalStatus: 'executed' | 'failed' = 'executed', followUpReview?: ActionId) {
    const { onValueChange } = catalogControl(fixture.screen, setting);
    if (!onValueChange) throw new Error(`Missing notification switch handler for ${setting.anchor}`);
    await approveCatalogMutation(fixture, 'notifications.expoPush.update', () => onValueChange(value), terminalStatus, undefined, followUpReview);
}

describe('NotificationsSettingsView catalog control authority', () => {
    it('retries an unavailable catalog from a retained webhook and restores editing', async () => {
        const webhook = WebhookNotificationChannelRecordV1Schema.parse({ v: 1, id: 'retained', kind: 'webhook',
            url: 'https://hooks.example.test/notify', signingSecretRef: null, topics: {} });
        const fixture = await restoreNotificationsSettingsCatalog({ accountId: 'notification-retry-retained',
            serverUrl: 'https://notification-retry-retained.example.test', rawSettings: {},
            catalog: { status: 'present', record: { v: 1, channels: [webhook] } } });
        disposeHome = fixture.dispose;
        const { NotificationsSettingsView } = await import('./NotificationsSettingsView');
        const { refreshNotificationChannelCatalog } = await import('@/sync/engine/settings/notificationChannelCatalogEngine');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const screen = await renderSettingsView(<NotificationsSettingsView />);
        disposeScreen = screen.unmount;
        const editButton = () => screen.findByTestId('settings-notifications-webhook-retained-edit');
        await act(async () => { await refreshNotificationChannelCatalog(fixture.scope); });
        await act(async () => { screen.pressRow('settings-notifications-webhook-retained'); });
        expect(editButton()?.props.disabled).toBe(false);

        fixture.setCatalogReadAvailable(false);
        await act(async () => { await refreshNotificationChannelCatalog(fixture.scope); });
        expect(editButton()?.props.disabled).toBe(true);
        const retry = screen.findAllByType(SurfaceStateCard)
            .find(card => card.props.testID === 'settings-notifications-webhooks-unavailable')?.props.action;
        expect(retry).toBeDefined();

        fixture.setCatalogReadAvailable(true);
        await act(async () => { await retry?.onPress(); });
        await vi.waitFor(() => expect(editButton()?.props.disabled).toBe(false));
    });

    it('reads current webhook rows without migrating a retained notification setting', async () => {
        const accountId = `notification-webhook-reader-${testScopeId}`;
        const fixture = await restoreNotificationsSettingsCatalog({ accountId, serverUrl: `https://${accountId}.example.test`,
            catalog: { status: 'absent' }, rawSettings: { notificationChannelsV1: [{ v: 1, id: 'team-hook', kind: 'webhook', enabled: true,
                url: 'https://hooks.example.test/team', signingSecret: null, readyIncludeMessageText: true, requestIncludeMessageText: true,
                topics: { ready: true, permissionRequest: true, userActionRequest: true, connectedServiceAccountSwitch: true,
                    connectedServiceQuotaBlocked: true, connectedServiceQuotaRecovered: true } }] } });
        disposeHome = fixture.dispose;
        const { NotificationsSettingsView } = await import('./NotificationsSettingsView');
        const { refreshNotificationChannelCatalog } = await import('@/sync/engine/settings/notificationChannelCatalogEngine');
        const screen = await renderSettingsView(<NotificationsSettingsView />, { wrapper: ModalProvider });
        disposeScreen = screen.unmount;
        await act(async () => { await refreshNotificationChannelCatalog(fixture.scope); });
        expect(screen.findHostByTestId('settings-notifications-webhook-team-hook-row')).toBeNull();
        expect(fixture.readRaw().notificationChannelsV1).toHaveLength(1);
        expect(fixture.catalogWrites).toEqual([]);
        expect(fixture.secretPromotions).toEqual([]);
    });
    it.each(['notifications', 'troubleshooting'] as const)('does zero %s commits for unrelated Account preferences and keeps notification policy live', async entry => {
        let commits = 0;
        const fixture = await openCatalogScreen('builtin', false, undefined, () => { commits++; });
        let screen = fixture.screen;
        if (entry === 'troubleshooting') {
            await fixture.screen.unmount();
            const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
            const { PushNotificationTroubleshootingView } = await import('./PushNotificationTroubleshootingView');
            screen = await renderSettingsView(<InjectedAuthProvider credentials={null}>
                <React.Profiler id="push-troubleshooting" onRender={() => { commits++; }}>
                    <PushNotificationTroubleshootingView />
                </React.Profiler>
            </InjectedAuthProvider>);
            disposeScreen = screen.unmount;
        }
        commits = 0;
        await act(async () => {
            storage.getState().applySettingsLocal({ showLineNumbers: !storage.getState().settings.showLineNumbers });
        });
        expect(commits).toBe(0);
        const accountPushStatus = () => screen.findRowByTitle('settingsNotifications.pushTroubleshooting.status.accountSettingTitle')?.props.detail;
        const previousPushStatus = accountPushStatus();
        if (entry === 'troubleshooting') {
            expect(previousPushStatus).toBe('common.disabled');
            const policy = storage.getState().settings.attentionDeliveryPolicyV1;
            const encryptedOnly = readAccountNotificationPreference(policy, 'encryptedContentOnly') !== true;
            await act(async () => {
                storage.getState().applySettingsLocal({
                    attentionDeliveryPolicyV1: updateAccountNotificationPreference(policy, 'encryptedContentOnly', encryptedOnly),
                });
            });
            expect(readAccountNotificationPreference(storage.getState().settings.attentionDeliveryPolicyV1, 'encryptedContentOnly')).toBe(encryptedOnly);
            expect(accountPushStatus()).toBe(previousPushStatus);
            expect(commits).toBe(0);
        }
        await act(async () => {
            const policy = storage.getState().settings.attentionDeliveryPolicyV1;
            storage.getState().applySettingsLocal({ attentionDeliveryPolicyV1: { ...policy,
                channels: { ...policy.channels, expo_push: { ...policy.channels.expo_push, enabled: !policy.channels.expo_push.enabled } },
            } });
        });
        expect(commits).toBeGreaterThan(0);
        if (entry === 'troubleshooting') expect(accountPushStatus()).toBe('common.enabled');
    });

    it('updates the displayed local notifications switch without re-reading remote registration', async () => {
        let commits = 0;
        const fixture = await openCatalogScreen('builtin', false, undefined, () => { commits++; }, {
            followingEnabled: true,
            localSettings: { attentionDeviceOverridesV1: { enabled: true, localNotifications: { enabled: true } } },
        });
        const registrationReads = () => fixture.requests.filter(request => request.path === '/v1/push-tokens' && request.method === 'GET').length;
        const refresh = () => fixture.screen.findByTestId('settings-notifications-remote-refresh');
        const localSwitch = () => fixture.screen.findRow('settings-notifications-local-enabled')?.props.rightElement;
        await vi.waitFor(() => {
            expect(registrationReads()).toBeGreaterThan(0);
            expect(refresh()?.props.disabled).toBe(false);
            expect(localSwitch()?.props.value).toBe(true);
        });
        const readsBeforeUnrelatedWrites = registrationReads();
        commits = 0;
        for (let index = 0; index < 5; index++) {
            await act(async () => { await storage.getState().applyLocalSettings({ widgetFrameStyleBoard: index % 2 ? 'card' : 'plain' }); });
        }
        const unrelatedCommits = commits;
        const readsBeforeToggle = registrationReads();
        commits = 0;
        await act(async () => { localSwitch()?.props.onValueChange(false); });
        await vi.waitFor(() => {
            expect(storage.getState().localSettings.attentionDeviceOverridesV1.localNotifications.enabled).toBe(false);
            expect(localSwitch()?.props.value).toBe(false);
        });
        expect(commits).toBeGreaterThan(0);
        const localToggleReads = registrationReads() - readsBeforeToggle;

        const readsBeforeRefresh = registrationReads();
        await act(async () => { refresh()?.props.onPress(); });
        await vi.waitFor(() => {
            expect(registrationReads()).toBe(readsBeforeRefresh + 1);
            expect(refresh()?.props.disabled).toBe(false);
        });
        expect({ unrelatedCommits, unrelatedReads: readsBeforeToggle - readsBeforeUnrelatedWrites, localToggleReads })
            .toEqual({ unrelatedCommits: 0, unrelatedReads: 0, localToggleReads: 0 });
    });

    it('offers Send test and manual Retry without changing channel settings when its executor is unreachable', async () => {
        const webhook = WebhookNotificationChannelRecordV1Schema.parse({ v: 1, id: 'test-channel', kind: 'webhook',
            url: 'https://hooks.example.test/notify', signingSecretRef: null, topics: {} });
        const fixture = await restoreNotificationsSettingsCatalog({ accountId: 'notification-test-send',
            serverUrl: 'https://notification-test-send.example.test', rawSettings: {
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'notifications.webhooks.test': ['ui'] } },
            }, catalog: { status: 'present', record: { v: 1, channels: [webhook] } } });
        disposeHome = fixture.dispose;
        const { NotificationsSettingsView } = await import('./NotificationsSettingsView');
        const screen = await renderSettingsView(<NotificationsSettingsView />);
        disposeScreen = screen.unmount;
        const { refreshNotificationChannelCatalog } = await import('@/sync/engine/settings/notificationChannelCatalogEngine');
        await act(async () => { await refreshNotificationChannelCatalog(fixture.scope); });
        await act(async () => { screen.pressRow('settings-notifications-webhook-test-channel'); });
        const testId = 'settings-notifications-webhook-test-channel-test';
        expect(screen.findByTestId(testId)).toBeTruthy();
        await act(async () => { await screen.findByTestId(testId)?.props.onPress(); });
        await vi.waitFor(() => { expect(screen.findByTestId(`${testId}-retry`)).toBeTruthy(); });
        expect(screen.findRow('settings-notifications-webhook-test-channel-test-result-unreachable')).toBeTruthy();
        await act(async () => { await screen.findByTestId(`${testId}-retry`)?.props.onPress(); });
        expect(screen.findByTestId(`${testId}-retry`)).toBeTruthy();
        expect(fixture.readRecord().channels).toEqual([webhook]);
        expect(fixture.settingsWrites).toEqual([]);
        expect(fixture.pairedWrites).toEqual([]);
        expect(modalAlert).not.toHaveBeenCalled();
    });

    it('keeps URL and signing drafts on declined disclosure and departure, then discards only when accepted', async () => {
        const webhook = WebhookNotificationChannelRecordV1Schema.parse({ v: 1, id: 'webhook-primary', kind: 'webhook',
            url: 'https://hooks.example.test/notify', signingSecretRef: null, topics: {} });
        const fixture = await restoreNotificationsSettingsCatalog({ accountId: 'notification-navigation-draft',
            serverUrl: 'https://notification-navigation-draft.example.test', rawSettings: {},
            catalog: { status: 'present', record: { v: 1, channels: [webhook] } } });
        disposeHome = fixture.dispose;
        const { NotificationsSettingsView } = await import('./NotificationsSettingsView');
        const screen = await renderSettingsView(<NotificationsSettingsView />);
        disposeScreen = screen.unmount;
        const { refreshNotificationChannelCatalog } = await import('@/sync/engine/settings/notificationChannelCatalogEngine');
        await act(async () => { await refreshNotificationChannelCatalog(fixture.scope); });
        const urlId = 'settings-notifications-webhook-webhook-primary-url';
        const secretId = 'settings-notifications-webhook-webhook-primary-secret-input';
        await act(async () => { screen.pressRow('settings-notifications-webhook-webhook-primary'); });
        await act(async () => { screen.pressRow('settings-notifications-webhook-webhook-primary-edit'); });
        await act(async () => { screen.changeTextByTestId(urlId, 'https://draft.example.test/hook'); });
        await act(async () => { screen.pressRow('settings-notifications-webhook-webhook-primary-set-secret'); });
        await act(async () => { screen.changeTextByTestId(secretId, 'test-only-draft'); });
        const decide = async (style: 'cancel' | 'destructive') => {
            await act(async () => {
                const buttons = modalAlert.mock.lastCall?.[2] as ReadonlyArray<{ style: string; onPress: () => void }>;
                buttons.find(button => button.style === style)!.onPress();
            });
        };
        await act(async () => { screen.pressRow('settings-notifications-webhook-webhook-primary'); });
        expect(modalAlert).toHaveBeenCalled();
        await decide('cancel');
        expect(screen.findByTestId(urlId)?.props.value).toBe('https://draft.example.test/hook');
        expect(screen.findByTestId(secretId)?.props.value).toBe('test-only-draft');
        const depart = vi.fn();
        let departure: true | Promise<boolean> = true;
        await act(async () => { departure = runGuardedNavigation(depart); });
        await decide('cancel');
        expect(await departure).toBe(false);
        expect(depart).not.toHaveBeenCalled();
        await act(async () => { screen.pressRow('settings-notifications-webhook-webhook-primary'); });
        await decide('destructive');
        expect(screen.findByTestId(urlId)).toBeNull();
        expect(screen.findByTestId(secretId)).toBeNull();
        await act(async () => { screen.pressRow('settings-notifications-add-webhook'); });
        await act(async () => { screen.changeTextByTestId('settings-notifications-webhook-new-url', 'https://new-draft.example.test'); });
        await act(async () => { departure = runGuardedNavigation(depart); });
        await decide('cancel');
        expect(await departure).toBe(false);
        expect(screen.findByTestId('settings-notifications-webhook-new-url')?.props.value).toBe('https://new-draft.example.test');
        await act(async () => { departure = runGuardedNavigation(depart); });
        await decide('destructive');
        expect(await departure).toBe(true);
        expect(screen.findByTestId('settings-notifications-webhook-new-url')).toBeNull();
        expect(fixture.catalogWrites).toEqual([]);
        expect(fixture.secretPromotions).toEqual([]);
    });

    it('submits Enter and Add once, keeps later URL input and saves it against the acknowledged channel instead of adding another', async () => {
        const fixture = await openCatalogScreen('builtin', false, ActionsSettingsV1Schema.parse({ v: 1,
            actions: { 'notifications.webhooks.add': { approvalRequiredSurfaces: [] } },
            approvalWaivedSurfaces: { 'notifications.webhooks.add': ['ui'] },
        }));
        const editorId = 'settings-notifications-webhook-new-url';
        await act(async () => { fixture.screen.pressRow('settings-notifications-add-webhook'); });
        await act(async () => { fixture.screen.changeTextByTestId(editorId, 'https://submitted.example.test/hook'); });
        const write = fixture.deferNextCatalogWrite();
        const submit = fixture.screen.findByTestId(editorId)?.props.onSubmitEditing;
        const add = fixture.screen.findByTestId(`${editorId}-save`)?.props.onPress;
        expect(submit).toBeTypeOf('function');
        expect(add).toBeTypeOf('function');
        const submissions: Promise<unknown>[] = [];
        try {
            await act(async () => {
                submissions.push(submit(), add());
            });
            await write.started;
            await act(async () => { fixture.screen.changeTextByTestId(editorId, 'https://later.example.test/hook'); });
        } finally {
            write.release();
            await act(async () => { await Promise.all(submissions); });
        }
        expect(fixture.readRecord().channels.filter(channel => channel.kind === 'webhook')).toHaveLength(1);
        const acknowledged = fixture.readRecord().channels.find(channel => channel.kind === 'webhook');
        expect(acknowledged).toMatchObject({ url: 'https://submitted.example.test/hook' });
        if (!acknowledged) throw new Error('The creation did not acknowledge its channel');
        expect(fixture.screen.findByTestId(editorId)?.props.value).toBe('https://later.example.test/hook');
        await approveCatalogMutation(fixture, 'notifications.webhooks.update', () =>
            fixture.screen.findByTestId(`${editorId}-save`)?.props.onPress());
        expect(fixture.readRecord().channels.filter(channel => channel.kind === 'webhook')).toEqual([
            { ...acknowledged, url: 'https://later.example.test/hook' },
        ]);
        expect(fixture.catalogWrites.map(write => write.expectedRevision)).toEqual([3, 4]);
        expect(fixture.screen.findByTestId(editorId)).toBeNull();
        expect(fixture.settingsWrites).toEqual([]);
    });

    it('preserves later URL edits across acknowledgement, canceled approval and failed CAS, then saves the latest draft', async () => {
        const fixture = await openCatalogScreen('builtin');
        await act(async () => { fixture.screen.pressRow('settings-notifications-add-webhook'); });
        await act(async () => { fixture.screen.changeTextByTestId('settings-notifications-webhook-new-url', 'https://initial.example.test/hook'); });
        await approveCatalogMutation(fixture, 'notifications.webhooks.add', () =>
            fixture.screen.findByTestId('settings-notifications-webhook-new-url-save')?.props.onPress());
        const webhook = fixture.readRecord().channels.find(channel => channel.kind === 'webhook');
        if (!webhook) throw new Error('Expected the created webhook');
        const editorId = `settings-notifications-webhook-${webhook.id}-url`;
        await act(async () => { fixture.screen.pressRow(`settings-notifications-webhook-${webhook.id}-edit`); });
        await act(async () => { fixture.screen.changeTextByTestId(editorId, 'https://submitted.example.test/hook'); });
        await approveCatalogMutation(fixture, 'notifications.webhooks.update', () =>
            fixture.screen.findByTestId(`${editorId}-save`)?.props.onPress(), 'executed', async () => {
            await act(async () => { fixture.screen.changeTextByTestId(editorId, 'https://later.example.test/hook'); });
        });
        expect(fixture.screen.findByTestId(editorId)?.props.value).toBe('https://later.example.test/hook');
        const acknowledged = fixture.readRecord().channels.find(channel => channel.id === webhook.id);
        expect(acknowledged).toMatchObject({ url: 'https://submitted.example.test/hook' });
        await approveCatalogMutation(fixture, 'notifications.webhooks.update', () =>
            fixture.screen.findByTestId(`${editorId}-save`)?.props.onPress(), 'canceled');
        expect(fixture.screen.findByTestId(editorId)?.props.value).toBe('https://later.example.test/hook');
        expect(fixture.readRecord().channels.find(channel => channel.id === webhook.id)).toEqual(acknowledged);
        modalAlert.mockReset();
        fixture.refuseCatalogWrites('conflict');
        await approveCatalogMutation(fixture, 'notifications.webhooks.update', () =>
            fixture.screen.findByTestId(`${editorId}-save`)?.props.onPress(), 'failed');
        expect(fixture.screen.findByTestId(editorId)?.props.value).toBe('https://later.example.test/hook');
        expect(fixture.readRecord().channels.find(channel => channel.id === webhook.id)).toEqual(acknowledged);
        modalAlert.mockReset();
        fixture.refuseCatalogWrites(null);
        await approveCatalogMutation(fixture, 'notifications.webhooks.update', () =>
            fixture.screen.findByTestId(`${editorId}-save`)?.props.onPress());
        expect(fixture.readRecord().channels.find(channel => channel.id === webhook.id)).toEqual({ ...acknowledged, url: 'https://later.example.test/hook' });
        expect(fixture.catalogWrites.map(write => write.expectedRevision)).toEqual([3, 4, 5]);
        expect(fixture.screen.findByTestId(editorId)).toBeNull();
    });

    it('keeps later signing input while the Resource HTTP transaction acknowledges the submitted secret', async () => {
        // Explicit user policy permits this Action on UI. Ask-first signing is
        // separately blocked by required-secret observation admission (Main).
        const fixture = await openCatalogScreen('builtin', false, ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'notifications.webhooks.signingSecret.set': ['ui'] } }));
        await act(async () => { fixture.screen.pressRow('settings-notifications-add-webhook'); });
        await act(async () => { fixture.screen.changeTextByTestId('settings-notifications-webhook-new-url', 'https://signed.example.test/hook'); });
        await approveCatalogMutation(fixture, 'notifications.webhooks.add', () =>
            fixture.screen.findByTestId('settings-notifications-webhook-new-url-save')?.props.onPress());
        const webhook = fixture.readRecord().channels.find(channel => channel.kind === 'webhook');
        if (!webhook) throw new Error('Expected the created webhook');
        const inputId = `settings-notifications-webhook-${webhook.id}-secret-input`;
        const saveId = `settings-notifications-webhook-${webhook.id}-secret-save`;
        await act(async () => { fixture.screen.pressRow(`settings-notifications-webhook-${webhook.id}-set-secret`); });
        await act(async () => { fixture.screen.changeTextByTestId(inputId, 'test-only-submitted-secret'); });
        const response = fixture.deferNextSecretPromotion();
        let operation: Promise<unknown> | undefined;
        await act(async () => { operation = Promise.resolve(fixture.screen.findByTestId(saveId)?.props.onPress());
            pendingCatalogOperation = operation; });
        try {
            const submitted = await response.started;
            expect(submitted.storedContent).toMatchObject({ t: 'plain', v: { value: 'test-only-submitted-secret' } });
            expect(fixture.secretPromotions).toEqual([]);
            await act(async () => { fixture.screen.changeTextByTestId(inputId, 'test-only-later-secret'); });
        } finally { response.release(); }
        await act(async () => { await operation; });
        pendingCatalogOperation = undefined;
        expect(fixture.secretPromotions[0]?.storedContent).toMatchObject({ t: 'plain', v: { value: 'test-only-submitted-secret' } });
        expect(fixture.screen.findByTestId(inputId)?.props.value).toBe('test-only-later-secret');
        fixture.refuseCatalogWrites('conflict');
        await act(async () => { await fixture.screen.findByTestId(saveId)?.props.onPress(); });
        expect(fixture.secretPromotions).toHaveLength(1);
        expect(fixture.screen.findByTestId(inputId)?.props.value).toBe('test-only-later-secret');
        fixture.refuseCatalogWrites(null);
        modalAlert.mockReset();
        await act(async () => { await fixture.screen.findByTestId(saveId)?.props.onPress(); });
        expect(fixture.secretPromotions.map(input => input.notificationChannelMutation?.expectedRevision)).toEqual([4, 5]);
        expect(fixture.secretPromotions[1]?.storedContent).toMatchObject({ t: 'plain', v: { value: 'test-only-later-secret' } });
        expect(fixture.readRecord().channels.find(channel => channel.id === webhook.id)).toMatchObject({
            signingSecretRef: formatSharedSavedSecretRefV1(fixture.secretPromotions[1]!.resourceId),
        });
        expect(fixture.screen.findByTestId(inputId)).toBeNull();
        expect(fixture.settingsWrites).toEqual([]);
    });

    it('clears a stored signing Resource reference through the approved Action without creating material or changing raw Settings', async () => {
        const webhook = WebhookNotificationChannelRecordV1Schema.parse({ v: 1, id: 'webhook-signed', kind: 'webhook',
            enabled: true, url: 'https://hooks.example.test/signed', topics: {},
            readyIncludeMessageText: false, requestIncludeMessageText: false,
            signingSecretRef: formatSharedSavedSecretRefV1('24683d18-f5a1-4e0a-bb2c-5f0fd97b6155') });
        const raw = { futurePreference: { retained: true }, actionsSettingsV1: catalogApprovalSettings };
        const fixture = await restoreNotificationsSettingsCatalog({ accountId: 'notification-clear-existing',
            serverUrl: 'https://notification-clear-existing.example.test', rawSettings: raw,
            catalog: { status: 'present', record: { v: 1, channels: [webhook] } } });
        disposeHome = fixture.dispose;
        const { NotificationsSettingsView } = await import('./NotificationsSettingsView');
        const screen = await renderSettingsView(<NotificationsSettingsView />, { wrapper: ModalProvider });
        disposeScreen = screen.unmount;
        const { refreshNotificationChannelCatalog } = await import('@/sync/engine/settings/notificationChannelCatalogEngine');
        await act(async () => { await refreshNotificationChannelCatalog(fixture.scope); });
        await act(async () => { screen.pressRow('settings-notifications-webhook-webhook-signed'); });
        await approveCatalogMutation({ ...fixture, screen }, 'notifications.webhooks.signingSecret.clear', () =>
            screen.findRow('settings-notifications-webhook-webhook-signed-clear-secret')?.props.onPress());
        await vi.waitFor(() => { expect(fixture.readRecord().channels).toEqual([{ ...webhook, signingSecretRef: null }]); });
        expect(screen.findRow('settings-notifications-webhook-webhook-signed-clear-secret')).toBeNull();
        expect(fixture.readRaw()).toEqual(raw);
        expect(fixture.settingsWrites).toEqual([]);
        expect(fixture.pairedWrites).toEqual([]);
        expect(fixture.requests.filter(request => request.method !== 'GET'
            && request.path.startsWith('/v1/account/saved-secrets/'))).toEqual([]);
    });

    it('keeps ordinary webhook creation, URL edits and removal on catalog authority without changing finite preferences', async () => {
        const fixture = await openCatalogScreen('builtin');
        const rawBefore = structuredClone(fixture.readRaw());
        const settingsWritesBefore = fixture.settingsWrites.length;
        await act(async () => { fixture.screen.pressRow('settings-notifications-add-webhook'); });
        await act(async () => { fixture.screen.changeTextByTestId('settings-notifications-webhook-new-url', 'ftp://hooks.example.test/notify'); });
        await act(async () => { await fixture.screen.findAllByTestId('settings-notifications-webhook-new-url-save')[0]?.props.onPress(); });
        expect(fixture.readRecord().channels).toHaveLength(1);
        expect(fixture.screen.findByTestId('settings-notifications-webhook-new-url.error')).toBeTruthy();
        await act(async () => { fixture.screen.changeTextByTestId('settings-notifications-webhook-new-url', ' https://hooks.example.test/notify '); });
        await approveCatalogMutation(fixture, 'notifications.webhooks.add', () => fixture.screen.findAllByTestId('settings-notifications-webhook-new-url-save')[0]?.props.onPress());
        const webhook = fixture.readRecord().channels.find(channel => channel.kind === 'webhook');
        expect(webhook).toBeTruthy();
        if (!webhook) throw new Error('The actual catalog did not admit the webhook');
        expect(webhook).toMatchObject({ url: 'https://hooks.example.test/notify', signingSecretRef: null });
        expect(fixture.screen.findByTestId('settings-notifications-webhook-new-url')).toBeNull();
        const editorId = `settings-notifications-webhook-${webhook.id}-url`;
        await act(async () => { fixture.screen.pressRow(`settings-notifications-webhook-${webhook.id}-edit`); });
        await act(async () => { fixture.screen.changeTextByTestId(editorId, 'https://replacement.example.test/hook'); });
        await approveCatalogMutation(fixture, 'notifications.webhooks.update', () => fixture.screen.findAllByTestId(`${editorId}-save`)[0]?.props.onPress());
        expect(fixture.readRecord().channels.find(channel => channel.id === webhook.id)).toEqual({ ...webhook, url: 'https://replacement.example.test/hook' });
        await approveCatalogMutation(fixture, 'notifications.webhooks.remove', () => fixture.screen.findRow(`settings-notifications-webhook-${webhook.id}-delete`)?.props.onPress());
        await vi.waitFor(() => { expect(fixture.readRecord().channels).toHaveLength(1); });
        expect(fixture.readRaw()).toEqual(rawBefore);
        expect(fixture.settingsWrites).toHaveLength(settingsWritesBefore);
        expect(fixture.pairedWrites).toEqual([]);
    });

    it('retires signing drafts through real Account changes and explicit cancellation without saving secret material', async () => {
        const fixture = await openCatalogScreen('builtin');
        const webhook = WebhookNotificationChannelRecordV1Schema.parse({ v: 1, id: 'webhook-primary',
            kind: 'webhook', enabled: true, url: 'https://hooks.example.test/notify', signingSecretRef: null,
            topics: { ready: true, permissionRequest: true, userActionRequest: true },
            readyIncludeMessageText: false, requestIncludeMessageText: false });
        const raw = fixture.readRaw();
        await fixture.dispose();
        const homeA = await restoreNotificationsSettingsCatalog({ accountId: 'draft-account-a',
            serverUrl: 'https://notification-draft.example.test', rawSettings: raw,
            catalog: { status: 'present', record: { v: 1, channels: [webhook] } } });
        disposeHome = homeA.dispose;
        const { refreshNotificationChannelCatalog } = await import('@/sync/engine/settings/notificationChannelCatalogEngine');
        await act(async () => { await refreshNotificationChannelCatalog(homeA.scope); });
        const inputId = 'settings-notifications-webhook-webhook-primary-secret-input';
        const openSecret = async () => {
            await act(async () => { fixture.screen.pressRow('settings-notifications-webhook-webhook-primary'); });
            await act(async () => { fixture.screen.pressRow('settings-notifications-webhook-webhook-primary-set-secret'); });
        };
        await openSecret();
        await act(async () => { fixture.screen.changeTextByTestId(inputId, 'discard-on-account-change'); });
        await act(async () => {
            await homeA.dispose();
            const homeB = await restoreNotificationsSettingsCatalog({ accountId: 'draft-account-b',
                serverUrl: 'https://notification-draft.example.test', rawSettings: raw,
                catalog: { status: 'present', record: { v: 1, channels: [webhook] } } });
            disposeHome = homeB.dispose;
            await refreshNotificationChannelCatalog(homeB.scope);
        });
        expect(fixture.screen.findByTestId(inputId)).toBeNull();
        await openSecret();
        expect(fixture.screen.findByTestId(inputId)?.props.value).toBe('');
        await act(async () => { fixture.screen.changeTextByTestId(inputId, 'discard-on-cancel'); });
        await act(async () => { fixture.screen.pressRow('settings-notifications-webhook-webhook-primary-secret-cancel'); });
        expect(fixture.screen.findByTestId(inputId)).toBeNull();
        await act(async () => { fixture.screen.pressRow('settings-notifications-webhook-webhook-primary-set-secret'); });
        expect(fixture.screen.findByTestId(inputId)?.props.value).toBe('');
        expect(homeA.readRecord().channels).toEqual([webhook]);
        expect(homeA.pairedWrites).toEqual([]);
    });

    it('displays Account preferences after loading a built-in endpoint with old values', async () => {
        const fixture = await openCatalogScreen('builtin', true);
        const { refreshNotificationChannelCatalog } = await import('@/sync/engine/settings/notificationChannelCatalogEngine');
        const { getNotificationChannelCatalogValue } = await import('@/sync/store/settings/notificationChannelCatalogSnapshot');
        await act(async () => { await refreshNotificationChannelCatalog(fixture.scope); });
        expect(getNotificationChannelCatalogValue(fixture.scope)).toMatchObject({ status: 'ready', stale: false,
            channels: [{ enabled: false, topics: { permissionRequest: false, userActionRequest: false }, requestIncludeMessageText: false }] });
        expect(readAccountNotificationPreference(fixture.policy, 'permission_request')).toBe(true);
        expect(readAccountNotificationPreference(fixture.policy, 'requestPreview')).toBe(true);
        expect(fixture.readRecord().channels[0]).toMatchObject({ enabled: false,
            topics: { permissionRequest: false, userActionRequest: false }, requestIncludeMessageText: false });
        const { typesPermissionRequests, typesUserActions, typesRequestPreview } = NOTIFICATIONS_SETTINGS.settings;
        for (const setting of [typesPermissionRequests, typesUserActions, typesRequestPreview]) {
            expect(catalogControl(fixture.screen, setting).value).toBe(true);
        }
    });

    it('re-enables the imported disabled builtin through existing controls without loosening unrelated policy or raw siblings', async () => {
        const fixture = await openCatalogScreen('builtin');
        const originalTopics = fixture.readRecord().channels[0]?.topics;
        const settings = NOTIFICATIONS_SETTINGS.settings;
        await setControl(fixture, settings.pushEnabled, true, 'executed', 'notifications.push.permission.request');
        expect(modalAlert.mock.calls).toEqual([]);
        expect(fixture.pairedWrites).not.toHaveLength(0);
        expect(fixture.readRecord().channels[0]).toMatchObject({ enabled: true,
            topics: { ready: false, permissionRequest: false, userActionRequest: false,
                connectedServiceAccountSwitch: false, connectedServiceQuotaBlocked: false, connectedServiceQuotaRecovered: false },
            readyIncludeMessageText: false, requestIncludeMessageText: false,
        });
        expect(storage.getState().settings.attentionDeliveryPolicyV1.channels.expo_push.enabled).toBe(true);
        expect(catalogControl(fixture.screen, settings.pushEnabled).value).toBe(true);
        await setControl(fixture, settings.typesReady, true);
        await setControl(fixture, settings.typesPermissionRequests, true);
        await setControl(fixture, settings.typesUserActions, true);
        await setControl(fixture, settings.typesReadyPreview, true);
        await setControl(fixture, settings.typesRequestPreview, true);
        expect(fixture.readRecord().channels).toEqual([expect.objectContaining({ id: BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID,
            enabled: true, topics: { ...originalTopics, ready: true, permissionRequest: true, userActionRequest: true,
                connectedServiceAccountSwitch: false, connectedServiceQuotaBlocked: false, connectedServiceQuotaRecovered: false },
            readyIncludeMessageText: true, requestIncludeMessageText: true,
        })]);
        const raw = fixture.readRaw();
        const policy = accountSettingsParse(raw).attentionDeliveryPolicyV1;
        expect(policy.channels.expo_push.enabled).toBe(true);
        expect(policy.channels.webhook).toEqual(fixture.policy.channels.webhook);
        expect(policy.events.ready.previewBehavior).toBe('status_only');
        expect(policy.privacy).toEqual(fixture.policy.privacy);
        expect(resolveAttentionDeliveryPolicyDecision({ policy, event: 'ready', channel: 'expo_push', now: new Date(0) }).previewBehavior).toBe('include_preview');
        expect(raw.futurePreference).toEqual({ retained: 'opaque sibling' });
        expect(raw.sessionRemoteAlertsEnabled).toBe(true);
        expect(fixture.pairedWrites).not.toHaveLength(0);
    });

    it('saves three rapid presses from one browser in order, and displays a double press before either write settles', async () => {
        const fixture = await openCatalogScreen('builtin', false, ActionsSettingsV1Schema.parse({ v: 1,
            actions: { 'notifications.expoPush.update': { approvalRequiredSurfaces: [] } },
            approvalWaivedSurfaces: { 'notifications.expoPush.update': ['ui'] },
        }), undefined, { pushInitiallyEnabled: true });
        const { typesReady, typesPermissionRequests, typesUserActions } = NOTIFICATIONS_SETTINGS.settings;
        const controls = [typesReady, typesPermissionRequests, typesUserActions];
        const displayed = () => controls.map(setting => catalogControl(fixture.screen, setting).value);
        const press = async (setting: SettingRef) => {
            const row = fixture.screen.findAllByType(SettingRow).find(candidate => candidate.props.setting.anchor === setting.anchor);
            const button = row?.findAll(node => typeof node.type === 'string' && node.props.role === 'switch'
                && typeof node.props.onPress === 'function')[0];
            if (!button) throw new Error(`Missing switch press target for ${setting.anchor}`);
            await act(async () => { button.props.onPress({}); });
        };
        const first = fixture.deferNextCatalogWrite();
        let whileSaving: ReturnType<typeof displayed>;
        try {
            await press(typesReady);
            await first.started;
            await press(typesPermissionRequests);
            await press(typesUserActions);
            whileSaving = displayed();
        } finally {
            first.release();
        }
        await act(async () => {
            await vi.waitFor(() => expect(fixture.readRecord().channels[0]?.topics)
                .toMatchObject({ ready: true, permissionRequest: true, userActionRequest: true }));
        });
        expect(fixture.catalogWrites.map(write => [write.expectedRevision, write.settingsMutation?.expectedSettingsVersion]))
            .toEqual([[3, 7], [4, 8], [5, 9]]);
        expect(whileSaving).toEqual([true, true, true]);

        const double = fixture.deferNextCatalogWrite();
        try {
            await press(typesReady);
            await double.started;
            expect(displayed()).toEqual([false, true, true]);
            await press(typesReady);
            expect(displayed()).toEqual([true, true, true]);
        } finally {
            double.release();
        }
        await act(async () => {
            await vi.waitFor(() => expect(fixture.catalogWrites).toHaveLength(5));
        });
        expect(fixture.readRecord().channels[0]?.topics).toMatchObject({ ready: true, permissionRequest: true, userActionRequest: true });
        expect(modalAlert).not.toHaveBeenCalled();
    });

    it('explains a Settings conflict and keeps the saved notification type visible', async () => {
        const fixture = await openCatalogScreen('builtin');
        const setting = NOTIFICATIONS_SETTINGS.settings.typesReady;
        fixture.refuseCatalogWrites('settings-conflict');

        await setControl(fixture, setting, true, 'failed');

        expect(modalAlert).toHaveBeenLastCalledWith('common.error', 'settings.writeConcurrentChange');
        expect(catalogControl(fixture.screen, setting).value).toBe(false);
        expect(fixture.readRecord().channels[0]?.topics.ready).toBe(false);

        fixture.refuseCatalogWrites(null);
        modalAlert.mockClear();
        await setControl(fixture, setting, true);
        expect(catalogControl(fixture.screen, setting).value).toBe(true);
    });

    it.each(['empty', 'deleted'] as const)('does not reseed %s membership or report a finite preference write when the builtin is not admitted', async membership => {
        const fixture = await openCatalogScreen(membership);
        await setControl(fixture, NOTIFICATIONS_SETTINGS.settings.pushEnabled, true, 'failed');
        expect(fixture.readRecord().channels).toEqual([]);
        expect(accountSettingsParse(fixture.readRaw()).attentionDeliveryPolicyV1.channels.expo_push.enabled).toBe(false);
        expect(storage.getState().settings.attentionDeliveryPolicyV1.channels.expo_push.enabled).toBe(false);
        expect(fixture.pairedWrites).toEqual([]);
    });

    it('saves the first push choice on an Account with no channel row after approval', async () => {
        const fixture = await openCatalogScreen('absent');
        expect(fixture.readRecord().channels).toEqual([]);
        expect(fixture.catalogWrites).toEqual([]);
        expect(fixture.settingsWrites).toEqual([]);
        expect(fixture.pairedWrites).toEqual([]);

        const setting = NOTIFICATIONS_SETTINGS.settings.pushEnabled;
        await setControl(fixture, setting, true, 'executed', 'notifications.push.permission.request');

        expect(fixture.readRecord().channels).toEqual([expect.objectContaining({
            id: BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID, enabled: true,
        })]);
        expect(fixture.catalogWrites).toEqual([expect.objectContaining({ expectedRevision: 'absent' })]);
        expect(fixture.pairedWrites).toHaveLength(1);
        expect(fixture.settingsWrites).toEqual([]);
        expect(accountSettingsParse(fixture.readRaw()).attentionDeliveryPolicyV1.channels.expo_push.enabled).toBe(true);
        expect(storage.getState().settings.attentionDeliveryPolicyV1.channels.expo_push.enabled).toBe(true);
        expect(catalogControl(fixture.screen, setting).value).toBe(true);
        expect(modalAlert).not.toHaveBeenCalled();
    });
});
