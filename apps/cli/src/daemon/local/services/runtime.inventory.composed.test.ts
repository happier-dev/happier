import { describe, expect, it } from 'vitest';
import { LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { configuration } from '@/configuration';
import { formatProcessOwnerTag } from '@/processes/ownerTag';
import { applyLocalServiceInventorySnapshot, createLocalServiceInventoryState } from '../../../../../../apps/ui/sources/sync/domains/local/services/inventory/store';
import { buildLocalServiceRows } from '../../../../../../apps/ui/sources/sync/domains/local/services/serviceRow';

import { createLocalServicesDaemonRuntime } from './runtime';
import { createLocalServiceEndpointEnricher } from './inventory/endpoint';
import { projectLocalServiceInventorySnapshotV1 } from './inventory/wire';
import { createTerminalProcessRegistry } from './inventory/terminalRegistry';
import type { LocalServiceProcessFact } from './inventory/provenance';

describe('Services inventory admission', () => {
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

    it('projects non-listening Session PTY descendants into inventory snapshots on demand, skips when 0 PTYs exist, and stops them through custody-verified actionRoutes', async () => {
        const machineId = 'machine-bg';
        const cwd = '/tmp/bg-session-workspace';
        const terminalRegistry = createTerminalProcessRegistry();
        const stoppedPids: number[] = [];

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
                            actions: { enabled: true, terminate: { enabled: true } },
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
                    [1001, { pid: 1001, ppid: 1, command: 'bash', cwd, processOwnership: 'self' }],
                    [1002, { pid: 1002, ppid: 1001, processStartTimeMs: 1_000, command: 'node scripts/worker.js', cwd, processOwnership: 'self' }],
                    [9001, { pid: 9001, ppid: 1, command: 'node unrelated.js', cwd: '/other' }],
                ]),
                workspaces: [{ id: 'ws-bg', path: cwd }],
                diagnostics: [],
            }),
            stopBackgroundProgramTree: async (input) => {
                stoppedPids.push(...input.targets.map((target) => target.pid));
                return {
                    status: 'terminated',
                    outcomes: input.targets.map((target) => ({ pid: target.pid, outcome: 'exited' as const })),
                };
            },
        });

        try {
            // 0 active Session PTYs -> no background programs projected
            const idleSnap = await runtime.refreshInventoryNow();
            expect(idleSnap.backgroundPrograms ?? []).toEqual([]);
            expect(runtime.getSummary()).toEqual({ v: 1, state: 'ready', runningCount: 0 });

            // Register an active Session PTY and refresh -> non-listening descendant appears in wire snapshot & client store
            terminalRegistry.registerTerminalProcesses({
                terminalKey: 'term-bg',
                terminalId: 'term-run-bg',
                sessionId: 'sess-bg',
                workspacePath: cwd,
                pids: [1001],
            });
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
            const { createLocalServiceActionConfirmationNonceV1 } = await import('@happier-dev/protocol/local/services/actions/v1');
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
            const stopResult = await runtime.actionRoutes.execute({
                ...stopRequest,
                confirmationNonce: createLocalServiceActionConfirmationNonceV1(stopRequest),
            });
            expect(stopResult.status).toBe('succeeded');
            expect(stoppedPids).toEqual([1002]);
        } finally {
            await runtime.stop();
        }
    });
});
