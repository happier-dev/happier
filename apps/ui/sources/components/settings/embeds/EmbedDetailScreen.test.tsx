import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { parseAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { PrivateLabelStoredV1Schema, projectPrivateLabelForRecipientV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { createPrivateLabelClient } from '@/sync/ops/privateLabels/privateLabelClient';
import type { SessionSectionFolderV1 } from '@happier-dev/protocol/actions/sessionFolders';

import { createSessionFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { clearMachineRequestReachabilityForTest, recordMachineRequestFailed } from '@/sync/domains/machines/reachability/machineReachability';

import {
    apiTokenReadWireFixture,
    createApiTokenSettingsControllerHarness,
    disposeApiTokenSettingsControllerHarnesses,
    type ApiTokenSettingsControllerHarnessRequest,
} from '../apiTokens/apiTokenSettingsControllerTestHarness';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const runtime = vi.hoisted(() => ({
    routeParams: {} as Record<string, string | undefined>,
    push: vi.fn(),
    replace: vi.fn(),
    previewProps: [] as Array<Record<string, unknown>>,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-gesture-handler', async () => {
    const { createGestureHandlerMock } = await import('@/dev/testkit/mocks/gestureHandler');
    return createGestureHandlerMock();
});

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});

vi.mock('reanimated-color-picker', async () => {
    const { createReanimatedColorPickerMock } = await import('@/dev/testkit/mocks/reanimatedColorPicker');
    return createReanimatedColorPickerMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ settleTransientConfirmations: false }).module;
});

// Navigation is the router boundary: record where the screen sends the person.
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const routerMock = createExpoRouterMock({ router: { push: runtime.push, replace: runtime.replace } }).module;
    return {
        ...routerMock,
        useLocalSearchParams: () => runtime.routeParams,
        useGlobalSearchParams: () => runtime.routeParams,
    };
});

// The preview is an isolated frame host (iframe on web, WebView on native); record what it is told.
vi.mock('./EmbedLivePreview', () => ({
    EmbedLivePreview: (props: Record<string, unknown>) => {
        runtime.previewProps.push(props);
        return null;
    },
}));

const DAY_MS = 24 * 60 * 60 * 1000;

// The real store, controller and Action graph need a longer cold-transform budget on shared workers.
beforeAll(async () => {
    await import('@/sync/domains/state/storageStore');
    await import('@/sync/ops/actions/defaultActionExecutor');
    await import('./EmbedDetailScreen');
}, 600_000);

afterEach(async () => {
    clearMachineRequestReachabilityForTest();
    await disposeApiTokenSettingsControllerHarnesses();
    standardCleanup();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    runtime.routeParams = {};
    runtime.push.mockClear();
    runtime.replace.mockClear();
    runtime.previewProps.length = 0;
});

type Harness = Awaited<ReturnType<typeof createApiTokenSettingsControllerHarness>>;
const { t } = await import('@/text');

async function renderCreate(harness: Harness, phone = false, wrapper?: React.ComponentType<React.PropsWithChildren>) {
    const { ApiTokenSettingsScope } = await import('../apiTokens/collection/ApiTokenSettingsScope');
    const { EmbedCreateScreen } = await import('./EmbedDetailScreen');
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const page = (
        <ApiTokenSettingsScope controller={harness.controller}>
            <EmbedCreateScreen />
        </ApiTokenSettingsScope>
    );
    return await renderScreen(phone ? <DestinationInstanceHost tabId="embed-draft"
        ref={{ kind: 'settings', params: { pageId: 'embeds/new' } }} pathname="/settings/embeds/new"
        focused visible phone navigation={{ push: runtime.push, replace: runtime.replace, back: () => {} }}>
        {page}
    </DestinationInstanceHost> : page, wrapper ? { wrapper } : undefined);
}

/** Lets the real controller's requests settle into the mounted screen. */
async function until(assertion: () => void): Promise<void> {
    await vi.waitFor(async () => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        assertion();
    }, { timeout: 30_000 });
}

function createRequests(requests: readonly ApiTokenSettingsControllerHarnessRequest[]) {
    return requests.filter((request) => request.path === '/v1/auth/api-tokens/create');
}

function daysFromNow(expiresAt: unknown): number {
    return Math.round((Date.parse(String(expiresAt)) - Date.now()) / DAY_MS);
}

async function embedRow(tokenId: string, label: string) {
    const { buildEmbedGrant, DEFAULT_EMBED_DRAFT } = await import('./embedDraft');
    return apiTokenReadWireFixture({
        tokenId, label, displayPrefix: 'hap_v1_33333333', createdAt: new Date().toISOString(),
        lastUsedAt: null, expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
        grant: buildEmbedGrant(DEFAULT_EMBED_DRAFT), parentTokenId: null, activeChildCount: 0,
        embedConfig: DEFAULT_EMBED_DRAFT.config,
    });
}

