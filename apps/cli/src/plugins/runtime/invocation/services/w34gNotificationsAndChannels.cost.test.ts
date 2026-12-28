import { afterEach, describe, expect, it, vi } from 'vitest';
import * as contributionIdentity from '@happier-dev/protocol/plugins/contribution-identity';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';

import type {
    ResolvedNotificationCategoryContribution,
    ResolvedNotificationChannelContribution,
} from '@/plugins/projection/registry/types';
import { createStablePluginNotificationsOwner } from './notifications';
import { dispatchConnectedServiceAccountSwitchNotificationAsync } from '@/daemon/connectedServices/notifications/dispatchConnectedServiceAccountSwitchNotification';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import { ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore } from '@/daemon/connectedServices/accountGroups/quotas/ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore';
import {
    resetActiveAccountSettingsSnapshotForTests,
    setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { hydrateNotificationChannelCatalogForOperation } from '@/settings/notifications/hydrateNotificationChannelCatalog';
import * as notificationChannelStoreModule from '@/settings/notifications/notificationChannelStore';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';

function createDeferred<T = void>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('W34-G CLI notifications, channels & alert dispatch cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        resetActiveAccountSettingsSnapshotForTests();
    });

    it('notifications service: fans out send(), availableHostChannels(), and listChannels() concurrently and avoids O(N) rebuilds on bind()/sendHostNotification()', async () => {
        const channelCount = 5;
        const channels: ResolvedNotificationChannelContribution[] = Array.from({ length: channelCount }, (_, i) => ({
            provenance: 'external' as const,
            source: Object.freeze({ kind: 'path' as const }),
            pluginId: `acme.chan${i}`,
            definition: Object.freeze({
                id: `deliver-${i}`,
                kind: 'plugin' as const,
                title: `Channel ${i}`,
                configurable: true,
                defaultEnabled: true,
            }),
        }));
        const category: ResolvedNotificationCategoryContribution = Object.freeze({
            provenance: 'external',
            source: Object.freeze({ kind: 'path' }),
            pluginId: 'acme.alerts',
            definition: Object.freeze({
                id: 'multi-alert',
                kind: 'plugin',
                title: 'Multi Alert',
                eventIds: ['alert-fired'],
                defaultChannels: channels.map((c) => Object.freeze({ pluginId: c.pluginId!, localId: c.definition.id })),
            }),
        });

        let sendInFlight = 0;
        let maxSendInFlight = 0;
        const sendGates = channels.map(() => createDeferred<void>());
        const sentOrder: string[] = [];

        let currentInFlight = 0;
        let maxCurrentInFlight = 0;
        const currentGates = channels.map(() => createDeferred<void>());

        let activateInFlight = 0;
        let maxActivateInFlight = 0;
        const activateGates = channels.map(() => createDeferred<void>());
        let gateActivations = false;
        let gateCurrent = false;

        const owner = createStablePluginNotificationsOwner({
            categories: [category],
            channels,
            async activateChannel(ref) {
                if (!gateActivations) return;
                const idx = Number(ref.localId.split('-')[1]);
                activateInFlight += 1;
                maxActivateInFlight = Math.max(maxActivateInFlight, activateInFlight);
                if (activateInFlight >= 2) {
                    for (const gate of activateGates) gate.resolve();
                }
                await Promise.race([
                    activateGates[idx]!.promise,
                    new Promise((r) => setTimeout(r, 40)),
                ]);
                activateInFlight -= 1;
            },
            readChannel(ref) {
                const idx = Number(ref.localId.split('-')[1]);
                return {
                    occurrenceId: `occ-${idx}`,
                    async isCurrent() {
                        if (!gateCurrent) return true;
                        currentInFlight += 1;
                        maxCurrentInFlight = Math.max(maxCurrentInFlight, currentInFlight);
                        if (currentInFlight >= 2) {
                            for (const gate of currentGates) gate.resolve();
                        }
                        await Promise.race([
                            currentGates[idx]!.promise,
                            new Promise((r) => setTimeout(r, 40)),
                        ]);
                        currentInFlight -= 1;
                        return true;
                    },
                    async send(request) {
                        sendInFlight += 1;
                        maxSendInFlight = Math.max(maxSendInFlight, sendInFlight);
                        sentOrder.push(request.channelId);
                        if (sendInFlight >= 2) {
                            for (const gate of sendGates) gate.resolve();
                        }
                        await Promise.race([
                            sendGates[idx]!.promise,
                            new Promise((r) => setTimeout(r, 40)),
                        ]);
                        sendInFlight -= 1;
                        return {
                            deliveryId: request.deliveryId,
                            channelId: request.channelId,
                            status: 'accepted' as const,
                            evidence: 'provider' as const,
                        };
                    },
                };
            },
        });

        const seed = Object.freeze({
            plugin: Object.freeze({ id: 'acme.alerts', version: '1.0.0' }),
            contribution: Object.freeze({ id: 'run', qualifiedId: 'acme.alerts/actions/run' }),
            occurrenceId: '1',
            correlationId: 'corr-1',
            surface: 'cli' as const,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });

        // 1. Concurrent send() fan-out preserving exact channel delivery order.
        const service = owner.bind(seed);
        const batch = await service.send({
            clientRequestId: 'fanout-1',
            categoryId: 'multi-alert',
            title: 'Fanout Alert',
            body: 'Delivered to all 5 channels',
        });
        expect(batch.deliveries).toHaveLength(channelCount);
        expect(batch.deliveries.map((d) => d.channelId)).toEqual(
            channels.map((c) => `${c.pluginId}/${c.definition.id}`),
        );
        expect(maxSendInFlight).toBeGreaterThanOrEqual(2);

        // 2. Concurrent availableHostChannels() binding checks.
        gateCurrent = true;
        const available = await owner.availableHostChannels();
        expect(available).toHaveLength(channelCount);
        expect(maxCurrentInFlight).toBeGreaterThanOrEqual(2);
        gateCurrent = false;

        // 3. Concurrent listChannels() channel activations.
        gateActivations = true;
        const listed = await service.listChannels();
        expect(listed.items).toHaveLength(channelCount);
        expect(maxActivateInFlight).toBeGreaterThanOrEqual(2);
        gateActivations = false;

        // 4. Repeated bind() + sendHostNotification() over a 50-channel host reuses indexed keys (O(1) per call).
        const manyChannels: ResolvedNotificationChannelContribution[] = Array.from({ length: 50 }, (_, i) => ({
            provenance: 'external' as const,
            source: Object.freeze({ kind: 'path' as const }),
            pluginId: `acme.bulk${i}`,
            definition: Object.freeze({
                id: `chan-${i}`,
                kind: 'plugin' as const,
                title: `Bulk ${i}`,
                configurable: true,
                defaultEnabled: true,
            }),
        }));
        const bulkOwner = createStablePluginNotificationsOwner({
            categories: [],
            channels: manyChannels,
            activateChannel: async () => undefined,
            readChannel: () => ({
                occurrenceId: 'occ',
                isCurrent: () => true,
                send: async (req) => ({
                    deliveryId: req.deliveryId,
                    channelId: req.channelId,
                    status: 'accepted' as const,
                    evidence: 'provider' as const,
                }),
            }),
        });
        // Prime initial index once
        bulkOwner.bind(seed);
        const keySpy = vi.spyOn(contributionIdentity, 'buildQualifiedPluginContributionKey');
        for (let i = 0; i < 20; i += 1) {
            bulkOwner.bind(seed);
            const ok = await bulkOwner.sendHostNotification({
                channelId: 'acme.bulk49/chan-49',
                title: `Notice ${i}`,
            });
            expect(ok).toBe(true);
        }
        // Before fix: 20 * 50 (bind) + 20 * 50 (sendHostNotification) = 2,000+ calls.
        // After fix: 0 calls after initial index build.
        expect(keySpy.mock.calls.length).toBeLessThanOrEqual(5);
    });

    it('dispatchConnectedServiceAccountSwitchNotificationAsync: skips connected-account profile reads when notifications are disabled/suppressed', async () => {
        const disabledSettings = accountSettingsParse({});
        setActiveAccountSettingsSnapshot({
            settings: disabledSettings,
            source: 'network',
            settingsVersion: 1,
            loadedAtMs: 1,
            settingsSecretsReadKeys: [],
            notificationChannelCatalog: {
                status: 'ready',
                revision: 1,
                diagnostics: [],
                channels: [NotificationChannelRecordV1Schema.parse({
                    v: 1, id: 'push', kind: 'expo_push', enabled: false, topics: {},
                })],
            },
        });
        const listQualifiedConnectedAccounts = vi.fn(async ({ accounts }: Readonly<{ accounts: ReadonlyArray<{ accountId: string }> }>) => ({
            accounts: accounts.map((ref) => ({
                ref,
                displayName: ref.accountId === 'p1' ? 'Work' : 'Personal',
                providerIdentity: {},
            })),
        }));
        const accountUsageStore = createProviderAccountUsageStore();
        const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();

        for (let i = 0; i < 10; i += 1) {
            await dispatchConnectedServiceAccountSwitchNotificationAsync({
                settings: disabledSettings,
                accountUsageStore,
                runtimeQuotaSnapshots,
                listQualifiedConnectedAccounts: listQualifiedConnectedAccounts as never,
                source: {
                    sessionId: `sess-${i}`,
                    serviceId: 'happier.agent.codex/openai-codex',
                    groupId: 'group-1',
                    fromProfileId: 'p1',
                    toProfileId: 'p2',
                    reason: 'rate_limit',
                },
            });
        }
        // Before fix: eagerly called 10 times before checking delivery eligibility.
        // After fix: 0 calls when notifications are disabled.
        expect(listQualifiedConnectedAccounts).toHaveBeenCalledTimes(0);

        // Real-change control: enabled push sender DOES load profiles and deliver with labels.
        const enabledSettings = accountSettingsParse({
            attentionDeliveryPolicyV1: {
                privacy: { defaultPreviewBehavior: 'include_preview' },
            },
        });
        setActiveAccountSettingsSnapshot({
            settings: enabledSettings,
            source: 'network',
            settingsVersion: 2,
            loadedAtMs: 2,
            settingsSecretsReadKeys: [],
            notificationChannelCatalog: {
                status: 'ready',
                revision: 2,
                diagnostics: [],
                channels: [NotificationChannelRecordV1Schema.parse({
                    v: 1, id: 'push', kind: 'expo_push', enabled: true, topics: {},
                })],
            },
        });
        const sent: Array<{ title: string; body: string }> = [];
        await dispatchConnectedServiceAccountSwitchNotificationAsync({
            settings: enabledSettings,
            expoPushSender: {
                sendToAllDevicesAsync: async (title, body) => {
                    sent.push({ title, body });
                    return true;
                },
            },
            accountUsageStore,
            runtimeQuotaSnapshots,
            listQualifiedConnectedAccounts: listQualifiedConnectedAccounts as never,
            source: {
                sessionId: 'sess-enabled',
                serviceId: 'happier.agent.codex/openai-codex',
                groupId: 'group-1',
                fromProfileId: 'p1',
                toProfileId: 'p2',
                reason: 'rate_limit',
            },
        });
        expect(listQualifiedConnectedAccounts).toHaveBeenCalledTimes(1);
        expect(sent).toHaveLength(1);
        expect(sent[0]!.body).toContain('Work');
        expect(sent[0]!.body).toContain('Personal');
    });

    it('hydrateNotificationChannelCatalogForOperation: coalesces concurrent hydrations sharing an operationContext into 1 read', async () => {
        const gate = createDeferred<void>();
        const readNotificationChannelCatalog = vi.fn(async () => {
            await gate.promise;
            return { status: 'ready' as const, revision: 3, channels: [], diagnostics: [] };
        });
        vi.spyOn(notificationChannelStoreModule, 'createCliNotificationChannelStore').mockReturnValue({
            readNotificationChannelCatalog,
        } as unknown as ReturnType<typeof notificationChannelStoreModule.createCliNotificationChannelStore>);

        const commitCalls: number[] = [];
        const operationContext = {
            credentials: { token: 'tok-w34g', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
            serverHttpBaseUrl: 'https://home.example.test',
            readSnapshot: () => ({ scopeKey: 'scope-1', settingsVersion: 5, settings: accountSettingsParse({}) }),
            isCurrent: async () => true,
            commitNotificationChannelCatalog: async () => {
                commitCalls.push(1);
                return true;
            },
        } as unknown as SavedSecretOperationContextV1;

        const concurrent = Array.from({ length: 10 }, () =>
            hydrateNotificationChannelCatalogForOperation({ operationContext }),
        );
        // Yield so all 10 concurrent callers reach the single-flight join point.
        await Promise.resolve();
        await Promise.resolve();
        gate.resolve();
        const results = await Promise.all(concurrent);
        expect(results).toHaveLength(10);
        for (const r of results) {
            expect(r).toEqual({ status: 'ready', revision: 3, channels: [], diagnostics: [] });
        }
        // Before fix: 10 parallel network/store reads. After fix: 1 shared read.
        expect(readNotificationChannelCatalog).toHaveBeenCalledTimes(1);

        // Fresh call after settlement reads again (no stale TTL cache).
        const fresh = await hydrateNotificationChannelCatalogForOperation({ operationContext });
        expect(fresh.status).toBe('ready');
        expect(readNotificationChannelCatalog).toHaveBeenCalledTimes(2);
    });
});
