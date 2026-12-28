import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { readPluginManifest } from '@/plugins/manifest/read';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import {
    readCurrentCommittedPluginGenerations,
    readValidatedAgentSessionRunnerFactories,
} from '@/plugins/store/registry/generationStore';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createCurrentSessionPresentationHost } from '@/session/presentation/currentSessionPresentationService';
import { MessageBuffer } from '@/ui/ink/messageBuffer';

import { loadRetainedAgentRuntimeLeaf } from './runner/loadRetainedAgentRuntimeLeaf';
import { resolveExecutablePluginRuntimeRegistry } from './resolveExecutablePluginRuntimeRegistry';

const AGENT_ID = 'runner-agent';
const pluginSdkEntryUrl = new URL(
    '../../../../../packages/plugin-sdk/dist/index.js',
    import.meta.url,
).href;

type PublicRunnerFixtureState = {
    activationCalls: number;
    factoryCalls: number;
    sessionOpenCalls: number;
    sessionDisposeCalls: number;
    sendCalls: number;
    cancelCalls: number;
};

function readPublicRunnerFixtureState(counterKey: string): PublicRunnerFixtureState {
    const state = (
        globalThis as typeof globalThis &
            Record<string, PublicRunnerFixtureState | undefined>
    )[counterKey];
    if (!state) {
        throw new Error(`Missing public runner fixture state '${counterKey}'`);
    }
    return state;
}

function createRuntimePlacementSessionClient(sessionId: string) {
    let metadata: Record<string, unknown> = {
        path: '/tmp/public-external-runner',
        host: 'test',
        homeDir: '/tmp',
        happyHomeDir: '/tmp/.happier',
        happyLibDir: '/tmp/.happier/lib',
        happyToolsDir: '/tmp/.happier/tools',
    };
    return {
        sessionId,
        rpcHandlerManager: { registerHandler: () => {} },
        updateAgentState: async () => {},
        updateMetadata: async (
            updater: (state: Record<string, unknown>) => Record<string, unknown>,
        ) => {
            metadata = updater(metadata);
        },
        getMetadataSnapshot: () => metadata,
        getAgentStateSnapshot: () => ({}),
        readSessionTurnsProjection: async () => null,
        on: () => {},
        off: () => {},
    };
}

