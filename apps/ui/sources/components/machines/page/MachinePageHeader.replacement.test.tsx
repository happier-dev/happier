import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { getStorage } from '@/sync/domains/state/storageStore';
import { linkMachineActivity, readMachineActivity } from '@/sync/domains/machines/machineActivity';
import { t } from '@/text';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';

// Modal presentation is the platform boundary; its picker and Action confirmation stay real.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    renderCustomModals: true, confirmResult: true,
}).module);
const { Modal, ModalProvider } = await import('@/modal');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { MachinePageHeader } = await import('./MachinePageHeader');
const { MachinePagePresenceProvider } = await import('./machinePagePresence');
const { MachineWorkingCountsProvider } = await import('../work/machineWorkingCounts');

function HeaderWithWorkingCounts(props: React.ComponentProps<typeof MachinePageHeader>) {
    return <MachineWorkingCountsProvider>
        <MachinePagePresenceProvider serverId={props.target.serverId} machineId={props.target.machineId}>
            <MachinePageHeader {...props} />
        </MachinePagePresenceProvider>
    </MachineWorkingCountsProvider>;
}
const { MachineDetailsSection } = await import('../details/MachineDetailsSection');
const { MachineWindowsLaunchSection } = await import('../windows/MachineWindowsLaunchSection');

afterEach(() => {
    standardCleanup();
    Modal.hideAll();
});

it.each([
    { refusal: 'revoked', reasonKey: 'machineDetailPage.startUnavailable.removed' },
    { refusal: 'replaced', reasonKey: 'machineDetailPage.startUnavailable.replaced' },
    { refusal: 'roleInactive', reasonKey: 'machineDetailPage.startUnavailable.sessionsOff' },
] as const)('keeps the canonical $refusal reason at first render and after retained updates', async ({ refusal, reasonKey }) => {
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://machine-readiness.test',
        accountId: 'owner', currentAccount: true }], route: () => undefined });
    const serverId = homes.homes.a!.id;
    const store = getStorage();
    const previous = store.getState();
    const machine = createMachineFixture({ id: 'source', active: true, activeAt: Date.now(), isShared: false });
    const refused = createMachineFixture({ ...machine,
        ...(refusal === 'revoked' ? { revokedAt: 1 } : refusal === 'replaced' ? { replacedByMachineId: 'replacement' }
            : { metadata: { ...machine.metadata!, rolesV1: { active: ['broker'] } } }),
    });
    const publish = (current: typeof machine) => store.getState().applyMachines([current], true, { sourceServerId: serverId,
        activityUpdates: [{ id: current.id, active: true, activeAt: Date.now() }] });
    // The page is handed the admitted record, which carries the live presence the Home answered (a raw fixture has none).
    const content = (current: typeof machine) => <ModalProvider><HeaderWithWorkingCounts target={{ machineId: current.id,
        requestedServerId: serverId, serverId, activeServerId: serverId, machine: store.getState().machines[current.id] ?? current, machineName: 'Source',
        machineSentenceName: 'Source', isServerSwitching: false, isHydratingMachine: false, switchReady: true }}
        // Off the Overview, Start session is the quiet control that carries its reason (offline it leaves the header).
        managedIdentity={null} renaming={false} onRename={() => {}} tab="processes" /></ModalProvider>;
    publish(refused);
    const screen = await renderScreen(content(refused));
    const assertReason = (expected: string) => {
        const start = screen.findByTestId('machine-detail-start-session');
        expect(start?.props.accessibilityState?.disabled).toBe(true);
        expect(start?.props.accessibilityHint).toBe(expected);
    };
    try {
        assertReason(t(reasonKey, { machine: 'Source' }));
        // Clearing and republishing the refusal exercises a header that stays mounted while its row changes.
        await act(async () => { publish(machine); await screen.update(content(machine)); });
        expect(screen.findByTestId('machine-detail-start-session')?.props.accessibilityHint).toBeUndefined();
        await act(async () => { publish(refused); await screen.update(content(refused)); });
        assertReason(t(reasonKey, { machine: 'Source' }));
        expect(screen.findByTestId('machine-detail-edit-roles') !== null).toBe(refusal === 'roleInactive');
    } finally {
        await screen.unmount();
        await homes.dispose();
        store.setState(previous);
    }
});

