import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { CLOUD_COMPUTER_OFFER_PATH_V1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { ManagedMachineReadV1Schema, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { POOL_KEEP_READY_MET } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import type { MachinePoolMemberEligibilityV1, MachinePoolPrivateViewV1, MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';

import { createDeferred, createMachineFixture, createPlainMachineRowFixture, renderScreen } from '@/dev/testkit';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createAccountSettingsHttpBoundary } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { getServerProfileById, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storage';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import type { SelectionListStep } from '@/components/ui/selectionList';
import { Modal, ModalProvider } from '@/modal';
import '@/sync/syncEngine';
import { sync } from '@/sync/sync';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { settingsParse } from '@/sync/domains/settings/settings';
import { publishMachineActivities } from '@/sync/domains/machines/machineActivity';
import { resetMachinePoolSyncRuntimeForTests } from '@/sync/engine/machines/machinePoolSyncRuntime';
import { invalidateMachinePoolProjection } from '@/sync/engine/machines/machinePoolProjection';
import { FocusReturnProvider } from '@/keyboard/focusReturn';
import { MachinePoolsSection, machinePoolSettingsRowTestId } from '../sections/MachinePoolsSection';
import { t } from '@/text';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { formatCloudComputerHoursReset } from '../managed/cloudComputerPresentation';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';

function ApprovalCommandPublication() {
    const commands = useCurrentUiContextComposedCommands();
    const enrichment = React.useMemo(() => ({ commands }), [commands]);
    usePublishCurrentUiContext(enrichment);
    return null;
}
function ApprovalCommandPage({ children }: React.PropsWithChildren) {
    return <CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}>
        <ApprovalCommandPublication />{children}
    </CurrentUiContextCommandsProvider>;
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const boundaries = vi.hoisted(() => ({
    serverId: '',
    pools: null as MachinePoolViewV1[] | null,
    machines: [] as Machine[],
    presets: [] as ManagedMachinePresetV1[],
    memberEligibility: null as null | readonly MachinePoolMemberEligibilityV1[],
    memberEligibilityUnavailable: false,
    loadLimitsSupported: false,
    machineStatus: 'idle' as 'idle' | 'loading' | 'signedOut' | 'error',
    create: vi.fn<(serverId: string, input: Record<string, unknown>) => Promise<MachinePoolViewV1>>(),
    update: vi.fn<(serverId: string, input: Record<string, unknown>) => Promise<MachinePoolViewV1>>(),
    remove: vi.fn<(serverId: string, input: Record<string, unknown>) => Promise<void>>(),
    back: vi.fn(),
    // The native stack header the page hands its phone actions to (a platform navigation boundary).
    navigation: {
        setOptions: vi.fn<(options: Record<string, unknown>) => void>(),
        dispatch: vi.fn<(action: { type: 'REPLACE'; href: string }) => void>(),
    },
    preventReplace: null as ((event: { data: { action: unknown } }) => void) | null,
    push: vi.fn(),
    replace: vi.fn(),
    dismissTo: vi.fn(),
    setParams: vi.fn(),
    routeStack: ['/settings/machines'] as string[],
    request: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
    pressableFocus: vi.fn<(testID: string | null) => void>(),
    textInputFocus: vi.fn<(testID: string | null) => void>(),
    accessibilityFocus: vi.fn<(reactTag: number) => void>(),
    randomUUID: vi.fn(() => '00000000-0000-4000-8000-000000000001'),
}));

const artifactStore = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
let accountSettingsBoundary: ReturnType<typeof createAccountSettingsHttpBoundary> | null = null;
let accountSettings = settingsParse({});
let accountSettingsVersion = 0;

vi.mock('react-native', async () => {
    const {
        createFocusablePressableMock,
        createFocusableTextInputMock,
        createReactNativeNativeMock,
    } = await import('@/dev/testkit/mocks/reactNative');
    const base = await createReactNativeNativeMock(
        { platformOS: 'ios' },
        {
            AccessibilityInfo: {
                setAccessibilityFocus: (reactTag: number) => boundaries.accessibilityFocus(reactTag),
            },
            findNodeHandle: () => 41,
        },
    );
    return {
        ...base,
        Pressable: createFocusablePressableMock(
            () => undefined,
            (props) => boundaries.pressableFocus(typeof props.testID === 'string' ? props.testID : null),
        ),
        TextInput: createFocusableTextInputMock(
            () => undefined,
            (props) => boundaries.textInputFocus(typeof props.testID === 'string' ? props.testID : null),
        ),
    };
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
      navigation: boundaries.navigation,
      pathname: () => boundaries.routeStack.at(-1)?.split('?')[0] ?? '/',
      params: () => {
        const route = boundaries.routeStack.at(-1) ?? '/';
        const url = new URL(route, 'https://happier.test');
        const id = url.pathname.startsWith('/inbox/approvals/')
            ? url.pathname.slice('/inbox/approvals/'.length)
            : undefined;
        return { ...(id ? { id } : {}), ...Object.fromEntries(url.searchParams.entries()) };
      },
      router: {
        canGoBack: () => boundaries.routeStack.length > 1,
        back: () => {
            boundaries.back();
            if (boundaries.routeStack.length > 1) boundaries.routeStack.pop();
        },
        push: (href) => {
            const route = String(href);
            boundaries.push(route);
            boundaries.routeStack.push(route);
        },
        replace: (href) => {
            const route = String(href);
            if (boundaries.preventReplace) {
                boundaries.preventReplace({ data: { action: { type: 'REPLACE', href: route } } });
                return;
            }
            boundaries.replace(route);
            boundaries.routeStack.splice(-1, 1, route);
        },
        dismissTo: (href) => {
            const route = String(href);
            boundaries.dismissTo(route);
            const targetIndex = boundaries.routeStack
                .map((entry: string) => entry.split('?')[0])
                .lastIndexOf(route);
            boundaries.routeStack.splice(targetIndex >= 0 ? targetIndex + 1 : 0);
            if (targetIndex < 0) boundaries.routeStack.push(route);
        },
        setParams: (params) => boundaries.setParams(params),
      },
    }).module;
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ renderCustomModals: true, settleTransientConfirmations: false }).module;
});
vi.mock('@/platform/randomUUID', () => ({ randomUUID: () => boundaries.randomUUID() }));
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock({
        isFocused: true,
        usePreventRemove: (prevent, callback) => {
            React.useEffect(() => {
                if (!prevent) return;
                boundaries.preventReplace = callback;
                return () => { boundaries.preventReplace = null; };
            }, [prevent, callback]);
        },
    });
});

const poolView = (revision: number, memberState: 'connected' | 'offline' | 'revoked' = 'connected') => ({
    pool: {
        id: '00000000-0000-4000-8000-000000000002',
        name: 'Development',
        description: null,
        revision,
        createdAt: 1,
        updatedAt: revision,
        members: [{ machineId: 'machine-a', priorityTier: 2, enabled: true, state: memberState }],
    },
    availability: { state: 'known' as const, connectedCount: 1, enabledCount: 1 },
}) satisfies MachinePoolViewV1;

const twoTierPool = (revision: number) => ({
    pool: {
        id: '00000000-0000-4000-8000-000000000003',
        name: 'Development',
        description: null,
        revision,
        createdAt: 1,
        updatedAt: revision,
        members: [
            { machineId: 'machine-a', priorityTier: 0, enabled: true, state: 'connected' as const },
            { machineId: 'machine-b', priorityTier: 1, enabled: true, state: 'connected' as const },
        ],
    },
    availability: { state: 'known' as const, connectedCount: 2, enabledCount: 2 },
}) satisfies MachinePoolViewV1;

function poolWire(view: MachinePoolViewV1): MachinePoolPrivateViewV1 {
    return {
        ...view,
        pool: {
            ...view.pool,
            name: {
                kind: 'available',
                label: { content: { t: 'plain', v: view.pool.name }, recipientEnvelope: null },
            },
            description: view.pool.description === null
                ? null
                : {
                    kind: 'available',
                    label: { content: { t: 'plain', v: view.pool.description }, recipientEnvelope: null },
                },
        },
    };
}

const sameTierPool = (revision: number) => ({
    pool: {
        id: '00000000-0000-4000-8000-000000000004',
        name: 'Development',
        description: null,
        revision,
        createdAt: 1,
        updatedAt: revision,
        members: [
            { machineId: 'machine-a', priorityTier: 0, enabled: true, state: 'connected' as const },
            { machineId: 'machine-b', priorityTier: 0, enabled: true, state: 'connected' as const },
            { machineId: 'machine-z', priorityTier: 0, enabled: true, state: 'connected' as const },
        ],
    },
    availability: { state: 'known' as const, connectedCount: 3, enabledCount: 3 },
}) satisfies MachinePoolViewV1;

const initialStorageState = getStorage().getState();
const initialSyncCredentials = sync.getCredentials();
const featureResponse = {
    features: { machines: { enabled: true, pools: { enabled: true } } },
    capabilities: { accountStoredContentCompatibility: {
        v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
        currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
        declarationTransport: 'http-header-and-socket-auth-v1',
    } },
};

function machineMetadata(displayName: string): NonNullable<Machine['metadata']> {
    const metadata = createMachineFixture().metadata;
    if (!metadata) throw new Error('Canonical Machine fixture must include metadata');
    return { ...metadata, displayName };
}

async function readInput(init?: RequestInit): Promise<Record<string, unknown>> {
    return JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
}

function requireUiApproval(actionIds: readonly ('machines.pools.create' | 'machines.pools.update' | 'machines.pools.delete')[]): void {
    let actionsSettingsV1 = accountSettings.actionsSettingsV1;
    for (const actionId of actionIds) {
        actionsSettingsV1 = setActionApprovalOverride({
            settings: actionsSettingsV1, actionId, surface: 'ui', approvalRequired: true,
        });
    }
    accountSettings = settingsParse({ ...accountSettings, actionsSettingsV1 });
    getStorage().getState().applySettingsLocal({ actionsSettingsV1: accountSettings.actionsSettingsV1 });
    if (!accountSettingsBoundary) throw new Error('Expected Account Settings boundary');
    accountSettingsBoundary.replaceAccountSettings('account-a', {
        content: { t: 'plain', v: accountSettings },
        version: ++accountSettingsVersion,
    });
}

async function actionResponse(url: string, init?: RequestInit): Promise<Response> {
    const input = await readInput(init);
    const pathname = new URL(url).pathname;
    if (pathname === '/v1/auth/ping' || pathname === '/health') return Response.json({ ok: true });
    if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return Response.json(featureResponse);
    if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
    if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
    // Census callers add projection query parameters; route by the HTTP pathname.
    if (pathname === '/v1/machines') return Response.json(boundaries.machines.map(machine =>
        createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine })));
    const settingsResponse = accountSettingsBoundary?.handle(url, init);
    if (settingsResponse) return settingsResponse;
    const artifactResponse = artifactStore.handle(pathname, init);
    if (artifactResponse) return artifactResponse;
    if (pathname === '/v1/account/private-labels/recipient-census') {
        return Response.json({ contentEncryptionMode: 'plain', recipients: [] });
    }
    if (pathname === '/v1/machines/presets/list') return Response.json({ kind: 'listed', presets: boundaries.presets });
    const action = pathname.split('/').at(-1) ?? '';
    try {
        if (action === 'list') return Response.json({ pools: (boundaries.pools ?? []).map(poolWire),
            ...(boundaries.loadLimitsSupported ? { loadLimitsSupported: true } : {}),
            ...(Array.isArray(input.memberMachineIds) && !boundaries.memberEligibilityUnavailable ? { memberEligibility: boundaries.memberEligibility
                ?? input.memberMachineIds.map((machineId) => ({ machineId, eligible: true })) } : {}),
        });
        if (action === 'create') return Response.json(poolWire(await boundaries.create(boundaries.serverId, input)));
        if (action === 'update') return Response.json(poolWire(await boundaries.update(boundaries.serverId, input)));
        if (action === 'delete') {
            if (input.prepareDelete === true) {
                if (!boundaries.pools?.some(view => view.pool.id === input.poolId)) {
                    return Response.json({ code: 'pool_not_found' }, { status: 404 });
                }
                return Response.json({ witness: 'broker-assignment-witness' });
            }
            await boundaries.remove(boundaries.serverId, input);
            boundaries.pools = boundaries.pools?.filter(view => view.pool.id !== input.poolId) ?? null;
            return Response.json({ poolId: input.poolId, deleted: true });
        }
        return Response.json({ code: 'invalid_request', message: `Unexpected action ${action}` }, { status: 400 });
    } catch (cause) {
        const { MachinePoolActionError } = await import('@/sync/api/machines/machinePoolActions');
        if (cause instanceof MachinePoolActionError) {
            const detail = cause.detail?.code === 'pool_changed' && cause.currentView
                ? { ...cause.detail, current: poolWire(cause.currentView) }
                : cause.detail;
            return Response.json(detail, { status: cause.status });
        }
        throw cause;
    }
}

