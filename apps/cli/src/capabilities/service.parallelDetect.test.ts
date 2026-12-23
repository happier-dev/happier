import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

import {
    InstallableDependencyDescriptorSchema,
    type InstallableDependencyDescriptor,
} from '@happier-dev/protocol/installables';
import type { ManagedDependencyStatus } from '@happier-dev/plugin-sdk/managed-services';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { RuntimeInstallableAdapter } from '@/packagedRuntime/installables/registry';

import { CHECKLIST_IDS } from './checklistIds';
import { createInstallableCapability } from './deps/installables';
import { CapabilityError } from './errors';
import { createCapabilitiesService, type CapabilitiesDetectContext, type Capability } from './service';

const execFileAsync = promisify(execFile);
const tempDirs = new Set<string>();

async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    tempDirs.add(dir);
    return dir;
}

function createBarrier(targetCount: number, fallbackMs = 80): Readonly<{
    enter(): Promise<void>;
    maxInFlight(): number;
}> {
    let active = 0;
    let peak = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    return {
        async enter() {
            active += 1;
            peak = Math.max(peak, active);
            if (active >= targetCount) release();
            try {
                await Promise.race([
                    gate,
                    new Promise<void>((resolve) => setTimeout(resolve, fallbackMs)),
                ]);
            } finally {
                active -= 1;
            }
        },
        maxInFlight() {
            return peak;
        },
    };
}

function makeInstallableDescriptor(key: string): InstallableDependencyDescriptor {
    return InstallableDependencyDescriptorSchema.parse({
        id: key,
        key,
        kind: 'dep',
        version: '1',
        capabilityId: `dep.${key}`,
        display: { name: `Fixture ${key}` },
        description: `Fixture installable ${key}`,
        source: {
            kind: 'github_release_binary',
            repo: `fixture/${key}`,
            distTag: 'latest',
        },
        binary: {
            commands: [key],
            systemFirst: true,
            managedFallback: true,
        },
        defaultPolicy: {
            autoInstallWhenNeeded: false,
            autoUpdateMode: 'off',
        },
        consent: {
            install: 'not_required',
            update: 'not_required',
        },
        stability: {
            experimental: false,
            supported: true,
        },
    });
}

function makeFallbackAdapter(descriptor: InstallableDependencyDescriptor): RuntimeInstallableAdapter {
    return {
        key: descriptor.key,
        capabilityId: descriptor.capabilityId,
        detectLaunchResolution: async () => ({
            availability: { ok: false, errorMessage: 'fallback adapter should not run when managed status succeeds' },
            canAutoInstall: false,
            canBackgroundAutoUpdate: false,
        }),
        installOrUpgrade: async () => ({ ok: true, logPath: '/tmp/unused.log' }),
        runBackgroundAutoUpdateCheck: async () => undefined,
    };
}

function makeManagedDepCapability(
    key: string,
    pluginId: string,
    onContextObserved?: (context: CapabilitiesDetectContext) => void,
): Capability {
    const descriptor = makeInstallableDescriptor(key);
    const identity: PluginContributionIdentityV1 = { pluginId, localId: key };
    const base = createInstallableCapability(
        descriptor,
        makeFallbackAdapter(descriptor),
        (context) => {
            onContextObserved?.(context);
            return context.readManagedDependencyStatus?.(identity);
        },
    );
    return base;
}

afterEach(async () => {
    for (const dir of tempDirs) {
        await rm(dir, { recursive: true, force: true });
    }
    tempDirs.clear();
});

