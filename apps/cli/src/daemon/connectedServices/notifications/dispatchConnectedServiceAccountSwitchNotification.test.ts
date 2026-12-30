import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { parseOpenAiCodexConnectedAccountQuotaLimits } from '@happier-dev/plugins-codex/agent/auth/services/quota/openaiFetcher';
import { buildProviderAccountUsageSnapshotFromPluginConnectedAccountQuota } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';

import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import { createProviderAccountUsageStore } from '../accountUsage/store';
import { ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore } from '../accountGroups/quotas/ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore';
import { dispatchConnectedServiceAccountSwitchNotificationAsync } from './dispatchConnectedServiceAccountSwitchNotification';
import { dispatchConnectedServiceCredentialHealthNotificationAsync, dispatchConnectedServiceCredentialHealthNotificationForTargetsAsync } from './dispatchConnectedServiceCredentialHealthNotification';
import { commitConnectedServiceAccountSwitchSessionEvent } from '../runtimeAuth/commitConnectedServiceAccountSwitchSessionEvent';
import { type ConnectedServiceNotificationAccountReader, type ConnectedServiceNotificationProfileSummary } from './connectedServiceNotificationLabels';

function createAccountReader(profiles: readonly ConnectedServiceNotificationProfileSummary[]) {
    return vi.fn<ConnectedServiceNotificationAccountReader>(async ({ accounts }) => ({
        accounts: accounts.map((ref) => {
            const profile = profiles.find((candidate) => candidate.profileId === ref.accountId);
            return { ref, displayName: profile?.displayName ?? undefined, providerIdentity: {
                email: profile?.providerEmail, accountId: profile?.providerAccountId,
            } };
        }),
    }));
}