it.each([
    { wake: { kind: 'available' }, disabled: false, hintKey: null },
    { wake: { kind: 'unavailable', reason: 'controller_unavailable' }, disabled: true, hintKey: 'managedMachines.controller.requiredUnnamed' },
] as const)('decides Start session on an asleep created Machine as the composer does: $wake.kind', async ({ wake, disabled, hintKey }) => {
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://machine-wake-start.test',
        accountId: 'owner', currentAccount: true }], route: () => undefined });
    const serverId = homes.homes.a!.id;
    const store = getStorage();
    const previous = store.getState();
    // Asleep: no live presence; the Home says whether a new Session can wake it (one owner for picker and page).
    const machine = createMachineFixture({ id: 'asleep', active: false, activeAt: 1_000, isShared: false,
        managedInputRuntime: { nativeReady: false, wakeState: 'asleep', state: 'asleep', newSessionWake: wake } });
    store.getState().applyMachines([machine], true, { sourceServerId: serverId,
        activityUpdates: [{ id: machine.id, active: false, activeAt: machine.activeAt }] });
    const screen = await renderScreen(<ModalProvider><HeaderWithWorkingCounts target={{ machineId: machine.id,
        requestedServerId: serverId, serverId, activeServerId: serverId, machine, machineName: 'Lima',
        machineSentenceName: 'Lima', isServerSwitching: false, isHydratingMachine: false, switchReady: true }}
        managedIdentity={null} renaming={false} onRename={() => {}} /></ModalProvider>);
    try {
        const start = screen.findByTestId('machine-detail-start-session');
        expect(start?.props.accessibilityState?.disabled).toBe(disabled);
        expect(start?.props.accessibilityHint).toBe(hintKey ? t(hintKey) : undefined);
    } finally {
        await screen.unmount();
        await homes.dispose();
        store.setState(previous);
    }
});

it('keeps unobserved presence unknown, then follows offline and ready activity answers', async () => {
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://machine-presence-answer.test',
        accountId: 'owner', currentAccount: true }], route: () => undefined });
    const serverId = homes.homes.a!.id;
    const store = getStorage();
    const previous = store.getState();
    const machine = createMachineFixture({ id: 'unobserved', active: false, activeAt: 1_000, isShared: false });
    // A retained row has not received a live presence answer; applyMachines would itself answer it.
    linkMachineActivity(machine, machine);
    store.setState({ machines: { [machine.id]: machine },
        machineListByServerId: { ...previous.machineListByServerId, [serverId]: [machine] },
        machineRecordsByServerId: { ...previous.machineRecordsByServerId, [serverId]: { [machine.id]: machine } },
        machineListStatusByServerId: { ...previous.machineListStatusByServerId, [serverId]: 'idle' } });
    const screen = await renderScreen(<ModalProvider><HeaderWithWorkingCounts target={{ machineId: machine.id,
        requestedServerId: serverId, serverId, activeServerId: serverId, machine, machineName: 'Source',
        machineSentenceName: 'Source', isServerSwitching: false, isHydratingMachine: false, switchReady: true }}
        managedIdentity={null} renaming={false} onRename={() => {}} /></ModalProvider>);
    try {
        expect(screen.findByTestId('machine-detail-start-session')?.props.accessibilityState?.disabled).toBe(true);
        expect(screen.findByTestId('machine-detail-start-session')?.props.accessibilityHint).toBeUndefined();
        await act(async () => store.getState().applyMachineActivityUpdates([
            { id: machine.id, active: false, activeAt: 2_000 },
        ], { sourceServerId: serverId }));
        // Offline, the header drops Start session (lab b6): the sentence says its sessions wait until it is back.
        expect(screen.findByTestId('machine-detail-start-session')).toBeNull();
        await act(async () => store.getState().applyMachineActivityUpdates([
            { id: machine.id, active: true, activeAt: Date.now() },
        ], { sourceServerId: serverId }));
        expect(screen.findByTestId('machine-detail-start-session')?.props.accessibilityState?.disabled).toBe(false);
        expect(screen.findByTestId('machine-detail-start-session')?.props.accessibilityHint).toBeUndefined();
        expect(machine.active).toBe(false);
        expect(readMachineActivity(machine).active).toBe(true);
    } finally {
        await screen.unmount();
        await homes.dispose();
        store.setState(previous);
    }
});

