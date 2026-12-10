import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fsSpy = vi.hoisted(() => ({
    existsSyncCalls: [] as string[],
    readdirSyncCalls: [] as string[],
    readFileSyncCalls: [] as string[],
    statSyncCalls: [] as string[],
    asyncDelayMs: 0,
    activeAsyncOps: 0,
    peakConcurrentAsyncOps: 0,
    trackPrefix: '' as string,
}));

vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return {
        ...actual,
        existsSync: vi.fn((path: Parameters<typeof actual.existsSync>[0]) => {
            fsSpy.existsSyncCalls.push(String(path));
            return actual.existsSync(path);
        }),
        readdirSync: vi.fn((path: Parameters<typeof actual.readdirSync>[0], ...rest: any[]) => {
            fsSpy.readdirSyncCalls.push(String(path));
            return (actual.readdirSync as any)(path, ...rest);
        }),
        readFileSync: vi.fn((path: Parameters<typeof actual.readFileSync>[0], ...rest: any[]) => {
            fsSpy.readFileSyncCalls.push(String(path));
            return (actual.readFileSync as any)(path, ...rest);
        }),
        statSync: vi.fn((path: Parameters<typeof actual.statSync>[0], ...rest: any[]) => {
            fsSpy.statSyncCalls.push(String(path));
            return (actual.statSync as any)(path, ...rest);
        }),
    };
});

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    const track = async <T>(path: unknown, run: () => Promise<T>): Promise<T> => {
        const s = String(path);
        if (fsSpy.asyncDelayMs > 0 && fsSpy.trackPrefix && s.startsWith(fsSpy.trackPrefix)) {
            fsSpy.activeAsyncOps += 1;
            fsSpy.peakConcurrentAsyncOps = Math.max(fsSpy.peakConcurrentAsyncOps, fsSpy.activeAsyncOps);
            try {
                await new Promise((resolve) => setTimeout(resolve, fsSpy.asyncDelayMs));
                return await run();
            } finally {
                fsSpy.activeAsyncOps -= 1;
            }
        }
        return run();
    };
    return {
        ...actual,
        lstat: vi.fn((p: any, ...r: any[]) => track(p, () => (actual.lstat as any)(p, ...r))),
        rm: vi.fn((p: any, ...r: any[]) => track(p, () => (actual.rm as any)(p, ...r))),
        stat: vi.fn((p: any, ...r: any[]) => track(p, () => (actual.stat as any)(p, ...r))),
        readFile: vi.fn((p: any, ...r: any[]) => track(p, () => (actual.readFile as any)(p, ...r))),
        readdir: vi.fn((p: any, ...r: any[]) => track(p, () => (actual.readdir as any)(p, ...r))),
        realpath: vi.fn((p: any, ...r: any[]) => track(p, () => (actual.realpath as any)(p, ...r))),
    };
});

import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { registerDaemonStorageRpcHandlers } from '@/rpc/handlers/storage';
import { handleResumeCommand } from '@/cli/commands/resume';
import { createLogRetentionOwner } from '@/utils/logs/logRetention';
import { listDaemonLogFiles } from '@/ui/logger';
import { collectBugReportMachineDiagnosticsSnapshot } from '@/diagnostics/bugReportMachineDiagnostics';
import { resolvePromptAssetContributionBlocks } from '@/agent/prompting/contributions/resolvePromptAssetContributionBlocks';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import {
    readConnectedServiceNativeHomeCredentialFiles,
    removeConnectedServiceNativeHomeCredentials,
} from '@/daemon/connectedServices/stateSharing/materializeConnectedServiceNativeHomeCredentials';
import { ensurePrivateConnectedServiceMaterializedRoot } from '@/daemon/connectedServices/materialize/privateMaterializedRoot';
import { reloadConfiguration } from '@/configuration';

const tempDirs: string[] = [];
const savedEnv = new Map<string, string | undefined>();

function setEnv(key: string, value: string | undefined) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
}

