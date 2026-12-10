import { beforeEach, describe, expect, it, vi } from 'vitest';

const settingsHooks = vi.hoisted(() => ({
    activeReads: 0,
    peakConcurrentReads: 0,
    delayMs: 25,
}));

const notificationHooks = vi.hoisted(() => ({
    activeDismissals: 0,
    peakConcurrentDismissals: 0,
    dismissed: [] as string[],
    delayMs: 20,
    inventory: [] as Array<{ request: { identifier: string; content: { data: Record<string, unknown> } } }>,
}));

vi.mock('@/agents/backendCatalog/loadDaemonMergedProjectionInputs', () => ({
    loadDaemonMergedProjectionInputs: vi.fn(async () => ({
        pluginProjectionV2: {
            generation: 1,
            agentsById: {
                opencode: { identity: { pluginId: 'opencode', localId: 'opencode' } },
            },
        },
        pluginProjectionById: {
            opencode: {
                editableSettingsGroups: [
                    {
                        id: 'acct-settings',
                        pluginId: 'opencode',
                        version: 1,
                        title: 'Account',
                        scope: { kind: 'account' },
                        target: { kind: 'agent', agent: { pluginId: 'opencode', localId: 'opencode' } },
                        presentation: { sections: [], subagentSections: [] },
                        fields: [{
                            key: 'accountKey',
                            valueType: 'string',
                            clearWhenEmpty: false,
                            secretCustody: null,
                            managedServiceOrigin: false,
                            control: { kind: 'text' },
                            valueSchema: { type: 'string' },
                        }],
                    },
                    {
                        id: 'daemon-settings',
                        pluginId: 'opencode',
                        version: 1,
                        title: 'Daemon',
                        scope: { kind: 'daemon' },
                        target: { kind: 'agent', agent: { pluginId: 'opencode', localId: 'opencode' } },
                        presentation: { sections: [], subagentSections: [] },
                        fields: [{
                            key: 'daemonKey',
                            valueType: 'string',
                            clearWhenEmpty: false,
                            secretCustody: null,
                            managedServiceOrigin: false,
                            control: { kind: 'text' },
                            valueSchema: { type: 'string' },
                        }],
                    },
                ],
            },
        },
    })),
}));

vi.mock('@/sync/domains/plugins/settings/scopedPluginSettingsRuntime', () => ({
    resolveScopedPluginSettingsServerIdentity: vi.fn(() => 'server-identity-1'),
    scopedPluginSettingsAdapter: {
        read: vi.fn(async (input: { scope: { kind: string } | string }) => {
            settingsHooks.activeReads += 1;
            settingsHooks.peakConcurrentReads = Math.max(
                settingsHooks.peakConcurrentReads,
                settingsHooks.activeReads,
            );
            try {
                await new Promise((resolve) => setTimeout(resolve, settingsHooks.delayMs));
                const scopeKind = typeof input.scope === 'string' ? input.scope : input.scope.kind;
                return {
                    status: 'ready' as const,
                    snapshot: {
                        values: scopeKind === 'account'
                            ? { accountKey: 'acct-val' }
                            : { daemonKey: 'daemon-val' },
                    },
                };
            } finally {
                settingsHooks.activeReads -= 1;
            }
        }),
    },
}));

vi.mock('@/utils/platform/loadExpoNotifications', () => ({
    loadExpoNotifications: vi.fn(async () => ({
        getPresentedNotificationsAsync: vi.fn(async () => notificationHooks.inventory),
        dismissNotificationAsync: vi.fn(async (id: string) => {
            notificationHooks.activeDismissals += 1;
            notificationHooks.peakConcurrentDismissals = Math.max(
                notificationHooks.peakConcurrentDismissals,
                notificationHooks.activeDismissals,
            );
            try {
                await new Promise((resolve) => setTimeout(resolve, notificationHooks.delayMs));
                notificationHooks.dismissed.push(id);
            } finally {
                notificationHooks.activeDismissals -= 1;
            }
        }),
    })),
}));

vi.mock('@/activity/notifications/resolveNotificationSavedHome', () => ({
    resolveNotificationSavedHome: vi.fn(() => ({ id: 'home-1', serverUrl: 'https://home.example' })),
}));

vi.mock('@/sync/domains/server/serverProfiles', () => ({
    resolveServerProfileScopeIdForIdentifier: vi.fn((id: string) => id),
    areServerProfileIdentifiersEquivalent: vi.fn((a: string, b: string) => a === b),
}));

import { readAgentScopedPluginSettingsSnapshot } from '@/agents/registry/agentScopedPluginSettings';
import { createHomeWidgetPublisher, type HomeWidgetStorage } from '@/activity/adapters/ios/widgets/homeWidgetPublisher';
import { dismissSettledAgentRequestNotifications } from '@/activity/notifications/runtime/agentRequestNotificationSettlement';

