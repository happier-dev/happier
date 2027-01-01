import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { createDeferred, createMachineFixture, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { EmbeddedTerminalPaneFrame } from '@/components/terminal/embedded/EmbeddedTerminalPaneFrame';
import type { EmbeddedTerminalRendererHandle } from '@/components/terminal/embedded/embeddedTerminalRendererHandle';
import { Modal } from '@/modal';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { t } from '@/text';
import { describeMachineLockedReason } from '@/utils/sessions/machineDisplayNames';

// Machine RPC and the terminal DOM renderer are external boundaries. The mounted
// header, Action front door, schemas, adapter and terminal controller stay real.
const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/components/terminal/xterm/XtermTerminalView.web', () => ({
    XtermTerminalView: React.forwardRef<EmbeddedTerminalRendererHandle, { onReady(cols: number, rows: number): void }>((props, ref) => {
        React.useImperativeHandle(ref, () => ({ write: () => {}, clear: () => {}, hasSelection: () => false, getSelectionText: () => '' }), []);
        React.useEffect(() => { props.onReady(80, 24); }, []);
        return React.createElement('xterm-boundary');
    }),
}));

const { MachinePageHeader } = await import('./MachinePageHeader');
const { describeOpenTerminals, MachineTerminalsSummaryRow } = await import('./MachineTerminalsSummaryRow');
const { MachinePagePresenceProvider } = await import('./machinePagePresence');
await import('@/sync/ops/actions/defaultActionExecutor');
afterEach(() => standardCleanup());