it.each(['use', 'manage', 'owner', 'unknown'] as const)('shows Manage controls by role and reserves Remove for the owner: %s', async role => {
    const allowed = role === 'manage' || role === 'owner';
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://machine-access.test',
        accountId: role === 'owner' ? 'owner' : 'viewer', currentAccount: true }], route: () => undefined });
    const serverId = homes.homes.a!.id;
    const store = getStorage();
    const previous = store.getState();
    const shared = createPlainSharedMachineRowFixture({ id: 'source', custodianAccountId: 'owner',
        role: role === 'use' ? 'use' : 'manage' });
    const metadata = { host: 'test', platform: 'win32', happyCliVersion: 'test', happyHomeDir: 'C:\\happier', homeDir: 'C:\\Users\\test' };
    // The owner holds the published Manage access its Home row carries.
    const machine = role === 'owner'
        ? createHydratedPlainMachineFixture({ id: 'source', accountId: 'owner', machine: { isShared: false, metadata } })
        : createMachineFixture({ id: 'source', isShared: true, access: role === 'unknown' ? undefined : shared.access, metadata });
    store.getState().applyMachines([machine, createMachineFixture({ id: 'candidate', isShared: false })], true, { sourceServerId: serverId });
    const target = { machineId: machine.id, requestedServerId: serverId, serverId, activeServerId: serverId, machine,
        machineName: 'Source', machineSentenceName: 'Source', isServerSwitching: false, isHydratingMachine: false, switchReady: true };
    const content = (current: typeof machine) => <ModalProvider>
        <HeaderWithWorkingCounts target={{ ...target, machine: current }} managedIdentity={null} renaming={false} onRename={() => {}} />
        <MachineDetailsSection machine={current} serverId={serverId} />
        <MachineWindowsLaunchSection machine={current} serverId={serverId} windowsTerminalAvailable />
    </ModalProvider>;
    const screen = await renderScreen(content(machine));
    try {
        const menu = screen.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'machine-detail-menu');
        const ids = menu?.props.items.map((item: { id: string }) => item.id) ?? [];
        for (const id of ['rename', 'environment-apply', 'replace']) expect.soft(ids.includes(id), id).toBe(allowed);
        expect.soft(screen.findAllByTestId('machine-detail-remove').length > 0).toBe(role === 'owner');
        expect.soft(screen.findAllByType(ItemGroup).some(group => group.props.title === t('machine.windows.title'))).toBe(allowed);
        // Late replacement and access publications update the retained header; no remount or presence change is needed.
        await screen.update(content({ ...machine, replacedByMachineId: 'candidate' }));
        const replacedMenu = screen.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'machine-detail-menu');
        expect.soft(replacedMenu?.props.items.some((item: { id: string }) => item.id === 'undo-replacement') ?? false).toBe(allowed);
        await screen.update(content({ ...machine, access: { ...shared.access!, role: allowed ? 'use' : 'manage' } }));
        const updatedMenu = screen.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'machine-detail-menu');
        expect(updatedMenu?.props.items.some((item: { id: string }) => item.id === 'rename') ?? false).toBe(!allowed);
    } finally {
        await screen.unmount();
        await homes.dispose();
        store.setState(previous);
    }
});

