import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import {
    APPROVAL_PROFILE_ARTIFACT_KIND_V1,
    ApprovalProfileArtifactV1Schema,
    buildApprovalProfileArtifactHeaderV1,
    type ApprovalProfileArtifactV1,
} from '@happier-dev/protocol/actions/approvalProfileArtifactV1';

import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createEmptyActionAutomationIndexHttpResponse } from '@/dev/testkit/fixtures/actionAutomationIndex';
import { renderScreen, standardCleanup, teamCapabilitiesFixture, teamSummaryFixture } from '@/dev/testkit';
import { t } from '@/text';
import { PageHeaderMenu } from '@/components/ui/layout/PageHeaderEntityParts';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import { ArtifactOwnerV1Schema } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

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

const ACCOUNT_ID = 'approval-profile-account';
let account: {
    artifacts: ReturnType<typeof createArtifactStoreBoundary>;
    scope: { serverId: string; accountId: string };
    requests: Awaited<ReturnType<typeof serveActionHomes>>['requests'];
    dispose: () => Promise<void>;
} | undefined;
function home() {
    if (!account) throw new Error('Expected the Approval Profile Home');
    return account;
}
const team = teamSummaryFixture({ id: 'release-team', name: 'Release Team',
    capabilities: teamCapabilitiesFixture({ manageSettings: true }) });


beforeEach(async () => {
    vi.mocked(Modal.confirm).mockReset().mockResolvedValue(true);
    vi.mocked(Modal.alert).mockReset();
    router.push.mockReset();
    const stopLoadingActions = await installRealActionExecutorModuleLoader();
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => ACCOUNT_ID, encryptionMode: 'plain' });
    try {
        const served = await serveActionHomes({
            homes: [{ key: 'home', serverUrl: 'https://approval-profiles.test', accountId: ACCOUNT_ID, currentAccount: true,
                settings: { actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'actions.policy.set': ['ui'] } } } }],
            route: async request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                    return Response.json(createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } }));
                }
                if (request.path === '/v1/teams/list') return Response.json({ items: [team], nextCursor: null });
                const init = { method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) };
                const response = await (createEmptyActionAutomationIndexHttpResponse(request.path)
                    ?? artifacts.handle(request.path + request.url.search, init));
                if (!response?.ok || request.method !== 'POST' || request.path !== '/v1/artifacts') return response ?? undefined;
                const body = request.body;
                const owner = ArtifactOwnerV1Schema.safeParse(body && typeof body === 'object' && 'owner' in body ? body.owner : undefined);
                if (!owner.success || owner.data.kind !== 'team') return response;
                const { id } = await response.json() as { id: string };
                const { ownerAccountId: _ownerAccountId, ...stored } = artifacts.read(id)!;
                const row = { ...stored, owner: owner.data, ownerDisplayName: team.name, access: 'admin' as const,
                    sharedTeamIds: [team.id], sharedWithTeamScope: 'team' as const, canManageGrants: true, canDelete: true };
                artifacts.replaceStoredRow(row);
                artifacts.seedAccountGrant(id, ACCOUNT_ID, 'admin');
                return Response.json({ ...projectArtifactBoundaryReadRow(row), created: true });
            },
        });
        account = { artifacts, requests: served.requests, scope: { serverId: served.homes.home!.id, accountId: ACCOUNT_ID }, dispose: async () => {
            try { await served.dispose(); }
            finally { stopLoadingActions(); }
        } };
    } catch (error) {
        stopLoadingActions();
        throw error;
    }
});
afterEach(async () => {
    standardCleanup();
    await account?.dispose();
    account = undefined;
});

function store(profile: Profile) {
    const content = ApprovalProfileArtifactV1Schema.parse({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile });
    const current = home().artifacts.read(ID);
    home().artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
        id: ID, isDecrypted: true, title: profile.name, rawHeader: buildApprovalProfileArtifactHeaderV1(content),
        body: JSON.stringify(content), headerVersion: (current?.headerVersion ?? 0) + 1, bodyVersion: (current?.bodyVersion ?? 0) + 1,
        seq: 1, createdAt: 1, updatedAt: 1,
    }, home().scope.accountId));
}
const stored = (): Profile => ApprovalProfileArtifactV1Schema.parse(JSON.parse(home().artifacts.readPlainBody(ID)!)).profile;
const storedVersion = () => home().artifacts.read(ID)!.bodyVersion;