it.each([
    { role: 'manage', accessClass: 'full', refusal: null },
    { role: 'use', accessClass: 'full', refusal: null },
    { role: 'use', accessClass: 'full', refusal: 'machine_manage_required' },
    { role: 'manage', accessClass: 'full', refusal: 'terminal_unavailable' },
    { role: 'manage', accessClass: 'full', refusal: 'terminal_forbidden' },
    { role: 'use', accessClass: 'restricted', refusal: null },
] as const)('settles a $accessClass $role Shell through the real header and Action ($refusal)', async ({ role, accessClass, refusal }) => {
    let machine = createMachineFixture({ id: 'shared-shell', isShared: true, accessClass, active: true, activeAt: Date.now(),
        metadata: { ...createMachineFixture().metadata!, homeDir: '/custodian/private' },
        access: { role, resourceMode: 'plain', accessState: 'ready', custodian: { accountId: 'alice', displayName: 'Alice' } } });
    const serverUrl = `https://shared-shell-${role}.test`;
    const serverIdentityId = `srv_shared_shell_${role}`;
    let cwd = '/members/bob';
    let pendingAvailability: Promise<unknown> | null = null;
    const availabilityReads: Array<{ input: unknown }> = [];
    const authenticatedAccounts: Array<string | null> = [];
    const openedShells: unknown[] = [];
    const failure = refusal ? { ok: false as const, errorCode: refusal, error: refusal } : null;
    const listBoundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId: 'bob',
        custodian: { accountId: 'alice', displayName: 'Alice' }, sharedMachineRole: role, machineId: machine.id,
        actionId: 'machines.terminal.list', tokenEpoch: 0, requesterInvocation: 'credentials', execute: input => {
            availabilityReads.push({ input });
            if (refusal === 'machine_manage_required') return { ok: true, terminals: [], machineShell: failure };
            return failure ?? pendingAvailability
                ?? { ok: true, terminals: [], machineShell: { ok: true, cwd, ...(role === 'use' ? { preparation: 'member_not_prepared' } : {}) } };
        }, failure: () => refusal === 'machine_manage_required' ? null : failure });
    const openBoundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId: 'bob',
        custodian: { accountId: 'alice', displayName: 'Alice' }, sharedMachineRole: role, machineId: machine.id,
        actionId: 'machines.terminal.open', tokenEpoch: 0, requesterInvocation: 'credentials', execute: input => {
            openedShells.push(input);
            return { ok: false, errorCode: 'terminal_forbidden', error: 'foreign_terminal' };
        } });
    machine = createHydratedPlainMachineFixture({ id: machine.id, accountId: 'alice', machine: {
        ...machine, installationId: listBoundary.machine.installationId,
        installationMlDsa65PublicKey: listBoundary.machine.installationMlDsa65PublicKey,
    } });
    const row = () => createPlainSharedMachineRowFixture({ id: machine.id, custodianAccountId: 'alice', role, machine });
    const home = await serveActionHomes({ homes: [{ key: 'member', serverUrl, serverIdentityId, accountId: 'bob', currentAccount: true,
        settings: { featureToggles: { 'terminal.embeddedPty': true },
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.terminal.open': ['ui'] } } } }],
        route: async request => {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({ features: {
                    terminal: { embeddedPty: { enabled: true }, transport: { byteStream: { enabled: true } } },
                } }));
            }
            if (request.path === '/v1/machines') return Response.json([row()]);
            if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(request.body, () => row());
            if (request.path === `/v1/machines/${machine.id}`) return Response.json({ machine: row() });
            if (request.path.startsWith('/v1/actions/')) authenticatedAccounts.push(request.accountId);
            const init = { method: request.method, headers: request.headers, body: JSON.stringify(request.body), signal: request.signal };
            return await listBoundary.handle(request.url, init) ?? await openBoundary.handle(request.url, init) ?? undefined;
        } });
    const serverId = home.homes.member!.id;
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    await getServerFeaturesSnapshot({ serverId, force: true });
    await publishMachineInventoryForTest({ serverId, accountId: 'bob' }, [machine]);
    rpc.mockReset();
    rpc.mockResolvedValue({ ok: false, errorCode: 'terminal_forbidden', error: 'foreign_terminal' });
    const listReads = () => availabilityReads;
    const body = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active={presented}>
        <MachinePagePresenceProvider serverId={serverId} machineId={machine.id}>
            <MachinePageHeader target={{ machineId: machine.id, requestedServerId: serverId, serverId, activeServerId: serverId,
                machine, machineName: 'Shared box', machineSentenceName: 'Shared box', isServerSwitching: false,
                isHydratingMachine: false, switchReady: true }} managedIdentity={null} renaming={false} onRename={() => {}} />
        </MachinePagePresenceProvider>
    </PluginSurfaceFocusEligibilityProvider>;
    const screen = await renderScreen(body(false));
    try {
        await flushHookEffects();
        expect(listReads()).toHaveLength(0);
        await screen.update(body(true));
        if (accessClass === 'restricted') {
            await flushHookEffects();
            expect(screen.findByTestId('machine-detail-presence')).not.toBeNull();
            expect(authenticatedAccounts).toHaveLength(0);
            expect(listReads()).toHaveLength(0);
            expect(screen.findByTestId('machine-detail-open-terminal')).toBeNull();
            expect(screen.findByTestId('machine-detail-shell-unavailable')).toBeNull();
            return;
        }
        if (refusal === 'machine_manage_required') {
            await vi.waitFor(() => expect(listReads()).toHaveLength(1));
            await flushHookEffects();
            expect(screen.findByTestId('machine-detail-open-terminal')).toBeNull();
            expect(screen.findByTestId('machine-detail-shell-unavailable')).toBeNull();
            return;
        }
        if (refusal) {
            await vi.waitFor(() => expect(screen.findByTestId('machine-detail-shell-unavailable')).not.toBeNull());
            expect(screen.findByTestId('machine-detail-open-terminal')).toBeNull();
            const line = screen.findByType(SurfaceFreshnessLine);
            const reason = refusal === 'terminal_forbidden' ? 'machines.terminals.denied' : 'machines.terminals.unavailable';
            expect(line.props.reason).toBe(t(reason));
            await act(async () => line.props.action.onPress());
            expect(vi.mocked(Modal.alert).mock.calls.at(-1)).toEqual([
                t('approvals.technicalDetails'), `${t('common.error')}: ${refusal}`,
            ]);
            expect(listReads()).toHaveLength(1);
            expect(openedShells).toHaveLength(0);
            return;
        }
        await vi.waitFor(() => expect(screen.findByTestId('machine-detail-open-terminal')).not.toBeNull());
        expect(listReads()).toHaveLength(1);
        expect(listReads()[0]).toMatchObject({ input: { serverId, machineId: machine.id, machineShell: true } });
        expect(authenticatedAccounts.length).toBeGreaterThan(0);
        expect(authenticatedAccounts.every(accountId => accountId === 'bob')).toBe(true);
        for (let sample = 1; sample <= 3; sample++) {
            machine = { ...machine, daemonStateVersion: sample + 1 };
            await act(async () => storage.getState().applyMachines([machine], false, { sourceServerId: serverId }));
            await screen.update(body(true));
        }
        const changedPolicy = createDeferred<unknown>();
        pendingAvailability = changedPolicy.promise;
        machine = { ...machine, metadata: { ...machine.metadata!, agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' } } };
        await act(async () => storage.getState().applyMachines([machine], false, { sourceServerId: serverId }));
        await screen.update(body(true));
        await vi.waitFor(() => expect(listReads()).toHaveLength(2));
        expect(screen.findByTestId('machine-detail-open-terminal')).toBeNull();
        cwd = '/members/bob/new-policy';
        await act(async () => changedPolicy.resolve({ ok: true, terminals: [], machineShell: { ok: true, cwd } }));
        pendingAvailability = null;
        await vi.waitFor(() => expect(screen.findByTestId('machine-detail-open-terminal')).not.toBeNull());
        await screen.update(body(false));
        await flushHookEffects();
        expect(listReads()).toHaveLength(2);
        await screen.update(body(true));
        await vi.waitFor(() => expect(listReads()).toHaveLength(3));
        await vi.waitFor(() => expect(screen.findByTestId('machine-detail-open-terminal')).not.toBeNull());
        await act(async () => screen.findByTestId('machine-detail-open-terminal')!.props.onPress());
        const config = vi.mocked(Modal.show).mock.calls.at(-1)![0] as {
            component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        const Card = config.component;
        const sheet = await renderScreen(<Card {...config.props} />);
        try {
            await vi.waitFor(() => expect(openedShells).toHaveLength(1));
            expect(openedShells[0]).toMatchObject({ serverId, machineId: machine.id, cwd: '/members/bob/new-policy' });
            await vi.waitFor(() => expect(sheet.findByType(EmbeddedTerminalPaneFrame).props.controller)
                .toMatchObject({ status: 'error', terminalId: null, error: 'terminal_forbidden' }));
            expect(openedShells).toHaveLength(1);
        } finally { await sheet.unmount(); }
    } finally { await screen.unmount(); await home.dispose(); }
});

it.each(['recipient_encryption_incompatible', 'recipient_access_refused', 'recipient_key_pending', 'content_unpublished',
    'daemon_upgrade_required', 'machine_owner_share_required'] as const)(
    "says why somebody else's computer is locked instead of asking it for a terminal: %s", async reason => {
        const machineId = 'locked-shared';
        const serverUrl = `https://locked-${reason.replaceAll('_', '-')}.test`;
        const serverIdentityId = `srv_locked_${reason}`;
        const failure = { ok: false as const, errorCode: 'external_action_unauthorized', error: 'external_action_unauthorized' };
        const list = vi.fn(() => failure);
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId: 'bob',
            custodian: { accountId: 'alice', displayName: 'Alice' }, sharedMachineRole: 'use', machineId,
            actionId: 'machines.terminal.list', tokenEpoch: 0, requesterInvocation: 'credentials', execute: list, failure: () => failure });
        const readable = createHydratedPlainMachineFixture({ id: machineId, accountId: 'alice', machine: {
            isShared: true, activeAt: Date.now(), installationId: boundary.machine.installationId,
            installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
            access: { role: 'use', resourceMode: 'plain', accessState: 'ready', custodian: { accountId: 'alice', displayName: 'Alice' } },
        } });
        const machine = { ...readable, metadata: null, daemonState: null, availability: { kind: 'locked' as const, reason } };
        const home = await serveActionHomes({ homes: [{ key: 'member', serverUrl, serverIdentityId, accountId: 'bob', currentAccount: true }],
            route: async request => await boundary.handle(request.url, { method: request.method, headers: request.headers,
                body: request.body === undefined ? undefined : JSON.stringify(request.body), signal: request.signal }) ?? undefined });
        const serverId = home.homes.member!.id;
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        await publishMachineInventoryForTest({ serverId, accountId: 'bob' }, [machine]);
        const screen = await renderScreen(<MachinePagePresenceProvider serverId={serverId} machineId={machineId}>
            <MachinePageHeader target={{ machineId, requestedServerId: serverId, serverId, activeServerId: serverId, machine,
                machineName: 'Locked machine', machineSentenceName: 'this machine', isServerSwitching: false,
                isHydratingMachine: false, switchReady: true }} managedIdentity={null} renaming={false} onRename={() => {}} />
        </MachinePagePresenceProvider>);
        try {
            await flushHookEffects();
            await flushHookEffects();
            expect(list).not.toHaveBeenCalled();
            expect(screen.findByTestId('machine-detail-shell-unavailable')).toBeNull();
            expect(screen.getTextContent()).not.toContain(t('machineDetailPage.description'));
            const start = screen.findByTestId('machine-detail-start-session');
            expect(start?.props.accessibilityState?.disabled).toBe(true);
        } finally { await screen.unmount(); await home.dispose(); }
    });

