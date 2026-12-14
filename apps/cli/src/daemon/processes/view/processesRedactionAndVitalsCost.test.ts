import { createProcessOwnershipReadFixture } from '@/daemon/processes/ownership/processOwnershipFixture.testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProcessCensusRow, ProcessCensusSnapshot } from '@/processes/census/processCensus';
import { resolveProcessOwnership } from '../ownership/resolveProcessOwnership';
import { projectMachineProcesses, type ProcessesProjectionOptions } from './projectMachineProcesses';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { ResolvedContributionRegistry, ResolvedLanguageServerContribution } from '@/plugins/projection/registry/types';
import { createLanguageServerDefinitions } from '@/lsp/languageServerDefinitions';
import { sanitizeConnectedServiceDiagnosticString } from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceDiagnosticString';
import { CONNECTED_SERVICE_SECRET_REDACTION_MARKER } from '@/daemon/connectedServices/runtimeAuth/sensitiveConnectedServiceDiagnosticFields';
import { createNativeMachineVitalsReader } from '@/daemon/vitals/readers/native';
import { NativeVitalsSampleSchema } from '@/daemon/vitals/readers/nativeSample';
import type { ProcessCustodyExecFile } from '@/subprocess/supervision/processCustody';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('projectMachineProcesses + languageServerDefinitions cost contracts', () => {
    it('memoizes redacted commands per pid across ancestor chains and avoids JSON.stringify requester keys', () => {
        const daemonPrincipal = { kind: 'uid' as const, value: '1000' };
        const scope = '123456789abc';
        let rootArgvReads = 0;

        // Build a 10-level ancestor chain (pids 10..19) plus 100 leaf processes descending from pid 19.
        const rows: ProcessCensusRow[] = [];
        for (let depth = 0; depth < 10; depth++) {
            const pid = 10 + depth;
            const argvValue = ['node', `layer-${depth}`, '--token', `secret-layer-${depth}`];
            const row: ProcessCensusRow = {
                pid,
                ppid: depth === 0 ? 1 : pid - 1,
                name: 'node',
                start: { startTimeMs: pid * 10 },
                principal: daemonPrincipal,
                memory: { bytes: 1024, kind: 'rss' },
                cpuTimeUs: null,
                ...(depth === 0 ? {} : { argv: argvValue }),
            };
            if (depth === 0) {
                Object.defineProperty(row, 'argv', {
                    enumerable: true,
                    get() {
                        rootArgvReads += 1;
                        return argvValue;
                    },
                });
            }
            rows.push(row);
        }
        for (let i = 0; i < 100; i++) {
            const pid = 100 + i;
            rows.push({
                pid,
                ppid: 19,
                name: 'node',
                argv: ['node', 'worker.js', `--api-key=secret-worker-${i}`],
                start: { startTimeMs: pid * 10 },
                principal: daemonPrincipal,
                memory: { bytes: 2048, kind: 'rss' },
                cpuTimeUs: null,
            });
        }

        const snapshot: ProcessCensusSnapshot = {
            status: 'ok',
            capturedAtMs: 50_000,
            logicalCpus: 4,
            rows,
        };
        const roots = [{
            owner: { kind: 'session' as const, sessionId: 'sess-tree-1' },
            pid: 10,
            start: { startTimeMs: 100 },
            live: true,
            ownerCreatedAtMs: 0,
            ownerCreatedStartTimeMs: 0,
        }];
        const ownershipRows = resolveProcessOwnership({
            snapshot,
            roots,
            daemonPrincipal,
            daemonScopeKey: scope,
            platform: 'linux',
        });
        const options: ProcessesProjectionOptions = {
            platform: 'linux',
            selfPid: 10,
            bootTimeMs: 1_000,
            allProcessesVisible: false,
            requesterForOwner: () => ({ accountId: 'owner' }),
            confirmed: [],
        };

        const read = createProcessOwnershipReadFixture(
            { snapshot, roots, rows: ownershipRows }, { platform: options.platform, bootTimeMs: options.bootTimeMs });
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const answer = projectMachineProcesses(
            read,
            { machineId: 'm-1', scope: 'happier', view: 'tree', query: 'worker' },
            { accountId: 'owner', custodianAccountId: 'owner' },
            options,
        );

        expect(answer.state).toBe('live');
        expect(answer.owners).toHaveLength(1);
        expect(answer.owners[0]!.members).toHaveLength(100);
        // Secrets must still be redacted on every member.
        for (const member of answer.owners[0]!.members) {
            expect(member.command).not.toContain('secret-worker-');
        }

        // Cost contracts:
        // 1. ZERO JSON.stringify calls for internal requesterByOwner Map keys (was >=110 calls).
        expect(stringifySpy).not.toHaveBeenCalled();
        // 2. Root ancestor argv is redacted once (at most 2 property reads for truthy + value),
        //    NOT re-redacted for all 109 descendants!
        expect(rootArgvReads).toBeLessThanOrEqual(2);
    });

    it('caches frozen language-server definitions per registry snapshot and invalidates on reload', () => {
        const makeContribution = (pluginId: string, localId: string): ResolvedLanguageServerContribution => ({
            provenance: 'external',
            source: { kind: 'path' },
            pluginId,
            pluginVersion: '1.0.0',
            identity: { pluginId, localId },
            manifestPath: `/plugins/${pluginId}/plugin.json`,
            definition: {
                id: localId,
                title: localId,
                languageIds: { ts: 'typescript' },
                executable: { kind: 'systemTool', id: 'tsserver' },
                args: ['--stdio'],
            },
        });

        let current: ResolvedContributionRegistry | null = createResolvedContributionRegistry({
            languageServers: [makeContribution('com.example.ts', 'ts')],
        });
        const definitions = createLanguageServerDefinitions({ readCurrentContributionRegistry: () => current });

        const first = definitions.readLanguageServerDefinitions();
        const second = definitions.readLanguageServerDefinitions();
        expect(second).toBe(first);
        expect(Object.isFrozen(first)).toBe(true);

        // Reloading the registry must invalidate the cache cleanly.
        current = createResolvedContributionRegistry({
            languageServers: [makeContribution('com.example.py', 'py')],
        });
        const reloaded = definitions.readLanguageServerDefinitions();
        expect(reloaded).not.toBe(first);
        expect(reloaded.map((d) => d.id)).toEqual(['com.example.py/py']);
        expect(definitions.readLanguageServerDefinitions()).toBe(reloaded);

        current = null;
        expect(definitions.readLanguageServerDefinitions()).toEqual([]);
    });
});

