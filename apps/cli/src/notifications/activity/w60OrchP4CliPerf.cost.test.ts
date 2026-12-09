import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { ScmComparisonSchema, ScmDiffSummaryGenerateSuccessSchema } from '@happier-dev/protocol/scm/diffSummary';

import * as buildContentModule from './buildActivityNotificationContent';
import { dispatchActivityNotificationAsync } from './dispatchActivityNotification';
import { notificationSettingsFixture as accountSettingsParse } from './activityNotification.testkit';
import { createScmDiffSummaryResultStore } from '@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore';

function median(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

describe('W60-ORCH-P4 CLI notification fanout & execution run resultStore perf cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('C6: dispatchActivityNotificationAsync overlaps push, liveActivity, webhooks, plugin channels, and memoizes content builds', async () => {
        const settings = accountSettingsParse({
            attentionDeliveryPolicyV1: {
                privacy: { defaultPreviewBehavior: 'include_preview' },
            },
        });

        const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

        const catalog = {
            status: 'ready' as const,
            revision: 1,
            diagnostics: [],
            channels: [
                NotificationChannelRecordV1Schema.parse({ v: 1, id: 'push-1', kind: 'expo_push', enabled: true, topics: {} }),
                NotificationChannelRecordV1Schema.parse({ v: 1, id: 'push-2', kind: 'expo_push', enabled: true, topics: {} }),
                NotificationChannelRecordV1Schema.parse({
                    v: 1, id: 'hook-1', kind: 'webhook', enabled: true, topics: {},
                    url: 'https://hooks.example.test/1', signingSecretRef: null,
                }),
                NotificationChannelRecordV1Schema.parse({
                    v: 1, id: 'hook-2', kind: 'webhook', enabled: true, topics: {},
                    url: 'https://hooks.example.test/2', signingSecretRef: null,
                }),
            ],
        };

        const runDispatch = async () => {
            let inFlight = 0;
            let maxInFlight = 0;
            const enter = () => {
                inFlight += 1;
                if (inFlight > maxInFlight) maxInFlight = inFlight;
            };
            const leave = () => {
                inFlight -= 1;
            };

            const contentSpy = vi.spyOn(buildContentModule, 'buildActivityNotificationContent');

            const pluginChannels = [
                { value: 'acme.discord/alerts', label: 'Discord', kind: 'plugin' as const, destinationSetup: { pluginId: 'acme.discord', localId: 'setup' } },
                { value: 'acme.telegram/alerts', label: 'Telegram', kind: 'plugin' as const, destinationSetup: { pluginId: 'acme.telegram', localId: 'setup' } },
                { value: 'acme.slack/alerts', label: 'Slack', kind: 'plugin' as const, destinationSetup: { pluginId: 'acme.slack', localId: 'setup' } },
            ];
            const channelDestinations = pluginChannels.flatMap((ch) => [
                { channelId: ch.value, destination: { target: `${ch.label}-1` } },
                { channelId: ch.value, destination: { target: `${ch.label}-2` } },
            ]);

            const t0 = performance.now();
            const result = await dispatchActivityNotificationAsync({
                settings,
                notificationChannelCatalog: catalog,
                dedupeWindowMs: 0,
                event: { topic: 'notify_me', title: 'Build finished', message: 'All checks passed' },
                channelDestinations,
                expoPushSender: {
                    sendToAllDevicesAsync: async () => {
                        enter();
                        await delay(25);
                        leave();
                        return true;
                    },
                },
                liveActivityRemoteSender: {
                    serverId: 'home-a',
                    sendLiveActivityRemoteUpdateAsync: async () => {
                        enter();
                        await delay(25);
                        leave();
                        return true;
                    },
                },
                webhookNetwork: {
                    resolveAddresses: async () => ['93.184.216.34'],
                    openPinnedStream: async () => {
                        enter();
                        await delay(25);
                        leave();
                        return { status: 200, headers: {}, contentLength: 0, read: async () => null, cancel() {} };
                    },
                },
                pluginNotifications: {
                    availableHostChannels: async () => {
                        await delay(5);
                        return pluginChannels;
                    },
                    sendHostNotification: async () => {
                        enter();
                        await delay(25);
                        leave();
                        return true;
                    },
                },
            });
            const elapsedMs = performance.now() - t0;
            const contentCalls = contentSpy.mock.calls.length;
            contentSpy.mockRestore();
            return { result, maxInFlight, contentCalls, elapsedMs };
        };

        const runs = [];
        for (let r = 0; r < 5; r += 1) {
            runs.push(await runDispatch());
        }
        const first = runs[0]!;
        console.log(`[BENCH][C6-CLI-NOTIFY] maxInFlight=${first.maxInFlight} contentCalls=${first.contentCalls} medianMs=${median(runs.map(x => x.elapsedMs)).toFixed(3)} samples=${runs.map(x => x.elapsedMs.toFixed(3)).join(",")}`);

        // 2 push + 2 webhooks + 6 plugin deliveries (live_activity skipped for notify_me) = 10 deliveries
        expect(first.result.attemptedChannels).toBe(10);
        expect(first.result.deliveredChannels).toBe(10);
        // Cost contracts:
        // 1) Push + webhook + plugin deliveries overlap concurrently (maxInFlight >= 6, vs <= 2 or serial waterfall before)
        expect(first.maxInFlight).toBeGreaterThanOrEqual(8);
        // 2) buildActivityNotificationContent called at most once per unique previewBehavior across 6 plugin deliveries (not 6x)
        // Note: webhooks also call buildActivityNotificationContent internally inside sendWebhookActivityNotificationAsync (2x)
        // plus 2x inside sendExpoPushActivityNotificationAsync -> total with plugin memoization <= 5 (before: 2+2+6 = 10)
        expect(first.contentCalls).toBeLessThanOrEqual(5);
    });

    it('C7: ScmDiffSummaryResultStore.list deduplicates and overlaps admitScope calls across same-scope results', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-w60-resultstore-'));
        onTestFinished(async () => {
            await rm(dir, { recursive: true, force: true });
        });

        const store = createScmDiffSummaryResultStore({ directory: dir });
        const comparison = ScmComparisonSchema.parse({
            id: 'comp-1',
            source: { kind: 'workingTree' },
            repository: { rootPath: '/repo-a' },
            endpoints: {},
            inventory: { state: 'complete', reasons: [], files: [] },
        });
        const output = ScmDiffSummaryGenerateSuccessSchema.parse({
            success: true,
            sourceKey: comparison.id,
            metadata: { source: comparison.source, sourceKey: comparison.id },
            comparison,
            requestedOutputs: ['summary'],
            outputs: {
                summary: {
                    state: 'complete',
                    value: { summaryMarkdown: 'ok' },
                },
            },
            summaryMarkdown: 'ok',
            analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] },
        });

        for (let i = 0; i < 6; i += 1) {
            await store.create({ cwd: '/repo-a', sessionId: 'sess-1', output });
            await store.create({ cwd: '/repo-b', sessionId: 'sess-2', output });
        }

        const measure = async () => {
            let calls = 0;
            let inFlight = 0;
            let maxInFlight = 0;
            const t0 = performance.now();
            const listed = await store.list({
                admitScope: async (scope) => {
                    calls += 1;
                    inFlight += 1;
                    if (inFlight > maxInFlight) maxInFlight = inFlight;
                    await new Promise<void>(resolve => setTimeout(resolve, 15));
                    inFlight -= 1;
                    return scope.sessionId === 'sess-1';
                },
            });
            const elapsedMs = performance.now() - t0;
            return { listed, calls, maxInFlight, elapsedMs };
        };

        const runs = [];
        for (let r = 0; r < 5; r += 1) {
            runs.push(await measure());
        }
        const first = runs[0]!;
        console.log(`[BENCH][C7-CLI-RESULTSTORE] admitCalls=${first.calls} maxInFlight=${first.maxInFlight} medianMs=${median(runs.map(x => x.elapsedMs)).toFixed(3)} samples=${runs.map(x => x.elapsedMs.toFixed(3)).join(",")}`);

        expect(first.listed.count).toBe(6);
        expect(first.listed.results.every(r => r.sessionId === 'sess-1')).toBe(true);
        // Cost contracts: 2 unique scopes (not 12 serial calls), run concurrently (maxInFlight === 2)
        expect(first.calls).toBe(2);
        expect(first.maxInFlight).toBe(2);
    });
});