it('says how many terminals are open only while the list is this reader\'s own current answer', async () => {
    const machineId = 'terminals-row';
    const serverUrl = 'https://terminals-row.test';
    const serverIdentityId = 'srv_terminals_row';
    const terminal = { terminalId: 't1', terminalKey: 'k1', cwd: '/home/bob/storefront', ended: false, exit: null };
    let next: Promise<unknown> | null = null;
    const list = vi.fn((): unknown => next ?? { ok: true, terminals: [terminal], machineShell: { ok: true, cwd: '/home/bob' } });
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId: 'bob',
        machineId, actionId: 'machines.terminal.list', tokenEpoch: 0, requesterInvocation: 'credentials', execute: list, failure: () => null });
    const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: 'bob', machine: {
        activeAt: Date.now(), access: boundary.machine.access, installationId: boundary.machine.installationId,
        installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
    } });
    const home = await serveActionHomes({ homes: [{ key: 'owner', serverUrl, serverIdentityId,
        accountId: 'bob', currentAccount: true }], route: async request => await boundary.handle(request.url, {
        method: request.method, headers: request.headers,
        body: request.body === undefined ? undefined : JSON.stringify(request.body), signal: request.signal,
    }) ?? undefined });
    const serverId = home.homes.owner!.id;
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    await publishMachineInventoryForTest({ serverId, accountId: 'bob' }, [machine]);
    const row = (online: boolean) => <MachineTerminalsSummaryRow serverId={serverId} machineId={machineId} accountId="bob" online={online}
        title="Terminals" icon="terminal" onPress={() => {}} />;
    const screen = await renderScreen(row(true));
    try {
        const says = describeOpenTerminals([terminal]);
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.getTextContent()).toContain(says); });
        await screen.update(row(false));
        expect(screen.getTextContent()).not.toContain('storefront');
        const pending = createDeferred<unknown>();
        next = pending.promise;
        await screen.update(row(true));
        await flushHookEffects();
        expect(screen.getTextContent()).not.toContain('storefront');
        await act(async () => pending.resolve({ ok: true, terminals: [terminal], machineShell: { ok: true, cwd: '/home/bob' } }));
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.getTextContent()).toContain(says); });
    } finally { await screen.unmount(); await home.dispose(); }
});

