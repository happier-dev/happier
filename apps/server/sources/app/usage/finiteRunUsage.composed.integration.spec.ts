import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { AgentExternalSessionSource, AgentExternalSessionsContribution, AgentExternalSessionsManagedEndpointRead } from '@happier-dev/plugin-sdk/sessions/external';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES, isBundledAgentId } from '@happier-dev/agents/agent-ids';
import { USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, UsageAnalyticsQueryRequestSchema, UsageEventHttpIngestRequestSchema, UsageNativeEventIngestBatchRequestSchema, UsageNativeAccountingSubjectSchema, readUsageAccountingMetadata } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readAccountIdFromToken } from '../../../../cli/src/cloud/decodeJwtPayload';
import * as deviceStorage from '../../../../cli/src/daemon/deviceLocalSecretStorage';
import { ExecutionBudgetRegistry } from '../../../../cli/src/daemon/executionBudget/ExecutionBudgetRegistry';
import { createNativeUsageCollector } from '../../../../cli/src/usage/collector/nativeUsageCollector';
import { createNativeUsageCaptureStore } from '../../../../cli/src/usage/collector/nativeUsageCaptureState';
import { createUsageObservationPublisher } from '../../../../cli/src/usage/createUsageObservationPublisher';
import { createUnavailablePluginServices } from '../../../../cli/src/plugins/runtime/invocation/services/unavailable';
import { createClaudeExternalSessionsContribution } from '../../../../../packages/plugins/claude/src/agent/surfaces/sessions/external/contribution';
import { createCodexExternalSessionsContribution } from '../../../../../packages/plugins/codex/src/agent/surfaces/sessions/external/contribution';
import { createOpenCodeExternalSessionsContribution } from '../../../../../packages/plugins/opencode/src/agent/surfaces/sessions/external/contribution';
import { createPiExternalSessionsContribution } from '../../../../../packages/plugins/pi/src/agent/externalSessions/contribution';
import { configuration, reloadConfiguration } from '../../../../cli/src/configuration';
import { withClaudeEngine } from '../../../../cli/src/testkit/engines/claude';
import { withOpenCodeEngine } from '../../../../cli/src/testkit/engines/opencode';
import { withPiEngine } from '../../../../cli/src/testkit/engines/pi';
import { withCodexEngine } from '../../../../cli/src/testkit/engines/codex';
import { startRun } from '../../../../cli/src/testkit/engines/host';
import type { SimulatedEngine, VendorUse, WithSimulatedEngine } from '../../../../cli/src/testkit/engines/types';
import { finishUsageCountDiscovery, querySettledUsage } from './counted/usageCount.testkit';
import { ingestNativeUsageEvents, ingestUsageEvent } from './ingestUsageEvent';
import { deleteNativeUsageHistory } from './usageWriteService';

// The fixture runs the host in-process. Its separate Machine control port prepares a fresh requester home.
const requestRequesterHome = vi.hoisted(() => vi.fn<
    typeof import('../../../../cli/src/daemon/controlClient').requestExecutionRunConnectedServicesMaterialization
>());
vi.mock('../../../../cli/src/daemon/controlClient', async importOriginal => ({
    ...await importOriginal<typeof import('../../../../cli/src/daemon/controlClient')>(),
    requestExecutionRunConnectedServicesMaterialization: requestRequesterHome,
    releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

vi.mock('node:os', async importOriginal => {
    const actual = await importOriginal<typeof import('node:os')>();
    return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: actual.tmpdir() }) };
});

let harness: LightSqliteHarness;
let cliHome: string;
beforeAll(async () => {
    cliHome = await mkdtemp(join(tmpdir(), 'happier-finite-run-cli-'));
    vi.stubEnv('HAPPIER_HOME_DIR', cliHome);
    reloadConfiguration();
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-finite-run-usage-', initAuth: false });
    await finishUsageCountDiscovery();
}, 120_000);
afterAll(async () => {
    await harness.close();
    vi.unstubAllEnvs();
    reloadConfiguration();
    await rm(cliHome, { recursive: true, force: true });
});