describe('createCapabilitiesService parallel detect', () => {
    it('overlaps independent shared-adapter installable probes with real child-process work, single adapter init, frozen context, and deterministic output order', async () => {
        const root = await makeTempDir('pdh-cap-parallel-shared-');
        const logFile = join(root, 'probes.log');
        const probeScript = join(root, 'probe-version.cjs');
        await writeFile(logFile, '', 'utf8');
        await writeFile(
            probeScript,
            [
                "const fs = require('node:fs');",
                'const [depKey, version, logPath] = process.argv.slice(2);',
                "fs.appendFileSync(logPath, `${depKey}:${version}\\n`);",
                'process.stdout.write(`${depKey}:${version}\\n`);',
            ].join('\n'),
            'utf8',
        );

        const specs = [
            { key: 'alpha', version: '1.0.1', pluginId: 'happier.fixture.alpha', settleTicks: 3 },
            { key: 'beta', version: '1.0.2', pluginId: 'happier.fixture.beta', settleTicks: 2 },
            { key: 'gamma', version: '1.0.3', pluginId: 'happier.fixture.gamma', settleTicks: 1 },
            { key: 'delta', version: '1.0.4', pluginId: 'happier.fixture.delta', settleTicks: 0 },
        ] as const;
        const specByLocalId = new Map<string, (typeof specs)[number]>(specs.map((spec) => [spec.key, spec]));

        const barrier = createBarrier(specs.length);
        let activeProbes = 0;
        let maxActiveProbes = 0;
        let adapterInitCount = 0;
        let startedLeases = 0;
        let disposedLeases = 0;
        let inFlightAtDispose = -1;
        let startedHandles = 0;
        let disposedHandles = 0;
        let frozenContextObserved = 0;
        let mutationBlockedCount = 0;
        const observedDependencies: string[] = [];

        const capabilities: Capability[] = specs.map((spec) =>
            makeManagedDepCapability(spec.key, spec.pluginId, (context) => {
                if (Object.isFrozen(context)) frozenContextObserved += 1;
                try {
                    (context as unknown as Record<string, unknown>).accountId = `mutated-${spec.key}`;
                } catch {
                    mutationBlockedCount += 1;
                }
            }),
        );

        const service = createCapabilitiesService({
            capabilities,
            checklists: {
                [CHECKLIST_IDS.NEW_SESSION]: [],
                [CHECKLIST_IDS.MACHINE_DETAILS]: [],
            },
            buildContext: async () => {
                let lease: Promise<{
                    readonly adapterId: number;
                    readStatus(dep: PluginContributionIdentityV1): Promise<ManagedDependencyStatus>;
                    release(): Promise<void>;
                }> | undefined;

                const initSharedAdapter = async () => {
                    adapterInitCount += 1;
                    startedLeases += 1;
                    const adapterId = adapterInitCount;
                    // Async adapter startup proves concurrent probes share one lazy lease promise
                    // with zero duplicate initialization (matching rpc/handlers/capabilities.ts).
                    await new Promise<void>((resolve) => setImmediate(resolve));
                    return {
                        adapterId,
                        async readStatus(dep: PluginContributionIdentityV1): Promise<ManagedDependencyStatus> {
                            const spec = specByLocalId.get(dep.localId);
                            if (!spec) {
                                throw new CapabilityError(`Unknown fixture dep ${dep.localId}`, 'unknown-fixture-dep');
                            }
                            observedDependencies.push(`${dep.pluginId}/${dep.localId}`);
                            activeProbes += 1;
                            maxActiveProbes = Math.max(maxActiveProbes, activeProbes);
                            startedHandles += 1;
                            try {
                                await barrier.enter();
                                const { stdout } = await execFileAsync(
                                    process.execPath,
                                    [probeScript, spec.key, spec.version, logFile],
                                    { windowsHide: true },
                                );
                                // Reverse-order microtask yield ensures completion order differs from request order.
                                for (let i = 0; i < spec.settleTicks; i += 1) {
                                    await Promise.resolve();
                                }
                                const [reportedKey, reportedVersion] = stdout.trim().split(':');
                                expect(reportedKey).toBe(spec.key);
                                return {
                                    state: 'ready',
                                    id: dep.localId,
                                    version: reportedVersion!,
                                    sourceId: `shared-adapter-${adapterId}:${spec.key}`,
                                    executable: { kind: 'managedDependency', id: dep.localId },
                                };
                            } finally {
                                disposedHandles += 1;
                                activeProbes -= 1;
                            }
                        },
                        async release() {
                            disposedLeases += 1;
                        },
                    };
                };

                return {
                    cliSnapshot: null,
                    async readManagedDependencyStatus(dependency) {
                        const adapter = await (lease ??= initSharedAdapter());
                        return await adapter.readStatus(dependency);
                    },
                    async dispose() {
                        inFlightAtDispose = activeProbes;
                        const acquired = await lease?.catch(() => undefined);
                        await acquired?.release();
                    },
                };
            },
        });

        const response = await service.detect(
            {
                requests: [
                    { id: 'dep.alpha' },
                    { id: 'dep.beta' },
                    { id: 'dep.gamma' },
                    { id: 'dep.delta' },
                    { id: 'dep.unknown' },
                ],
            },
            { accountId: 'acct-shared' },
        );

        // Cost & overlap contract: 4 independent probes overlap concurrently (1 -> 4)
        // with zero duplicate shared-adapter initialization and frozen shared context.
        expect(barrier.maxInFlight()).toBe(4);
        expect(maxActiveProbes).toBe(4);
        expect(adapterInitCount).toBe(1);
        expect(frozenContextObserved).toBe(4);
        expect(mutationBlockedCount).toBe(4);
        expect(inFlightAtDispose).toBe(0);
        expect(disposedLeases).toBe(startedLeases);
        expect(startedLeases).toBe(1);
        expect(disposedHandles).toBe(startedHandles);
        expect(startedHandles).toBe(4);
        expect(observedDependencies.sort()).toEqual(
            specs.map((spec) => `${spec.pluginId}/${spec.key}`).sort(),
        );

        // Deterministic request-order output assembly with independent per-probe results.
        expect(Object.keys(response.results)).toEqual([
            'dep.alpha',
            'dep.beta',
            'dep.gamma',
            'dep.delta',
            'dep.unknown',
        ]);
        for (const spec of specs) {
            expect(response.results[`dep.${spec.key}`]).toMatchObject({
                ok: true,
                data: {
                    state: 'ready',
                    executablePresent: true,
                    installed: true,
                    sourceKind: 'github_release_binary',
                    version: spec.version,
                    installedVersion: spec.version,
                    sourceId: `shared-adapter-1:${spec.key}`,
                },
            });
        }
        expect(response.results['dep.unknown']).toMatchObject({
            ok: false,
            error: { code: 'unknown-capability' },
        });

        const loggedLines = (await readFile(logFile, 'utf8')).trim().split('\n').filter(Boolean).sort();
        expect(loggedLines).toEqual([
            'alpha:1.0.1',
            'beta:1.0.2',
            'delta:1.0.4',
            'gamma:1.0.3',
        ]);
    });

    it('disposes every started child handle and shared adapter lease after mid-flight probe refusal and abort while preserving typed refusal', async () => {
        const root = await makeTempDir('pdh-cap-parallel-refusal-');
        const hangScript = join(root, 'hang-probe.cjs');
        await writeFile(hangScript, "process.stdout.write('ready\\n');\nsetInterval(() => {}, 1000);\n", 'utf8');

        const barrier = createBarrier(4);
        let activeProbes = 0;
        let maxActiveProbes = 0;
        let startedLeases = 0;
        let disposedLeases = 0;
        let inFlightAtDispose = -1;
        let startedHandles = 0;
        let disposedHandles = 0;
        let abortedChildExited = false;

        const capabilities: Capability[] = [
            makeManagedDepCapability('alpha', 'happier.fixture.alpha'),
            makeManagedDepCapability('beta', 'happier.fixture.beta'),
            makeManagedDepCapability('gamma', 'happier.fixture.gamma'),
            makeManagedDepCapability('delta', 'happier.fixture.delta'),
        ];

        const service = createCapabilitiesService({
            capabilities,
            checklists: {
                [CHECKLIST_IDS.NEW_SESSION]: [],
                [CHECKLIST_IDS.MACHINE_DETAILS]: [],
            },
            buildContext: async () => {
                let lease: Promise<{ release(): Promise<void> }> | undefined;
                const acquireLease = async () => {
                    startedLeases += 1;
                    return {
                        async release() {
                            disposedLeases += 1;
                        },
                    };
                };

                return {
                    cliSnapshot: null,
                    async readManagedDependencyStatus(dependency): Promise<ManagedDependencyStatus> {
                        await (lease ??= acquireLease());
                        activeProbes += 1;
                        maxActiveProbes = Math.max(maxActiveProbes, activeProbes);
                        startedHandles += 1;
                        try {
                            await barrier.enter();
                            if (dependency.localId === 'beta') {
                                throw new CapabilityError('Provider refused status read', 'provider-refused');
                            }
                            if (dependency.localId === 'gamma') {
                                const child = spawn(process.execPath, [hangScript], {
                                    stdio: ['ignore', 'pipe', 'ignore'],
                                    windowsHide: true,
                                });
                                const childStarted = new Promise<void>((resolve) => {
                                    child.stdout.once('data', () => resolve());
                                    child.once('close', () => resolve());
                                });
                                const childClosed = new Promise<void>((resolve) => {
                                    child.once('close', () => {
                                        abortedChildExited = true;
                                        resolve();
                                    });
                                });
                                const abortController = new AbortController();
                                try {
                                    await childStarted;
                                    abortController.abort(Object.assign(new Error('Probe aborted mid-flight'), { name: 'AbortError' }));
                                    abortController.signal.throwIfAborted();
                                    throw new Error('Expected abort');
                                } finally {
                                    if (child.exitCode === null && child.signalCode === null) {
                                        child.kill('SIGTERM');
                                    }
                                    await childClosed;
                                }
                            }
                            const version = dependency.localId === 'alpha' ? '1.0.1' : '1.0.4';
                            return {
                                state: 'ready',
                                id: dependency.localId,
                                version,
                                sourceId: `refusal-test:${dependency.localId}`,
                                executable: { kind: 'managedDependency', id: dependency.localId },
                            };
                        } finally {
                            disposedHandles += 1;
                            activeProbes -= 1;
                        }
                    },
                    async dispose() {
                        inFlightAtDispose = activeProbes;
                        const acquired = await lease?.catch(() => undefined);
                        await acquired?.release();
                    },
                };
            },
        });

        const response = await service.detect({
            requests: [
                { id: 'dep.alpha' },
                { id: 'dep.beta' },
                { id: 'dep.gamma' },
                { id: 'dep.delta' },
            ],
        });

        expect(barrier.maxInFlight()).toBe(4);
        expect(maxActiveProbes).toBe(4);
        expect(inFlightAtDispose).toBe(0);
        expect(disposedLeases).toBe(startedLeases);
        expect(startedLeases).toBe(1);
        expect(disposedHandles).toBe(startedHandles);
        expect(startedHandles).toBe(4);
        expect(abortedChildExited).toBe(true);

        expect(Object.keys(response.results)).toEqual([
            'dep.alpha',
            'dep.beta',
            'dep.gamma',
            'dep.delta',
        ]);
        expect(response.results['dep.alpha']).toMatchObject({
            ok: true,
            data: { state: 'ready', version: '1.0.1', installed: true },
        });
        expect(response.results['dep.beta']).toMatchObject({
            ok: false,
            error: {
                code: 'provider-refused',
                message: 'Provider refused status read',
            },
        });
        expect(response.results['dep.gamma']).toMatchObject({
            ok: false,
            error: {
                code: 'detect-failed',
                message: 'Probe aborted mid-flight',
            },
        });
        expect(response.results['dep.delta']).toMatchObject({
            ok: true,
            data: { state: 'ready', version: '1.0.4', installed: true },
        });
    });

    it('preserves fail-closed custody refusal and physical-before-parent disposal ordering on mixed checklists', async () => {
        const events: string[] = [];
        let physicalBarrier = createBarrier(3);
        let parentBarrier = createBarrier(2);
        let buildContextCalls = 0;
        let startedLeases = 0;
        let disposedLeases = 0;
        let startedHandles = 0;
        let disposedHandles = 0;
        let physicalInFlight = 0;
        let parentInFlight = 0;
        let failParentContext = false;

        const makeTrackedCapability = (
            id: `cli.${string}` | `dep.${string}` | `tool.${string}`,
            kind: 'cli' | 'dep' | 'tool',
            protectedEffects: boolean,
        ): Capability => ({
            descriptor: { id, kind },
            effects: { detect: protectedEffects ? ['private_read', 'process'] : [] },
            detect: async () => {
                startedHandles += 1;
                if (protectedEffects) physicalInFlight += 1;
                else parentInFlight += 1;
                try {
                    if (protectedEffects) await physicalBarrier.enter();
                    else await parentBarrier.enter();
                    return { id, group: protectedEffects ? 'physical' : 'parent' };
                } finally {
                    disposedHandles += 1;
                    if (protectedEffects) physicalInFlight -= 1;
                    else parentInFlight -= 1;
                }
            },
        });

        const service = createCapabilitiesService({
            capabilities: [
                makeTrackedCapability('cli.alpha', 'cli', true),
                makeTrackedCapability('dep.beta', 'dep', true),
                makeTrackedCapability('dep.gamma', 'dep', true),
                makeTrackedCapability('tool.parentA', 'tool', false),
                makeTrackedCapability('tool.parentB', 'tool', false),
            ],
            checklists: {
                [CHECKLIST_IDS.NEW_SESSION]: [],
                [CHECKLIST_IDS.MACHINE_DETAILS]: [
                    { id: 'cli.alpha' },
                    { id: 'dep.beta' },
                    { id: 'dep.gamma' },
                    { id: 'tool.parentA' },
                    { id: 'tool.parentB' },
                ],
            },
            buildContext: async (selectedRequests) => {
                buildContextCalls += 1;
                const isParentGroup = selectedRequests.every((req) => req.id.startsWith('tool.'));
                events.push(isParentGroup ? 'parent-build-context' : 'physical-build-context');
                if (isParentGroup && failParentContext) {
                    throw new CapabilityError('Parent factory unavailable', 'factory-unavailable');
                }
                startedLeases += 1;
                return {
                    cliSnapshot: null,
                    async dispose() {
                        expect(isParentGroup ? parentInFlight : physicalInFlight).toBe(0);
                        disposedLeases += 1;
                        events.push(isParentGroup ? 'parent-dispose' : 'physical-dispose');
                    },
                };
            },
        });

        // 1. Custody refusal rejects before any buildContext or probe starts (0 handles started/leaked).
        await expect(
            service.detect(
                { checklistId: CHECKLIST_IDS.MACHINE_DETAILS },
                {
                    executeEffects: async () => {
                        throw new CapabilityError('Machine capability access denied', 'effect-denied');
                    },
                },
            ),
        ).rejects.toMatchObject({
            code: 'effect-denied',
            message: 'Machine capability access denied',
        });
        expect(buildContextCalls).toBe(0);
        expect(startedLeases).toBe(0);
        expect(disposedLeases).toBe(0);
        expect(startedHandles).toBe(0);
        expect(disposedHandles).toBe(0);

        // 2. Parent refusal after physical group completes: physical group overlapped (3)
        // and completely disposed BEFORE parent context even ran (0 leaked physical handles).
        failParentContext = true;
        await expect(
            service.detect(
                { checklistId: CHECKLIST_IDS.MACHINE_DETAILS },
                { executeEffects: async (_effects, execute) => await execute() },
            ),
        ).rejects.toMatchObject({
            code: 'factory-unavailable',
            message: 'Parent factory unavailable',
        });
        expect(physicalBarrier.maxInFlight()).toBe(3);
        expect(events).toEqual([
            'physical-build-context',
            'physical-dispose',
            'parent-build-context',
        ]);
        expect(disposedLeases).toBe(startedLeases);
        expect(startedLeases).toBe(1);
        expect(disposedHandles).toBe(startedHandles);
        expect(startedHandles).toBe(3);

        // 3. Mixed happy path: both groups overlap internally, physical disposes strictly before parent starts.
        events.length = 0;
        failParentContext = false;
        physicalBarrier = createBarrier(3);
        parentBarrier = createBarrier(2);
        const beforeLeases = startedLeases;
        const beforeHandles = startedHandles;

        const response = await service.detect(
            { checklistId: CHECKLIST_IDS.MACHINE_DETAILS },
            { executeEffects: async (_effects, execute) => await execute() },
        );
        expect(physicalBarrier.maxInFlight()).toBe(3);
        expect(parentBarrier.maxInFlight()).toBe(2);
        expect(events).toEqual([
            'physical-build-context',
            'physical-dispose',
            'parent-build-context',
            'parent-dispose',
        ]);
        expect(disposedLeases - beforeLeases).toBe(2);
        expect(startedLeases - beforeLeases).toBe(2);
        expect(disposedHandles - beforeHandles).toBe(5);
        expect(startedHandles - beforeHandles).toBe(5);
        expect(Object.keys(response.results)).toEqual([
            'cli.alpha',
            'dep.beta',
            'dep.gamma',
            'tool.parentA',
            'tool.parentB',
        ]);
        for (const id of ['cli.alpha', 'dep.beta', 'dep.gamma'] as const) {
            expect(response.results[id]).toMatchObject({ ok: true, data: { id, group: 'physical' } });
        }
        for (const id of ['tool.parentA', 'tool.parentB'] as const) {
            expect(response.results[id]).toMatchObject({ ok: true, data: { id, group: 'parent' } });
        }
    });
});
