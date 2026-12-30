import React from 'react';
import { createPlainMachineReadHttpResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { act } from 'react-test-renderer';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { ManagedMachineV1Schema, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { isSwipeActionPainted } from '@/dev/testkit/harness/swipeActionPaint';
import { createExternalActionAccountHttpBoundary, type ExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readSessionAuthoredDisplayV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { HappyError } from '@/utils/errors/errors';
import {
    createModelBackedSessionItemTestComponent,
    type ModelBackedSessionItemTestProps,
} from './sessionItemRowViewModelTestFixture';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';
import {
    SESSION_ACTION_ARCHIVE_ID,
    SESSION_ACTION_CLEAR_STATUS_ID,
    SESSION_ACTION_DELETE_ID,
    SESSION_ACTION_MARK_READ_ID,
    SESSION_ACTION_MARK_UNREAD_ID,
    SESSION_ACTION_MOVE_TO_FOLDER_ID,
    SESSION_ACTION_RENAME_ID,
    SESSION_ACTION_STOP_ID,
} from '@/components/sessions/actions/sessionActionIds';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;




vi.mock('react-native-worklets', () => ({
    scheduleOnRN: (callback: (...args: unknown[]) => void, ...args: unknown[]) => callback(...args),
}));

vi.mock('react-native-gesture-handler/ReanimatedSwipeable', () => ({
    default: (props: any) => React.createElement('Swipeable', props),
}));





let hideInactiveSessions = false;
let rejectFirstArchive = false;

installSessionShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeNativeMock({ platformOS: 'ios' });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        const realText = await vi.importActual<typeof import('@/text')>('@/text');
        return { ...createTextModuleMock(), t: realText.t, tLoose: realText.tLoose };
    },
    modal: () => vi.importActual<typeof import('@/modal')>('@/modal'),
    storage: async (importOriginal) => importOriginal(),
});

const { Modal } = await import('@/modal');
const modalConfirmSpy = vi.spyOn(Modal, 'confirm');
const modalAlertSpy = vi.spyOn(Modal, 'alert');

// The common presentation harness must not replace the registered state owner.
vi.doUnmock('@/sync/domains/state/storage');
vi.doUnmock('@/hooks/session/useDraft');
vi.doUnmock('@/agents/registry/registryUiBehavior');
// Real menu dependencies retain Socket consumers, so install the SDK boundary first.
const network = await installSessionOpsNetworkBoundary();
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { formatHappierDataBytes } = await import('@happier-dev/plugin-ui/presentation');
const { createMachineFixture, createPlainAccountEncryptionCurrentnessFixture, createRootLayoutFeaturesResponse, createSessionFixture, pressTestInstanceAsync, renderHook, renderScreen: renderCanonicalScreen, standardCleanup } = await import('@/dev/testkit');
const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
const { t } = await import('@/text');
await loadSyncSingletonForTests();
// Settle the real Action graph before exercising menu callbacks that return void.
await import('@/sync/ops/actions/defaultActionExecutor');
const { storage } = await import('@/sync/domains/state/storage');
const { AuthProvider } = await import('@/auth/context/AuthContext');
let previousState: ReturnType<typeof storage.getState>;
let account: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let rowMachine: ReturnType<typeof createMachineFixture>;
const deleteReplies: Response[] = [];
const mutationRequests: Array<{ url: string; method: string; token: string | null; body: unknown }> = [];
const metadataPatchRequests: Array<{ url: string; token: string | null }> = [];
const mutationOrder: string[] = [];
afterAll(() => network.dispose());

const managedHomeId = 'srv_row_managed_home';
function makeManagedMachine(sessionId: string, name: string, effect: 'delete' | 'stop' | 'keep') {
    return ManagedMachineV1Schema.parse({
        id: `computer-${sessionId}`, homeId: managedHomeId, custodianAccountId: 'row-account',
        enrolledMachineId: `enrolled-${sessionId}`, controller: { machineId: 'controller', installationId: 'install' },
        launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name, choices: {} },
        allocation: 'bound',
        resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
        creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: false,
        ...(effect === 'keep' ? {} : { creationScopeRetention: { effect, source: { kind: 'session', sessionId } } }),
    });
}

async function renderScreen(
    element: React.ReactElement<ModelBackedSessionItemTestProps>,
    options: {
        machineBound?: boolean;
        machineOnline?: boolean;
        managedMachines?: readonly ManagedMachineV1[];
        managedInventoryRead?: () => Response | Promise<Response>;
        currentManagedMachine?: ManagedMachineV1;
        renderSibling?: (serverId: string) => React.ReactNode;
        metadataPatchRefusal?: () => Response;
        nativeDelete?: { serverIdentityId: string; boundary: ExternalActionAccountHttpBoundary };
    } = {},
) {
    const { machineBound = true, machineOnline = true, managedMachines, managedInventoryRead, currentManagedMachine, metadataPatchRefusal, nativeDelete } = options;
    const props = element.props;
    if (props.session && props.serverId) {
        const homeUrl = `https://${props.serverId.replaceAll('_', '-')}.test`;
        const serverIdentityId = nativeDelete?.serverIdentityId ?? managedMachines?.[0]?.homeId;
        const home = await network.addHome(homeUrl, 'row-account', { serverIdentityId });
        rowMachine = createMachineFixture({
            id: 'machine-row',
            ...(currentManagedMachine ? { managedMachineRef: { homeId: currentManagedMachine.homeId, managedId: currentManagedMachine.id } } : {}),
            active: machineOnline,
            activeAt: machineOnline ? Date.now() : 1,
            access: createPlainMachineRowFixture({ id: 'machine-row', accountId: 'row-account' }).access,
        });
        const session = createSessionFixture({ ...props.session, serverId: home.id,
            metadata: {
                path: '/repo', host: 'tester.local', name: 'Scoped row',
                ...('agentState' in props.session ? props.session.metadata : undefined),
                ...(machineBound ? { machineId: 'machine-row' } : {}),
            },
        });
        const sessionHttp = createSessionMetadataHttpBoundary(() => ({ [session.id]: session }));
        account = await restoreServerAccountForTest({ serverUrl: homeUrl, accountId: 'row-account',
            ...(serverIdentityId ? { serverIdentityId, credentials: { token: home.token } } : {}),
            request: createSessionReadBatchFetchBoundary(async (input, init) => {
            const url = new URL(String(input));
            const method = init?.method ?? 'GET';
            if (url.pathname === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: 'row-account' }));
            if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            const nativeResponse = await nativeDelete?.boundary.handle(url, init);
            if (nativeResponse) return nativeResponse;
            if (managedMachines && url.pathname === '/v1/machines/managed/actions/list') {
                return managedInventoryRead?.() ?? Response.json({ machines: managedMachines });
            }
            if (currentManagedMachine && url.pathname === '/v1/machines/managed/actions/get') {
                return Response.json(currentManagedMachine);
            }
            const machineResponse = createPlainMachineReadHttpResponseFixture(url.pathname, init, 'row-account', rowMachine);
            if (machineResponse) return machineResponse;
            if (url.pathname === '/v1/machines') return Response.json([createPlainMachineRowFixture({ id: 'machine-row', accountId: 'row-account', machine: rowMachine })]);
            if (method === 'DELETE' && url.pathname === `/v1/sessions/${session.id}`) {
                mutationRequests.push({ url: url.href, method, token: new Headers(init?.headers).get('authorization'), body: null });
                mutationOrder.push('delete');
                return deleteReplies.shift() ?? Response.json({ success: true });
            }
            if (method === 'POST' && (url.pathname.endsWith('/archive') || url.pathname.endsWith('/read-state'))) {
                mutationRequests.push({ url: url.href, method, token: new Headers(init?.headers).get('authorization'), body: init?.body ? JSON.parse(String(init.body)) : null });
                mutationOrder.push(url.pathname.endsWith('/archive') ? 'archive' : 'read-state');
                if (url.pathname.endsWith('/archive')) {
                    if (rejectFirstArchive) { rejectFirstArchive = false; return Response.json({ error: 'session_active' }, { status: 409 }); }
                    return Response.json({ archivedAt: 1 });
                }
                return Response.json({ success: true, state: 'unread', lastViewedSessionSeq: 0, didChange: true });
            }
            if (method === 'PATCH' && url.pathname === `/v2/sessions/${session.id}` && metadataPatchRefusal) {
                const patch = SessionMetadataTuplePatchV1Schema.parse(JSON.parse(String(init?.body)));
                const ownerMetadata = patch.mode === 'owner_migration' ? patch.target.ownerMetadata
                    : patch.mode === 'owner' ? patch.ownerMetadata : undefined;
                // Refuse the Clear status write, leaving background metadata projection repairs alone.
                if (ownerMetadata?.t === 'plain' && !readSessionAuthoredDisplayV1(ownerMetadata.v.work)?.statusReason) {
                    return metadataPatchRefusal();
                }
            }
            const sessionResponse = sessionHttp.handle(input, init);
            // Count the person's own write (`owner`). A legacy-layout Session also gets one background
            // `owner_migration` repair when it first opens, which is not a second Clear status write.
            if (method === 'PATCH' && url.pathname === `/v2/sessions/${session.id}` && sessionResponse?.ok
                && SessionMetadataTuplePatchV1Schema.parse(JSON.parse(String(init?.body))).mode === 'owner') {
                metadataPatchRequests.push({ url: url.href, token: new Headers(init?.headers).get('authorization') });
            }
            return sessionResponse ?? Response.json({}, { status: 404 });
        }) });
        storage.getState().applyMachines([rowMachine], true, { sourceServerId: home.id });
        await publishMachineInventoryForTest({ serverId: home.id, accountId: 'row-account' }, [rowMachine]);
        storage.getState().applySessions([session]);
        return renderCanonicalScreen(<AuthProvider initialCredentials={account.credentials}>
            {React.cloneElement(element, { ...props, session, serverId: home.id })}
            {options.renderSibling?.(home.id)}
        </AuthProvider>, {
            createNodeMock: (element) => element.type === 'Swipeable' ? { close() {} } : {
                measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) =>
                    callback(16, 32, 280, 48),
            },
        });
    }
    return renderCanonicalScreen(element);
}

