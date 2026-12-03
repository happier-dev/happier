import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { renderSettingsView as renderBaseSettingsView, standardCleanup } from '@/dev/testkit';
import 'fake-indexeddb/auto';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { storage } from '@/sync/domains/state/storageStore';
import { settingsDefaults, settingsParse, type Settings } from '@/sync/domains/settings/settings';
import { localSettingsParse } from '@/sync/domains/settings/localSettings';
import { commitPreferredLanguage } from '@/text/preferredLanguage';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import {
    resetSessionSettingsEntryState,
} from './sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;


installDisconnectedServerSocketBoundary();
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { Item } = await import('@/components/ui/lists/Item');
const initialStorage = storage.getState();
let account: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | undefined;

async function renderSettingsView(element: React.ReactElement, options?: Parameters<typeof renderBaseSettingsView>[1]) {
    if (!account) {
        const fixture = Object.fromEntries(Object.entries(settingsDefaults).map(([key, value]) => [
            key, readSessionSettingFixture(key) ?? value,
        ]));
        const features = createRootLayoutFeaturesResponse();
        for (const featureId of ['sessions', 'sessions.folders'] as const) {
            if (!tryWriteServerEnabledBitInPlace(features, featureId, true)) throw new Error(`Missing fixture feature ${featureId}`);
        }
        account = await createSecretSettingsTestHarness({ features, settings: settingsParse({ ...fixture,
            featureToggles: { 'sessions.folders': true }, experiments: true,
        }), sharedEnabled: false });
        storage.setState({ localSettings: localSettingsParse({ sessionsRightPaneDefaultOpen: false, uiMultiPanePanelsEnabled: true }) });
    }
    const credentials = account.credentials;
    const { ModalProvider } = await import('@/modal');
    const wrapper = ({ children }: React.PropsWithChildren) => (
        <InjectedAuthProvider credentials={credentials}><ModalProvider>{children}</ModalProvider></InjectedAuthProvider>
    );
    return renderBaseSettingsView(element, { ...options, wrapper });
}

async function expectPersistedSettings(delta: Partial<Settings>) {
    await vi.waitFor(() => expect(storage.getState().settings).toMatchObject(delta));
    await vi.waitFor(() => expect(account?.persistedSettings, JSON.stringify(account?.settingsWrites.map(write => {
        const record = write as { expectedVersion?: number; content?: { t?: string; v?: Record<string, unknown> } };
        return { expectedVersion: record.expectedVersion, layout: record.content?.v?.sessionListLayoutV1,
            attention: record.content?.v?.sessionListAttentionPlacementV1 };
    }))).toMatchObject(delta));
}

const translation = vi.hoisted(() => ({ prefix: 'en' }));

await vi.hoisted(async () => {
    const { installSessionSettingsEntryModuleMocks } = await import('./sessionSettingsEntryTestHelpers');
    installSessionSettingsEntryModuleMocks({
        modalModule: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module,
        textModule: async () => {
            const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
            return createTextModuleMock({
                translate: (key: string) => `${translation.prefix}:${key}`,
                translateLoose: (key: string) => `${translation.prefix}:${key}`,
                getPreferredLanguage: () => translation.prefix,
            });
        },
    });
});

/** The Account settings this screen reads, with the setter each test observes; `undefined` when not fixed here. */
function readSessionSettingFixture(key: string): unknown {
    if (key === 'sessionTagsEnabled') return true;
    if (key === 'sessionListIdentityDisplay') return 'agentLogo';
    if (key === 'sessionHeaderIdentityDisplay') return 'avatar';
    if (key === 'sessionListActiveColorModeV1') return 'activityAndAttention';
    if (key === 'sessionListAttentionPlacementV1') return 'both';
    if (key === 'sessionListLayoutV1') return 'projects';
    if (key === 'workspaceFaviconsEnabled') return true;
    if (key === 'hideInactiveSessions') return false;
    if (key === 'agentInputActionBarLayout') return 'auto';
    if (key === 'agentInputChipDensity') return 'auto';
    if (key === 'alwaysShowContextSize') return false;
    if (key === 'sessionUseTmux') return false;
    if (key === 'sessionTmuxSessionName') return 'happy';
    if (key === 'sessionTmuxIsolated') return true;
    if (key === 'sessionTmuxTmpDir') return null;
    if (key === 'sessionMessageSendMode') return 'agent_queue';
    if (key === 'sessionBusySteerSendPolicy') return 'steer_immediately';
    if (key === 'agentInputEnterToSend') return true;
    if (key === 'agentInputHistoryScope') return 'perSession';
    if (key === 'terminalConnectLegacySecretExportEnabled') return false;
    if (key === 'sessionReplayEnabled') return false;
    if (key === 'sessionReplayStrategy') return 'recent_messages';
    if (key === 'sessionReplayRecentMessagesCount') return 250;
    if (key === 'sessionReplayMaxSeedChars') return 120000;
    if (key === 'sessionReplaySummaryRunnerV1') return null;
    if (key === 'usageLimitRecoverySettingsV1') return { v: 1, mode: 'ask' };
    return undefined;
}