async function readCatalog() {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { readApprovalProfileCatalog } = await import('@/sync/engine/settings/approvalProfileCatalog');
    return readApprovalProfileCatalog(await captureLazyActionAccountContext(home().scope.serverId));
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
        home().artifacts.beforeNextUpdate(editDuringWrite);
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

    it.each(['saved', 'refused'] as const)('keeps the latest default when the pending Save is %s', async outcome => {
        const profile = { name: 'Docs bot' };
        const screen = await openPage(profile);
        const before = storedVersion()!;
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const choose = (choice: 'off' | 'inherit') => screen.findAllByType(DropdownMenu)
            .find(node => node.props.testID === 'settings-actions:approval-profile-default')!.props.onSelect(choice);
        await React.act(async () => { choose('off'); });
        home().artifacts.beforeNextUpdate(async () => {
            choose('inherit');
            if (outcome === 'refused') store({ ...profile, name: 'Renamed on another device' });
        });
        await screen.pressByTestIdAsync(`${DRAFT}:save`);
        await vi.waitFor(() => expect(storedVersion()).toBe(before + 1));
        if (outcome === 'refused') {
            await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledOnce());
            expect(screen.findByTestId(DRAFT)).toBeNull();
            expect(stored().unlistedDefault).not.toBe('off');
            return;
        }

        expect(stored().unlistedDefault).toBe('off');
        await vi.waitFor(() => expect(screen.findByTestId(`${DRAFT}:save`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${DRAFT}:save`);
        await vi.waitFor(() => expect(storedVersion()).toBe(before + 2));
        expect(stored().unlistedDefault).not.toBe('off');
        await vi.waitFor(() => expect(screen.findByTestId(DRAFT)).toBeNull());
    });

    it('asks before Save lets more run, and a refusal keeps the draft', async () => {
        const screen = await openPage({ ...FIVE, actions: { 'session.stop': { disabledSurfaces: ['agent', 'mcp', 'api', 'cli', 'voice', 'plugin', 'ui'] } } });
        const before = storedVersion();
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
        await screen.pressByTestIdAsync(`${row('session.stop')}:mode:allowed`);
        await screen.pressByTestIdAsync(`${DRAFT}:save`);
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
        expect(vi.mocked(Modal.confirm).mock.calls[0]?.[0]).toContain('approvalProfilePage.widenTitleCount');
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
        home().artifacts.beforeNextUpdate(async () => { store(theirs); });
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

    it('creates a Team Approval Profile, groups it with its Team, and copies it to Yours', async () => {
        store(FIVE);
        const list = await renderScreen(<ModalProvider><ActionsSettingsView /></ModalProvider>);
        await list.pressByTestIdAsync('settings-actions:approval-profile-add');
        await React.act(async () => { list.changeTextByTestId('approval-profile-create.name', 'Release checks'); });
        await list.pressByTestIdAsync('approval-profile-create.owner.trigger');
        const teamOption = 'approval-profile-create.owner:' + team.id;
        await vi.waitFor(() => expect(list.findHostByTestId(teamOption)).not.toBeNull());
        await list.pressByTestIdAsync(teamOption);
        await vi.waitFor(() => {
            const trigger = list.findHostByTestId('approval-profile-create.owner.trigger');
            expect(trigger?.props.accessibilityLabel ?? trigger?.props['aria-label']).toContain(team.name);
        });
        expect(list.findByTestId('approval-profile-create.submit')?.props.disabled).toBe(false);
        await list.pressByTestIdAsync('approval-profile-create.submit');
        const release = await vi.waitFor(() => {
            const created = home().artifacts.list().find(row => row.owner?.kind === 'team');
            expect(created, JSON.stringify({
                writes: home().requests.filter(request => request.method !== 'GET').map(request => request.path),
                alerts: vi.mocked(Modal.alert).mock.calls,
                text: list.getTextContent().slice(-800),
            })).toBeTruthy();
            return created!;
        });
        await vi.waitFor(() => expect(list.findByTestId('settings-actions:approval-profiles:ownerFilter')).not.toBeNull());
        await list.pressByTestIdAsync('settings-actions:approval-profiles:ownerFilter');
        await list.pressByTestIdAsync('settings-actions:approval-profiles:ownerFilter:team:' + team.id);
        await vi.waitFor(() => expect(list.findByTestId('settings-actions:approval-profile:' + ID)).toBeNull());

        await list.unmount();
        const opened = await renderScreen(<ModalProvider><ActionsSettingsView target={{ kind: 'profile', id: release.id }} /></ModalProvider>);
        const copy = await vi.waitFor(() => {
            const menu = opened.tree.findAllByType(PageHeaderMenu)
                .find(node => node.props.testID === 'settings-actions:approval-profile-page:menu');
            const action = menu?.props.actions.find((action: { id: string }) => action.id === 'copyTo');
            expect(action).toBeDefined();
            return action!;
        });
        await React.act(async () => { await copy.onSelect(); });
        await vi.waitFor(() => expect(opened.findByTestId('artifact-copy-destination:yours')).not.toBeNull());
        await opened.pressByTestIdAsync('artifact-copy-destination:yours');
        await opened.pressByTestIdAsync('artifact-copy-destination.copy');
        await vi.waitFor(() => expect(home().artifacts.list()).toHaveLength(3));
        expect(home().artifacts.read(release.id)?.bodyVersion).toBe(1);
        expect(home().requests.filter(request => request.method === 'POST' && request.path === '/v1/artifacts')).toHaveLength(2);
        const personal = home().artifacts.list().find(row => row.id !== ID && row.id !== release.id);
        expect(personal?.ownerAccountId).toBe(home().scope.accountId);
        expect(JSON.parse(home().artifacts.readPlainBody(personal!.id)!).profile).toMatchObject({ unlistedDefault: 'off' });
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