it('offers replacement only with an owned candidate and omits shared candidates from the picker', async () => {
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://replacement-custody.test',
        accountId: 'owner', currentAccount: true }], route: () => undefined });
    const serverId = homes.homes.a!.id;
    const store = getStorage();
    const previous = store.getState();
    const machine = createHydratedPlainMachineFixture({ id: 'old', accountId: 'owner', machine: { isShared: false } });
    const shared = createMachineFixture({ id: 'shared-candidate', isShared: true });
    const owned = createHydratedPlainMachineFixture({ id: 'owned-candidate', accountId: 'owner', machine: { isShared: false } });
    store.getState().applyMachines([machine, shared], true, { sourceServerId: serverId });
    const target = { machineId: machine.id, requestedServerId: serverId, serverId, activeServerId: serverId, machine,
        machineName: 'Old', machineSentenceName: 'Old', isServerSwitching: false, isHydratingMachine: false, switchReady: true };
    const screen = await renderScreen(<ModalProvider>
        <HeaderWithWorkingCounts target={target} managedIdentity={null} renaming={false} onRename={() => {}} />
    </ModalProvider>);
    try {
        const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'machine-detail-menu')!;
        expect.soft(menu().props.items.some((item: { id: string }) => item.id === 'replace')).toBe(false);
        await act(async () => store.getState().applyMachines([machine, shared, owned], true, { sourceServerId: serverId }));
        await act(async () => menu().props.onSelect('replace'));
        expect(screen.findByTestId('machine-replacement-picker-candidate:owned-candidate')).not.toBeNull();
        expect(Boolean(screen.findByTestId('machine-replacement-picker-candidate:shared-candidate'))).toBe(false);
    } finally {
        await screen.unmount();
        await homes.dispose();
        store.setState(previous);
    }
});

it('projects only the changed presence row in an open 400-Machine replacement picker', async () => {
    const activeAt = Date.now();
    const rows = new Map(Array.from({ length: 400 }, (_, index) => {
        const id = `picker-${index}`;
        const machine = createMachineFixture({ id, active: true, activeAt, presenceProtocolVersion: 1, isShared: false });
        return [id, createPlainMachineRowFixture({ id, accountId: 'owner', machine })] as const;
    }));
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://replacement-count.test',
        accountId: 'owner', currentAccount: true }],
        route: request => request.path === '/v1/machines' ? Response.json([...rows.values()])
            : request.path === '/v1/machines/read-batch'
                ? createMachineReadBatchResponseFixture(request.body, id => rows.get(id) ?? null)
                : undefined });
    const serverId = homes.homes.a!.id;
    const store = getStorage();
    const previous = store.getState();
    // Both bootstrap and exact reads see the same Home inventory before measuring a single presence arrival.
    const { sync } = await import('@/sync/sync');
    await sync.refreshMachinesThrottled();
    const machine = store.getState().machineRecordsByServerId[serverId]!['picker-0']!;
    const target = { machineId: machine.id, requestedServerId: serverId, serverId, activeServerId: serverId, machine,
        machineName: 'Source', machineSentenceName: 'Source', isServerSwitching: false, isHydratingMachine: false, switchReady: true };
    const screen = await renderScreen(<ModalProvider>
        <HeaderWithWorkingCounts target={target} managedIdentity={null} renaming={false} onRename={() => {}} />
    </ModalProvider>);
    const reachability = await import('@/sync/domains/machines/reachability/machineReachability');
    const resolve = vi.spyOn(reachability, 'resolveMachineReachability');
    try {
        const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'machine-detail-menu')!;
        await act(async () => menu.props.onSelect('replace'));
        const picker = await import('@/components/machines/MachineReplacementPickerModal');
        const opened = () => screen.findAllByType(picker.MachineReplacementPickerModal);
        await vi.waitFor(() => expect(opened()).toHaveLength(1));
        const read = (): readonly import('@/components/machines/MachineReplacementPickerModal').MachineReplacementPickerCandidate[] => opened()[0]!.props.candidates;
        const before = read();
        expect(before).toHaveLength(399);
        expect(before.find(row => row.id === 'picker-399')).toMatchObject({ online: true });
        resolve.mockClear();
        await act(async () => store.getState().applyMachineActivityUpdates([
            { id: 'picker-399', active: false, activeAt },
        ], { sourceServerId: serverId }));
        const after = read();
        expect({ visits: resolve.mock.calls.filter(([, row]) => row?.id.startsWith('picker-') && row.id !== machine.id).length,
            changes: after.filter((row, index) => row !== before[index]).length }).toEqual({ visits: 1, changes: 1 });
        expect(after.find(row => row.id === 'picker-399')).toMatchObject({ online: false });
    } finally { resolve.mockRestore(); await screen.unmount(); await homes.dispose(); store.setState(previous); }
});

