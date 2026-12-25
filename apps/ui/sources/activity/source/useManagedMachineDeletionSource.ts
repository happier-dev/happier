import * as React from 'react';
import { HOSTED_SANDBOX_DELETE_AFTER_MS, isManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { resolveProviderDeletionReminderV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';

import { readManagedMachineDeletionAttention } from '@/activity/attention/managedMachineDeletionAttention';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { INBOX_ITEM_DETAIL_REGISTRY } from '@/components/inbox/inboxItemFocus';
import { useExactHomeAccountSettings } from '@/activity/delivery/useExactHomeAccountSettings';

const DELETION_SETTING_KEYS = ['managedMachineDeletionReminderLeadTimeMs'] as const;

type DeletionFacts = Pick<Parameters<typeof resolveProviderDeletionReminderV1>[0], 'observation' | 'retentionCapabilities'>;
type DeletionNotices = NonNullable<DeletionFacts['observation']>['deletionNotices'];
export type ManagedMachineDeletionEntry = DeletionFacts & Readonly<{
    key: string; serverId: string; accountId: string; managedId: string; name: string; href: ReturnType<typeof INBOX_ITEM_DETAIL_REGISTRY.managed_machine.route>;
}>;

/** Both reminders read the pushed inventory; neither starts a clock or a second resource store. */
export function useManagedMachineDeletionSource(serverIds: readonly string[]): readonly ManagedMachineDeletionEntry[] {
    // Archived rows carry explicit withdrawal to the OS schedule instead of leaving a stale alert.
    const inventory = useManagedMachineInventory(serverIds, undefined, undefined, true);
    const previous = React.useRef<readonly ManagedMachineDeletionEntry[]>([]);
    return React.useMemo(() => {
        const rows = Object.entries(inventory.entries).flatMap(([serverId, entry]) => entry.machines.flatMap(machine => {
            if (isManagedOpaquePresetMachineV1(machine)) return [];
            // The Home keeps the files of a computer it pays for until its own date, also at a provider that would delete them earlier.
            const { hostedLifecycle } = machine;
            const observation: DeletionNotices = hostedLifecycle
                ? hostedLifecycle.deleteAt === null ? [] : [{ kind: 'stopped-storage', at: hostedLifecycle.deleteAt,
                    rule: { kind: 'after-stop', afterMs: HOSTED_SANDBOX_DELETE_AFTER_MS }, consequence: 'disk-deleted' }]
                : machine.observation?.deletionNotices;
            const retentionCapabilities = machine.reviewedFacts?.retentionCapabilities?.deletionNotices;
            if (!observation && !retentionCapabilities) return [];
            return [{ key: JSON.stringify([serverId, entry.accountId, machine.id]), serverId, accountId: entry.accountId,
                managedId: machine.id, name: machine.launch.name,
                href: INBOX_ITEM_DETAIL_REGISTRY.managed_machine.route({ kind: 'managed_machine', serverId, id: machine.id }),
                // Once it is being deleted, there is nothing left to be reminded of.
                observation: { deletionNotices: machine.archivedAt === undefined && machine.desired !== 'delete' ? observation : [] },
                retentionCapabilities: { deletionNotices: retentionCapabilities } }];
        }));
        previous.current = retainKeyedRows(previous.current, rows, row => row.key);
        return previous.current;
    }, [inventory.entries]);
}

/** Inventory already names each Home's Account; consume only its synchronized preference. */
export function useManagedMachineDeletionLeadTime(
    entries: readonly ManagedMachineDeletionEntry[],
): (entry: ManagedMachineDeletionEntry) => number | null {
    const scopes = React.useMemo(() => new Map(entries.map(entry => [entry.serverId, {
        serverId: entry.serverId, accountId: entry.accountId,
    }])), [entries]);
    const resolveSettings = useExactHomeAccountSettings(scopes, DELETION_SETTING_KEYS);
    return React.useCallback((entry: ManagedMachineDeletionEntry) => (
        resolveSettings(entry.serverId)?.managedMachineDeletionReminderLeadTimeMs ?? null
    ), [resolveSettings]);
}

/** Evaluate on app/Inbox open and pushed changes, with the existing typed deadline owner. */
export function useManagedMachineDeletionAttention(serverId: string | null) {
    const serverIds = React.useMemo(() => serverId ? [serverId] : [], [serverId]);
    const entries = useManagedMachineDeletionSource(serverIds);
    const resolveLeadTime = useManagedMachineDeletionLeadTime(entries);
    return React.useMemo(() => entries.flatMap(entry => {
        const leadTimeMs = resolveLeadTime(entry);
        if (leadTimeMs === null) return [];
        const reminder = readManagedMachineDeletionAttention({ ...entry,
            leadTimeMs, nowMs: Date.now() });
        return reminder ? [{ ...entry, reminder }] : [];
    }), [entries, resolveLeadTime]);
}
