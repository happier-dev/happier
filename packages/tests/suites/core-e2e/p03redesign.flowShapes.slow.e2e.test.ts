/**
 * p03redesign flow shape tests F1 (Turn), F2 (Session creation) and F4 (settled idle)
 * (PLAN `.project/plans/2026-11-14-p03-redesign/PLAN.md`, unit X0).
 *
 * One composed stack: light server + recording proxy at the server request boundary + real daemon,
 * Session host, holder and Memory worker + fake Claude. Every daemon, host, indexer and driver request
 * goes through the proxy and is attributed to its calling process by loopback source port, so the
 * counts include requests that owner tests cannot see.
 *
 * The stack is driven once in `beforeAll` (a harness failure fails the suite instead of satisfying
 * `it.fails`). Each flow is `it.fails` until its units land; the unit lane that brings a flow to its
 * target flips it to `it`. The census of each flow is printed so the measured counts stay visible.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';

import { SessionFollowObserveSourceRoutesRequestV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { SESSION_MEMORY_TRANSCRIPT_ROLES } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';

import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    FeaturesResponseSchema,
    openSessionOwnerMetadataEnvelopeV1,
    type AccountScopedCryptoMaterial,
} from '@happier-dev/protocol';

import { createPqEnrolledTestAccount, createTestTerminalAuth } from '../../src/testkit/auth';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { fetchJson } from '../../src/testkit/http';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { spawnLoggedProcess } from '../../src/testkit/process/spawnProcess';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { startHttpRequestRecordingProxy, type HttpRequestRecordingProxy, type RecordedHttpProxyRequest } from '../../src/testkit/httpRequestRecordingProxy';
import { enqueuePendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { decryptDataKeyBase64, encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { sleep, waitFor } from '../../src/testkit/timing';
import { unwrapSerializedJsonValue } from '../../src/testkit/unwrapSerializedJsonValue';

const run = createRunDirs({ runLabel: 'core' });

type Caller = 'driver' | 'daemon' | 'host' | 'holder' | 'indexer' | 'agent' | `other:${string}`;
type CountedRequest = Readonly<{ caller: Caller; method: string; route: string }>;
type RecordedCountedRequest = CountedRequest & { recorded: RecordedHttpProxyRequest };
const getWitnessSchema = z.object({
    kind: z.literal('get'),
    owner: z.string(),
    at: z.string().regex(/^\d+$/u),
    port: z.number(),
    path: z.string(),
    pendingPush: z.object({ sessionId: z.string(), version: z.number().int().nonnegative() }).optional(),
});
const localMemoryPostSchema = z.object({
    kind: z.literal('memory-local-post'),
    at: z.string().regex(/^\d+$/u),
    sessionId: z.string(),
    seqs: z.array(z.number()),
});
const memoryWakeSchema = z.object({
    kind: z.literal('memory-wake'),
    at: z.string().regex(/^\d+$/u),
    sessionId: z.string(),
    seq: z.number(),
    hasLocalRow: z.boolean(),
});
const firstClaimAckSchema = z.object({
    kind: z.literal('first-claim-ack'),
    at: z.string().regex(/^\d+$/u),
    sessionId: z.string(),
    version: z.number().int().nonnegative(),
    localId: z.string(),
});
const originSchema = z.object({
    kind: z.literal('origin'),
    at: z.string().regex(/^\d+$/u),
    method: z.string(),
    path: z.string(),
    frames: z.array(z.string()),
    body: z.unknown().optional(),
});
const witnessSchema = z.discriminatedUnion('kind', [getWitnessSchema, localMemoryPostSchema, memoryWakeSchema, firstClaimAckSchema, originSchema]);
type RequestWitness = z.infer<typeof witnessSchema> & { pid: number };
type TurnRequests = Readonly<{
    sessionId: string;
    pendingLocalId: string;
    witnesses: readonly RequestWitness[];
    requests: readonly RecordedCountedRequest[];
}>;

function findGetWitness(request: RecordedCountedRequest, requests: readonly RecordedCountedRequest[], recorded: readonly RequestWitness[]) {
    const sameWireKey = (candidate: RecordedCountedRequest) => candidate.method === 'GET'
        && candidate.recorded.clientPort === request.recorded.clientPort && candidate.recorded.path === request.recorded.path;
    const wireRequests = requests.filter(sameWireKey);
    const witnesses = recorded.filter((witness): witness is z.infer<typeof getWitnessSchema> & { pid: number } => witness.kind === 'get'
        && witness.port === request.recorded.clientPort && witness.path === request.recorded.path);
    if (wireRequests.length !== witnesses.length) return undefined;
    // Both records preserve order on this exact HTTP connection.
    return witnesses.sort((left, right) => left.at === right.at ? 0 : BigInt(left.at) < BigInt(right.at) ? -1 : 1)[wireRequests.indexOf(request)];
}

function readCapturedJson(body: RecordedHttpProxyRequest['body']): unknown {
    if (!body?.complete || body.truncated) return undefined;
    try {
        return JSON.parse(body.text);
    } catch {
        return undefined;
    }
}

const TURNS = 4;
// Every Node process of the stack (server, daemon, host, Memory worker, Agent) counts its timer fires per site.
const TIMER_CENSUS_PRELOAD = fileURLToPath(new URL('../../src/testkit/process/timerFireCensusPreload.mjs', import.meta.url));
type TimerCensusSnapshot = Readonly<{ pid: number; fires: Readonly<Record<string, number>> }>;
const IDLE_WINDOW_MS = 60_000;
const START_AFTERMATH_MS = 75_000;
const IDLE_TIMER_BUDGET = {
    // Composed nl3 source census: 328, 15, 8, 1 respectively. Snapshots can differ
    // by up to three seconds (one-second publication and two-second final flush).
    // For the server, allow 150 + 30 fires for its observed 20 ms and 100 ms
    // timer sites, plus one phase boundary for each of its nine observed sites.
    server: 517,
    // These roles' steady timers have periods of at least 15 seconds. The
    // daemon's five 30-second transport instances each get one phase boundary.
    daemon: 24,
    host: 11,
    indexer: 2,
} as const;
type TimerRole = keyof typeof IDLE_TIMER_BUDGET;
const REQUIRED_TIMER_ROLES = ['server', 'daemon', 'host'] as const;

/** Route shape with ids collapsed, so counts group by endpoint. */
function routeOf(path: string): string {
    const [pathname] = path.split('?');
    return (pathname ?? '/')
        .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, '/:id')
        .replace(/\/(?=[A-Za-z0-9_-]{20,}(?:\/|$))[A-Za-z0-9_-]+/gu, '/:id');
}

function processTable(): Map<number, { ppid: number; command: string }> {
    const out = new Map<number, { ppid: number; command: string }>();
    const text = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 64 << 20 });
    for (const line of text.split('\n')) {
        const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
        if (match) out.set(Number(match[1]), { ppid: Number(match[2]), command: match[3] ?? '' });
    }
    return out;
}

function descendantsOf(root: number, table: Map<number, { ppid: number; command: string }>): Set<number> {
    const out = new Set<number>([root]);
    let grew = true;
    while (grew) {
        grew = false;
        for (const [pid, row] of table) {
            if (!out.has(pid) && out.has(row.ppid)) { out.add(pid); grew = true; }
        }
    }
    return out;
}

/** Linux: map the client port to its socket inode, then find the owning process among `candidates`. */
function ownerPidFromProc(clientPort: number, proxyPort: number, candidates: Iterable<number>): number | null {
    const inodes = new Set<string>();
    for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
        if (!existsSync(table)) continue;
        for (const line of readFileSync(table, 'utf8').split('\n').slice(1)) {
            const fields = line.trim().split(/\s+/u);
            const local = fields[1]?.split(':')[1];
            const remote = fields[2]?.split(':')[1];
            if (local && remote && parseInt(local, 16) === clientPort && parseInt(remote, 16) === proxyPort) inodes.add(fields[9] ?? '');
        }
    }
    for (const pid of candidates) {
        let fds: string[];
        try { fds = readdirSync(`/proc/${pid}/fd`); } catch { continue; }
        for (const fd of fds) {
            try {
                const link = readlinkSync(`/proc/${pid}/fd/${fd}`);
                const inode = /^socket:\[(\d+)\]$/u.exec(link)?.[1];
                if (inode && inodes.has(inode)) return pid;
            } catch { /* fd closed while scanning */ }
        }
    }
    return null;
}