describe('Settings → Embeds detail (create, real token controller)', () => {
    it.each([false, true])('offers a producer-created Account section and retains placement across creation changes (creation=%s)', async (creation) => {
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain' });
        const { executeSessionSectionActionV1 } = await import('@happier-dev/protocol/actions/sessionFolders');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const folders: SessionSectionFolderV1[] = [];
        // Only persistence is substituted: the real section producer supplies the stored display.
        await executeSessionSectionActionV1('session.folders.create', { name: 'Leads' }, {
            assertCurrent: () => {}, allocateFolderId: () => 'leads',
            readSnapshot: async () => ({ folders, folderAssignments: [] }),
            upsertFolder: async request => {
                const folder: SessionSectionFolderV1 = { ...request, folderId: request.folderId!,
                    displayState: { status: 'available', value: request.display?.t === 'plain' ? request.display.v : null },
                    archivedAt: null, createdAt: 1, updatedAt: 1 };
                folders.push(folder);
                return folder;
            },
            deleteFolder: async () => { throw new Error('unexpected_delete'); },
            setAssignments: async () => { throw new Error('unexpected_assignment'); },
        });
        expect(folders[0]?.display).toEqual({ t: 'plain', v: { name: 'Leads', icon: null } });
        const snapshot = { schemaVersion: 1 as const, version: 1, pins: [], tags: [], labels: [],
            folderAssignments: [], tagAssignments: [], orderEntries: [] };
        storage.getState().applySessionOrganizationSnapshot('other-home', { ...snapshot,
            folders: [{ ...folders[0]!, folderId: 'foreign', folderKey: 'foreign' }],
        });
        storage.getState().applySessionOrganizationSnapshot(harness.scope.serverId, {
            ...snapshot, folders: [...folders,
                { ...folders[0]!, folderId: 'child', folderKey: 'child', parentFolderId: 'leads', parentFolderKey: 'leads',
                    displayState: { status: 'available', value: { name: 'Hotfixes', icon: null } } },
                { ...folders[0]!, folderId: 'project', folderKey: 'project',
                    displayState: { status: 'available', value: { name: 'Relay', icon: null,
                        workspace: { t: 'workspaceScope', serverId: harness.scope.serverId, machineId: 'first-machine', rootPath: '/work/Customer Portal' } } } },
                { ...folders[0]!, folderId: 'locked', folderKey: 'locked',
                    displayState: { status: 'locked', reason: 'account_key_unavailable' } },
                { ...folders[0]!, folderId: 'archived', folderKey: 'archived', archivedAt: 2 },
            ],
        });
        const { EmbedOrganizationSection, EmbedSessionsSection } = await import('./sections/EmbedPlacementSections');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { MachineSelector } = await import('@/components/sessions/new/components/MachineSelector');
        const { setEmbedSessions, buildEmbedGrant } = await import('./embedDraft');
        const screen = await renderCreate(harness);
        if (creation) await act(async () => {
            const sessions = screen.findByType(EmbedSessionsSection).props;
            sessions.onChange(setEmbedSessions(sessions.draft, { machineId: 'first-machine', agentTargetKey: 'agent:happier.agent.codex/codex' }));
        });
        const picker = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'settings-embed-folder')!;
        expect(picker().props.items).toContainEqual(expect.objectContaining({ id: 'leads', title: 'Leads' }));
        expect(picker().props.items).toContainEqual(expect.objectContaining({ id: 'child', title: 'Hotfixes', treeDepth: 1 }));
        expect(picker().props.items).toContainEqual(expect.objectContaining({ id: 'project', title: 'Relay', category: 'Customer Portal' }));
        expect(picker().props.items).toContainEqual(expect.objectContaining({ id: 'locked', title: t('sessionsList.lockedSection') }));
        const choiceIds = picker().props.items.map((item: { id: string }) => item.id);
        expect(choiceIds).not.toContain('foreign');
        expect(choiceIds).not.toContain('archived');
        await act(async () => { picker().props.onSelect('leads'); });
        expect(picker().props.selectedId).toBe('leads');
        if (creation) {
            await act(async () => { screen.findByType(MachineSelector).props.onSelect(createMachineFixture({ id: 'second-machine' })); });
            expect(screen.findByType(EmbedOrganizationSection).props.draft.config.organization.folderId).toBe('leads');
            expect(buildEmbedGrant(screen.findByType(EmbedSessionsSection).props.draft).create?.placement.folderId).toBe('leads');
            await act(async () => { screen.findByTestId('settings-embed-sessions-switch')!.props.onValueChange(false); });
            expect(picker().props.selectedId).toBe('leads');
        }
    }, 180_000);
    it('retries a failed first read at the same Embed address and reports a confirmed omission', async () => {
        const tokenId = '11111111-1111-4111-8111-111111111111';
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [await embedRow(tokenId, 'Test Embed')] });
        harness.setListAvailable(false);
        runtime.routeParams = { tokenId };
        const { ApiTokenSettingsScope } = await import('../apiTokens/collection/ApiTokenSettingsScope');
        const { EmbedEditScreen } = await import('./EmbedDetailScreen');
        const screen = await renderScreen(<ApiTokenSettingsScope controller={harness.controller}><EmbedEditScreen /></ApiTokenSettingsScope>);
        await until(() => expect(harness.controller.getState().listError).not.toBeNull());
        expect(screen.findByTestId('settings-embed-detail-missing')).toBeNull();
        expect(screen.findByTestId('settings-embed-detail-retry')).toBeTruthy();

        const draft = await renderCreate(harness);
        expect(draft.findByTestId('settings-embed-name')).toBeTruthy();
        await draft.unmount();

        harness.setListAvailable(true);
        await screen.pressByTestIdAsync('settings-embed-detail-retry');
        await until(() => expect(screen.findByTestId('settings-embed-delete')).toBeTruthy());
        expect(runtime.replace).not.toHaveBeenCalled();

        harness.setListAvailable(false);
        await act(async () => { await harness.controller.refresh(); });
        expect(screen.findByTestId('settings-embed-delete')).toBeTruthy();

        harness.setListAvailable(true);
        harness.removeRow(tokenId);
        await act(async () => { await harness.controller.refresh(); });
        expect(screen.findByTestId('settings-embed-detail-missing')).toBeTruthy();
    }, 180_000);

    it.each([false, true])('keeps fresh Embed access while renaming (local approval edit=%s)', async (editApproval) => {
        const tokenId = '11111111-1111-4111-8111-111111111111';
        const row = await embedRow(tokenId, 'Leads dashboard');
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [row] });
        const { ApiTokenSettingsScope } = await import('../apiTokens/collection/ApiTokenSettingsScope');
        const { EmbedEditScreen } = await import('./EmbedDetailScreen');
        const { buildEmbedGrant, DEFAULT_EMBED_DRAFT } = await import('./embedDraft');
        const renderEdit = () => renderScreen(
            <ApiTokenSettingsScope controller={harness.controller}><EmbedEditScreen /></ApiTokenSettingsScope>,
        );
        runtime.routeParams = { tokenId };
        const screen = await renderEdit();
        const name = () => screen.findByProps({ accessibilityLabel: t('settingsEmbeds.name') });
        const send = () => screen.findByTestId('settings-embed-send-switch');
        const approve = () => screen.findByTestId('api-token-grant-approve-switch');
        const attachments = () => screen.findByTestId('settings-embed-attachments-switch');
        await until(() => expect(send()?.props.value).toBe(true));
        await act(async () => { name().props.onChangeText('Customer dashboard'); });
        if (editApproval) {
            await act(async () => { approve()!.props.onValueChange(true); });
        }

        const config = { ...DEFAULT_EMBED_DRAFT.config, ui: { attachments: false } };
        const access = { ...DEFAULT_EMBED_DRAFT.access, send: false };
        harness.putRow({ ...row, grant: buildEmbedGrant({ ...DEFAULT_EMBED_DRAFT, access, config }), embedConfig: config });
        await act(async () => { await harness.controller.refresh(); });
        expect(name().props.value).toBe('Customer dashboard');
        expect(send()?.props.value).toBe(false);
        expect(attachments()?.props.value).toBe(false);
        expect(approve()?.props.value).toBe(editApproval);

        await screen.pressByTestIdAsync('settings-embed-save');
        const updates = harness.requests.filter(request => request.path === '/v1/auth/api-tokens/update');
        expect(updates).toHaveLength(1);
        expect(updates[0]?.body).toEqual({
            tokenId,
            label: expect.anything(),
            ...(editApproval ? { grant: buildEmbedGrant({ ...DEFAULT_EMBED_DRAFT, access: { ...access, approve: true }, config }) } : {}),
        });
        expect(harness.controller.getState().tokens[0]?.label).toBe('Customer dashboard');
        await screen.unmount();
        const reopened = await renderEdit();
        expect(reopened.findByProps({ accessibilityLabel: t('settingsEmbeds.name') }).props.value).toBe('Customer dashboard');
        expect(reopened.findByTestId('settings-embed-send-switch')?.props.value).toBe(false);
        expect(reopened.findByTestId('settings-embed-attachments-switch')?.props.value).toBe(false);
        expect(reopened.findByTestId('api-token-grant-approve-switch')?.props.value).toBe(editApproval);
    }, 180_000);

    it('reports a refused deletion on the addressed Embed and lets the person retry', async () => {
        const target = '11111111-1111-4111-8111-111111111111';
        const other = '22222222-2222-4222-8222-222222222222';
        const harness = await createApiTokenSettingsControllerHarness({
            mode: 'plain', revokeFailure: 'not-revoked',
            rows: [await embedRow(target, 'First Embed'), await embedRow(other, 'Other Embed')],
        });
        const { Modal } = await import('@/modal');
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        const { ApiTokenSettingsScope } = await import('../apiTokens/collection/ApiTokenSettingsScope');
        const { EmbedEditScreen } = await import('./EmbedDetailScreen');
        const renderEdit = () => <ApiTokenSettingsScope controller={harness.controller}><EmbedEditScreen key={runtime.routeParams.tokenId} /></ApiTokenSettingsScope>;
        runtime.routeParams = { tokenId: target };
        const screen = await renderScreen(renderEdit());
        await until(() => expect(screen.findByTestId('settings-embed-delete')).toBeTruthy());
        await screen.pressByTestIdAsync('settings-embed-delete');
        await until(() => expect(harness.controller.getState().operationError).toBe('not_revoked'));
        expect(runtime.replace).not.toHaveBeenCalled();
        expect(harness.controller.getState().tokens.map(token => token.tokenId)).toContain(target);
        expect(screen.findByTestId('settings-embed-delete-error')?.props.accessibilityLiveRegion).toBe('assertive');

        runtime.routeParams = { tokenId: other };
        await screen.update(renderEdit());
        expect(screen.findByTestId('settings-embed-delete-error')).toBeNull();

        runtime.routeParams = { tokenId: target };
        await screen.update(renderEdit());
        harness.setRevokeFailure(undefined);
        await screen.pressByTestIdAsync('settings-embed-delete');
        await until(() => expect(runtime.replace).toHaveBeenCalledWith('/settings/embeds'));
        expect(harness.controller.getState().tokens.map(token => token.tokenId)).toEqual([other]);
    }, 180_000);

    it('leaves token revocation confirmation to the Action executor', async () => {
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain' });
        const { Modal } = await import('@/modal');
        const confirmation = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        harness.controller.setCreateDraft({ label: 'Revocation target', expiryPreset: 'none' });
        await harness.controller.createToken();
        const token = harness.controller.getState().tokens[0]!;
        expect(token).toBeDefined();
        confirmation.mockClear();
        const { useApiTokenOperations } = await import('../apiTokens/useApiTokenOperations');
        const hook = await renderHook(() => useApiTokenOperations(harness.controller));
        await act(async () => { expect(await hook.getCurrent().revoke(token)).toBe(true); });
        expect(harness.controller.getState().tokens).toEqual([]);
        expect(confirmation).toHaveBeenCalledTimes(1);
        expect(harness.requests.filter(request => request.path.endsWith('/revoke'))).toHaveLength(1);
        await hook.unmount();
    }, 180_000);
    it('disables new session creation when the only present machine is unreachable', async () => {
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain' });
        const { storage } = await import('@/sync/domains/state/storageStore');
        const machine = createMachineFixture({ id: 'embed-target', activeAt: Date.now() });
        storage.getState().applyMachines([machine], true, { sourceServerId: harness.scope.serverId });
        recordMachineRequestFailed({ ...harness.scope, machineId: machine.id });
        const screen = await renderCreate(harness);
        await until(() => expect(harness.controller.getState().encryptionAvailability).toBe('plain'));
        expect(screen.findByTestId('settings-embed-sessions-switch')?.props.disabled).toBe(true);
    }, 180_000);
    it.each(['plain', 'e2ee'] as const)('offers model and permission controls for a new %s Embed', async (mode) => {
        const harness = await createApiTokenSettingsControllerHarness({ mode });
        const screen = await renderCreate(harness);
        await until(() => expect(harness.controller.getState().encryptionAvailability).toBe(mode === 'plain' ? 'plain' : 'ready'));
        expect(screen.findByTestId('settings-embed-change-model-switch')).toBeTruthy();
        expect(screen.findByTestId('settings-embed-permission-modes')).toBeTruthy();
    });

    it('uses the remembered Session agent when enabling new Embed chats', async () => {
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain' });
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
        const { parseBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
        storage.getState().applyMachines([createMachineFixture({ id: 'own-computer', activeAt: Date.now() })],
            true, { sourceServerId: harness.scope.serverId });
        const screen = await renderCreate(harness);
        await until(() => expect(harness.controller.getState().encryptionAvailability).toBe('plain'));
        const creationSwitch = () => screen.findByTestId('settings-embed-sessions-switch')!;
        const agentPicker = () => screen.findAllByType(DropdownMenu)
            .find(node => node.props.itemTrigger?.itemProps?.testID === 'settings-embed-agent-trigger')!;
        await act(async () => { creationSwitch().props.onValueChange(true); });
        const otherAgent = agentPicker().props.items.find((item: { id: string }) => item.id !== agentPicker().props.selectedId);
        expect(otherAgent).toBeDefined();
        await act(async () => {
            creationSwitch().props.onValueChange(false);
            rememberLastUsedBackendSelection(harness.scope, { lastUsedBackendTarget: parseBackendTargetKeyV2(otherAgent!.id) });
        });
        await act(async () => { creationSwitch().props.onValueChange(true); });
        expect(agentPicker().props.selectedId).toBe(otherAgent!.id);
    }, 180_000);

    it('says why a self-made agent with a saved secret cannot start new Embed chats', async () => {
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain' });
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { applyAcpCatalogSnapshot } = await import('@/sync/store/settings/acpCatalogSnapshot');
        const { AcpCatalogRecordV1Schema } = await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
        const { formatSharedSavedSecretRefV1 } = await import('@happier-dev/protocol/account/settings/savedSecretReferenceV1');
        const definition = (id: string, env: Record<string, unknown>) => ({ id, name: id, title: `${id} title`,
            launch: { kind: 'command', command: '/bin/agent', args: [] }, env, capabilities: {}, createdAt: 1, updatedAt: 1 });
        storage.getState().applyMachines([createMachineFixture({ id: 'own-computer', activeAt: Date.now() })],
            true, { sourceServerId: harness.scope.serverId });
        applyAcpCatalogSnapshot(harness.scope, { status: 'ready', revision: 1, record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [
            definition('plain', {}),
            definition('keyed', { KEY: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1('secret-1') } }),
        ] }) }, true);
        const screen = await renderCreate(harness);
        await until(() => expect(harness.controller.getState().encryptionAvailability).toBe('plain'));
        await act(async () => { screen.findByTestId('settings-embed-sessions-switch')!.props.onValueChange(true); });
        const picker = () => screen.findAllByType(DropdownMenu)
            .find(node => node.props.itemTrigger?.itemProps?.testID === 'settings-embed-agent-trigger')!;
        const row = (title: string) => picker().props.items.find((item: { title: string }) => item.title === title);
        expect(row('plain title')).toMatchObject({ disabled: false });
        expect(row('keyed title')).toMatchObject({ disabled: true, subtitle: t('settingsEmbeds.sessions.agentUsesSavedSecret') });
        await act(async () => { picker().props.onSelect(row('plain title').id); });
        await act(async () => { picker().props.onSelect(row('keyed title').id); });
        expect(picker().props.selectedId).toBe(row('plain title').id);
    }, 180_000);

    it.each(['e2ee', 'plain'] as const)('offers a shared computer for new Embed chats according to the Account mode (%s)', async (mode) => {
        const harness = await createApiTokenSettingsControllerHarness({ mode });
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const shared = createMachineFixture({ id: 'shared-computer', activeAt: Date.now(), isShared: true, accessClass: 'full',
            access: { custodian: { accountId: 'other-account', displayName: 'Another person' }, role: 'use', resourceMode: mode, accessState: 'ready' } });
        const own = createMachineFixture({ id: 'own-computer', activeAt: Date.now(), isShared: false });
        const applyMachines = (machines: typeof shared[]) => storage.getState().applyMachines(machines, true, { sourceServerId: harness.scope.serverId });
        applyMachines([shared]);
        const screen = await renderCreate(harness);
        await until(() => expect(harness.controller.getState().encryptionAvailability).toBe(mode === 'e2ee' ? 'ready' : 'plain'));
        const creationSwitch = () => screen.findByTestId('settings-embed-sessions-switch')!;
        expect(creationSwitch().props.disabled).toBe(mode === 'e2ee');

        await act(async () => { applyMachines([shared, own]); });
        await act(async () => { creationSwitch().props.onValueChange(true); });
        const picker = () => screen.findAllByType(DropdownMenu)
            .find(node => node.props.itemTrigger?.itemProps?.testID === 'settings-embed-computer')!;
        expect(picker().props.items).toContainEqual(expect.objectContaining({ id: own.id, disabled: false }));
        expect(picker().props.items).toContainEqual(expect.objectContaining({ id: shared.id, disabled: mode === 'e2ee',
            ...(mode === 'e2ee' ? { subtitle: expect.stringContaining('own computer') } : {}) }));
        await act(async () => { picker().props.onSelect(shared.id); });
        expect(picker().props.selectedId).toBe(mode === 'e2ee' ? own.id : shared.id);
        // That computer refuses every start of a key with a mode limit, so the form says so before it is created.
        const reason = t('settingsEmbeds.sessions.sharedComputerAnyMode');
        act(() => { screen.changeTextByTestId('settings-embed-name', 'Customer chats'); });
        expect(screen.getTextContent().includes(reason)).toBe(mode === 'plain');
        expect(screen.findByTestId('settings-embed-create')!.props.disabled).toBe(mode === 'plain');
        if (mode === 'e2ee') return;
        await screen.pressByTestIdAsync('settings-embed-permission-modes');
        await act(async () => {
            screen.findByTestId('settings-embed-permission-modes-picker')!
                .findAll(node => node.props.accessibilityLabel === 'Any mode' && node.props.onValueChange)[0]!.props.onValueChange(true);
        });
        await screen.pressByTestIdAsync('settings-embed-picker-done');
        expect(screen.getTextContent()).not.toContain(reason);
        expect(screen.findByTestId('settings-embed-create')!.props.disabled).toBe(false);
    }, 180_000);

    it.each([
        { given: 'an own cloud computer', offered: true },
        { given: 'an encrypted Account', mode: 'e2ee' as const, offered: true },
        { given: 'an own computer that is not in the cloud', machine: { managedMachineRef: null }, offered: false },
        { given: 'a cloud computer of somebody else', machine: { isShared: true }, offered: false },
    ])('offers visitors to start the computer only where a message can start one: $given', async ({ mode, machine, offered }) => {
        const harness = await createApiTokenSettingsControllerHarness({ mode: mode ?? 'plain' });
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().applyMachines([createMachineFixture({ id: 'cloud', activeAt: Date.now(), isShared: false,
            managedMachineRef: { homeId: harness.scope.serverId, managedId: '22222222-2222-4222-8222-222222222222' }, ...machine })],
        true, { sourceServerId: harness.scope.serverId });
        const { InjectedAuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
        const { fetchAccountEncryptionMode } = await import('@/sync/api/account/apiAccountEncryptionMode');
        const credentials = getCurrentAuth()!.credentials!;
        const screen = await renderCreate(harness, false, ({ children }) =>
            <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>);
        await act(async () => { expect((await fetchAccountEncryptionMode(credentials)).mode).toBe(mode ?? 'plain'); });
        const choice = () => screen.findByTestId('settings-embed-visitors-start-computer-switch');
        if (!offered) {
            expect(choice()).toBeNull();
            return;
        }
        await until(() => expect(choice()).toBeTruthy());
        expect(choice()!.props.value).toBe(false);
        // An Embed that can't send starts nothing.
        await act(async () => { screen.findByTestId('settings-embed-send-switch')!.props.onValueChange(false); });
        expect(choice()).toBeNull();
        await act(async () => { screen.findByTestId('settings-embed-send-switch')!.props.onValueChange(true); });
        await until(() => expect(choice()).toBeTruthy());
        await act(async () => { choice()!.props.onValueChange(true); });
        act(() => { screen.changeTextByTestId('settings-embed-name', 'Leads'); });
        await screen.pressByTestIdAsync('settings-embed-create');
        await until(() => expect(createRequests(harness.requests)).toHaveLength(1));
        expect(createRequests(harness.requests)[0]!.body.embedConfig).toMatchObject({ visitorsMayStartComputer: true });
    }, 180_000);

    it.each([true, false])('gives the new-embed title to one chrome owner (phone=%s)', async (phone) => {
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain' });
        const screen = await renderCreate(harness, phone);
        await until(() => expect(harness.controller.getState().encryptionAvailability).toBe('plain'));
        // The title Text also carries an optional trailing slot, so its children are a list, not the bare string.
        const bodyTitles = screen.root.findAll(node => typeof node.type === 'string'
            && node.props.accessibilityRole === 'header'
            && [node.props.children].flat().join('') === t('settingsEmbeds.newTitle'));
        expect(bodyTitles).toHaveLength(phone ? 0 : 1);
        expect(screen.getTextContent()).toContain(t('settingsEmbeds.createDescription'));
        expect(createRequests(harness.requests)).toHaveLength(0);
    }, 180_000);

    it('keeps phone picker Done after the outgoing page exits and returns to the same draft', async () => {
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain' });
        const screen = await renderCreate(harness, true);
        await until(() => expect(harness.controller.getState().encryptionAvailability).toBe('plain'));
        act(() => { screen.changeTextByTestId('settings-embed-name', 'DSN draft'); });
        await screen.pressByTestIdAsync('settings-embed-models');
        await screen.pressByTestIdAsync('api-token-grant-models-scope-only');
        // The outgoing page is retained until the real transition finishes. Its cleanup must
        // not erase the current picker's navigation action.
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
        const done = screen.root.findAll(node => typeof node.type === 'string'
            && node.props.accessibilityLabel === t('common.done') && typeof node.props.onPress === 'function');
        expect(done).toHaveLength(1);
        await act(async () => { done[0]!.props.onPress(); });
        await until(() => expect(screen.findByTestId('settings-embed-name')?.props.value).toBe('DSN draft'));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
        await screen.pressByTestIdAsync('settings-embed-models');
        await until(() => expect(screen.findByTestId('api-token-grant-models-scope-only')?.props['aria-checked']).toBe(true));
        expect(runtime.push).not.toHaveBeenCalled();
        expect(runtime.replace).not.toHaveBeenCalled();
        expect(createRequests(harness.requests)).toHaveLength(0);
    }, 180_000);

    it('pushes the narrow preview as the full-page phone preview of the current draft (lab P3)', async () => {
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain' });
        const screen = await renderCreate(harness, true);
        await until(() => expect(harness.controller.getState().encryptionAvailability).toBe('plain'));
        await screen.pressByTestIdAsync('settings-embed-preview-row');
        await until(() => expect(runtime.previewProps.at(-1)?.presentation).toBe('page'));
    }, 180_000);

    it('creates a plain-account embed key that keeps approvals (default mode only) and never expires by default', async () => {
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain' });
        const { Modal } = await import('@/modal');
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        const screen = await renderCreate(harness);
        await until(() => expect(harness.controller.getState().encryptionAvailability).toBe('plain'));

        // The preview is reconfigured only by presentation changes, never by typing elsewhere.
        const root = screen.findByTestId('settings-embed-detail-root');
        await act(async () => { root?.props.onLayout({ nativeEvent: { layout: { width: 1280, height: 900, x: 0, y: 0 } } }); });
        const previewUi = runtime.previewProps.at(-1)?.ui;
        expect(previewUi).toMatchObject({ modelPicker: false });
        act(() => { screen.changeTextByTestId('settings-embed-name', 'Leads dashboard'); });
        expect(runtime.previewProps.at(-1)?.ui).toBe(previewUi);
        await act(async () => { screen.findByTestId('settings-embed-change-model-switch')!.props.onValueChange(true); });
        expect(runtime.previewProps.at(-1)?.ui).toMatchObject({ modelPicker: true });

        // What Approve lets visitors do is readable before somebody switches it on, and stays there.
        expect(screen.findByTestId('api-token-grant-approve-switch')?.props.value).toBe(false);
        expect(screen.getTextContent()).toContain(t('settingsEmbeds.capabilities.approveOn'));
        expect(screen.getTextContent()).not.toContain(t('settingsApiTokens.grant.approve.off'));
        await act(async () => { screen.findByTestId('api-token-grant-approve-switch')!.props.onValueChange(true); });
        const text = screen.getTextContent();
        expect(text).toContain(t('settingsEmbeds.capabilities.approveOn'));
        expect(text).not.toContain(t('settingsApiTokens.grant.approve.on'));
        expect(screen.findByTestId('settings-embed-key-reach')).toBeTruthy();
        // The preview shows what this access really allows: with Send off it is an approve-only chat (AUD-UI N1).
        expect(runtime.previewProps.at(-1)?.access).toEqual({ send: true, approve: true });
        await act(async () => { screen.findByTestId('settings-embed-send-switch')!.props.onValueChange(false); });
        expect(runtime.previewProps.at(-1)?.access).toEqual({ send: false, approve: true });
        await act(async () => { screen.findByTestId('settings-embed-send-switch')!.props.onValueChange(true); });

        await screen.pressByTestIdAsync('settings-embed-create');
        await until(() => {
            expect(harness.controller.getState().createError,
                JSON.stringify(harness.requests.map(request => request.path))).toBeNull();
            expect(harness.controller.getState().reveal).not.toBeNull();
        });

        const { ApiTokenCreateModal } = await import('../apiTokens/ApiTokenCreateModal');
        expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
            component: ApiTokenCreateModal,
            props: expect.objectContaining({
                controller: harness.controller,
                revealAccessory: expect.anything(),
                // The reveal speaks of this embed and its key, not a generic API token (lab R1).
                revealCopy: { title: t('settingsEmbeds.reveal.title', { label: 'Leads dashboard' }), shownOnce: t('settingsEmbeds.reveal.shownOnce'), copy: t('settingsEmbeds.reveal.copy') },
            }),
        }));
        // The embed exists now: the page behind the one-time reveal is its detail, never the filled
        // create form that would invite a second create (lab R1).
        const createdId = harness.controller.getState().reveal!.apiToken.tokenId;
        expect(runtime.replace).toHaveBeenCalledWith(`/settings/embeds/${encodeURIComponent(createdId)}`);

        const [created] = createRequests(harness.requests);
        expect(created?.body).toMatchObject({
            label: { content: { t: 'plain', v: 'Leads dashboard' }, recipients: [] },
            expiresAt: null,
            grant: expect.objectContaining({ approve: true, permissionModes: ['default'] }),
            embedConfig: expect.objectContaining({ v: 1 }),
        });
        expect((created?.body.grant as { actions: { ids: string[] } }).actions.ids).toContain('session.model.set');
        // A plain Account mints a keyless parent.
        expect(created?.body.encryption).toBeUndefined();
        expect(createRequests(harness.requests)).toHaveLength(1);
    }, 180_000);

    it('recovers a lost Embed create before allowing another create', async () => {
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain', failure: 'network' });
        const screen = await renderCreate(harness);
        await until(() => expect(harness.controller.getState().encryptionAvailability).toBe('plain'));
        act(() => { screen.changeTextByTestId('settings-embed-name', 'Leads dashboard'); });
        await screen.pressByTestIdAsync('settings-embed-create');

        const tokenId = String(createRequests(harness.requests)[0]?.body.tokenId);
        expect(harness.controller.getState().tokens.map(token => token.tokenId)).toContain(tokenId);
        expect(screen.findByTestId('settings-embed-create')?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain(t('settingsApiTokens.encryption.outcomeUnknown'));
        await screen.pressByTestIdAsync('settings-api-tokens-create-recovery-refresh');
        expect(screen.findByTestId('settings-embed-create')?.props.disabled).toBe(true);
        expect(createRequests(harness.requests)).toHaveLength(1);

        // A later authoritative list proves the attempt's row is gone.
        harness.removeRow(tokenId);
        await screen.pressByTestIdAsync('settings-api-tokens-create-recovery-refresh');
        expect(screen.findByTestId('settings-embed-create')?.props.disabled).toBe(false);
        expect(screen.getTextContent()).not.toContain(t('settingsApiTokens.encryption.outcomeUnknown'));
        expect(screen.findByTestId('settings-api-tokens-create-recovery')).toBeNull();

        harness.setFailure(undefined);
        await screen.pressByTestIdAsync('settings-embed-create');
        expect(createRequests(harness.requests)).toHaveLength(2);
        expect(harness.controller.getState().reveal?.apiToken.label).toBe('Leads dashboard');
    }, 180_000);

    it.each(['embed', 'token'] as const)('shows edit guidance when the %s save reply is lost', async (kind) => {
        const tokenId = '11111111-1111-4111-8111-111111111111';
        const row = await embedRow(tokenId, 'Leads dashboard');
        const harness = await createApiTokenSettingsControllerHarness({
            mode: 'plain', updateFailure: 'lost-response',
            rows: [kind === 'embed' ? row : { ...row, embedConfig: null }],
        });
        const changeApprove = async (screen: Awaited<ReturnType<typeof renderScreen>>) => {
            await act(async () => { screen.findByTestId('api-token-grant-approve-switch')!.props.onValueChange(true); });
        };
        let screen: Awaited<ReturnType<typeof renderScreen>>;
        if (kind === 'embed') {
            const { ApiTokenSettingsScope } = await import('../apiTokens/collection/ApiTokenSettingsScope');
            const { EmbedEditScreen } = await import('./EmbedDetailScreen');
            runtime.routeParams = { tokenId };
            screen = await renderScreen(<ApiTokenSettingsScope controller={harness.controller}><EmbedEditScreen /></ApiTokenSettingsScope>);
            await until(() => expect(screen.findByTestId('api-token-grant-approve-switch')).toBeTruthy());
            await changeApprove(screen);
            await screen.pressByTestIdAsync('settings-embed-save');
        } else {
            const { ApiTokenCreateModal } = await import('../apiTokens/ApiTokenCreateModal');
            await harness.controller.refresh();
            expect(harness.controller.beginAccessEdit(tokenId)).toBe(true);
            const setChrome = vi.fn<(chrome: import('@/modal').CustomModalChromeConfig | null) => void>();
            screen = await renderScreen(<ApiTokenCreateModal mode="editAccess" controller={harness.controller} onClose={vi.fn()} setChrome={setChrome} />);
            await changeApprove(screen);
            const chrome = setChrome.mock.calls.at(-1)?.[0];
            if (chrome?.kind !== 'card') throw new Error('Expected the access editor footer');
            const footer = await renderScreen(<>{chrome.footer}</>);
            await footer.pressByTestIdAsync('settings-api-tokens-edit-save');
        }
        await until(() => expect(harness.readRow(tokenId)?.grant).toMatchObject({ approve: true }));
        expect(screen.getTextContent()).toContain(t('connectedServices.errors.accountStateUncertain'));
        expect(screen.getTextContent()).not.toContain(t('settingsApiTokens.encryption.outcomeUnknown'));
    }, 180_000);

    it.each([
        { mode: 'plain', folderId: 'leads', tagIds: [], lists: true },
        { mode: 'plain', folderId: null, tagIds: ['inbound'], lists: true },
        { mode: 'plain', folderId: null, tagIds: [], lists: false },
        { mode: 'e2ee', folderId: 'leads', tagIds: [], lists: false },
        { mode: 'e2ee', folderId: null, tagIds: ['inbound'], lists: false },
        { mode: null, folderId: 'leads', tagIds: [], lists: false },
        { mode: null, folderId: null, tagIds: ['inbound'], lists: false },
    ] as const)('shows Backend listing only for known Plain Accounts with a filter ($mode, $folderId, $tagIds)', async ({ mode, folderId, tagIds, lists }) => {
        const tokenId = '11111111-1111-4111-8111-111111111111';
        const row = await embedRow(tokenId, 'Leads dashboard');
        const { DEFAULT_EMBED_DRAFT } = await import('./embedDraft');
        const embedConfig = { ...DEFAULT_EMBED_DRAFT.config, organization: { folderId, tagIds: [...tagIds] } };
        const harness = await createApiTokenSettingsControllerHarness({ mode: mode ?? 'plain', rows: [{ ...row, embedConfig }] });
        const { InjectedAuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
        const { ApiTokenSettingsScope } = await import('../apiTokens/collection/ApiTokenSettingsScope');
        const { EmbedEditScreen } = await import('./EmbedDetailScreen');
        runtime.routeParams = { tokenId };
        const page = <ApiTokenSettingsScope controller={harness.controller}><EmbedEditScreen /></ApiTokenSettingsScope>;
        const screen = await renderScreen(mode ? <InjectedAuthProvider credentials={getCurrentAuth()!.credentials!}>{page}</InjectedAuthProvider> : page);
        await until(() => expect(screen.findByTestId('settings-embed-snippet-backend')).toBeTruthy());
        if (mode === 'plain') {
            await until(() => expect(screen.findByTestId('settings-embed-change-model-switch')).toBeTruthy());
        }
        const { CodeBlockView } = await import('@/components/ui/code/blocks/CodeBlockView');
        const backend = screen.findByType(CodeBlockView).props.code;
        if (lists) expect(backend).toContain('happier.embed.listSessions(');
        else expect(backend).not.toContain('listSessions(');
        if (mode !== 'plain') expect(backend).toContain('Keep the ids of the Sessions it starts.');
    }, 180_000);

    it('reveals a replacement key from the saved Embed in one press', async () => {
        const tokenId = '11111111-1111-4111-8111-111111111111';
        const { DEFAULT_EMBED_DRAFT, buildEmbedGrant } = await import('./embedDraft');
        const row = await embedRow(tokenId, 'Leads dashboard');
        const expiresAt = new Date(Date.now() + 8 * DAY_MS).toISOString();
        const embedConfig = { ...DEFAULT_EMBED_DRAFT.config, organization: { folderId: 'leads', tagIds: ['internal'] } };
        const grant = buildEmbedGrant({ ...DEFAULT_EMBED_DRAFT, config: embedConfig, access: {
            ...DEFAULT_EMBED_DRAFT.access, sites: ['https://dashboard.example.test'], targets: { sessions: ['leads-chat'], machines: [] },
        } });
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [{
            ...row, keyMissing: true, expiresAt, embedConfig, grant,
        }] });
        const { InjectedAuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
        const { ApiTokenSettingsScope } = await import('../apiTokens/collection/ApiTokenSettingsScope');
        const { EmbedEditScreen } = await import('./EmbedDetailScreen');
        runtime.routeParams = { tokenId };
        const screen = await renderScreen(
            <InjectedAuthProvider credentials={getCurrentAuth()!.credentials!}>
                <ApiTokenSettingsScope controller={harness.controller}><EmbedEditScreen /></ApiTokenSettingsScope>
            </InjectedAuthProvider>,
        );
        await until(() => expect(screen.findByTestId('settings-embed-create-replacement')).toBeTruthy());
        await screen.pressByTestIdAsync('settings-embed-create-replacement');
        await until(() => expect(harness.controller.getState().reveal?.apiToken.label).toBe('Leads dashboard'));
        expect(createRequests(harness.requests).map(({ body }) => body)).toEqual([
            expect.objectContaining({ expiresAt, embedConfig, grant }),
        ]);
        expect(harness.controller.getState().reveal?.apiToken.tokenId).not.toBe(tokenId);
    }, 180_000);

    it('saves Change model off from a fresh Plain Account Embed edit', async () => {
        const tokenId = '11111111-1111-4111-8111-111111111111';
        const { DEFAULT_EMBED_DRAFT, buildEmbedGrant } = await import('./embedDraft');
        const row = await embedRow(tokenId, 'Leads dashboard');
        const grant = buildEmbedGrant({ ...DEFAULT_EMBED_DRAFT, access: { ...DEFAULT_EMBED_DRAFT.access, changeModel: true } });
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [{ ...row, grant }] });
        const { InjectedAuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
        const credentials = getCurrentAuth()!.credentials!;
        const { ApiTokenSettingsScope } = await import('../apiTokens/collection/ApiTokenSettingsScope');
        const { EmbedEditScreen } = await import('./EmbedDetailScreen');
        runtime.routeParams = { tokenId };
        const screen = await renderScreen(
            <InjectedAuthProvider credentials={credentials}>
                <ApiTokenSettingsScope controller={harness.controller}><EmbedEditScreen /></ApiTokenSettingsScope>
            </InjectedAuthProvider>,
        );
        await until(() => expect(screen.findByTestId('settings-embed-change-model-switch')?.props.value).toBe(true));
        expect(screen.findByTestId('settings-embed-key-replacement')).toBeNull();
        await act(async () => { screen.findByTestId('settings-embed-change-model-switch')!.props.onValueChange(false); });
        await screen.pressByTestIdAsync('settings-embed-save');
        const { deriveEmbedAccessFromGrantV1 } = await import('@happier-dev/protocol/embed');
        const { ApiTokenGrantV1Schema } = await import('@happier-dev/protocol/auth/apiTokenGrant');
        const updatedGrant = ApiTokenGrantV1Schema.parse(harness.readRow(tokenId)?.grant);
        expect(deriveEmbedAccessFromGrantV1(updatedGrant).changeModel).toBe(false);
        expect(updatedGrant.actions?.ids).not.toContain('session.model.set');
        expect(screen.findByTestId('settings-embed-key-replacement')).toBeNull();
    }, 180_000);

    it('issues the grant for exactly the chosen chat and later moves it to another chat', async () => {
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain' });
        const { Modal } = await import('@/modal');
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const chats = [
            createSessionFixture({ id: 'pricing-chat', metadata: { ...createSessionFixture().metadata!, name: 'Pricing questions' } }),
            createSessionFixture({ id: 'onboarding-chat', metadata: { ...createSessionFixture().metadata!, name: 'Customer onboarding' } }),
        ];
        await act(async () => {
            storage.getState().applyServerScopedSessionListRows(harness.scope.serverId,
                chats.map(session => buildSessionListRenderableFromSession(session)), { source: 'query', mode: 'append' });
        });
        const pressDone = async (screen: Awaited<ReturnType<typeof renderCreate>>) => {
            const done = screen.root.findAll(node => typeof node.type === 'string'
                && node.props.accessibilityLabel === t('common.done') && typeof node.props.onPress === 'function');
            await act(async () => { done[0]!.props.onPress(); });
        };

        const screen = await renderCreate(harness);
        await until(() => expect(harness.controller.getState().encryptionAvailability).toBe('plain'));
        act(() => { screen.changeTextByTestId('settings-embed-name', 'Pricing assistant'); });
        expect(screen.findByTestId('settings-embed-targets')).toBeTruthy();
        await screen.pressByTestIdAsync('settings-embed-targets');
        await screen.pressByTestIdAsync('api-token-grant-targets-scope-only');
        await until(() => expect(screen.findByTestId('api-token-grant-session:pricing-chat')).toBeTruthy());
        await screen.pressByTestIdAsync('api-token-grant-session:pricing-chat');
        await pressDone(screen);
        // The key no longer reaches every chat, and the page says so.
        await until(() => expect(screen.findByTestId('settings-embed-key-reach')?.props.children).toBe(t('settingsEmbeds.detail.keyReachScoped')));
        await screen.pressByTestIdAsync('settings-embed-create');
        await until(() => expect(harness.controller.getState().reveal).not.toBeNull());
        const [created] = createRequests(harness.requests);
        expect((created?.body.grant as { targets: unknown }).targets).toEqual({ sessions: ['pricing-chat'], machines: [] });
        await screen.unmount();

        const tokenId = harness.controller.getState().reveal!.apiToken.tokenId;
        runtime.routeParams = { tokenId };
        const { ApiTokenSettingsScope } = await import('../apiTokens/collection/ApiTokenSettingsScope');
        const { EmbedEditScreen } = await import('./EmbedDetailScreen');
        const edit = await renderScreen(<ApiTokenSettingsScope controller={harness.controller}><EmbedEditScreen /></ApiTokenSettingsScope>);
        await until(() => expect(edit.findByTestId('settings-embed-targets')).toBeTruthy());
        expect(edit.findByTestId('settings-embed-key-reach')?.props.children).toBe(t('settingsEmbeds.detail.keyReachScoped'));
        await edit.pressByTestIdAsync('settings-embed-targets');
        await until(() => expect(edit.findByTestId('api-token-grant-session:onboarding-chat')).toBeTruthy());
        await edit.pressByTestIdAsync('api-token-grant-session:onboarding-chat');
        await edit.pressByTestIdAsync('api-token-grant-session:pricing-chat');
        await pressDone(edit);
        await edit.pressByTestIdAsync('settings-embed-save');
        await until(() => expect(harness.requests.filter(request => request.path === '/v1/auth/api-tokens/update')).toHaveLength(1));
        const [updated] = harness.requests.filter(request => request.path === '/v1/auth/api-tokens/update');
        expect((updated?.body.grant as { targets: unknown }).targets).toEqual({ sessions: ['onboarding-chat'], machines: [] });
    }, 180_000);

    it('waits for encryption, offers restore, then resumes the complete draft and mints an encrypted parent', async () => {
        let finishCheck!: () => void;
        const holdCurrentness = new Promise<void>((resolve) => { finishCheck = resolve; });
        const harness = await createApiTokenSettingsControllerHarness({ readiness: 'unavailable', holdCurrentness });
        const first = await renderCreate(harness);
        act(() => { first.changeTextByTestId('settings-embed-name', 'Leads dashboard'); });

        // Checking: an honest line, and no mint.
        await until(() => expect(first.findByTestId('settings-embed-encryption-checking')).toBeTruthy());
        await first.pressByTestIdAsync('settings-embed-create');
        expect(createRequests(harness.requests)).toHaveLength(0);

        // Unavailable on this device: still no mint, and Restore keeps the whole draft.
        finishCheck();
        await until(() => expect(harness.controller.getState().encryptionAvailability).toBe('unavailable'));
        await first.pressByTestIdAsync('settings-embed-create');
        expect(createRequests(harness.requests)).toHaveLength(0);
        await first.pressByTestIdAsync('settings-embed-expiry:30d');
        await first.pressByTestIdAsync('settings-embed-restore-encryption');
        const destination = new URL(String(runtime.push.mock.calls.at(-1)?.[0]), 'https://app.test');
        expect(destination.pathname).toBe('/restore/manual');
        expect(destination.searchParams.get('returnTo')).toBe('/settings/embeds/new');
        expect(destination.searchParams.get('expectedAccountId')).toBe('account-a');
        await first.unmount();

        // The secret key was restored: the restore screen returns to the create page with the same draft.
        harness.setReadiness('available');
        runtime.routeParams = Object.fromEntries([...destination.searchParams.entries()].filter(([key]) => key !== 'returnTo'));
        const resumed = await renderCreate(harness);
        await until(() => expect(harness.controller.getState().encryptionAvailability).toBe('ready'));
        expect(resumed.findByTestId('settings-embed-e2ee-trust')).toBeTruthy();
        expect(resumed.findByTestId('settings-embed-recovery-reach')).toBeTruthy();

        await resumed.pressByTestIdAsync('settings-embed-create');
        // Reversible creation uses the reviewed in-page draft (OWNER-RULINGS 2026-10-16);
        // the restored encryption context must reach the real Action and Home unchanged.
        await until(() => {
            expect(harness.controller.getState().createError).toBeNull();
            expect(harness.controller.getState().reveal).not.toBeNull();
        });
        const [created] = createRequests(harness.requests);
        expect(created?.body).toMatchObject({
            label: { content: { t: 'encrypted' } },
            grant: expect.objectContaining({ permissionModes: ['default'] }),
            embedConfig: expect.objectContaining({ v: 1 }),
        });
        const label = projectPrivateLabelForRecipientV1({
            stored: PrivateLabelStoredV1Schema.parse(created?.body.label),
            recipientAccountId: harness.scope.accountId,
        });
        expect(await createPrivateLabelClient(harness.scope).open({
            binding: { entity: 'account_api_token', field: 'label', id: harness.controller.getState().reveal!.apiToken.tokenId },
            label,
            readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' },
        })).toBe('Leads dashboard');
        expect(daysFromNow(created?.body.expiresAt)).toBe(30);
        // An encrypted Account mints a parent that can open session keys, revealed as a combined credential.
        expect(Object.keys(created?.body.encryption as object)).toEqual(['access']);
        expect(parseAccountApiTokenCredentialV1(harness.controller.getState().reveal?.token ?? '')).not.toBeNull();
    }, 180_000);
});
