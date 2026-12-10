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
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';

import { SessionFollowObserveSourceRoutesRequestV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { SESSION_MEMORY_TRANSCRIPT_ROLES } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';

import { createTestAuth } from '../../src/testkit/auth';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { startHttpRequestRecordingProxy, type HttpRequestRecordingProxy, type RecordedHttpProxyRequest } from '../../src/testkit/httpRequestRecordingProxy';
import { enqueuePendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { sleep } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

type Caller = 'driver' | 'daemon' | 'host' | 'holder' | 'indexer' | 'agent' | `other:${string}`;
type CountedRequest = Readonly<{ caller: Caller; method: string; route: string }>;
type TurnRequests = Readonly<{
    sessionId: string;
    pendingLocalId: string;
    requests: readonly (CountedRequest & { recorded: RecordedHttpProxyRequest })[];
}>;

function readCapturedJson(body: RecordedHttpProxyRequest['body']): unknown {
    if (!body?.complete || body.truncated) return undefined;
    try {
        return JSON.parse(body.text);
    } catch {
        return undefined;
    }
}

const TURNS = 3;
// Every Node process of the stack (server, daemon, host, Memory worker, Agent) counts its timer fires per site.
const TIMER_CENSUS_PRELOAD = fileURLToPath(new URL('../../src/testkit/process/timerFireCensusPreload.mjs', import.meta.url));
type TimerCensusSnapshot = Readonly<{ pid: number; fires: Readonly<Record<string, number>> }>;
const IDLE_WINDOW_MS = 60_000;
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

const isModeRead = (r: CountedRequest) => r.method === 'GET' && r.route.startsWith('/v1/account/encryption');
const isFeedRead = (r: CountedRequest) => r.method === 'GET' && r.route.startsWith('/v2/changes');
const isSessionSnapshotRead = (r: CountedRequest) => r.method === 'GET' && /^\/v2\/sessions\/:id$/u.test(r.route);

describe('core e2e: p03redesign flow shapes (F1 Turn, F2 Session creation, F4 settled idle)', () => {
    let server: StartedServer | null = null;
    let proxy: HttpRequestRecordingProxy | null = null;
    let daemon: StartedDaemon | null = null;
    const callerByPort = new Map<number, Caller>();
    const unattributed: string[] = [];
    let f2: { requests: CountedRequest[]; launches: string[][]; newProcesses: Caller[] } | null = null;
    const f1Turns: TurnRequests[] = [];
    let runTurns: () => Promise<void>;
    let f4: CountedRequest[] | null = null;
    let f4Timers: { role: string; site: string; fires: number }[] = [];
    let f4ObservedRoles: ReadonlySet<string>;

    const counted = (entries: readonly RecordedHttpProxyRequest[]): CountedRequest[] => entries.map((entry) => ({
        caller: (entry.clientPort === null ? undefined : callerByPort.get(entry.clientPort)) ?? 'other:unattributed',
        method: entry.method,
        route: entry.upgraded ? `UPGRADE ${routeOf(entry.path)}` : routeOf(entry.path),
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
        const withTimerCensus = (nodeOptions: string | undefined) => ({
            NODE_OPTIONS: [nodeOptions, `--import=${pathToFileURL(TIMER_CENSUS_PRELOAD).href}`].filter(Boolean).join(' '),
            HAPPIER_E2E_TIMER_CENSUS_DIR: timerCensusDir,
        });
        server = await startServerLight({ testDir, dbProvider: 'sqlite', extraEnv: withTimerCensus(process.env.NODE_OPTIONS) });
        const readTimerCensus = (): TimerCensusSnapshot[] => {
            return readdirSync(timerCensusDir).filter((name) => name.endsWith('.json'))
                .map((name) => JSON.parse(readFileSync(join(timerCensusDir, name), 'utf8')) as TimerCensusSnapshot);
        };
        const auth = await createTestAuth(server.baseUrl);
        let daemonPid = -1;
        let proxyPort = -1;
        proxy = await startHttpRequestRecordingProxy({
            targetBaseUrl: server.baseUrl,
            captureRequestBody: (entry) => entry.method === 'POST'
                && routeOf(entry.path) === '/v2/sessions/:id/follows/occurrence-routes',
            captureResponseBody: (entry) => entry.method === 'GET'
                && routeOf(entry.path) === '/v1/sessions/:id/messages'
                && new URL(entry.path, 'http://fixture.invalid').searchParams.get('roles') === SESSION_MEMORY_TRANSCRIPT_ROLES.join(','),
            onRequestStart: (request) => {
                const port = request.clientPort;
                if (port === null || callerByPort.has(port)) return;
                const table = processTable();
                const candidates = new Set([...descendantsOf(process.pid, table), ...descendantsOf(daemonPid, table)]);
                const pid = existsSync('/proc/net/tcp') ? ownerPidFromProc(port, proxyPort, candidates) : ownerPidFromLsof(port, proxyPort);
                if (pid === null) { unattributed.push(`${request.method} ${routeOf(request.path)}`); return; }
                callerByPort.set(port, classify(pid, daemonPid, table.get(pid)?.command ?? ''));
            },
        });
        proxyPort = Number(new URL(proxy.baseUrl).port);

        const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
        await mkdir(daemonHomeDir, { recursive: true });
        await seedCliAuthForTestAccount({ cliHome: daemonHomeDir, serverUrl: proxy.baseUrl, auth, mode: 'legacy' });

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
        };
        daemon = await startTestDaemon({ testDir, happyHomeDir: daemonHomeDir, env, cleanupDescendantsOnExit: true });
        daemonPid = daemon.state.pid;
        await quiesce(5_000, 180_000);

        const spawn = async (name: string) => {
            const directory = resolve(join(testDir, name));
            await mkdir(directory, { recursive: true });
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
        await spawn('workspace-1');
        await quiesce(5_000, 180_000);
        // F4: settled idle window with one idle Session. Census files are rewritten within 1 s of a change.
        await sleep(2_000);
        const processesBeforeIdle = processTable();
        const serverPid = server.proc.child.pid ?? -1;
        const serverTree = descendantsOf(serverPid, processesBeforeIdle);
        const timersBefore = new Map(readTimerCensus().map((snapshot) => [snapshot.pid, snapshot.fires]));
        proxy.clear();
        await sleep(IDLE_WINDOW_MS);
        f4 = counted(proxy.entries());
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
        const sessionId = await spawn('workspace-2');
        await quiesce(5_000, 180_000);
        const after = processTable();
        f2 = {
            requests: counted(proxy.entries()),
            launches: (await readLaunches()).slice(launchesBefore),
            newProcesses: [...descendantsOf(daemonPid, after)].filter((pid) => !beforeTree.has(pid))
                .map((pid) => classify(pid, daemonPid, after.get(pid)?.command ?? '')),
        };

        const turnProxy = proxy;
        runTurns = async () => {
            // Resolve the spawned Session's content key before starting the per-Turn census.
            const { selectedSecret, selectedUsesDataKeyVariant } = await readDecryptedSessionMetadataV2({
                baseUrl: turnProxy.baseUrl, token: auth.token, sessionId,
                machineKeys: [auth.accountMachineKey],
                accountEncryptionMaterials: [{ type: 'legacy', secret: auth.accountSigningSeed }],
            });
            if (!selectedSecret || !selectedUsesDataKeyVariant) {
                throw new Error('Expected the spawned Session to have its own content key');
            }
            // F1: steady Turns on Session 2 (the first Turn's birth metadata writes are measured too).
            for (let turn = 0; turn < TURNS; turn += 1) {
                const resultsBefore = await turnResults();
                turnProxy.clear();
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
                f1Turns.push({
                    sessionId,
                    pendingLocalId: localId,
                    requests: counted(entries).map((request, index) => ({ ...request, recorded: entries[index]! })),
                });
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

    // F2 target (PLAN Gate §1): Start = daemon `1 POST /v1/sessions` (+1 first-input enqueue only with a prompt), 0 mode reads,
    // 0 Session re-reads; host `1 publisher claim + 0 snapshot reads + ≤1 metadata write`, 0 mode reads; processes on a warm
    // host `0 host + 1 holder + 1 Agent`, 0 CLI probes. Kept: ≤1 forced Account-settings read per spawn (ledger);
    // daemon feed reads are the recorded term `a`.
    it.fails('p03redesign.F2: one plain create on a warm host costs the target requests and processes', () => {
        const { requests, launches, newProcesses } = f2!;
        console.info(`[p03redesign.F2] requests=${requests.length} ${JSON.stringify(tally(requests))} launches=${JSON.stringify(launches)} newProcesses=${JSON.stringify(newProcesses)}`);
        const kept = (r: CountedRequest) => (r.caller === 'daemon' && isFeedRead(r))
            || (r.caller === 'daemon' && r.method === 'GET' && r.route === '/v2/account/settings');
        const measured = requests.filter((r) => !kept(r));
        expect({
            daemonSessionCreates: measured.filter((r) => r.caller === 'daemon' && r.method === 'POST' && r.route === '/v1/sessions').length,
            modeReads: measured.filter(isModeRead).length,
            sessionSnapshotReads: measured.filter(isSessionSnapshotRead).length,
            forcedSettingsReadsOverOne: Math.max(0, requests.filter((r) => r.caller === 'daemon' && r.route === '/v2/account/settings').length - 1),
            hostMetadataWritesOverOne: Math.max(0, measured.filter((r) => r.caller === 'host' && r.method !== 'GET' && /metadata/u.test(r.route)).length - 1),
            agentCliProbes: launches.filter((argv) => argv.includes('--help') || (argv[0] === 'auth' && argv[1] === 'status') || argv.includes('--version')).length,
            hostProcesses: newProcesses.filter((c) => c === 'host').length,
        }).toEqual({
            daemonSessionCreates: 1,
            modeReads: 0,
            sessionSnapshotReads: 0,
            forcedSettingsReadsOverOne: 0,
            hostMetadataWritesOverOne: 0,
            agentCliProbes: 0,
            hostProcesses: 0,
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

        it.fails('p03redesign.F1: a steady Turn costs only enqueue, claim and the recorded terms', () => {
            console.info(`[p03redesign.F1] perTurn=${JSON.stringify(f1Turns.map(({ requests }) => ({ total: requests.length, ...tally(requests) })))}`);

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
            type Candidate = TurnRequests['requests'][number];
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

            // Each exception needs an exact witness and a stable identity across Turns.
            const ruledReads = [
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
            ];

            const seen = new Map<string, number>();
            const matched = new Map<string, number>();
            const charges = f1Turns.map((turn, turnIndex) => {
                const remaining = turn.requests.filter((request) => {
                    for (const rule of ruledReads) {
                        const evidence = rule.key(request, turn, turnIndex);
                        if (evidence === undefined) continue;
                        const key = `${rule.bucket ?? rule.name}:${evidence}`;
                        const occurrences = (seen.get(key) ?? 0) + 1;
                        seen.set(key, occurrences);
                        // A duplicate occurrence stays in the zero-cap census.
                        if (occurrences > rule.max) return true;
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
            console.info(`[p03redesign.F1.classes] charged=${JSON.stringify(charges)} matched=${JSON.stringify(Object.fromEntries(matched))}`);
            expect(charges).toEqual(f1Turns.map(() => ({
                modeReads: 0,
                hostFeedReads: 0,
                hostTranscriptReads: 0,
                pendingListReads: 0,
                usageHttp: 0,
                indexerReads: 0,
                daemonNonFeedReads: 0,
                followRouteReads: 0,
                workflowOriginPulls: 0,
            })));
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