async function createDevelopmentRunnerFixture(input: Readonly<{
    pluginId: string;
    locatorModule: string;
    locatorExport: string;
    factoryExport?: string;
}>): Promise<Readonly<{
    happyHomeDir: string;
    pluginRoot: string;
    counterKey: string;
}>> {
    const factoryExport = input.factoryExport ?? 'runnerFactory';
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-runner-resolver-home-'));
    const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-runner-resolver-plugin-'));
    const counterKey = `__happier_public_runner_${input.pluginId.replace(/[^a-z0-9]/giu, '_')}`;
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await mkdir(join(pluginRoot, 'dist'), { recursive: true });
    await mkdir(join(pluginRoot, 'src', 'runner'), { recursive: true });
    // Immutable generations accept only regular files. This tiny test package
    // makes the external fixture resolve the real public SDK entry without
    // injecting a host API or recreating definePlugin locally.
    const publicSdkRoot = join(pluginRoot, 'node_modules', '@happier-dev', 'plugin-sdk');
    await mkdir(publicSdkRoot, { recursive: true });
    await writeFile(
        join(publicSdkRoot, 'package.json'),
        JSON.stringify({
            name: '@happier-dev/plugin-sdk',
            type: 'module',
            exports: './index.mjs',
        }),
        'utf8',
    );
    await writeFile(
        join(publicSdkRoot, 'index.mjs'),
        `export { definePlugin } from ${JSON.stringify(pluginSdkEntryUrl)};\n`,
        'utf8',
    );
    await writeFile(
        join(pluginRoot, '.happier-plugin', 'plugin.json'),
        JSON.stringify({
            schemaVersion: 2,
            id: input.pluginId,
            version: '1.0.0',
            displayName: 'Runner resolver fixture',
            engines: { happier: '^0.3.0' },
            runtime: { apiVersion: 1 },
            entrypoints: {
                daemon: './dist/daemon.mjs',
                development: './src/dev-daemon.mjs',
            },
            activation: { events: [{ kind: 'startup' }] },
            hostAccess: { required: [], optional: [] },
            contributes: {
                agents: [{
                    id: AGENT_ID,
                    title: 'Runner Agent',
                    runtime: { kind: 'custom' },
                    primary: 'sessions',
                    capabilities: {
                        sessions: {
                            open: ['create'],
                            delivery: ['newTurn'],
                            cancel: true,
                        },
                    },
                }],
            },
        }),
        'utf8',
    );
    await writeFile(
        join(pluginRoot, 'dist', 'daemon.mjs'),
        'throw new Error("production entry must not load for devWatch");\n',
        'utf8',
    );
    await writeFile(
        join(pluginRoot, 'src', 'runner', 'index.mjs'),
        [
            `export const runnerState = globalThis[${JSON.stringify(counterKey)}] ??= {`,
            '  activationCalls: 0,',
            '  factoryCalls: 0,',
            '  sessionOpenCalls: 0,',
            '  sessionDisposeCalls: 0,',
            '  sendCalls: 0,',
            '  cancelCalls: 0',
            '};',
            `export function ${factoryExport}() {`,
            '  runnerState.factoryCalls += 1;',
            '  let sequence = 0;',
            '  const listeners = new Set();',
            '  let activeTurnId = null;',
            '  let sessionId = null;',
            '  const emit = (event) => {',
            '    const published = { ...event, sessionId, sequence: ++sequence, emittedAtMs: Date.now() };',
            '    for (const listener of listeners) listener(published);',
            '  };',
            '  return {',
            '    sessions: {',
            '      open(request, context) {',
            '        runnerState.sessionOpenCalls += 1;',
            '        sessionId = request.sessionId;',
            '        return {',
            '          async send(input) {',
            '            runnerState.sendCalls += 1;',
            '            activeTurnId = input.delivery.turnId;',
            '            emit({ kind: "input-accepted", inputIds: input.inputIds, delivery: input.delivery });',
            '            emit({ kind: "turn-start", turnId: activeTurnId, startedBy: "host" });',
            '            emit({ kind: "message-delta", turnId: activeTurnId, channel: "reasoning", text: "Loaded external reasoning." });',
            '            emit({ kind: "tool-call", turnId: activeTurnId, toolCallId: `${activeTurnId}:tool`, toolName: "external-check", input: { prompt: input.input.text } });',
            '            if (!input.input.text.includes("cancel")) {',
            '              const outcome = await context.services.interactions.confirm({',
            '                kind: "confirmation", title: "Run loaded check?", message: input.input.text,',
            '              });',
            '              emit({ kind: "tool-result", turnId: activeTurnId, toolCallId: `${activeTurnId}:tool`, output: { status: outcome.status } });',
            '              emit({ kind: "message-delta", turnId: activeTurnId, channel: "assistant", text: "Loaded external answer." });',
            '              emit({ kind: "turn-complete", turnId: activeTurnId });',
            '              activeTurnId = null;',
            '            }',
            '            return { status: "admitted" };',
            '          },',
            '          async cancel(input) {',
            '            runnerState.cancelCalls += 1;',
            '            if (activeTurnId !== input.turnId) return { status: "notRunning" };',
            '            const turnId = activeTurnId;',
            '            activeTurnId = null;',
            '            emit({ kind: "turn-cancelled", turnId, cause: input.reason });',
            '            return { status: "requested", turnId };',
            '          },',
            '          watch(listener) {',
            '            listeners.add(listener);',
            '            return { dispose() { listeners.delete(listener); } };',
            '          },',
            '          async dispose() { runnerState.sessionDisposeCalls += 1; listeners.clear(); }',
            '        };',
            '      }',
            '    }',
            '  };',
            '}',
            '',
        ].join('\n'),
        'utf8',
    );
    await writeFile(
        join(pluginRoot, 'src', 'dev-daemon.mjs'),
        [
            "import { definePlugin } from '@happier-dev/plugin-sdk';",
            `import { ${factoryExport}, runnerState } from './runner/index.mjs';`,
            'runnerState.activationCalls += 1;',
            'export const { manifest, activate } = definePlugin({',
            `  id: ${JSON.stringify(input.pluginId)},`,
            "  version: '1.0.0',",
            "  entrypoints: { daemon: './dist/daemon.mjs' },",
            '  agents: {',
            `    ${JSON.stringify(AGENT_ID)}: {`,
            '      declaration: {',
            "        title: 'Runner Agent',",
            "        runtime: { kind: 'custom' },",
            "        primary: 'sessions',",
            '        capabilities: {',
            '          sessions: {',
            "            open: ['create'],",
            "            delivery: ['newTurn'],",
            '            cancel: true',
            '          }',
            '        }',
            '      },',
            `      factory: ${factoryExport},`,
            '      sessionRunnerFactory: {',
            `        module: ${JSON.stringify(input.locatorModule)},`,
            `        export: ${JSON.stringify(input.locatorExport)},`,
            '        runtimeApiVersion: 1',
            '      }',
            '    }',
            '  }',
            '});',
            '',
        ].join('\n'),
        'utf8',
    );
    await seedCurrentLocalPathPluginFixture({
        happyHomeDir,
        pluginRoot,
        pluginId: input.pluginId,
        manifestVersion: '1.0.0',
        devWatch: true,
    });
    return Object.freeze({ happyHomeDir, pluginRoot, counterKey });
}

