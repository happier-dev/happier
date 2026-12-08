import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    accountSettingsParse,
    FeaturesResponseSchema,
} from '@happier-dev/protocol';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import {
    resetActiveAccountSettingsSnapshotForTests,
    setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { PinnedHttpStreamResponse } from '@/network/pinnedHttp';

const mcpState = vi.hoisted(() => ({
    fetchFeaturesCalls: 0,
    capturedResolveFeatures: null as null | (() => Promise<unknown>),
}));

vi.mock('@/features/serverFeaturesClient', async (original) => ({
    ...await original<typeof import('@/features/serverFeaturesClient')>(),
    fetchServerFeaturesSnapshot: vi.fn(async () => {
        mcpState.fetchFeaturesCalls += 1;
        return {
            status: 'ready' as const,
            provenance: 'authenticated' as const,
            features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
        };
    }),
}));

vi.mock('@/session/actions/createCliActionExecutorFromCredentials', async (original) => {
    const mod = await original<typeof import('@/session/actions/createCliActionExecutorFromCredentials')>();
    return {
        ...mod,
        createCliActionExecutorFromCredentials: (params: Record<string, unknown>) => {
            mcpState.capturedResolveFeatures = params.resolveServerFeaturesSnapshot as () => Promise<unknown>;
            return { execute: vi.fn(async () => ({ ok: true, result: {} })) };
        },
    };
});

import { dispatchActivityNotificationAsync as dispatchActivityNotification } from './dispatchActivityNotification';
import { createExternalMcpServer } from '@/mcp/createExternalMcpServer';

afterEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
    mcpState.fetchFeaturesCalls = 0;
    mcpState.capturedResolveFeatures = null;
});

describe('CLI Pass 3 Notifications & External MCP W21-C cost contracts', () => {
    it('dispatches independent webhook channels concurrently (maxInFlight >= 2)', async () => {
        const settings = accountSettingsParse({
            attentionDeliveryPolicyV1: { v: 1, channels: { webhook: { enabled: true } } },
        });
        const webhookChannels = Array.from({ length: 4 }, (_, i) =>
            NotificationChannelRecordV1Schema.parse({
                v: 1,
                kind: 'webhook',
                id: `wh-${i + 1}`,
                topics: {},
                url: `https://receiver-${i + 1}.example/hook`,
                signingSecretRef: null,
            }),
        );
        setActiveAccountSettingsSnapshot({
            settings,
            source: 'network',
            rawSettings: {},
            settingsVersion: 1,
            loadedAtMs: 1,
            settingsSecretsReadKeys: [],
            scopeKey: 'w21c-webhook-concurrent',
            notificationChannelCatalog: {
                status: 'ready',
                revision: 1,
                diagnostics: [],
                channels: webhookChannels,
            },
        });

        let inFlight = 0;
        let maxInFlight = 0;
        let arrived = 0;
        let releaseBarrier!: () => void;
        const barrier = new Promise<void>((resolve) => {
            releaseBarrier = resolve;
        });

        const resolveAddresses = vi.fn(async () => ['93.184.216.34']);
        const openPinnedStream = vi.fn(async (): Promise<PinnedHttpStreamResponse> => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            arrived += 1;
            if (arrived >= 2) releaseBarrier();
            await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 60))]);
            inFlight -= 1;
            return { status: 200, headers: {}, contentLength: 0, read: async () => null, cancel() {} };
        });

        const outcome = await dispatchActivityNotification({
            settings,
            pluginNotifications: null,
            event: { topic: 'notify_me', message: 'Concurrent delivery check' },
            webhookNetwork: { resolveAddresses, openPinnedStream },
        });

        expect(outcome.attemptedChannels).toBe(4);
        expect(outcome.deliveredChannels).toBe(4);
        expect(maxInFlight).toBeGreaterThanOrEqual(2);
    });

    it('dispatches independent plugin notification channels concurrently (maxInFlight >= 2)', async () => {
        const settings = accountSettingsParse({});
        setActiveAccountSettingsSnapshot({
            settings,
            source: 'network',
            rawSettings: {},
            settingsVersion: 1,
            loadedAtMs: 1,
            settingsSecretsReadKeys: [],
            scopeKey: 'w21c-plugin-concurrent',
            notificationChannelCatalog: {
                status: 'ready',
                revision: 1,
                diagnostics: [],
                channels: [],
            },
        });

        let inFlight = 0;
        let maxInFlight = 0;
        let arrived = 0;
        let releaseBarrier!: () => void;
        const barrier = new Promise<void>((resolve) => {
            releaseBarrier = resolve;
        });

        const pluginNotifications = {
            availableHostChannels: async () => [
                { value: 'plug-1', kind: 'plugin', label: 'P1', destinationSetup: false },
                { value: 'plug-2', kind: 'plugin', label: 'P2', destinationSetup: false },
                { value: 'plug-3', kind: 'plugin', label: 'P3', destinationSetup: false },
            ],
            sendHostNotification: vi.fn(async () => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                arrived += 1;
                if (arrived >= 2) releaseBarrier();
                await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 60))]);
                inFlight -= 1;
                return true;
            }),
        };

        const outcome = await dispatchActivityNotification({
            settings,
            pluginNotifications: pluginNotifications as any,
            event: { topic: 'notify_me', message: 'Concurrent plugin check' },
        });

        expect(outcome.attemptedChannels).toBe(3);
        expect(outcome.deliveredChannels).toBe(3);
        expect(maxInFlight).toBeGreaterThanOrEqual(2);
    });

    it('createExternalMcpServer reuses supplied ready serverFeaturesSnapshot without redundant HTTP fetches (3 -> 0)', async () => {
        const readySnapshot = {
            status: 'ready' as const,
            provenance: 'authenticated' as const,
            features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
        };

        createExternalMcpServer({
            credentials: {
                token: 'pat-token',
                credentialProvenance: 'api_token',
                encryption: null,
            },
            serverFeaturesSnapshot: readySnapshot,
        });

        expect(mcpState.capturedResolveFeatures).not.toBeNull();
        const r1 = await mcpState.capturedResolveFeatures!();
        const r2 = await mcpState.capturedResolveFeatures!();
        const r3 = await mcpState.capturedResolveFeatures!();

        expect(r1).toBe(readySnapshot);
        expect(r2).toBe(readySnapshot);
        expect(r3).toBe(readySnapshot);
        expect(mcpState.fetchFeaturesCalls).toBe(0);
    });
});