function menuOptionTestId(actionId: string): string {
    return `dropdown-option-${actionId.replaceAll('.', '_')}`;
}

async function openRowMenu(screen: Awaited<ReturnType<typeof renderScreen>>, sessionId: string) {
    const rowId = `session-list-item-${sessionId}`;
    await act(async () => { screen.findHostByTestId(rowId)!.props.onLongPress(); });
}

async function pressRowMenuAction(screen: Awaited<ReturnType<typeof renderScreen>>, actionId: string) {
    const testId = menuOptionTestId(actionId);
    await vi.waitFor(() => expect(screen.findHostByTestId(testId)).toBeTruthy());
    await screen.pressByTestIdAsync(testId);
}

async function expectStopRequest(sessionId: string, stopIntent?: 'explicit_stop') {
    await vi.waitFor(() => expect({
        requests: network.requests.filter((request) => request.method === RPC_METHODS.STOP_SESSION),
        alerts: modalAlertSpy.mock.calls,
    }, JSON.stringify(modalAlertSpy.mock.calls)).toEqual({
        requests: [expect.objectContaining({ serverUrl: account!.home.serverUrl, targetId: 'machine-row', payload: { sessionId, ...(stopIntent ? { stopIntent } : {}) }, token: account!.credentials.token })],
        alerts: [],
    }));
}

async function expectArchiveRequests(sessionId: string, count = 1) {
    await vi.waitFor(() => {
    expect(mutationRequests.filter((request) => request.url.endsWith('/archive'))).toEqual(Array.from({ length: count }, () => ({
        url: `${account!.home.serverUrl}/v2/sessions/${sessionId}/archive`, method: 'POST', token: `Bearer ${account!.credentials.token}`, body: null,
    })));
    expect(storage.getState().sessions[sessionId]?.archivedAt).toBe(1);
    });
}

async function importSessionItem() {
    const { SessionItem } = await import('./SessionItem');
    return createModelBackedSessionItemTestComponent(SessionItem, {
        resolveRowViewModelOverrides: (props) => ({ hideInactiveSessions, sessionStatus: getSessionStatus(props.session) }),
    });
}