describe('dispatchConnectedServiceAccountSwitchNotificationAsync', () => {
    let settings: ReturnType<typeof accountSettingsParse>;

    beforeEach(() => {
        // Push text is hidden unless the Account asks for it.
        settings = accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1, privacy: { defaultPreviewBehavior: 'include_preview' } } });
        setActiveAccountSettingsSnapshot({
            settings,
            source: 'network',
            settingsVersion: 1,
            loadedAtMs: 1,
            settingsSecretsReadKeys: [],
            notificationChannelCatalog: {
                status: 'ready',
                revision: 1,
                diagnostics: [],
                channels: [NotificationChannelRecordV1Schema.parse({
                    v: 1, id: 'push', kind: 'expo_push', enabled: true, topics: {},
                })],
            },
        });
    });

    afterEach(() => resetActiveAccountSettingsSnapshotForTests());

    it.each([
        { name: 'included quota and credits', hasIncludedQuota: true, toUsagePercent: 40 },
        { name: 'a newer reading of the running Agent', hasIncludedQuota: true, toUsagePercent: 40, publishedPrimary: 15 },
        { name: 'credits only', hasIncludedQuota: false, toUsagePercent: null },
    ])('enriches the switch notification from published Codex quota with $name', async ({ hasIncludedQuota, toUsagePercent, publishedPrimary = 100 }) => {
        const sendToAllDevicesAsync = vi.fn(async () => true);
        const accountUsageStore = createProviderAccountUsageStore();
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const serviceId = buildQualifiedPluginContributionKey(service);
        const observedAtMs = 1_767_225_600_000;

        for (const [profileId, used] of [['primary', publishedPrimary], ['backup', hasIncludedQuota ? 40 : null]] as const) {
            const limits = parseOpenAiCodexConnectedAccountQuotaLimits({
                plan_type: 'pro',
                ...(used === null ? {} : { rate_limit: {
                    allowed: used < 100,
                    limit_reached: used === 100,
                    primary_window: { used_percent: used, limit_window_seconds: 18_000, reset_at: 1_767_229_200 },
                    secondary_window: { used_percent: 35, limit_window_seconds: 604_800, reset_at: 1_767_830_400 },
                } }),
                credits: { has_credits: true, unlimited: false, balance: '5.00' },
            });
            const snapshot = buildProviderAccountUsageSnapshotFromPluginConnectedAccountQuota({
                profile: { ref: { service, accountId: profileId }, providerIdentity: { accountId: `provider-${profileId}` } },
                quota: { observedAtMs, limits },
                staleAfterMs: 60_000,
            });
            accountUsageStore.recordSnapshot(snapshot, { sources: [{ serviceId, profileId, bindingKind: 'profile' }] });
        }
        const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
        if (publishedPrimary !== 100) {
            runtimeQuotaSnapshots.recordSnapshot({
                serviceId, groupId: 'main', profileId: 'primary',
                snapshot: {
                    v: 1, serviceId: 'openai-codex', profileId: 'primary', fetchedAt: observedAtMs + 500, staleAfterMs: 60_000,
                    planLabel: null, accountLabel: null,
                    meters: [{ meterId: 'weekly', label: 'Weekly', unit: 'unknown', remainingPct: 0, utilizationPct: 100, used: null, limit: null,
                        resetAtMs: null, resetsAt: null, status: 'ok', confidence: 'exact', details: { limitCategory: 'usage_limit' } }],
                },
            });
        }

        await dispatchConnectedServiceAccountSwitchNotificationAsync({
            settings,
            expoPushSender: { sendToAllDevicesAsync },
            settingsSecretsReadKeys: [],
            accountUsageStore,
            runtimeQuotaSnapshots,
            listQualifiedConnectedAccounts: createAccountReader([
                { profileId: 'primary', providerEmail: 'main@example.test' },
                { profileId: 'backup', providerEmail: 'backup@example.test' },
            ]),
            source: {
                sessionId: 'session-1',
                sessionTitle: 'Fix checkout flow',
                serviceId,
                groupId: 'main',
                fromProfileId: 'primary',
                toProfileId: 'backup',
                reason: 'usage_limit',
                limitCategory: 'usage_limit',
            },
            nowMs: () => observedAtMs + 1_000,
            dedupeWindowMs: 0,
        });

        expect(sendToAllDevicesAsync).toHaveBeenCalledWith(
            'Fix checkout flow',
            hasIncludedQuota ? expect.stringContaining('40% used') : expect.stringContaining('(100% used)'),
            expect.objectContaining({
                sessionId: 'session-1',
                serviceId,
                serviceDisplayName: 'ChatGPT',
                reason: 'usage_limit',
                fromProfileLabel: 'main@example.test',
                toProfileLabel: 'backup@example.test',
                fromUsagePercent: 100,
                toUsagePercent,
            }),
            expect.objectContaining({ sound: 'happier_soft.wav', priority: 'high', androidSoundId: 'soft' }),
        );
    });

    it.each([
        { name: 'included quota and credits', hasIncludedQuota: true, toUsagePercent: 20 },
        { name: 'credits only', hasIncludedQuota: false, toUsagePercent: null },
    ])('preserves runtime-only quota for a backup with $name', async ({ hasIncludedQuota, toUsagePercent }) => {
        const sendToAllDevicesAsync = vi.fn(async () => { return true; });
        const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
        runtimeQuotaSnapshots.recordSnapshot({
            serviceId: 'happier.agent.codex/openai-codex',
            groupId: 'main',
            profileId: 'primary',
            snapshot: {
                v: 1,
                serviceId: 'openai-codex',
                profileId: 'primary',
                fetchedAt: 1_000,
                staleAfterMs: 60_000,
                planLabel: null,
                accountLabel: null,
                meters: [{
                    meterId: 'weekly',
                    label: 'Weekly',
                    unit: 'unknown',
                    remainingPct: 0,
                    utilizationPct: 100,
                    used: null,
                    limit: null,
                    resetAtMs: null,
                    resetsAt: null,
                    status: 'ok',
                    confidence: 'exact',
                    details: { limitCategory: 'usage_limit' },
                }],
            },
        });
        runtimeQuotaSnapshots.recordSnapshot({
            serviceId: 'happier.agent.codex/openai-codex',
            groupId: 'main',
            profileId: 'backup',
            snapshot: {
                v: 1,
                serviceId: 'openai-codex',
                profileId: 'backup',
                fetchedAt: 1_000,
                staleAfterMs: 60_000,
                planLabel: null,
                accountLabel: null,
                meters: [
                    ...(hasIncludedQuota ? [{
                        meterId: 'weekly',
                        label: 'Weekly',
                        unit: 'unknown' as const,
                        remainingPct: 80,
                        utilizationPct: 20,
                        used: null,
                        limit: null,
                        resetAtMs: null,
                        resetsAt: null,
                        status: 'ok' as const,
                        confidence: 'exact' as const,
                        details: { limitCategory: 'usage_limit' as const },
                    }] : []),
                    {
                        meterId: 'credits',
                        label: 'Paid credits',
                        unit: 'credits',
                        remainingPct: 0,
                        utilizationPct: 100,
                        used: 100,
                        limit: 100,
                        resetAtMs: null,
                        resetsAt: null,
                        status: 'ok',
                        confidence: 'exact',
                        details: {},
                    },
                ],
            },
        });

        await dispatchConnectedServiceAccountSwitchNotificationAsync({
            settings,
            expoPushSender: { sendToAllDevicesAsync },
            settingsSecretsReadKeys: [],
            accountUsageStore: createProviderAccountUsageStore(),
            runtimeQuotaSnapshots,
            listQualifiedConnectedAccounts: createAccountReader([
                    { profileId: 'primary', status: 'connected' as const, providerEmail: 'main@example.test' },
                    { profileId: 'backup', status: 'connected' as const, providerEmail: 'backup@example.test' },
                ]),
            source: {
                sessionId: 'session-1',
                sessionTitle: 'Fix checkout flow',
                // Both runtime quota snapshots and the event carry the qualified service identity.
                serviceId: 'happier.agent.codex/openai-codex',
                groupId: 'main',
                fromProfileId: 'primary',
                toProfileId: 'backup',
                reason: 'usage_limit',
                limitCategory: 'usage_limit',
            },
            nowMs: () => 2_000,
            dedupeWindowMs: 0,
        });

        expect(sendToAllDevicesAsync).toHaveBeenCalledWith(
            'Fix checkout flow',
            expect.any(String),
            expect.objectContaining({
                sessionId: 'session-1',
                serviceId: 'happier.agent.codex/openai-codex',
                serviceDisplayName: 'ChatGPT',
                reason: 'usage_limit',
                fromProfileLabel: 'main@example.test',
                toProfileLabel: 'backup@example.test',
                fromUsagePercent: 100,
                toUsagePercent,
            }),
            expect.objectContaining({ sound: 'happier_soft.wav', priority: 'high', androidSoundId: 'soft' }),
        );
    });

    it('loads only the two foreign qualified accounts named by a switch', async () => {
        const sendToAllDevicesAsync = vi.fn(async () => true);
        const listQualifiedConnectedAccounts = createAccountReader([{ profileId: 'primary', displayName: 'Research' }, { profileId: 'backup', displayName: 'Personal' }]);
        await dispatchConnectedServiceAccountSwitchNotificationAsync({
            settings,
            expoPushSender: { sendToAllDevicesAsync },
            settingsSecretsReadKeys: [],
            accountUsageStore: createProviderAccountUsageStore(),
            runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
            listQualifiedConnectedAccounts,
            source: {
                sessionId: 'session-custom',
                serviceId: 'acme.custom/openai-codex',
                groupId: 'main',
                fromProfileId: 'primary',
                toProfileId: 'backup',
                reason: 'usage_limit',
            },
            dedupeWindowMs: 0,
        });
        expect(listQualifiedConnectedAccounts).toHaveBeenCalledExactlyOnceWith({ accounts: [
            { service: { pluginId: 'acme.custom', localId: 'openai-codex' }, accountId: 'primary' },
            { service: { pluginId: 'acme.custom', localId: 'openai-codex' }, accountId: 'backup' },
        ] });
        expect(sendToAllDevicesAsync).toHaveBeenCalledWith(
            expect.any(String),
            expect.stringMatching(/^[^%]*$/),
            expect.objectContaining({
                serviceId: 'acme.custom/openai-codex',
                fromProfileLabel: 'Research',
                toProfileLabel: 'Personal',
                fromUsagePercent: null,
                toUsagePercent: null,
            }),
            expect.anything(),
        );
    });

    it('names the accounts of a foreign switch in the push and only by id in the Session notice', async () => {
        const stageTranscriptEvent = vi.fn(async () => ({ persisted: true as const, delivered: false }));
        const sendToAllDevicesAsync = vi.fn(async () => true);
        const listQualifiedConnectedAccounts = vi.fn(async () => ({ accounts: [
            { ref: { service: { pluginId: 'acme.custom', localId: 'service' }, accountId: 'from' }, displayName: 'Research' },
            { ref: { service: { pluginId: 'acme.custom', localId: 'service' }, accountId: 'to' }, providerIdentity: { email: 'personal@example.test' } },
        ] }));
        const source = { sessionId: 'shared-switch', serviceId: 'acme.custom/service', groupId: 'main',
            fromProfileId: 'from', toProfileId: 'to', reason: 'usage_limit' };
        await commitConnectedServiceAccountSwitchSessionEvent({
            mutationCustody: { stageTranscriptEvent }, sessionId: source.sessionId,
            event: { type: 'connected_service_account_switch', ...source },
        });
        await dispatchConnectedServiceAccountSwitchNotificationAsync({
            settings, expoPushSender: { sendToAllDevicesAsync }, listQualifiedConnectedAccounts,
            accountUsageStore: createProviderAccountUsageStore(),
            runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(), source, dedupeWindowMs: 0,
        });
        expect(listQualifiedConnectedAccounts).toHaveBeenCalledTimes(1);
        expect(listQualifiedConnectedAccounts).toHaveBeenCalledWith({ accounts: [
            { service: { pluginId: 'acme.custom', localId: 'service' }, accountId: 'from' },
            { service: { pluginId: 'acme.custom', localId: 'service' }, accountId: 'to' },
        ] });
        expect(stageTranscriptEvent).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
            fromProfileId: 'from', toProfileId: 'to',
        }) }));
        expect(JSON.stringify(stageTranscriptEvent.mock.calls)).not.toMatch(/Research|personal@example/);
        expect(sendToAllDevicesAsync).toHaveBeenCalledWith(expect.any(String), expect.any(String),
            expect.objectContaining({ fromProfileLabel: 'Research', toProfileLabel: 'personal@example.test' }), expect.anything());
    });

    it('tells the person once about an account several Sessions share', async () => {
        const sendToAllDevicesAsync = vi.fn(async () => true);
        const listQualifiedConnectedAccounts = vi.fn(async () => ({ accounts: [
            { ref: { service: { pluginId: 'acme.custom', localId: 'service' }, accountId: 'affected' }, displayName: 'Research' },
        ] }));
        await dispatchConnectedServiceCredentialHealthNotificationForTargetsAsync({
            settings, expoPushSender: { sendToAllDevicesAsync }, listQualifiedConnectedAccounts,
            targets: ['health-foreign-one', 'health-foreign-two'].map(sessionId => ({ sessionId, sessionTitle: `Title of ${sessionId}` })),
            source: { serviceId: 'acme.custom/service', profileId: 'affected', status: 'reconnect_required' },
            dedupeWindowMs: 0,
        });
        expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(1);
        expect(listQualifiedConnectedAccounts).toHaveBeenCalledExactlyOnceWith({ accounts: [
            { service: { pluginId: 'acme.custom', localId: 'service' }, accountId: 'affected' },
        ] });
        // The account leads, not one of its Sessions; the tap still opens a Session that shows it.
        expect(sendToAllDevicesAsync).toHaveBeenCalledWith(expect.not.stringContaining('Title of'), expect.any(String),
            expect.objectContaining({ sessionId: 'health-foreign-one', serviceId: 'acme.custom/service', profileLabel: 'Research' }), expect.anything());
    });

    it('names the Session when it is the only one on the account', async () => {
        const sendToAllDevicesAsync = vi.fn(async () => true);
        await dispatchConnectedServiceCredentialHealthNotificationForTargetsAsync({
            settings, expoPushSender: { sendToAllDevicesAsync }, listQualifiedConnectedAccounts: createAccountReader([]),
            targets: [{ sessionId: 'health-single', sessionTitle: 'Fix the parser' }],
            source: { serviceId: 'acme.custom/service', profileId: 'affected', status: 'reconnect_required' },
            dedupeWindowMs: 0,
        });
        expect(sendToAllDevicesAsync).toHaveBeenCalledExactlyOnceWith('Fix the parser', expect.any(String),
            expect.objectContaining({ sessionId: 'health-single' }), expect.anything());
    });

    it('does not read account summaries when health delivery has no enabled channel', async () => {
        setActiveAccountSettingsSnapshot({ settings, source: 'network', settingsVersion: 2, loadedAtMs: 2,
            settingsSecretsReadKeys: [], notificationChannelCatalog: {
                status: 'ready', revision: 2, diagnostics: [], channels: [],
            } });
        const listQualifiedConnectedAccounts = createAccountReader([{ profileId: 'affected', displayName: 'Research' }]);
        const sendToAllDevicesAsync = vi.fn(async () => true);
        await dispatchConnectedServiceCredentialHealthNotificationForTargetsAsync({
            settings, listQualifiedConnectedAccounts, expoPushSender: { sendToAllDevicesAsync },
            targets: [{ sessionId: 'disabled-health-one' }, { sessionId: 'disabled-health-two' }],
            source: { serviceId: 'acme.custom/service', profileId: 'affected', status: 'reconnect_required' },
        });
        expect(listQualifiedConnectedAccounts).not.toHaveBeenCalled();
        expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    });

    it('does not read account summaries for a duplicate suppressed health delivery', async () => {
        const listQualifiedConnectedAccounts = createAccountReader([{ profileId: 'affected', displayName: 'Research' }]);
        const sendToAllDevicesAsync = vi.fn(async () => true);
        const request = { settings, expoPushSender: { sendToAllDevicesAsync }, listQualifiedConnectedAccounts,
            targets: [{ sessionId: 'duplicate-health' }],
            source: { serviceId: 'acme.custom/service', profileId: 'affected', status: 'reconnect_required' as const },
            nowMs: () => 1000,
        };
        await dispatchConnectedServiceCredentialHealthNotificationForTargetsAsync(request);
        await dispatchConnectedServiceCredentialHealthNotificationForTargetsAsync({ ...request, targets: [{ sessionId: 'duplicate-health-other' }] });
        expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(1);
        expect(listQualifiedConnectedAccounts).toHaveBeenCalledTimes(1);
    });

    it('names no Session when none uses the account right now', async () => {
        const listQualifiedConnectedAccounts = createAccountReader([{ profileId: 'affected', displayName: 'Research' }]);
        const sendToAllDevicesAsync = vi.fn(async (_title: string, _body: string, _data: unknown) => true);
        await dispatchConnectedServiceCredentialHealthNotificationForTargetsAsync({
            settings, expoPushSender: { sendToAllDevicesAsync }, listQualifiedConnectedAccounts, targets: [],
            source: { serviceId: 'acme.custom/service', profileId: 'affected', status: 'reconnect_required' },
            dedupeWindowMs: 0,
        });
        expect(sendToAllDevicesAsync).toHaveBeenCalledOnce();
        const [, body, data] = sendToAllDevicesAsync.mock.calls[0]!;
        expect(body).toContain('Research');
        expect(data).toMatchObject({ profileId: 'affected', status: 'reconnect_required' });
        expect((data as { sessionId?: string }).sessionId).toBeUndefined();
    });

    it.each(['copied identifiers', 'lookup failure'] as const)('delivers neutral account names for %s', async (scenario) => {
        const sendToAllDevicesAsync = vi.fn(async (_title: string, _body: string) => true);
        const readAccounts = createAccountReader([
            { profileId: 'from-internal', displayName: 'from-internal' },
            { profileId: 'to-internal', displayName: 'provider-internal', providerAccountId: 'provider-internal' },
        ]);
        const listQualifiedConnectedAccounts: ConnectedServiceNotificationAccountReader = async (input) => {
            if (scenario === 'lookup failure') throw new Error('profile transport unavailable');
            return readAccounts(input);
        };
        await dispatchConnectedServiceAccountSwitchNotificationAsync({
            settings, expoPushSender: { sendToAllDevicesAsync }, listQualifiedConnectedAccounts,
            accountUsageStore: createProviderAccountUsageStore(),
            runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
            source: { sessionId: `switch-${scenario}`, serviceId: 'openai-codex', groupId: 'main',
                fromProfileId: 'from-internal', toProfileId: 'to-internal', reason: 'usage_limit' },
            dedupeWindowMs: 0,
        });
        await dispatchConnectedServiceCredentialHealthNotificationAsync({
            settings, expoPushSender: { sendToAllDevicesAsync }, listQualifiedConnectedAccounts,
            source: { sessionId: `health-${scenario}`, serviceId: 'openai-codex',
                profileId: 'to-internal', status: 'reconnect_required' },
            dedupeWindowMs: 0,
        });
        expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(2);
        for (const [title, body] of sendToAllDevicesAsync.mock.calls) {
            expect(`${title} ${body}`).toContain('Connected account');
            expect(`${title} ${body}`).not.toMatch(/from-internal|to-internal|provider-internal|openai-codex/);
        }
    });

    it('dispatches the preventive copy for a preemptive soft-threshold switch', async () => {
        const sendToAllDevicesAsync = vi.fn(async () => { return true; });
        const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();

        await dispatchConnectedServiceAccountSwitchNotificationAsync({
            settings,
            expoPushSender: { sendToAllDevicesAsync },
            settingsSecretsReadKeys: [],
            accountUsageStore: createProviderAccountUsageStore(),
            runtimeQuotaSnapshots,
            listQualifiedConnectedAccounts: createAccountReader([
                    { profileId: 'primary', status: 'connected' as const, providerEmail: 'main@example.test' },
                    { profileId: 'backup', status: 'connected' as const, providerEmail: 'backup@example.test' },
                ]),
            source: {
                sessionId: 'session-soft',
                sessionTitle: 'Refactor billing',
                serviceId: 'openai-codex',
                groupId: 'main',
                fromProfileId: 'primary',
                toProfileId: 'backup',
                reason: 'soft_threshold',
            },
            nowMs: () => 2_000,
            dedupeWindowMs: 0,
        });

        expect(sendToAllDevicesAsync).toHaveBeenCalledWith(
            'Refactor billing',
            expect.any(String),
            expect.objectContaining({ sessionId: 'session-soft', reason: 'soft_threshold' }),
            expect.anything(),
        );
    });

    it('suppresses external notifications for user-performed manual switches', async () => {
        const sendToAllDevicesAsync = vi.fn(async () => { return true; });
        const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();

        await dispatchConnectedServiceAccountSwitchNotificationAsync({
            settings,
            expoPushSender: { sendToAllDevicesAsync },
            settingsSecretsReadKeys: [],
            accountUsageStore: createProviderAccountUsageStore(),
            runtimeQuotaSnapshots,
            listQualifiedConnectedAccounts: createAccountReader([
                    { profileId: 'primary', status: 'connected' as const, providerEmail: 'main@example.test' },
                    { profileId: 'backup', status: 'connected' as const, providerEmail: 'backup@example.test' },
                ]),
            source: {
                sessionId: 'session-manual',
                sessionTitle: 'Manual switch',
                serviceId: 'openai-codex',
                groupId: 'main',
                fromProfileId: 'primary',
                toProfileId: 'backup',
                reason: 'manual',
            },
            nowMs: () => 2_000,
            dedupeWindowMs: 0,
        });

        expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    });

    it('suppresses external notifications for predictive fanout maintenance switches', async () => {
        const sendToAllDevicesAsync = vi.fn(async () => { return true; });
        const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();

        await dispatchConnectedServiceAccountSwitchNotificationAsync({
            settings,
            expoPushSender: { sendToAllDevicesAsync },
            settingsSecretsReadKeys: [],
            accountUsageStore: createProviderAccountUsageStore(),
            runtimeQuotaSnapshots,
            listQualifiedConnectedAccounts: createAccountReader([
                    { profileId: 'primary', status: 'connected' as const, providerEmail: 'main@example.test' },
                    { profileId: 'backup', status: 'connected' as const, providerEmail: 'backup@example.test' },
                ]),
            source: {
                sessionId: 'session-fanout',
                sessionTitle: 'Implement auth fanout',
                serviceId: 'openai-codex',
                groupId: 'main',
                fromProfileId: 'primary',
                toProfileId: 'backup',
                reason: 'same_provider_account_exhausted',
            },
            nowMs: () => 2_000,
            dedupeWindowMs: 0,
        });

        expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    });
});