/** macOS (no /proc): lsof names the process whose local end is the client port. */
function ownerPidFromLsof(clientPort: number, proxyPort: number): number | null {
    let text: string;
    try { text = execFileSync('lsof', ['-nP', `-iTCP:${clientPort}`, '-Fpn'], { encoding: 'utf8' }); } catch { return null; }
    let pid: number | null = null;
    for (const line of text.split('\n')) {
        if (line.startsWith('p')) pid = Number(line.slice(1));
        if (line.startsWith('n') && line.includes(`:${clientPort}->`) && line.endsWith(`:${proxyPort}`)) return pid;
    }
    return null;
}

function classify(pid: number, daemonPid: number, command: string): Caller {
    if (pid === process.pid) return 'driver';
    if (pid === daemonPid) return 'daemon';
    if (/session-holder/u.test(command)) return 'holder';
    if (/session-host/u.test(command)) return 'host';
    if (/background-service-worker|memory/iu.test(command)) return 'indexer';
    if (/claude-launch|fake-claude/u.test(command)) return 'agent';
    if (/daemon start/u.test(command)) return 'daemon';
    return `other:${command.replace(/\S*\/(?=[^/\s]+)/gu, '').slice(0, 80)}`;
}

function tally(requests: readonly CountedRequest[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const request of requests) {
        const key = `${request.caller} ${request.method} ${request.route}`;
        out[key] = (out[key] ?? 0) + 1;
    }
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** Names the CLI source that issued each request, so an excess request can be traced to its caller. */
function printOrigins(flow: string, witnesses: readonly RequestWitness[]): void {
    for (const witness of witnesses) {
        if (witness.kind === 'origin') console.info(`[${flow}.origin] pid=${witness.pid} ${witness.method} ${routeOf(witness.path)} ${witness.frames.join(' < ')}`);
    }
}

function printSessionWrites(flow: string, writes: readonly SessionWrite[]): void {
    for (const write of writes) console.info(`[${flow}.write] ${JSON.stringify(write)}`);
}

const sessionPatchSchema = z.object({
    mode: z.string().optional(),
    sharedMetadata: z.object({ ciphertext: z.string(), expectedVersion: z.number().optional() }),
    expectedOwnerMetadata: z.unknown().optional(),
    ownerMetadata: z.unknown().optional(),
    agentState: z.object({ ciphertext: z.string().nullable() }).optional(),
});
type SessionWrite = Readonly<{ caller: Caller; via: string; version: number | null; fields: readonly string[]; frames: readonly string[] }>;

/** Names the fields every Session write changed, over HTTP and over the socket. Names only, never values. */
function createSessionWriteReader(sessionKey: Uint8Array, material: AccountScopedCryptoMaterial) {
    const openShared = (ciphertext: string | null | undefined): unknown => ciphertext
        ? unwrapSerializedJsonValue(decryptDataKeyBase64(ciphertext, sessionKey)) : null;
    const openOwner = (envelope: unknown): unknown => {
        const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope, material });
        return opened.ok ? opened.ownerMetadata : null;
    };
    const changed = (prefix: string, before: unknown, after: unknown, depth = 1): string[] => {
        if (!after || typeof after !== 'object') return [`${prefix}.<unreadable>`];
        const previous = new Map<string, unknown>(Object.entries(before && typeof before === 'object' ? before : {}));
        const next = new Map<string, unknown>(Object.entries(after));
        return [...new Set([...previous.keys(), ...next.keys()])]
            .filter(key => JSON.stringify(previous.get(key)) !== JSON.stringify(next.get(key))).flatMap(key => {
                const value = next.get(key);
                // One level deeper names the publisher: the write queue hides its call stack.
                return depth > 0 && value && typeof value === 'object' && !Array.isArray(value)
                    ? changed(`${prefix}.${key}`, previous.get(key), value, depth - 1) : [`${prefix}.${key}`];
            });
    };
    let last = { version: -2, base: { shared: null as unknown, agentState: 'null' }, next: { shared: null as unknown, agentState: 'null' } };
    return (witnesses: readonly RequestWitness[], sessionId: string, callerOf: (pid: number) => Caller): SessionWrite[] => witnesses
        .flatMap(witness => {
            if (witness.kind !== 'origin' || witness.body === undefined) return [];
            if (witness.method !== 'POST' && witness.path !== `/v2/sessions/${encodeURIComponent(sessionId)}`) return [];
            const patch = sessionPatchSchema.safeParse(witness.body);
            return patch.success ? [{ witness, patch: patch.data }] : [];
        })
        .sort((left, right) => (left.patch.sharedMetadata.expectedVersion ?? -1) - (right.patch.sharedMetadata.expectedVersion ?? -1)
            || (BigInt(left.witness.at) < BigInt(right.witness.at) ? -1 : 1))
        .flatMap(({ witness, patch }) => {
            const version = patch.sharedMetadata.expectedVersion ?? -1;
            // Two writes expecting one version: the first lost, so both are compared with the same earlier content.
            const base = version === last.version ? last.base : last.next;
            const next = { shared: openShared(patch.sharedMetadata.ciphertext),
                agentState: patch.agentState ? JSON.stringify(openShared(patch.agentState.ciphertext)) : base.agentState };
            last = { version, base, next };
            const fields = [
                ...changed('shared', base.shared, next.shared),
                ...(patch.expectedOwnerMetadata ? changed('owner', openOwner(patch.expectedOwnerMetadata), openOwner(patch.ownerMetadata)) : []),
                ...(next.agentState === base.agentState ? [] : changed('agentState', JSON.parse(base.agentState), JSON.parse(next.agentState))),
            ];
            if (witness.method === 'POST') return [];
            return [{ caller: callerOf(witness.pid), via: `${witness.method} ${patch.mode ?? ''}`.trim(),
                version: patch.sharedMetadata.expectedVersion ?? null, fields, frames: witness.frames }];
        });
}

const isModeRead = (r: CountedRequest) => r.method === 'GET' && r.route.startsWith('/v1/account/encryption');
const isFeedRead = (r: CountedRequest) => r.method === 'GET' && r.route.startsWith('/v2/changes');
const isSessionSnapshotRead = (r: CountedRequest) => r.method === 'GET' && /^\/v2\/sessions\/:id$/u.test(r.route);

