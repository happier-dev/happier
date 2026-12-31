import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createActionExecutor } from '@happier-dev/protocol';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createHostContributedActionInvoker } from './actions/hostContributedActionInvoker';
import type { InvokeContributedAction } from './services/actions';
import { arePluginMachineMaterializationRefsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { unexpectedProjectNativeAdapterResolution } from "@/plugins/testkit/unexpectedProjectNativeAdapterResolution";
import { unexpectedCaptureSourceResolution } from "@/plugins/testkit/unexpectedCaptureSourceResolution";
import {
    type PluginMachineMaterializationRefV1,
    type RehydratedPluginContributionPointOperationV1,
} from '@happier-dev/protocol';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { ActionHandler } from '@happier-dev/plugin-sdk/actions';
import {
    defineProtocolArray,
    defineProtocolJsonValue,
    defineProtocolString,
    defineProtocolLiteral,
    defineProtocolObject,
} from '@happier-dev/plugin-sdk/protocol';
import { describe, expect, it, vi } from 'vitest';

import { readCanonicalPluginManifest } from '@/plugins/manifest/normalize';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { buildPluginContributionRegistry } from '@/plugins/projection/registry/normalize/package';
import type {
    ResolvedActionContribution,
    ResolvedContributionRegistry,
} from '@/plugins/projection/registry/types';
import type { PluginTargetActivationFact } from '@/plugins/runtime/lifecycle/activation/facts';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';

import { executeContributedAction } from './actions/executeContributedAction';
import { buildTargetActionInvocationRegistry } from './buildTargetActionRegistry';
import { createAdmittedTargetedOperationExecutionHandle } from './services/actions';
import { createProductionPluginInvocationServiceOwners } from './services/production';
import { createUnavailablePluginServices } from './services/unavailable';

function permissiveTargetProtocol(role: string) {
    return Object.freeze({
        role,
        input: Object.freeze({ kind: 'contributorDefined' as const }),
        resultSchema: defineProtocolJsonValue(),
    });
}

type TargetRegistration = Parameters<
    typeof buildTargetActionInvocationRegistry
>[0]['targetRegistrations'][number];

type TargetActionHandler = ActionHandler;

type DemandActivationRequest = Parameters<
    ResolvedExecutablePluginRuntimeRegistry['activateContributionsOnDemand']
>[0][number];

function actionManifest(
    pluginId: string,
    localId: string,
    surfaces: readonly ('cli' | 'plugin')[],
    sessionReadSet = false,
) {
    const manifest = readCanonicalPluginManifest(createPluginManifestV2Fixture({
        id: pluginId,
        version: '1.0.0',
        hostAccess: { required: [], optional: [] },
        contributes: {
            actions: [{
                id: localId,
                title: `${pluginId} ${localId}`,
                description: 'Currentness fixture action',
                scopes: ['global'],
                surfaces,
                execution: { target: 'daemon' },
                placementBindings: ['commandPalette'],
                dangerLevel: 'safe',
                ...(sessionReadSet ? {
                    readOnly: true,
                    sessionTarget: { field: 'sessionIds.*', cardinality: 'many' },
                    inputSchema: defineProtocolObject({
                        sessionIds: defineProtocolArray(defineProtocolString()),
                    }, { policy: 'closed' }).jsonSchema,
                } : {}),
            }],
        },
    }));
    if (!manifest) throw new Error(`Invalid Action fixture for '${pluginId}'`);
    return manifest;
}

function resolvedAction(params: Readonly<{
    pluginId: string;
    localId: string;
    surfaces: readonly ('cli' | 'plugin')[];
    manifest?: ReturnType<typeof actionManifest>;
}>): ResolvedActionContribution {
    const target = activationTarget({ pluginId: params.pluginId,
        manifest: params.manifest ?? actionManifest(params.pluginId, params.localId, params.surfaces) });
    const loadedPlugin = {
        pluginId: target.pluginId,
        pluginRootPath: target.sourceSpec.locator,
        manifestPath: target.manifestPath,
        daemonEntryPath: target.daemonEntryPath,
        devDaemonEntryPath: null,
        sourceSpec: target.sourceSpec,
        manifest: target.manifest,
    } satisfies LoadedPlugin;
    const action = buildPluginContributionRegistry({ loadedPlugins: [loadedPlugin] }).actions[0];
    if (!action) throw new Error(`Expected admitted Action fixture for '${params.pluginId}'`);
    return {
        provenance: 'external',
        source: { kind: 'path' },
        ...action,
    };
}

function activationTarget(params: Readonly<{
    pluginId: string;
    manifest: ReturnType<typeof actionManifest>;
}>) {
    return {
        provenance: 'external' as const,
        source: { kind: 'path' as const },
        pluginId: params.pluginId,
        manifestPath: `/fixtures/${params.pluginId}/plugin.json`,
        daemonEntryPath: `/fixtures/${params.pluginId}/daemon.mjs`,
        sourceSpec: {
            kind: 'path' as const,
            locator: `/fixtures/${params.pluginId}`,
            trustPolicy: 'local_trusted' as const,
            installPolicy: 'link' as const,
        },
        manifest: params.manifest,
    };
}

function registry(params: Readonly<{
    actions: readonly ResolvedActionContribution[];
    activationTargets: readonly ReturnType<typeof activationTarget>[];
}>): ResolvedContributionRegistry {
    return createResolvedContributionRegistry({
        actions: params.actions,
        resources: [],
        activationTargets: params.activationTargets,
    });
}

async function executableRegistry(params: Readonly<{
    contributes: ResolvedContributionRegistry;
    targetActionInvocations: ReturnType<typeof buildTargetActionInvocationRegistry>;
    resolveCurrentPluginMaterializationRef: (pluginId: string) => PluginMachineMaterializationRefV1 | null;
    readPluginOccurrenceId?: (pluginId: string) => PluginRuntimeOccurrenceId | null;
    activateContributionsOnDemand: ResolvedExecutablePluginRuntimeRegistry['activateContributionsOnDemand'];
}>): Promise<ResolvedExecutablePluginRuntimeRegistry> {
    return {
        ...await resolveExecutablePluginRuntimeRegistry({ contributes: params.contributes, pluginIds: [] }),
        contributes: params.contributes,
        targetActionInvocations: params.targetActionInvocations,
        resolveCurrentPluginMaterializationRef: params.resolveCurrentPluginMaterializationRef,
        ...(params.readPluginOccurrenceId === undefined
            ? {}
            : { readPluginOccurrenceId: params.readPluginOccurrenceId }),
        hookHandlersByHookId: new Map(),
        agentRuntimesByAgentId: new Map(),
        scmHostingProvidersById: new Map(),
        pluginDiagnosticsByPluginId: {},
        activatedPluginIds: new Set(),
        activateContributionsOnDemand: params.activateContributionsOnDemand,
        createAgentInvocationServices: async () => createUnavailablePluginServices(),
        resolveCaptureSource: unexpectedCaptureSourceResolution,
        resolveProjectNativeAdapter: unexpectedProjectNativeAdapterResolution,
        resolvePromptAssetBlocks: async () => [],
        retireConsumers: () => {},
        retainPluginActivationComponent: () => null,
        retainPreparedActivationRegistryComponents: () => Object.freeze([]),
        dispose: async () => {},
    };
}

function activationFact(
    pluginId: string,
    localId: string,
    occurrenceId: PluginRuntimeOccurrenceId,
): PluginTargetActivationFact {
    return {
        pluginId,
        pluginVersion: '1.0.0',
        source: 'localPath',
        occurrenceId,
        host: 'daemon',
        platform: 'darwin',
        occurredAtMs: 1,
        status: 'active',
        required: [{ family: 'actions', localId }],
        bound: [{ family: 'actions', localId }],
        diagnostics: [],
    };
}

function materialization(
    pluginId: string,
    materializationId: string,
): PluginMachineMaterializationRefV1 {
    return Object.freeze({
        pluginId,
        machineId: `machine-${pluginId.replace('acme.', '')}`,
        materializationId,
    });
}

function registration(
    pluginId: string,
    localId: string,
    value: TargetActionHandler,
    occurrenceId: PluginRuntimeOccurrenceId,
): TargetRegistration {
    return {
        pluginId,
        occurrenceId,
        registration: {
            family: 'actions',
            localId,
            value,
        },
    };
}

describe('buildTargetActionInvocationRegistry caller currentness', () => {
    it('uses the immediate host-stamped caller through demand activation and lets admitted work finish', async () => {
        const alphaManifest = actionManifest('acme.alpha', 'start', ['cli']);
        const betaManifest = actionManifest('acme.beta', 'continue', ['plugin']);
        const gammaManifest = actionManifest('acme.gamma', 'finish', ['plugin']);
        const alpha = resolvedAction({ pluginId: 'acme.alpha', localId: 'start', surfaces: ['cli'] });
        const beta = resolvedAction({ pluginId: 'acme.beta', localId: 'continue', surfaces: ['plugin'] });
        const gamma = resolvedAction({ pluginId: 'acme.gamma', localId: 'finish', surfaces: ['plugin'] });
        const alphaBefore = materialization('acme.alpha', 'alpha-before');
        const betaCurrent = materialization('acme.beta', 'beta-current');
        const gammaCurrent = materialization('acme.gamma', 'gamma-current');
        const occurrenceIds = new Map<string, PluginRuntimeOccurrenceId>([
            ['acme.alpha', 'immutable-alpha' as PluginRuntimeOccurrenceId],
            ['acme.beta', 'immutable-beta' as PluginRuntimeOccurrenceId],
            ['acme.gamma', 'immutable-gamma' as PluginRuntimeOccurrenceId],
        ]);
        const materializations = new Map<string, PluginMachineMaterializationRefV1>([
            ['acme.alpha', alphaBefore],
            ['acme.beta', betaCurrent],
            ['acme.gamma', gammaCurrent],
        ]);
        const contributes = registry({
            actions: [alpha, beta, gamma],
            activationTargets: [
                activationTarget({ pluginId: 'acme.alpha', manifest: alphaManifest }),
                activationTarget({ pluginId: 'acme.beta', manifest: betaManifest }),
                activationTarget({ pluginId: 'acme.gamma', manifest: gammaManifest }),
            ],
        });
        const targetRegistrations: TargetRegistration[] = [];
        const targetActivationFacts: PluginTargetActivationFact[] = [];
        let betaCaller: unknown;
        let gammaCaller: unknown;
        let beginHeldBeta!: () => void;
        let releaseHeldBeta!: () => void;
        const heldBetaStarted = new Promise<void>((resolve) => {
            beginHeldBeta = resolve;
        });
        const heldBetaRelease = new Promise<void>((resolve) => {
            releaseHeldBeta = resolve;
        });
        const alphaHandler = vi.fn<TargetActionHandler>(async (input, context) => {
            await context.services.actions.execute(
                { pluginId: 'acme.beta', localId: 'continue' },
                input,
            );
            return { started: true };
        });
        const betaHandler = vi.fn<TargetActionHandler>(async (input, context) => {
            betaCaller = context.caller;
            if (input === 'hold') {
                beginHeldBeta();
                await heldBetaRelease;
                return Object.freeze({ held: true }) satisfies JsonValue;
            }
            await context.services.actions.execute(
                { pluginId: 'acme.gamma', localId: 'finish' },
                input,
            );
            return Object.freeze({ continued: true }) satisfies JsonValue;
        });
        const gammaHandler = vi.fn<TargetActionHandler>(async (_input, context) => {
            gammaCaller = context.caller;
            return { finished: true };
        });
        const handlers = new Map<string, TargetActionHandler>([
            ['acme.alpha\u0000start', alphaHandler],
            ['acme.beta\u0000continue', betaHandler],
            ['acme.gamma\u0000finish', gammaHandler],
        ]);
        let runtimeRegistry: ResolvedExecutablePluginRuntimeRegistry | null = null;
        let targetActionInvocations!: ReturnType<typeof buildTargetActionInvocationRegistry>;
        const activateContributionsOnDemand = vi.fn(async (
            requests: readonly DemandActivationRequest[],
        ) => {
            for (const request of requests) {
                const key = `${request.pluginId}\u0000${request.localId}`;
                const handler = handlers.get(key);
                if (!handler) continue;
                if (!targetRegistrations.some((entry) => (
                    entry.pluginId === request.pluginId
                    && entry.registration.family === 'actions'
                    && entry.registration.localId === request.localId
                ))) {
                    targetRegistrations.push(registration(
                        request.pluginId,
                        request.localId,
                        handler,
                        occurrenceIds.get(request.pluginId)!,
                    ));
                    targetActivationFacts.push(activationFact(
                        request.pluginId,
                        request.localId,
                        occurrenceIds.get(request.pluginId)!,
                    ));
                }
            }
            targetActionInvocations.refresh();
            return [];
        });
        const invokeContributedAction: InvokeContributedAction = async (request) => {
                if (!runtimeRegistry) {
                    return {
                        status: 'unavailable' as const,
                        code: 'plugin_action_registry_unavailable',
                        message: 'Plugin action registry is not yet committed',
                        actionHandlerInvocation: 'notStarted' as const,
                    };
                }
                const attempt = await executeContributedAction({
                    runtimeRegistry,
                    actionId: `${request.action.pluginId}/${request.action.localId}`,
                    input: request.input,
                    ...(request.admittedTargetedOperation === undefined
                        ? {}
                        : {
                            admittedTargetedOperation: request.admittedTargetedOperation,
                        }),
                    context: {
                        surface: request.surface,
                        ...(request.originSurface ? { originSurface: request.originSurface } : {}),
                        caller: request.caller,
                        ...(request.sessionId ? { defaultSessionId: request.sessionId } : {}),
                        ...(request.beforeHandlerInvocation ? { beforeHandlerInvocation: request.beforeHandlerInvocation } : {}),
                        signal: request.signal,
                    },
                });
                if (!attempt.matched) {
                    return {
                        status: 'unavailable' as const,
                        code: 'plugin_action_handler_missing',
                        message: 'No declared contributed action matches the exact plugin reference',
                        actionHandlerInvocation: 'notStarted' as const,
                    };
                }
                return attempt.result.ok
                    ? { status: 'executed' as const, value: attempt.result.result }
                    : {
                        status: 'failed' as const,
                        code: attempt.result.errorCode,
                        message: attempt.result.error,
                        ...(attempt.result.actionHandlerInvocation === undefined
                            ? {}
                            : { actionHandlerInvocation: attempt.result.actionHandlerInvocation }),
                    };
            };
        const serviceOwners = createProductionPluginInvocationServiceOwners({
            loggerSink: { write() {} },
            actionExecutor: createActionExecutor({
                ...createUnavailableActionTransportDeps(),
                invokeContributedAction: createHostContributedActionInvoker({
                    invokeContributedAction,
                    revalidatePluginActionCallerMaterialization: async (ref) => {
                        const current = materializations.get(ref.pluginId);
                        return current !== undefined && arePluginMachineMaterializationRefsEqual(current, ref);
                    },
                    revalidatePluginActionCallerOccurrence: async (ref) => occurrenceIds.get(ref.pluginId) === ref.occurrenceId,
                }),
            }),
            resolveCurrentPluginMaterializationRef: (pluginId) => materializations.get(pluginId) ?? null,
            invokeContributedAction,
        });
        targetRegistrations.push(registration(
            'acme.alpha',
            'start',
            alphaHandler,
            occurrenceIds.get('acme.alpha')!,
        ));
        targetActivationFacts.push(activationFact(
            'acme.alpha',
            'start',
            occurrenceIds.get('acme.alpha')!,
        ));
        targetActionInvocations = buildTargetActionInvocationRegistry({ readMachineLocalDatabaseAgentLevel: async () => undefined,
            contributes,
            readCurrentPluginOccurrenceId: (pluginId) => (
                occurrenceIds.get(pluginId) ?? null
            ),
            readCurrentPluginSourceCustody: (pluginId) => {
                return occurrenceIds.has(pluginId)
                    ? {
                        kind: 'managed',
                        immutableGenerationId: `custody-${pluginId}`,
                        installSource: 'archive',
                    }
                    : null;
            },
            targetRegistrations,
            targetActivationFacts,
            resolveAuthorizationFacts: (action) => ({
                generation: {
                    targetGeneration: action.occurrenceId,
                    desiredGeneration: action.occurrenceId,
                    appliedGeneration: action.occurrenceId,
                },
                resourceSelections: [],
                scopedGrants: [],
                operatingSystemAuthorization: [],
            }),
            resolveHostBinding: serviceOwners.resolveHostBinding,
            resolveHostPolicy: serviceOwners.resolveHostPolicy,
            createServices: serviceOwners.createServices,
            resolveCurrentPluginMaterializationRef: (pluginId) => (
                materializations.get(pluginId) ?? null
            ),
        });
        runtimeRegistry = (await executableRegistry({
            contributes,
            targetActionInvocations,
            resolveCurrentPluginMaterializationRef: (pluginId) => (
                materializations.get(pluginId) ?? null
            ),
            readPluginOccurrenceId: (pluginId) => occurrenceIds.get(pluginId) ?? null,
            activateContributionsOnDemand,
        }));
        const committedRuntimeRegistry: ResolvedExecutablePluginRuntimeRegistry = runtimeRegistry;

        await expect(executeContributedAction({
            runtimeRegistry: committedRuntimeRegistry,
            actionId: 'acme.alpha/start',
            input: 'chain',
            context: { surface: 'cli' },
        })).resolves.toEqual({
            matched: true,
            result: { ok: true, result: { started: true } },
        });

        expect(betaCaller).toEqual({
            kind: 'plugin',
            pluginId: 'acme.alpha',
            contribution: { id: 'start', qualifiedId: 'acme.alpha/actions/start' },
            occurrenceId: 'immutable-alpha',
            sourceCustody: {
                kind: 'managed',
                immutableGenerationId: 'custody-acme.alpha',
                installSource: 'archive',
            },
            materialization: alphaBefore,
            originSurface: 'cli',
        });
        expect(gammaCaller).toEqual({
            kind: 'plugin',
            pluginId: 'acme.beta',
            contribution: { id: 'continue', qualifiedId: 'acme.beta/actions/continue' },
            occurrenceId: 'immutable-beta',
            sourceCustody: {
                kind: 'managed',
                immutableGenerationId: 'custody-acme.beta',
                installSource: 'archive',
            },
            materialization: betaCurrent,
            originSurface: 'cli',
        });
        expect(activateContributionsOnDemand).toHaveBeenNthCalledWith(1, [{
            pluginId: 'acme.beta', family: 'actions', localId: 'continue',
        }]);
        expect(activateContributionsOnDemand).toHaveBeenNthCalledWith(2, [{
            pluginId: 'acme.gamma', family: 'actions', localId: 'finish',
        }]);

        const admittedCallerAttempt = executeContributedAction({
            runtimeRegistry: committedRuntimeRegistry,
            actionId: 'acme.alpha/start',
            input: 'hold',
            context: { surface: 'cli' },
        });
        await heldBetaStarted;
        materializations.set('acme.alpha', materialization('acme.alpha', 'alpha-after'));
        releaseHeldBeta();

        // Admission owns caller currentness. Replacing the caller while its
        // finite work is running does not revoke that already admitted work.
        await expect(admittedCallerAttempt).resolves.toEqual({
            matched: true,
            result: { ok: true, result: { started: true } },
        });
        expect(betaCaller).toEqual(expect.objectContaining({
            pluginId: 'acme.alpha',
            materialization: alphaBefore,
        }));
        await serviceOwners.dispose();
    });
});

type AdmittedOperation = ReturnType<
    typeof createAdmittedTargetedOperationExecutionHandle
>;

async function createComposedAdmittedOperationFixture(sessionReadSet?: Readonly<{ resolveSessionReference: NonNullable<
    Parameters<typeof createActionExecutor>[0]['resolveSessionReference']
> }>) {
    const callerManifest = actionManifest('acme.caller', 'request', ['cli']);
    const contributorManifest = actionManifest('acme.contributor', 'publish', ['plugin'], sessionReadSet !== undefined);
    const callerAction = resolvedAction({
        pluginId: 'acme.caller',
        localId: 'request',
        surfaces: ['cli'],
    });
    const contributorAction = resolvedAction({
        pluginId: 'acme.contributor',
        localId: 'publish',
        surfaces: ['plugin'],
        manifest: contributorManifest,
    });
    const currentOccurrenceIds = new Map<string, PluginRuntimeOccurrenceId>([
        ['acme.caller', 'immutable-caller' as PluginRuntimeOccurrenceId],
        ['acme.contributor', 'immutable-contributor-g' as PluginRuntimeOccurrenceId],
    ]);
    const materializations = new Map<string, PluginMachineMaterializationRefV1>([
        ['acme.caller', materialization('acme.caller', 'caller-current')],
        ['acme.contributor', materialization('acme.contributor', 'contributor-current')],
    ]);
    const contributes = registry({
        actions: [callerAction, contributorAction],
        activationTargets: [
            activationTarget({ pluginId: 'acme.caller', manifest: callerManifest }),
            activationTarget({ pluginId: 'acme.contributor', manifest: contributorManifest }),
        ],
    });
    let selectedOperation: AdmittedOperation | null = null;
    const callerHandler = vi.fn<TargetActionHandler>(async (input, context) => {
        if (selectedOperation === null) {
            throw new Error('Admitted operation fixture was not selected');
        }
        return await context.services.actions.executeAdmittedTargetedOperation(
            selectedOperation,
            input,
        );
    });
    const targetRegistrations: TargetRegistration[] = [
        registration(
            'acme.caller',
            'request',
            callerHandler,
            currentOccurrenceIds.get('acme.caller')!,
        ),
    ];
    const targetActivationFacts: PluginTargetActivationFact[] = [
        activationFact(
            'acme.caller',
            'request',
            currentOccurrenceIds.get('acme.caller')!,
        ),
    ];
    let runtimeRegistry: ResolvedExecutablePluginRuntimeRegistry | null = null;
    let targetActionInvocations!: ReturnType<typeof buildTargetActionInvocationRegistry>;
    let onDemandContributorActivation: (() => void) | null = null;
    let beforeContributorHandler: (() => void | Promise<void>) | null = null;

    const activateContributionsOnDemand = vi.fn(async (
        requests: readonly DemandActivationRequest[],
    ) => {
        if (requests.some((request) => (
            request.pluginId === 'acme.contributor'
            && request.family === 'actions'
            && request.localId === 'publish'
        ))) {
            onDemandContributorActivation?.();
        }
        return [];
    });
    const serviceOwners = createProductionPluginInvocationServiceOwners({
        loggerSink: { write() {} },
        actionExecutor: { execute: vi.fn() },
        resolveCurrentPluginMaterializationRef: (pluginId: string) => (
            materializations.get(pluginId) ?? null
        ),
        invokeContributedAction: async (request) => {
            const committedRuntimeRegistry = runtimeRegistry;
            if (!committedRuntimeRegistry) {
                return {
                    status: 'unavailable' as const,
                    code: 'plugin_action_registry_unavailable',
                    message: 'Plugin action registry is not yet committed',
                    actionHandlerInvocation: 'notStarted' as const,
                };
            }
            const attempt = await executeContributedAction({
                runtimeRegistry: committedRuntimeRegistry,
                actionId: `${request.action.pluginId}/${request.action.localId}`,
                input: request.input,
                ...(request.captureExecutionOrigin
                    ? { captureExecutionOrigin: true as const }
                    : {}),
                ...(request.expectedExecutionOrigin === undefined
                    ? {}
                    : { expectedExecutionOrigin: request.expectedExecutionOrigin }),
                ...(request.admittedTargetedOperation === undefined
                    ? {}
                    : {
                        admittedTargetedOperation: request.admittedTargetedOperation,
                    }),
                context: {
                    surface: request.surface,
                    ...(request.originSurface ? { originSurface: request.originSurface } : {}),
                    caller: request.caller,
                    ...(request.sessionId ? { defaultSessionId: request.sessionId } : {}),
                    signal: request.signal,
                },
            });
            if (!attempt.matched) {
                return {
                    status: 'unavailable' as const,
                    code: 'plugin_action_handler_missing',
                    message: 'No declared contributed action matches the exact plugin reference',
                    actionHandlerInvocation: 'notStarted' as const,
                };
            }
            return attempt.result.ok
                ? {
                    status: 'executed' as const,
                    value: attempt.result.result,
                    ...(attempt.result.executionOrigin === undefined
                        ? {}
                        : { executionOrigin: attempt.result.executionOrigin }),
                }
                : {
                    status: 'failed' as const,
                    code: attempt.result.errorCode,
                    message: attempt.result.error,
                    ...(attempt.result.actionHandlerInvocation === undefined
                        ? {}
                        : { actionHandlerInvocation: attempt.result.actionHandlerInvocation }),
                };
        },
    });
    targetActionInvocations = buildTargetActionInvocationRegistry({ readMachineLocalDatabaseAgentLevel: async () => undefined,
        ...(sessionReadSet ? { admitContributedSessionReadSet: createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            resolveSessionReference: sessionReadSet.resolveSessionReference,
        }).admitContributedSessionReadSet } : {}),
        contributes,
        readCurrentPluginOccurrenceId: (pluginId: string) => (
            currentOccurrenceIds.get(pluginId) ?? null
        ),
        readCurrentPluginSourceCustody: (pluginId: string) => {
            return currentOccurrenceIds.has(pluginId)
                ? {
                    kind: 'managed',
                    immutableGenerationId: `custody-${pluginId}`,
                    installSource: 'archive',
                }
                : null;
        },
        targetRegistrations,
        targetActivationFacts,
        resolveAuthorizationFacts: (action) => ({
            generation: {
                targetGeneration: action.occurrenceId,
                desiredGeneration: action.occurrenceId,
                appliedGeneration: action.occurrenceId,
            },
            resourceSelections: [],
            scopedGrants: [],
            operatingSystemAuthorization: [],
        }),
        resolveHostBinding: async (action, context) => {
            if (
                action.pluginId === 'acme.contributor'
                && action.localId === 'publish'
            ) {
                await beforeContributorHandler?.();
            }
            return await serviceOwners.resolveHostBinding(action, context);
        },
        resolveHostPolicy: serviceOwners.resolveHostPolicy,
        createServices: serviceOwners.createServices,
        resolveCurrentPluginMaterializationRef: (pluginId: string) => (
            materializations.get(pluginId) ?? null
        ),
    });
    runtimeRegistry = (await executableRegistry({
        contributes,
        targetActionInvocations,
        resolveCurrentPluginMaterializationRef: (pluginId) => (
            materializations.get(pluginId) ?? null
        ),
        readPluginOccurrenceId: (pluginId) => currentOccurrenceIds.get(pluginId) ?? null,
        activateContributionsOnDemand,
    }));

    const publishContributor = (handler: TargetActionHandler): void => {
        const contributorOccurrenceId = currentOccurrenceIds.get('acme.contributor')!;
        const next = registration(
            'acme.contributor',
            'publish',
            handler,
            contributorOccurrenceId,
        );
        const existingIndex = targetRegistrations.findIndex((entry) => (
            entry.pluginId === 'acme.contributor'
            && entry.registration.family === 'actions'
            && entry.registration.localId === 'publish'
        ));
        if (existingIndex === -1) {
            targetRegistrations.push(next);
            targetActivationFacts.push(activationFact(
                'acme.contributor',
                'publish',
                contributorOccurrenceId,
            ));
        } else {
            targetRegistrations.splice(existingIndex, 1, next);
        }
        targetActionInvocations.refresh();
    };

    return {
        admit(contributorOccurrenceId: string): AdmittedOperation {
            return createAdmittedTargetedOperationExecutionHandle({
                action: { pluginId: 'acme.contributor', localId: 'publish' },
                targetOccurrenceId: 'immutable-caller',
                identity: {
                    target: { pluginId: 'acme.caller' },
                    point: {
                        pointId: 'providers',
                        protocol: { id: 'acme.providers', version: 1 },
                    },
                    contributor: {
                        pluginId: 'acme.contributor',
                        contributionId: 'primary',
                        occurrenceId: contributorOccurrenceId,
                        sourceCustody: { kind: 'managed', immutableGenerationId: 'immutable-contributor', installSource: 'archive' },
                    },
                    role: 'publish',
                },
                targetProtocol: permissiveTargetProtocol('publish'),
            });
        },
        invoke(operation: AdmittedOperation) {
            selectedOperation = operation;
            return executeContributedAction({
                runtimeRegistry: runtimeRegistry!,
                actionId: 'acme.caller/request',
                input: { title: 'Ready' },
                context: { surface: 'cli' },
            });
        },
        dispatchAdmittedTargetedOperation(params: Readonly<{
            contributorOccurrenceId: string;
            targetOccurrenceId: string;
            targetProtocol: RehydratedPluginContributionPointOperationV1;
            input: unknown;
        }>) {
            return executeContributedAction({
                runtimeRegistry: runtimeRegistry!,
                actionId: 'acme.contributor/publish',
                input: params.input,
                ...(sessionReadSet ? { approvalContext: { serverId: 'home' } } : {}),
                admittedTargetedOperation: {
                    action: { pluginId: 'acme.contributor', localId: 'publish' },
                    target: {
                        pluginId: 'acme.caller',
                        occurrenceId: params.targetOccurrenceId,
                    },
                    contributorOccurrenceId: params.contributorOccurrenceId,
                    targetProtocol: params.targetProtocol,
                },
                context: {
                    surface: 'plugin',
                    caller: {
                        kind: 'plugin',
                        pluginId: 'acme.caller',
                        contribution: {
                            id: 'request',
                            qualifiedId: 'acme.caller/actions/request',
                        },
                        occurrenceId: params.targetOccurrenceId,
                        sourceCustody: {
                            kind: 'managed',
                            immutableGenerationId: 'custody-acme.caller',
                            installSource: 'archive',
                        },
                        materialization: materializations.get('acme.caller')!,
                    },
                },
            });
        },
        setCurrentTargetOccurrence(occurrenceId: string): void {
            currentOccurrenceIds.set('acme.caller', occurrenceId as PluginRuntimeOccurrenceId);
        },
        setCurrentContributorOccurrence(occurrenceId: string): void {
            currentOccurrenceIds.set(
                'acme.contributor',
                occurrenceId as PluginRuntimeOccurrenceId,
            );
        },
        setDemandContributorActivation(callback: () => void): void {
            onDemandContributorActivation = callback;
        },
        setBeforeContributorHandler(callback: () => void | Promise<void>): void {
            beforeContributorHandler = callback;
        },
        publishContributor,
        activateContributionsOnDemand,
        dispose: async () => await serviceOwners.dispose(),
    };
}

