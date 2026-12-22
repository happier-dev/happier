import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import {
    APPROVAL_PROFILE_ARTIFACT_KIND_V1,
    ApprovalProfileArtifactV1Schema,
    buildApprovalProfileArtifactHeaderV1,
    type ApprovalProfileArtifactV1,
} from '@happier-dev/protocol/actions/approvalProfileArtifactV1';

import { createSecretSettingsTestHarness, type SecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { settingsParse } from '@/sync/domains/settings/settings';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The Account, its Home's Artifact store and every write between them are real; only the platform, the socket, the list's
// windowing, the popover's place and the modal's frame are boundaries.
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, memoizeItems: true }));
vi.mock('@/components/ui/popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => true }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const router = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn(), setParams: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router }).module);

await loadSyncSingletonForTests();
const { ActionsSettingsView } = await import('../ActionsSettingsView');
const { ActionSettingsDetailContent } = await import('../ActionSettingsDetailView');
const { Modal, ModalProvider } = await import('@/modal');

type Profile = ApprovalProfileArtifactV1['profile'];
const ID = 'docs-bot';
const target = { kind: 'profile', id: ID } as const;
const allowed = { disabledSurfaces: [], approvalRequiredSurfaces: [] };
const row = (id: string) => `settings-actions:action:${id}`;
const DRAFT = 'settings-actions:approval-profile-draft';

let account: SecretSettingsTestHarness;

beforeEach(async () => {
    vi.mocked(Modal.confirm).mockReset().mockResolvedValue(true);
    vi.mocked(Modal.alert).mockReset();
    router.push.mockReset();
    account = await createSecretSettingsTestHarness({ settings: settingsParse({
        actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'actions.policy.set': ['ui'] } },
    }) });
});
afterEach(async () => {
    standardCleanup();
    await account.dispose();
});

function store(profile: Profile) {
    const content = ApprovalProfileArtifactV1Schema.parse({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile });
    const current = account.artifacts.read(ID);
    account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
        id: ID, isDecrypted: true, title: profile.name, rawHeader: buildApprovalProfileArtifactHeaderV1(content),
        body: JSON.stringify(content), headerVersion: (current?.headerVersion ?? 0) + 1, bodyVersion: (current?.bodyVersion ?? 0) + 1,
        seq: 1, createdAt: 1, updatedAt: 1,
    }, account.scope.accountId));
}
const stored = (): Profile => ApprovalProfileArtifactV1Schema.parse(JSON.parse(account.artifacts.readPlainBody(ID)!)).profile;
const storedVersion = () => account.artifacts.read(ID)!.bodyVersion;

async function readCatalog() {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { readApprovalProfileCatalog } = await import('@/sync/engine/settings/approvalProfileCatalog');
    return readApprovalProfileCatalog(await captureLazyActionAccountContext(account.scope.serverId));
}

async function openPage(profile: Profile) {
    store(profile);
    await readCatalog();
    const screen = await renderScreen(<ModalProvider><ActionsSettingsView target={target} /></ModalProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('settings-actions:approval-profile-rules')).not.toBeNull());
    return screen;
}
const FIVE: Profile = { name: 'Docs bot', unlistedDefault: 'off', actions: {
    'session.list': allowed, 'session.stop': allowed, 'session.message.send': allowed, 'artifact.folders.list': allowed, 'machines.vitals.get': allowed,
} };