describe('SessionItem server-scoped mutations', () => {
    it('clears the authored note and progress through the row menu on their owning Home', async () => {
        const SessionItem = await importSessionItem();
        const sessionId = 'sess_clear_status';
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: sessionId, metadata: {
                path: '/repo', host: 'tester.local',
                work: { statusReason: 'Check Session rows', statusReasonSetAt: 12,
                    statusProgress: { label: 'QA', done: 1, total: 24 } },
            } })}
            serverId="server_a" selected={false} compact={false}
        />, { machineBound: false });
        const readStatus = () => readSessionAuthoredDisplayV1(
            readSessionOwnerMetadataView(storage.getState().sessions[sessionId])?.work,
        );
        expect(readStatus()).toMatchObject({
            statusReason: 'Check Session rows', statusProgress: { label: 'QA', done: 1, total: 24 },
        });

        await openRowMenu(screen, sessionId);
        await pressRowMenuAction(screen, SESSION_ACTION_CLEAR_STATUS_ID);

        await vi.waitFor(() => {
            expect(readStatus()?.statusReason ?? null).toBeNull();
            expect(readStatus()?.statusProgress ?? null).toBeNull();
        });
        expect(metadataPatchRequests).toEqual([{
            url: `${account!.home.serverUrl}/v2/sessions/${sessionId}`,
            token: `Bearer ${account!.credentials.token}`,
        }]);
        expect(modalAlertSpy).not.toHaveBeenCalled();
    });

    it.each(['context', 'more'] as const)('shows technical details for an exact-Home Clear status refusal from the %s row menu', async entry => {
        const { useSessionRowActionMenu } = await import('./row/actionMenu/useSessionRowActionMenu');
        const { createSessionActionTarget } = await import('@/components/sessions/actions/sessionActionContext');
        const sessionId = 'sess_clear_status_refused';
        const refuseMetadataPatch = vi.fn(() => Response.json({ error: 'Forbidden' }, { status: 403 }));
        let menu: ReturnType<typeof useSessionRowActionMenu>;
        function RowMenu({ session, serverId }: ModelBackedSessionItemTestProps) {
            const target = createSessionActionTarget({ session, serverId, isConnected: true, currentUserId: 'row-account' });
            menu = useSessionRowActionMenu({ target, sessionName: 'Scoped row', hideInactiveSessions: false, iconColor: '#000000',
                activeTags: [], knownTags: [], tagsEnabled: false, touchPrimaryPointer: entry === 'context',
                setContextMenuOpen: () => {}, openTagsMenuFromContext: () => {},
            });
            return null;
        }
        await renderScreen(<RowMenu
            session={createSessionFixture({ id: sessionId, metadata: {
                path: '/repo', host: 'tester.local',
                work: { statusReason: 'Check Session rows', statusReasonSetAt: 12,
                    statusProgress: { label: 'QA', done: 1, total: 24 } },
            } })}
            serverId="server_a" selected={false} compact={false}
        />, { machineBound: false, metadataPatchRefusal: refuseMetadataPatch });

        const items = entry === 'context' ? menu!.contextMenuItems : menu!.moreMenuItems;
        expect(items.map(item => item.id)).toContain(SESSION_ACTION_CLEAR_STATUS_ID);
        const select = entry === 'context' ? menu!.handleContextMenuSelect : menu!.handleMoreMenuSelect;
        await act(async () => { await select(SESSION_ACTION_CLEAR_STATUS_ID); });
        await waitForHomeGovernance(() => expect(refuseMetadataPatch, 'Clear status reached the scoped Home').toHaveBeenCalledOnce());
        await waitForHomeGovernance(() => expect(modalAlertSpy).toHaveBeenCalledWith(expect.any(String), expect.any(String),
            expect.arrayContaining([expect.objectContaining({ quiet: true, onPress: expect.any(Function) })])));
        const details = modalAlertSpy.mock.lastCall?.[2]?.find(button => button.quiet === true);
        details?.onPress?.();
        expect(modalAlertSpy).toHaveBeenLastCalledWith(details?.text, expect.stringContaining('forbidden'));
        expect(readSessionOwnerMetadataView(storage.getState().sessions[sessionId])).toHaveProperty('work.statusReason', 'Check Session rows');
    });

    it('deletes an archived row through its native menu, confirmation and exact-Home Action transport', async () => {
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: 'sess_archived_delete', active: false, activeAt: 0, presence: 0, archivedAt: 42,
                metadata: { path: '/repo', host: 'tester.local' } })}
            serverId="server_a" selected={false} compact={false}
        />, { machineBound: false });
        await openRowMenu(screen, 'sess_archived_delete');
        await pressRowMenuAction(screen, SESSION_ACTION_DELETE_ID);
        await vi.waitFor(() => expect(mutationRequests.filter(request => request.method === 'DELETE')).toEqual([{
            url: `${account!.home.serverUrl}/v1/sessions/sess_archived_delete`, method: 'DELETE',
            token: `Bearer ${account!.credentials.token}`, body: null,
        }]));
        expect(modalConfirmSpy).toHaveBeenCalledWith(t('sessionInfo.deleteSession'), expect.any(String), expect.objectContaining({ destructive: true }));
        expect(modalAlertSpy).not.toHaveBeenCalled();
    });

    it.each([
        ['delete', t('sessionInfo.endsComputerDelete', { name: 'Build box' })],
        ['stop', t('sessionInfo.endsComputerStop', { name: 'Build box' })],
        ['keep', null],
    ] as const)('shows the computer effect for %s in the stopped Session row Delete question', async (effect, consequence) => {
        const sessionId = 'sess_stopped_managed';
        const managedMachine = makeManagedMachine(sessionId, 'Build box', effect);
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: sessionId, active: false, activeAt: 0, presence: 0, metadata: {
                path: '/managed', host: 'tester.local', ...(effect === 'delete' ? { sessionDirectoryV1: { v: 1, kind: 'managed' } } : {}),
            } })}
            serverId="server_a" selected={false} compact={false}
        />, { managedMachines: [managedMachine], machineOnline: effect !== 'delete' });
        const { useManagedMachineInventory } = await import('@/components/settings/machines/managed/useManagedMachineInventory');
        const serverId = account!.serverId;
        const inventory = await renderHook(() => useManagedMachineInventory([serverId], undefined, undefined, true));
        try {
            await waitForHomeGovernance(() => expect(inventory.getCurrent().entries[serverId]?.machines).toEqual([managedMachine]));
            modalConfirmSpy.mockResolvedValueOnce(false);
            await openRowMenu(screen, sessionId);
            await pressRowMenuAction(screen, SESSION_ACTION_DELETE_ID);
            await waitForHomeGovernance(() => expect(modalConfirmSpy).toHaveBeenCalledOnce());
            const message = modalConfirmSpy.mock.lastCall?.[1];
            expect(message).toBe([t('sessionInfo.deleteSessionWarning'), consequence].filter(Boolean).join('\n\n'));
        } finally {
            await inventory.unmount();
        }
    });

    it.each([
        ['ready', t('sessionInfo.endsComputerDelete', { name: 'Build box' })],
        ['failed', t('sessionInfo.computerEndSetting')],
    ] as const)('reads a cold inventory once before the Session Delete question (%s)', async (result, consequence) => {
        const sessionId = 'sess_cold_inventory';
        const machine = makeManagedMachine(sessionId, 'Build box', 'delete');
        const read = vi.fn(() => result === 'ready'
            ? Response.json({ machines: [machine] })
            : Response.json({ error: 'permission_denied' }, { status: 403 }));
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: sessionId, active: false, activeAt: 0, presence: 0 })}
            serverId="server_a" selected={false} compact={false}
        />, { machineBound: false, managedMachines: [machine], managedInventoryRead: read });
        modalConfirmSpy.mockResolvedValueOnce(false);
        await openRowMenu(screen, sessionId);
        expect(read).not.toHaveBeenCalled();
        await pressRowMenuAction(screen, SESSION_ACTION_DELETE_ID);
        await waitForHomeGovernance(() => expect(modalConfirmSpy).toHaveBeenCalledOnce());
        expect(modalConfirmSpy.mock.lastCall?.[1]).toContain(consequence);
        expect(read).toHaveBeenCalledOnce();
        expect(mutationRequests.some(request => request.method === 'DELETE')).toBe(false);
    });

    it('names the birth computer at Delete after handoff to another managed computer in a fresh App', async () => {
        const sessionId = 'sess_handoff';
        const birth = makeManagedMachine(sessionId, 'Birth box', 'delete');
        const destination = makeManagedMachine('other-session', 'Destination box', 'keep');
        const read = vi.fn(() => Response.json({ machines: [birth, destination] }));
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: sessionId, active: false, activeAt: 0, metadata: {
                path: '/repo', host: 'destination', sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
                    identity: { callerCreationNamespace: 'user', creationKey: sessionId },
                    recipe: { execution: { machineId: birth.enrolledMachineId!, directory: { kind: 'path', path: '/repo' } },
                        organization: { folderId: null, tagIds: [] },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                        managedCreation: { homeId: birth.homeId, managedId: birth.id, controller: birth.controller! } },
                }),
            } })}
            serverId="server_a" selected={false} compact={false}
        />, { managedMachines: [birth, destination], currentManagedMachine: destination, managedInventoryRead: read });
        modalConfirmSpy.mockResolvedValueOnce(false);
        await openRowMenu(screen, sessionId);
        expect(read).not.toHaveBeenCalled();
        await pressRowMenuAction(screen, SESSION_ACTION_DELETE_ID);
        await waitForHomeGovernance(() => expect(modalConfirmSpy).toHaveBeenCalledOnce());
        expect(modalConfirmSpy.mock.lastCall?.[1]).toContain(t('sessionInfo.endsComputerDelete', { name: 'Birth box' }));
        expect(modalConfirmSpy.mock.lastCall?.[1]).not.toContain('Destination box');
        expect(read).toHaveBeenCalledOnce();
    });

    it('archives a Session with an ordinary readable birth without an inventory read', async () => {
        const sessionId = 'sess_ordinary_birth';
        const read = vi.fn(() => Response.json({ error: 'permission_denied' }, { status: 403 }));
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: sessionId, active: false, activeAt: 0, metadata: {
                path: '/repo', host: 'local', sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
                    identity: { callerCreationNamespace: 'user', creationKey: sessionId },
                    recipe: { execution: { machineId: 'machine-row', directory: { kind: 'path', path: '/repo' } },
                        organization: { folderId: null, tagIds: [] },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
                }),
            } })}
            serverId="server_a" selected={false} compact={false}
        />, { managedMachines: [makeManagedMachine('another-session', 'Build box', 'delete')], managedInventoryRead: read });
        await openRowMenu(screen, sessionId);
        await pressRowMenuAction(screen, SESSION_ACTION_ARCHIVE_ID);
        await waitForHomeGovernance(() => expect(mutationOrder).toContain('archive'));
        expect(read).not.toHaveBeenCalled();
    });

    it('keeps in-place Archive busy and asks once when the inventory cannot be read', async () => {
        const sessionId = 'sess_archive_unknown';
        const machine = makeManagedMachine(sessionId, 'Build box', 'delete');
        const pending = createDeferred<Response>();
        const read = vi.fn(() => pending.promise);
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: sessionId, active: false, activeAt: 0, metadata: {
                path: '/repo', host: 'local', sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
                    identity: { callerCreationNamespace: 'user', creationKey: sessionId },
                    recipe: { execution: { machineId: 'machine-row', directory: { kind: 'path', path: '/repo' } },
                        organization: { folderId: null, tagIds: [] },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                        inPlaceWorkspace: { v: 2, kind: 'managed', serverId: 'server_a', workspaceId: 'workspace',
                            managedId: machine.id, controller: machine.controller!, rootPath: '/repo' } },
                }),
            } })}
            serverId="server_a" selected={false} compact={false}
        />, { managedMachines: [machine], managedInventoryRead: read });
        const show = vi.spyOn(Modal, 'show').mockImplementation(() => 'archive-confirmation');
        const archived = () => mutationRequests.some(request => new URL(request.url).pathname.endsWith('/archive'));
        try {
            await openRowMenu(screen, sessionId);
            const testId = menuOptionTestId(SESSION_ACTION_ARCHIVE_ID);
            await vi.waitFor(() => expect(screen.findHostByTestId(testId)).toBeTruthy());
            const onPress = screen.findHostByTestId(testId)!.props.onPress;
            await act(async () => { onPress(); onPress(); });
            await waitForHomeGovernance(() => expect(read).toHaveBeenCalledOnce());
            expect(show).not.toHaveBeenCalled();
            expect(archived()).toBe(false);
            expect(screen.findByType('Swipeable').props.enabled).toBe(false);
            await act(async () => { pending.resolve(Response.json({ error: 'permission_denied' }, { status: 403 })); });
            await waitForHomeGovernance(() => expect(show).toHaveBeenCalledOnce());
            expect(show.mock.lastCall?.[0].props).toMatchObject({ leadConsequences: [t('sessionInfo.computerEndSetting')] });
            const { onResolve } = show.mock.lastCall?.[0].props as { onResolve: (result: { confirmed: boolean; alsoArchiveReports: boolean }) => void };
            await act(async () => { onResolve({ confirmed: false, alsoArchiveReports: false }); });
            expect(archived()).toBe(false);
            expect(screen.findByType('Swipeable').props.enabled).toBe(true);
        } finally {
            pending.resolve(Response.json({ machines: [] }));
            show.mockRestore();
            await screen.unmount();
        }
    });

    it.each(['delete', 'stop', 'keep'] as const)('asks before solo Archive only for a computer set to %s', async effect => {
        const sessionId = 'archive_solo';
        const machine = makeManagedMachine(sessionId, 'Build box', effect);
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: sessionId, active: false, activeAt: 0, presence: 0 })}
            serverId="server_a" selected={false} compact={false}
        />, { machineBound: false, managedMachines: [machine] });
        const { SessionArchiveConfirmModal } = await import('@/components/sessions/actions/confirmSessionArchive');
        const modalShow = vi.spyOn(Modal, 'show').mockImplementation(() => 'archive-confirmation');
        const archived = () => mutationRequests.some(request => new URL(request.url).pathname.endsWith('/archive'));
        try {
            await openRowMenu(screen, sessionId);
            await pressRowMenuAction(screen, SESSION_ACTION_ARCHIVE_ID);
            await waitForHomeGovernance(() => expect(modalShow.mock.calls.length > 0 || archived()).toBe(true));
            if (effect === 'delete') {
                const shown = modalShow.mock.lastCall?.[0];
                expect(shown?.component).toBe(SessionArchiveConfirmModal);
                expect(archived()).toBe(false);
                const dialog = await renderCanonicalScreen(<SessionArchiveConfirmModal
                    {...(shown?.props as Omit<React.ComponentProps<typeof SessionArchiveConfirmModal>, 'onClose'>)}
                    onClose={() => {}}
                />);
                expect(dialog.getTextContent()).toContain(t('sessionInfo.endsComputerDelete', { name: 'Build box' }));
                expect(dialog.findByTestId('session-archive-also-reports')).toBeNull();
                await dialog.unmount();
                expect(archived()).toBe(false);
            } else {
                expect(archived()).toBe(true);
                expect(modalShow).not.toHaveBeenCalled();
            }
        } finally {
            modalShow.mockRestore();
        }
    });

    it('updates the existing Archive question when the person includes sub-sessions', async () => {
        const sessionId = 'archive_lead';
        const SessionItem = await importSessionItem();
        const managedMachines = [
            makeManagedMachine(sessionId, 'Lead box', 'stop'),
            makeManagedMachine('report_one', 'Build box', 'delete'),
            makeManagedMachine('report_two', 'Test box', 'delete'),
        ];
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: sessionId, active: false, activeAt: 0, presence: 0 })}
            serverId="server_a" selected={false} compact={false}
        />, { managedMachines });
        const serverId = account!.serverId;
        storage.setState(state => ({
            sessions: {
                ...state.sessions,
                ...Object.fromEntries(['report_one', 'report_two'].map(id => [
                    id, createSessionFixture({ id, serverId, manager: { sessionId } }),
                ])),
            },
        }));
        const { useManagedMachineInventory } = await import('@/components/settings/machines/managed/useManagedMachineInventory');
        const { SessionArchiveConfirmModal } = await import('@/components/sessions/actions/confirmSessionArchive');
        const inventory = await renderHook(() => useManagedMachineInventory([serverId], undefined, undefined, true));
        const modalShow = vi.spyOn(Modal, 'show').mockImplementation(() => 'archive-confirmation');
        try {
            await waitForHomeGovernance(() => expect(inventory.getCurrent().entries[serverId]?.machines).toEqual(managedMachines));
            await openRowMenu(screen, sessionId);
            await pressRowMenuAction(screen, SESSION_ACTION_ARCHIVE_ID);
            await waitForHomeGovernance(() => expect(modalShow).toHaveBeenCalledOnce());
            const shown = modalShow.mock.lastCall?.[0];
            expect(shown?.component).toBe(SessionArchiveConfirmModal);
            const dialog = await renderCanonicalScreen(<SessionArchiveConfirmModal
                {...(shown?.props as Omit<React.ComponentProps<typeof SessionArchiveConfirmModal>, 'onClose'>)}
                onClose={() => {}}
            />);
            expect(dialog.getTextContent()).toContain(t('sessionInfo.endsComputerStop', { name: 'Lead box' }));
            expect(dialog.getTextContent()).not.toContain('Build box');
            await act(async () => { dialog.findByTestId('session-archive-also-reports')!.props.onValueChange(true); });
            expect(dialog.getTextContent()).toContain(t('sessionInfo.endsComputersDelete', { name: 'Build box and Test box' }));
            await dialog.unmount();
        } finally {
            modalShow.mockRestore();
            await inventory.unmount();
        }
    });

    it('asks once before archiving selected Sessions with two Delete computers', async () => {
        const first = makeManagedMachine('bulk-first', 'Build box', 'delete');
        const second = makeManagedMachine('bulk-second', 'Test box', 'delete');
        const read = vi.fn(() => Response.json({ machines: [first, second] }));
        const SessionItem = await importSessionItem();
        const { SessionListSelectionActionBarHost } = await import('./selection/SessionListSelectionActionBar');
        const { SessionListSelectionProvider, useSessionListSelectionActions } = await import('./selection/SessionListSelectionContext');
        const { SESSION_BULK_ACTION_IDS } = await import('@/components/sessions/actions/sessionBulkActionTypes');
        const { CoreSelectionBarOverflowMenu } = await import('@/components/ui/selection/selectionBarPresentation');
        const sessionIds = ['bulk-first', 'bulk-second'];
        const archive = vi.fn(async () => ({ success: true }));
        function SelectAll() {
            const actions = useSessionListSelectionActions();
            return React.createElement('SelectAll', { testID: 'select-all', onPress: actions.selectAllVisible });
        }
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: 'bulk-first', active: false, activeAt: 0 })}
            serverId="server_a" selected={false} compact={false}
        />, { managedMachines: [first, second], managedInventoryRead: read, renderSibling: serverId => (
            <SessionListSelectionProvider scopeKey={serverId} visibleOrderedKeys={sessionIds}>
                <SelectAll />
                <SessionListSelectionActionBarHost targetsByKey={new Map(sessionIds.map(sessionId => [
                    sessionId, { key: sessionId, serverId, sessionId, active: false, archived: false, canArchive: true },
                ]))} bulkActionContext={{ archiveSession: archive }} />
            </SessionListSelectionProvider>
        ) });
        modalConfirmSpy.mockResolvedValueOnce(false);
        try {
            await screen.pressByTestIdAsync('select-all');
            const inline = screen.findByTestId('session-list-selection-action-session-archive');
            await act(async () => {
                if (inline) await inline.props.onPress();
                else await screen.findAllByType(CoreSelectionBarOverflowMenu)[0]!.props.onSelect(SESSION_BULK_ACTION_IDS.archive);
            });
            await waitForHomeGovernance(() => expect(modalConfirmSpy.mock.calls.length > 0 || archive.mock.calls.length > 0).toBe(true));
            expect(modalConfirmSpy).toHaveBeenCalledOnce();
            expect(modalConfirmSpy.mock.lastCall?.[1]).toContain(t('sessionInfo.endsComputersDelete', { name: 'Build box and Test box' }));
            expect(read).toHaveBeenCalledOnce();
            expect(archive).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });

    it('includes computers from a section and its child folder in one Archive all question', async () => {
        const first = makeManagedMachine('section-lead', 'Build box', 'delete');
        const second = makeManagedMachine('section-child', 'Test box', 'delete');
        const read = vi.fn(() => Response.json({ machines: [first, second] }));
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: 'section-lead', active: false, activeAt: 0 })}
            serverId="server_a" selected={false} compact={false}
        />, { managedMachines: [first, second], managedInventoryRead: read });
        const { confirmSessionFolderArchive } = await import('@/components/sessions/organization/sessionSectionEditing');
        const { buildSessionOrganizationServerKey, buildSessionOrganizationSessionKey } = await import('@/sync/domains/session/organization/keys');
        const serverId = account!.serverId;
        const address = { serverId, sectionId: 'root' };
        const root = { address, display: { status: 'available', value: { name: 'Root', icon: null } } as const, sortKey: null };
        const child = { ...root, address: { serverId, sectionId: 'nested' }, parentId: 'root' };
        modalConfirmSpy.mockResolvedValueOnce(false);
        try {
            expect(await confirmSessionFolderArchive(2, { address, viewState: {
                sections: [root, child],
                sectionMemberSessionKeysBySectionKey: {
                    [buildSessionOrganizationServerKey(serverId, 'root')]: [buildSessionOrganizationSessionKey(serverId, 'section-lead')],
                    [buildSessionOrganizationServerKey(serverId, 'nested')]: [buildSessionOrganizationSessionKey(serverId, 'section-child')],
                },
                orderItemAddressByItemKey: Object.fromEntries(['section-lead', 'section-child'].map(sessionId => [
                    buildSessionOrganizationSessionKey(serverId, sessionId), { itemKind: 'session' as const, serverId, sessionId },
                ])),
            } })).toBe(false);
            expect(modalConfirmSpy).toHaveBeenCalledOnce();
            expect(modalConfirmSpy.mock.lastCall?.[1]).toContain(t('sessionsList.folderArchiveConfirm', { count: 2 }));
            expect(modalConfirmSpy.mock.lastCall?.[1]).toContain(t('sessionInfo.endsComputersDelete', { name: 'Build box and Test box' }));
            expect(read).toHaveBeenCalledOnce();
        } finally {
            await screen.unmount();
        }
    });

    it('sends a confirmed archived Session Delete to its owning Machine', async () => {
        const SessionItem = await importSessionItem();
        const sessionId = 'sess_archived_native_delete';
        const serverIdentityId = 'srv_row_delete_home';
        const received = vi.fn();
        const boundary = await createExternalActionAccountHttpBoundary({
            serverUrl: 'https://server-native-delete.test', serverIdentityId, accountId: 'row-account',
            machineId: 'machine-row', actionId: 'session.delete', tokenEpoch: 0,
            execute(input, { target, invocation, requestHeaders }) {
                received(input, target, invocation.presentUserConfirmation, requestHeaders.get('authorization'));
                return { success: true };
            },
        });
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: sessionId, active: false, activeAt: 0, presence: 0, archivedAt: 42 })}
            serverId="server_native_delete" selected={false} compact={false}
        />, { nativeDelete: { serverIdentityId, boundary } });

        await openRowMenu(screen, sessionId);
        await pressRowMenuAction(screen, SESSION_ACTION_DELETE_ID);
        await vi.waitFor(() => expect(received).toHaveBeenCalledWith(
            expect.objectContaining({ sessionId }),
            { kind: 'machine', machineId: 'machine-row' },
            expect.objectContaining({ actionId: 'session.delete' }),
            `Bearer ${account!.credentials.token}`,
        ));
        expect(modalConfirmSpy).toHaveBeenCalledTimes(1);
        expect(mutationRequests).toEqual([]);
        expect(modalAlertSpy).not.toHaveBeenCalled();
    });

    it.each(['document', 'account'] as const)('ART-CREATE-QUOTA explains the %s budget with ordered size and limit in the lifecycle alert message and retains the Session after native Delete fails', async budget => {
        const SessionItem = await importSessionItem();
        const sessionId = `sess_quota_${budget}`;
        const serverIdentityId = 'srv_row_delete_quota';
        const boundary = await createExternalActionAccountHttpBoundary({
            serverUrl: 'https://server-native-delete.test', serverIdentityId, accountId: 'row-account',
            machineId: 'machine-row', actionId: 'session.delete', tokenEpoch: 0,
            execute: () => null,
            failure: () => ({ errorCode: 'quota_exceeded', error: 'quota_exceeded',
                details: { budget, limitBytes: 1024, usedBytes: 2048 } }),
        });
        await renderScreen(<SessionItem
            session={createSessionFixture({ id: sessionId, active: false, activeAt: 0, presence: 0, archivedAt: 42 })}
            serverId="server_native_delete" selected={false} compact={false}
        />, { nativeDelete: { serverIdentityId, boundary } });
        // Inspect the typed failure through the real shared owner and HTTP boundary;
        // header, row and Info display this exact HappyError.message.
        const { createSessionActionTarget } = await import('@/components/sessions/actions/sessionActionContext');
        const { executeSessionAction } = await import('@/components/sessions/actions/sessionActionExecution');
        const session = storage.getState().sessions[sessionId]!;
        const target = createSessionActionTarget({ session, serverId: account!.home.id, isConnected: false });
        expect(target.canDelete).toBe(true);
        const failure = await executeSessionAction({ actionId: SESSION_ACTION_DELETE_ID, target,
            context: { confirmed: true } }).then(() => null, error => error);
        expect(failure).toBeInstanceOf(HappyError);
        expect(failure.code).toBe('quota_exceeded');
        expect(failure.message).toContain(budget === 'document' ? 'Too large to save' : 'Not enough Artifact storage');
        expect(failure.message).toContain(budget === 'document' ? 'each artifact can hold up to' : 'versions included');
        const used = formatHappierDataBytes(2048, { kind: 'storage' });
        const limit = formatHappierDataBytes(1024, { kind: 'storage' });
        expect(failure.message).toContain(budget === 'document'
            ? `This would be ${used}; each artifact can hold up to ${limit}.`
            : `would bring you to ${used}; your limit is ${limit}`);
        expect(failure.message).not.toContain('Your edits are still here');
        if (budget === 'document') {
            const { describeArtifactQuota } = await import('@/components/artifacts/ArtifactQuotaNotice');
            expect(describeArtifactQuota({ budget, limitBytes: 1024, usedBytes: 2048 }).description)
                .toContain('Your edits are still here');
        }
        expect(storage.getState().sessions[sessionId]).toBeDefined();
        expect(mutationRequests).toEqual([]);
        expect(modalConfirmSpy).not.toHaveBeenCalled();
    });

    it('surfaces a Home delete conflict after confirmation', async () => {
        const SessionItem = await importSessionItem();
        const sessionId = 'sess_archived_changed';
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: sessionId, active: false, activeAt: 0, presence: 0, archivedAt: 42, metadata: { path: '/repo', host: 'tester.local' } })}
            serverId="server_a" selected={false} compact={false}
        />, { machineBound: false });
        const error = 'Session delete condition was lost';
        deleteReplies.push(Response.json({ error }, { status: 409 }));

        await openRowMenu(screen, sessionId);
        await pressRowMenuAction(screen, SESSION_ACTION_DELETE_ID);
        await waitForHomeGovernance(() => expect(modalConfirmSpy, 'Delete reached native confirmation').toHaveBeenCalledOnce());
        await waitForHomeGovernance(() => expect(mutationOrder, 'confirmed Delete reached the exact Home').toEqual(['delete']));
        await waitForHomeGovernance(() => expect(modalAlertSpy).toHaveBeenCalledWith(t('common.error'), error, expect.any(Array)));
        expect(storage.getState().sessions[sessionId]).toBeDefined();
    });

    it('accepts a Home response that the archived Session is already absent', async () => {
        const SessionItem = await importSessionItem();
        const sessionId = 'sess_archived_missing';
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: sessionId, active: false, activeAt: 0, presence: 0, archivedAt: 42, metadata: { path: '/repo', host: 'tester.local' } })}
            serverId="server_a" selected={false} compact={false}
        />, { machineBound: false });
        deleteReplies.push(Response.json({ error: 'Session not found or not owned by user' }, { status: 404 }));

        await openRowMenu(screen, sessionId);
        await pressRowMenuAction(screen, SESSION_ACTION_DELETE_ID);
        await vi.waitFor(() => expect(mutationOrder).toEqual(['delete']));
        expect(modalAlertSpy).not.toHaveBeenCalled();
    });

    it('warns that an offline managed archived row keeps its machine folder', async () => {
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: 'sess_archived_managed', active: false, activeAt: 0, presence: 0, archivedAt: 42,
                metadata: { path: '/managed', host: 'tester.local', machineId: 'machine-row', sessionDirectoryV1: { v: 1, kind: 'managed' } } })}
            serverId="server_a" selected={false} compact={false}
        />, { machineOnline: false });
        modalConfirmSpy.mockResolvedValueOnce(false);
        await openRowMenu(screen, 'sess_archived_managed');
        await pressRowMenuAction(screen, SESSION_ACTION_DELETE_ID);
        await vi.waitFor(() => expect(modalConfirmSpy).toHaveBeenCalledWith(t('sessionInfo.deleteSession'),
            expect.stringContaining(t('sessionDirectoryRecovery.offlineDelete', { machine: 'tester.local' })), expect.objectContaining({ destructive: true })));
        expect(mutationRequests.filter(request => request.method === 'DELETE')).toEqual([]);
    });

    it('keeps an archived session when the delete confirmation is declined', async () => {
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: 'sess_archived_cancel', active: false, activeAt: 0, presence: 0, archivedAt: 42 })}
            serverId="server_a" selected={false} compact={false}
        />);
        modalConfirmSpy.mockResolvedValueOnce(false);
        await openRowMenu(screen, 'sess_archived_cancel');
        await pressRowMenuAction(screen, SESSION_ACTION_DELETE_ID);
        await vi.waitFor(() => expect(modalConfirmSpy).toHaveBeenCalled());
        expect(mutationRequests.filter(request => request.method === 'DELETE')).toEqual([]);
        expect(modalAlertSpy).not.toHaveBeenCalled();
    });

    it('stops directly through the shared Action policy without a local confirmation', async () => {
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem
            session={createSessionFixture({ id: 'sess_direct_stop', active: true })}
            serverId="server_a" serverName="Server A" showServerBadge={true}
            selected={false}
            compact={false}
        />);
        await openRowMenu(screen, 'sess_direct_stop');
        await pressRowMenuAction(screen, SESSION_ACTION_STOP_ID);
        await expectStopRequest('sess_direct_stop', 'explicit_stop');
        expect(modalConfirmSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).not.toHaveBeenCalled();
    });

    beforeEach(() => {
        previousState = storage.getState();
        network.resetRequests();
        network.setRpcResponder(async (request) => {
            if (request.method !== RPC_METHODS.STOP_SESSION) throw new Error(`Unexpected row RPC: ${request.method}`);
            mutationOrder.push('stop');
            return { status: 'stopped' };
        });
        mutationRequests.length = 0;
        metadataPatchRequests.length = 0;
        mutationOrder.length = 0;
        deleteReplies.length = 0;
        rejectFirstArchive = false;
        vi.spyOn(Modal, 'confirm').mockReset().mockResolvedValue(true);
        modalAlertSpy.mockClear();
        storage.setState({ sessions: {}, sessionListRowsByServerId: {}, machines: {}, machineListByServerId: {} });
    });
    afterEach(async () => {
        await standardCleanup();
        await account?.dispose();
        account = undefined;
        storage.setState(previousState, true);
        hideInactiveSessions = false;
    });

    it('draws the Archive swipe action only once the row is swiped, so it never shows through the resting title', async () => {
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(
            <SessionItem
                session={createSessionFixture({ id: 'sess_rest', active: false, metadata: null })}
                serverId="server_a"
                selected={false}
                compact={false}
            />,
        );
        const swipeable = screen.find((node) => String(node.type) === 'Swipeable');

        expect(await isSwipeActionPainted(swipeable.props.renderRightActions({ value: 0 }))).toBe(false);
        expect(await isSwipeActionPainted(swipeable.props.renderRightActions({ value: 0.2 }))).toBe(true);
    });

    it('archives active sessions from the swipe action using server scope when serverId is provided', async () => {
        rejectFirstArchive = true;
        modalAlertSpy.mockClear();

        const SessionItem = await importSessionItem();

        const session = createSessionFixture({
            id: 'sess_1',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        });

        const screen = await renderScreen(
            <SessionItem
                session={session}
                serverId="server_a"
                serverName="Server A"
                showServerBadge={true}
                selected={false}
                compact={false}
            />,
        );

        const swipeable = screen.find((node: any) => typeof node.props?.renderRightActions === 'function');
        const rightActions = swipeable.props.renderRightActions();
        const rightActionsScreen = await renderScreen(rightActions);
        await act(async () => {
            await pressTestInstanceAsync(
                rightActionsScreen.find((node: any) => node.type === 'Pressable'),
                'session swipe action',
            );
        });

        expect(modalConfirmSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).not.toHaveBeenCalled();

        await expectStopRequest('sess_1');
        await expectArchiveRequests('sess_1', 2);
        expect(mutationOrder).toEqual(['archive', 'stop', 'archive']);
    });

    it('archives inactive sessions using server scope when serverId is provided', async () => {
        modalAlertSpy.mockClear();
        modalConfirmSpy.mockClear();

        const SessionItem = await importSessionItem();

        const session = createSessionFixture({
            id: 'sess_2',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 0,
        });

        const screen = await renderScreen(
            <SessionItem
                session={session}
                serverId="server_b"
                serverName="Server B"
                showServerBadge={true}
                selected={false}
                compact={false}
            />,
        );

        const swipeable = screen.find((node: any) => typeof node.props?.renderRightActions === 'function');
        const rightActions = swipeable.props.renderRightActions();
        const rightActionsScreen = await renderScreen(rightActions);
        await act(async () => {
            await pressTestInstanceAsync(
                rightActionsScreen.find((node: any) => node.type === 'Pressable'),
                'session swipe action',
            );
        });

        expect(modalConfirmSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).not.toHaveBeenCalled();

        await expectArchiveRequests('sess_2');
        expect(mutationOrder).toEqual(['archive']);
        expect(network.requests.filter((request) => request.method === RPC_METHODS.STOP_SESSION)).toEqual([]);
    });

    it('stops and retries archiving when an inactive-looking session is still active server-side', async () => {
        rejectFirstArchive = true;
        modalAlertSpy.mockClear();
        modalConfirmSpy.mockClear();

        const SessionItem = await importSessionItem();

        const session = createSessionFixture({
            id: 'sess_stale_inactive',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 0,
        });

        const screen = await renderScreen(
            <SessionItem
                session={session}
                serverId="server_b"
                serverName="Server B"
                showServerBadge={true}
                selected={false}
                compact={false}
            />,
        );

        const swipeable = screen.find((node: any) => typeof node.props?.renderRightActions === 'function');
        const rightActions = swipeable.props.renderRightActions();
        const rightActionsScreen = await renderScreen(rightActions);
        await act(async () => {
            await pressTestInstanceAsync(
                rightActionsScreen.find((node: any) => node.type === 'Pressable'),
                'session swipe action',
            );
        });

        expect(modalConfirmSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).not.toHaveBeenCalled();
        await expectStopRequest('sess_stale_inactive');
        await expectArchiveRequests('sess_stale_inactive', 2);
        expect(mutationOrder).toEqual(['archive', 'stop', 'archive']);
    });

    it('archives active sessions from the swipe action when hidden inactive sessions are enabled', async () => {
        rejectFirstArchive = true;
        hideInactiveSessions = true;
        modalAlertSpy.mockClear();
        modalConfirmSpy.mockClear();

        const SessionItem = await importSessionItem();

        const session = createSessionFixture({
            id: 'sess_3',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        });

        const screen = await renderScreen(
            <SessionItem
                session={session}
                serverId="server_c"
                serverName="Server C"
                showServerBadge={true}
                selected={false}
                compact={false}
            />,
        );

        const swipeable = screen.find((node: any) => typeof node.props?.renderRightActions === 'function');
        const rightActions = swipeable.props.renderRightActions();
        const rightActionsScreen = await renderScreen(rightActions);
        await act(async () => {
            await pressTestInstanceAsync(
                rightActionsScreen.find((node: any) => node.type === 'Pressable'),
                'session swipe action',
            );
        });

        expect(modalConfirmSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).not.toHaveBeenCalled();

        await expectStopRequest('sess_3');
        await expectArchiveRequests('sess_3', 2);
        expect(mutationOrder).toEqual(['archive', 'stop', 'archive']);
    });

    it('offers an archive action for active sessions in the more menu and stops before archiving', async () => {
        rejectFirstArchive = true;
        hideInactiveSessions = false;
        modalAlertSpy.mockClear();
        modalConfirmSpy.mockClear();

        const SessionItem = await importSessionItem();

        const session = createSessionFixture({
            id: 'sess_active_archive',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        });

        const screen = await renderScreen(
            <SessionItem
                session={session}
                serverId="server_d"
                serverName="Server D"
                showServerBadge={true}
                selected={false}
                compact={false}
            />,
        );

        await openRowMenu(screen, 'sess_active_archive');
        await vi.waitFor(() => expect(screen.findHostByTestId(menuOptionTestId(SESSION_ACTION_STOP_ID))).toBeTruthy());
        await pressRowMenuAction(screen, SESSION_ACTION_ARCHIVE_ID);
        expect(modalConfirmSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).not.toHaveBeenCalled();

        await expectStopRequest('sess_active_archive');
        await expectArchiveRequests('sess_active_archive', 2);
        expect(mutationOrder).toEqual(['archive', 'stop', 'archive']);
    });

    it('archives pinned active sessions from the swipe action when hidden inactive sessions are enabled', async () => {
        rejectFirstArchive = true;
        hideInactiveSessions = true;
        modalAlertSpy.mockClear();
        modalConfirmSpy.mockClear();

        const SessionItem = await importSessionItem();

        const session = createSessionFixture({
            id: 'sess_4',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        });

        const screen = await renderScreen(
            <SessionItem
                session={session}
                serverId="server_d"
                serverName="Server D"
                showServerBadge={true}
                selected={false}
                compact={false}
                pinned={true}
            />,
        );

        const swipeable = screen.find((node: any) => typeof node.props?.renderRightActions === 'function');
        const rightActions = swipeable.props.renderRightActions();
        const rightActionsScreen = await renderScreen(rightActions);
        await act(async () => {
            await pressTestInstanceAsync(
                rightActionsScreen.find((node: any) => node.type === 'Pressable'),
                'session swipe action',
            );
        });

        expect(modalConfirmSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).not.toHaveBeenCalled();

        await expectStopRequest('sess_4');
        await expectArchiveRequests('sess_4', 2);
        expect(mutationOrder).toEqual(['archive', 'stop', 'archive']);
    });

    it('offers manual mark-unread in the context menu and uses server scope', async () => {
        const SessionItem = await importSessionItem();

        const session = createSessionFixture({
            id: 'sess_read',
            seq: 3,
            lastViewedSessionSeq: 3,
            latestTurnStatus: 'completed',
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 0,
        });

        const screen = await renderScreen(
            <SessionItem
                session={session}
                serverId="server_read"
                serverName="Server Read"
                showServerBadge={true}
                selected={false}
                compact={false}
            />,
        );

        await openRowMenu(screen, 'sess_read');
        await pressRowMenuAction(screen, SESSION_ACTION_MARK_UNREAD_ID);
        await vi.waitFor(() => expect(mutationRequests).toHaveLength(1));
        expect(mutationRequests).toEqual([{ url: `${account!.home.serverUrl}/v2/sessions/sess_read/read-state`, method: 'POST', token: `Bearer ${account!.credentials.token}`, body: { state: 'unread' } }]);
        expect(storage.getState().sessions.sess_read.lastViewedSessionSeq).toBe(0);
        expect(modalAlertSpy).not.toHaveBeenCalled();
    });

    it('does not offer read-state actions in the context menu from non-terminal raw seq', async () => {
        const SessionItem = await importSessionItem();

        const session = createSessionFixture({
            id: 'sess_raw_seq',
            seq: 5,
            lastViewedSessionSeq: 4,
            latestTurnStatus: 'in_progress',
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        });

        const screen = await renderScreen(
            <SessionItem
                session={session}
                serverId="server_raw"
                serverName="Server Raw"
                showServerBadge={true}
                selected={false}
                compact={false}
            />,
        );

        await openRowMenu(screen, 'sess_raw_seq');
        await vi.waitFor(() => expect(screen.findHostByTestId(menuOptionTestId(SESSION_ACTION_RENAME_ID))).toBeTruthy());
        expect(screen.findHostByTestId(menuOptionTestId(SESSION_ACTION_MARK_READ_ID))).toBeNull();
        expect(screen.findHostByTestId(menuOptionTestId(SESSION_ACTION_MARK_UNREAD_ID))).toBeNull();
    });

    it('routes the move-to-folder menu item and accessibility actions through the accessible move callbacks', async () => {
        const onMoveToFolder = vi.fn();
        const onMoveToWorkspaceRoot = vi.fn();
        const onMoveUp = vi.fn();
        const onMoveDown = vi.fn();
        const SessionItem = await importSessionItem();

        const session = createSessionFixture({
            id: 'sess_accessible_move',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 0,
        });

        const screen = await renderScreen(
            <SessionItem
                session={session}
                serverId="server_folder"
                serverName="Server Folder"
                showServerBadge={true}
                selected={false}
                compact={false}
                onMoveToFolder={onMoveToFolder}
                onMoveToWorkspaceRoot={onMoveToWorkspaceRoot}
                onMoveUp={onMoveUp}
                onMoveDown={onMoveDown}
            />,
        );

        await openRowMenu(screen, 'sess_accessible_move');
        await pressRowMenuAction(screen, SESSION_ACTION_MOVE_TO_FOLDER_ID);
        await vi.waitFor(() => expect(onMoveToFolder).toHaveBeenCalledTimes(1));

        const row = screen.findByProps({ testID: 'session-list-item-sess_accessible_move' });
        expect(row.props.accessibilityActions).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'moveUp' }),
            expect.objectContaining({ name: 'moveDown' }),
            expect.objectContaining({ name: 'moveToFolder' }),
            expect.objectContaining({ name: 'moveToWorkspaceRoot' }),
        ]));

        await act(async () => {
            row.props.onAccessibilityAction({ nativeEvent: { actionName: 'moveUp' } });
            row.props.onAccessibilityAction({ nativeEvent: { actionName: 'moveDown' } });
            row.props.onAccessibilityAction({ nativeEvent: { actionName: 'moveToFolder' } });
            row.props.onAccessibilityAction({ nativeEvent: { actionName: 'moveToWorkspaceRoot' } });
        });

        expect(onMoveUp).toHaveBeenCalledTimes(1);
        expect(onMoveDown).toHaveBeenCalledTimes(1);
        expect(onMoveToFolder).toHaveBeenCalledTimes(2);
        expect(onMoveToWorkspaceRoot).toHaveBeenCalledTimes(1);
    });

    it('hides manual read-state actions for archived sessions', async () => {
        const SessionItem = await importSessionItem();

        const session = createSessionFixture({
            id: 'sess_archived_read',
            seq: 3,
            lastViewedSessionSeq: 3,
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            archivedAt: 2,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 0,
        });

        const screen = await renderScreen(
            <SessionItem
                session={session}
                serverId="server_archived"
                serverName="Server Archived"
                showServerBadge={true}
                selected={false}
                compact={false}
            />,
        );

        await openRowMenu(screen, 'sess_archived_read');
        await vi.waitFor(() => expect(screen.findHostByTestId(menuOptionTestId(SESSION_ACTION_RENAME_ID))).toBeTruthy());
        expect(screen.findHostByTestId(menuOptionTestId(SESSION_ACTION_MARK_READ_ID))).toBeNull();
        expect(screen.findHostByTestId(menuOptionTestId(SESSION_ACTION_MARK_UNREAD_ID))).toBeNull();
    });
});