describe('admitted targeted-operation currentness through production Actions', () => {
    it('validates the authored Session slice and returns both mixed and wholly refused read sets', async () => {
        const lookups: string[] = [];
        const fixture = await createComposedAdmittedOperationFixture({
            async resolveSessionReference({ sessionId }) {
                if (!sessionId) throw new Error('Expected the exact Session operand');
                lookups.push(sessionId);
                if (sessionId === 'missing') return { kind: 'none' };
                return { kind: 'unique', address: { sessionId, serverId: sessionId === 'foreign' ? 'away' : 'home' } };
            },
        });
        const handler = vi.fn<TargetActionHandler>(async (input) => input);
        fixture.publishContributor(handler);
        const execute = (sessionIds: string[]) => fixture.dispatchAdmittedTargetedOperation({
            targetOccurrenceId: 'immutable-caller',
            contributorOccurrenceId: 'immutable-contributor-g',
            targetProtocol: {
                role: 'publish', input: { kind: 'contributorDefined' },
                resultSchema: defineProtocolObject({ sessionIds: defineProtocolArray(defineProtocolString()) }, { policy: 'closed' }),
            },
            input: { sessionIds },
        });
        const failures = ['foreign', 'missing'].map(sessionId => ({ sessionId,
            result: { ok: false, errorCode: 'session_target_unavailable', error: 'session_target_unavailable',
                ...(sessionId === 'missing' ? { details: { cause: 'session_not_found' } } : {}) } }));
        try {
            await expect(execute(['healthy', 'foreign', 'missing', 'healthy'])).resolves.toEqual({
                matched: true, result: { ok: true, result: { kind: 'sessionReadSet', result: { sessionIds: ['healthy'] }, failures } },
            });
            expect(lookups.splice(0)).toEqual(['healthy', 'foreign', 'missing']);
            await expect(execute(['foreign', 'missing'])).resolves.toEqual({
                matched: true, result: { ok: true, result: { kind: 'sessionReadSet', result: null, failures } },
            });
            expect(lookups.splice(0)).toEqual(['foreign', 'missing']);
            expect(handler).toHaveBeenCalledOnce();

            handler.mockResolvedValueOnce(null);
            await expect(execute(['healthy', 'foreign'])).resolves.toMatchObject({
                matched: true, result: { ok: false, errorCode: 'plugin_targeted_operation_result_invalid' },
            });
        } finally { await fixture.dispose(); }
    });
    it.each(['settled', 'thrown'] as const)('does not start the handler when demand activation is %s after retirement', async (settlement) => {
        const fixture = await createComposedAdmittedOperationFixture();
        fixture.setDemandContributorActivation(() => {
            fixture.setCurrentContributorOccurrence('immutable-contributor-h');
            if (settlement === 'thrown') throw new Error('activation failed after retirement');
        });
        try {
            const result = await fixture.dispatchAdmittedTargetedOperation({
                targetOccurrenceId: 'immutable-caller',
                contributorOccurrenceId: 'immutable-contributor-g',
                targetProtocol: permissiveTargetProtocol('publish'),
                input: { title: 'Ready' },
            });
            expect(fixture.activateContributionsOnDemand).toHaveBeenCalledOnce();
            expect(result).toMatchObject({
                matched: true,
                result: {
                    ok: false,
                    // A failed activation can retire its own occurrence and keeps its own cause (c0a0fd847fe).
                    errorCode: settlement === 'thrown' ? 'plugin_activation_failed' : 'plugin_action_generation_retired',
                    actionHandlerInvocation: 'notStarted',
                },
            });
        } finally {
            await fixture.dispose();
        }
    });

    it('rechecks the target occurrence after awaited Action binding and before the contributor handler starts', async () => {
        const fixture = await createComposedAdmittedOperationFixture();
        const inputSchema = defineProtocolObject({
            kind: defineProtocolLiteral('accepted'),
        }, { policy: 'additive-open/drop' });
        const resultSchema = defineProtocolObject({
            kind: defineProtocolLiteral('accepted'),
        }, { policy: 'closed' });
        const targetProtocol = Object.freeze({
            role: 'publish',
            input: Object.freeze({
                kind: 'protocolDefined' as const,
                schema: inputSchema,
            }),
            resultSchema,
        });
        const contributor = vi.fn<TargetActionHandler>(async () => ({ kind: 'accepted' }));
        fixture.publishContributor(contributor);
        fixture.setBeforeContributorHandler(() => {
fixture.setCurrentTargetOccurrence('immutable-caller-h');
        });

        try {
            await expect(fixture.dispatchAdmittedTargetedOperation({
targetOccurrenceId: 'immutable-caller',
contributorOccurrenceId: 'immutable-contributor-g',
                targetProtocol,
                input: { kind: 'accepted' },
            })).resolves.toMatchObject({
                matched: true,
                result: {
                    ok: false,
                    errorCode: 'plugin_action_generation_retired',
                    actionHandlerInvocation: 'notStarted',
                },
            });
            expect(contributor).not.toHaveBeenCalled();
        } finally {
            await fixture.dispose();
        }
    });

    it('validates an admitted target protocol at the canonical contributor dispatcher and fences exact target and contributor occurrences', async () => {
        const fixture = await createComposedAdmittedOperationFixture();
        const inputSchema = defineProtocolObject({
            kind: defineProtocolLiteral('accepted'),
        }, { policy: 'additive-open/drop' });
        const resultSchema = defineProtocolObject({
            kind: defineProtocolLiteral('accepted'),
        }, { policy: 'closed' });
        const targetProtocol = Object.freeze({
            role: 'publish',
            input: Object.freeze({ kind: 'protocolDefined' as const, schema: inputSchema }),
            resultSchema,
        });
        let contributorInvocations = 0;
        const contributor = vi.fn<TargetActionHandler>(async () => {
            contributorInvocations += 1;
            if (contributorInvocations === 2) {
                fixture.setCurrentTargetOccurrence('immutable-caller-h');
                return { kind: 'accepted' };
            }
            return { kind: 'unexpected' };
        });
        fixture.publishContributor(contributor);

        try {
            await expect(fixture.dispatchAdmittedTargetedOperation({
                targetOccurrenceId: 'immutable-caller',
                contributorOccurrenceId: 'immutable-contributor-g',
                targetProtocol,
                input: { kind: 'rejected' },
            })).resolves.toMatchObject({
                matched: true,
                result: {
                    ok: false,
                    errorCode: 'plugin_targeted_operation_input_invalid',
                    actionHandlerInvocation: 'notStarted',
                },
            });
            expect(contributor).not.toHaveBeenCalled();

            await expect(fixture.dispatchAdmittedTargetedOperation({
                targetOccurrenceId: 'immutable-caller',
                contributorOccurrenceId: 'immutable-contributor-g',
                targetProtocol,
                input: { kind: 'accepted', contributorOnly: true },
            })).resolves.toMatchObject({
                matched: true,
                result: {
                    ok: false,
                    errorCode: 'plugin_targeted_operation_result_invalid',
                },
            });
            expect(contributor).toHaveBeenCalledWith(
                { kind: 'accepted' },
                expect.anything(),
            );

            fixture.setCurrentTargetOccurrence('immutable-caller-h');
            await expect(fixture.dispatchAdmittedTargetedOperation({
                targetOccurrenceId: 'immutable-caller',
                contributorOccurrenceId: 'immutable-contributor-g',
                targetProtocol,
                input: { kind: 'accepted' },
            })).resolves.toMatchObject({
                matched: true,
                result: {
                    ok: false,
                    errorCode: 'plugin_action_generation_retired',
                    actionHandlerInvocation: 'notStarted',
                },
            });
            expect(contributor).toHaveBeenCalledOnce();

fixture.setCurrentTargetOccurrence('immutable-caller');
            await expect(fixture.dispatchAdmittedTargetedOperation({
                targetOccurrenceId: 'immutable-caller',
                contributorOccurrenceId: 'immutable-contributor-g',
                targetProtocol,
                input: { kind: 'accepted' },
            })).resolves.toMatchObject({
                matched: true,
                result: {
                    ok: true,
                    result: { kind: 'accepted' },
                },
            });
            expect(contributor).toHaveBeenCalledTimes(2);

            fixture.setCurrentTargetOccurrence('immutable-caller');
fixture.setCurrentContributorOccurrence('immutable-contributor-h');
            await expect(fixture.dispatchAdmittedTargetedOperation({
                targetOccurrenceId: 'immutable-caller',
                contributorOccurrenceId: 'immutable-contributor-g',
                targetProtocol,
                input: { kind: 'accepted' },
            })).resolves.toMatchObject({
                matched: true,
                result: {
                    ok: false,
                    errorCode: 'plugin_action_generation_retired',
                    actionHandlerInvocation: 'notStarted',
                },
            });
            expect(contributor).toHaveBeenCalledTimes(2);
        } finally {
            await fixture.dispose();
        }
    });

    it('refuses reconstructed and stale G handles before demand activation, then refuses G after activation installs H', async () => {
        const preDemandFixture = await createComposedAdmittedOperationFixture();
        const originalG = preDemandFixture.admit('immutable-contributor-g');
        const spread = Object.freeze({ ...originalG });
        const reconstructed = Object.freeze({
            identity: Object.freeze({
                target: Object.freeze({ ...originalG.identity.target }),
                point: Object.freeze({
                    pointId: originalG.identity.point.pointId,
                    protocol: Object.freeze({ ...originalG.identity.point.protocol }),
                }),
                contributor: Object.freeze({ ...originalG.identity.contributor }),
                role: originalG.identity.role,
            }),
        });
        try {
            await expect(preDemandFixture.invoke(spread as never)).resolves.toMatchObject({
                matched: true,
                result: {
                    ok: false,
                    errorCode: 'plugin_admitted_targeted_operation_handle_invalid',
                },
            });
            await expect(preDemandFixture.invoke(reconstructed as never)).resolves.toMatchObject({
                matched: true,
                result: {
                    ok: false,
                    errorCode: 'plugin_admitted_targeted_operation_handle_invalid',
                },
            });
            expect(preDemandFixture.activateContributionsOnDemand).not.toHaveBeenCalled();

            preDemandFixture.setCurrentContributorOccurrence('immutable-contributor-h');
            await expect(preDemandFixture.invoke(originalG)).resolves.toMatchObject({
                matched: true,
                result: {
                    ok: false,
                    errorCode: 'plugin_action_generation_retired',
                },
            });
            expect(preDemandFixture.activateContributionsOnDemand).not.toHaveBeenCalled();
        } finally {
            await preDemandFixture.dispose();
        }

        const activationFixture = await createComposedAdmittedOperationFixture();
        const originalGAfterDemand = activationFixture.admit('immutable-contributor-g');
        const replacementHHandler = vi.fn<TargetActionHandler>(async () => ({ handledBy: 'H' }));
        activationFixture.setDemandContributorActivation(() => {
            activationFixture.setCurrentContributorOccurrence('immutable-contributor-h');
            activationFixture.publishContributor(replacementHHandler);
        });
        try {
            await expect(activationFixture.invoke(originalGAfterDemand)).resolves.toMatchObject({
                matched: true,
                result: {
                    ok: false,
                    errorCode: 'plugin_action_generation_retired',
                },
            });
            expect(activationFixture.activateContributionsOnDemand).toHaveBeenCalledWith([{
                pluginId: 'acme.contributor',
                family: 'actions',
                localId: 'publish',
            }]);
            expect(replacementHHandler).not.toHaveBeenCalled();
        } finally {
            await activationFixture.dispose();
        }
    });

    it('preserves a known G result after its handler installs H, while a fresh H handle executes', async () => {
        const fixture = await createComposedAdmittedOperationFixture();
        const originalG = fixture.admit('immutable-contributor-g');
        const freshH = fixture.admit('immutable-contributor-h');
        const replacementHHandler = vi.fn<TargetActionHandler>(async () => ({ handledBy: 'H' }));
        const originalGHandler = vi.fn<TargetActionHandler>(async () => {
            fixture.setCurrentContributorOccurrence('immutable-contributor-h');
            fixture.publishContributor(replacementHHandler);
            return { handledBy: 'G' };
        });
        fixture.publishContributor(originalGHandler);
        try {
            const originalGResult = await fixture.invoke(originalG);
            expect(originalGResult).toMatchObject({
                matched: true,
                result: {
                    ok: true,
                    result: { handledBy: 'G' },
                },
            });
            expect(originalGResult).not.toHaveProperty('result.actionHandlerInvocation');
            expect(originalGHandler).toHaveBeenCalledOnce();
            expect(replacementHHandler).not.toHaveBeenCalled();

            await expect(fixture.invoke(freshH)).resolves.toMatchObject({
                matched: true,
                result: {
                    ok: true,
                    result: { handledBy: 'H' },
                },
            });
            expect(replacementHHandler).toHaveBeenCalledOnce();
        } finally {
            await fixture.dispose();
        }
    });
});
