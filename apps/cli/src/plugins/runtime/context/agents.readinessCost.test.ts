import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PluginError } from '@happier-dev/plugin-sdk';
import { resolveAgentCliRuntimeSpecForLookupId } from '@/packagedRuntime/managedTools/requireAgentCliCommand';
import { resolveAgentCliLaunchSpec } from '@/packagedRuntime/managedTools/requireAgentCliLaunchSpec';

import type { ExecSystemToolServiceV1 } from '../exec/privateContract';
import { createAgentCliSystemToolService, createRetainedAgentCliSystemToolService } from '../exec/system/tools/agentCliBinding';
import { createPluginExecSystemToolResolver } from '../exec/system/tools/resolveGrant';
import { createStablePluginExecService } from '../invocation/services/exec';
import { createPluginAgentCliReadinessService } from './agents';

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
    let inFlight = 0;
    let peak = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    return {
        async enter() {
            inFlight += 1;
            peak = Math.max(peak, inFlight);
            if (inFlight >= targetCount) release();
            await Promise.race([
                gate,
                new Promise<void>((resolve) => setTimeout(resolve, fallbackMs)),
            ]);
            inFlight -= 1;
        },
        maxInFlight() {
            return peak;
        },
    };
}

const MULTI_AGENT_SPECS = [
    { agentId: 'claude', toolId: 'claude-cli', displayName: 'Claude Code', minor: '1' },
    { agentId: 'codex', toolId: 'codex-cli', displayName: 'Codex CLI', minor: '2' },
    { agentId: 'gemini', toolId: 'gemini-cli', displayName: 'Gemini CLI', minor: '3' },
] as const;

function createAuthorizedMultiAgentReadiness(input: Readonly<{
    caller: string;
    env: NodeJS.ProcessEnv;
    environment: Readonly<Record<string, string>>;
    readiness: ReturnType<typeof createPluginAgentCliReadinessService>;
    orderingLogFile: string;
    denyLaunch?: boolean;
}>) {
    let baseSystemTools: ExecSystemToolServiceV1 = createPluginExecSystemToolResolver({
        definitions: MULTI_AGENT_SPECS.map(({ toolId, displayName }) => ({ toolId, displayName })),
        registerGrant() {},
    });
    for (const spec of MULTI_AGENT_SPECS) {
        baseSystemTools = createAgentCliSystemToolService({
            agentId: spec.agentId,
            runtimeSpec: resolveAgentCliRuntimeSpecForLookupId(spec.agentId),
            binding: { toolId: spec.toolId },
            definition: { toolId: spec.toolId, displayName: spec.displayName },
            processEnv: input.env,
            delegate: baseSystemTools,
        });
    }
    const systemTools: ExecSystemToolServiceV1 = Object.freeze({
        async resolve(request: Parameters<ExecSystemToolServiceV1['resolve']>[0]) {
            await appendFile(input.orderingLogFile, `custody-resolve-start:${input.caller}:${request.toolId}\n`, 'utf8');
            const grant = await baseSystemTools.resolve(request);
            await appendFile(input.orderingLogFile, `custody-resolve-done:${input.caller}:${request.toolId}\n`, 'utf8');
            return grant;
        },
    });
    return createStablePluginExecService({
        inheritedEnvironment: input.env,
        environment: input.environment,
        signal: new AbortController().signal,
        isOccurrenceCurrent: () => true,
        agentCli: input.readiness,
        systemTools,
        resolveExecutable: async () => {
            throw new Error('The already-resolved system tool must be retained');
        },
        resolvePath: async () => input.env.HAPPIER_HOME_DIR!,
        ...(input.denyLaunch
            ? {
                authorizeLaunch: async (request) => {
                    const toolId = request.executable.kind === 'systemTool' ? request.executable.id : 'unknown';
                    await appendFile(input.orderingLogFile, `custody-denied:${input.caller}:${toolId}\n`, 'utf8');
                    throw new PluginError({
                        code: 'plugin_exec_denied',
                        message: `Custody denied ${input.caller} launch of ${toolId}`,
                    });
                },
            }
            : {
                assertLaunchCurrent: async () => {
                    await appendFile(input.orderingLogFile, `custody-launch-done:${input.caller}\n`, 'utf8');
                },
            }),
    }).agentCli;
}