afterEach(async () => {
    standardCleanup();
    await account?.dispose();
    account = undefined;
    storage.setState(initialStorage, true);
    resetSessionSettingsEntryState();
    translation.prefix = 'en';
    commitPreferredLanguage('en');
});

describe('Session list settings', () => {
    it('previews without a write, discards a canceled draft, and applies one combined layout edit', async () => {
        const { default: SessionSettingsScreen } = await import('../../../../app/(app)/settings/session');
        const { SessionRowLayoutPreview } = await import('@/components/sessions/shell/row/SessionRowLayoutPreview');
        const { SessionListIdentity } = await import('@/components/sessions/shell/SessionListIdentity');
        const { SelectionTiles } = await import('@/components/ui/forms/SelectionTiles');
        const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const { SelectionListFilterChip } = await import('@/components/ui/selectionList/SelectionListFilterChips');
        const { SessionRowLayoutEditor } = await import('@/components/sessions/shell/row/SessionRowLayoutEditor');
        const screen = await renderSettingsView(<SessionSettingsScreen />);
        const open = () => act(async () => {
            await screen.findAllByType(Item).find(node => node.props.title === 'en:sessionRowLayout.title')!.props.onPress();
        });
        const presets = () => screen.findAllByType(SelectionTiles).find(node => node.props.testIdPrefix === 'session-row-layout-preset')!;
        const choosePreset = (preset: string) => act(async () => { presets().props.onChange(preset); });
        const preview = () => screen.findAllByType(SessionRowLayoutPreview).find(node => node.props.layout.preset === presets().props.value)?.props.layout;
        const choose = (title: string, value: string) => act(async () => {
            screen.findAllByType(SegmentedChoiceItem).find(node => node.props.title === title)!.props.onChange(value);
        });
        // Custom's lanes draw each slot as a chip; choosing a line moves the slot there.
        const place = (title: string, lane: string) => act(async () => {
            screen.findAllByType(SelectionListFilterChip).find(node => node.props.filter.label === title)!.props.filter.onChange(lane);
        });
        // The card's close control: it leaves without saving, as Cancel did.
        const close = () => act(async () => { screen.findAllByType(SessionRowLayoutEditor)[0]!.props.onClose(); });
        const press = (title: string) => act(async () => {
            screen.findAllByType(RoundButton).find(node => node.props.title === title)!.props.onPress();
        });
        await open();
        expect(preview()).toEqual({ preset: 'calm' });
        const previewMarks = () => screen.findAllByType(SessionListIdentity)
            .filter(node => node.props.testID === 'session-row-layout-preview-mark');
        expect(previewMarks().length).toBeGreaterThan(0);
        await choosePreset('detailed');
        expect(preview()?.preset).toBe('detailed');
        expect(account?.settingsWrites).toHaveLength(0);
        await close();
        await open();
        expect(preview()).toEqual({ preset: 'calm' });

        await choosePreset('custom');
        await place('en:settingsSession.sessionList.tagsTitle', 'middle');
        await choose('en:settingsSession.sessionList.leadingMarkTitle', 'none');
        const words = screen.findAllByType(Item).find(node => node.props.title === 'en:settingsSession.sessionList.statusWordsTitle');
        await act(async () => words?.props.rightElement.props.onValueChange(true));
        expect(screen.findAllByType(SessionRowLayoutPreview)[0]?.props).toMatchObject({ mark: 'none', words: true });
        expect(previewMarks()).toHaveLength(0);
        expect(screen.findByTestId('session-row-layout-preview-status-word')).not.toBeNull();
        const rowLayout = preview();
        expect(rowLayout).toMatchObject({ preset: 'custom', custom: { middle: expect.arrayContaining(['tags']) } });
        expect(account?.settingsWrites).toHaveLength(0);
        await press('en:common.done');
        await expectPersistedSettings({ collectionDisplayPreferencesV1: { sessionWork: { rowLayout } },
            sessionListIdentityDisplay: 'none', sessionListStatusWords: true, sessionTagsEnabled: true });
        expect(account?.settingsWrites).toHaveLength(1);
        await open();
        await press('en:common.done');
        expect(account?.settingsWrites).toHaveLength(1);
    });

    it('persists all background-work attention choices through the declared setting', async () => {
        const mod = await import('../../../../app/(app)/settings/session');
        const screen = await renderSettingsView(React.createElement(mod.default));
        const dropdown = () => screen.findAllByType(DropdownMenu).find(node =>
            node.props.itemTrigger?.itemProps?.testID === 'settings-session-backgroundWorkAttentionMode-trigger');
        expect(dropdown()).toBeTruthy();
        expect(dropdown()!.props.selectedId).toBe('keepWorking');
        expect(dropdown()!.props.items.map((item: { id: string }) => item.id)).toEqual(['keepWorking', 'keepWorkingUnread', 'showUnread']);
        for (const value of ['keepWorkingUnread', 'showUnread', 'keepWorking'] as const) {
            await act(async () => { dropdown()!.props.onSelect(value); });
            await expectPersistedSettings({ sessionListBackgroundWorkAttentionModeV1: value });
            expect(dropdown()!.props.selectedId).toBe(value);
        }
    });

    it('has no retired folder-sort control and does not rewrite organization on mount', async () => {
        const mod = await import('../../../../app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;

        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));
        const dropdowns = screen.findAllByType(DropdownMenu);
        const folderSortDropdown = dropdowns.find((node: any) => node.props?.itemTrigger?.itemProps?.testID === 'settings-session-sessionListFolderSortMode-trigger');
        expect(folderSortDropdown).toBeUndefined();
        expect(account?.settingsWrites).toEqual([]);
    });

    it('retains favicons without retired animation, indicator, path or machine-subtitle controls', async () => {
        const mod = await import('../../../../app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;

        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));
        const dropdowns = screen.findAllByType(DropdownMenu);
        expect(screen.findAllByType(Item).some(node =>
            node.props.testID === 'settings-session-workingStatusAnimatedText-item')).toBe(false);
        expect(dropdowns.find(node => node.props.itemTrigger?.itemProps?.testID ===
            'settings-session-workingIndicator-trigger')).toBeUndefined();
        expect(account?.settingsWrites).toEqual([]);
        const workspaceNameDropdown = dropdowns.find((node: any) =>
            node.props?.itemTrigger?.itemProps?.testID === 'settings-session-workspacePathDisplay-trigger');
        expect(workspaceNameDropdown).toBeUndefined();

        const faviconItem = screen.findAllByType(Item).find((node: any) =>
            node.props?.title === 'en:settingsSession.sessionList.workspaceFaviconsTitle');
        expect(faviconItem).toBeTruthy();
        await act(async () => {
            faviconItem!.props.onPress();
        });
        await expectPersistedSettings({ workspaceFaviconsEnabled: false });


    });

    it('exposes the session list active color mode selector', async () => {
        const mod = await import('../../../../app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;

        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));
        const dropdowns = screen.findAllByType(DropdownMenu);
        const activeColorDropdown = dropdowns.find((node: any) =>
            node.props?.itemTrigger?.itemProps?.testID === 'settings-session-sessionListActiveColorMode-trigger');
        expect(activeColorDropdown).toBeTruthy();
        expect(activeColorDropdown?.props?.selectedId).toBe('activityAndAttention');
        expect(activeColorDropdown?.props?.itemTrigger?.title).toBe('en:settingsSession.sessionList.activeColorTitle');
        expect(activeColorDropdown?.props?.items?.map((item: any) => item.id)).toEqual(['activityAndAttention', 'attentionOnly', 'allActive']);

        await act(async () => {
            activeColorDropdown!.props.onSelect('attentionOnly');
        });

        await expectPersistedSettings({ sessionListActiveColorModeV1: 'attentionOnly' });
    });

    it('chooses where Needs you and Working sit with one set of visual tiles', async () => {
        const { SelectionTiles } = await import('@/components/ui/forms/SelectionTiles');
        const mod = await import('../../../../app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;

        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));
        expect(screen.findAllByType(DropdownMenu).some((node: any) => /attentionPromotionMode|workingPlacementMode/
            .test(String(node.props?.itemTrigger?.itemProps?.testID)))).toBe(false);
        const placement = screen.findAllByType(SelectionTiles).find((node: any) =>
            node.props.testIdPrefix === 'settings-session-attentionPromotionMode');
        expect(placement?.props.variant).toBe('visual');
        expect(placement?.props.value).toBe('attention:both');
        expect(placement?.props.options.map((option: any) => option.id)).toEqual(['attention:both', 'attention:top', 'attention:inPlace']);

        await act(async () => { placement!.props.onChange('attention:inPlace'); });

        await expectPersistedSettings({ sessionListAttentionPlacementV1: 'inPlace' });
    });

    it('offers all layout previews as visible choices and applies the canonical atomic settings delta', async () => {
        const mod = await import('../../../../app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;

        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));
        const layoutRow = screen.findByTestId('settings-session-sessionListLayout');
        expect(layoutRow).not.toBeNull();
        const picker = screen;
        const projects = picker.findByTestId('settings-session-sessionListLayout:layout:projects');
        const recent = picker.findByTestId('settings-session-sessionListLayout:layout:recent_activity');
        const activeInactive = picker.findByTestId('settings-session-sessionListLayout:layout:active_inactive');
        expect(projects?.props.accessibilityRole).toBe('radio');
        expect(recent?.props.accessibilityRole).toBe('radio');
        expect(activeInactive).toBeNull();
        expect(projects?.props['aria-checked']).toBe(true);
        expect(recent?.props['aria-checked']).toBe(false);

        await picker.pressByTestIdAsync('settings-session-sessionListLayout:layout:recent_activity');

        await expectPersistedSettings({
            sessionListLayoutV1: 'recent_activity',
        });
        expect(account?.settingsWrites).toHaveLength(1);
        expect(account?.settingsWrites[0]).toMatchObject({ expectedVersion: 1, content: { t: 'plain', v: {
            sessionListLayoutV1: 'recent_activity',
        } } });
    });
});