/** Delete lives in the saved pool's `⋯` menu: choose it there, as a person would. */
async function chooseDelete(screen: Awaited<ReturnType<typeof renderScreen>>): Promise<void> {
    const menu = screen.root.findAll((node) => node.props?.testID === 'settings.machinePools.editor.menu'
        && typeof node.props?.onSelect === 'function')[0];
    if (!menu) throw new Error('Expected the pool ⋯ menu');
    await act(async () => { await menu.props.onSelect('delete'); });
}
async function publishBoundaryState(): Promise<void> {
    const { storage } = await import('@/sync/domains/state/storage');
    storage.setState({
        profileScope: { serverId: boundaries.serverId, accountId: 'account-a' },
        settingsScope: { serverId: boundaries.serverId, accountId: 'account-a' },
        machineListByServerId: { [boundaries.serverId]: boundaries.machines },
        machineListStatusByServerId: { [boundaries.serverId]: boundaries.machineStatus },
        machinePoolListByServerId: { [boundaries.serverId]: boundaries.pools },
        machinePoolListStatusByServerId: { [boundaries.serverId]: boundaries.pools === null ? 'loading' : 'idle' },
        machinePoolAccountIdByServerId: { [boundaries.serverId]: 'account-a' },
    });
}

describe('MachinePoolEditorScreen', () => {
    beforeEach(async () => {
        resetMachinePoolSyncRuntimeForTests();
        resetServerFeaturesClientForTests();
        invalidateAccountEncryptionModeCache();
        getStorage().setState(initialStorageState, true);
        boundaries.serverId = (await upsertAndActivateServer({ serverUrl: 'https://machine-pools-editor.test', name: 'Machine Pools Test' })).id;
        accountSettings = settingsParse({});
        accountSettingsVersion = 1;
        accountSettingsBoundary = createAccountSettingsHttpBoundary({
            serverUrl: 'https://machine-pools-editor.test',
            initialAccounts: [{ accountId: 'account-a', snapshot: {
                content: { t: 'plain', v: accountSettings }, version: accountSettingsVersion,
            } }],
        });
        boundaries.pools = [];
        boundaries.machines = [];
        boundaries.presets = [];
        boundaries.memberEligibility = null;
        boundaries.memberEligibilityUnavailable = false;
        boundaries.loadLimitsSupported = false;
        boundaries.machineStatus = 'idle';
        boundaries.create.mockReset();
        boundaries.update.mockReset();
        boundaries.remove.mockReset();
        vi.mocked(Modal.show).mockClear();
        vi.mocked(Modal.alert).mockClear();
        boundaries.navigation.dispatch.mockReset().mockImplementation(({ href }) => {
            boundaries.replace(href);
            boundaries.routeStack.splice(-1, 1, href);
        });
        vi.mocked(Modal.confirm).mockReset().mockResolvedValue(true);
        boundaries.back.mockReset();
        boundaries.push.mockReset();
        boundaries.replace.mockReset();
        boundaries.dismissTo.mockReset();
        boundaries.setParams.mockReset();
        boundaries.routeStack = ['/settings/machines'];
        artifactStore.clear();
        boundaries.pressableFocus.mockReset();
        boundaries.textInputFocus.mockReset();
        boundaries.accessibilityFocus.mockReset();
        boundaries.randomUUID.mockReset().mockReturnValue('00000000-0000-4000-8000-000000000001');
        Reflect.set(sync, 'credentials', { token: createAccountTokenForTests('account-a') });
        boundaries.request.mockReset().mockImplementation((url: string, init?: RequestInit) => actionResponse(url, init));
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token: createAccountTokenForTests('account-a') });
        setRuntimeFetch((url, init) => boundaries.request(String(url), init));
        await getServerFeaturesSnapshot({ serverId: boundaries.serverId, force: true });
        await act(async () => publishBoundaryState());
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    });

    it('opens the same pending pool approval by press and opaque command and retires the hidden address', async () => {
        // Terminal provenance has Account automation authority in UI; Ask creates the ordinary durable request.
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'account-a', session: 'terminal-test' })).toString('base64url')}.test` };
        vi.mocked(TokenStorage.getCredentialsForServerUrl).mockResolvedValue(credentials);
        Reflect.set(sync, 'credentials', credentials);
        requireUiApproval(['machines.pools.create']);
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderMountedCurrentUiContext(<ApprovalCommandPage><MachinePoolEditorScreen serverId={boundaries.serverId} /></ApprovalCommandPage>);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Build farm'));
        await screen.pressByTestIdAsync('settings.machinePools.editor.save');
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.approval')).not.toBeNull());
        expect(boundaries.create).not.toHaveBeenCalled();
        const executor = createDefaultActionExecutor();
        const readCommands = async () => {
            const read = await executor.execute('ui.current_context.read', {}, { surface: 'agent' });
            if (!read.ok) throw new Error('Expected pool approval context');
            return CurrentUiContextSnapshotV1Schema.parse(read.result).commands;
        };
        const inventory = await readCommands();
        expect(inventory.map(command => command.title)).toEqual([t('approvals.details')]);
        await screen.pressByTestIdAsync('settings.machinePools.editor.approval');
        const expectedRoute = boundaries.push.mock.lastCall?.[0];
        expect(expectedRoute).toContain('/inbox/approvals/');
        expect(expectedRoute).toContain(`serverId=${encodeURIComponent(boundaries.serverId)}&completionHref=${encodeURIComponent('/settings/machines')}`);
        await act(async () => { expect(await executor.execute('ui.current_context.command.invoke',
            { commandId: inventory[0]!.id }, { surface: 'agent' })).toMatchObject({ ok: true }); });
        expect(boundaries.push.mock.lastCall?.[0]).toBe(expectedRoute);
        await screen.update(<ApprovalCommandPage />);
        expect(await readCommands()).toEqual([]);
        expect(await executor.execute('ui.current_context.command.invoke', { commandId: inventory[0]!.id }, { surface: 'agent' }))
            .toMatchObject({ ok: false });
        await screen.unmount();
    });

    it('honors the pool Delete waiver without a second UI confirmation', async () => {
        boundaries.pools = [poolView(1)];
        await act(async () => publishBoundaryState());
        getStorage().getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'machines.pools.delete': ['ui'] },
        }) });
        vi.mocked(Modal.confirm).mockResolvedValue(false);
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={poolView(1).pool.id} />);
        await chooseDelete(screen);
        await vi.waitFor(() => expect(boundaries.remove).toHaveBeenCalledOnce());
        expect(boundaries.remove.mock.calls[0]?.[1]).toEqual({ poolId: poolView(1).pool.id, expectedRevision: 1 });
        expect(artifactStore.list()).toHaveLength(0);
        expect(boundaries.replace).toHaveBeenCalledWith('/settings/machines');
    });

    it('offers only Homes in "Choose a Home"; leaving is the shell\'s Back, never another choice row', async () => {
        const { MachinePoolEditorRoute } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorRoute params={{}} />);
        await act(async () => {});

        expect(screen.findByTestId(`settings.machinePools.home.${boundaries.serverId}`)).toBeTruthy();
        expect(screen.findByTestId('settings.machinePools.home.back')).toBeFalsy();
    });

    it('keeps Create disabled until the pool has a name, and sends nothing for a blank one', async () => {
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);
        boundaries.request.mockClear();

        expect(screen.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(true);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', '   '));
        expect(screen.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(true);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Build farm'));
        expect(screen.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(false);
        expect(boundaries.create).not.toHaveBeenCalled();
    });

    it.each([
        { state: 'known', connectedCount: 1, enabledCount: 1 },
        { state: 'unknown' },
    ] as const)('keeps a Team member pool read-only with the owner availability $state', async availability => {
        const view = poolView(1);
        boundaries.pools = [{ ...view, pool: { ...view.pool, description: 'Linux hosts for container builds.', audience: { kind: 'team', teamId: 'team-build' }, members: [] },
            availability, access: { canManage: false, canResolve: false, canViewMembers: false } }];
        await act(async () => publishBoundaryState());
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const { t } = await import('@/text');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={view.pool.id} />);
        // A member reads the pool: what it is for and that its machines are private, with no form it cannot save.
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.membersPrivate')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Linux hosts for container builds.');
        expect(screen.getTextContent()).toContain(availability.state === 'known'
            ? t('machinePools.availabilityKnown', { connected: 1, enabled: 1 })
            : t('machinePools.availabilityUnknown'));
        expect(screen.getTextContent()).toContain(t('machinePools.membersPrivateHelp', { pool: 'Development' }));
        expect(screen.findByTestId('settings.machinePools.editor.name')).toBeNull();
        expect(screen.findByTestId('settings.machinePools.editor.save')).toBeNull();
        expect(screen.findByTestId('settings.machinePools.editor.delete')).toBeNull();
        expect(screen.findByTestId('settings.machinePools.editor.addMachines')).toBeNull();
        expect(boundaries.update).not.toHaveBeenCalled();
    });

    it('preserves the Team audience when the custodian saves pool details', async () => {
        const view = poolView(1);
        boundaries.pools = [{ ...view, pool: { ...view.pool, audience: { kind: 'team', teamId: 'team-build' } },
            access: { canManage: true, canResolve: true, canViewMembers: true } }];
        await act(async () => publishBoundaryState());
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={view.pool.id} />);
        expect(screen.getTextContent()).toContain(t('machinePools.availabilityKnown', { connected: 1, enabled: 1 }));
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Team build farm'));
        await act(async () => screen.pressByTestId('settings.machinePools.editor.save'));
        await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());
        expect(boundaries.update.mock.calls[0]?.[1]).toMatchObject({ audience: { kind: 'team', teamId: 'team-build' } });
    });

    it('withdraws the Team audience through the existing audience field', async () => {
        const view = poolView(1);
        boundaries.pools = [{ ...view, pool: { ...view.pool, audience: { kind: 'team', teamId: 'team-build' } },
            access: { canManage: true, canResolve: true, canViewMembers: true } }];
        await act(async () => publishBoundaryState());
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={view.pool.id} />);
        const field = screen.root.findAll(node => node.props.testID === 'settings.machinePools.editor.audience'
            && typeof node.props.row?.onChange === 'function')[0];
        if (!field) throw new Error('Expected the pool audience field');
        await act(async () => field.props.row.onChange(''));
        await act(async () => screen.pressByTestId('settings.machinePools.editor.save'));
        await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());
        expect(boundaries.update.mock.calls[0]?.[1]).toMatchObject({ audience: { kind: 'private' } });
    });

    it('hands Create and Cancel to the native header on a phone instead of stacking them under the title', async () => {
        const [{ MachinePoolEditorScreen }, { NavigationTitleChromeProvider }] = await Promise.all([
            import('./MachinePoolEditorScreen'),
            import('@/components/ui/layout/PageHeader'),
        ]);
        const screen = await renderScreen(
            <NavigationTitleChromeProvider showsTitle>
                <MachinePoolEditorScreen serverId={boundaries.serverId} />
            </NavigationTitleChromeProvider>,
        );

        const headingTexts = () => screen.root.findAll((node) =>
            typeof node.type === 'string' && node.props.accessibilityRole === 'header',
        ).flatMap((node) => React.Children.toArray(node.props.children));
        expect(headingTexts()).not.toContain(t('machinePools.newPoolTitle'));
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Build farm'));
        expect(headingTexts()).toContain('Build farm');
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', ''));

        const published = boundaries.navigation.setOptions.mock.calls
            .map(([options]) => options as { headerRight?: () => React.ReactElement; headerLeft?: () => React.ReactElement })
            .filter((options) => options.headerRight || options.headerLeft);
        expect(published.length).toBeGreaterThan(0);
        const options = published.at(-1)!;
        // The page itself keeps neither button: one primary lives in the chrome, beside the title it shows.
        expect(screen.findByTestId('settings.machinePools.editor.save')).toBeNull();
        expect(screen.findByTestId('settings.machinePools.editor.cancel')).toBeNull();

        const header = await renderScreen(<>{options.headerLeft?.()}{options.headerRight?.()}</>);
        expect(header.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(true);
        await header.pressByTestIdAsync('settings.machinePools.editor.cancel');
        // Cancel leaves the form (back, or the Machines fallback when there is no history).
        expect(boundaries.back.mock.calls.length + boundaries.replace.mock.calls.length).toBeGreaterThan(0);
    });

    it('keeps Save disabled on a saved pool until something changes', async () => {
        boundaries.pools = [twoTierPool(1)];
        boundaries.machines = [
            createMachineFixture({ id: 'machine-a', metadata: machineMetadata('Mac Studio') }),
            createMachineFixture({ id: 'machine-b', metadata: machineMetadata('Linux box') }),
        ];
        await publishBoundaryState();
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={twoTierPool(1).pool.id} />);

        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Development'));
        expect(screen.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(true);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Development 2'));
        expect(screen.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(false);
    });

    describe('busy limits', () => {
        const CPU = 'settings.machinePools.editor.maximumCpuBusyPercent';
        const MEMORY = 'settings.machinePools.editor.minimumFreeMemoryPercent';
        const SAVE = 'settings.machinePools.editor.save';
        const poolId = twoTierPool(1).pool.id;
        const openPool = async (pool: MachinePoolViewV1) => {
            boundaries.pools = [pool];
            await act(async () => publishBoundaryState());
            await act(async () => { await invalidateMachinePoolProjection(boundaries.serverId); });
            const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
            const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={poolId} />);
            await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Development'));
            return screen;
        };

        it('saves the limit that was set, shows it again and clears it', async () => {
            boundaries.loadLimitsSupported = true;
            boundaries.update.mockImplementation(async (_serverId, input) => {
                const { maximumCpuBusyPercent } = input;
                const saved = twoTierPool(2);
                return { ...saved, pool: { ...saved.pool, ...(typeof maximumCpuBusyPercent === 'number' ? { maximumCpuBusyPercent } : {}) } };
            });
            const first = await openPool(twoTierPool(1));
            expect(first.findByTestId(CPU)?.props.value).toBe('');
            await act(async () => first.changeTextByTestId(CPU, '80'));
            await first.pressByTestIdAsync(SAVE);
            await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());
            expect(boundaries.update.mock.calls[0]?.[1]).toMatchObject({ maximumCpuBusyPercent: 80 });
            expect(boundaries.update.mock.calls[0]?.[1]).not.toHaveProperty('minimumFreeMemoryPercent');
            await first.unmount();

            const saved = twoTierPool(2);
            const second = await openPool({ ...saved, pool: { ...saved.pool, maximumCpuBusyPercent: 80, minimumFreeMemoryPercent: 10 } });
            expect(second.findByTestId(CPU)?.props.value).toBe('80');
            expect(second.findByTestId(MEMORY)?.props.value).toBe('10');
            await act(async () => second.changeTextByTestId(CPU, ''));
            await second.pressByTestIdAsync(SAVE);
            await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledTimes(2));
            expect(boundaries.update.mock.calls[1]?.[1]).toMatchObject({ maximumCpuBusyPercent: null });
            expect(boundaries.update.mock.calls[1]?.[1]).not.toHaveProperty('minimumFreeMemoryPercent');
        });

        it('sends a new pool only the limit that was filled in', async () => {
            boundaries.loadLimitsSupported = true;
            boundaries.create.mockResolvedValue(twoTierPool(1));
            await act(async () => { await invalidateMachinePoolProjection(boundaries.serverId); });
            const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
            const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);
            await vi.waitFor(() => expect(screen.findByTestId(MEMORY)).not.toBeNull());
            await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Build farm'));
            await act(async () => screen.changeTextByTestId(MEMORY, '15'));
            await screen.pressByTestIdAsync(SAVE);
            await vi.waitFor(() => expect(boundaries.create).toHaveBeenCalledOnce());
            expect(boundaries.create.mock.calls[0]?.[1]).toMatchObject({ minimumFreeMemoryPercent: 15 });
            expect(boundaries.create.mock.calls[0]?.[1]).not.toHaveProperty('maximumCpuBusyPercent');
        });

        it('refuses a limit outside 1 to 100 at its field and holds Save until it is right', async () => {
            boundaries.loadLimitsSupported = true;
            const screen = await openPool(twoTierPool(1));
            for (const wrong of ['0', '101', '12.5', 'abc']) {
                await act(async () => screen.changeTextByTestId(MEMORY, wrong));
                expect(screen.findByTestId(`${MEMORY}.error`)).not.toBeNull();
                expect(screen.findByTestId(`${CPU}.error`)).toBeNull();
                expect(screen.findByTestId(SAVE)?.props.disabled).toBe(true);
            }
            await act(async () => screen.changeTextByTestId(MEMORY, '100'));
            expect(screen.findByTestId(`${MEMORY}.error`)).toBeNull();
            expect(screen.findByTestId(SAVE)?.props.disabled).toBe(false);
        });

        it('offers no limits on a Home that cannot save them, and leaves them out', async () => {
            boundaries.update.mockResolvedValue(twoTierPool(2));
            const screen = await openPool(twoTierPool(1));
            expect(screen.findByTestId(CPU)).toBeNull();
            expect(screen.findByTestId(MEMORY)).toBeNull();
            await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Development 2'));
            await screen.pressByTestIdAsync(SAVE);
            await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());
            expect(boundaries.update.mock.calls[0]?.[1]).not.toHaveProperty('maximumCpuBusyPercent');
            expect(boundaries.update.mock.calls[0]?.[1]).not.toHaveProperty('minimumFreeMemoryPercent');
        });
    });

    it('adds machines into the tier whose Add row was used', async () => {
        boundaries.pools = [twoTierPool(1)];
        boundaries.machines = [
            createMachineFixture({ id: 'machine-a', metadata: machineMetadata('Mac Studio') }),
            createMachineFixture({ id: 'machine-b', metadata: machineMetadata('Linux box') }),
            createMachineFixture({ id: 'machine-c', metadata: machineMetadata('Build runner') }),
        ];
        await publishBoundaryState();
        boundaries.update.mockResolvedValue(twoTierPool(2));
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={twoTierPool(1).pool.id} />);

        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.addMachines.tier.1')).not.toBeNull());
        await screen.pressByTestIdAsync('settings.machinePools.editor.addMachines.tier.1');
        const onSelect = vi.mocked(Modal.show).mock.calls.at(-1)?.[0]?.props?.onSelect as ((optionId: string) => void) | undefined;
        await act(async () => onSelect?.('machine-c'));
        await screen.pressByTestIdAsync('settings.machinePools.editor.save');

        await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());
        expect(boundaries.update.mock.calls[0]?.[1].members).toEqual(expect.arrayContaining([
            { machineId: 'machine-c', priorityTier: 1, enabled: true },
        ]));
    });

    it('adds a funding-only preset with its limits, saves the routing choice, and marks a preset the Home refuses', async () => {
        const homeId = 'srv_pools_editor_presets';
        await setServerProfileIdentityForUrl('https://machine-pools-editor.test', homeId);
        boundaries.serverId = homeId;
        await getServerFeaturesSnapshot({ serverId: homeId, force: true });
        boundaries.pools = [twoTierPool(1)];
        boundaries.machines = [createMachineFixture({ id: 'machine-a', metadata: machineMetadata('Mac Studio') })];
        boundaries.presets = [createPlainManagedMachinePresetFixture({
            id: 'preset-a', homeId, revision: 1, name: 'Build box', owner: { kind: 'account', accountId: 'account-a' },
            funding: { kind: 'home', size: 'small' },
        }), createPlainManagedMachinePresetFixture({
            id: 'setup-only', homeId, revision: 1, name: 'Setup only', owner: { kind: 'account', accountId: 'account-a' }, setup: { scripts: [{ body: 'echo ready' }] },
        })];
        await publishBoundaryState();
        const { MachinePoolActionError } = await import('@/sync/api/machines/machinePoolActions');
        boundaries.update.mockRejectedValue(new MachinePoolActionError(409, { code: 'member_preset_not_eligible', presetIds: ['preset-a'] }));
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={twoTierPool(1).pool.id} />);
        const sheet = () => vi.mocked(Modal.show).mock.calls.at(-1)?.[0]?.props as
            { member?: { maximumMachines: number }; onChange?: (member: unknown) => void } | undefined;
        const pick = async () => {
            await screen.pressByTestIdAsync('settings.machinePools.editor.addMachines');
            return vi.mocked(Modal.show).mock.calls.at(-1)?.[0]?.props as { onSelect: (id: string) => void; rootStep: SelectionListStep };
        };
        await vi.waitFor(() => expect(boundaries.request.mock.calls.some(([url]) => String(url).endsWith('/v1/machines/presets/list'))).toBe(true));
        await act(async () => {});
        const picker = await pick();
        const options = picker.rootStep.sections.flatMap(section => section.kind === 'static' ? section.options : []);
        expect(options.find(option => option.id === 'preset-a')).toMatchObject({ label: 'Build box' });
        expect(options.some(option => option.id === 'setup-only')).toBe(false);
        await act(async () => picker.onSelect('preset-a'));
        expect(sheet()?.member?.maximumMachines).toBe(1);
        await act(async () => sheet()!.onChange!({ ...sheet()!.member, maximumMachines: 3, sessionsPerMachine: 4 }));
        expect(screen.findByTestId('settings.machinePools.editor.member.preset-a')).not.toBeNull();
        const routing = screen.root.findAll(node => node.props?.testID === 'settings.machinePools.editor.routing'
            && typeof node.props?.onChange === 'function')[0]!;
        await act(async () => routing.props.onChange('fill_first'));
        await screen.pressByTestIdAsync('settings.machinePools.editor.save');

        await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());
        expect(boundaries.update.mock.calls[0]?.[1]).toMatchObject({ routing: 'fill_first', members: [
            { machineId: 'machine-a', priorityTier: 0, enabled: true },
            { machineId: 'machine-b', priorityTier: 1, enabled: true },
            { presetId: 'preset-a', priorityTier: 0, enabled: true, maximumMachines: 3, sessionsPerMachine: 4 },
        ] });
        await vi.waitFor(() => expect(screen.findAllByTestId('settings.machinePools.editor.member.preset-a')
            .some(node => node.props.subtitle === t('machinePools.presetNotEligibleDetail'))).toBe(true));
    });

    it.each(['home_compute_policy_excluded', 'team_compute_policy_excluded'] as const)(
        'says what machines kept ready cost and reports %s when Save tries to fill the Pool', async code => {
        const homeId = 'srv_pools_editor_keep_ready';
        await setServerProfileIdentityForUrl('https://machine-pools-editor.test', homeId);
        boundaries.serverId = homeId;
        await getServerFeaturesSnapshot({ serverId: homeId, force: true });
        const launch = { provider: { pluginId: 'acme.compute', localId: 'acme' }, schemaVersion: 1, name: 'Guest', choices: {} };
        const pool = twoTierPool(1);
        const poolId = pool.pool.id;
        boundaries.pools = [{ ...pool, pool: { ...pool.pool, members: [...pool.pool.members, { presetId: 'preset-home', priorityTier: 0, enabled: true,
            maximumMachines: 3, sessionsPerMachine: 1, keepReadyMachines: 2, machines: [
                { machineId: 'machine-started', state: 'offline' },
                { machineId: 'machine-connected', state: 'connected' },
            ] }] } }];
        boundaries.presets = [
            createPlainManagedMachinePresetFixture({ id: 'preset-home', homeId, revision: 4, name: 'Cloud box',
                owner: { kind: 'account', accountId: 'account-a' }, launch,
                hostedProviderSecretRef: { resourceId: 'provider-key', resourceRevision: 1 } }),
            createPlainManagedMachinePresetFixture({ id: 'preset-own', homeId, revision: 1, name: 'Own box',
                owner: { kind: 'account', accountId: 'account-a' }, launch }),
        ];
        await publishBoundaryState();
        const credentials = { token: createAccountTokenForTests('account-a', { currentAccount: true }) };
        Reflect.set(sync, 'credentials', credentials);
        vi.mocked(TokenStorage.getCredentialsForServerUrl).mockResolvedValue(credentials);
        boundaries.update.mockResolvedValue(boundaries.pools[0]!);
        boundaries.request.mockImplementation((url, init) => url.endsWith('/v1/machines/managed/controller/admit')
            ? Promise.resolve(Response.json({ code }, { status: 409 }))
            : actionResponse(url, init));
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={homeId} poolId={poolId} />);
        await vi.waitFor(() => expect(boundaries.request.mock.calls.some(([url]) => String(url).endsWith('/v1/machines/presets/list'))).toBe(true));
        await act(async () => {});
        type Sheet = { member: { keepReadyMachines?: number }; keepReadyCost?: (count: number) => string; onChange: (member: unknown) => void };
        const sheet = () => vi.mocked(Modal.show).mock.calls.at(-1)?.[0]?.props as unknown as Sheet;
        await screen.pressByTestIdAsync('settings.machinePools.editor.addMachines');
        const picker = vi.mocked(Modal.show).mock.calls.at(-1)?.[0]?.props as unknown as { onSelect: (id: string) => void };
        await act(async () => picker.onSelect('preset-own'));
        expect(sheet().keepReadyCost).toBeUndefined();

        expect(screen.findAllByTestId('settings.machinePools.editor.member.preset-home')
            .some(node => node.props.subtitle?.includes(`${t('machinePools.keepReady')} 1/2`))).toBe(true);
        await screen.pressByTestIdAsync('settings.machinePools.editor.member.preset-home');
        const cost = t('machinePools.keepReadyBilled', { count: 3, hours: '72' });
        expect(sheet().keepReadyCost?.(3)).toBe(cost);
        await act(async () => sheet().onChange({ ...sheet().member, keepReadyMachines: 3 }));

        // The sheet showed the cost where the number was chosen: Save is the one answer.
        vi.mocked(Modal.confirm).mockClear();
        await screen.pressByTestIdAsync('settings.machinePools.editor.save');
        await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());
        expect(Modal.confirm).not.toHaveBeenCalled();
        expect(boundaries.update.mock.calls[0]?.[1]?.members).toContainEqual(expect.objectContaining({ presetId: 'preset-home', keepReadyMachines: 3 }));
        const acquired = () => boundaries.request.mock.calls.filter(([url]) => String(url).endsWith('/v1/machines/managed/controller/admit'));
        await vi.waitFor(() => expect(acquired().length).toBeGreaterThan(0));
        expect(acquired()).toHaveLength(1);
        expect(await readInput(acquired()[0]![1])).toMatchObject({ input: { keepReady: true, selection: { poolId } } });
        // This Home refuses it: the page is gone already, so a message says so.
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenLastCalledWith(
            t('machinePools.keepReadyStartFailed'), t(`session.startFailure.cause.${code}`),
        ));
    });

    it.each([
        { reason: 'raising zero to one', before: 0, after: 1, actions: ['start'] },
        { reason: 'raising one to two', before: 1, after: 2, actions: ['start', 'fill'] },
        { reason: 'saving the same target', before: 1, after: 1, actions: [] },
        { reason: 'lowering the target', before: 1, after: 0, actions: [] },
        { reason: 'a deleting computer', before: 0, after: 1, actions: [] },
        { reason: 'a rebuilding computer counting toward the target', before: 0, after: 1, actions: [] },
        { reason: 'a computer with unknown power counting toward the target', before: 0, after: 1, actions: [] },
        { reason: 'an absent computer with a stale stopped observation', before: 0, after: 1, actions: [] },
        { reason: 'an archived computer with a stale stopped observation', before: 0, after: 1, actions: [] },
        { reason: 'a restricted computer', before: 0, after: 1, actions: ['fill'] },
        { reason: 'enough computers already starting', before: 0, after: 1, actions: [] },
        { reason: 'a refused Start', before: 0, after: 1, actions: ['start'] },
    ])('saves Keep ready and uses its own computers for $reason', async ({ reason, before, after, actions }) => {
        const slug = reason.replaceAll(' ', '-').slice(0, 24);
        const serverUrl = `https://keep-ready-${slug}.test`;
        const homeId = `srv_keep_ready_${slug}`;
        boundaries.serverId = (await upsertAndActivateServer({ serverUrl, name: 'Keep ready' })).id;
        const profile = await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(profile?.serverIdentityId).toBe(homeId);
        boundaries.serverId = homeId;
        accountSettingsBoundary = createAccountSettingsHttpBoundary({ serverUrl,
            initialAccounts: [{ accountId: 'account-a', snapshot: {
                content: { t: 'plain', v: accountSettings }, version: accountSettingsVersion,
            } }] });
        const presetId = 'preset-home';
        const preset = createPlainManagedMachinePresetFixture({
            id: presetId, homeId, revision: 1, name: 'Cloud box',
            owner: { kind: 'account', accountId: 'account-a' },
            launch: { provider: { pluginId: 'acme.compute', localId: 'acme' }, schemaVersion: 1, name: 'Guest', choices: {} },
            hostedProviderSecretRef: { resourceId: 'provider-key', resourceRevision: 1 },
        });
        let requestId = 0;
        boundaries.randomUUID.mockImplementation(() => `00000000-0000-4000-8000-${String(++requestId).padStart(12, '0')}`);
        const machineId = 'machine-stopped';
        const starting = reason === 'enough computers already starting';
        const rebuilding = reason === 'a rebuilding computer counting toward the target';
        const unknown = reason === 'a computer with unknown power counting toward the target';
        const otherMember = starting || rebuilding || unknown;
        const member = { presetId, priorityTier: 0, enabled: true, maximumMachines: otherMember ? 2 : Math.max(1, after),
            sessionsPerMachine: 1, keepReadyMachines: before || undefined, machines: [{ machineId, state: 'offline' as const },
                ...(otherMember ? [{ machineId: 'machine-other', state: 'offline' as const }] : [])] };
        const pool = poolView(1);
        boundaries.presets = [preset];
        boundaries.pools = [{ ...pool, pool: { ...pool.pool, members: [member] } }];
        if (reason === 'a restricted computer') {
            boundaries.machines = [createMachineFixture({ id: machineId, accessClass: 'restricted' })];
        }
        const stoppedMachine = {
            id: 'managed-stopped', homeId, custodianAccountId: 'account-a', enrolledMachineId: machineId,
            allocation: reason === 'an absent computer with a stale stopped observation' ? 'confirmed-absent' : 'bound',
            creationState: 'active', desired: reason === 'a deleting computer' ? 'delete' : 'stop',
            desiredWhen: 'now', intentRevision: 7, homePower: true,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
            preset: { id: presetId, revision: 1, contentEncryptionMode: 'plain' },
            observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
            ...(reason === 'a deleting computer' ? { cleanup: { disposition: 'pending', reason: 'delete_requested' } } : {}),
            ...(reason === 'an archived computer with a stale stopped observation' ? { archivedAt: 2 } : {}),
        };
        const receipt = (machine: typeof stoppedMachine) => ManagedMachineReadV1Schema.parse({
            machine, presetContent: { content: preset.content, recipientEnvelope: null },
        });
        const stopped = receipt(stoppedMachine);
        const other = otherMember ? [receipt({
            ...stoppedMachine, id: 'managed-other', enrolledMachineId: 'machine-other', desired: starting ? 'start' : 'stop',
            observation: { ...stoppedMachine.observation, power: starting ? 'stopped' : 'unknown' },
            ...(starting || rebuilding ? { submittedNativeEffect: { intent: starting ? 'start' : 'rebuild', intentRevision: 7, requestId: 'effect' } } : {}),
        })] : [];
        const effects: { action: string; input: unknown }[] = [];
        const list = createDeferred<void>();
        const refusal = 'home_compute_policy_excluded';
        boundaries.request.mockImplementation(async (url, init) => {
            const path = new URL(url).pathname;
            if (path === managedMachineActionEndpointPathV1('machines.managed.list')) {
                await list.promise;
                return Response.json({ machines: [stopped, ...other] });
            }
            if (path === managedMachineActionEndpointPathV1('machines.managed.get')) return Response.json(stopped);
            if (path === '/v1/machines/managed/controller/admit-control') {
                const { input } = await readInput(init);
                effects.push({ action: 'start', input });
                if (reason === 'a refused Start') return Response.json({ code: refusal }, { status: 409 });
                return Response.json({ machine: { ...stoppedMachine, desired: 'start', intentRevision: 8 },
                    presetContent: { content: preset.content, recipients: [] }, replayed: false });
            }
            if (path === '/v1/machines/managed/controller/admit') {
                const { input } = await readInput(init);
                effects.push({ action: 'fill', input });
                return Response.json({ code: POOL_KEEP_READY_MET }, { status: 409 });
            }
            return actionResponse(url, init);
        });
        const credentials = { token: createAccountTokenForTests('account-a', { currentAccount: true }) };
        Reflect.set(sync, 'credentials', credentials);
        vi.mocked(TokenStorage.getCredentialsForServerUrl).mockResolvedValue(credentials);
        await getServerFeaturesSnapshot({ serverId: homeId, force: true });
        await act(async () => publishBoundaryState());
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        boundaries.update.mockResolvedValue({
            ...pool, pool: { ...pool.pool, revision: 2, members: [{ ...member, keepReadyMachines: after || undefined }] },
        });

        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<ModalProvider><MachinePoolEditorScreen serverId={homeId} poolId={pool.pool.id} /></ModalProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.member.preset-home')).not.toBeNull());
        await vi.waitFor(() => expect(boundaries.request.mock.calls.some(([url]) => url.endsWith('/v1/machines/presets/list'))).toBe(true));
        await act(async () => {});
        await screen.pressByTestIdAsync('settings.machinePools.editor.member.preset-home');
        const sheet = vi.mocked(Modal.show).mock.calls.at(-1)?.[0]?.props as unknown as {
            member: typeof member; onChange: (next: typeof member) => void;
        };
        await act(async () => sheet.onChange({ ...sheet.member, keepReadyMachines: after || undefined }));
        if (before === after) {
            await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Renamed Pool'));
        }
        if (reason !== 'raising zero to one') await act(async () => list.resolve());
        await screen.pressByTestIdAsync('settings.machinePools.editor.save');

        await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());
        await vi.waitFor(() => expect(boundaries.replace).toHaveBeenCalledWith('/settings/machines'));
        expect(boundaries.update.mock.calls[0]?.[1].members).toEqual([
            expect.objectContaining({ presetId, maximumMachines: member.maximumMachines, ...(after ? { keepReadyMachines: after } : {}) }),
        ]);
        if (after === 0) expect(boundaries.update.mock.calls[0]?.[1].members).toEqual([expect.not.objectContaining({ keepReadyMachines: expect.anything() })]);
        if (reason === 'raising zero to one') await act(async () => list.resolve());
        await act(async () => {});
        await vi.waitFor(() => expect(effects.map(({ action }) => action)).toEqual(actions));
        if (actions.includes('start')) expect(effects[0]?.input).toEqual({
            homeId, managedId: 'managed-stopped', expectedRevision: 7, intent: 'start', when: 'now',
        });
        if (actions.includes('fill')) expect(effects.at(-1)?.input).toMatchObject({
            keepReady: true, selection: { poolId: pool.pool.id, id: presetId },
        });
        await act(async () => {});
        if (reason === 'a refused Start') {
            await vi.waitFor(() => expect(Modal.alert).toHaveBeenLastCalledWith(
                t('machinePools.keepReadyStartFailed'), t(`session.startFailure.cause.${refusal}`),
            ));
        } else expect(Modal.alert).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it.each(['creation', 'paused', 'hours'] as const)('shows a short Keep ready row with its existing %s reason', async reason => {
        const profile = getServerProfileById(boundaries.serverId);
        const homeId = profile?.serverIdentityId ?? 'srv_pools_editor_keep_ready';
        await setServerProfileIdentityForUrl('https://machine-pools-editor.test', homeId);
        boundaries.serverId = homeId;
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        await getServerFeaturesSnapshot({ serverId: homeId, force: true });
        const presetId = 'preset-home';
        const preset = createPlainManagedMachinePresetFixture({ id: presetId, homeId, revision: 1, name: 'Cloud box',
            owner: { kind: 'account', accountId: 'account-a' }, funding: { kind: 'home', size: 'small' } });
        boundaries.presets = [preset];
        const managedId = 'managed-offline';
        const machineId = 'machine-offline';
        const pool = poolView(1);
        boundaries.pools = [{ ...pool, pool: { ...pool.pool, members: [{
            presetId, priorityTier: 0, enabled: true, maximumMachines: 3, sessionsPerMachine: 1, keepReadyMachines: 3,
            machines: [{ machineId: 'machine-ready', state: 'connected' },
                ...(reason === 'hours' ? [] : [{ machineId, state: 'offline' as const }])],
        }] } }];
        const read = ManagedMachineReadV1Schema.parse({
            machine: { id: managedId, homeId, custodianAccountId: 'account-a', enrolledMachineId: machineId, allocation: 'bound',
                creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' },
                wakeOnAcceptedMessage: true, preset: { id: presetId, revision: 1, contentEncryptionMode: 'plain' },
                ...(reason === 'creation' ? { homeCreation: { errorCode: 'machine_registration_unconfirmed' } } : {}) },
            presetContent: { content: preset.content, recipientEnvelope: null },
        });
        boundaries.request.mockImplementation(async (url, init) => {
            const { pathname, searchParams } = new URL(url);
            if (pathname === managedMachineActionEndpointPathV1('machines.managed.list')) return Response.json({ machines: [read] });
            if (pathname === CLOUD_COMPUTER_OFFER_PATH_V1) {
                return Response.json({ sizes: ['small'], sources: [{
                    includedMillicredits: 30_000, availableMillicredits: reason === 'hours' ? 0 : 20_000,
                }], ...(reason === 'paused' && searchParams.get('existingManagedId') === managedId
                    && searchParams.get('existingStartRefusal') === '1' ? { existingStartRefusal: 'acquisition_disabled' } : {}) });
            }
            return actionResponse(url, init);
        });
        await publishBoundaryState();
        const credentials = { token: createAccountTokenForTests('account-a', { currentAccount: true }) };
        Reflect.set(sync, 'credentials', credentials);
        vi.mocked(TokenStorage.getCredentialsForServerUrl).mockResolvedValue(credentials);

        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={homeId} poolId={pool.pool.id} />);
        const cause = reason === 'creation' ? t('managedMachines.creation.registrationUnconfirmed')
            : reason === 'paused' ? t('session.startFailure.cause.acquisition_disabled')
                : t('cloudComputers.noneUntil', { date: formatCloudComputerHoursReset(Date.now()) });
        const summary = `${t('machinePools.keepReady')} 1/3 · ${cause}`;

        await vi.waitFor(() => {
            const requests = boundaries.request.mock.calls.map(([url]) => new URL(url).pathname + new URL(url).search);
            const subtitles = screen.findAllByTestId(`settings.machinePools.editor.member.${presetId}`)
                .flatMap(node => typeof node.props.subtitle === 'string' ? [node.props.subtitle] : []);
            expect(subtitles, requests.join(' ')).toEqual(expect.arrayContaining([expect.stringContaining(summary)]));
        });
    });

    it.each([
        { edit: 'resume', expectedStarts: 1 },
        { edit: 'rename while filling', expectedStarts: 0 },
    ])('requests $expectedStarts Keep ready starts on Save after $edit', async ({ edit, expectedStarts }) => {
        const homeId = 'srv_pools_editor_keep_ready';
        await setServerProfileIdentityForUrl('https://machine-pools-editor.test', homeId);
        boundaries.serverId = homeId;
        await getServerFeaturesSnapshot({ serverId: homeId, force: true });
        boundaries.presets = [createPlainManagedMachinePresetFixture({
            id: 'preset-home', homeId, revision: 1, name: 'Cloud box',
            owner: { kind: 'account', accountId: 'account-a' },
            launch: { provider: { pluginId: 'acme.compute', localId: 'acme' }, schemaVersion: 1, name: 'Guest', choices: {} },
            hostedProviderSecretRef: { resourceId: 'provider-key', resourceRevision: 1 },
        })];
        const resume = edit === 'resume';
        const member = { presetId: 'preset-home', priorityTier: 0, enabled: !resume, maximumMachines: 3,
            sessionsPerMachine: 1, keepReadyMachines: 3, machines: resume ? [] : [
                { machineId: 'ready-one', state: 'connected' as const },
                { machineId: 'ready-two', state: 'connected' as const },
            ] };
        const pool = poolView(1);
        boundaries.pools = [{ ...pool, pool: { ...pool.pool, members: [member] } }];
        await publishBoundaryState();
        const credentials = { token: createAccountTokenForTests('account-a', { currentAccount: true }) };
        Reflect.set(sync, 'credentials', credentials);
        vi.mocked(TokenStorage.getCredentialsForServerUrl).mockResolvedValue(credentials);
        boundaries.update.mockResolvedValue({ ...pool, pool: { ...pool.pool, revision: 2, members: [{ ...member, enabled: true }] } });
        if (resume) {
            boundaries.request.mockImplementation((url, init) => url.endsWith('/v1/machines/managed/controller/admit')
                ? Promise.resolve(Response.json({ code: POOL_KEEP_READY_MET }, { status: 409 }))
                : actionResponse(url, init));
        }

        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<ModalProvider><MachinePoolEditorScreen serverId={homeId} poolId={pool.pool.id} /></ModalProvider>);
        await vi.waitFor(() => expect(boundaries.request.mock.calls.some(([url]) => url.endsWith('/v1/machines/presets/list'))).toBe(true));
        if (resume) {
            await screen.pressByTestIdAsync('settings.machinePools.editor.member.preset-home');
            await screen.pressByTestIdAsync('settings.machinePools.editor.presetSheet.resume');
        } else {
            await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Renamed Pool'));
        }
        await screen.pressByTestIdAsync('settings.machinePools.editor.save');

        await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());
        expect(boundaries.update.mock.calls[0]?.[1].members).toEqual([
            expect.objectContaining({ presetId: 'preset-home', enabled: true, keepReadyMachines: 3 }),
        ]);
        const admissions = () => boundaries.request.mock.calls.filter(([url]) => url.endsWith('/v1/machines/managed/controller/admit'));
        if (resume) {
            await vi.waitFor(() => expect(admissions()).toHaveLength(expectedStarts));
            expect(await readInput(admissions()[0]![1])).toMatchObject({ input: { keepReady: true, selection: { poolId: pool.pool.id } } });
            await act(async () => {});
            expect(Modal.alert).not.toHaveBeenCalled();
        } else {
            expect(boundaries.update.mock.calls[0]?.[1].name).toMatchObject({ content: { t: 'plain', v: 'Renamed Pool' } });
            await act(async () => {});
            expect(admissions()).toHaveLength(expectedStarts);
        }
    });

    it('pauses a member for new sessions from its row menu', async () => {
        boundaries.pools = [twoTierPool(1)];
        boundaries.machines = [
            createMachineFixture({ id: 'machine-a', metadata: machineMetadata('Mac Studio') }),
            createMachineFixture({ id: 'machine-b', metadata: machineMetadata('Linux box') }),
        ];
        await publishBoundaryState();
        boundaries.update.mockResolvedValue(twoTierPool(2));
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={twoTierPool(1).pool.id} />);

        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.member.machine-a.menu')).not.toBeNull());
        await screen.pressByTestIdAsync('settings.machinePools.editor.member.machine-a.menu');
        const onSelect = vi.mocked(Modal.show).mock.calls.at(-1)?.[0]?.props?.onSelect as ((optionId: string) => void) | undefined;
        await act(async () => onSelect?.('pause'));
        await screen.pressByTestIdAsync('settings.machinePools.editor.save');

        await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());
        expect(boundaries.update.mock.calls[0]?.[1].members).toEqual(expect.arrayContaining([
            { machineId: 'machine-a', priorityTier: 0, enabled: false },
        ]));
    });

    it.each([
        { action: 'create' as const, actionId: 'machines.pools.create' as const },
        { action: 'update' as const, actionId: 'machines.pools.update' as const },
        { action: 'delete' as const, actionId: 'machines.pools.delete' as const },
    ])('completes a policy-confirmed $action through inline UI review at Machines Settings', async ({ action, actionId }) => {
        const current = poolView(1);
        const next = {
            ...poolView(1),
            pool: { ...poolView(1).pool, id: '00000000-0000-4000-8000-000000000003', name: 'Next pool' },
        } satisfies MachinePoolViewV1;
        if (action !== 'create') boundaries.pools = action === 'delete' ? [current, next] : [current];
        boundaries.machines = [createMachineFixture({ id: 'machine-a', metadata: machineMetadata('Mac Studio') })];
        boundaries.create.mockResolvedValue(poolView(0));
        boundaries.update.mockResolvedValue(poolView(2));
        boundaries.remove.mockResolvedValue(undefined);
        await act(async () => publishBoundaryState());
        requireUiApproval([actionId]);
        const [{ MachinePoolsSection }, { MachinePoolEditorScreen }] = await Promise.all([
            import('../sections/MachinePoolsSection'),
            import('./MachinePoolEditorScreen'),
        ]);
        const group = {
            serverId: boundaries.serverId,
            serverName: 'Machine Pools Test',
            status: 'idle' as const,
            machines: boundaries.machines,
        };
        const originTestId = machinePoolSettingsRowTestId(boundaries.serverId, current.pool.id);
        const nextTestId = machinePoolSettingsRowTestId(boundaries.serverId, next.pool.id);
        const screen = action === 'delete'
            ? await renderScreen(<ModalProvider><FocusReturnProvider><MachinePoolsSection groups={[group]} /></FocusReturnProvider></ModalProvider>)
            : await renderScreen(<ModalProvider><FocusReturnProvider><MachinePoolEditorScreen serverId={boundaries.serverId} poolId={action === 'update' ? current.pool.id : undefined} /></FocusReturnProvider></ModalProvider>);

        if (action === 'delete') {
            await screen.pressByTestIdAsync(originTestId);
            await screen.update(
                <ModalProvider><FocusReturnProvider><MachinePoolEditorScreen serverId={boundaries.serverId} poolId={current.pool.id} /></FocusReturnProvider></ModalProvider>,
            );
        }
        if (action !== 'delete') {
            boundaries.routeStack.push(action === 'create'
                ? `/settings/machines/pools/new?serverId=${encodeURIComponent(boundaries.serverId)}`
                : `/settings/machines/pools/${current.pool.id}?serverId=${encodeURIComponent(boundaries.serverId)}`);
        }
        if (action !== 'delete') {
            // Save is the pool's one primary action and stays disabled until the draft changes.
            await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', action === 'create' ? 'Development' : 'Development renamed'));
        }
        if (action === 'delete') await chooseDelete(screen);
        else await screen.pressByTestIdAsync('settings.machinePools.editor.save');
        await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
        expect(artifactStore.list()).toEqual([]);
        expect(boundaries[action === 'create' ? 'create' : action === 'update' ? 'update' : 'remove']).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');

        const actionBoundary = boundaries[action === 'create' ? 'create' : action === 'update' ? 'update' : 'remove'];
        await vi.waitFor(() => expect(actionBoundary).toHaveBeenCalledOnce());
        await vi.waitFor(() => expect(boundaries.routeStack).toEqual(['/settings/machines']));
        expect(actionBoundary).toHaveBeenCalledTimes(1);

        if (action === 'delete') {
            await screen.update(
                <ModalProvider><FocusReturnProvider><MachinePoolsSection groups={[group]} /></FocusReturnProvider></ModalProvider>,
            );
            await vi.waitFor(() => expect(boundaries.pressableFocus).toHaveBeenCalledWith(nextTestId));
            expect(boundaries.pressableFocus).not.toHaveBeenCalledWith(originTestId);
        }
    });

    afterEach(() => {
        resetMachinePoolSyncRuntimeForTests();
        resetRuntimeFetch();
        resetServerFeaturesClientForTests();
        invalidateAccountEncryptionModeCache();
        Reflect.set(sync, 'credentials', initialSyncCredentials);
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('preserves a proposed create while its inline review is unresolved', async () => {
        requireUiApproval(['machines.pools.create']);
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<ModalProvider><MachinePoolEditorScreen serverId={boundaries.serverId} /></ModalProvider>);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Development'));

        await screen.pressByTestIdAsync('settings.machinePools.editor.save');
        await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-reject')).not.toBeNull());
        expect(Object.keys(getStorage().getState().artifacts)).toEqual([]);
        expect(boundaries.create).not.toHaveBeenCalled();
        expect(boundaries.back).not.toHaveBeenCalled();
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Development');
        expect(screen.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-reject');
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(false));
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Development');
        expect(boundaries.create).not.toHaveBeenCalled();
    });

    it('restores the form after its policy-required Delete inline review is rejected', async () => {
        boundaries.pools = [poolView(1)];
        await act(async () => publishBoundaryState());
        requireUiApproval(['machines.pools.delete']);
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<ModalProvider><MachinePoolEditorScreen serverId={boundaries.serverId} poolId={poolView(1).pool.id} /></ModalProvider>);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Unsaved change'));
        await chooseDelete(screen);
        await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-reject')).not.toBeNull());
        expect(artifactStore.list()).toEqual([]);
        expect(screen.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(true);
        expect(boundaries.remove).not.toHaveBeenCalled();
        expect(boundaries.back).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-reject');
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(false));
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Unsaved change');
        expect(boundaries.remove).not.toHaveBeenCalled();
        expect(boundaries.back).not.toHaveBeenCalled();
    });

    it('prepares a changed draft after a lost create response', async () => {
        const { MachinePoolActionError } = await import('@/sync/api/machines/machinePoolActions');
        let committed: Record<string, unknown> | undefined;
        boundaries.create.mockImplementation(async (_serverId, input) => {
            if (!committed) {
                committed = input;
                throw new Error('response_lost');
            }
            if (JSON.stringify(input) !== JSON.stringify(committed)) {
                throw new MachinePoolActionError(409, { code: 'pool_changed' });
            }
            return poolView(0);
        });
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Development'));

        await screen.pressByTestIdAsync('settings.machinePools.editor.save');
        await vi.waitFor(() => expect(boundaries.create).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(false));
        expect(boundaries.back).not.toHaveBeenCalled();

        const censusRequests = () => boundaries.request.mock.calls.filter(([url]) =>
            new URL(url).pathname === '/v1/account/private-labels/recipient-census');
        expect(censusRequests()).toHaveLength(1);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Changed'));
        await screen.pressByTestIdAsync('settings.machinePools.editor.save');
        await vi.waitFor(() => expect(boundaries.create).toHaveBeenCalledTimes(2));
        expect(censusRequests()).toHaveLength(2);
        expect(boundaries.create.mock.calls[1]?.[1]).toMatchObject({
            poolId: committed?.poolId,
            name: { content: { t: 'plain', v: 'Changed' } },
        });
    });

    it('uses the same prepared definition on an unchanged retry after the create response is lost', async () => {
        boundaries.create.mockRejectedValueOnce(new Error('response_lost')).mockResolvedValueOnce(poolView(0));
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Development'));

        await screen.pressByTestIdAsync('settings.machinePools.editor.save');
        await vi.waitFor(() => expect(boundaries.create).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(false));
        expect(boundaries.back).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('settings.machinePools.editor.save');
        await vi.waitFor(() => expect(boundaries.create).toHaveBeenCalledTimes(2));

        expect(boundaries.create.mock.calls[1]?.[1]).toEqual(boundaries.create.mock.calls[0]?.[1]);
        expect(boundaries.request.mock.calls.filter(([url]) =>
            new URL(url).pathname === '/v1/account/private-labels/recipient-census')).toHaveLength(1);
        await vi.waitFor(() => expect(boundaries.back.mock.calls.length + boundaries.replace.mock.calls.length).toBeGreaterThan(0));
    });

    it('keeps the loaded CAS revision and serializes tiers contiguously after a fresher store projection arrives', async () => {
        boundaries.pools = [poolView(1)];
        await act(async () => publishBoundaryState());
        boundaries.update.mockResolvedValue(poolView(2));
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const element = <MachinePoolEditorScreen serverId={boundaries.serverId} poolId={poolView(1).pool.id} />;
        const screen = await renderScreen(element);
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Development'));

        boundaries.pools = [poolView(9)];
        await act(async () => publishBoundaryState());
        await screen.update(element);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Development renamed'));
        await screen.pressByTestIdAsync('settings.machinePools.editor.save');
        await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());

        expect(boundaries.update.mock.calls[0]?.[1]).toMatchObject({
            expectedRevision: 1,
            members: [{ machineId: 'machine-a', priorityTier: 0, enabled: true }],
        });
    });

    it('reports a failed refresh truthfully and keeps the form editable with an explicit Retry', async () => {
        boundaries.pools = [poolView(1)];
        await act(async () => publishBoundaryState());
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={poolView(1).pool.id} />);
        const refreshWarning = 'settings.machinePools.editor.refreshFailed';

        await act(async () => {
            getStorage().setState({ machineListStatusByServerId: { [boundaries.serverId]: 'error' } });
        });

        // The pool list boundary starts failing after the row is already hydrated.
        boundaries.request.mockImplementation((url: string, init?: RequestInit) => (
            url.endsWith('/v1/machines/pools/list')
                ? Promise.reject(new Error('network_unreachable'))
                : actionResponse(url, init)
        ));
        await act(async () => { await invalidateMachinePoolProjection(boundaries.serverId).catch(() => {}); });

        // A failed read is not an offline Home, and it must not silently remove administration.
        expect(screen.findByTestId('settings.machinePools.editor.offline')).toBeNull();
        expect(screen.findByTestId(refreshWarning)).not.toBeNull();
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.editable).toBe(true);

        boundaries.request.mockClear().mockImplementation(actionResponse);
        await screen.pressByTestIdAsync('settings.machinePools.editor.retry');
        await vi.waitFor(() => {
            expect(boundaries.request.mock.calls.some(([url]) => url.endsWith('/v1/machines/pools/list'))).toBe(true);
            expect(getStorage().getState().machinePoolListStatusByServerId[boundaries.serverId]).toBe('idle');
        });
        expect(getStorage().getState().machineListStatusByServerId[boundaries.serverId]).toBe('error');
        expect(screen.findByTestId(refreshWarning)).toBeNull();
    });

    it('reports feature discovery failure truthfully and keeps the editor fail closed', async () => {
        boundaries.pools = [poolView(1)];
        await act(async () => publishBoundaryState());
        resetServerFeaturesClientForTests();
        boundaries.request.mockImplementation((url: string, init?: RequestInit) => (
            ['/v1/features', '/v1/features/authenticated'].includes(new URL(url).pathname)
                ? Promise.resolve(Response.json({}, { status: 503 }))
                : actionResponse(url, init)
        ));
        vi.stubGlobal('fetch', vi.fn((input: string | URL | Request, init?: RequestInit) => (
            boundaries.request(String(input), init)
        )));
        await getServerFeaturesSnapshot({ serverId: boundaries.serverId, force: true });

        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(
            <MachinePoolEditorScreen serverId={boundaries.serverId} poolId={poolView(1).pool.id} />,
        );

        expect(screen.findByTestId('settings.machinePools.editor.loading')).toBeNull();
        expect(screen.findByTestId('settings.machinePools.editor.refreshFailed')).not.toBeNull();
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.editable).toBe(false);
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Development');

        boundaries.request.mockClear();
        await screen.pressByTestIdAsync('settings.machinePools.editor.retry');
        await vi.waitFor(() => expect(boundaries.request.mock.calls.some(([url]) => ['/v1/features', '/v1/features/authenticated'].includes(new URL(url).pathname))).toBe(true));
    });

    it('withdraws the private draft before a replacement Home credential can render', async () => {
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);
        await act(async () => screen.changeTextByTestId(
            'settings.machinePools.editor.name',
            'Account A private draft',
        ));
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value)
            .toBe('Account A private draft');

        const accountBCredentials = { token: createAccountTokenForTests('account-b') };
        vi.mocked(TokenStorage.getCredentialsForServerUrl).mockResolvedValue(accountBCredentials);
        await act(async () => {
            await TokenStorage.setCredentialsForServerUrl(
                'https://machine-pools-editor.test',
                { serverId: boundaries.serverId },
                accountBCredentials,
            );
        });

        await vi.waitFor(() => expect(
            screen.findByTestId('settings.machinePools.editor.name')?.props.value,
        ).toBe(''));
        await TokenStorage.removeCredentialsForServerUrl(
            'https://machine-pools-editor.test',
            { serverId: boundaries.serverId },
        );
    });

    it('keeps the private draft through a same-Account credential recheck', async () => {
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);
        const name = () => screen.findByTestId('settings.machinePools.editor.name')?.props.value;
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Account A private draft'));
        let release: () => void = () => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        const accountA = { token: createAccountTokenForTests('account-a') };
        vi.mocked(TokenStorage.getCredentialsForServerUrl).mockImplementation(async () => { await held; return accountA; });
        try {
            await act(async () => {
                await TokenStorage.setCredentialsForServerUrl('https://machine-pools-editor.test', { serverId: boundaries.serverId }, accountA);
            });
            expect(name()).toBe('Account A private draft');
            await act(async () => { release(); });
            await vi.waitFor(() => expect(name()).toBe('Account A private draft'));
        } finally {
            release();
            await TokenStorage.removeCredentialsForServerUrl('https://machine-pools-editor.test', { serverId: boundaries.serverId });
        }
    });

    it('drops the private draft when the Account signs out', async () => {
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Account A private draft'));
        vi.mocked(TokenStorage.getCredentialsForServerUrl).mockResolvedValue(null);
        await act(async () => {
            await TokenStorage.removeCredentialsForServerUrl('https://machine-pools-editor.test', { serverId: boundaries.serverId });
        });
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value ?? '').toBe(''));
    });

    it('refuses a pending Delete inline review after the Home credential changes', async () => {
        boundaries.pools = [poolView(1)];
        await act(async () => publishBoundaryState());
        requireUiApproval(['machines.pools.delete']);
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(
            <ModalProvider><MachinePoolEditorScreen serverId={boundaries.serverId} poolId={poolView(1).pool.id} /></ModalProvider>,
        );
        await chooseDelete(screen);
        await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
        expect(artifactStore.list()).toEqual([]);
        expect(boundaries.remove).not.toHaveBeenCalled();

        const accountBCredentials = { token: createAccountTokenForTests('account-b') };
        vi.mocked(TokenStorage.getCredentialsForServerUrl).mockResolvedValue(accountBCredentials);
        await act(async () => {
            await TokenStorage.setCredentialsForServerUrl(
                'https://machine-pools-editor.test',
                { serverId: boundaries.serverId },
                accountBCredentials,
            );
        });
        // The visible review remains the person's pending decision. Confirming it after the
        // captured Home Account retires cancels the stale invocation rather than dispatching it.
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Development');
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');
        await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).toBeNull());
        expect(screen.findByTestId('settings.machinePools.editor.error')).toBeNull();
        expect(boundaries.remove).not.toHaveBeenCalled();
        expect(boundaries.routeStack).toEqual(['/settings/machines']);
        await TokenStorage.removeCredentialsForServerUrl(
            'https://machine-pools-editor.test',
            { serverId: boundaries.serverId },
        );
    });

    it('uses the loaded CAS revision for delete and disables all writes while the Home is signed out', async () => {
        getStorage().getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'machines.pools.delete': ['ui'] },
        }) });
        boundaries.pools = [poolView(3)];
        await publishBoundaryState();
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const element = <MachinePoolEditorScreen serverId={boundaries.serverId} poolId={poolView(3).pool.id} />;
        const screen = await renderScreen(element);
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Development'));

        boundaries.pools = [poolView(7)];
        await act(async () => publishBoundaryState());
        await screen.update(element);
        await chooseDelete(screen);
        await vi.waitFor(() => expect(boundaries.remove).toHaveBeenCalledOnce());
        expect(boundaries.remove.mock.calls[0]?.[1].expectedRevision).toBe(3);

        boundaries.machineStatus = 'signedOut';
        await act(async () => publishBoundaryState());
        await screen.update(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={poolView(3).pool.id} />);
        expect(screen.findByTestId('settings.machinePools.editor.offline')).not.toBeNull();
    });

    it.each(['unsaved', 'saving', 'save refused'] as const)('protects the old draft before opening an equal-revision pool (%s)', async previous => {
        const first = poolView(3);
        const second = {
            ...first,
            pool: { ...first.pool, id: '00000000-0000-4000-8000-000000000005', name: 'Production', members: [] },
        };
        boundaries.pools = [first, second];
        await act(async () => publishBoundaryState());
        const { MachinePoolEditorRoute } = await import('./MachinePoolEditorScreen');
        const pending = createDeferred<MachinePoolViewV1>();
        if (previous !== 'unsaved') boundaries.update.mockReturnValueOnce(pending.promise);
        boundaries.update.mockResolvedValue({ ...second, pool: { ...second.pool, revision: 4 } });
        const group = { serverId: boundaries.serverId, serverName: 'Machine Pools Test', status: 'idle' as const, machines: boundaries.machines };
        const renderRoute = () => {
            const url = new URL(boundaries.routeStack.at(-1)!, 'https://happier.test');
            const poolId = url.pathname.split('/').at(-1);
            return <>
                <MachinePoolsSection groups={[group]} variant="rail" />
                <MachinePoolEditorRoute params={{ serverId: url.searchParams.get('serverId') ?? undefined, poolId }} />
            </>;
        };
        boundaries.routeStack.push(`/settings/machines/pools/${first.pool.id}?serverId=${encodeURIComponent(boundaries.serverId)}`);
        const screen = await renderScreen(renderRoute());
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Development'));
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'First pool draft'));
        if (previous !== 'unsaved') {
            await screen.pressByTestIdAsync('settings.machinePools.editor.save');
            await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledWith(
                boundaries.serverId, expect.objectContaining({
                    poolId: first.pool.id, expectedRevision: 3, name: { content: { t: 'plain', v: 'First pool draft' }, recipients: [] },
                }),
            ));
        }

        const secondRow = machinePoolSettingsRowTestId(boundaries.serverId, second.pool.id);
        const firstRoute = boundaries.routeStack.at(-1);
        await screen.pressByTestIdAsync(secondRow);
        expect(boundaries.routeStack.at(-1)).toBe(firstRoute);
        const buttons = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2];
        const keepEditing = buttons?.find(button => button.text === t('common.keepEditing'));
        expect(keepEditing).toBeDefined();
        await act(async () => keepEditing?.onPress?.());
        expect(boundaries.routeStack.at(-1)).toBe(firstRoute);

        if (previous === 'save refused') {
            const { MachinePoolActionError } = await import('@/sync/api/machines/machinePoolActions');
            await act(async () => pending.reject(new MachinePoolActionError(409, { code: 'pool_changed' }, first)));
            expect(screen.findByTestId('settings.machinePools.editor.conflict')).not.toBeNull();
        }
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('First pool draft');

        await screen.pressByTestIdAsync(secondRow);
        const discard = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2]?.find(button => button.text === t('common.discard'));
        expect(discard).toBeDefined();
        await act(async () => discard?.onPress?.());
        const secondRoute = boundaries.routeStack.at(-1);
        expect(secondRoute).toContain(`/pools/${second.pool.id}?`);
        await screen.update(renderRoute());
        expect.soft(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Production');

        if (previous === 'saving') {
            await act(async () => pending.resolve({ ...first, pool: { ...first.pool, revision: 4, name: 'First pool draft' } }));
            expect.soft(boundaries.routeStack.at(-1)).toBe(secondRoute);
        }

        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Production renamed'));
        await screen.pressByTestIdAsync('settings.machinePools.editor.save');
        await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledTimes(previous === 'unsaved' ? 1 : 2));
        expect(boundaries.update).toHaveBeenLastCalledWith(boundaries.serverId, expect.objectContaining({
            poolId: second.pool.id, expectedRevision: 3, members: [],
            name: { content: { t: 'plain', v: 'Production renamed' }, recipients: [] },
        }));
        await screen.unmount();
    });

    it('preserves the local draft on a CAS conflict and reloads only after confirmation', async () => {
        boundaries.pools = [poolView(1)];
        await publishBoundaryState();
        const [{ MachinePoolEditorScreen }, { MachinePoolActionError }] = await Promise.all([
            import('./MachinePoolEditorScreen'),
            import('@/sync/api/machines/machinePoolActions'),
        ]);
        const current = { ...poolView(4), pool: { ...poolView(4).pool, name: 'Remote' } };
        boundaries.update.mockRejectedValue(new MachinePoolActionError(409, { code: 'pool_changed', current: undefined }, current));
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={poolView(1).pool.id} />);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Local'));

        await screen.pressByTestIdAsync('settings.machinePools.editor.save');
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.conflict')).not.toBeNull());
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Local');

        await act(async () => screen.findByTestId('settings.machinePools.editor.reload')?.props.onPress());
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Remote'));
    });

    it.each(['save', 'delete'] as const)('keeps the unavailable Pool refusal after %s', async operation => {
        getStorage().getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'machines.pools.delete': ['ui'] },
        }) });
        const pool = poolView(1);
        boundaries.pools = [pool];
        await publishBoundaryState();
        const [{ MachinePoolEditorScreen }, { MachinePoolActionError }] = await Promise.all([
            import('./MachinePoolEditorScreen'),
            import('@/sync/api/machines/machinePoolActions'),
        ]);
        const missing = new MachinePoolActionError(404, { code: 'pool_not_found' });
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={pool.pool.id} />);
        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Development'));
        if (operation === 'save') {
            boundaries.update.mockRejectedValue(missing);
            await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Local'));
            await screen.pressByTestIdAsync('settings.machinePools.editor.save');
        } else {
            boundaries.remove.mockRejectedValue(missing);
            await chooseDelete(screen);
        }
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machinePools.poolNotFound')));
        expect(screen.findByTestId('settings.machinePools.editor.retry')).toBeNull();
    });

    it('renders the server-observed offline member state even when the local Machine snapshot is active', async () => {
        const offline = poolView(1, 'offline');
        boundaries.pools = [offline];
        boundaries.machines = [createMachineFixture({ id: 'machine-a', active: true, activeAt: 2, updatedAt: 2, metadata: machineMetadata('A') })];
        await publishBoundaryState();
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={offline.pool.id} />);

        expect(screen.findByTestId('settings.machinePools.editor.member.machine-a.status')?.props.accessibilityLabel).toBe(t('status.offline'));
    });

    it('names a member removed from this Home as removed, never locked, and still offers Remove', async () => {
        const removed = poolView(1, 'revoked');
        boundaries.pools = [removed];
        boundaries.machines = [];
        await publishBoundaryState();
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={removed.pool.id} />);

        const row = screen.findAll((node) => node.props?.testID === 'settings.machinePools.editor.member.machine-a'
            && typeof node.props?.title === 'string')[0];
        expect(row?.props.title).toBe('Removed machine');
        await screen.pressByTestIdAsync('settings.machinePools.editor.member.machine-a');
        const config = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
        const rootStep = config?.props?.rootStep as SelectionListStep | undefined;
        const options = (rootStep?.sections ?? []).flatMap((section) => section.kind === 'static' ? section.options : []);
        expect(options.map((option) => option.id)).toContain('remove');
    });

    it('presents equal-tier members by stable display label with Machine ID as the tie-break', async () => {
        boundaries.pools = [sameTierPool(1)];
        boundaries.machines = [
            createMachineFixture({ id: 'machine-a', metadata: machineMetadata('Zebra') }),
            createMachineFixture({ id: 'machine-b', metadata: machineMetadata('Alpha') }),
            createMachineFixture({ id: 'machine-z', metadata: machineMetadata('Alpha') }),
        ];
        await publishBoundaryState();
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={sameTierPool(1).pool.id} />);

        const memberRows = Array.from(new Set(screen.tree.root.findAll((node) => (
            typeof node.props?.testID === 'string'
            && /^settings\.machinePools\.editor\.member\.machine-[^.]+$/.test(node.props.testID)
        )).map((node) => node.props.testID as string)));

        expect(memberRows).toEqual([
            'settings.machinePools.editor.member.machine-b',
            'settings.machinePools.editor.member.machine-z',
            'settings.machinePools.editor.member.machine-a',
        ]);
    });

    it('labels the pool name and description fields for assistive technology', async () => {
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);

        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.accessibilityLabel).toBe('Name');
        expect(screen.findByTestId('settings.machinePools.editor.description')?.props.accessibilityLabel).toBe('Description (optional)');
    });

    it('uses server eligibility rather than local Machine facts and explains disabled shared Machines', async () => {
        boundaries.machines = [createMachineFixture({ id: 'shared', metadata: machineMetadata('Shared workstation') }),
            createMachineFixture({ id: 'owned', active: false, metadata: machineMetadata('Owned workstation') })];
        boundaries.memberEligibility = [
            { machineId: 'shared', eligible: false, reason: 'not_owned_or_missing' },
            { machineId: 'owned', eligible: true },
        ];
        await publishBoundaryState();
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);
        await screen.pressByTestIdAsync('settings.machinePools.editor.addMachines');
        const config = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
        const step = config?.props?.rootStep as SelectionListStep;
        const options = step.sections.flatMap(section => section.kind === 'static' ? section.options : []);
        expect(options.find(option => option.id === 'shared')).toMatchObject({ disabled: true });
        expect(options.find(option => option.id === 'shared')?.subtitle).toBe(t('machinePools.memberNotOwned'));
        expect(options.find(option => option.id === 'owned')).toMatchObject({ disabled: false });
    });

    it('keeps save and structural edits busy while the eligibility request can still open a picker', async () => {
        boundaries.machines = [createMachineFixture({ id: 'owned' })];
        await publishBoundaryState();
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'My pool'));
        let finishEligibility: (response: Response) => void = () => { throw new Error('Missing network resolver'); };
        const response = new Promise<Response>(resolve => { finishEligibility = resolve; });
        let requested = false;
        boundaries.request.mockImplementation(async (url, init) => {
            const input = await readInput(init);
            if (new URL(url).pathname === '/v1/machines/pools/list' && Array.isArray(input.memberMachineIds)) {
                requested = true;
                return response;
            }
            return actionResponse(url, init);
        });
        let opening: Promise<void> | undefined;
        try {
            await act(async () => { opening = screen.findByTestId('settings.machinePools.editor.addMachines')?.props.onPress(); });
            await vi.waitFor(() => expect(requested).toBe(true));
            expect(screen.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(true);
            expect(screen.findByTestId('settings.machinePools.editor.addFallback')?.props.disabled).toBe(true);
            expect(screen.findByTestId('settings.machinePools.editor.name')?.props.editable).toBe(false);
            expect(boundaries.create).not.toHaveBeenCalled();
        } finally {
            finishEligibility(Response.json({ pools: [], memberEligibility: [{ machineId: 'owned', eligible: true }] }));
            await act(async () => { await opening; });
        }
    });

    it('keeps the draft when eligibility is unavailable and permits retry without guessing locally', async () => {
        boundaries.machines = [createMachineFixture({ id: 'owned' })];
        boundaries.memberEligibilityUnavailable = true;
        await publishBoundaryState();
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'My draft'));
        await screen.pressByTestIdAsync('settings.machinePools.editor.addMachines');
        expect(Modal.show).not.toHaveBeenCalled();
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('My draft');
        boundaries.memberEligibilityUnavailable = false;
        await screen.pressByTestIdAsync('settings.machinePools.editor.addMachines');
        const rootStep = vi.mocked(Modal.show).mock.calls.at(-1)?.[0]?.props?.rootStep as SelectionListStep | undefined;
        const options = rootStep?.sections.flatMap(section => section.kind === 'static' ? section.options : []) ?? [];
        expect(options.find(option => option.id === 'owned')).toMatchObject({ disabled: false });
    });

    it('opens the shared searchable selection list and permits an offline persistent machine', async () => {
        boundaries.machines = [createMachineFixture({ id: 'machine-offline', active: false, metadata: machineMetadata('Offline machine') })];
        await publishBoundaryState();
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);

        expect(screen.findAllByTestId('settings.machinePools.editor.addMachines')[0]?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('settings.machinePools.editor.addMachines');

        expect(Modal.show).toHaveBeenCalledOnce();
        const config = vi.mocked(Modal.show).mock.calls[0]?.[0];
        // The generic modal mock erases the displayed component's props type.
        const rootStep = config?.props?.rootStep as SelectionListStep | undefined;
        const section = rootStep?.sections[0];
        if (!section || section.kind !== 'static') throw new Error('Expected static Machine picker section');
        const option = section.options[0];
        expect(option).toMatchObject({ id: 'machine-offline', disabled: false });
    });

    it('updates a newly added draft member from pushed activity without replacing its record', async () => {
        const machine = createMachineFixture({ id: 'draft-member', active: true, activeAt: Date.now(), presenceProtocolVersion: 1, metadata: machineMetadata('Draft machine') });
        boundaries.machines = [machine];
        await publishBoundaryState();
        await publishMachineInventoryForTest({ serverId: boundaries.serverId, accountId: 'account-a' }, [machine]);
        const projection = getStorage().getState().machineRecordsByServerId[boundaries.serverId]?.[machine.id];
        if (!projection) throw new Error('Expected published Machine projection');
        await act(async () => publishMachineActivities([{ machine,
            activity: { active: machine.active, activeAt: machine.activeAt }, projections: [projection] } ]));
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);
        await screen.pressByTestIdAsync('settings.machinePools.editor.addMachines');
        const config = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
        await act(async () => config?.props?.onSelect(machine.id));
        const status = () => screen.findByTestId(`settings.machinePools.editor.member.${machine.id}.status`)?.props.accessibilityLabel;
        await vi.waitFor(() => expect(status()).toBe(t('status.online')));
        await act(async () => publishMachineActivities([{ machine, activity: { active: false, activeAt: Date.now() }, projections: [
            projection,
        ] }]));
        expect(machine.active).toBe(true);
        expect(status()).toBe(t('status.offline'));
        await act(async () => publishMachineActivities([{ machine, activity: { active: true, activeAt: Date.now() }, projections: [
            projection,
        ] }]));
        expect(status()).toBe(t('status.online'));
    });

    it('preserves the last observed candidate presence when the Home socket disconnects', async () => {
        boundaries.machines = [createMachineFixture({ id: 'unknown', activeAt: Date.now(), metadata: machineMetadata('Unknown machine') }),
            createMachineFixture({ id: 'offline', active: false, activeAt: 0, metadata: machineMetadata('Offline machine') })];
        await publishBoundaryState();
        await publishMachineInventoryForTest({ serverId: boundaries.serverId, accountId: 'account-a' }, boundaries.machines);
        const projections = boundaries.machines.map(machine => {
            const projection = getStorage().getState().machineRecordsByServerId[boundaries.serverId]?.[machine.id];
            if (!projection) throw new Error(`Expected published Machine projection for ${machine.id}`);
            return { machine, activity: { active: machine.active, activeAt: machine.activeAt }, projections: [projection] };
        });
        await act(async () => publishMachineActivities(projections));
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);
        const { clearMachineRequestReachabilityForTest } = await import('@/sync/domains/machines/reachability/machineReachability');
        try {
            const scope = { serverId: boundaries.serverId, accountId: 'account-a' };
            await screen.pressByTestIdAsync('settings.machinePools.editor.addMachines');
            vi.mocked(Modal.update).mockClear();
            await vi.waitFor(() => {
                const updatedProps = vi.mocked(Modal.update).mock.calls.at(-1)?.[1];
                const step = (updatedProps && 'rootStep' in updatedProps
                    ? updatedProps.rootStep : vi.mocked(Modal.show).mock.calls.at(-1)?.[0]?.props?.rootStep) as SelectionListStep | undefined;
                if (!step) throw new Error('The mounted picker must show current presence');
                const options = step.sections.flatMap(section => section.kind === 'static' ? section.options : []);
                expect(options.find(option => option.id === 'unknown')?.subtitle).toBe(t('status.online'));
                expect(options.find(option => option.id === 'offline')?.subtitle).toBe(t('status.offline'));
            });
        } finally { clearMachineRequestReachabilityForTest(); }
    });

    it('explains why Add machines is unavailable once every eligible machine is already a member', async () => {
        boundaries.machines = [createMachineFixture({ id: 'machine-a', metadata: machineMetadata('Mac Studio') })];
        boundaries.pools = [poolView(1)];
        await act(async () => publishBoundaryState());
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(
            <MachinePoolEditorScreen serverId={boundaries.serverId} poolId={poolView(1).pool.id} />,
        );

        // The Home does have an eligible Machine, so "no persistent machines" would be untrue. A
        // disabled action still has to say why it is disabled.
        await vi.waitFor(() => {
            expect(screen.findByTestId('settings.machinePools.editor.member.machine-a')).not.toBeNull();
            // One line says why nothing can be added, in place of a dead "Add machines" row.
            expect(screen.findAllByTestId('settings.machinePools.editor.allMachinesAdded')).not.toHaveLength(0);
            expect(screen.findAllByTestId('settings.machinePools.editor.addMachines')).toHaveLength(0);
        });
        expect(screen.findAllByTestId('settings.machinePools.editor.noMachines')).toHaveLength(0);
    });

    it('keeps temporary session runners outside the visible Machine inventory', async () => {
        boundaries.machines = [
            createMachineFixture({ id: 'persistent', kind: 'persistent' }),
            createMachineFixture({ id: 'temporary', kind: 'ephemeral_session_runner' }),
        ];
        boundaries.memberEligibility = [
            { machineId: 'persistent', eligible: true },
            { machineId: 'temporary', eligible: false, reason: 'temporary' },
        ];
        await publishBoundaryState();
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);

        expect(screen.findAllByTestId('settings.machinePools.editor.addMachines')[0]?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('settings.machinePools.editor.addMachines');
        const config = vi.mocked(Modal.show).mock.calls[0]?.[0];
        // The generic modal mock erases the displayed component's props type.
        const rootStep = config?.props?.rootStep as SelectionListStep | undefined;
        const section = rootStep?.sections[0];
        if (!section || section.kind !== 'static') throw new Error('Expected static Machine picker section');
        expect(section.options.map(option => option.id)).toEqual(['persistent']);
    });

    it('keeps the draft and marks every ineligible member row returned by the aggregate owner', async () => {
        boundaries.pools = [poolView(1)];
        boundaries.machines = [createMachineFixture({ id: 'machine-a', metadata: machineMetadata('Mac Studio') })];
        await publishBoundaryState();
        const [{ MachinePoolEditorScreen }, { MachinePoolActionError }] = await Promise.all([
            import('./MachinePoolEditorScreen'),
            import('@/sync/api/machines/machinePoolActions'),
        ]);
        boundaries.update.mockRejectedValue(new MachinePoolActionError(400, {
            code: 'member_machine_not_eligible', machineIds: ['machine-a'],
        }));
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={poolView(1).pool.id} />);
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Local edit'));

        await screen.pressByTestIdAsync('settings.machinePools.editor.save');

        await vi.waitFor(() => expect(screen.findByTestId('settings.machinePools.editor.error')).not.toBeNull());
        // The row names the machine, its tier and the repair, so the actionable error is
        // identifiable without sight and without a second stacked notice row.
        const label = screen.findByTestId('settings.machinePools.editor.member.machine-a')?.props.accessibilityLabel;
        expect(label).toContain('Mac Studio');
        expect(label).toContain('Primary');
        expect(label).toContain('persistent machine');
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Local edit');
    });

    it('focuses the first actionable invalid member in the rendered member order', async () => {
        boundaries.pools = [sameTierPool(1)];
        boundaries.machines = [
            createMachineFixture({ id: 'machine-a', metadata: machineMetadata('Zebra') }),
            createMachineFixture({ id: 'machine-b', metadata: machineMetadata('Alpha') }),
            createMachineFixture({ id: 'machine-z', metadata: machineMetadata('Omega') }),
        ];
        await publishBoundaryState();
        const [{ MachinePoolEditorScreen }, { MachinePoolActionError }, { Item }] = await Promise.all([
            import('./MachinePoolEditorScreen'),
            import('@/sync/api/machines/machinePoolActions'),
            import('@/components/ui/lists/Item'),
        ]);
        const actionError = new MachinePoolActionError(400, {
            code: 'member_machine_not_eligible',
            // Server order is deliberately different from the visible Alpha → Omega → Zebra order.
            machineIds: ['machine-a', 'machine-b'],
        });
        let rejectUpdate: ((cause: unknown) => void) | null = null;
        boundaries.update.mockImplementation(() => new Promise((_, reject) => {
            rejectUpdate = reject;
        }));
        const screen = await renderScreen(
            <MachinePoolEditorScreen serverId={boundaries.serverId} poolId={sameTierPool(1).pool.id} />,
        );
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Development renamed'));
        const savePromise = screen.pressByTestIdAsync('settings.machinePools.editor.save');
        await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());
        await act(async () => rejectUpdate?.(actionError));
        await savePromise;

        await vi.waitFor(() => expect(boundaries.pressableFocus).toHaveBeenCalledWith(
            'settings.machinePools.editor.member.machine-b',
        ));
        expect(boundaries.pressableFocus).not.toHaveBeenCalledWith(
            'settings.machinePools.editor.member.machine-a',
        );
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.value).toBe('Development renamed');
    });

    it('retargets successful deletion to the next Pool row', async () => {
        getStorage().getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'machines.pools.delete': ['ui'] },
        }) });
        const current = poolView(1);
        const next = {
            ...poolView(1),
            pool: { ...poolView(1).pool, id: '00000000-0000-4000-8000-000000000003', name: 'Next pool' },
        } satisfies MachinePoolViewV1;
        boundaries.pools = [current, next];
        boundaries.machines = [createMachineFixture({ id: 'machine-a', metadata: machineMetadata('Mac Studio') })];
        await publishBoundaryState();
        const [{ MachinePoolsSection }, { MachinePoolEditorScreen }] = await Promise.all([
            import('../sections/MachinePoolsSection'),
            import('./MachinePoolEditorScreen'),
        ]);
        const group = {
            serverId: boundaries.serverId,
            serverName: 'Machine Pools Test',
            status: 'idle' as const,
            machines: boundaries.machines,
        };
        const originTestId = `settings.machinePools.row.${boundaries.serverId}.${current.pool.id}`;
        const nextTestId = `settings.machinePools.row.${boundaries.serverId}.${next.pool.id}`;
        boundaries.routeStack.push(`/settings/machines/pools/${current.pool.id}`);
        const screen = await renderScreen(
            <FocusReturnProvider><MachinePoolsSection groups={[group]} /></FocusReturnProvider>,
        );
        await screen.pressByTestIdAsync(originTestId);

        await screen.update(
                <FocusReturnProvider>
                    <MachinePoolEditorScreen serverId={boundaries.serverId} poolId={current.pool.id} />
                </FocusReturnProvider>,
        );
        await chooseDelete(screen);
        await vi.waitFor(() => expect(boundaries.back).toHaveBeenCalledOnce());

        await screen.update(
                <FocusReturnProvider><MachinePoolsSection groups={[group]} /></FocusReturnProvider>,
        );

        await vi.waitFor(() => expect(boundaries.pressableFocus).toHaveBeenCalledWith(nextTestId));
        expect(boundaries.pressableFocus).not.toHaveBeenCalledWith(originTestId);
        expect(boundaries.accessibilityFocus).toHaveBeenCalledWith(41);
    });

    it('offers tier placement and removal in one labeled action list per member', async () => {
        boundaries.pools = [twoTierPool(1)];
        boundaries.machines = [
            createMachineFixture({ id: 'machine-a', metadata: machineMetadata('Mac Studio') }),
            createMachineFixture({ id: 'machine-b', metadata: machineMetadata('Linux box') }),
        ];
        await publishBoundaryState();
        boundaries.update.mockResolvedValue(twoTierPool(2));
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={twoTierPool(1).pool.id} />);

        // The placement notice is the Machines section's description, above the tiers.
        expect(screen.findAll((node) => typeof node.children[0] === 'string'
            && String(node.children[0]).startsWith('Changes apply to sessions that start after you save')).length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('settings.machinePools.editor.member.machine-a.remove')).toHaveLength(0);
        await screen.pressByTestIdAsync('settings.machinePools.editor.member.machine-a');

        const config = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
        // The generic modal mock erases the displayed component's props type.
        const rootStep = config?.props?.rootStep as SelectionListStep | undefined;
        const options = (rootStep?.sections ?? []).flatMap((section) => section.kind === 'static' ? section.options : []);
        expect(options.map((option) => option.id)).toEqual(['tier:1', 'pause', 'remove']);
        expect(options[0]?.accessibilityLabel).toContain('Mac Studio');

        const onSelect = config?.props?.onSelect as ((optionId: string) => void) | undefined;
        await act(async () => onSelect?.('tier:1'));
        await screen.pressByTestIdAsync('settings.machinePools.editor.save');

        await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());
        expect(boundaries.update.mock.calls[0]?.[1].members).toEqual([
            { machineId: 'machine-a', priorityTier: 0, enabled: true },
            { machineId: 'machine-b', priorityTier: 0, enabled: true },
        ]);
    });

    it('renumbers visible fallback tiers as soon as an edit empties an intermediate tier', async () => {
        boundaries.pools = [twoTierPool(1)];
        boundaries.machines = [
            createMachineFixture({ id: 'machine-a', metadata: machineMetadata('Mac Studio') }),
            createMachineFixture({ id: 'machine-b', metadata: machineMetadata('Linux box') }),
        ];
        await publishBoundaryState();
        boundaries.update.mockResolvedValue(twoTierPool(2));
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={twoTierPool(1).pool.id} />);

        // Add a third tier, then empty the middle one by moving its only member to the last tier.
        await screen.pressByTestIdAsync('settings.machinePools.editor.addFallback');
        await screen.pressByTestIdAsync('settings.machinePools.editor.member.machine-b');
        const onSelect = vi.mocked(Modal.show).mock.calls.at(-1)?.[0]?.props?.onSelect as ((optionId: string) => void) | undefined;
        await act(async () => onSelect?.('tier:2'));

        // Save must not be the first moment the user sees the collapsed structure: the member is
        // already presented in Fallback 1, and that is exactly what the aggregate persists.
        expect(screen.findByTestId('settings.machinePools.editor.member.machine-b')?.props.accessibilityLabel)
            .toContain('Fallback 1');
        // The collapsed structure equals the loaded one, so a real edit is what enables Save.
        await act(async () => screen.changeTextByTestId('settings.machinePools.editor.name', 'Development renamed'));
        await screen.pressByTestIdAsync('settings.machinePools.editor.save');

        await vi.waitFor(() => expect(boundaries.update).toHaveBeenCalledOnce());
        expect(boundaries.update.mock.calls[0]?.[1].members).toEqual([
            { machineId: 'machine-a', priorityTier: 0, enabled: true },
            { machineId: 'machine-b', priorityTier: 1, enabled: true },
        ]);
    });

    it('keeps a direct create route unavailable when the Home disables machine pools', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({
            features: { machines: { enabled: true, pools: { enabled: false } } },
            capabilities: {},
        })));
        boundaries.request.mockImplementation((url, init) => ['/v1/features', '/v1/features/authenticated'].includes(new URL(url).pathname)
            ? Promise.resolve(Response.json({ features: { machines: { enabled: true, pools: { enabled: false } } }, capabilities: {} }))
            : actionResponse(url, init));
        resetServerFeaturesClientForTests();
        await getServerFeaturesSnapshot({ serverId: boundaries.serverId, force: true });
        boundaries.request.mockClear();
        const { MachinePoolEditorScreen } = await import('./MachinePoolEditorScreen');

        const screen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} />);

        expect(boundaries.request.mock.calls.some(([url]) => url.endsWith('/v1/machines/pools/list'))).toBe(false);
        expect(screen.findByTestId('settings.machinePools.editor.featureUnavailable')).not.toBeNull();
        expect(screen.findByTestId('settings.machinePools.editor.name')?.props.editable).toBe(false);
        expect(screen.findByTestId('settings.machinePools.editor.addMachines')?.props.disabled).toBe(true);
        expect(screen.findByTestId('settings.machinePools.editor.addFallback')?.props.disabled).toBe(true);
        expect(screen.findByTestId('settings.machinePools.editor.save')?.props.disabled).toBe(true);

        await screen.pressByTestIdAsync('settings.machinePools.editor.save');
        expect(boundaries.create).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('settings.machinePools.editor.featureUnavailable.back');
        expect(boundaries.back).not.toHaveBeenCalled();
        expect(boundaries.replace).toHaveBeenCalledWith('/settings/machines');

        await act(async () => screen.tree.unmount());
        const editScreen = await renderScreen(<MachinePoolEditorScreen serverId={boundaries.serverId} poolId={poolView(1).pool.id} />);
        expect(editScreen.findByTestId('settings.machinePools.editor.featureUnavailable')).not.toBeNull();
        expect(editScreen.findByTestId('settings.machinePools.editor.name')?.props.editable).toBe(false);
        expect(editScreen.findByTestId('settings.machinePools.editor.save')).toBeNull();
        // Nothing can be deleted where the Home offers no pools: the page has no `⋯` menu.
        expect(editScreen.findByTestId('settings.machinePools.editor.menu.trigger')).toBeNull();
        expect(boundaries.remove).not.toHaveBeenCalled();
    });

    it('asks for an exact Home when the searchable create route has no Home parameter', async () => {
        const serverUrl = 'https://machine-pools-chooser.test';
        const homeId = 'srv_pools_editor_chooser';
        await upsertAndActivateServer({ serverUrl, name: 'Machine Pools Chooser' });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        boundaries.serverId = homeId;
        accountSettingsBoundary = createAccountSettingsHttpBoundary({
            serverUrl,
            initialAccounts: [{ accountId: 'account-a', snapshot: {
                content: { t: 'plain', v: accountSettings }, version: accountSettingsVersion,
            } }],
        });
        boundaries.pools = [];
        boundaries.machineStatus = 'error';
        await getServerFeaturesSnapshot({ serverId: homeId, force: true });
        await act(async () => publishBoundaryState());
        const [{ MachinePoolEditorRoute }, { NavigationTitleChromeProvider }] = await Promise.all([
            import('./MachinePoolEditorScreen'),
            import('@/components/ui/layout/PageHeader'),
        ]);

        const screen = await renderScreen(
            <NavigationTitleChromeProvider showsTitle>
                <MachinePoolEditorRoute params={{}} />
            </NavigationTitleChromeProvider>,
        );

        const headings = screen.root.findAll((node) =>
            typeof node.type === 'string' && node.props.accessibilityRole === 'header',
        ).map((node) => node.props.children);
        expect(headings).not.toContain(t('machinePools.newPoolTitle'));

        const home = screen.findByTestId(`settings.machinePools.home.${boundaries.serverId}`);
        expect(home).not.toBeNull();
        expect(screen.getTextContent(home!)).not.toContain(t('machinePools.refreshFailed'));
        expect(screen.findByTestId('settings.machinePools.editor.name')).toBeNull();
        expect(boundaries.create).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync(`settings.machinePools.home.${boundaries.serverId}`);

        expect(boundaries.setParams).toHaveBeenCalledWith({ serverId: boundaries.serverId });
        expect(boundaries.create).not.toHaveBeenCalled();
        expect(boundaries.request.mock.calls.map(([url]) => new URL(url).pathname)
            .filter(path => path.startsWith('/v1/machines/managed/') || path.startsWith('/v1/machines/presets/'))).toEqual([]);
    });

    it('retries exact-Home feature discovery from the chooser without navigating or mutating', async () => {
        resetServerFeaturesClientForTests();
        const featureFetch = vi.fn(async () => {
            throw new Error('network_unreachable');
        });
        setRuntimeFetch((url, init) => ['/v1/features', '/v1/features/authenticated'].includes(new URL(String(url)).pathname)
            ? featureFetch()
            : boundaries.request(String(url), init));
        await getServerFeaturesSnapshot({ serverId: boundaries.serverId, force: true });
        const { MachinePoolEditorRoute } = await import('./MachinePoolEditorScreen');
        const screen = await renderScreen(<MachinePoolEditorRoute params={{}} />);

        const callsBeforeRetry = featureFetch.mock.calls.length;
        await vi.waitFor(() => {
            const homeRow = screen.findByTestId(`settings.machinePools.home.${boundaries.serverId}`);
            expect(homeRow?.props.accessibilityLabel).toContain('Retry');
            expect(typeof homeRow?.props.onPress).toBe('function');
        });

        await screen.pressByTestIdAsync(`settings.machinePools.home.${boundaries.serverId}`);

        await vi.waitFor(() => expect(featureFetch.mock.calls.length).toBeGreaterThan(callsBeforeRetry));
        expect(boundaries.setParams).not.toHaveBeenCalled();
        expect(boundaries.create).not.toHaveBeenCalled();
    });

    it('fails an unknown explicit Home closed with a route recovery action', async () => {
        const { MachinePoolEditorRoute } = await import('./MachinePoolEditorScreen');

        const screen = await renderScreen(<MachinePoolEditorRoute params={{ serverId: 'unknown-home' }} />);

        expect(screen.findByTestId('settings.machinePools.routeUnavailable')).not.toBeNull();
        expect(screen.findByTestId('settings.machinePools.editor.name')).toBeNull();
        expect(boundaries.create).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync('settings.machinePools.routeUnavailable.back');
        expect(boundaries.back).not.toHaveBeenCalled();
        expect(boundaries.replace).toHaveBeenCalledWith('/settings/machines');
    });
});