afterEach(async () => {
    for (const dir of tempDirs) {
        await rm(dir, { recursive: true, force: true });
    }
    tempDirs.clear();
});

describe('Agent CLI readiness concurrency, env-sort cost, and custody-before-read ordering', () => {
    it('pre-sorts env once per checkReadiness call and probes launchable candidates concurrently in declaration order', async () => {
        const root = await makeTempDir('pdh-agents-readiness-cost-');
        const binDir = join(root, 'bin');
        await mkdir(binDir, { recursive: true });
        const writeStub = async (name: string) => {
            const target = join(binDir, name);
            await writeFile(target, '#!/bin/sh\nprintf ready\n', 'utf8');
            await chmod(target, 0o755);
            return target;
        };
        const [claudePath, codexPath, geminiPath] = await Promise.all([
            writeStub('claude'),
            writeStub('codex'),
            writeStub('gemini'),
        ]);

        const service = createPluginAgentCliReadinessService({
            processEnv: {
                PATH: binDir,
                HAPPIER_HOME_DIR: join(root, 'home'),
                HAPPIER_CLAUDE_PATH: claudePath,
                HAPPIER_CODEX_PATH: codexPath,
                HAPPIER_GEMINI_PATH: geminiPath,
            },
        });

        let environmentOwnKeysCount = 0;
        const countedEnvironment = new Proxy<Record<string, string>>(
            { CALLER: 'plugin-cost', MODE: 'readiness' },
            {
                ownKeys(target) {
                    environmentOwnKeysCount += 1;
                    return Reflect.ownKeys(target);
                },
            },
        );

        const barrier = createBarrier(3);
        const versionsByAgent: Record<string, string> = {
            claude: '1.0.1',
            codex: '1.0.2',
            gemini: '1.0.3',
        };
        let probeCalls = 0;
        const runVersionCommand = async ({ agentId }: Readonly<{ agentId: string }>) => {
            probeCalls += 1;
            await barrier.enter();
            return { stdout: `${versionsByAgent[agentId]}\n`, stderr: '' };
        };

        const first = await service.checkReadiness(
            { candidates: ['claude', 'codex', 'gemini'], requirement: 'any', includeVersion: true },
            { environment: countedEnvironment, runVersionCommand },
        );

        // Cost contract: 2*N (6) per-candidate env enumerations/sorts collapse to 1 per call,
        // and all 3 launchable candidates probe concurrently instead of serially.
        expect(environmentOwnKeysCount).toBe(1);
        expect(barrier.maxInFlight()).toBe(3);
        expect(probeCalls).toBe(3);
        expect(first).toEqual({
            launchable: [
                { agentId: 'claude', version: '1.0.1' },
                { agentId: 'codex', version: '1.0.2' },
                { agentId: 'gemini', version: '1.0.3' },
            ],
        });

        // Warm repeat reuses cached versions with 0 extra probes and 1 env enumeration (not 3).
        environmentOwnKeysCount = 0;
        const second = await service.checkReadiness(
            { candidates: ['claude', 'codex', 'gemini'], requirement: 'any', includeVersion: true },
            { environment: countedEnvironment, runVersionCommand },
        );
        expect(environmentOwnKeysCount).toBe(1);
        expect(probeCalls).toBe(3);
        expect(second).toEqual(first);
    });

    it('preserves strict custody-before-read ordering and caller isolation across overlapping Plugin and Action calls', async () => {
        const root = await makeTempDir('pdh-agents-custody-overlap-');
        const homeDir = join(root, 'home');
        const emptyPath = join(root, 'empty-bin');
        await Promise.all([
            mkdir(homeDir, { recursive: true }),
            mkdir(emptyPath, { recursive: true }),
        ]);

        const orderingLogFile = join(root, 'ordering.log');
        await writeFile(orderingLogFile, '', 'utf8');

        const writeVersionScript = async (agentId: string, minor: string) => {
            const scriptPath = join(root, `${agentId}-version.cjs`);
            await writeFile(
                scriptPath,
                [
                    "const fs = require('node:fs');",
                    `fs.appendFileSync(process.env.PROBE_LOG, 'read:' + process.env.PROBE_CALLER + ':${agentId}\\n');`,
                    `console.log(process.env.PROBE_VERSION_PREFIX + '.${minor}');`,
                ].join('\n'),
                'utf8',
            );
            // POSIX override checks require X_OK when an agent does not set acceptsJavaScriptFileOverride (codex, gemini).
            await chmod(scriptPath, 0o755);
            return scriptPath;
        };

        const [claudePath, codexPath, geminiPath] = await Promise.all(
            MULTI_AGENT_SPECS.map((spec) => writeVersionScript(spec.agentId, spec.minor)),
        );

        const baseEnv: NodeJS.ProcessEnv = {
            PATH: emptyPath,
            HAPPIER_HOME_DIR: homeDir,
            HAPPIER_JS_RUNTIME_PATH: process.execPath,
            HAPPIER_CLAUDE_PATH: claudePath,
            HAPPIER_CODEX_PATH: codexPath,
            HAPPIER_GEMINI_PATH: geminiPath,
        };

        // One shared readiness service across overlapping Plugin + Action invocations
        // (matching resolveExecutablePluginRuntimeRegistry's single shared instance).
        const sharedReadiness = createPluginAgentCliReadinessService({ processEnv: baseEnv });

        const pluginReadiness = createAuthorizedMultiAgentReadiness({
            caller: 'plugin',
            env: baseEnv,
            environment: {
                PROBE_CALLER: 'plugin',
                PROBE_LOG: orderingLogFile,
                PROBE_VERSION_PREFIX: '2.1',
            },
            readiness: sharedReadiness,
            orderingLogFile,
        });
        const actionAllowedReadiness = createAuthorizedMultiAgentReadiness({
            caller: 'action-allowed',
            env: baseEnv,
            environment: {
                PROBE_CALLER: 'action-allowed',
                PROBE_LOG: orderingLogFile,
                PROBE_VERSION_PREFIX: '3.2',
            },
            readiness: sharedReadiness,
            orderingLogFile,
        });
        const actionDeniedReadiness = createAuthorizedMultiAgentReadiness({
            caller: 'action-denied',
            env: baseEnv,
            environment: {
                PROBE_CALLER: 'action-denied',
                PROBE_LOG: orderingLogFile,
                PROBE_VERSION_PREFIX: '9.9',
            },
            readiness: sharedReadiness,
            orderingLogFile,
            denyLaunch: true,
        });

        const request = {
            candidates: ['claude', 'codex', 'gemini'],
            requirement: 'any',
            includeVersion: true,
        } as const;

        const [pluginOutcome, actionAllowedOutcome, actionDeniedOutcome] = await Promise.allSettled([
            pluginReadiness.checkReadiness(request),
            actionAllowedReadiness.checkReadiness(request),
            actionDeniedReadiness.checkReadiness(request),
        ]);

        // Authorized overlapping callers receive their own exact versions without cross-call leakage.
        expect(pluginOutcome).toEqual({
            status: 'fulfilled',
            value: {
                launchable: [
                    { agentId: 'claude', version: '2.1.1' },
                    { agentId: 'codex', version: '2.1.2' },
                    { agentId: 'gemini', version: '2.1.3' },
                ],
            },
        });
        expect(actionAllowedOutcome).toEqual({
            status: 'fulfilled',
            value: {
                launchable: [
                    { agentId: 'claude', version: '3.2.1' },
                    { agentId: 'codex', version: '3.2.2' },
                    { agentId: 'gemini', version: '3.2.3' },
                ],
            },
        });

        // Denied Action call fails closed with plugin_exec_denied.
        expect(actionDeniedOutcome.status).toBe('rejected');
        if (actionDeniedOutcome.status === 'rejected') {
            expect(actionDeniedOutcome.reason).toMatchObject({ code: 'plugin_exec_denied' });
        }

        // Explicit ordering log verification: custody MUST complete before CLI read starts
        // for every agent of every authorized call, and ZERO reads may occur for the denied call.
        const lines = (await readFile(orderingLogFile, 'utf8')).trim().split('\n').filter(Boolean);
        for (const caller of ['plugin', 'action-allowed'] as const) {
            for (const spec of MULTI_AGENT_SPECS) {
                const resolveStart = lines.indexOf(`custody-resolve-start:${caller}:${spec.toolId}`);
                const resolveDone = lines.indexOf(`custody-resolve-done:${caller}:${spec.toolId}`);
                const readIndex = lines.indexOf(`read:${caller}:${spec.agentId}`);
                expect(resolveStart).toBeGreaterThanOrEqual(0);
                expect(resolveDone).toBeGreaterThan(resolveStart);
                expect(readIndex).toBeGreaterThan(resolveDone);
            }
            let completedLaunchCustody = 0;
            let readsSeen = 0;
            for (const line of lines) {
                if (line === `custody-launch-done:${caller}`) completedLaunchCustody += 1;
                if (line.startsWith(`read:${caller}:`)) {
                    readsSeen += 1;
                    expect(completedLaunchCustody).toBeGreaterThanOrEqual(readsSeen);
                }
            }
            expect(readsSeen).toBe(MULTI_AGENT_SPECS.length);
            expect(completedLaunchCustody).toBeGreaterThanOrEqual(MULTI_AGENT_SPECS.length);
        }
        expect(lines.some((line) => line.startsWith('custody-denied:action-denied:'))).toBe(true);
        expect(lines.filter((line) => line.startsWith('read:action-denied:'))).toEqual([]);
    });

    it('reports the version of the retained Session CLI instead of the Machine CLI', async () => {
        const root = await makeTempDir('pdh-agents-session-version-');
        const machinePath = join(root, 'machine-claude.cjs');
        const sessionPath = join(root, 'session-claude.cjs');
        await Promise.all([
            writeFile(machinePath, "if (process.argv.includes('--version')) console.log('2.1.100');"),
            writeFile(sessionPath, "if (process.argv.includes('--version')) console.log('2.1.230');"),
        ]);
        const processEnv = {
            HAPPIER_HOME_DIR: root,
            HAPPIER_JS_RUNTIME_PATH: process.execPath,
            HAPPIER_CLAUDE_PATH: machinePath,
            PATH: root,
        };
        const launch = resolveAgentCliLaunchSpec('claude', { processEnv: { ...processEnv, HAPPIER_CLAUDE_PATH: sessionPath } });
        expect(launch?.resolvedPath).toBe(sessionPath);
        const definition = { toolId: 'claude-cli', displayName: 'Claude Code' };
        const systemTools = createRetainedAgentCliSystemToolService({
            agentId: 'claude',
            binding: { toolId: definition.toolId },
            definition,
            launch,
            delegate: createPluginExecSystemToolResolver({ definitions: [definition], registerGrant() {} }),
        });
        const exec = createStablePluginExecService({
            inheritedEnvironment: processEnv,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            agentCli: createPluginAgentCliReadinessService({ processEnv }),
            systemTools,
            resolveExecutable: async () => { throw new Error('Expected the retained tool grant'); },
            resolvePath: async () => root,
        });

        await expect(exec.agentCli.checkReadiness({
            candidates: ['claude'], requirement: 'all', includeVersion: true,
        })).resolves.toEqual({ launchable: [{ agentId: 'claude', version: '2.1.230' }] });
    });

    it('preserves fail-fast version-unavailable refusal and pre-aborted cancellation', async () => {
        const root = await makeTempDir('pdh-agents-failfast-');
        const binDir = join(root, 'bin');
        await mkdir(binDir, { recursive: true });
        const claudePath = join(binDir, 'claude');
        await writeFile(claudePath, '#!/bin/sh\nprintf ready\n', 'utf8');
        await chmod(claudePath, 0o755);

        const service = createPluginAgentCliReadinessService({
            processEnv: {
                PATH: binDir,
                HAPPIER_HOME_DIR: join(root, 'home'),
                HAPPIER_CLAUDE_PATH: claudePath,
            },
        });

        await expect(
            service.checkReadiness({ candidates: ['claude'], requirement: 'any', includeVersion: true }),
        ).rejects.toMatchObject({ code: 'plugin_exec_agent_cli_version_unavailable' });

        await expect(
            service.checkReadiness({
                candidates: ['claude'],
                requirement: 'any',
                includeVersion: true,
                signal: AbortSignal.abort(),
            }),
        ).rejects.toMatchObject({ name: 'AbortError' });
    });
});