describe('a profile’s page', () => {
    it('lists only the Actions the profile names, without drawing the catalog', async () => {
        const screen = await openPage(FIVE);
        const ids = new Set(screen.findAll((node) => /^settings-actions:action:[^:]+$/.test(String(node.props?.testID ?? '')))
            .map((node) => String(node.props.testID)));
        console.log(`[profile-page] rule rows drawn: ${ids.size}`);
        expect(ids).toEqual(new Set(Object.keys(FIVE.actions!).map(row)));
        expect(screen.findByTestId(DRAFT)).toBeNull();
    });

    it('holds several edits as one draft and saves them once', async () => {
        const screen = await openPage(FIVE);
        const before = storedVersion();
        await screen.pressByTestIdAsync(`${row('session.stop')}:mode:off`);
        await screen.pressByTestIdAsync(`${row('session.list')}:reset`);
        expect(stored()).toEqual(FIVE);
        // A reset row stays, with no answer chosen, until Save.
        expect(screen.findByTestId(row('session.list'))).not.toBeNull();

        await screen.pressByTestIdAsync(`${DRAFT}:save`);
        await vi.waitFor(() => expect(storedVersion()).toBe(before! + 1));
        expect(stored().actions).not.toHaveProperty(['session.list']);
        expect(stored().actions?.['session.stop']?.disabledSurfaces).toEqual(expect.arrayContaining(['agent', 'api', 'mcp']));
        expect(stored().unlistedDefault).toBe('off');
        // Taking access away asks nothing.
        expect(Modal.confirm).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(screen.findByTestId(DRAFT)).toBeNull());
        expect(screen.findByTestId(row('session.list'))).toBeNull();
    });

    it('Cancel puts everything back and writes nothing', async () => {
        const screen = await openPage(FIVE);
        const before = storedVersion();
        await screen.pressByTestIdAsync(`${row('session.stop')}:mode:ask_first`);
        await screen.pressByTestIdAsync(`${DRAFT}:cancel`);
        expect(screen.findByTestId(DRAFT)).toBeNull();
        expect(screen.findByTestId(`${row('session.stop')}:mode:allowed`)?.props.accessibilityState?.checked).toBe(true);
        expect(storedVersion()).toBe(before);
    });

    it('keeps a second rule edit made while the first Save is in flight', async () => {
        const screen = await openPage(FIVE);
        const before = storedVersion();
        if (before === undefined) throw new Error('Expected the saved profile revision');
        await screen.pressByTestIdAsync(`${row('session.stop')}:mode:off`);
        const editDuringWrite = vi.fn(async () => {
            expect(storedVersion()).toBe(before);
            screen.pressByTestId(`${row('session.list')}:reset`);
        });
        account.artifacts.beforeNextUpdate(editDuringWrite);
        await screen.pressByTestIdAsync(`${DRAFT}:save`);
        await vi.waitFor(() => expect(storedVersion()).toBe(before + 1));
        expect(editDuringWrite).toHaveBeenCalledOnce();
        expect(stored().actions).toHaveProperty(['session.list']);
        expect(screen.findByTestId(`${DRAFT}:save`)).not.toBeNull();
        await screen.pressByTestIdAsync(`${DRAFT}:save`);
        await vi.waitFor(() => expect(storedVersion()).toBe(before + 2));
        expect(stored().actions).not.toHaveProperty(['session.list']);
        expect(stored().actions?.['session.stop']?.disabledSurfaces).toContain('agent');
    });

    it('asks before Save lets more run, and a refusal keeps the draft', async () => {
        const screen = await openPage({ ...FIVE, actions: { 'session.stop': { disabledSurfaces: ['agent', 'mcp', 'api', 'cli', 'voice', 'plugin', 'ui'] } } });
        const before = storedVersion();
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
        await screen.pressByTestIdAsync(`${row('session.stop')}:mode:allowed`);
        await screen.pressByTestIdAsync(`${DRAFT}:save`);
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
        expect(storedVersion()).toBe(before);
        expect(screen.findByTestId(DRAFT)).not.toBeNull();
        await screen.pressByTestIdAsync(`${DRAFT}:save`);
        await vi.waitFor(() => expect(storedVersion()).toBe(before! + 1));
        expect(stored().actions?.['session.stop']?.disabledSurfaces).toEqual([]);
    });

    it('does not save over a change made elsewhere, and shows that change after Cancel', async () => {
        const screen = await openPage(FIVE);
        await screen.pressByTestIdAsync(`${row('session.stop')}:mode:off`);
        const theirs: Profile = { ...FIVE, actions: { ...FIVE.actions, 'session.list': { disabledSurfaces: ['agent'], approvalRequiredSurfaces: [] } } };
        account.artifacts.beforeNextUpdate(async () => { store(theirs); });
        await screen.pressByTestIdAsync(`${DRAFT}:save`);
        await vi.waitFor(() => expect(screen.findByTestId(`${DRAFT}:save`)).toBeNull());
        expect(Modal.alert).toHaveBeenCalledTimes(1);
        expect(stored()).toEqual(theirs);
        await screen.pressByTestIdAsync(`${DRAFT}:cancel`);
        expect(screen.findByTestId(`${row('session.stop')}:mode:allowed`)?.props.accessibilityState?.checked).toBe(true);
    });

    it('keeps the draft on an Action’s own page, saved from there with the rest', async () => {
        const page = await openPage(FIVE);
        await page.pressByTestIdAsync(`${row('session.list')}:reset`);
        await page.unmount();
        const detail = await renderScreen(<ActionSettingsDetailContent actionId="session.stop" target={target} />);
        await vi.waitFor(() => expect(detail.findByTestId(`${DRAFT}:save`)).not.toBeNull());
        await detail.pressByTestIdAsync(`${row('session.stop')}:target:agent:mode:ask_first`);
        await detail.pressByTestIdAsync(`${DRAFT}:save`);
        await vi.waitFor(() => expect(stored().actions?.['session.stop']?.approvalRequiredSurfaces).toEqual(['agent']));
        expect(stored().actions).not.toHaveProperty(['session.list']);
    });

    it('adds Actions from the picker, each with its own Ask first or Allowed, as one edit', async () => {
        const screen = await openPage({ name: 'Docs bot', unlistedDefault: 'off' });
        const before = storedVersion();
        await screen.pressByTestIdAsync('settings-actions:approval-profile-rules:add');
        await vi.waitFor(() => expect(screen.findByTestId('approval-profile-actions.picker')).not.toBeNull());
        expect(screen.findByTestId('action-picker.mode:session.list:ask_first')).toBeNull();
        await screen.pressByTestIdAsync('action-picker.action:session.list');
        await screen.pressByTestIdAsync('action-picker.action:session.stop');
        await screen.pressByTestIdAsync('action-picker.mode:session.stop:ask_first');
        await screen.pressByTestIdAsync('approval-profile-actions.done');
        expect(storedVersion()).toBe(before);
        await vi.waitFor(() => expect(screen.findByTestId(`${row('session.stop')}:mode:ask_first`)?.props.accessibilityState?.checked).toBe(true));
        await screen.pressByTestIdAsync(`${DRAFT}:save`);
        await vi.waitFor(() => expect(storedVersion()).toBe(before! + 1));
        expect(Object.keys(stored().actions!).sort()).toEqual(['session.list', 'session.stop']);
        expect(stored().actions?.['session.stop']?.approvalRequiredSurfaces).toEqual(expect.arrayContaining(['agent', 'api', 'mcp']));
    });

    // DESIGN-ACCEPT-1221 C10: the sheet's one text field shows its name above it, not only as placeholder text.
    it('labels the new profile\'s name field where a person can read it', async () => {
        const screen = await renderScreen(<ModalProvider><ActionsSettingsView /></ModalProvider>);
        await screen.pressByTestIdAsync('settings-actions:approval-profile-add');
        await vi.waitFor(() => expect(screen.findByTestId('approval-profile-create.name')).not.toBeNull());
        const fieldLabels = screen.tree.findAllByType(HappierField).map((field) => field.props.label);
        expect(fieldLabels).toContain(t('common.name'));
        await screen.pressByTestIdAsync('approval-profile-create.cancel');
    });

    it('starts a new profile empty, with everything else off', async () => {
        const screen = await renderScreen(<ModalProvider><ActionsSettingsView /></ModalProvider>);
        await screen.pressByTestIdAsync('settings-actions:approval-profile-add');
        await React.act(async () => { screen.changeTextByTestId('approval-profile-create.name', 'Release bot'); });
        await screen.pressByTestIdAsync('approval-profile-create.submit');
        await vi.waitFor(() => expect(router.push).toHaveBeenCalledTimes(1));
        const [created] = await readCatalog();
        expect(created!.profile).toEqual({ id: created!.id, name: 'Release bot', unlistedDefault: 'off' });
    });
});
