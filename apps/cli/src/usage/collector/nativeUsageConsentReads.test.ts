import fs from 'node:fs';
import fsPromises, { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { AccountProfileResponseSchema } from '@happier-dev/protocol/account/profile';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, UsageNativeEventIngestBatchRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createExternalSessionObservationDaemonProjection } from '@/api/session/external/leases/createExternalSessionObservationDaemonProjection';
import { configuration } from '@/configuration';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createNativeUsageDaemonRuntime } from './nativeUsageDaemonRuntime';

/** Record every file this process opens, through any builtin entry point, while the real file is still read. */
function recordFileReads() {
    const paths: string[] = [];
    const restore: Array<() => void> = [];
    const record = (owner: object, names: readonly string[]) => {
        for (const name of names) {
            const original: unknown = Reflect.get(owner, name);
            if (typeof original !== 'function') throw new Error(`Missing filesystem entry point ${name}`);
            Reflect.set(owner, name, new Proxy(original, {
                apply(target, self, args: unknown[]) {
                    paths.push(String(args[0]));
                    return Reflect.apply(target, self, args);
                },
            }));
            restore.push(() => { Reflect.set(owner, name, original); });
        }
    };
    record(fs, ['open', 'openSync', 'readFile', 'readFileSync', 'createReadStream', 'copyFile', 'copyFileSync']);
    record(fsPromises, ['open', 'readFile', 'copyFile']);
    syncBuiltinESMExports();
    return { paths, restore() { restore.forEach(run => run()); syncBuiltinESMExports(); } };
}

it('opens no history file before consent, and then only the files of the source that was allowed', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-native-consent-'));
    const [codexHome, claudeHome] = [join(directory, 'codex'), join(directory, 'claude')];
    vi.stubEnv('CODEX_HOME', codexHome);
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', claudeHome);
    const timestamp = '2026-12-20T10:00:00.000Z';
    const histories = {
        codex: join(codexHome, 'sessions', 'rollout-private-codex.jsonl'),
        claude: join(claudeHome, 'projects', 'private-project', 'private-claude.jsonl'),
    };
    for (const path of Object.values(histories)) await mkdir(dirname(path), { recursive: true });
    await writeFile(histories.codex, [
        { type: 'session_meta', timestamp, payload: { id: 'private-thread' } },
        { type: 'token_usage_record', timestamp, payload: { thread_id: 'private-thread', response_id: 'one', model: 'gpt-5.4',
            usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20 } } },
    ].map(record => `${JSON.stringify(record)}\n`).join(''));
    await writeFile(histories.claude, `${JSON.stringify({ type: 'assistant', sessionId: 'private-session', uuid: 'record', timestamp,
        message: { id: 'inference', model: 'claude-sonnet-4-5', usage: { input_tokens: 10, output_tokens: 5 } } })}\n`);

    const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        runtimeOptions: { pluginIds: ['happier.agent.codex', 'happier.agent.claude'] } });
    const observation = createExternalSessionObservationDaemonProjection({
        publishField: async () => {}, watchFile: () => () => {}, watchTopologyDirectory: () => () => {},
    });
    const profile = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: AccountProfileResponseSchema.parse({ id: 'account' }) });
    const features = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(FeaturesResponseSchema.parse({ features: {},
        capabilities: { server: { usageAnalytics: { version: 1, eventsIngest: { path: '/v2/usage-events' }, query: { path: '/v2/usage/query' },
            legacy: { usageReportsPath: '/v2/usage-reports', usageQueryPath: '/v1/usage/query' } } } } })));
    const published: unknown[] = [];
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        const path = new URL(url).pathname;
        if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [], externalIdentities: [] } };
        if (path !== USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) throw new Error('Unexpected capture HTTP request');
        const { events } = UsageNativeEventIngestBatchRequestSchema.parse(body);
        published.push(...events);
        return { status: 200, data: { acknowledgedCount: events.length } };
    });
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
    const createRuntime = async () => createNativeUsageDaemonRuntime({
        authority: { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' },
        installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://native-consent.test', token, observation,
        storage: await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') }),
        waitForExternalSessionIdentityBackfill: async () => true,
        readCredentials: async () => ({ token, encryption: null }), budgetRegistry: new ExecutionBudgetRegistry(),
    });
    // By file name: discovery and the reader may spell the same folder differently once links are resolved.
    const names = new Map(Object.entries(histories).map(([agent, path]) => [basename(path), agent]));
    const reads = recordFileReads();
    const opened = () => [...new Set(reads.paths.flatMap(path => names.get(basename(path)) ?? []))];
    let runtime = await createRuntime();
    try {
        // Unconsented sources stay unread through start, discovery, a refresh, a declined consent and a daemon restart.
        const found = await runtime.owner.service.discover();
        const source = (agent: string) => found.find(row => row.agent.pluginId === `happier.agent.${agent}`)!;
        expect([source('codex'), source('claude')]).toMatchObject([{ status: 'found', consent: 'disabled' }, { status: 'found', consent: 'disabled' }]);
        await runtime.owner.service.discover();
        await runtime.owner.service.setConsent(source('codex').sourceId, false);
        await runtime.flushPending();
        await runtime.dispose();
        runtime = await createRuntime();
        await runtime.owner.service.get();
        await runtime.flushPending();
        expect(opened()).toEqual([]);
        expect(published).toEqual([]);

        // The same recorder sees the allowed source's file, and still not the other one's.
        await runtime.owner.service.discover();
        await runtime.owner.service.setConsent(source('codex').sourceId, true);
        await runtime.flushPending();
        expect(published).toMatchObject([{ tokens: { total: 20 } }]);
        expect(opened()).toEqual(['codex']);
    } finally {
        reads.restore();
        await runtime.dispose(); await observation.dispose(); await admitted.dispose();
        profile.mockRestore(); features.mockRestore(); post.mockRestore(); vi.unstubAllEnvs();
        await rm(directory, { recursive: true, force: true });
    }
});
