import { describe, expect, it, vi } from 'vitest';
import { createProcessOwnershipRuntime } from '@/daemon/processes/ownership/processOwnershipRuntime';
import type { HappierProcessRoot } from '@/daemon/processes/ownership/types';
import { processFactToCensusRow } from '@/processes/classification/projectProcessLineage';
import {
    DaemonLocalServiceSessionProgramSummaryWatchResponseV1Schema,
    LocalServiceInventorySnapshotV1Schema,
    type LocalServiceSessionProgramSummaryV1,
} from '@happier-dev/protocol/local/services/inventory/v1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { RpcHandler } from '@/api/rpc/types';
import { registerDaemonLocalServicesMachineRpcHandlers } from '@/rpc/handlers/daemonLocalServices';
import { LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { configuration } from '@/configuration';
import { formatProcessOwnerTag } from '@/processes/ownerTag';
import { invalidateProcessLaunchDiscovery } from '@/processes/launchNotification';
import { applyLocalServiceInventorySnapshot, createLocalServiceInventoryState } from '../../../../../../apps/ui/sources/sync/domains/local/services/inventory/store';
import { buildLocalServiceRows } from '../../../../../../apps/ui/sources/sync/domains/local/services/serviceRow';

import { createLocalServicesDaemonRuntimeActionExecutor } from './actions/runtimeActionExecutor';
import { createLocalServicesDaemonFeatureGate } from './featureGate';
import { createLocalServicesDaemonRuntime } from './runtime';
import { createLocalServiceEndpointEnricher } from './inventory/endpoint';
import { projectLocalServiceInventorySnapshotV1 } from './inventory/wire';
import { createTerminalProcessRegistry } from './inventory/terminalRegistry';
import type { LocalServiceProcessFact } from './inventory/provenance';

describe('Services inventory admission', () => {
    it('marks a listening Session PTY root as closing its terminal and leaves its listening child unmarked', async () => {
        const machineId = 'machine-a';
        const sessionId = 'session-a';
        const cwd = '/tmp/session-listeners';
        const terminalRegistry = createTerminalProcessRegistry();
        terminalRegistry.registerTerminalProcesses({ terminalKey: 'shell-a', terminalId: 'shell-run-a',
            pids: [15472], workspacePath: cwd, sessionId });
        const runtime = createLocalServicesDaemonRuntime({
            machineId, accountId: 'owner', inventoryEnabled: () => true, startLoop: false, now: () => 2_000,
            terminalRegistry, runTargets: () => ({ targets: [], worktreePortDefinitions: [] }),
            scan: async () => ({
                listeners: [{ address: '127.0.0.1', port: 39537, pid: 15472, protocol: 'tcp' },
                    { address: '127.0.0.1', port: 39538, pid: 16276, protocol: 'tcp' }],
                processes: new Map<number, LocalServiceProcessFact>([
                    [process.pid, { pid: process.pid, command: 'daemon', processOwnership: 'self' }],
                    [15472, { pid: 15472, command: 'python3 -m http.server 39537', cwd, processOwnership: 'self',
                        censusRow: { pid: 15472, ppid: 1, start: { startTimeMs: 100 },
                            principal: { kind: 'uid', value: 'daemon' }, name: 'python3', memory: null, cpuTimeUs: null,
                            ownerTag: formatProcessOwnerTag({ happierHomeDir: configuration.happyHomeDir,
                                owner: { kind: 'terminal', terminalId: 'shell-run-a' } }) } }],
                    [16276, { pid: 16276, ppid: 15472, processStartTimeMs: 120,
                        command: 'python3 -m http.server 39538', cwd, processOwnership: 'self' }],
                ]),
                workspaces: [{ id: 'workspace-a', path: cwd }], diagnostics: [],
            }),
        });
        try {
            const inventory = await runtime.refreshInventoryNow();
            const client = applyLocalServiceInventorySnapshot(createLocalServiceInventoryState(),
                projectLocalServiceInventorySnapshotV1(inventory));
            expect(client.backgroundPrograms).toEqual([
                expect.objectContaining({ sessionId, pid: 15472, terminalId: 'shell-run-a', ports: [expect.objectContaining({ port: 39537 })] }),
                expect.objectContaining({ sessionId, pid: 16276, terminalId: 'shell-run-a', ports: [expect.objectContaining({ port: 39538 })] }),
            ]);
            const entryFor = (index: number) => client.rowsById.get(client.backgroundPrograms![index]!.ports[0]!.inventoryId);
            expect(entryFor(1)).not.toHaveProperty('closingTerminalId');
            expect(entryFor(0)).toHaveProperty('closingTerminalId', 'shell-run-a');
        } finally { await runtime.stop(); }
    });

    it.each([
        { scope: 'Session', sessionId: 'session-a' },
        { scope: 'Project', sessionId: undefined },
    ])('lists an unclassified $scope Shell listener from canonical inventory without inferring its runtime or probing on refresh', async ({ sessionId }) => {
        // Captured r98-C39-listed-final.json + ready96s C39-inventory-owner.json:
        // this file-based listener is listening and attributed to the product Shell,
        // but has no recognized dev-server kind and produces no launcher target.
        const machineId = 'machine-a';
        const cwd = '/tmp/Q94-SERVICES-94f-owned';
        const terminalRegistry = createTerminalProcessRegistry();
        terminalRegistry.registerTerminalProcesses({ terminalKey: 'shell-a', terminalId: 'shell-run-a',
            pids: [15472], workspacePath: cwd, ...(sessionId ? { sessionId } : {}) });
        const probes: number[] = [];
        const runtime = createLocalServicesDaemonRuntime({
            machineId, accountId: 'owner', inventoryEnabled: () => true, startLoop: false, now: () => 2_000,
            terminalRegistry, runTargets: () => ({ targets: [], worktreePortDefinitions: [] }),
            endpointEnricher: createLocalServiceEndpointEnricher({ now: () => 2_000,
                probe: async ({ port }) => { probes.push(port); return false; } }),
            scan: async () => ({
                listeners: [{ address: '127.0.0.1', port: 39537, pid: 16276, protocol: 'tcp' },
                    { address: '127.0.0.1', port: 41417, pid: 4062839, protocol: 'tcp' },
                    { address: '127.0.0.1', port: 6379, pid: 16277, protocol: 'tcp' },
                    { address: '127.0.0.1', port: 39538, pid: 16278, protocol: 'tcp' },
                    { address: '127.0.0.1', port: 9222, pid: 16279, protocol: 'tcp' }],
                processes: new Map<number, LocalServiceProcessFact>([
                    [process.pid, { pid: process.pid, command: 'daemon', processOwnership: 'self' }],
                    [16276, { pid: 16276, ppid: 15472, processStartTimeMs: 114312360,
                        command: 'python3 -u r98-shell.py', cwd, processOwnership: 'self' }],
                    [15472, { pid: 15472, command: 'bash', cwd, processOwnership: 'self',
                        censusRow: { pid: 15472, ppid: 1, start: { startTimeMs: 100 },
                            principal: { kind: 'uid', value: 'daemon' }, name: 'bash', memory: null, cpuTimeUs: null,
                            ownerTag: formatProcessOwnerTag({ happierHomeDir: configuration.happyHomeDir,
                                owner: { kind: 'terminal', terminalId: 'shell-run-a' } }) } }],
                    [4062839, { pid: 4062839, processStartTimeMs: 112777740,
                        command: 'python3 -m http.server 41417', cwd }],
                    [16277, { pid: 16277, ppid: 15472, command: 'redis-server', cwd, processOwnership: 'self' }],
                    [16278, { pid: 16278, command: 'python3 -u r98-shell.py', cwd }],
                    [16279, { pid: 16279, ppid: 15472, command: 'chrome --type=renderer', cwd, processOwnership: 'self' }],
                ]),
                workspaces: [{ id: 'workspace-a', path: cwd }], diagnostics: [],
            }),
        });
        try {
            const inventory = await runtime.refreshInventoryNow();
            const shell = inventory.entries.find(entry => entry.port === 39537)!;
            expect(shell).toMatchObject({ state: 'listening', classification: { confidence: 'medium', signals: [] },
                provenance: { process: { pid: 16276, processStartTimeMs: 114312360, command: 'python3 -u r98-shell.py' },
                    workspace: { path: cwd, association: 'process_tree' } } });
            expect(shell.provenance?.session).toEqual(sessionId ? { id: sessionId } : undefined);
            expect(shell.classification?.kind).toBeUndefined();
            const launcher = LocalServiceLauncherSnapshotV1Schema.parse(await runtime.launcherRoutes.getSnapshot({ scope: 'machine' }));
            const rows = buildLocalServiceRows({ inventoryRows: inventory.entries, launchTargets: launcher.targets,
                scope: 'machine', sessionId: sessionId ?? null });
            expect(rows.filter(row => row.status === 'running').map(row => row.portLabel).sort()).toEqual([':39537', ':41417']);
            expect(runtime.getSummary()).toEqual({ v: 1, state: 'ready', runningCount: 2 });
            const client = applyLocalServiceInventorySnapshot(createLocalServiceInventoryState(),
                projectLocalServiceInventorySnapshotV1(inventory));
            expect(client.summary).toEqual(runtime.getSummary());
            expect(probes).toEqual([]);
            // Listing ownership does not claim HTTP support. The selected Open keeps
            // the endpoint owner's existing refusal when this boundary is non-HTTP.
            expect(await runtime.previewRoutes.openOrCreate({ machineId, inventoryEntryId: shell.id }))
                .toEqual({ ok: false, reasonCode: 'endpoint_probe_failed' });
        } finally { await runtime.stop(); }
    });

    it.each(['scanner order', 'retained row first'])('keeps a replacement forgotten when its predecessor is retained (%s)', async (order) => {
        const machineId = 'machine-replaced-listener';
        let pid = 401;
        let observedAt = 1_000;
        const runtime = createLocalServicesDaemonRuntime({
            machineId, accountId: 'owner', inventoryEnabled: () => true, startLoop: false, now: () => observedAt,
            runTargets: () => ({ targets: [], worktreePortDefinitions: [] }),
            scan: async () => ({
                listeners: [{ address: '127.0.0.1', port: 5173, pid, protocol: 'tcp' }],
                processes: new Map([[pid, { pid, processStartTimeMs: pid, command: 'node vite' }]]),
                workspaces: [], diagnostics: [],
            }),
        });
        try {
            const initial = await runtime.refreshInventoryNow();
            const predecessor = initial.entries[0]!;
            pid++;
            observedAt++;
            const replaced = await runtime.refreshInventoryNow();
            const replacement = replaced.entries.find(entry => entry.state === 'listening')!;
            expect(replacement.id).not.toBe(predecessor.id);
            expect(replaced.entries).toContainEqual(expect.objectContaining({ id: predecessor.id, state: 'stale' }));

            await expect(runtime.actionRoutes.execute({
                requestId: 'forget-replacement', action: 'forget', force: false,
                target: { kind: 'inventory_entry', inventoryEntryId: replacement.id, machineId },
            })).resolves.toMatchObject({ status: 'succeeded' });
            expect(runtime.inventoryRegistry.getSnapshot().entries.map(entry => entry.id)).not.toContain(replacement.id);

            observedAt++;
            if (order === 'retained row first') {
                runtime.inventoryRegistry.replaceSnapshot({ ...replaced, generatedAt: observedAt, entries: [...replaced.entries].reverse() });
            } else {
                await runtime.refreshInventoryNow();
            }
            expect(runtime.inventoryRegistry.getSnapshot().entries.filter(entry => entry.state === 'listening')).toEqual([]);
            observedAt++;
            const refreshed = await runtime.refreshInventoryNow();
            expect(refreshed.entries.filter(entry => entry.state === 'listening')).toEqual([]);

            pid++;
            observedAt++;
            const next = await runtime.refreshInventoryNow();
            expect(next.entries.filter(entry => entry.state === 'listening').map(entry => entry.provenance?.process?.pid))
                .toEqual([pid]);
        } finally { await runtime.stop(); }
    });

    it('returns the endpoint owner reason when a detected web server cannot be opened', async () => {
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a', accountId: 'owner', inventoryEnabled: () => true, startLoop: false,
            endpointEnricher: createLocalServiceEndpointEnricher({ now: () => 2_000, probe: async () => false }),
            scan: async () => ({ listeners: [{ address: '127.0.0.1', port: 5173, pid: 100, protocol: 'tcp' }],
                processes: new Map([[100, { pid: 100, command: 'node vite' }]]), workspaces: [], diagnostics: [] }),
        });
        try {
            const snapshot = await runtime.refreshInventoryNow();
            expect(await runtime.previewRoutes.openOrCreate({ machineId: 'machine-a', inventoryEntryId: snapshot.entries[0]!.id }))
                .toEqual({ ok: false, reasonCode: 'endpoint_probe_failed' });
        } finally { await runtime.stop(); }
    });

    it('publishes web servers while preserving raw listener facts for native consumers, without probing on refresh', async () => {
        // C39: this exact product Shell command was listening in native inventory but absent
        // from Services because inline Python's HTTP server had no process classification.
        const shellCommand = `python3 -u -c 'import http.server,os,json;from pathlib import Path;Path("w95-shell-marker.txt").write_text("Q95 SHELL OWNED MARKER");s=http.server.ThreadingHTTPServer(("127.0.0.1",0),http.server.SimpleHTTPRequestHandler);d={"pid":os.getpid(),"port":s.server_port,"cwd":os.getcwd()};Path("w95-shell.json").write_text(json.dumps(d));print("Q95-SHELL-LISTENER",json.dumps(d),flush=True);s.serve_forever()'`;
        const commands = ['node vite', 'python3 -m http.server', shellCommand, 'python3 -u -m http.server', ...Array.from({ length: 109 }, (_, index) =>
            ['ssh -L 9000:localhost:22 host', 'tmux', 'chrome --remote-debugging-port=9222',
                'node worker.js', 'redis-server', 'claude', 'codex'][index % 7]!)];
        let scans = 0;
        let includeSecondServer = true;
        const probes: number[] = [];
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a', inventoryEnabled: () => true, startLoop: false, now: () => 2_000,
            endpointEnricher: createLocalServiceEndpointEnricher({ now: () => 2_000,
                probe: async ({ port, scheme }) => { probes.push(port); return scheme === 'http'; } }),
            scan: async () => {
                scans++;
                return {
                    listeners: commands.map((_, index) => ({ address: '127.0.0.1', port: 5_000 + index,
                        pid: 100 + index, protocol: 'tcp' as const })).filter((_, index) => includeSecondServer || index !== 1),
                    processes: new Map(commands.map((command, index) => [100 + index, { pid: 100 + index, command }])),
                    workspaces: [], diagnostics: [],
                };
            },
        });
        let publications = 0;
        const unsubscribe = runtime.inventoryRegistry.subscribe(() => { publications++; });
        try {
            const first = await runtime.refreshInventoryNow();
            expect(first.entries).toHaveLength(113);
            const launcher = LocalServiceLauncherSnapshotV1Schema.parse(await runtime.launcherRoutes.getSnapshot({ scope: 'machine' }));
            expect.soft(launcher.targets.filter(target => target.source === 'inventory_entry')).toHaveLength(4);
            expect.soft(runtime.getSummary()).toEqual({ v: 1, state: 'ready', runningCount: 4 });
            const rows = buildLocalServiceRows({ inventoryRows: first.entries, launchTargets: launcher.targets, scope: 'machine', sessionId: null });
            expect.soft(rows.filter(row => row.status === 'running').map(row => row.portLabel).sort()).toEqual([':5000', ':5001', ':5002', ':5003']);
            const client = applyLocalServiceInventorySnapshot(createLocalServiceInventoryState(),
                projectLocalServiceInventorySnapshotV1(first));
            expect(client.summary).toEqual(runtime.getSummary());
            expect(client.rowIds).toHaveLength(113);
            const firstPublicationCount = publications;
            const [native] = await Promise.all([runtime.refreshInventoryNow({ stage: 'native' }), runtime.refreshInventoryNow()]);
            expect(native.entries).toHaveLength(113);
            expect(scans).toBe(2);
            expect(publications).toBe(firstPublicationCount);
            includeSecondServer = false;
            await runtime.refreshInventoryNow();
            expect(runtime.getSummary()).toEqual({ v: 1, state: 'ready', runningCount: 3 });
            expect(publications).toBe(firstPublicationCount + 1);
            expect(scans).toBe(3);
            expect(probes).toEqual([]);
        } finally {
            unsubscribe();
            await runtime.stop();
        }
    });

    it('reports when an ordinary Session worker list cannot refresh and recovers without a PTY', async () => {
        const machineId = 'machine-agent-worker';
        const sessionId = 'session-ordinary';
        const workspacePath = '/tmp/agent-worker';
        const terminalRegistry = createTerminalProcessRegistry();
        const scope = '123456789abc';
        const root: HappierProcessRoot = {
            pid: 1001, start: { startTimeMs: 100 }, owner: { kind: 'session', sessionId },
            live: true, ownerCreatedAtMs: 100, ownerCreatedStartTimeMs: 100, workspacePath,
        };
        const facts = new Map<number, LocalServiceProcessFact>();
        for (const [pid, ppid, processStartTimeMs, command] of [
            [process.pid, 1, 1, 'daemon'], [1001, 1, 100, 'session runner'],
            [1005, 1001, 125, 'agent'], [1002, 1005, 150, 'python worker.py'],
            [1003, 1, 200, 'python unrelated.py'],
        ] as const) {
            const fact = { pid, ppid, processStartTimeMs, command, cwd: workspacePath };
            facts.set(pid, { ...fact, censusRow: { ...processFactToCensusRow(fact), principal: { kind: 'uid', value: 'test-user' } } });
        }
        let clock = 1_000_000;
        let scanUnavailable = true;
        const scan = vi.fn(async () => ({
            listeners: [], processes: new Map(), workspaces: [],
            diagnostics: scanUnavailable ? [{
                code: 'linux_procfs_scan_failed', severity: 'warning' as const, message: 'Machine scan fixture detail',
            }] : [],
            readProcessFacts: async (seeds: readonly number[]) => {
                expect(seeds).toEqual([root.pid]);
                return facts;
            },
        }));
        const runtime = createLocalServicesDaemonRuntime({
            machineId, terminalRegistry, inventoryEnabled: () => true, startLoop: false, now: () => clock,
            activeSessionProcessPids: () => [root.pid],
            scan,
            processOwnershipRuntime: createProcessOwnershipRuntime({ daemonScopeKey: scope, platform: 'linux', listRoots: () => [root] }),
            stopBackgroundProgramTree: async ({ targets }) => {
                expect(targets).toEqual([{ pid: 1002, start: { startTimeMs: 150 } }]);
                facts.delete(1002);
                return { status: 'complete', outcomes: [{ pid: 1002, outcome: 'ended' }] };
            },
        });
        const listPids = async () => {
            const listed = await runtime.inventoryRoutes.watchSessionProgramSummary({ sessionId, includePrograms: true });
            if (!listed.changed) throw new Error('missing program list');
            return listed.snapshot.programs?.map(program => program.pid);
        };
        const featureGate = createLocalServicesDaemonFeatureGate({
            env: {}, resolveServerFeaturesSnapshot: () => ({
                status: 'ready',
                features: FeaturesResponseSchema.parse({
                    features: { localServices: { enabled: true, inventory: { enabled: true } } }, capabilities: {},
                }),
            }),
        });
        await featureGate.refresh();
        const execute = createLocalServicesDaemonRuntimeActionExecutor({
            routes: { inventoryRoutes: runtime.inventoryRoutes }, featureGate,
        });
        const listPrograms = () => execute({
            actionId: 'localServices.inventory.list', input: { machineId, sessionId, projection: 'session_programs' },
            context: { surface: 'agent' },
        });
        const unavailable = {
            ok: false, errorCode: 'local_service_inventory_unavailable', error: 'Session programs could not be refreshed',
        };

        const handlers = new Map<string, RpcHandler>();
        registerDaemonLocalServicesMachineRpcHandlers({
            registerHandler: (method, handler) => { handlers.set(method, handler); },
        }, { machineId, localServicesInventory: runtime.inventoryRoutes });
        const watchRpc = handlers.get(RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH);
        if (!watchRpc) throw new Error('Expected the registered Session summary watch');
        const readWatch = async (held?: LocalServiceSessionProgramSummaryV1) =>
            DaemonLocalServiceSessionProgramSummaryWatchResponseV1Schema.parse(await watchRpc({
                machineId, sessionProgramSummary: { sessionId, includePrograms: true, held },
            }));
        const afterWatchRefresh = async (held: LocalServiceSessionProgramSummaryV1, failScan: boolean) => {
            const abort = new AbortController();
            const watching = runtime.inventoryRoutes.watchSessionProgramSummary({
                sessionId, includePrograms: true, held, signal: abort.signal,
            });
            try {
                const scansBefore = scan.mock.calls.length;
                // Give the watch a turn to park before publishing the scan.
                await new Promise<void>(resolve => setImmediate(resolve));
                expect(scan).toHaveBeenCalledTimes(scansBefore);
                scanUnavailable = failScan;
                clock += 60_000;
                await runtime.refreshInventoryNow();
                await new Promise<void>(resolve => setImmediate(resolve));
                expect(scan).toHaveBeenCalledTimes(scansBefore + 1);
            } finally { abort.abort(); }
            return await watching;
        };
        try {
            // Showing the count never scans; asking for the programs reads what runs now.
            await expect(runtime.inventoryRoutes.watchSessionProgramSummary({ sessionId }))
                .resolves.toEqual({ changed: true, snapshot: { runningCount: 0, ports: [] } });
            expect(scan).not.toHaveBeenCalled();

            const cold = await listPrograms();
            scanUnavailable = false;
            clock += 60_000;
            const worker = await listPrograms();
            expect(worker).toMatchObject({ summary: {
                runningCount: 1, programs: [{ pid: 1002, ports: [] }],
            } });
            expect.soft(cold).toEqual(unavailable);

            expect(await listPids()).toEqual([1002]);
            expect(scan).toHaveBeenCalledTimes(2);
            const ready = await readWatch();
            if (!ready.changed) throw new Error('Expected the held worker');
            const failed = await afterWatchRefresh(ready.summary, true);
            expect.soft(failed).toEqual({
                changed: true, snapshot: { ...ready.summary, refreshUnavailable: true },
            });
            if (failed.changed) {
                const status = await readWatch(ready.summary);
                expect(status).toEqual({ protocolVersion: 1, changed: true, summary: failed.snapshot });
                expect(await afterWatchRefresh(failed.snapshot, false)).toEqual({ changed: true, snapshot: ready.summary });
            } else {
                // A missing failure publication must still allow the finite recovery assertions to run.
                scanUnavailable = false;
                clock += 60_000;
                await runtime.refreshInventoryNow();
            }

            const scansWithWorker = scan.mock.calls.length;
            const lateWorker = { pid: 1004, ppid: 1005, processStartTimeMs: 300, command: 'python late.py', cwd: workspacePath };
            facts.set(1004, { ...lateWorker, censusRow: { ...processFactToCensusRow(lateWorker), principal: { kind: 'uid', value: 'test-user' } } });
            clock += 60_000;
            const abort = new AbortController();
            const held = runtime.inventoryRoutes.watchSessionProgramSummary({
                sessionId, includePrograms: true, held: { runningCount: 0, ports: [], programs: [] }, signal: abort.signal,
            });
            await expect(held).resolves.toMatchObject({ changed: true, snapshot: { runningCount: 1 } });
            expect(scan).toHaveBeenCalledTimes(scansWithWorker);
            expect((await listPids())?.sort()).toEqual([1002, 1004]);
            expect(scan).toHaveBeenCalledTimes(scansWithWorker + 1);
            facts.delete(1004);
            clock += 60_000;
            const inventory = LocalServiceInventorySnapshotV1Schema.parse(
                projectLocalServiceInventorySnapshotV1(await runtime.refreshInventoryNow()),
            );
            expect(inventory.backgroundPrograms).toEqual([expect.objectContaining({ sessionId, pid: 1002, ports: [] })]);
            const program = inventory.backgroundPrograms![0]!;
            expect(program.terminalId).toBeUndefined();
            scanUnavailable = true;
            await expect(runtime.actionRoutes.execute({
                requestId: 'stop-ordinary-session-worker', action: 'terminate_detected',
                target: { kind: 'inventory_entry', inventoryEntryId: program.id, machineId, sessionId },
            })).resolves.toMatchObject({ status: 'succeeded' });
            expect([...facts.keys()]).toContain(1003);
            clock += 60_000;
            const afterRemoval = await listPrograms();
            scanUnavailable = false;
            clock += 60_000;
            expect(await listPrograms()).toEqual({ summary: { runningCount: 0, ports: [], programs: [] } });
            expect.soft(afterRemoval).toEqual(unavailable);
        } finally { await runtime.stop(); }
    });

    it('publishes passive Session lifecycle changes without reading workspace details and refreshes details on demand', async () => {
        const sessionProcessSource = {};
        let listening = false;
        const projectPath = '/tmp/passive-program-project';
        let workspaceId = 'initial-workspace';
        const workspaceFacts = vi.fn(() => [{ id: workspaceId, path: projectPath }]);
        const scan = vi.fn(async () => ({
            listeners: listening ? [{ address: '127.0.0.1', port: 4000, pid: 1002, protocol: 'tcp' as const }] : [],
            processes: listening ? new Map([[1002, { pid: 1002, command: 'python3 -m http.server', cwd: projectPath }]]) : new Map(),
            workspaces: [], diagnostics: [],
        }));
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'session-lifecycle', inventoryEnabled: () => true, startLoop: false, sessionProcessSource, scan, workspaceFacts,
        });
        const summaries: unknown[] = [];
        const unsubscribe = runtime.subscribeSummary(summary => summaries.push(summary));
        try {
            await runtime.refreshInventoryNow();
            expect(summaries.at(-1)).toMatchObject({ runningCount: 0 });
            expect(workspaceFacts).toHaveBeenCalledTimes(1);
            workspaceFacts.mockClear();
            workspaceId = 'current-workspace';
            listening = true;
            invalidateProcessLaunchDiscovery({});
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(scan).toHaveBeenCalledTimes(1);
            invalidateProcessLaunchDiscovery(sessionProcessSource);
            await vi.waitFor(() => expect(summaries.at(-1)).toMatchObject({ runningCount: 1 }));
            expect(scan).toHaveBeenCalledTimes(2);
            expect(runtime.inventoryRoutes.watcherCount()).toBe(0);
            expect.soft(workspaceFacts).not.toHaveBeenCalled();

            const details = await runtime.inventoryRoutes.getSnapshot();
            expect(details.entries.find(entry => entry.port === 4000)?.provenance?.workspace)
                .toMatchObject({ id: 'current-workspace', association: 'cwd_containment' });
            expect(workspaceFacts).toHaveBeenCalledTimes(1);
            workspaceFacts.mockClear();

            listening = false;
            invalidateProcessLaunchDiscovery(sessionProcessSource);
            await vi.waitFor(() => expect(summaries.at(-1)).toMatchObject({ runningCount: 0 }));
            expect(workspaceFacts).not.toHaveBeenCalled();
        } finally {
            unsubscribe();
            await runtime.stop();
        }
    });

    it('refreshes current workspace details for readers joining a passive scan and wakes a subscribed launcher', async () => {
        const sessionProcessSource = {};
        const projectPath = '/tmp/passive-program-project';
        let listening = false;
        let workspaceId = 'initial-workspace';
        let passiveScan: { started: () => void; complete: Promise<void> } | undefined;
        const workspaceFacts = vi.fn(() => [{ id: workspaceId, path: projectPath }]);
        const scan = vi.fn(async () => {
            if (passiveScan) {
                const held = passiveScan;
                passiveScan = undefined;
                held.started();
                await held.complete;
            }
            return {
                listeners: listening ? [{ address: '127.0.0.1', port: 4000, pid: 1002, protocol: 'tcp' as const }] : [],
                processes: listening ? new Map([[1002, { pid: 1002, command: 'python3 -m http.server', cwd: projectPath }]]) : new Map(),
                workspaces: [], diagnostics: [],
            };
        });
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'launcher-lifecycle', inventoryEnabled: () => true, startLoop: false, sessionProcessSource, scan, workspaceFacts,
        });
        const unsubscribe = runtime.subscribeSummary(() => {});
        const firstScanStarted = Promise.withResolvers<void>();
        const releaseScan = Promise.withResolvers<void>();
        const firstProjectionRead = Promise.withResolvers<void>();
        const releaseProjection = Promise.withResolvers<void>();
        const abort = new AbortController();
        let launchWatch: ReturnType<typeof runtime.inventoryRoutes.watchLauncherSnapshot> | undefined;
        try {
            await runtime.refreshInventoryNow();
            workspaceFacts.mockClear();
            scan.mockClear();

            workspaceId = 'reviewed-workspace';
            listening = true;
            passiveScan = { started: firstScanStarted.resolve, complete: releaseScan.promise };
            invalidateProcessLaunchDiscovery(sessionProcessSource);
            await firstScanStarted.promise;
            const firstReader = runtime.inventoryRoutes.getSnapshot();
            const secondReader = runtime.inventoryRoutes.getSnapshot();
            releaseScan.resolve();
            const [details, joined] = await Promise.all([firstReader, secondReader]);
            expect(joined).toBe(details);
            expect(details.entries.find(entry => entry.port === 4000)?.provenance?.workspace)
                .toMatchObject({ id: 'reviewed-workspace', association: 'cwd_containment' });
            expect(workspaceFacts).toHaveBeenCalledTimes(1);
            expect(scan).toHaveBeenCalledTimes(2);

            const launcher = LocalServiceLauncherSnapshotV1Schema.parse(await runtime.launcherRoutes.getSnapshot({ scope: 'machine' }));
            expect(launcher.targets.length).toBeGreaterThan(0);
            workspaceFacts.mockClear();
            const immediate = await runtime.inventoryRoutes.watchLauncherSnapshot({
                targets: [],
                readSnapshot: async () => LocalServiceLauncherSnapshotV1Schema.parse(
                    await runtime.launcherRoutes.getSnapshot({ scope: 'machine', discovery: 'cached' }),
                ),
            });
            expect(immediate).toMatchObject({ changed: true });
            expect(workspaceFacts).not.toHaveBeenCalled();

            launchWatch = runtime.inventoryRoutes.watchLauncherSnapshot({
                targets: launcher.targets, signal: abort.signal,
                readSnapshot: async () => {
                    const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(
                        await runtime.launcherRoutes.getSnapshot({ scope: 'machine', discovery: 'cached' }),
                    );
                    firstProjectionRead.resolve();
                    await releaseProjection.promise;
                    return snapshot;
                },
            });
            await firstProjectionRead.promise;
            workspaceFacts.mockClear();
            listening = false;
            invalidateProcessLaunchDiscovery(sessionProcessSource);
            await vi.waitFor(() => expect(runtime.getSummary()).toMatchObject({ runningCount: 0 }));
            expect(workspaceFacts).toHaveBeenCalledTimes(1);
            releaseProjection.resolve();
            let settled: Awaited<typeof launchWatch> | undefined;
            void launchWatch.then(result => { settled = result; });
            await vi.waitFor(() => expect(settled).toMatchObject({
                changed: true,
                snapshot: { targets: [{
                    id: launcher.targets[0]?.id, state: 'unavailable', unavailableReason: 'stale_service', actions: [],
                }] },
            }));
            expect(runtime.inventoryRoutes.watcherCount()).toBe(0);
        } finally {
            releaseScan.resolve();
            releaseProjection.resolve();
            abort.abort();
            await launchWatch;
            unsubscribe();
            await runtime.stop();
        }
    });

    it('does not turn a reused PTY root PID into Session worker custody', async () => {
        const terminalRegistry = createTerminalProcessRegistry();
        const workspacePath = '/tmp/worker-pid-reuse';
        terminalRegistry.registerTerminalProcesses({
            terminalKey: 'old-shell', terminalId: 'old-shell-run', sessionId: 'old-session', workspacePath, pids: [1001],
        });
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-pty-reuse', terminalRegistry, inventoryEnabled: () => true, startLoop: false,
            scan: async () => ({ listeners: [], workspaces: [], diagnostics: [], processes: new Map<number, LocalServiceProcessFact>([
                [process.pid, { pid: process.pid, command: 'daemon', processOwnership: 'self' }],
                [1001, { pid: 1001, ppid: 1, processStartTimeMs: 200, command: 'sh', processOwnership: 'self' }],
                [1002, { pid: 1002, ppid: 1001, processStartTimeMs: 210, command: 'worker', processOwnership: 'self' }],
            ]) }),
        });
        try {
            const inventory = await runtime.refreshInventoryNow();
            expect(inventory.backgroundPrograms ?? []).toEqual([]);
        } finally { await runtime.stop(); }
    });

    it('pushes PTY registration and can Stop a proven child after its terminal exits', async () => {
        const terminalRegistry = createTerminalProcessRegistry();
        const cwd = '/tmp/bg-retained';
        const scope = '123456789abc';
        const terminal = { terminalKey: 'key', terminalId: 'tty-kept', sessionId: 'session-a', workspacePath: cwd, pids: [1001] };
        const root: HappierProcessRoot = {
            pid: 1001, start: { startTimeMs: 100 }, owner: { kind: 'terminal', terminalId: terminal.terminalId, sessionId: terminal.sessionId },
            live: true, ownerCreatedAtMs: 100, ownerCreatedStartTimeMs: 100, workspacePath: cwd,
        };
        let phase: 'idle' | 'active' | 'ended' = 'idle';
        let workerStopped = false;
        function fact(pid: number, ppid: number, processStartTimeMs: number, command: string, ownerTag?: string): LocalServiceProcessFact {
            const processFact = { pid, ppid, processStartTimeMs, command, cwd };
            return { ...processFact, censusRow: { ...processFactToCensusRow(processFact),
                principal: { kind: 'uid', value: 'test-user' }, ...(ownerTag ? { ownerTag } : {}) } };
        }
        const scan = vi.fn(async () => ({
            listeners: [],
            processes: new Map([
                [process.pid, fact(process.pid, 1, 1, 'daemon')],
                ...(phase === 'active' ? [[1001, fact(1001, 1, 100, 'bash')] as const] : []),
                ...(phase !== 'idle' && !workerStopped ? [[1002, {
                    ...fact(1002, phase === 'active' ? 1001 : 1, 150, 'worker',
                        `v1.${scope}.terminal.${terminal.terminalId}`),
                    command: '',
                }] as const] : []),
                [9001, fact(9001, 1, 200, 'unrelated-worker')],
            ]),
            workspaces: [], diagnostics: [],
        }));
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-retained', terminalRegistry, inventoryEnabled: () => true, startLoop: false, scan,
            processOwnershipRuntime: createProcessOwnershipRuntime({ daemonScopeKey: scope, platform: 'linux',
                listRoots: () => phase === 'idle' ? [] : [{ ...root, live: phase === 'active' }],
            }),
            stopBackgroundProgramTree: async ({ targets }) => {
                expect(targets).toEqual([{ pid: 1002, start: { startTimeMs: 150 } }]);
                workerStopped = true;
                return { status: 'complete', outcomes: [{ pid: 1002, outcome: 'ended' }] };
            },
        });
        const summaries: unknown[] = [];
        const unsubscribe = runtime.subscribeSummary(summary => summaries.push(summary));
        try {
            await runtime.refreshInventoryNow();
            expect(summaries.at(-1)).toMatchObject({ runningCount: 0 });
            expect(scan).toHaveBeenCalledTimes(1);
            phase = 'active';
            terminalRegistry.registerTerminalProcesses(terminal);
            await vi.waitFor(() => expect(summaries.at(-1)).toMatchObject({ runningCount: 1 }));
            expect(runtime.inventoryRegistry.getSnapshot().backgroundPrograms?.map(row => row.pid)).toEqual([1002]);
            expect(scan).toHaveBeenCalledTimes(2);

            phase = 'ended';
            terminalRegistry.unregister(terminal);
            await vi.waitFor(() => {
                expect(runtime.inventoryRegistry.getSnapshot().backgroundPrograms).toMatchObject([
                    { terminalId: terminal.terminalId, sessionId: terminal.sessionId, pid: 1002, ppid: 1, command: 'worker' },
                ]);
            });
            expect(runtime.inventoryRoutes.watcherCount()).toBe(0);
            const program = runtime.inventoryRegistry.getSnapshot().backgroundPrograms![0]!;
            await expect(runtime.actionRoutes.execute({
                requestId: 'stop-ended-terminal-worker',
                action: 'terminate_detected',
                force: false,
                target: { kind: 'inventory_entry', inventoryEntryId: program.id, machineId: 'machine-retained', sessionId: program.sessionId },
            })).resolves.toMatchObject({ status: 'succeeded' });
            await vi.waitFor(() => expect(summaries.at(-1)).toMatchObject({ runningCount: 0 }));
            expect(runtime.inventoryRegistry.getSnapshot().backgroundPrograms ?? []).toEqual([]);
        } finally {
            unsubscribe();
            await runtime.stop();
        }
    });

    it('stops Session PTY descendants directly while operator termination is disabled', async () => {
        const machineId = 'machine-bg';
        const cwd = '/tmp/bg-session-workspace';
        const terminalRegistry = createTerminalProcessRegistry();
        const stoppedPids: number[] = [];
        let workerRunning = false;
        let workerStartedAt = 1_000;

        const runtime = createLocalServicesDaemonRuntime({
            machineId,
            accountId: 'owner',
            resolveServerFeaturesSnapshot: () => ({
                status: 'ready',
                features: {
                    features: {
                        localServices: {
                            enabled: true,
                            inventory: { enabled: true },
                            actions: { enabled: true, terminate: { enabled: false } },
                        },
                    },
                    capabilities: {},
                },
            } as unknown as Parameters<typeof createLocalServicesDaemonRuntime>[0]['resolveServerFeaturesSnapshot'] extends (() => infer R) | undefined ? Awaited<R> : never),
            startLoop: false,
            now: () => 5_000,
            terminalRegistry,
            runTargets: () => ({ targets: [], worktreePortDefinitions: [] }),
            scan: async () => ({
                listeners: [],
                processes: new Map<number, LocalServiceProcessFact>([
                    [process.pid, { pid: process.pid, command: 'daemon', processOwnership: 'self' }],
                    [1001, { pid: 1001, ppid: 1, command: 'bash', cwd, censusRow: {
                        pid: 1001, ppid: 1, start: { startTimeMs: 100 }, principal: { kind: 'uid', value: 'daemon' },
                        name: 'bash', memory: null, cpuTimeUs: null, ownerTag: formatProcessOwnerTag({
                            happierHomeDir: configuration.happyHomeDir, owner: { kind: 'terminal', terminalId: 'term-run-bg' },
                        }),
                    } }],
                    ...(workerRunning ? [[1002, { pid: 1002, ppid: 1001, processStartTimeMs: workerStartedAt, command: 'node scripts/worker.js', cwd, processOwnership: 'self' }]] as const : []),
                    [9001, { pid: 9001, ppid: 1, command: 'node unrelated.js', cwd: '/other' }],
                ]),
                workspaces: [{ id: 'ws-bg', path: cwd }],
                diagnostics: [],
            }),
            stopBackgroundProgramTree: async (input) => {
                stoppedPids.push(...input.targets.map((target) => target.pid));
                return {
                    status: 'complete',
                    outcomes: input.targets.map((target) => ({ pid: target.pid, outcome: 'ended' as const })),
                };
            },
        });

        try {
            // 0 active Session PTYs -> no background programs projected
            const idleSnap = await runtime.refreshInventoryNow();
            expect(idleSnap.backgroundPrograms ?? []).toEqual([]);
            expect(runtime.getSummary()).toEqual({ v: 1, state: 'ready', runningCount: 0 });

            terminalRegistry.registerTerminalProcesses({
                terminalKey: 'term-bg',
                terminalId: 'term-run-bg',
                sessionId: 'sess-bg',
                workspacePath: cwd,
                pids: [1001],
            });
            const shellOnly = await runtime.refreshInventoryNow();
            expect(shellOnly.backgroundPrograms ?? []).toEqual([]);
            expect(runtime.getSummary()).toEqual({ v: 1, state: 'ready', runningCount: 0 });

            workerRunning = true;
            const activeSnap = await runtime.refreshInventoryNow();
            const wireSnap = projectLocalServiceInventorySnapshotV1(activeSnap);
            expect(wireSnap.backgroundPrograms).toHaveLength(1);
            expect(wireSnap.backgroundPrograms?.[0]).toMatchObject({
                sessionId: 'sess-bg',
                pid: 1002,
                command: 'node scripts/worker.js',
                ports: [],
                status: 'running',
            });
            expect(runtime.getSummary()).toEqual({ v: 1, state: 'ready', runningCount: 1 });

            const clientState = applyLocalServiceInventorySnapshot(createLocalServiceInventoryState(), wireSnap);
            expect(clientState.backgroundPrograms).toHaveLength(1);
            expect(clientState.backgroundPrograms[0]?.pid).toBe(1002);

            // Custody-verified stop through existing LocalServiceActionRoutes
            const bgId = wireSnap.backgroundPrograms![0]!.id;
            const stopRequest = {
                requestId: 'req-stop-bg-1',
                action: 'terminate_detected' as const,
                target: {
                    kind: 'inventory_entry' as const,
                    inventoryEntryId: bgId,
                    machineId,
                    sessionId: 'sess-bg',
                },
                force: false,
            };
            await expect(runtime.actionRoutes.execute({
                ...stopRequest, target: { ...stopRequest.target, sessionId: 'other-session' },
            })).resolves.toMatchObject({ status: 'denied', reasonCode: 'unknown_inventory_entry' });
            expect(stoppedPids).toEqual([]);
            // The PID was reused within the same live terminal. The old action target cannot
            // authorize the replacement even when the daemon has already observed it.
            workerStartedAt = 2_000;
            const replacement = (await runtime.refreshInventoryNow()).backgroundPrograms?.[0];
            expect(replacement?.startedAt).toBe(workerStartedAt);
            await expect(runtime.actionRoutes.execute(stopRequest)).resolves.toMatchObject({
                status: 'denied', reasonCode: 'unknown_inventory_entry',
            });
            expect(stoppedPids).toEqual([]);

            await expect(runtime.actionRoutes.execute({
                ...stopRequest, requestId: 'req-stop-replacement',
                target: { ...stopRequest.target, inventoryEntryId: replacement!.id },
            })).resolves.toMatchObject({ status: 'succeeded' });
            expect(stoppedPids).toEqual([1002]);
        } finally {
            await runtime.stop();
        }
    });
});