it('asks the person to connect the computer again when Undo is refused after an encryption change', async () => {
    const machineId = 'replaced-source';
    const path = `/v1/machines/${machineId}/replacement`;
    const homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://replacement-undo.test', accountId: 'owner', currentAccount: true }],
        route: request => request.path === path && request.method === 'DELETE'
            ? Response.json({ error: 'machine_storage_mode_mismatch' }, { status: 409 }) : undefined,
    });
    const serverId = homes.homes.a!.id;
    const store = getStorage();
    const previous = store.getState();
    const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: 'owner',
        machine: { isShared: false, replacedByMachineId: 'replacement-target' } });
    store.getState().applyMachines([machine], true, { sourceServerId: serverId });
    const screen = await renderScreen(<ModalProvider>
        <HeaderWithWorkingCounts target={{ machineId, requestedServerId: serverId, serverId, activeServerId: serverId,
            machine, machineName: 'Source', machineSentenceName: 'Source', isServerSwitching: false,
            isHydratingMachine: false, switchReady: true }} managedIdentity={null} renaming={false} onRename={() => {}} />
    </ModalProvider>);
    try {
        const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'machine-detail-menu')!;
        await act(async () => menu.props.onSelect('undo-replacement'));
        await vi.waitFor(() => expect(homes.requests.find(request => request.path === path)?.method).toBe('DELETE'));
        await vi.waitFor(() => expect(Modal.alertAsync).toHaveBeenCalledWith(t('common.error'),
            'You need to connect this computer again.'));
    } finally {
        await screen.unmount();
        await homes.dispose();
        store.setState(previous);
    }
});

it.each([false, true])('replaces a Machine using its current active fact after a retained %s snapshot changes', async initialActive => {
    const nextActive = !initialActive;
    const machineId = 'replacement-source';
    const replacementId = 'replacement-target';
    const path = `/v1/machines/${machineId}/replacement`;
    const homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://replacement-presence.test', accountId: 'owner', currentAccount: true }],
        route: request => request.path === path ? Response.json({})
            : request.path === '/v1/machines/read-batch'
                ? createMachineReadBatchResponseFixture(request.body, id => createPlainMachineRowFixture({
                    id, accountId: 'owner', machine: createMachineFixture({ id }),
                })) : undefined,
    });
    const serverId = homes.homes.a!.id;
    const store = getStorage();
    const previous = store.getState();
    const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: 'owner',
        machine: { active: initialActive, activeAt: 1_000, isShared: false } });
    store.getState().applyMachines([machine, createMachineFixture({ id: replacementId, isShared: false })], true, { sourceServerId: serverId });
    // The page reads the admitted record: its activity slice is what a later presence answer updates.
    const target = { machineId, requestedServerId: serverId, serverId, activeServerId: serverId, machine: store.getState().machines[machineId]!,
        machineName: 'Source', machineSentenceName: 'Source', isServerSwitching: false, isHydratingMachine: false, switchReady: true };
    const screen = await renderScreen(<ModalProvider>
        <HeaderWithWorkingCounts target={target} managedIdentity={null} renaming={false} onRename={() => {}} />
    </ModalProvider>);
    try {
        await act(async () => store.getState().applyMachineActivityUpdates([
            { id: machineId, active: nextActive, activeAt: 2_000 },
        ], { sourceServerId: serverId }));
        // The admitted row stays an immutable snapshot; its activity slice carries the current fact the replace reads.
        const admitted = store.getState().machines[machineId]!;
        expect(admitted.active).toBe(initialActive);
        expect(readMachineActivity(admitted).active).toBe(nextActive);
        const menu = screen.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'machine-detail-menu')!;
        await act(async () => menu.props.onSelect('replace'));
        await act(async () => screen.pressByTestId(`machine-replacement-picker-candidate:${replacementId}`));
        await vi.waitFor(() => expect(homes.requests.find(request => request.path === path)?.body).toEqual({
            replacementMachineId: replacementId, ...(nextActive ? { confirmActiveOldMachine: true } : {}),
        }));
    } finally {
        await screen.unmount();
        await homes.dispose();
        store.setState(previous);
    }
});
