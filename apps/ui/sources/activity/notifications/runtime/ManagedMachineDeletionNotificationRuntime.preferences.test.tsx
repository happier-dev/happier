import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { saveAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { settingsDefaults } from '@/sync/domains/settings/settings';

installSettingsViewCommonModuleMocks({ storage: 'real', text: async () => vi.importActual<typeof import('@/text')>('@/text') });
// Static Sync imports may have already resolved the shared settings helper's default web mock.
vi.doMock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
const native = vi.hoisted(() => ({
    scheduleNotificationAsync: vi.fn(async (_request: Parameters<typeof import('expo-notifications')['scheduleNotificationAsync']>[0]) => 'scheduled-reminder'),
    cancelScheduledNotificationAsync: vi.fn(async (_identifier: string) => undefined),
}));
// Sync's Node bridge and Vite can resolve different Expo stub instances. Observe the native
// module acquisition boundary so every schedule reaches the same OS transport fixture.
vi.mock('@/utils/platform/loadExpoNotifications', async importOriginal => ({
    ...await importOriginal<typeof import('@/utils/platform/loadExpoNotifications')>(),
    loadExpoNotifications: async () => ({ ...await import('expo-notifications'), ...native }),
}));

// Prepare the real application graph during collection, like the settings integration tests.
await loadSyncSingletonForTests();

afterEach(async () => { await standardCleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('managed Machine deletion reminder Account preference', () => {
    it('schedules and withdraws a sealed computer reminder using the enrolled computer name', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const previous = storage.getState();
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now);
        const day = 24 * 60 * 60 * 1_000;
        const deadline = now + 3 * day;
        const homeId = 'srv_sealed_reminder';
        const enrolled = createMachineFixture({ id: 'guest' });
        const name = 'Enrolled build box';
        let machine = ManagedMachineV1Schema.parse({ id: 'sealed', homeId, custodianAccountId: 'owner',
            preset: { id: 'sealed-preset', revision: 1, contentEncryptionMode: 'e2ee' }, enrolledMachineId: enrolled.id,
            allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            hostedLifecycle: { state: 'stopped', stoppedAt: now, deleteAt: deadline },
        });
        const presetContent = { content: { t: 'encrypted', c: encodeBase64(new Uint8Array(40)) }, recipientEnvelope: null };
        const homes = await serveActionHomes({ homes: [{ key: 'sealed', serverUrl: 'https://sealed-reminder.test', serverIdentityId: homeId,
            accountId: 'owner', currentAccount: true, settings: { managedMachineDeletionReminderLeadTimeMs: 4 * day },
        }], route: request => {
            if (request.path !== '/v1/machines/managed/actions/list') return undefined;
            const archivedOnly = request.body && typeof request.body === 'object' && 'archived' in request.body && request.body.archived === true;
            return Response.json({ machines: archivedOnly ? [] : [{ machine, presetContent }] });
        } });
        const serverId = homes.homes.sealed!.id;
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
            { ...enrolled, metadata: { ...enrolled.metadata!, displayName: name } },
        ]);
        onTestFinished(async () => {
            await homes.dispose();
            storage.setState({ settings: previous.settings, settingsScope: previous.settingsScope,
                profileScope: previous.profileScope, machineListByServerId: previous.machineListByServerId,
                machineListStatusByServerId: previous.machineListStatusByServerId });
        });
        const { useManagedMachineDeletionAttention } = await import('@/activity/source/useManagedMachineDeletionSource');
        const { ManagedMachineDeletionNotificationRuntime } = await import('./ManagedMachineDeletionNotificationRuntime');
        let attention: ReturnType<typeof useManagedMachineDeletionAttention> = [];
        function Attention() { attention = useManagedMachineDeletionAttention(serverId); return null; }
        const screen = await renderScreen(<><Attention /><ManagedMachineDeletionNotificationRuntime serverIds={[serverId]} /></>);
        onTestFinished(() => screen.unmount());
        const identifier = `managed-machine-deletion:${JSON.stringify([serverId, 'owner', machine.id])}`;
        await vi.waitFor(() => {
            expect(attention).toEqual([expect.objectContaining({ name, reminder: expect.objectContaining({
                due: true, notice: expect.objectContaining({ at: deadline }),
            }) })]);
            expect(native.scheduleNotificationAsync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                identifier, content: expect.objectContaining({ title: name }), trigger: null,
            }));
        });
        const cancellations = native.cancelScheduledNotificationAsync.mock.calls.length;
        machine = ManagedMachineV1Schema.parse({ ...machine, desired: 'start', intentRevision: 2,
            hostedLifecycle: { state: 'running', deleteAt: null },
        });
        await act(async () => publishHomeAccountChange(serverId));
        await vi.waitFor(() => {
            expect(attention).toEqual([]);
            expect(native.cancelScheduledNotificationAsync.mock.calls.slice(cancellations)).toEqual([[identifier]]);
        });
        expect(native.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    });

    it('updates Inbox attention and the same OS schedule while unrelated settings do no work', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const previous = storage.getState();
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now);
        const day = 24 * 60 * 60 * 1_000;
        const deadline = now + 3 * day;
        const homeId = 'srv_deletion_preferences';
        let machine = ManagedMachineV1Schema.parse({ id: 'retained', homeId, custodianAccountId: 'owner',
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Build box', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'native' } },
            allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: now, availability: 'present', power: 'stopped', storage: 'retained',
                deletionNotices: [{ kind: 'stopped-storage', at: deadline,
                    rule: { kind: 'after-stop', afterMs: 14 * day }, consequence: 'disk-deleted' }] },
        });
        const sibling = ManagedMachineV1Schema.parse({ ...machine, homeId: 'srv_sibling_reminders', custodianAccountId: 'sibling-owner' });
        // Its day is over and the Home is still trying to delete it: nobody is reminded of that day.
        const deleting = ManagedMachineV1Schema.parse({ ...machine, id: 'deleting', desired: 'delete', intentRevision: 2,
            cleanup: { disposition: 'pending', reason: 'delete_requested' },
            hostedLifecycle: { state: 'stopped', deleteAt: now - day } });
        const homes = await serveActionHomes({ homes: [{ key: 'sibling', serverUrl: 'https://sibling-reminders.test', serverIdentityId: sibling.homeId,
            accountId: sibling.custodianAccountId, currentAccount: true,
            settings: { managedMachineDeletionReminderLeadTimeMs: 2 * day },
        }, { key: 'reminders',
            serverUrl: 'https://deletion-preferences.test', serverIdentityId: homeId, accountId: 'owner', currentAccount: true,
            settings: { managedMachineDeletionReminderLeadTimeMs: day },
        }], route: request => {
            if (request.path === '/v1/machines/managed/actions/list') {
                const archivedOnly = request.body && typeof request.body === 'object' && 'archived' in request.body && request.body.archived === true;
                return Response.json({ machines: archivedOnly ? [] : request.home === 'sibling' ? [sibling] : [machine, deleting] });
            }
            return undefined;
        } });
        onTestFinished(async () => {
            storage.setState({ settings: previous.settings, settingsScope: previous.settingsScope,
                profileScope: previous.profileScope });
            await homes.dispose();
        });
        const { useManagedMachineDeletionAttention } = await import('@/activity/source/useManagedMachineDeletionSource');
        const { ManagedMachineDeletionNotificationRuntime } = await import('./ManagedMachineDeletionNotificationRuntime');
        const serverId = homes.homes.reminders!.id;
        const siblingServerId = homes.homes.sibling!.id;
        // The inactive Home has already synchronized its Account preferences on this device.
        saveAccountSettings({ serverId: siblingServerId, accountId: sibling.custodianAccountId }, {
            ...settingsDefaults, managedMachineDeletionReminderLeadTimeMs: 2 * day,
        }, 1);
        const serverIds = [serverId, siblingServerId];
        let attention: ReturnType<typeof useManagedMachineDeletionAttention> = [];
        let commits = 0;
        function Attention() { attention = useManagedMachineDeletionAttention(serverId); return null; }
        const screen = await renderScreen(<React.Profiler id="reminder-consumers" onRender={() => { commits += 1; }}>
            <Attention />
            <ManagedMachineDeletionNotificationRuntime serverIds={serverIds} />
        </React.Profiler>);
        onTestFinished(() => screen.unmount());
        const identifier = `managed-machine-deletion:${JSON.stringify([serverId, 'owner', machine.id])}`;
        const siblingIdentifier = `managed-machine-deletion:${JSON.stringify([siblingServerId, sibling.custodianAccountId, sibling.id])}`;
        await vi.waitFor(async () => {
            // Inventory arrivals can mount a second Home after the initial render's act scope.
            await act(async () => {});
            expect(native.scheduleNotificationAsync.mock.calls.map(([request]) => request.identifier).sort())
                .toEqual([identifier, siblingIdentifier].sort());
        });
        expect(native.scheduleNotificationAsync).toHaveBeenCalledWith(expect.objectContaining({
            identifier, trigger: { type: 'date', date: new Date(deadline - day) },
        }));
        expect(native.scheduleNotificationAsync).toHaveBeenCalledWith(expect.objectContaining({
            identifier: siblingIdentifier, trigger: { type: 'date', date: new Date(deadline - 2 * day) },
        }));
        expect(attention).toEqual([]);

        const settledAttention = attention;
        const settledCommits = commits;
        const schedules = native.scheduleNotificationAsync.mock.calls.length;
        const cancellations = native.cancelScheduledNotificationAsync.mock.calls.length;
        const inventoryReads = homes.requests.filter(request => request.path === '/v1/machines/managed/actions/list').length;
        for (let version = 2; version <= 6; version += 1) {
            await act(async () => storage.getState().applySettings({
                ...storage.getState().settings, analyticsOptOut: version % 2 === 0,
            }, version));
        }
        expect(commits).toBe(settledCommits);
        expect(attention).toBe(settledAttention);
        expect(native.scheduleNotificationAsync).toHaveBeenCalledTimes(schedules);
        expect(native.cancelScheduledNotificationAsync).toHaveBeenCalledTimes(cancellations);
        expect(homes.requests.filter(request => request.path === '/v1/machines/managed/actions/list')).toHaveLength(inventoryReads);

        await act(async () => storage.getState().applySettings({
            ...storage.getState().settings, managedMachineDeletionReminderLeadTimeMs: 4 * day,
        }, 7));
        await vi.waitFor(() => expect(attention).toHaveLength(1));
        expect(attention[0]!.reminder).toMatchObject({ remindAt: deadline - 4 * day, due: true });
        await vi.waitFor(() => expect(native.scheduleNotificationAsync).toHaveBeenLastCalledWith(expect.objectContaining({ identifier, trigger: null })));

        await act(async () => storage.getState().applySettings({
            ...storage.getState().settings, managedMachineDeletionReminderLeadTimeMs: 0,
        }, 8));
        await vi.waitFor(() => expect(native.scheduleNotificationAsync).toHaveBeenLastCalledWith(expect.objectContaining({
            identifier, trigger: { type: 'date', date: new Date(deadline) },
        })));
        expect(attention).toEqual([]);
        expect(native.scheduleNotificationAsync.mock.calls.filter(([request]) => request.identifier === siblingIdentifier)).toHaveLength(1);

        // Editing the inactive Home's policy must reschedule only its own reminder.
        const primarySchedules = native.scheduleNotificationAsync.mock.calls.filter(([request]) => request.identifier === identifier).length;
        await act(async () => saveAccountSettings({ serverId: siblingServerId, accountId: sibling.custodianAccountId }, {
            ...settingsDefaults, managedMachineDeletionReminderLeadTimeMs: day,
        }, 2));
        await vi.waitFor(() => expect(native.scheduleNotificationAsync).toHaveBeenLastCalledWith(expect.objectContaining({
            identifier: siblingIdentifier, trigger: { type: 'date', date: new Date(deadline - day) },
        })));
        expect(native.scheduleNotificationAsync.mock.calls.filter(([request]) => request.identifier === identifier)).toHaveLength(primarySchedules);

        machine = ManagedMachineV1Schema.parse({ ...machine, observation: { ...machine.observation, deletionNotices: [] } });
        const beforeWithdrawal = native.cancelScheduledNotificationAsync.mock.calls.length;
        const scheduledBeforeWithdrawal = native.scheduleNotificationAsync.mock.calls.length;
        await act(async () => publishHomeAccountChange(serverId));
        await vi.waitFor(() => expect(native.cancelScheduledNotificationAsync.mock.calls.length).toBeGreaterThan(beforeWithdrawal));
        expect(native.cancelScheduledNotificationAsync).toHaveBeenLastCalledWith(identifier);
        expect(native.scheduleNotificationAsync).toHaveBeenCalledTimes(scheduledBeforeWithdrawal);
        expect(attention).toEqual([]);
    });

    it('reminds of the day the Home deletes a computer it pays for, not of the provider\'s earlier one', async () => {
        const now = Date.now(), day = 24 * 60 * 60 * 1_000;
        const homeId = 'srv_home_paid_reminder';
        const machine = ManagedMachineV1Schema.parse({ id: 'home-paid', homeId, custodianAccountId: 'owner',
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Cloud computer', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'native' } },
            allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            hostedLifecycle: { state: 'stopped', stoppedAt: now, deleteAt: now + 30 * day },
            observation: { observedAt: now, availability: 'present', power: 'stopped', storage: 'retained',
                deletionNotices: [{ kind: 'stopped-storage', at: now + 14 * day,
                    rule: { kind: 'after-stop', afterMs: 14 * day }, consequence: 'disk-deleted' }] },
        });
        const homes = await serveActionHomes({ homes: [{ key: 'paid', serverUrl: 'https://home-paid.test', serverIdentityId: homeId,
            accountId: 'owner', currentAccount: true, settings: { managedMachineDeletionReminderLeadTimeMs: 2 * day },
        }], route: request => {
            if (request.path !== '/v1/machines/managed/actions/list') return undefined;
            const archivedOnly = request.body && typeof request.body === 'object' && 'archived' in request.body && request.body.archived === true;
            return Response.json({ machines: archivedOnly ? [] : [machine] });
        } });
        onTestFinished(() => homes.dispose());
        const { ManagedMachineDeletionNotificationRuntime } = await import('./ManagedMachineDeletionNotificationRuntime');
        const screen = await renderScreen(<ManagedMachineDeletionNotificationRuntime serverIds={[homes.homes.paid!.id]} />);
        onTestFinished(() => screen.unmount());
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(native.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
        });
        expect(native.scheduleNotificationAsync).toHaveBeenCalledWith(expect.objectContaining({
            trigger: { type: 'date', date: new Date(now + 28 * day) },
        }));
    });
});