async function removeFixture(fixture: Readonly<{
    happyHomeDir: string;
    pluginRoot: string;
    counterKey: string;
}>): Promise<void> {
    await rm(fixture.happyHomeDir, { recursive: true, force: true });
    await rm(fixture.pluginRoot, { recursive: true, force: true });
    delete (
        globalThis as typeof globalThis &
            Record<string, PublicRunnerFixtureState | undefined>
    )[fixture.counterKey];
}

describe('production registry session runner factory resolution', () => {
    it('keeps strict factory identity for a devWatch .mjs entry and an extensionless directory-index .mjs leaf', async () => {
        const fixture = await createDevelopmentRunnerFixture({
            pluginId: 'acme.runner-resolver.success',
            locatorModule: './runner',
            locatorExport: 'runnerFactory',
        });
        const registry = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir: fixture.happyHomeDir,
            pluginIds: ['acme.runner-resolver.success'],
        });
        try {
            expect(registry.targetActivationFacts).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    pluginId: 'acme.runner-resolver.success',
                    status: 'active',
                    diagnostics: [],
                }),
            ]));
            const binding = registry.agentRuntimesByAgentId
                .get(`acme.runner-resolver.success/${AGENT_ID}`)
                ?.sessionRunnerFactoryBinding;
            if (!binding || 'kind' in binding) {
                throw new Error('Expected an attested plugin factory binding');
            }
            expect(binding).toMatchObject({
                locator: {
                    module: './runner',
                    export: 'runnerFactory',
                    runtimeApiVersion: 1,
                },
                normalizedModulePath: 'src/runner/index.mjs',
                loadMode: 'immutable-js',
            });
        } finally {
            await registry.dispose();
            await removeFixture(fixture);
        }
    });

    it('refuses managed activation before publishing a stale Session runner export', async () => {
        const pluginId = 'acme.runner-resolver.stale-export';
        const fixture = await createDevelopmentRunnerFixture({
            pluginId,
            locatorModule: './runner',
            locatorExport: 'runnerFactory',
            factoryExport: 'renamedRunnerFactory',
        });
        const paths = resolvePluginStorePaths({ happyHomeDir: fixture.happyHomeDir });
        const generations = await readCurrentCommittedPluginGenerations(paths, {
            isolateInvalidInstalledGenerations: false,
        });
        const admitted = generations?.generations.get(pluginId);
        if (!admitted) throw new Error('Expected the installed immutable external generation');
        const registry = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir: fixture.happyHomeDir,
            pluginIds: [pluginId],
        });
        try {
            expect(registry.targetActivationFacts).toContainEqual(expect.objectContaining({
                pluginId,
                status: 'unavailable',
                diagnostics: [expect.objectContaining({
                    code: 'plugin_activation_failed',
                    message: expect.stringContaining('runnerFactory'),
                    details: { cause: expect.objectContaining({
                        phase: 'activate',
                        code: 'PLUGIN_ACTIVATION_EXPORT_MISSING',
                    }) },
                })],
            }));
            expect(registry.agentRuntimesByAgentId.has(`${pluginId}/${AGENT_ID}`)).toBe(false);
            await expect(readValidatedAgentSessionRunnerFactories({
                paths,
                record: admitted.record,
            })).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {
            await registry.dispose();
            await removeFixture(fixture);
        }
    });

    it('opens and disposes a public external Session Agent through its attested runner leaf without a daemon runtime lease', async () => {
        const pluginId = 'acme.public-runner-session';
        const fixture = await createDevelopmentRunnerFixture({
            pluginId,
            locatorModule: './runner',
            locatorExport: 'renamedRunnerFactory',
            factoryExport: 'renamedRunnerFactory',
        });
        const activationSource = await readFile(
            join(fixture.pluginRoot, 'src', 'dev-daemon.mjs'),
            'utf8',
        );
        expect(activationSource).toContain("from '@happier-dev/plugin-sdk'");
        expect(activationSource).toContain('definePlugin({');
        expect(activationSource).not.toContain('api.agents.register');
        const sessionId = 'session-public-runner';
        const paths = resolvePluginStorePaths({
            happyHomeDir: fixture.happyHomeDir,
        });
        const generationAuthority = await readCurrentCommittedPluginGenerations(
            paths,
            {
                isolateInvalidInstalledGenerations: false,
            },
        );
        const admitted = generationAuthority?.generations.get(pluginId);
        if (!generationAuthority || !admitted) {
            throw new Error('Expected the installed immutable external generation');
        }
        const manifestPath = join(
            admitted.rootPath,
            ...admitted.record.manifestRelativePath.split('/'),
        );
        const immutableManifest = await readPluginManifest({ sourceProvenance: 'registryCustodied',
            manifestPath,
            manifestAuthority: 'external',
            enforceEngineCompatibility: true,
        });
        if (!immutableManifest.ok) {
            throw new Error(immutableManifest.diagnostics.map(
                (diagnostic) => diagnostic.message,
            ).join('\n'));
        }
        const agentDefinition = immutableManifest.manifest.contributes.agents
            .find((candidate) => candidate.id === AGENT_ID);
        if (!agentDefinition) {
            throw new Error('Expected the public external Agent declaration');
        }
        const sourceSpec = {
            kind: 'path' as const,
            locator: fixture.pluginRoot,
            trustPolicy: 'local_trusted' as const,
            installPolicy: 'link' as const,
            resolvedVersion: '1.0.0',
            devWatch: true,
        };
        const agent = projectManifestAgentContribution({
            definition: agentDefinition,
            provenance: 'external',
            source: { kind: 'path' },
            pluginId,
            sourceSpec,
            hostAccess: immutableManifest.manifest.hostAccess,
            manifestPath,
            daemonEntryPath: join(admitted.rootPath, 'dist', 'daemon.mjs'),
            devDaemonEntryPath: join(
                admitted.rootPath,
                'src',
                'dev-daemon.mjs',
            ),
        });
        const contributes = createResolvedContributionRegistry({
            agents: [agent],
            activationTargets: [{
                provenance: 'external',
                source: { kind: 'path' },
                pluginId,
                manifestPath,
                daemonEntryPath: join(
                    admitted.rootPath,
                    'dist',
                    'daemon.mjs',
                ),
                devDaemonEntryPath: join(
                    admitted.rootPath,
                    'src',
                    'dev-daemon.mjs',
                ),
                sourceSpec,
                activationEvents: ['startup'],
                manifest: immutableManifest.manifest,
            }],
        });
        const registry = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir: fixture.happyHomeDir,
            contributes,
            generation: 1,
            generationAuthority,
        });
        try {
            const state = readPublicRunnerFixtureState(fixture.counterKey);
            expect(state).toMatchObject({
                activationCalls: 1,
                factoryCalls: 0,
                sessionOpenCalls: 0,
            });
            const registeredAgent = registry.contributes.agentDefinitionsById
                .get(`${pluginId}/${AGENT_ID}`);
            if (!registeredAgent) {
                throw new Error('Expected the public external Agent contribution');
            }
            const binding = registry.agentRuntimesByAgentId
                .get(`${pluginId}/${AGENT_ID}`)
                ?.sessionRunnerFactoryBinding;
            if (!binding || 'kind' in binding) {
                throw new Error('Expected an attested plugin factory binding');
            }
            const activationTarget = contributes.activationTargets.find(
                (target) => target.pluginId === pluginId,
            );
            expect(activationTarget).toMatchObject({
                pluginId,
                source: { kind: 'path' },
                manifest: {
                    id: pluginId,
                    version: '1.0.0',
                },
            });
            expect(activationTarget?.manifest.contributes.agents.some(
                (candidate) => candidate.id === AGENT_ID,
            )).toBe(true);
            expect(registeredAgent).toMatchObject({
                pluginId,
                identity: {
                    pluginId,
                    localId: AGENT_ID,
                },
                definition: {
                    kindVersion: 1,
                    id: `${pluginId}/${AGENT_ID}`,
                    ownedBackendIds: [],
                },
            });
            expect(registry.targetActivationFacts).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    pluginId,
                    status: 'active',
                }),
            ]));
            expect(binding).toMatchObject({
                pluginId,
                pluginVersion: immutableManifest.manifest.version,
                localAgentId: AGENT_ID,
                sourceCustody: {
                    kind: 'managed',
                    immutableGenerationId: admitted.immutableGenerationId,
                    installSource: 'localPath',
                },
            });
            expect(binding).not.toHaveProperty('manifestDigest');
            let retainedLeafPromise:
                ReturnType<typeof loadRetainedAgentRuntimeLeaf> | null = null;
            const runnerCreateRuntime = vi.fn(async ({ signal }: Readonly<{
                signal: AbortSignal;
            }>) => {
                retainedLeafPromise ??= loadRetainedAgentRuntimeLeaf({
                    paths,
                    binding,
                });
                const leaf = await retainedLeafPromise;
                return await leaf.factory({
                    plugin: { id: pluginId, version: '1.0.0' },
                    agent: { id: AGENT_ID },
                    signal,
                });
            });
            const loadedConfirm = vi.fn(async () => ({
                requestId: 'loaded-confirmation',
                kind: 'confirmation' as const,
                status: 'approved' as const,
            }));
            const unavailablePluginServices = createUnavailablePluginServices();
            const occurrenceId = registry.readPluginOccurrenceId?.(pluginId);
            if (!occurrenceId) throw new Error('Expected current plugin occurrence');
            const engineRegistry = await resolveCliEngineRegistry({
                contributes: registry.contributes,
                runtimeRegistry: registry,
                requireRunnerAgentSessionRuntimeSource: true,
                runnerAgentSessionRuntimeSource: {
                    agentContribution: registeredAgent,
                    identity: {
                        pluginId,
                        pluginVersion: '1.0.0',
                        agentId: `${pluginId}/${AGENT_ID}`,
                        backendId: `${pluginId}/${AGENT_ID}`,
                        occurrenceId,
                        sourceCustody: binding.sourceCustody,
                        isCurrent: () => true,
                    },
                    createRuntime: runnerCreateRuntime,
                    createInvocationServices: () => Object.freeze({
                        ...unavailablePluginServices,
                        interactions: Object.freeze({ confirm: loadedConfirm }),
                    }) as never,
                    authorizeNewTurn: async () => ({
                        status: 'admitted' as const,
                    }),
                },
            });

            const resolution = await engineRegistry.resolveForBackendId(`${pluginId}/${AGENT_ID}`);
            expect(resolution?.agent).toBe(registeredAgent);
            expect(runnerCreateRuntime).not.toHaveBeenCalled();
            expect(state.factoryCalls).toBe(0);

            const plan = await resolution?.engineAdapter.runtimeCore
                .createSessionRuntime({
                    credentials: {
                        token: 'test-token',
                        encryption: {
                            type: 'legacy',
                            secret: new Uint8Array(32).fill(1),
                        },
                    },
                    directory: '/tmp/public-external-runner',
                    backendTarget: {
                        kind: 'backend',
                        backendId: `${pluginId}/${AGENT_ID}`,
                    },
                } as never) as Readonly<{
                    config: Readonly<{
                        createSessionRuntime(input: unknown): Promise<unknown>;
                    }>;
                }> | undefined;
            if (!plan?.config.createSessionRuntime) {
                throw new Error('Expected a runner-owned Session runtime plan');
            }
            expect(state.factoryCalls).toBe(0);

            const session = createRuntimePlacementSessionClient(sessionId);
            const created = await plan.config.createSessionRuntime({
                directory: '/tmp/public-external-runner',
                metadata: {},
                machineId: 'machine-public-runner',
                agentTargetKey: `plugin:${pluginId}:${AGENT_ID}`,
                session,
                currentSessionPresentation: createCurrentSessionPresentationHost({
                    session,
                    signal: new AbortController().signal,
                } as never).bindCurrentSession,
                transcriptSession: {},
                messageBuffer: new MessageBuffer(),
                mcpServers: {},
                permissionHandler: {
                    cancelByPlugin: vi.fn(async () => undefined),
                    cancelByPluginTurn: vi.fn(async () => undefined),
                },
                getPermissionMode: () => 'default',
                memoryRecallGuidanceEnabled: false,
                runnerProcessIdentity: null,
                startupModelSelection: null,
            } as never) as Readonly<{
                operations: Readonly<{
                    sendTurnPrompt(
                        prompt: string,
                        input: Readonly<{
                            turnId: string;
                            localId: string;
                            userMessageSeq: number;
                        }>,
                    ): Promise<void>;
                    waitForTurnCompletion(options?: Readonly<{
                        timeoutMs?: number | null;
                    }>): Promise<void>;
                    cancelTurn(): Promise<void>;
                    subscribeRuntimeEvents(
                        listener: (event: Readonly<{ kind?: string; channel?: string }>) => void,
                    ): (() => void) | void;
                    resetOrDisposeRuntime(): Promise<void>;
                }>;
            }>;

            expect(runnerCreateRuntime).toHaveBeenCalledOnce();
            expect(state).toMatchObject({
                activationCalls: 1,
                factoryCalls: 1,
                sessionOpenCalls: 1,
                sessionDisposeCalls: 0,
                sendCalls: 0,
                cancelCalls: 0,
            });

            const observedEvents: Readonly<{ kind?: string; channel?: string }>[] = [];
            const unsubscribe = created.operations.subscribeRuntimeEvents((event) => {
                observedEvents.push(event);
            });
            await created.operations.sendTurnPrompt('complete through the loaded leaf', {
                turnId: 'turn-loaded-success',
                localId: 'input-loaded-success',
                userMessageSeq: 1,
            });
            // Terminal event publication settles after the host's terminal
            // lifecycle work; `waitForTurnCompletion` is the canonical
            // completion barrier before asserting the terminal sequence.
            await created.operations.waitForTurnCompletion({ timeoutMs: 10_000 });
            expect(observedEvents.map((event) => event.kind)).toEqual([
                'input-accepted',
                'turn-start',
                'message-delta',
                'tool-call',
                'tool-result',
                'message-delta',
                'turn-complete',
            ]);
            expect(observedEvents.filter((event) => event.kind === 'message-delta')
                .map((event) => event.channel)).toEqual(['reasoning', 'assistant']);
            expect(loadedConfirm).toHaveBeenCalledOnce();

            observedEvents.length = 0;
            await created.operations.sendTurnPrompt('cancel through the loaded leaf', {
                turnId: 'turn-loaded-cancel',
                localId: 'input-loaded-cancel',
                userMessageSeq: 2,
            });
            await created.operations.cancelTurn();
            await created.operations.waitForTurnCompletion({ timeoutMs: 10_000 });
            expect(observedEvents.map((event) => event.kind)).toEqual([
                'input-accepted',
                'turn-start',
                'message-delta',
                'tool-call',
                'turn-cancelled',
            ]);
            expect(state).toMatchObject({ sendCalls: 2, cancelCalls: 1 });
            unsubscribe?.();

            await created.operations.resetOrDisposeRuntime();
            expect(state.sessionDisposeCalls).toBe(1);
        } finally {
            await registry.dispose();
            await removeFixture(fixture);
        }
    });

    it('rejects the activation entry as its own runner leaf', async () => {
        const fixture = await createDevelopmentRunnerFixture({
            pluginId: 'acme.runner-resolver.entry-leaf',
            locatorModule: './dev-daemon.mjs',
            locatorExport: 'activate',
        });
        const registry = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir: fixture.happyHomeDir,
            pluginIds: ['acme.runner-resolver.entry-leaf'],
        });
        try {
            expect(registry.targetActivationFacts).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    pluginId: 'acme.runner-resolver.entry-leaf',
                    status: 'unavailable',
                    diagnostics: [expect.objectContaining({
                        code: 'plugin_activation_failed',
                        message: expect.stringMatching(/leaf distinct from the plugin activation entry/iu),
                    })],
                }),
            ]));
            expect(registry.agentRuntimesByAgentId.has(`acme.runner-resolver.entry-leaf/${AGENT_ID}`)).toBe(false);
        } finally {
            await registry.dispose();
            await removeFixture(fixture);
        }
    });
});