describe('W79 CLI/Daemon serial-to-parallel & async I/O contracts', () => {
    beforeEach(() => {
        fsSpy.existsSyncCalls.length = 0;
        fsSpy.readdirSyncCalls.length = 0;
        fsSpy.readFileSyncCalls.length = 0;
        fsSpy.statSyncCalls.length = 0;
        fsSpy.asyncDelayMs = 0;
        fsSpy.activeAsyncOps = 0;
        fsSpy.peakConcurrentAsyncOps = 0;
        fsSpy.trackPrefix = '';
    });

    afterEach(async () => {
        for (const [key, value] of savedEnv) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        savedEnv.clear();
        reloadConfiguration();
        await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
    });

    it('T5 rpc/handlers/storage: runs readActor and getService concurrently across storage RPC handlers', async () => {
        const handlers = new Map<string, (raw: unknown, ctx?: any) => Promise<unknown>>();
        const target = {
            serverId: 'home-1',
            machineId: 'machine-1',
            installationId: 'inst-1',
            custodianAccountId: 'owner',
        };
        let active = 0;
        let peak = 0;
        const track = async <T>(fn: () => T): Promise<T> => {
            active += 1;
            peak = Math.max(peak, active);
            try {
                await new Promise((resolve) => setTimeout(resolve, 25));
                return fn();
            } finally {
                active -= 1;
            }
        };
        const fakeSummary = {
            revision: 1,
            computedAt: 0,
            totalBytes: 0,
            reclaimableBytes: 0,
            volumes: [],
            categories: [],
            suggestionsTop: [],
            pile: { count: 0, totalBytes: 0 },
            trash: { count: 0, allocatedBytes: 0 },
            wholeDisk: { enabled: false, scans: [] },
        };
        const fakeService = {
            summary: async () => fakeSummary,
            categoryList: async () => ({ categoryId: 'sessionFolders', items: [], nextCursor: null }),
            refresh: async () => fakeSummary,
        };
        registerDaemonStorageRpcHandlers(
            { registerHandler: (method: string, handler: unknown) => { handlers.set(method, handler as any); } } as any,
            {
                target: () => target,
                getService: () => track(() => fakeService as any),
                readOwnSessionIds: () => track(() => new Set(['sess-1'])),
                reconcileTarget: () => {},
                dispose: () => {},
            },
        );
        const ctx = {
            signal: new AbortController().signal,
            callerAuthority: 'present_user' as const,
            machineAdmission: {
                machineId: 'machine-1',
                installationId: 'inst-1',
                custodianAccountId: 'owner',
                actorAccountId: 'recipient',
                role: 'use' as const,
                encryptionMode: 'plain' as const,
            },
            verifyMachineAdmissionCurrent: async () => true,
        };

        await handlers.get(RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET)!({ machineId: 'machine-1' }, ctx);
        expect(peak).toBe(2);

        peak = 0;
        await handlers.get(RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST)!({ machineId: 'machine-1', categoryId: 'sessionFolders' }, ctx);
        expect(peak).toBe(2);
    });

    it('T6 cli/commands/resume: overlaps accountSettings, contributionRegistry, and encryptionCurrentness on startup', async () => {
        let active = 0;
        let peak = 0;
        const slow = async <T>(value: T): Promise<T> => {
            active += 1;
            peak = Math.max(peak, active);
            try {
                await new Promise((resolve) => setTimeout(resolve, 25));
                return value;
            } finally {
                active -= 1;
            }
        };

        await handleResumeCommand([], {
            readCredentialsFn: async () => ({ token: 'tok', encryption: { type: 'legacy', secret: new Uint8Array(32) } } as any),
            readAccountSettingsFn: () => slow({} as any),
            resolveContributionRegistryFn: () => slow({} as any),
            getAccountEncryptionCurrentnessFn: () => slow({ mode: 'plain' } as any),
            canUseInkSelectorFn: () => true,
            selectContinuableSessionIdFn: async () => ({ type: 'cancelled' }),
        });

        expect(peak).toBe(3);
    });

    it('T7 utils/logs/logRetention: runs createLogRetentionOwner.run() without blocking *Sync FS calls', async () => {
        const home = await mkdtemp(join(tmpdir(), 'w79-log-ret-'));
        tempDirs.push(home);
        const logsDir = join(home, 'logs');
        const exitDir = join(logsDir, 'session-exit');
        await mkdir(exitDir, { recursive: true });
        for (let i = 0; i < 8; i += 1) {
            await writeFile(join(exitDir, `exit-${i}.json`), JSON.stringify({ pid: 90000 + i, code: 1, observedAt: Date.now() - i * 1000 }));
            await writeFile(join(logsDir, `2026-12-10-pid-${90000 + i}.log`), 'crash log\n');
        }

        const owner = createLogRetentionOwner({
            happyHomeDir: home,
            currentLogPaths: async () => [],
            onError: () => {},
        });

        fsSpy.readdirSyncCalls.length = 0;
        fsSpy.readFileSyncCalls.length = 0;
        fsSpy.statSyncCalls.length = 0;
        fsSpy.trackPrefix = exitDir;
        fsSpy.asyncDelayMs = 15;

        await owner.run(30, Date.now());

        const syncInHome = [
            ...fsSpy.readdirSyncCalls,
            ...fsSpy.readFileSyncCalls,
            ...fsSpy.statSyncCalls,
        ].filter((p) => p.startsWith(home));
        expect(syncInHome).toEqual([]);
        expect(fsSpy.peakConcurrentAsyncOps).toBeGreaterThanOrEqual(4);
    });

    it('T8 ui/logger: listDaemonLogFiles runs fully async with parallel stats and zero *Sync calls', async () => {
        const home = await mkdtemp(join(tmpdir(), 'w79-logger-'));
        tempDirs.push(home);
        const logsDir = join(home, 'logs');
        await mkdir(logsDir, { recursive: true });
        for (let i = 0; i < 6; i += 1) {
            await writeFile(join(logsDir, `2026-12-10-0${i}-daemon.log`), `log ${i}\n`);
        }
        setEnv('HAPPIER_HOME_DIR', home);
        reloadConfiguration();

        fsSpy.existsSyncCalls.length = 0;
        fsSpy.readdirSyncCalls.length = 0;
        fsSpy.statSyncCalls.length = 0;
        fsSpy.trackPrefix = logsDir;
        fsSpy.asyncDelayMs = 15;

        const listed = await listDaemonLogFiles(10);
        expect(listed).toHaveLength(6);

        const syncInLogs = [
            ...fsSpy.existsSyncCalls,
            ...fsSpy.readdirSyncCalls,
            ...fsSpy.statSyncCalls,
        ].filter((p) => p.startsWith(logsDir));
        expect(syncInLogs).toEqual([]);
        expect(fsSpy.peakConcurrentAsyncOps).toBeGreaterThanOrEqual(4);
    });

    it('T9 diagnostics/bugReportMachineDiagnostics: avoids existsSync and overlaps stack context reads', async () => {
        const stackDir = await mkdtemp(join(tmpdir(), 'w79-stack-diag-'));
        tempDirs.push(stackDir);
        const logsDir = join(stackDir, 'logs');
        await mkdir(logsDir, { recursive: true });
        const envPath = join(stackDir, 'env');
        const runtimePath = join(stackDir, 'stack.runtime.json');
        const runnerLog = join(logsDir, 'runner.log');
        await writeFile(envPath, 'FOO=1\n');
        await writeFile(runnerLog, 'runner ok\n');
        await writeFile(join(logsDir, 'server.log'), 'server ok\n');
        await writeFile(runtimePath, JSON.stringify({ logs: { runner: runnerLog } }));

        setEnv('HAPPIER_STACK_STACK', 'qa');
        setEnv('HAPPIER_STACK_ENV_FILE', envPath);
        setEnv('HAPPIER_STACK_RUNTIME_STATE_PATH', runtimePath);

        fsSpy.existsSyncCalls.length = 0;
        fsSpy.trackPrefix = stackDir;
        fsSpy.asyncDelayMs = 20;

        const snap = await collectBugReportMachineDiagnosticsSnapshot({ daemonLogLimit: 1, stackLogLimit: 5 });
        expect(snap.stackContext?.runtimeState).toContain('runner.log');
        expect(snap.stackContext?.logCandidates.length).toBeGreaterThanOrEqual(2);
        expect(fsSpy.existsSyncCalls.filter((p) => p.startsWith(stackDir))).toEqual([]);
        expect(fsSpy.peakConcurrentAsyncOps).toBeGreaterThanOrEqual(3);
    });

    it('T10 resolvePromptAssetContributionBlocks: loads all eligible prompt asset texts concurrently in order', async () => {
        let active = 0;
        let peak = 0;
        const contributions = Array.from({ length: 5 }, (_, idx) => ({
            pluginId: `acme.plugin${idx}`,
            occurrenceId: createPluginRuntimeOccurrenceId(`acme.plugin${idx}`),
            definition: {
                id: `asset-${idx}`,
                kind: 'context' as const,
                resource: `res-${idx}`,
                target: { kind: 'agent' as const, agent: { pluginId: 'acme.agent', localId: 'worker' } },
                priority: idx * 10,
            },
        }));

        const blocks = await resolvePromptAssetContributionBlocks({
            agent: { pluginId: 'acme.agent', localId: 'worker' },
            contributions,
            readResourceText: async (req) => {
                active += 1;
                peak = Math.max(peak, active);
                try {
                    await new Promise((resolve) => setTimeout(resolve, 20));
                    return `content-${req.pluginId}`;
                } finally {
                    active -= 1;
                }
            },
        });

        expect(peak).toBe(5);
        expect(blocks.map((b) => b.text)).toEqual([
            'content-acme.plugin0',
            'content-acme.plugin1',
            'content-acme.plugin2',
            'content-acme.plugin3',
            'content-acme.plugin4',
        ]);
    });

    it('T11 materializeConnectedServiceNativeHomeCredentials: reads and removes declared secret files concurrently', async () => {
        const root = await mkdtemp(join(tmpdir(), 'w79-cred-home-'));
        tempDirs.push(root);
        await ensurePrivateConnectedServiceMaterializedRoot(root);
        const names = ['a.json', 'b.json', 'c.json', 'd.json', 'e.json'];
        for (const name of names) {
            await writeFile(join(root, name), Buffer.from(`secret-${name}`));
        }

        fsSpy.trackPrefix = root;
        fsSpy.asyncDelayMs = 20;

        const snapshot = await readConnectedServiceNativeHomeCredentialFiles({
            targetRoot: root,
            declaredSecretEntries: names,
        });
        expect(Object.keys(snapshot).sort()).toEqual(names);
        expect(fsSpy.peakConcurrentAsyncOps).toBeGreaterThanOrEqual(5);

        fsSpy.activeAsyncOps = 0;
        fsSpy.peakConcurrentAsyncOps = 0;
        await removeConnectedServiceNativeHomeCredentials({
            targetRoot: root,
            declaredSecretEntries: names,
        });
        expect(fsSpy.peakConcurrentAsyncOps).toBeGreaterThanOrEqual(5);
    });
});