it.each([
    { ok: false, errorCode: 'terminal_cwd_denied', error: 'requester_root_unavailable' },
    undefined,
    { ok: true, cwd: '/home/box' },
])('offers Shell only for an admitted requester root: %j', async machineShell => {
    const machineId = 'unavailable-shell';
    const serverUrl = `https://unavailable-shell-${machineShell?.ok ? 'late' : machineShell ? 'denied' : 'old'}.test`;
    const serverIdentityId = machineShell?.ok ? 'srv_shell_late' : machineShell ? 'srv_shell_denied' : 'srv_shell_old';
    // Its first answer comes while the Machine's own terminals are still starting.
    const list = vi.fn((): Record<string, unknown> => ({ ok: true, terminals: [], ...(machineShell ? { machineShell } : {}) }));
    if (machineShell?.ok) list.mockReturnValueOnce({ ok: false, errorCode: 'RPC_METHOD_NOT_AVAILABLE', error: 'RPC_METHOD_NOT_AVAILABLE' });
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId: 'bob',
        machineId, actionId: 'machines.terminal.list', tokenEpoch: 0, requesterInvocation: 'credentials', execute: list,
        failure: result => (result as { ok?: unknown }).ok === false ? result as { errorCode: string; error: string } : null });
    const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: 'bob', machine: {
        activeAt: Date.now(), access: boundary.machine.access, installationId: boundary.machine.installationId,
        installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
    } });
    const home = await serveActionHomes({ homes: [{ key: 'owner', serverUrl, serverIdentityId,
        accountId: 'bob', currentAccount: true }], route: async request => await boundary.handle(request.url, {
        method: request.method, headers: request.headers,
        body: request.body === undefined ? undefined : JSON.stringify(request.body), signal: request.signal,
    }) ?? undefined });
    const serverId = home.homes.owner!.id;
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    await publishMachineInventoryForTest({ serverId, accountId: 'bob' }, [machine]);
    rpc.mockReset();
    const screen = await renderScreen(<MachinePagePresenceProvider serverId={serverId} machineId={machine.id}>
        <MachinePageHeader target={{ machineId: machine.id, requestedServerId: serverId,
            serverId, activeServerId: serverId, machine, machineName: 'Box', machineSentenceName: 'Box', isServerSwitching: false,
            isHydratingMachine: false, switchReady: true }} managedIdentity={null} renaming={false} onRename={() => {}} />
    </MachinePagePresenceProvider>);
    try {
        await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1));
        expect(list.mock.calls[0]).toEqual([expect.objectContaining({ serverId, machineId, machineShell: true }), expect.anything()]);
        await flushHookEffects();
        expect(screen.findByTestId('machine-detail-open-terminal')).toBeNull();
        if (machineShell?.ok) {
            expect(screen.findByTestId('machine-detail-shell-unavailable')).toBeNull();
            await vi.waitFor(() => expect(screen.findByTestId('machine-detail-open-terminal')).not.toBeNull());
            expect(list).toHaveBeenCalledTimes(2);
            return;
        }
        expect(rpc).not.toHaveBeenCalled();
        if (machineShell) {
            expect(screen.findByType(SurfaceFreshnessLine).props.reason).toBe(t('terminalEmbedded.errors.cwdDenied'));
            await act(async () => screen.findByType(SurfaceFreshnessLine).props.action.onPress());
            expect(vi.mocked(Modal.alert).mock.calls.at(-1)).toEqual([
                t('approvals.technicalDetails'), `${t('common.error')}: ${machineShell.errorCode}`,
            ]);
        }
    } finally { await screen.unmount(); await home.dispose(); }
});