async function withUsageHome(label: string, run: (home: {
    accountId: string; machineId: string; url: string;
}) => Promise<void>) {
    const { id: accountId } = await db.account.create({ data: { publicKey: label } });
    const { id: machineId } = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}' } });
    const writes: Promise<void>[] = [];
    // The local HTTP listener stands in for transport authentication and routing.
    // The Run's real publisher sends to the real Home write owner and database.
    const server = createServer((request, response) => {
        if (request.url !== '/v2/usage-events') {
            response.writeHead(404).end();
            return;
        }
        writes.push((async () => {
            const bearer = request.headers.authorization;
            const requester = bearer?.startsWith('Bearer ') ? readAccountIdFromToken(bearer.slice(7)) : null;
            if (!requester || !await db.account.findUnique({ where: { id: requester } })) {
                response.writeHead(403).end();
                return;
            }
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(Buffer.from(chunk));
            const parsed = UsageEventHttpIngestRequestSchema.parse(JSON.parse(Buffer.concat(chunks).toString()));
            if (parsed.subject?.kind !== 'account_runtime') throw new Error('Expected account runtime usage');
            const result = await ingestUsageEvent(requester, parsed);
            response.writeHead(result.status, { 'content-type': 'application/json' }).end(JSON.stringify(result.body));
            expect(result.status).toBe(200);
        })().catch(error => {
            response.writeHead(500).end();
            throw error;
        }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        await run({ accountId, machineId, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await Promise.all(writes);
    }
}

type History = {
    source: AgentExternalSessionSource;
    contribution: AgentExternalSessionsContribution;
    managedEndpointRead?: AgentExternalSessionsManagedEndpointRead;
};

const engines = [
    { name: 'Claude', withEngine: withClaudeEngine, history: ({ cwd }) => ({
        source: { kind: 'claudeConfig', configDir: cwd },
        contribution: createClaudeExternalSessionsContribution({ env: { CLAUDE_CONFIG_DIR: cwd } }),
    }) },
    { name: 'Codex', withEngine: withCodexEngine, history: ({ cwd }) => ({
        source: { kind: 'codexHome', home: 'user', homePath: cwd },
        contribution: createCodexExternalSessionsContribution({ env: { CODEX_HOME: cwd } }),
    }) },
    { name: 'Pi', withEngine: withPiEngine, history: ({ cwd }) => ({
        source: { kind: 'piAgentDir', agentDir: cwd },
        contribution: createPiExternalSessionsContribution({ env: { PI_CODING_AGENT_DIR: cwd } }),
    }) },
    { name: 'OpenCode', withEngine: withOpenCodeEngine, history: (engine) => ({
        source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096' },
        contribution: createOpenCodeExternalSessionsContribution({ env: {} }),
        managedEndpointRead: engine.vendor.readHistory,
    }) },
] satisfies Array<{ name: string; withEngine: WithSimulatedEngine; history(engine: SimulatedEngine): History }>;

async function startCapture(engine: SimulatedEngine, history: History, home: { accountId: string; machineId: string }) {
    const { source, contribution, managedEndpointRead } = history;
    if (!isBundledAgentId(engine.agentId)) throw new Error(`Unexpected fixture Agent: ${engine.agentId}`);
    const agent = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[engine.agentId];
    const authority = { serverId: configuration.activeServerId, accountId: home.accountId, machineId: home.machineId };
    const storage = await deviceStorage.readOrCreateDeviceLocalSecretStorage({ path: configuration.deviceLocalSecretKeyFile });
    const descriptor = { agent, source, root: engine.cwd, sourceKey: engine.cwd, supported: true };
    let notifyHistoryChange: (() => void) | undefined;
    const collector = createNativeUsageCollector({
        authority, storage, store: createNativeUsageCaptureStore({ authority, storage, path: join(engine.cwd, 'capture.sealed') }),
        budgetRegistry: new ExecutionBudgetRegistry(),
        discoverSources: async () => [descriptor],
        resolveRoot: async () => descriptor,
        readAccounting: (capture, signal) => contribution.readAccounting!({
            source: capture.source, cursor: capture.cursor, signal,
            deadlineAtMs: Date.now() + 30_000, maxSerializedBytes: 100_000,
            managedEndpointRead: managedEndpointRead ?? (async () => { throw new Error('Unexpected managed endpoint read'); }),
            exec: createUnavailablePluginServices().exec,
            ripgrep: { async run() { throw new Error('Unexpected ripgrep call'); } },
        }),
        subscribeSource: async (_source, onChange) => {
            notifyHistoryChange = onChange;
            return { dispose() { notifyHistoryChange = undefined; } };
        },
        // Project mapping calls an Account service. This fixture has one workspace and tests the usage write path.
        beginProjectResolution: () => ({ page: () => async ({ rootPath }) => {
            expect(rootPath).toBe(engine.cwd);
            return { projectKey: 'fixture-project' };
        } }),
        publishNativeBatch: createUsageObservationPublisher({
            token: 'fixture', apiServerUrl: 'https://home.test', emitUsageEvent: () => null,
            async postJson({ path, body }) {
                expect(path).toBe(USAGE_NATIVE_EVENT_INGEST_BATCH_PATH);
                const batch = UsageNativeEventIngestBatchRequestSchema.parse(JSON.parse(JSON.stringify(body)));
                const data = await ingestNativeUsageEvents(home.accountId, batch.events, () => false, batch.sourceCoverage);
                expect(data.failure).toBeUndefined();
                return { ok: true, data };
            },
        }).publishNativeBatch,
        async deleteHistory(capture, dateRange) {
            const result = await deleteNativeUsageHistory(home.accountId, {
                machineId: home.machineId, sourceRootKey: capture.sourceId, dateRange,
            });
            if (!result.ok) throw new Error('Native capture delete was refused');
            return { success: true, deletedEventCount: result.deletedEventCount };
        },
    });
    const [capture] = await collector.discover();
    if (!capture) throw new Error('Native usage source unavailable');
    return { collector, sourceId: capture.sourceId, notifyHistoryChange: () => notifyHistoryChange?.() };
}

async function reply(engine: SimulatedEngine, home: { accountId: string; machineId: string; url: string; requesterAccountId?: string }, uses: readonly VendorUse[], sessionTitle?: true) {
    const run = await startRun(engine, 'Do the work', { bounded: true, sessionTitle, homeUrl: home.url,
        accountId: home.accountId, requesterAccountId: home.requesterAccountId, machineId: home.machineId });
    try {
        await vi.waitFor(() => expect(engine.vendor.prompts, JSON.stringify(run.readRun()?.error)).toHaveLength(1), { timeout: 5_000 });
        for (const [index, use] of uses.entries()) await engine.vendor.say(`Reply ${index + 1}`, use);
        await engine.vendor.finishTurn();
        await vi.waitFor(() => expect(run.readRun()?.status).toBe('succeeded'), { timeout: 5_000 });
    } finally {
        await run.dispose();
    }
}

async function expectUsage(accountId: string, receipts: number, native: number, shown: number) {
    await expect.poll(async () => {
        const rows = await db.usageEvent.findMany({ where: { accountId }, select: { metadata: true, totalTokens: true } });
        const total = (await querySettledUsage(accountId, UsageAnalyticsQueryRequestSchema.parse({}))).totals.tokens.total ?? 0;
        const isNative = (row: typeof rows[number]) => UsageNativeAccountingSubjectSchema.safeParse(
            row.metadata && typeof row.metadata === 'object' && 'accountingSubject' in row.metadata ? row.metadata.accountingSubject : undefined,
        ).success;
        return {
            receipts: rows.filter(row => !isNative(row)).map(row => row.totalTokens),
            native: rows.filter(isNative).map(row => row.totalTokens),
            shown: total,
        };
    }, { timeout: 2_000 }).toEqual({ receipts: Array(receipts).fill(12), native: Array(native).fill(12), shown });
}

const oneReply = { input: 8, output: 4 };
const scenarios = [
    { label: 'consent after restart, then deletion', before: false, uses: [oneReply], receipts: 1 },
    { label: 'consent before two replies', before: true, uses: [oneReply, oneReply], receipts: 2 },
] as const;

it.each(engines.flatMap(provider => scenarios.map(scenario => ({ ...provider, ...scenario }))))(
    '$name direct Run with $label',
    async ({ name, label, withEngine, history, before, uses, receipts }) => {
        await withUsageHome(`${name}-${label}`, home => withEngine(async engine => {
            const reader = history(engine);
            if (!before) {
                await reply(engine, home, uses);
                await expectUsage(home.accountId, receipts, 0, 12);
                // The Run is disposed and the next daemon opens the same installation's key file.
                reloadConfiguration();
            }
            const { collector, sourceId, notifyHistoryChange } = await startCapture(engine, reader, home);
            try {
                await collector.setConsent(sourceId, true);
                if (before) {
                    await collector.flushPending();
                    await reply(engine, home, uses);
                    notifyHistoryChange();
                }
                await collector.flushPending();
                await expectUsage(home.accountId, receipts, uses.length, uses.length * 12);
                if (!before) {
                    const removal = await collector.deleteHistory(sourceId);
                    expect(removal).toMatchObject({ success: true, deletedEventCount: 1 });
                    await expectUsage(home.accountId, receipts, 0, 12);
                }
            } finally {
                await collector.dispose();
            }
        }));
    },
);

it.each([
    { provider: engines[0]!, label: 'Claude without a reply ID', use: { ...oneReply, withoutReplyId: true } as const },
    { provider: engines[1]!, label: 'Codex with a cumulative counter only', use: { ...oneReply, cumulativeOnly: true } as const },
])('counts $label only after importing history', async ({ provider, label, use }) => {
    await withUsageHome(label, home => provider.withEngine(async engine => {
        await reply(engine, home, [use]);
        await expectUsage(home.accountId, 0, 0, 0);
        const { collector, sourceId } = await startCapture(engine, provider.history(engine), home);
        try {
            await collector.setConsent(sourceId, true);
            await collector.flushPending();
            await expectUsage(home.accountId, 0, 1, 12);
        } finally {
            await collector.dispose();
        }
    }));
});

it('counts the Codex background Session title with history disabled', async () => {
    const threadStarts: Record<string, unknown>[] = [];
    await withUsageHome('codex-session-title', home => withCodexEngine(async engine => {
        await reply(engine, home, [oneReply], true);
        await expectUsage(home.accountId, 1, 0, 12);
    }, request => threadStarts.push(request)));
    expect(threadStarts).toMatchObject([{ ephemeral: true }]);
});

it('stores an admitted reply when the Run finishes while opening device storage', async () => {
    await withUsageHome('receipt-after-finish', home => withCodexEngine(async engine => {
        const storage = await deviceStorage.readOrCreateDeviceLocalSecretStorage({ path: configuration.deviceLocalSecretKeyFile });
        const run = await startRun(engine, 'Do the work', { bounded: true, homeUrl: home.url,
            accountId: home.accountId, machineId: home.machineId });
        const pending = Promise.withResolvers<typeof storage>();
        const readStorage = deviceStorage.readOrCreateDeviceLocalSecretStorage;
        let witnessOpening = false;
        const openStorage = vi.spyOn(deviceStorage, 'readOrCreateDeviceLocalSecretStorage').mockImplementation(input => {
            // Keep the Run's other device storage callers, including cleanup, on real I/O.
            if (!new Error().stack?.includes('at readStorage ')) return readStorage(input);
            witnessOpening = true;
            return pending.promise;
        });
        try {
            await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
            await engine.vendor.say('Reply', oneReply);
            await vi.waitFor(() => expect(witnessOpening).toBe(true));
            await engine.vendor.finishTurn();
            await vi.waitFor(() => expect(run.readRun()?.status).toBe('succeeded'));
            await run.dispose();
            pending.resolve(storage);
            await expectUsage(home.accountId, 1, 0, 12);
        } finally {
            pending.resolve(storage);
            openStorage.mockRestore();
            await run.dispose();
        }
    }));
});

it('uses the admitted guest Account for the receipt and the Machine owner for history', async () => {
    await withUsageHome('machine-owner', home => withCodexEngine(async engine => {
        const { id: guest } = await db.account.create({ data: { publicKey: 'admitted-guest' } });
        requestRequesterHome.mockImplementationOnce(async input => ({
            ok: true,
            result: { activationId: 'guest-activation', env: { CODEX_HOME: engine.cwd }, connectedServicesBindings: input.connectedServices },
        }));
        await reply(engine, { ...home, requesterAccountId: guest }, [oneReply]);
        expect(requestRequesterHome).toHaveBeenCalledWith(expect.objectContaining({ requesterHome: true }), expect.anything());
        await expectUsage(guest, 1, 0, 12);
        await expectUsage(home.accountId, 0, 0, 0);
        const { collector, sourceId } = await startCapture(engine, engines[1]!.history(engine), home);
        try {
            await collector.setConsent(sourceId, true);
            await collector.flushPending();
            await expectUsage(home.accountId, 0, 1, 12);
            await expectUsage(guest, 1, 0, 12);
            const [receipt, native] = await Promise.all([guest, home.accountId].map(accountId =>
                db.usageEvent.findFirstOrThrow({ where: { accountId } })));
            const receiptKeys = readUsageAccountingMetadata(receipt!.metadata);
            const nativeKeys = readUsageAccountingMetadata(native!.metadata);
            expect(receiptKeys).toMatchObject({ nativeSessionKey: expect.any(String), inferenceId: expect.any(String) });
            expect(nativeKeys).toMatchObject({ nativeSessionKey: expect.any(String), inferenceId: expect.any(String) });
            expect(receiptKeys?.nativeSessionKey).not.toBe(nativeKeys?.nativeSessionKey);
            expect(receiptKeys?.inferenceId).not.toBe(nativeKeys?.inferenceId);
        } finally {
            await collector.dispose();
        }
    }));
});