describe('sanitizeConnectedServiceDiagnosticString zero-RegExp secret redaction', () => {
    it('redacts literal known secrets including regex metacharacters with zero new RegExp allocations', () => {
        const secrets = Array.from({ length: 100 }, (_, i) => `sec[val]+(item.${i})*?^$|\\tok`);
        const text = `failed calling upstream with ${secrets[42]} and again ${secrets[42]} while short=abcde stays`;

        const OriginalRegExp = globalThis.RegExp;
        let regExpConstructCount = 0;
        const CountingRegExp = new Proxy(OriginalRegExp, {
            construct(target, args, newTarget) {
                regExpConstructCount += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });

        let baselineRegExpCount = 0;
        let withSecretsRegExpCount = 0;
        let sanitized = '';
        try {
            globalThis.RegExp = CountingRegExp;
            sanitizeConnectedServiceDiagnosticString(text, { redactedValues: [] });
            baselineRegExpCount = regExpConstructCount;
            regExpConstructCount = 0;
            sanitized = sanitizeConnectedServiceDiagnosticString(text, {
                redactedValues: ['abcde', ...secrets.map((s) => `  ${s}  `)],
            });
            withSecretsRegExpCount = regExpConstructCount;
        } finally {
            globalThis.RegExp = OriginalRegExp;
        }

        expect(sanitized).not.toContain(secrets[42]!);
        expect(sanitized).toContain(CONNECTED_SERVICE_SECRET_REDACTION_MARKER);
        expect(sanitized).toContain('short=abcde');
        expect(withSecretsRegExpCount - baselineRegExpCount).toBe(0);
    });
});

describe('native vitals reader strict boundary validation & zero-Zod hot-tick cost', () => {
    function makeSampleJson(tick: number, cores = 32): string {
        return JSON.stringify({
            v: 1,
            t: 'vitals-sample',
            sample: {
                cpu: Array.from({ length: cores }, (_, i) => ({
                    user: 1_000 + tick * 60 + i,
                    system: 500 + tick * 20,
                    idle: 2_000 + tick * 20,
                })),
                clusters: Array.from({ length: cores }, (_, i) => (i < cores / 2 ? 'p' : 'e')),
                memory: {
                    totalBytes: 68_719_476_736,
                    availableBytes: 34_359_738_368,
                    pressureLevel: 'calm',
                    pressureSource: 'kernel_level',
                    lowMemorySignal: false,
                    swap: { kind: 'swap', totalBytes: 8_589_934_592, usedBytes: 1_048_576, in: tick * 10, out: tick * 5 },
                    composition: [
                        { kind: 'apps', bytes: 10_000_000_000 },
                        { kind: 'wired', bytes: 4_000_000_000 },
                    ],
                },
                volumes: [
                    { id: 'vol-1', label: 'System', mount: '/', totalBytes: 1_000_000_000_000, availableBytes: 500_000_000_000 },
                ],
                interfaces: [
                    { id: 'en1', name: 'Wi-Fi', rxBytes: tick * 2_000, txBytes: tick * 1_000, included: true },
                    { id: 'en0', name: 'Ethernet', rxBytes: tick * 4_000, txBytes: tick * 2_000, included: true },
                    { id: 'lo0', name: 'Loopback', rxBytes: tick * 9_000, txBytes: tick * 9_000, included: false },
                ],
                performanceCores: cores / 2,
                efficiencyCores: cores / 2,
                power: { onAC: true },
                battery: { pct: 95, state: 'charging', onAC: true },
            },
        });
    }

    it('validates strictly at the native JSON boundary while bypassing per-tick Zod parse and Object.fromEntries churn', async () => {
        let tick = 0;
        const execFile = vi.fn<ProcessCustodyExecFile>().mockImplementation(async () => ({
            stdout: makeSampleJson(tick++, 32),
            stderr: '',
        }));
        const reader = createNativeMachineVitalsReader('win32', { executablePath: '/helper', execFile });

        const zodParseSpy = vi.spyOn(NativeVitalsSampleSchema, 'parse');
        const fromEntriesSpy = vi.spyOn(Object, 'fromEntries');

        const first = await reader.read({ sampledAt: 0, monotonicMs: 0, intervalMs: 2_000, overviewExtras: true });
        expect(first.state).toBe('reporting');
        let last = first;
        for (let i = 1; i < 10; i++) {
            last = await reader.read({ sampledAt: i * 2_000, monotonicMs: i * 2_000, intervalMs: 2_000, overviewExtras: true });
        }
        expect(last.state).toBe('reporting');
        if (last.state !== 'reporting') throw new Error('expected reporting');
        expect(last.sample.cpu.reported).toBe(true);
        if (!last.sample.cpu.reported) throw new Error('expected cpu reported');
        expect(last.sample.cpu).toMatchObject({ busyPct: 80, userPct: 60, systemPct: 20 });
        expect(last.sample.cpu.perCore).toHaveLength(32);
        expect(last.sample.network).toMatchObject({ rxBps: 3_000, txBps: 1_500, label: 'Ethernet' });
        expect(last.sample.memory.reported).toBe(true);
        if (!last.sample.memory.reported) throw new Error('expected memory reported');
        expect(last.sample.memory.swap).toMatchObject({ kind: 'swap', swapping: true });
        expect(last.sample.battery).toEqual({ pct: 95, state: 'charging', onAC: true });

        expect(zodParseSpy).not.toHaveBeenCalled();
        expect(fromEntriesSpy).not.toHaveBeenCalled();
    });

    it('strictly rejects malformed or unknown-key native samples at the boundary', async () => {
        const base = JSON.parse(makeSampleJson(0, 2));
        const badPayloads: unknown[] = [
            { ...base, unexpectedRootKey: true },
            { ...base, v: 2 },
            { ...base, sample: { ...base.sample, unexpectedSampleKey: 1 } },
            { ...base, sample: { ...base.sample, memory: { ...base.sample.memory, extra: 1 } } },
            { ...base, sample: { ...base.sample, memory: { ...base.sample.memory, totalBytes: -1 } } },
            { ...base, sample: { ...base.sample, memory: { ...base.sample.memory, pressureLevel: 'unknown' } } },
            { ...base, sample: { ...base.sample, cpu: [{ user: 1.5, system: 0, idle: 0 }] } },
            { ...base, sample: { ...base.sample, battery: { pct: 101, state: 'full', onAC: true } } },
            { ...base, sample: { ...base.sample, volumes: [{ ...base.sample.volumes[0], extra: true }] } },
            { ...base, sample: { ...base.sample, interfaces: [{ ...base.sample.interfaces[0], extra: true }] } },
        ];

        for (const payload of badPayloads) {
            const execFile = vi.fn<ProcessCustodyExecFile>().mockResolvedValue({
                stdout: JSON.stringify(payload),
                stderr: '',
            });
            const reader = createNativeMachineVitalsReader('win32', { executablePath: '/helper', execFile });
            await expect(reader.read({ sampledAt: 0, monotonicMs: 0, intervalMs: 2_000, overviewExtras: false }))
                .resolves.toEqual({ state: 'unavailable', reason: 'reader_failed' });
        }
    });
});