function classifyF2SessionDetailReads(
    sessionId: string,
    runningSessionId: string,
    requests: readonly RecordedCountedRequest[],
    witnesses: readonly RequestWitness[],
) {
    const reads = {
        s2LaunchOrUnclassified: [] as { caller: Caller; path: string; purpose: string | undefined; owner: string | undefined }[],
        s2InitialAccountViewRecovery: 0,
        s2ReadAgainAfterInitial: 0,
        s2ReadAgainAfterOwnWrites: 0,
        s2RunningSessionCatchUp: 0,
        t7Memory: 0,
        t3Workflow: 0,
    };
    // While the host first reads its Session, the push about its own metadata write makes it read the changes too. If that
    // answer comes after the Session's, the host reads the Session once more: one request nobody waits for.
    // The push about its writes after that first read can do the same once more.
    const hostFeedReads = requests.filter((r) => r.caller === 'host' && isFeedRead(r));
    const hostWrites = requests.filter((r) => r.caller === 'host' && r.method === 'PATCH'
        && r.recorded.path.split('?')[0] === `/v2/sessions/${encodeURIComponent(sessionId)}`);
    let initialReadEndedAt: number | null = null;
    for (const request of requests.filter(isSessionSnapshotRead)) {
        const { caller, recorded } = request;
        const exactSession = recorded.path.split('?')[0] === `/v2/sessions/${encodeURIComponent(sessionId)}`;
        const requestPurpose = recorded.headers['x-happier-request-purpose'];
        const purpose = typeof requestPurpose === 'string' ? requestPurpose : undefined;
        const owner = findGetWitness(request, requests, witnesses)?.owner;
        if (exactSession && caller === 'daemon' && purpose === 'session-detail:memory-change') {
            reads.t7Memory++;
        } else if (exactSession && caller === 'host' && purpose === 'session-detail:initial-account-view-recovery') {
            reads.s2InitialAccountViewRecovery++;
            initialReadEndedAt = recorded.endedAtMs;
        } else if (exactSession && caller === 'host' && owner === 'workflow-origin') {
            reads.t3Workflow++;
        } else if (exactSession && caller === 'host' && purpose === 'session-detail:explicit-drain' && reads.s2ReadAgainAfterInitial === 0
            && hostFeedReads.some(({ recorded: feed }) => initialReadEndedAt !== null && feed.endedAtMs !== null
                && feed.startedAtMs <= initialReadEndedAt && feed.endedAtMs >= initialReadEndedAt && feed.endedAtMs <= recorded.startedAtMs)) {
            reads.s2ReadAgainAfterInitial++;
        } else if (exactSession && caller === 'host' && purpose === 'session-detail:explicit-drain' && reads.s2ReadAgainAfterOwnWrites === 0
            && hostFeedReads.some(({ recorded: feed }) => initialReadEndedAt !== null && feed.endedAtMs !== null
                && feed.startedAtMs >= initialReadEndedAt && feed.endedAtMs <= recorded.startedAtMs
                && hostWrites.some(({ recorded: write }) => write.startedAtMs <= feed.startedAtMs))) {
            reads.s2ReadAgainAfterOwnWrites++;
        // The host also serves the Session that was already running. The new start wakes it, and it then reads the change
        // row of its own last write (its report that it is idle), which it had not read before: once, and nobody waits for it.
        } else if (recorded.path.split('?')[0] === `/v2/sessions/${encodeURIComponent(runningSessionId)}` && caller === 'host'
            && purpose === 'session-detail:explicit-drain' && reads.s2RunningSessionCatchUp === 0
            && hostFeedReads.some(({ recorded: feed }) => feed.endedAtMs !== null && feed.endedAtMs <= recorded.startedAtMs)) {
            reads.s2RunningSessionCatchUp++;
        } else {
            reads.s2LaunchOrUnclassified.push({ caller, path: recorded.path, purpose, owner });
        }
    }
    return reads;
}