describe('W79 UI serial-to-parallel contracts', () => {
    beforeEach(() => {
        settingsHooks.activeReads = 0;
        settingsHooks.peakConcurrentReads = 0;
        notificationHooks.activeDismissals = 0;
        notificationHooks.peakConcurrentDismissals = 0;
        notificationHooks.dismissed.length = 0;
        notificationHooks.inventory.length = 0;
    });

    it('T12 agentScopedPluginSettings: reads account and daemon scopes concurrently', async () => {
        const snapshot = await readAgentScopedPluginSettingsSnapshot({
            agentId: 'opencode',
            machineId: 'machine-1',
            serverId: 'server-1',
        });

        expect(snapshot).toEqual({
            account: { accountKey: 'acct-val' },
            daemon: { daemonKey: 'daemon-val' },
        });
        expect(settingsHooks.peakConcurrentReads).toBe(2);
    });

    it('T13 homeWidgetPublisher: writes independent entity and pin snapshots concurrently', async () => {
        const files = new Map<string, string>();
        const entityIds = [
            'a'.repeat(64),
            'b'.repeat(64),
            'c'.repeat(64),
        ];
        files.set('placements.json', JSON.stringify({
            v: 1,
            placements: [
                { id: 'pin-1', kind: 'sessions', entityId: entityIds[0], showSensitive: true },
                { id: 'pin-2', kind: 'sessions', entityId: entityIds[1], showSensitive: true },
                { id: 'pin-3', kind: 'sessions', entityId: entityIds[2], showSensitive: false },
            ],
        }));
        let activeWrites = 0;
        let peakConcurrentWrites = 0;
        const reloaded: string[] = [];

        const storage: HomeWidgetStorage = {
            read: async (name) => files.get(name) ?? null,
            list: () => [...files.keys()],
            replace: async (name, contents) => {
                activeWrites += 1;
                peakConcurrentWrites = Math.max(peakConcurrentWrites, activeWrites);
                try {
                    await new Promise((resolve) => setTimeout(resolve, 20));
                    files.set(name, contents);
                } finally {
                    activeWrites -= 1;
                }
            },
            remove: (name) => { files.delete(name); },
            reload: (kinds) => { reloaded.push(...kinds); },
        };

        const publisher = createHomeWidgetPublisher(storage);
        const subjects = entityIds.map((id, idx) => ({
            kind: 'sessions' as const,
            id,
            title: `Session ${idx + 1}`,
            subtitle: 'Running',
            source: 'home-1',
            glyph: 'terminal' as const,
            recency: 1000 + idx,
            state: 'ok' as const,
            privacy: 'include_preview' as const,
            unit: { kind: 'count' as const },
            window: { start: 0, end: 3600, label: '1h' },
            data: { template: 'figure' as const, value: idx + 1 },
        }));

        await publisher.publish(subjects);

        // Expect 7 entities-*.json + 3 snapshot-sessions-pin-*.json written concurrently
        expect(peakConcurrentWrites).toBeGreaterThanOrEqual(4);
        expect(files.has('entities-sessions.json')).toBe(true);
        expect(files.has('snapshot-sessions-pin-1.json')).toBe(true);
        expect(files.has('snapshot-sessions-pin-2.json')).toBe(true);
        expect(files.has('snapshot-sessions-pin-3.json')).toBe(true);
        expect(reloaded).toContain('sessions');
    });

    it('T14 agentRequestNotificationSettlement: dismisses all settled notifications concurrently', async () => {
        for (let i = 0; i < 6; i += 1) {
            notificationHooks.inventory.push({
                request: {
                    identifier: `notif-${i}`,
                    content: {
                        data: {
                            kind: 'permission',
                            accountId: 'acct-1',
                            serverId: 'home-1',
                            serverUrl: 'https://home.example',
                            sessionId: `sess-${i}`,
                            requestId: `req-${i}`,
                            turnId: `turn-${i}`,
                        },
                    },
                },
            });
        }
        // Add 1 unsettled notification that must NOT be dismissed
        notificationHooks.inventory.push({
            request: {
                identifier: 'notif-keep',
                content: {
                    data: {
                        kind: 'permission',
                        accountId: 'acct-1',
                        serverId: 'home-1',
                        serverUrl: 'https://home.example',
                        sessionId: 'sess-keep',
                        requestId: 'req-keep',
                        turnId: 'turn-keep',
                    },
                },
            },
        });

        await dismissSettledAgentRequestNotifications((identity) =>
            identity.sessionId === 'sess-keep' ? null : identity,
        );

        expect(notificationHooks.peakConcurrentDismissals).toBe(6);
        expect(notificationHooks.dismissed.sort()).toEqual([
            'notif-0', 'notif-1', 'notif-2', 'notif-3', 'notif-4', 'notif-5',
        ]);
    });
});