describe('core e2e: p03redesign flow shapes (F1 Turn, F2 Session creation, F4 settled idle)', () => {
    let server: StartedServer | null = null;
    let proxy: HttpRequestRecordingProxy | null = null;
    let daemon: StartedDaemon | null = null;
    const callerByConnection = new Map<number, Caller>();
    const callerByRequest = new Map<number, Caller>();
    const unattributed: string[] = [];
    let f2: {
        sessionId: string;
        runningSessionId: string;
        requests: RecordedCountedRequest[];
        witnesses: RequestWitness[];
        launches: string[][];
        newProcesses: Caller[];
        writes: SessionWrite[];
    } | null = null;
    const f1Turns: TurnRequests[] = [];
    let runTurns: () => Promise<void>;
    let runTerminalLaunch: () => Promise<{ sessionId: string; requests: CountedRequest[] }>;
    let f4: CountedRequest[] | null = null;
    let f4Timers: { role: string; site: string; fires: number }[] = [];
    let f4ObservedRoles: ReadonlySet<string>;

    const counted = (entries: readonly RecordedHttpProxyRequest[]): RecordedCountedRequest[] => entries.map((entry) => ({
        caller: callerByRequest.get(entry.id) ?? 'other:unattributed',
        method: entry.method,
        route: entry.upgraded ? `UPGRADE ${routeOf(entry.path)}` : routeOf(entry.path),
        recorded: entry,
    }));

    async function quiesce(quietMs: number, timeoutMs: number): Promise<void> {
        const startedAt = Date.now();
        let last = proxy!.entries().length;
        let quietSince = Date.now();
        while (Date.now() - startedAt < timeoutMs) {
            await sleep(200);
            const next = proxy!.entries().length;
            if (next !== last) { last = next; quietSince = Date.now(); continue; }
            if (Date.now() - quietSince >= quietMs) return;
        }
        throw new Error(`stack did not quiesce within ${timeoutMs} ms: ${JSON.stringify(tally(counted(proxy!.entries().slice(-20))))}`);
    }

    beforeAll(async () => {
        const testDir = run.testDir(`p03redesign-flow-shapes-${randomUUID()}`);
        const timerCensusDir = resolve(join(testDir, 'timer-census'));
        const witnessDir = resolve(join(testDir, 'request-witnesses'));
        const cliRequire = createRequire(new URL('../../../../apps/cli/package.json', import.meta.url));
        const axiosUrl = pathToFileURL(join(dirname(cliRequire.resolve('axios/package.json')), 'index.js')).href;
        const socketManifest = cliRequire.resolve('socket.io-client/package.json');
        const socketNodeExport = cliRequire(socketManifest).exports['.'].import.node;
        const socketUrl = pathToFileURL(resolve(dirname(socketManifest), socketNodeExport)).href;
        const previousWitnessLines = new Map<string, number>();
        const collectWitnesses = (): RequestWitness[] => {
            if (!existsSync(witnessDir)) return [];
            return readdirSync(witnessDir).filter(file => /^\d+\.jsonl$/u.test(file)).flatMap(file => {
                const completeLines = readFileSync(join(witnessDir, file), 'utf8').split('\n').slice(0, -1);
                const fresh = completeLines.slice(previousWitnessLines.get(file) ?? 0);
                previousWitnessLines.set(file, completeLines.length);
                return fresh.flatMap(line => {
                    const parsed = witnessSchema.safeParse(JSON.parse(line));
                    return parsed.success ? [{ ...parsed.data, pid: Number.parseInt(file, 10) }] : [];
                });
            });
        };
        const withTimerCensus = (nodeOptions: string | undefined) => ({
            NODE_OPTIONS: [nodeOptions, `--import=${pathToFileURL(TIMER_CENSUS_PRELOAD).href}`].filter(Boolean).join(' '),
            HAPPIER_E2E_TIMER_CENSUS_DIR: timerCensusDir,
        });
        // Keep the Home timer origins comparable to the source census used to set the budget.
        server = await startServerLight({
            testDir,
            dbProvider: 'sqlite',
            extraEnv: { ...withTimerCensus(process.env.NODE_OPTIONS), HAPPIER_E2E_BUILT_HOME_DIR: undefined },
        });
        const readTimerCensus = (): TimerCensusSnapshot[] => {
            return readdirSync(timerCensusDir).filter((name) => name.endsWith('.json'))
                .map((name) => JSON.parse(readFileSync(join(timerCensusDir, name), 'utf8')) as TimerCensusSnapshot);
        };
        const waitForDaemonCheck = async () => {
            const checks = () => Object.entries(readTimerCensus().find(({ pid }) => pid === daemonPid)?.fires ?? {})
                .reduce((total, [site, fires]) => site.includes('/daemon/lifecycle/heartbeat.') ? total + fires : total, 0);
            const before = checks();
            await waitFor(() => checks() > before, { timeoutMs: 90_000, intervalMs: 500, context: 'the next daemon check' });
            await quiesce(5_000, 60_000);
        };
        const features = await fetchJson<unknown>(`${server.baseUrl}/v1/features`);
        const homeId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
        if (!homeId) throw new Error('Home did not publish its identity');
        // The daemon would otherwise enroll the Account itself, sometimes while the first Session starts.
        const { auth, terminal: observer } = await createPqEnrolledTestAccount(server.baseUrl, homeId);
        let daemonPid = -1;
        let proxyPort = -1;
        proxy = await startHttpRequestRecordingProxy({
            targetBaseUrl: server.baseUrl,
            captureRequestBody: (entry) => entry.method === 'POST'
                && routeOf(entry.path) === '/v2/sessions/:id/follows/occurrence-routes',
            captureResponseBody: (entry) => entry.method === 'GET'
                && (routeOf(entry.path) === '/v2/sessions/:id/pending'
                    || routeOf(entry.path) === '/v2/sessions/:id'
                    || routeOf(entry.path) === '/v2/changes'
                    || (routeOf(entry.path) === '/v1/sessions/:id/messages'
                        && new URL(entry.path, 'http://fixture.invalid').searchParams.get('roles') === SESSION_MEMORY_TRANSCRIPT_ROLES.join(','))),
            onRequestStart: (request, connectionId) => {
                const previousCaller = callerByConnection.get(connectionId);
                if (previousCaller !== undefined) {
                    callerByRequest.set(request.id, previousCaller);
                    return;
                }
                const port = request.clientPort;
                if (port === null) return;
                const table = processTable();
                const candidates = new Set([...descendantsOf(process.pid, table), ...descendantsOf(daemonPid, table)]);
                const pid = existsSync('/proc/net/tcp') ? ownerPidFromProc(port, proxyPort, candidates) : ownerPidFromLsof(port, proxyPort);
                if (pid === null) { unattributed.push(`${request.method} ${routeOf(request.path)}`); return; }
                const caller = classify(pid, daemonPid, table.get(pid)?.command ?? '');
                callerByConnection.set(connectionId, caller);
                callerByRequest.set(request.id, caller);
            },
        });
        proxyPort = Number(new URL(proxy.baseUrl).port);

        const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
        await mkdir(daemonHomeDir, { recursive: true });
        const daemonAuth = await createTestTerminalAuth(server.baseUrl, auth, 'ml-dsa-65');
        await seedCliAuthForTestAccount({ cliHome: daemonHomeDir, serverUrl: proxy.baseUrl, auth: daemonAuth, mode: 'legacy' });

        // Counts every Agent CLI process (Turn runtime and probes such as `auth status`/`--help`).
        const launchDir = resolve(join(testDir, 'claude-launch'));
        const launchLog = join(launchDir, 'launches.jsonl');
        await mkdir(launchDir, { recursive: true });
        await writeFile(join(launchDir, 'package.json'), JSON.stringify({ type: 'module' }));
        await writeFile(join(launchDir, 'claude.js'), [
            "import { appendFileSync } from 'node:fs';",
            `appendFileSync(${JSON.stringify(launchLog)}, JSON.stringify({ pid: process.pid, argv: process.argv.slice(2) }) + '\\n');`,
            `await import(${JSON.stringify(pathToFileURL(fakeClaudeFixturePath()).href)});`,
        ].join('\n'));
        const readLaunches = async (): Promise<string[][]> => {
            try {
                return (await readFile(launchLog, 'utf8')).split('\n').filter(Boolean).map((line) => (JSON.parse(line) as { argv: string[] }).argv);
            } catch { return []; }
        };
        const fakeLog = resolve(join(testDir, 'fake-claude.jsonl'));
        const turnResults = async (): Promise<number> => {
            try {
                return (await readFile(fakeLog, 'utf8')).split('\n').filter((line) => line.includes('"messageType":"result"')).length;
            } catch { return 0; }
        };

        const env = {
            ...process.env,
            CI: '1',
            HAPPIER_VARIANT: 'dev',
            HAPPIER_DISABLE_CAFFEINATE: '1',
            HAPPIER_HOME_DIR: daemonHomeDir,
            HAPPIER_SERVER_URL: proxy.baseUrl,
            HAPPIER_WEBAPP_URL: proxy.baseUrl,
            HAPPIER_CLAUDE_PATH: join(launchDir, 'claude.js'),
            HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeLog,
            ...withTimerCensus(process.env.NODE_OPTIONS),
            HAPPIER_E2E_REQUEST_WITNESS_DIR: witnessDir,
            HAPPIER_E2E_REQUEST_WITNESS_AXIOS: axiosUrl,
            HAPPIER_E2E_REQUEST_WITNESS_SOCKET: socketUrl,
        };
        daemon = await startTestDaemon({ testDir, happyHomeDir: daemonHomeDir, env, cleanupDescendantsOnExit: true });
        daemonPid = daemon.state.pid;
        await quiesce(5_000, 180_000);

        const spawn = async (name: string) => {
            const directory = resolve(join(testDir, name));
            // Its own small repository: otherwise a checkpoint reads the checkout this test lies in, and the next Turn waits for it.
            await initGitRepo({ repoDir: directory });
            const result = await daemonControlPostJson<{ success: boolean; sessionId?: string }>({
                port: daemon!.state.httpPort,
                path: '/spawn-session',
                controlToken: daemon!.state.controlToken,
                body: { agent: 'claude', directory, terminal: { mode: 'plain' }, environmentVariables: env },
                timeoutMs: 300_000,
            });
            if (result.status !== 200 || result.data.success !== true || !result.data.sessionId) {
                throw new Error(`spawn ${name} failed: ${JSON.stringify(result.data).slice(0, 400)}`);
            }
            return result.data.sessionId;
        };

        // Session 1 starts the host; F2 measures Session 2 on the warm host.
        const runningSessionId = await spawn('workspace-1');
        // Register the measured folder before counting ordinary Session starts there.
        const firstSessionId = await spawn('workspace-2');
        const stopped = await daemonControlPostJson<{ status: string }>({
            port: daemon.state.httpPort,
            path: '/stop-session',
            controlToken: daemon.state.controlToken,
            body: { sessionId: firstSessionId },
        });
        expect(stopped.status).toBe(200);
        expect(stopped.data.status).toBe('stopped');
        // A Session start leaves one-shot timers behind that run for up to 70 s, and the daemon reads its Machine's
        // maintenance choices once more at the first 30 s check after the start changed the Machine. Both belong to
        // the start, so the idle minute begins after them.
        await sleep(START_AFTERMATH_MS);
        await quiesce(5_000, 180_000);
        // F4: settled idle window with one idle Session. Census files are rewritten within 1 s of a change.
        await sleep(2_000);
        const processesBeforeIdle = processTable();
        const serverPid = server.proc.child.pid ?? -1;
        const serverTree = descendantsOf(serverPid, processesBeforeIdle);
        const timersBefore = new Map(readTimerCensus().map((snapshot) => [snapshot.pid, snapshot.fires]));
        proxy.clear();
        collectWitnesses();
        await sleep(IDLE_WINDOW_MS);
        f4 = counted(proxy.entries());
        printOrigins('p03redesign.F4', collectWitnesses());
        await sleep(2_000);
        const table = processTable();
        const serverTreeAfter = descendantsOf(serverPid, table);
        const observedRoles = new Set<string>();
        f4Timers = readTimerCensus().flatMap((snapshot) => {
            const command = table.get(snapshot.pid)?.command ?? processesBeforeIdle.get(snapshot.pid)?.command ?? '';
            const role = serverTree.has(snapshot.pid) || serverTreeAfter.has(snapshot.pid) ? 'server'
                : classify(snapshot.pid, daemonPid, command);
            if (timersBefore.has(snapshot.pid)) observedRoles.add(role);
            const before = timersBefore.get(snapshot.pid) ?? {};
            return Object.entries(snapshot.fires).map(([site, fires]) => ({
                role: role.startsWith('other:') && site.includes('/memoryIndexerServiceEntry.') ? 'indexer' : role,
                site,
                fires: fires - (before[site] ?? 0),
            }))
                .filter((entry) => entry.fires > 0);
        });
        f4ObservedRoles = observedRoles;

        unattributed.length = 0;
        const launchesBefore = (await readLaunches()).length;
        const before = processTable();
        const beforeTree = descendantsOf(daemonPid, before);
        proxy.clear();
        collectWitnesses();
        const sessionId = await spawn('workspace-2');
        await quiesce(5_000, 180_000);
        const after = processTable();
        const requests = counted(proxy.entries());
        const witnesses = collectWitnesses();
        // Read past the proxy: these reads belong to the test, not to the flow.
        const accountMaterial: AccountScopedCryptoMaterial = { type: 'legacy', secret: auth.accountSigningSeed,
            contentRoot: deriveAccountContentRootV2(auth.accountSigningSeed) };
        const { selectedSecret, selectedUsesDataKeyVariant } = await readDecryptedSessionMetadataV2({
            baseUrl: server.baseUrl, token: auth.token, sessionId,
            machineKeys: [auth.accountMachineKey], accountEncryptionMaterials: [accountMaterial],
        });
        if (!selectedSecret || !selectedUsesDataKeyVariant) {
            throw new Error('Expected the spawned Session to have its own content key');
        }
        const readSessionWrites = createSessionWriteReader(selectedSecret, accountMaterial);
        const callerOfPid = (pid: number) => classify(pid, daemonPid, processTable().get(pid)?.command ?? '');
        f2 = {
            sessionId,
            runningSessionId,
            requests,
            witnesses,
            writes: readSessionWrites(witnesses, sessionId, callerOfPid),
            launches: (await readLaunches()).slice(launchesBefore),
            newProcesses: [...descendantsOf(daemonPid, after)].filter((pid) => !beforeTree.has(pid))
                .map((pid) => classify(pid, daemonPid, after.get(pid)?.command ?? '')),
        };

        printOrigins('p03redesign.F2', f2.witnesses);
        printSessionWrites('p03redesign.F2', f2.writes);

        runTerminalLaunch = async () => {
            const directory = resolve(testDir, 'terminal-workspace');
            await initGitRepo({ repoDir: directory });
            const launch = await resolveCliTestLaunchSpec({ testDir, env }, {
                snapshotDir: resolve(testDir, 'terminal-cli'), preferSourceEntrypoint: true,
            });
            const listSessions = async (): Promise<readonly { id: string }[]> => {
                const response = await fetchJson<{ sessions: Array<{ id: string }> }>(`${server!.baseUrl}/v2/sessions?limit=25`, {
                    headers: {
                        Authorization: `Bearer ${observer.token}`,
                        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                    },
                });
                if (response.status !== 200 || !Array.isArray(response.data?.sessions)) {
                    throw new Error(`Session list failed with HTTP ${response.status}`);
                }
                return response.data.sessions;
            };
            const readTrackedChildren = async () => {
                const tracked = await daemonControlPostJson<{ children: Array<{ happySessionId: string; pid: number }> }>({
                    port: daemon!.state.httpPort,
                    path: '/list',
                    controlToken: daemon!.state.controlToken,
                    body: {},
                });
                if (tracked.status !== 200) throw new Error(`Daemon list failed with HTTP ${tracked.status}`);
                return tracked.data.children;
            };
            let launched: { sessionId: string; requests: CountedRequest[] } | undefined;
            proxy!.clear();
            const runner = spawnLoggedProcess({
                command: launch.command, args: [...launch.args, 'claude'],
                cwd: directory, env: { ...env, ...launch.env },
                stdoutPath: resolve(testDir, 'terminal.stdout.log'),
                stderrPath: resolve(testDir, 'terminal.stderr.log'),
            });
            try {
                const deadline = Date.now() + 120_000;
                let trackedSessionId: string | undefined;
                while (Date.now() < deadline) {
                    trackedSessionId = (await readTrackedChildren()).find((child) => child.pid === runner.child.pid)?.happySessionId;
                    if (trackedSessionId && (await listSessions()).some((row) => row.id === trackedSessionId)) {
                        await quiesce(2_000, 30_000);
                        launched = { sessionId: trackedSessionId, requests: counted(proxy!.entries()) };
                        break;
                    }
                    if (runner.child.exitCode !== null) throw new Error(`Terminal exited with code ${runner.child.exitCode} before attaching to the Session`);
                    await sleep(200);
                }
                if (!launched) throw new Error(trackedSessionId ? 'The second credential did not list the terminal Session'
                    : 'The daemon did not track the terminal process');
            } finally {
                await runner.stop();
                await launch.cleanup?.();
            }
            // The daemon notices a terminal process that ended at its next 30 s check, settles that Session
            // on the Home and then stops tracking it. Those requests must not land in a measured Turn.
            const { sessionId: endedSessionId } = launched;
            await waitFor(async () => !(await readTrackedChildren()).some((child) => child.happySessionId === endedSessionId),
                { timeoutMs: 90_000, intervalMs: 500, context: 'the daemon to settle the ended terminal Session' });
            await quiesce(5_000, 60_000);
            return launched;
        };

        const turnProxy = proxy;
        runTurns = async () => {
            // F1: steady Turns on Session 2 (the first Turn's birth metadata writes are measured too).
            for (let turn = 0; turn < TURNS; turn += 1) {
                const resultsBefore = await turnResults();
                turnProxy.clear();
                collectWitnesses();
                const localId = randomUUID();
                const ciphertext = encryptDataKeyBase64({
                    role: 'user', content: { type: 'text', text: `p03redesign-f1-${turn}` }, localId, meta: { source: 'ui', sentFrom: 'e2e' },
                }, selectedSecret);
                const enqueued = await enqueuePendingQueueV2({
                    baseUrl: turnProxy.baseUrl, token: auth.token, sessionId, localId, ciphertext, messageRole: 'user',
                    requestedAction: { v: 1, kind: 'send_now' },
                });
                if (enqueued.status !== 200) throw new Error(`enqueue failed: ${enqueued.status}`);
                const startedAt = Date.now();
                while (await turnResults() <= resultsBefore) {
                    if (Date.now() - startedAt > 120_000) throw new Error(`Turn ${turn} produced no result`);
                    await sleep(200);
                }
                await quiesce(5_000, 120_000);
                const entries = turnProxy.entries();
                const turnWitnesses = collectWitnesses();
                printSessionWrites(`p03redesign.F1.turn${turn}`, readSessionWrites(turnWitnesses, sessionId, callerOfPid));
                f1Turns.push({
                    sessionId,
                    pendingLocalId: localId,
                    witnesses: turnWitnesses,
                    requests: counted(entries),
                });
                // Turn 0 opens the Agent and changes the Machine, which the daemon reads back at its next 30 s check.
                if (turn === 0) await waitForDaemonCheck();
            }
        };
    }, 900_000);

    afterAll(async () => {
        await daemon?.stop().catch(() => {});
        await proxy?.stop().catch(() => {});
        await server?.stop().catch(() => {});
    }, 120_000);

    it('attributes every request at the server boundary to its calling process', () => {
        const all = [...(f2?.requests ?? []), ...(f4 ?? [])];
        expect(all.length).toBeGreaterThan(0);
        expect({ unattributed, unknownCallers: all.filter((r) => r.caller.startsWith('other:')).map((r) => `${r.caller} ${r.route}`) })
            .toEqual({ unattributed: [], unknownCallers: [] });
    });

    // The daemon publishes the folder's Project on the new Session while the host publishes its own facts. That costs one
    // ownership read and two Account mode reads, and up to two catch-up reads (one with a mode read) in the host. A write
    // that loses the version race is repeated after one more Session read and mode read; which side loses, and how often,
    // depends on timing. The host also reads once for a message that waited while the Agent's terminal started.
    // Any other daemon read, such as one that a first message would wait for, belongs to the start itself.
    const isBackgroundStartRead = ({ caller, purpose, owner }: ReturnType<typeof classifyF2SessionDetailReads>['s2LaunchOrUnclassified'][number]) =>
        purpose === 'session-detail:metadata-wait-catchup'
        || (caller === 'host' && (purpose === 'session-detail:explicit-drain' || purpose === 'session-detail:startup-drain'))
        || (caller === 'daemon' && owner === 'project-registration');
    const countLostMetadataRaces = (writes: NonNullable<typeof f2>['writes']) =>
        writes.length - new Set(writes.map(({ version }) => version)).size;

    it('p03redesign.S2: the daemon creates one plain Session and the host attaches from the create reply', () => {
        const { requests, sessionId, runningSessionId, witnesses, writes } = f2!;
        const creates = requests.filter((request) => request.method === 'POST' && request.route === '/v1/sessions');
        const reads = classifyF2SessionDetailReads(sessionId, runningSessionId, requests, witnesses);
        console.info(`[p03redesign.S2] creators=${JSON.stringify(creates.map(({ caller }) => caller))} reads=${JSON.stringify(reads)}`);
        expect(creates.map(({ caller }) => caller)).toEqual(['daemon']);
        expect(reads.s2LaunchOrUnclassified.filter((read) => !isBackgroundStartRead(read))).toEqual([]);
        expect(reads.s2LaunchOrUnclassified.length).toBeLessThanOrEqual(4 + countLostMetadataRaces(writes));
        expect(reads.s2InitialAccountViewRecovery).toBeLessThanOrEqual(1);
    });

    it('p03redesign.S2: happier claude attaches to a daemon-created Session visible to another credential', async () => {
        const { sessionId, requests } = await runTerminalLaunch();
        expect(sessionId).toBeTruthy();
        expect(requests.filter((request) => request.method === 'POST' && request.route === '/v1/sessions')
            .map((request) => request.caller)).toEqual(['daemon']);
    }, 180_000);

    // F2 target (PLAN Gate §1): Start = daemon `1 POST /v1/sessions` (+1 first-input enqueue only with a prompt), ≤1 mode read
    // plus the Project publication's,
    // 0 launch snapshot reads; host `1 publisher claim + ≤1 initial Account-view recovery read + ≤6 metadata writes` (+1 per lost race); processes on a warm
    // host `0 host + 1 holder + 1 Agent`, 0 CLI probes. Kept: ≤1 forced Account-settings read per spawn (ledger);
    // daemon feed reads are the recorded term `a`.
    it('p03redesign.F2: one plain create on a warm host costs the target requests and processes', () => {
        const { sessionId, runningSessionId, requests, witnesses, launches, newProcesses, writes } = f2!;
        console.info(`[p03redesign.F2] requests=${requests.length} ${JSON.stringify(tally(requests))} launches=${JSON.stringify(launches)} newProcesses=${JSON.stringify(newProcesses)}`);
        const kept = (r: CountedRequest) => (r.caller === 'daemon' && isFeedRead(r))
            || (r.caller === 'daemon' && r.method === 'GET' && r.route === '/v2/account/settings');
        const measured = requests.filter((r) => !kept(r));
        const detailReads = classifyF2SessionDetailReads(sessionId, runningSessionId, measured, witnesses);
        const lostRaces = countLostMetadataRaces(writes);
        const isCreate = (r: CountedRequest) => r.method === 'POST' && r.route === '/v1/sessions';
        const daemonSessionCreates = measured.filter(r => r.caller === 'daemon' && isCreate(r)).length;
        const runnerSessionCreates = measured.filter(r => r.caller !== 'daemon' && isCreate(r)).length;
        console.info(`[p03redesign.F2.owners] ${JSON.stringify({ daemonSessionCreates, runnerSessionCreates, ...detailReads })}`);
        expect({
            daemonSessionCreates,
            runnerSessionCreates,
            lostMetadataRacesOverThree: Math.max(0, lostRaces - 3),
            // One for the create, three for the Project publication described above, one per lost race.
            modeReadsOverFour: Math.max(0, measured.filter(isModeRead).length - 4 - lostRaces),
            sessionSnapshotReads: detailReads.s2LaunchOrUnclassified.filter((read) => !isBackgroundStartRead(read)).length,
            backgroundStartReadsOverFour: Math.max(0, detailReads.s2LaunchOrUnclassified.length - 4 - lostRaces),
            initialAccountViewRecoveryReadsOverOne: Math.max(0, detailReads.s2InitialAccountViewRecovery - 1),
            forcedSettingsReadsOverOne: Math.max(0, requests.filter((r) => r.caller === 'daemon' && r.route === '/v2/account/settings').length - 1),
            // Metadata writes are `PATCH /v2/sessions/:id`, or the same patch on the socket of a protected runner.
            hostMetadataWritesOverSix: Math.max(0, writes.filter((write) => write.caller === 'host').length - 6 - lostRaces),
            agentCliProbes: launches.filter((argv) => argv.includes('--help') || (argv[0] === 'auth' && argv[1] === 'status') || argv.includes('--version')).length,
            hostProcesses: newProcesses.filter((c) => c === 'host').length,
            holderProcesses: newProcesses.filter((c) => c === 'holder').length,
            agentProcesses: newProcesses.filter((c) => c === 'agent').length,
        }).toEqual({
            daemonSessionCreates: 1,
            runnerSessionCreates: 0,
            lostMetadataRacesOverThree: 0,
            modeReadsOverFour: 0,
            sessionSnapshotReads: 0,
            backgroundStartReadsOverFour: 0,
            initialAccountViewRecoveryReadsOverOne: 0,
            forcedSettingsReadsOverOne: 0,
            hostMetadataWritesOverSix: 0,
            agentCliProbes: 0,
            hostProcesses: 0,
            holderProcesses: 1,
            agentProcesses: 1,
        });
    });

    describe('steady Turns', () => {
        beforeAll(async () => {
            const previousUnattributed = unattributed.length;
            await runTurns();
            expect(unattributed.slice(previousUnattributed)).toEqual([]);
            expect(f1Turns.flatMap((turn) => turn.requests)
                .filter((request) => request.caller.startsWith('other:'))
                .map(({ caller, method, route }) => ({ caller, method, route }))).toEqual([]);
        }, 900_000);

        it('p03redesign.F1: a steady Turn costs only enqueue, claim and the recorded terms', () => {
            console.info(`[p03redesign.F1] perTurn=${JSON.stringify(f1Turns.map(({ requests }) => ({ total: requests.length, ...tally(requests) })))}`);
            f1Turns.forEach((turn, index) => printOrigins(`p03redesign.F1.turn${index}`, turn.witnesses));
            console.info(`[p03redesign.F1.memory-detail] perTurn=${JSON.stringify(f1Turns.map(({ requests }) => requests.filter(
                ({ caller, recorded }) => caller === 'daemon' && recorded.headers['x-happier-request-purpose'] === 'session-detail:memory-change',
            ).length))}`);

            const memoryPageSchema = z.object({
                hasMore: z.literal(false),
                nextAfterSeq: z.null(),
                publicationBlocked: z.optional(z.literal(false)),
                messages: z.array(z.object({
                    seq: z.number().int().positive(),
                    localId: z.string().nullable().optional(),
                    messageRole: z.string().nullable().optional(),
                })),
            });
            type Candidate = RecordedCountedRequest;
            const readTerminalMemoryPage = (request: Candidate, turn: TurnRequests) => {
                if (request.caller !== 'indexer' || request.method !== 'GET' || request.recorded.statusCode !== 200) return undefined;
                const url = new URL(request.recorded.path, 'http://fixture.invalid');
                if (url.pathname !== `/v1/sessions/${encodeURIComponent(turn.sessionId)}/messages`
                    || url.searchParams.get('scope') !== 'main'
                    || url.searchParams.get('roles') !== SESSION_MEMORY_TRANSCRIPT_ROLES.join(',')
                    || url.searchParams.has('beforeSeq')) return undefined;
                const result = memoryPageSchema.safeParse(readCapturedJson(request.recorded.responseBody));
                return result.success && result.data.messages.length > 0
                    ? { afterSeq: url.searchParams.get('afterSeq'), rows: result.data.messages }
                    : undefined;
            };

            const witnessForTurn = (request: Candidate, turn: TurnRequests) => findGetWitness(request, turn.requests, turn.witnesses);
            const pendingSnapshotSchema = z.object({
                pendingVersion: z.number().int().nonnegative().optional(),
                pending: z.array(z.object({ localId: z.string(), messageRole: z.string().nullable().optional() })),
            });

            const waitingActivationSessionSchema = z.object({
                session: z.object({
                    id: z.string(),
                    pendingActivationAuthorization: z.object({
                        requestId: z.string(),
                        status: z.literal('waiting'),
                    }),
                }),
            });

            const initialActivationWitness = (request: Candidate, turn: TurnRequests) => {
                if (request.caller !== 'daemon' || request.method !== 'GET' || request.recorded.statusCode !== 200
                    || request.recorded.path.split('?')[0] !== `/v2/sessions/${encodeURIComponent(turn.sessionId)}`) return undefined;
                const get = witnessForTurn(request, turn);
                if (get?.owner !== 'activation-session-detail:first') return undefined;
                const snapshot = waitingActivationSessionSchema.safeParse(readCapturedJson(request.recorded.responseBody));
                return snapshot.success && snapshot.data.session.id === turn.sessionId
                    && snapshot.data.session.pendingActivationAuthorization.requestId === turn.pendingLocalId ? get : undefined;
            };

            // Each exception needs an exact witness and a stable identity across Turns.
            const ruledReads = [
                {
                    name: 'first activation Session authority (09:05)',
                    max: 1,
                    key(request: Candidate, turn: TurnRequests) {
                        return initialActivationWitness(request, turn) ? `${turn.sessionId}:${turn.pendingLocalId}` : undefined;
                    },
                },
                {
                    name: 'activation Account mode gap (09:14)',
                    max: 1,
                    key(request: Candidate, turn: TurnRequests) {
                        if (request.caller !== 'daemon' || request.method !== 'GET' || request.recorded.statusCode !== 200
                            || request.recorded.path !== '/v1/account/encryption/currentness') return undefined;
                        const get = witnessForTurn(request, turn);
                        if (!get?.owner.startsWith('activation-mode-gap:')) return undefined;
                        const activationStarted = turn.requests.some(candidate => {
                            const initial = initialActivationWitness(candidate, turn);
                            return initial?.pid === get.pid && BigInt(initial.at) < BigInt(get.at);
                        });
                        return activationStarted ? `${turn.sessionId}:${turn.pendingLocalId}` : undefined;
                    },
                },
                {
                    name: 'Pending activation eligibility (06:36)',
                    max: 2,
                    key(request: Candidate, turn: TurnRequests) {
                        if (request.caller !== 'daemon' || request.method !== 'GET' || request.recorded.statusCode !== 200
                            || request.recorded.path !== `/v2/sessions/${encodeURIComponent(turn.sessionId)}/pending`) return undefined;
                        const owner = witnessForTurn(request, turn)?.owner;
                        // The second look before a start. The running host may have claimed the row since the first look.
                        if (owner === 'activation-candidate') {
                            return turn.requests.some(candidate => initialActivationWitness(candidate, turn))
                                ? `${turn.sessionId}:${turn.pendingLocalId}` : undefined;
                        }
                        if (owner !== 'activation') return undefined;
                        const snapshot = pendingSnapshotSchema.safeParse(readCapturedJson(request.recorded.responseBody));
                        if (!snapshot.success || !snapshot.data.pending.some(row => row.localId === turn.pendingLocalId && row.messageRole === 'user')) return undefined;
                        return `${turn.sessionId}:${turn.pendingLocalId}`;
                    },
                },
                {
                    name: 'first unresolved Pending custody gap (07:07)',
                    max: 1,
                    key(request: Candidate, turn: TurnRequests) {
                        if (request.caller !== 'host' || request.method !== 'GET' || request.recorded.statusCode !== 200
                            || request.recorded.path !== `/v2/sessions/${encodeURIComponent(turn.sessionId)}/pending?includeDiscarded=true`) return undefined;
                        const get = witnessForTurn(request, turn);
                        if (!get || (get.owner !== 'custody-preclaim' && get.owner !== 'custody-push')) return undefined;
                        // The ACK claimed this Turn's only new row from an empty held set on this host.
                        const priorClaim = turn.witnesses.find(witness => witness.kind === 'first-claim-ack' && witness.pid === get.pid
                            && witness.sessionId === turn.sessionId && witness.localId === turn.pendingLocalId
                            && BigInt(witness.at) < BigInt(get.at));
                        if (!priorClaim || priorClaim.kind !== 'first-claim-ack') return undefined;
                        const snapshot = pendingSnapshotSchema.safeParse(readCapturedJson(request.recorded.responseBody));
                        if (!snapshot.success || snapshot.data.pendingVersion !== priorClaim.version + 1
                            || !snapshot.data.pending.some(row => row.localId === turn.pendingLocalId)) return undefined;
                        if (get.pendingPush && (get.pendingPush.sessionId !== turn.sessionId
                            || get.pendingPush.version !== snapshot.data.pendingVersion)) return undefined;
                        return `${turn.sessionId}:${turn.pendingLocalId}:${snapshot.data.pendingVersion}`;
                    },
                },
                {
                    // After its connection to a plain http Home closed, each process asks once which Home answers before it
                    // sends the sign-in again. That follows the pause, not the message: any one Turn can carry it.
                    name: 'Home identity after a closed connection',
                    max: 1,
                    key(request: Candidate, turn: TurnRequests, turnIndex: number) {
                        if (request.method !== 'GET' || request.recorded.statusCode !== 200 || request.recorded.path !== '/v1/features') return undefined;
                        const get = witnessForTurn(request, turn);
                        return get?.owner === 'home-identity-check' ? `${turnIndex}:${get.pid}` : undefined;
                    },
                },
                {
                    // The daemon reads its own Machine again after that record changed. The change falls into any one Turn;
                    // a message that caused it would show in the next Turn too, and only one is free.
                    name: 'changed Machine record',
                    max: 1,
                    key(request: Candidate, turn: TurnRequests, turnIndex: number) {
                        if (turnIndex === 0 || request.caller !== 'daemon' || request.recorded.statusCode !== 200
                            || !['GET /v1/machines/:id', 'POST /v1/machines/read-batch'].includes(`${request.method} ${request.route}`)) return undefined;
                        const announced = turn.requests.some(feed => {
                            if (feed.caller !== 'daemon' || !isFeedRead(feed)) return false;
                            const page = z.object({ changes: z.array(z.object({ kind: z.string() })) }).safeParse(readCapturedJson(feed.recorded.responseBody));
                            return page.success && page.data.changes.some(change => change.kind === 'machine');
                        });
                        return announced ? request.route : undefined;
                    },
                },
                {
                    name: 'message-origin Follow (06:36)',
                    max: 1,
                    key(request: Candidate, turn: TurnRequests) {
                        if (request.caller !== 'daemon' || request.method !== 'POST' || request.recorded.statusCode !== 200
                            || request.recorded.path !== `/v2/sessions/${encodeURIComponent(turn.sessionId)}/follows/occurrence-routes`) return undefined;
                        const body = SessionFollowObserveSourceRoutesRequestV1Schema.safeParse(readCapturedJson(request.recorded.body));
                        if (!body.success || !('sourceMessage' in body.data) || !body.data.sourceMessage) return undefined;
                        return `${turn.sessionId}:${body.data.sourceMessage.seq}:${body.data.sourceMessage.localId}`;
                    },
                },
                {
                    name: 'cold Memory snapshot (06:51)',
                    bucket: 'Memory user row',
                    max: 1,
                    key(request: Candidate, turn: TurnRequests, turnIndex: number) {
                        const page = readTerminalMemoryPage(request, turn);
                        return turnIndex === 0 && page?.afterSeq === null
                            && page.rows.some((row) => row.messageRole === 'user' && row.localId === turn.pendingLocalId)
                            ? `${turn.sessionId}:${turn.pendingLocalId}` : undefined;
                    },
                },
                {
                    name: 'cold host transcript local-ID baseline (08:44)',
                    max: 1,
                    key(request: Candidate, turn: TurnRequests, turnIndex: number) {
                        if (turnIndex !== 0 || request.caller !== 'host' || request.method !== 'GET'
                            || request.recorded.statusCode !== 200 || request.recorded.path.split('?')[0] !==
                                `/v1/sessions/${encodeURIComponent(turn.sessionId)}/messages`) return undefined;
                        const get = witnessForTurn(request, turn);
                        return get?.owner === 'cold-host-transcript-baseline' ? `${turn.sessionId}:${get.pid}` : undefined;
                    },
                },
                {
                    name: 'external Follow lifecycle boundary (08:44)',
                    max: 1,
                    key(request: Candidate, turn: TurnRequests, turnIndex: number) {
                        if (request.caller !== 'daemon' || request.method !== 'GET' || request.recorded.statusCode !== 200
                            || request.recorded.path.split('?')[0] !== `/v2/sessions/${encodeURIComponent(turn.sessionId)}`) return undefined;
                        const get = witnessForTurn(request, turn);
                        if (!get?.owner.startsWith('external-follow:')) return undefined;
                        // This fixture crosses one lease lifecycle per Session. A second same-boundary read stays charged.
                        const bind = turn.witnesses.find(witness => witness.kind === 'get' && witness.owner === 'external-follow:bind'
                            && witness.pid === get.pid && witness.path.split('?')[0] === get.path.split('?')[0]
                            && BigInt(witness.at) <= BigInt(get.at));
                        return bind ? `${turn.sessionId}:${turnIndex}:${get.owner}` : undefined;
                    },
                },
                {
                    name: 'Memory Home-minted user gap (05:23)',
                    bucket: 'Memory user row',
                    max: 1,
                    key(request: Candidate, turn: TurnRequests) {
                        const page = readTerminalMemoryPage(request, turn);
                        if (!page || page.rows.length !== 1) return undefined;
                        const [row] = page.rows;
                        return row && row.messageRole === 'user' && row.localId === turn.pendingLocalId && page.afterSeq === String(row.seq - 1)
                            ? `${turn.sessionId}:${turn.pendingLocalId}` : undefined;
                    },
                },
                {
                    name: 'Memory exact agent gap at worker wake (08:54)',
                    max: 1,
                    key(request: Candidate, turn: TurnRequests) {
                        const page = readTerminalMemoryPage(request, turn);
                        if (!page || page.rows.length !== 1) return undefined;
                        const [row] = page.rows;
                        const get = witnessForTurn(request, turn);
                        if (!row || row.messageRole !== 'agent' || page.afterSeq !== String(row.seq - 1) || get?.owner !== 'memory') return undefined;
                        const observed = turn.witnesses.filter((witness): witness is z.infer<typeof memoryWakeSchema> & { pid: number } =>
                            witness.kind === 'memory-wake' && witness.pid === get.pid && witness.sessionId === turn.sessionId
                            && BigInt(witness.at) < BigInt(get.at)).at(-1);
                        if (observed?.seq !== row.seq || observed.hasLocalRow) return undefined;
                        // Only the worker input can show whether the covering batch was available at this wake.
                        return `${turn.sessionId}:${page.afterSeq}:${row.seq}`;
                    },
                },
            ];

            const seen = new Map<string, number>();
            const matched = new Map<string, number>();
            const excess = new Map<string, number>();
            const charges = f1Turns.map((turn, turnIndex) => {
                const remaining = turn.requests.filter((request) => {
                    for (const rule of ruledReads) {
                        const evidence = rule.key(request, turn, turnIndex);
                        if (evidence === undefined) continue;
                        const key = `${rule.bucket ?? rule.name}:${evidence}`;
                        const occurrences = (seen.get(key) ?? 0) + 1;
                        seen.set(key, occurrences);
                        // A duplicate occurrence stays in the zero-cap census.
                        if (occurrences > rule.max) {
                            excess.set(key, occurrences - rule.max);
                            return true;
                        }
                        matched.set(rule.name, (matched.get(rule.name) ?? 0) + 1);
                        return false;
                    }
                    return true;
                });
                return {
                    modeReads: remaining.filter(isModeRead).length,
                    hostFeedReads: remaining.filter((r) => r.caller === 'host' && isFeedRead(r)).length,
                    hostTranscriptReads: remaining.filter((r) => r.caller === 'host' && r.method === 'GET' && /\/messages/u.test(r.route)).length,
                    pendingListReads: remaining.filter((r) => r.caller !== 'driver' && r.method === 'GET' && /\/pending/u.test(r.route)).length,
                    usageHttp: remaining.filter((r) => /usage/u.test(r.route) && r.method === 'POST').length,
                    indexerReads: remaining.filter((r) => r.caller === 'indexer').length,
                    daemonNonFeedReads: remaining.filter((r) => r.caller === 'daemon' && !isFeedRead(r)).length,
                    followRouteReads: remaining.filter((r) => /follow/u.test(r.route)).length,
                    workflowOriginPulls: remaining.filter((r) => /workflow|execution-runs|origin/u.test(r.route)).length,
                };
            });
            console.info(`[p03redesign.F1.witnesses] perTurn=${JSON.stringify(f1Turns.map(turn => {
                const counts: Record<string, number> = {};
                for (const witness of turn.witnesses) {
                    const key = witness.kind === 'get' ? witness.owner : witness.kind;
                    counts[key] = (counts[key] ?? 0) + 1;
                }
                return counts;
            }))}`);
            console.info(`[p03redesign.F1.memory-order] ${JSON.stringify(f1Turns.map(turn => ({
                pages: turn.requests.flatMap(request => {
                    const page = readTerminalMemoryPage(request, turn);
                    if (!page) return [];
                    const witness = witnessForTurn(request, turn);
                    return [{ after: page.afterSeq, seqs: page.rows.map(row => row.seq), at: witness?.at }];
                }),
                witnesses: turn.witnesses.filter(witness => witness.kind === 'memory-wake' || witness.kind === 'memory-local-post')
                    .map(({ kind, at, ...witness }) => ({ kind, at, ...('seq' in witness ? { seq: witness.seq, hasLocalRow: witness.hasLocalRow }
                        : 'seqs' in witness ? { seqs: witness.seqs } : {}) })),
            })))}`);
            console.info(`[p03redesign.F1.classes] charged=${JSON.stringify(charges)} matched=${JSON.stringify(Object.fromEntries(matched))} duplicates=${JSON.stringify(Object.fromEntries(excess))}`);
            const none = { modeReads: 0, hostFeedReads: 0, hostTranscriptReads: 0, pendingListReads: 0, usageHttp: 0,
                indexerReads: 0, daemonNonFeedReads: 0, followRouteReads: 0, workflowOriginPulls: 0 };
            // The first Turn also opens the Agent and settles the start; what it may read is what was measured.
            const firstTurn = { ...none, modeReads: 6, hostFeedReads: 2, indexerReads: 1, daemonNonFeedReads: 8 };
            // Every later Turn is judged by itself, so one dear Turn cannot hide behind two cheap ones.
            const laterTurn = { ...none, daemonNonFeedReads: 1 };
            const overLimit = charges.map((charge, index) => Object.entries(charge)
                .filter(([name, reads]) => reads > (index === 0 ? firstTurn : laterTurn)[name as keyof typeof none]));
            expect(overLimit).toEqual(charges.map(() => []));
        });

    });

    // F4 target (PLAN Gate §1): settled idle `requests/min = 0` from every caller; liveness travels on sockets.
    it('p03redesign.F4: a settled stack with one idle Session sends 0 HTTP requests per minute', () => {
        console.info(`[p03redesign.F4] window=${IDLE_WINDOW_MS}ms requests=${f4!.length} ${JSON.stringify(tally(f4!))}`);
        expect(f4!.length).toBe(0);
    });

    it('p03redesign.F4: limits settled idle timer fires by role', () => {
        const firesByRole = new Map<string, number>();
        for (const { role, fires } of f4Timers) firesByRole.set(role, (firesByRole.get(role) ?? 0) + fires);
        console.info(`[p03redesign.F4.timers] window=${IDLE_WINDOW_MS}ms firesByRole=${JSON.stringify(Object.fromEntries(firesByRole))} sites=${JSON.stringify([...f4Timers].sort((a, b) => b.fires - a.fires))}`);

        expect(REQUIRED_TIMER_ROLES.filter(role => !f4ObservedRoles.has(role)), 'roles missing census snapshots').toEqual([]);
        expect([...firesByRole.keys()].filter(role => !Object.hasOwn(IDLE_TIMER_BUDGET, role)), 'unbudgeted timer roles').toEqual([]);
        for (const role of Object.keys(IDLE_TIMER_BUDGET) as TimerRole[]) {
            expect(firesByRole.get(role) ?? 0, `${role} timer fires in one idle minute`).toBeLessThanOrEqual(IDLE_TIMER_BUDGET[role]);
        }
    });
});
