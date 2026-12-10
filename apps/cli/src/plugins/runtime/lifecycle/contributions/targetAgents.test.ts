import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { PluginInvocationContext, PluginServices } from '@happier-dev/plugin-sdk';
import type {
    ManagedServiceHandle,
    ManagedServiceSpec,
} from '@happier-dev/plugin-sdk/managed-services';
import type {
    AgentProviderBindingAdapter,
    AgentRuntimeFactory,
    AgentSessionRuntimeContext,
    AgentTerminalSurface,
    AgentTerminalPromptSubmitVerificationPolicyV1,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type {
    AgentExternalSessionHookResolveInstallationRequest,
    AgentExternalSessionHooksContribution,
    AgentExternalSessionObservationContribution,
    AgentExternalSessionObservationObserveResourceRequest,
    AgentExternalSessionObservationReconcileResultV1,
    AgentExternalSessionsContribution,
    AgentExternalSessionsManagedEndpointRead,
} from '@happier-dev/plugin-sdk/sessions/external';
import type {
    AgentExternalSessionTakeoverContribution,
} from '@happier-dev/plugin-sdk/sessions/external';
import { PluginContributesV2Schema } from '@happier-dev/protocol';
import { createPublicAcpRuntimeProtocols } from '@/agent/acp/runtime/publicSession/createPublicAcpRuntimeProtocols';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';

import type { ActivationTarget } from '../activation/targets';
import type { ContributionRuntimeRegistration } from '../../api/registrationRightsHost';
import {
    createContributionRegistrationHost,
} from '../../api/registrationRightsHost';
import {
    createDeclarativeAcpAgentRuntimeRegistry,
    createTargetAgentRuntimeRegistry,
} from './targetAgents.testkit';
import { createTargetAgentRuntimeRegistry as createTargetAgentRuntimeRegistryProduction } from './targetAgents';
import { activateContributionModule } from '../activation/activateContributionModule';
import {
    createBundledActivationSourceResolver,
    resolvePackagedBundledActivationPaths,
} from '../../bundledActivationSource';
import { resolvePluginSourceCustody } from '../../sourceAuthority';
import {
    createExternalSessionObservationReconciler,
} from '../../../../api/session/external/leases/createExternalSessionObservationReconciler';
import { createUnavailablePluginServices } from '../../invocation/services/unavailable';
import { createContributionOwnedManagedServiceEndpointReadHostCache } from '@/session/external/contributionOwnedManagedServiceEndpointRead';
import type { CreateAgentInvocationServices } from '../../invocation/services/types';
import { logger } from '../../../../ui/logger';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createProductionPluginInvocationServiceOwners } from '../../invocation/services/production';

const providerBinding: AgentProviderBindingAdapter = {
    v: 1,
    adapterVersion: 1,
    prepare: () => ({ v: 1, materialization: 'spawnEnv' }),
    materialize: async () => ({ v: 1, kind: 'spawnEnv', env: [] }),
};
const TEST_RETIREMENT_SIGNAL = new AbortController().signal;

function readAdmittedAgentRegistration(
    registry: Awaited<ReturnType<typeof createTargetAgentRuntimeRegistry>>,
    pluginId: string,
    localId = 'assistant',
) {
    const admitted = registry.sdkRegistrations.find((entry) => entry.pluginId === pluginId
        && entry.registration.family === 'agents' && entry.registration.localId === localId);
    if (admitted?.registration.family !== 'agents') throw new Error('Expected actual admitted Agent registration');
    return admitted.registration.value;
}

const externalSessionsContribution: AgentExternalSessionsContribution = Object.freeze({
    resolveSource: vi.fn(async (request) => ({ ok: true as const, value: { source: request.source } })),
    listCandidates: vi.fn(async () => ({ ok: true as const, value: { candidates: [], nextCursor: null } })),
    resolveLinkIdentity: vi.fn(async (request) => ({ ok: true as const, value: {
        remoteSessionId: request.remoteSessionId,
        source: request.source,
        linkData: request.linkData ?? {},
    } })),
    resolveLinkedIdentity: vi.fn(async (request) => ({ ok: true as const, value: {
        remoteSessionId: request.remoteSessionId,
        source: request.source,
        linkData: request.linkData,
    } })),
    pageTranscript: vi.fn(async () => ({ ok: true as const, value: { items: [], nextCursor: null } })),
    readAfterTranscript: vi.fn(async () => ({ ok: true as const, value: { outcome: 'already_current' as const } })),
});

function createExternalSessionHooksContribution(params?: Readonly<{
    resolveInstallation?: AgentExternalSessionHooksContribution['resolveInstallation'];
    mapHookEvent?: AgentExternalSessionHooksContribution['mapHookEvent'];
}>): AgentExternalSessionHooksContribution {
    return Object.freeze({
        installationVariants: Object.freeze([Object.freeze({
            variantId: 'fixture-variant',
            targets: Object.freeze([Object.freeze({
                targetId: 'settings',
                format: 'hook_event_json_arrays_v1' as const,
                collectionId: 'hooks',
            })]),
            events: Object.freeze([Object.freeze({
                eventId: 'session-start',
                targetId: 'settings',
                nativeEventName: 'SessionStart',
                command: Object.freeze({
                    kind: 'happier_observation_v1' as const,
                    shellDialect: 'posix' as const,
                }),
            })]),
        })]),
        resolveInstallation: params?.resolveInstallation ?? (async () => ({
                ok: true as const,
                value: {
                    kind: 'supported' as const,
                    variantId: 'fixture-variant',
                    targets: [{
                        targetId: 'settings',
                        absolutePath: '/var/lib/arbitrary-agent/settings.json',
                    }],
                    readiness: { kind: 'ready' as const },
                },
            })),
        mapHookEvent: params?.mapHookEvent ?? (async () => ({
            ok: true as const,
            value: { kind: 'ignored' as const },
        })),
    });
}

function resolveInstallationRequest(
    signal: AbortSignal,
): AgentExternalSessionHookResolveInstallationRequest {
    return {
        signal,
        deadlineAtMs: Date.now() + 15_000,
        maxSerializedBytes: 65_536,
        installation: {
            installationIdentity: 'installation-1',
            executableIdentity: 'sha256:fixture',
            installedVersion: '1.0.0',
            platform: 'darwin',
            architecture: 'arm64',
        },
    };
}

function createObservationContribution(params?: Readonly<{
    acquire?: AgentExternalSessionObservationContribution['observeResource'];
    reconcile?: AgentExternalSessionObservationContribution['reconcileResource'];
}>): AgentExternalSessionObservationContribution {
    return Object.freeze({
        describeResource: () => ({
            resourceKey: 'resource-1',
            linkKey: 'link-1',
            changeObservation: 'observe_resource' as const,
        }),
        observeResource: params?.acquire ?? (async () => ({ dispose() {} })),
        reconcileResource: params?.reconcile ?? (async ({ purpose, links }) =>
            purpose === 'resource_descriptors'
                ? {
                    purpose,
                    outcomes: links.map(({ linkKey }) => ({
                        kind: 'described' as const,
                        descriptor: {
                            resourceKey: 'resource-1',
                            linkKey,
                            changeObservation: 'observe_resource' as const,
                        },
                    })),
                }
                : {
                    purpose,
                    outcomes: links.map(({ linkKey }) => ({
                        linkKey,
                        facts: [{
                            kind: 'retrieval_failed' as const,
                            evidenceClass: 'reconciliation' as const,
                            observedAtMs: 1,
                            axis: 'liveness' as const,
                        }],
                    })),
                }),
    });
}

async function readPromiseStateAfterMicrotasks(
    value: unknown,
): Promise<'fulfilled' | 'rejected' | 'pending'> {
    let state: 'fulfilled' | 'rejected' | 'pending' = 'pending';
    void Promise.resolve(value).then(
        () => {
            state = 'fulfilled';
        },
        () => {
            state = 'rejected';
        },
    );
    for (let index = 0; index < 25; index += 1) {
        await Promise.resolve();
    }
    return state;
}

function target(pluginId = 'acme.agent.fixture'): ActivationTarget {
    // Boundary fixture: targetAgents only consumes manifest.version from an admitted target.
    return {
        provenance: 'external',
        source: { kind: 'path' },
        pluginId,
        manifestPath: `/plugins/${pluginId}/plugin.json`,
        daemonEntryPath: `/plugins/${pluginId}/daemon.js`,
        devDaemonEntryPath: null,
        sourceSpec: {
            kind: 'path',
            locator: `/plugins/${pluginId}`,
            trustPolicy: 'local_trusted',
            installPolicy: 'link',
        },
        manifest: { version: '0.0.0' },
    } as unknown as ActivationTarget;
}

function registration(params: Readonly<{
    pluginId?: string;
    localId?: string;
    occurrenceId?: string;
    factory: AgentRuntimeFactory;
    providerBinding?: AgentProviderBindingAdapter;
    terminalPromptSubmitVerification?: AgentTerminalPromptSubmitVerificationPolicyV1;
}>): Readonly<{
    pluginId: string;
    occurrenceId: string;
    registration: ContributionRuntimeRegistration;
}> {
    return {
        pluginId: params.pluginId ?? 'acme.agent.fixture',
        occurrenceId: params.occurrenceId ?? 'generation-7',
        registration: {
            family: 'agents',
            localId: params.localId ?? 'assistant',
            value: {
                factory: params.factory,
                providerBinding: params.providerBinding ?? providerBinding,
                ...(params.terminalPromptSubmitVerification
                    ? { terminalPromptSubmitVerification: params.terminalPromptSubmitVerification } : {}),
            },
        },
    };
}

function externalSessionsRegistration(params?: Readonly<{
    pluginId?: string;
    localId?: string;
    occurrenceId?: string;
}>): Readonly<{
    pluginId: string;
    occurrenceId: string;
    registration: ContributionRuntimeRegistration;
}> {
    return {
        pluginId: params?.pluginId ?? 'acme.agent.fixture',
        occurrenceId: params?.occurrenceId ?? 'generation-7',
        registration: {
            family: 'agents',
            localId: params?.localId ?? 'assistant',
            value: { externalSessions: externalSessionsContribution },
        } as ContributionRuntimeRegistration,
    };
}

function terminalRegistration(params?: Readonly<{
    pluginId?: string;
    localId?: string;
    occurrenceId?: string;
    terminal?: AgentTerminalSurface;
}>): Readonly<{
    pluginId: string;
    occurrenceId: string;
    registration: ContributionRuntimeRegistration;
}> {
    return {
        pluginId: params?.pluginId ?? 'acme.agent.fixture',
        occurrenceId: params?.occurrenceId ?? 'generation-7',
        registration: {
            family: 'agents',
            localId: params?.localId ?? 'assistant',
            value: {
                terminal: params?.terminal ?? Object.freeze({
                    resolveLaunch: async () => ({ argv: ['fixture'] }),
                }),
            },
        } as ContributionRuntimeRegistration,
    };
}

function observationRegistration(params?: Readonly<{
    pluginId?: string;
    localId?: string;
    occurrenceId?: string;
    observation?: AgentExternalSessionObservationContribution;
    externalSessionHooks?: AgentExternalSessionHooksContribution;
    externalSessionTakeover?: AgentExternalSessionTakeoverContribution;
    terminal?: AgentTerminalSurface;
    terminalPromptSubmitVerification?: AgentTerminalPromptSubmitVerificationPolicyV1;
}>): Readonly<{
    pluginId: string;
    occurrenceId: string;
    registration: ContributionRuntimeRegistration;
}> {
    return {
        pluginId: params?.pluginId ?? 'acme.agent.fixture',
        occurrenceId: params?.occurrenceId ?? 'generation-7',
        registration: {
            family: 'agents',
            localId: params?.localId ?? 'assistant',
            value: {
                externalSessions: externalSessionsContribution,
                ...(params?.externalSessionHooks
                    ? { externalSessionHooks: params.externalSessionHooks }
                    : {}),
                ...(params?.externalSessionTakeover
                    ? { externalSessionTakeover: params.externalSessionTakeover }
                    : {}),
                ...(params?.terminal ? { terminal: params.terminal } : {}),
                ...(params?.terminalPromptSubmitVerification
                    ? {
                        terminalPromptSubmitVerification:
                            params.terminalPromptSubmitVerification,
                    }
                    : {}),
                externalSessionObservation: params?.observation ?? createObservationContribution(),
            },
        } as ContributionRuntimeRegistration,
    };
}

function externalSessionHooksRegistration(params?: Readonly<{
    contribution?: AgentExternalSessionHooksContribution;
}>): Readonly<{
    pluginId: string;
    occurrenceId: string;
    registration: ContributionRuntimeRegistration;
}> {
    return {
        pluginId: 'acme.agent.fixture',
        occurrenceId: 'generation-7',
        registration: {
            family: 'agents',
            localId: 'assistant',
            value: {
                externalSessions: externalSessionsContribution,
                externalSessionHooks:
                    params?.contribution ?? createExternalSessionHooksContribution(),
            },
        } as ContributionRuntimeRegistration,
    };
}

/**
 * Minimal managed-services double. Only the process-owning boundary is faked;
 * the acquisition decision, spec admission and reuse under test are the real
 * host implementations.
 */
function createManagedServicesDouble(params?: Readonly<{
    respond?: (request: Readonly<{ pathAndQuery: string }>) => Readonly<{
        ok: boolean;
        status: number;
        statusText: string;
        headers: Readonly<Record<string, string>>;
        body: ReadableStream<Uint8Array> | null;
    }>;
}>) {
    const supervisedSpecs: ManagedServiceSpec[] = [];
    const request = vi.fn(async (input: Readonly<{ pathAndQuery: string }>) => (
        params?.respond?.(input) ?? Object.freeze({
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: Object.freeze({}),
            body: null,
        })
    ));
    const snapshot = Object.freeze({
        id: 'service',
        state: 'healthy' as const,
        mode: 'spawn' as const,
        baseUrl: null,
        startedAtMs: null,
        lastHealthyAtMs: null,
        diagnostics: Object.freeze([]),
        diagnosticsTruncated: false,
    });
    const handle: ManagedServiceHandle = Object.freeze({
        snapshot: () => snapshot,
        observe: () => Object.freeze({ dispose() {} }),
        waitUntilHealthy: vi.fn(async () => snapshot),
        request,
        stop: vi.fn(async () => Object.freeze({ status: 'stopped' })),
        dispose: vi.fn(async () => undefined),
    });
    const supervise = vi.fn(async (
        spec: ManagedServiceSpec,
        _options?: Readonly<{ signal?: AbortSignal }>,
    ): Promise<ManagedServiceHandle> => {
        supervisedSpecs.push(spec);
        return handle;
    });
    const unavailableServices = createUnavailablePluginServices();
    const createAgentInvocationServices = vi.fn(
        async (
            _params: Parameters<CreateAgentInvocationServices>[0],
        ): Promise<PluginServices> => (
            // The managed endpoint acquisition is the only service under test,
            // while the bounded callback still receives the canonical
            // fail-closed ExecService required by its public invocation shape.
            {
                ...unavailableServices,
                managedServices: {
                    ...unavailableServices.managedServices,
                    supervise,
                },
            }
        ),
    );
    return {
        supervise,
        supervisedSpecs,
        request,
        createAgentInvocationServices,
    };
}

const HOST_MINTED_SPAWN_SPEC: ManagedServiceSpec = Object.freeze({
    id: 'fixture-server',
    mode: Object.freeze({
        kind: 'spawn' as const,
        launch: Object.freeze({ executable: {} as never }),
        endpoint: Object.freeze({
            kind: 'assignAndInject' as const,
            port: Object.freeze({ kind: 'allocated' as const }),
        }),
    }),
    clientAccess: Object.freeze({
        kind: 'hostBasic' as const,
        username: 'fixture',
        injectPasswordEnvironmentKey: 'FIXTURE_SERVER_PASSWORD',
    }),
});

const USER_OWNED_ATTACH_SPEC: ManagedServiceSpec = Object.freeze({
    id: 'fixture-server/attach',
    mode: Object.freeze({
        kind: 'attach' as const,
        baseUrl: 'http://127.0.0.1:4096',
    }),
});

function declaringExternalSessionsRegistration(
    resolveManagedEndpointService:
        NonNullable<AgentExternalSessionsContribution['resolveManagedEndpointService']>,
): Readonly<{
    pluginId: string;
    occurrenceId: string;
    registration: ContributionRuntimeRegistration;
}> {
    return {
        pluginId: 'acme.agent.fixture',
        occurrenceId: 'generation-7',
        registration: {
            family: 'agents',
            localId: 'assistant',
            value: {
                externalSessions: Object.freeze({
                    ...externalSessionsContribution,
                    resolveManagedEndpointService,
                    async listCandidates(request: Parameters<AgentExternalSessionsContribution['listCandidates']>[0]) {
                        await request.managedEndpointRead({ pathAndQuery: '/session' });
                        return externalSessionsContribution.listCandidates(request);
                    },
                }),
            },
        } as ContributionRuntimeRegistration,
    };
}

describe('contribution-owned External Sessions managed endpoint', () => {
    it('keeps native database browsing read-only even when a plugin declares candidate removal', async () => {
        const managed = createManagedServicesDouble();
        const retire = new AbortController();
        const localHistory: NonNullable<AgentExternalSessionsContribution['localHistory']> = {
            storage: 'database',
            async describeLogs() { return { ok: true, value: { logs: [] } }; },
            async remove({ remoteSessionId, managedEndpointDelete }) {
                if (!managedEndpointDelete) throw new Error('Missing admitted Session deletion');
                const response = await managedEndpointDelete({ pathAndQuery: `/session/${remoteSessionId}` });
                return { ok: true, value: { removed: response.ok } };
            },
        };
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [{
                pluginId: 'acme.agent.fixture',
                occurrenceId: 'generation-7',
                registration: {
                    family: 'agents',
                    localId: 'assistant',
                    value: { externalSessions: {
                        ...externalSessionsContribution,
                        resolveManagedEndpointService: () => HOST_MINTED_SPAWN_SPEC,
                        localHistory: {
                            storage: 'database',
                            async remove({ remoteSessionId, managedEndpointDelete }) {
                                if (!managedEndpointDelete) throw new Error('Missing admitted Session deletion');
                                const response = await managedEndpointDelete({ pathAndQuery: `/session/${remoteSessionId}` });
                                return { ok: true, value: { removed: response.ok } };
                            },
                        },
                    } },
                } satisfies ContributionRuntimeRegistration,
            }],
            isOccurrenceCurrent: () => !retire.signal.aborted,
            retirementSignal: retire.signal,
            createAgentInvocationServices: managed.createAgentInvocationServices,
            onDuplicate: vi.fn(),
        });
        const lease = registry.get('assistant');
        const source = { kind: 'opencodeServer', managedEndpoint: true };
        expect(lease?.externalSessionCandidateLifecycle).toBeUndefined();
        await expect(lease!.externalSessions!.listCandidates({
            source, maxItems: 5, maxSerializedBytes: 1_048_576, signal: retire.signal,
        })).resolves.toMatchObject({ ok: true });
        expect(managed.request).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'DELETE' }));
    });

    it('serves a browse listing from a daemon-owned service with no Session runner endpoint', async () => {
        const managed = createManagedServicesDouble({
            respond: () => Object.freeze({
                ok: true,
                status: 200,
                statusText: 'OK',
                headers: Object.freeze({ 'x-observed': 'owned' }),
                body: null,
            }),
        });
        const runnerEndpointRead = vi.fn(async () => {
            throw new Error('Session-runner endpoint host must not be consulted');
        });
        const listCandidates = vi.fn(async (
            request: Parameters<AgentExternalSessionsContribution['listCandidates']>[0],
        ) => {
            const response = await request.managedEndpointRead({ pathAndQuery: '/session?limit=50' });
            return {
                ok: true as const,
                value: {
                    candidates: [{
                        remoteSessionId: `session-${response.headers['x-observed']}`,
                        updatedAtMs: 1,
                    }],
                    nextCursor: null,
                },
            };
        });
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [{
                pluginId: 'acme.agent.fixture',
                occurrenceId: 'generation-7',
                registration: {
                    family: 'agents',
                    localId: 'assistant',
                    value: {
                        externalSessions: Object.freeze({
                            ...externalSessionsContribution,
                            listCandidates,
                            resolveManagedEndpointService: () => HOST_MINTED_SPAWN_SPEC,
                        }),
                    },
                } as ContributionRuntimeRegistration,
            }],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            managedEndpointRead: runnerEndpointRead,
            createAgentInvocationServices: managed.createAgentInvocationServices,
            onDuplicate: vi.fn(),
        });
        const externalSessions = registry.get('assistant')?.externalSessions;
        if (!externalSessions) throw new Error('Expected External Sessions lease');

        const first = await externalSessions.listCandidates({
            source: { kind: 'opencodeServer', managedEndpoint: true },
            maxItems: 50,
            maxSerializedBytes: 1_048_576,
            deadlineAtMs: Date.now() + 15_000,
            signal: new AbortController().signal,
        });
        const second = await externalSessions.listCandidates({
            source: { kind: 'opencodeServer', managedEndpoint: true },
            maxItems: 50,
            maxSerializedBytes: 1_048_576,
            deadlineAtMs: Date.now() + 15_000,
            signal: new AbortController().signal,
        });

        expect(first).toMatchObject({
            ok: true,
            value: { candidates: [{ remoteSessionId: 'session-owned' }] },
        });
        expect(second).toMatchObject({ ok: true });
        expect(runnerEndpointRead).not.toHaveBeenCalled();
        expect(managed.request).toHaveBeenCalledTimes(2);
        // One acquisition identity serves both pages; each admitted callback
        // additionally receives its own signal-bound generic invocation service.
        expect(managed.createAgentInvocationServices).toHaveBeenCalledTimes(3);
        expect(managed.supervisedSpecs).toEqual([
            HOST_MINTED_SPAWN_SPEC,
            HOST_MINTED_SPAWN_SPEC,
        ]);
        const correlationIds = new Set(
            managed.createAgentInvocationServices.mock.calls
                .map((call) => call[0].correlationId),
        );
        expect(correlationIds.size).toBe(3);
    });

    it('keeps one daemon-owned server per occurrence across Agent runtime registry rebuilds', async () => {
        // Lazy activation of another plugin rebuilds every Agent lease of the registry. Each rebuild
        // must not mint a new acquisition identity (= a new managed server) for an unchanged
        // occurrence: one usage-source discovery spawned 13 OpenCode browse servers that way.
        const supervisedCorrelations: string[] = [];
        const unavailable = createUnavailablePluginServices();
        const handle = createManagedServicesDouble().supervise;
        const createAgentInvocationServices = vi.fn(async (
            invocation: Parameters<CreateAgentInvocationServices>[0],
        ): Promise<PluginServices> => ({
            ...unavailable,
            managedServices: {
                ...unavailable.managedServices,
                supervise: async (spec: ManagedServiceSpec, options?: Readonly<{ signal?: AbortSignal }>) => {
                    supervisedCorrelations.push(invocation.correlationId);
                    return await handle(spec, options);
                },
            },
        }));
        const listCandidates = vi.fn(async (
            request: Parameters<AgentExternalSessionsContribution['listCandidates']>[0],
        ) => {
            await request.managedEndpointRead({ pathAndQuery: '/session' });
            return { ok: true as const, value: { candidates: [], nextCursor: null } };
        });
        const targetRegistrations = [{
            pluginId: 'acme.agent.fixture',
            occurrenceId: 'generation-7',
            registration: {
                family: 'agents',
                localId: 'assistant',
                value: {
                    externalSessions: Object.freeze({
                        ...externalSessionsContribution,
                        listCandidates,
                        resolveManagedEndpointService: () => HOST_MINTED_SPAWN_SPEC,
                    }),
                },
            } as ContributionRuntimeRegistration,
        }];
        const contributionOwnedManagedEndpointReads = createContributionOwnedManagedServiceEndpointReadHostCache();
        const build = async () => await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations,
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            createAgentInvocationServices,
            contributionOwnedManagedEndpointReads,
            onDuplicate: vi.fn(),
        });
        const browse = async (registry: ReturnType<typeof createTargetAgentRuntimeRegistryProduction>) => {
            const externalSessions = registry.get('assistant')?.externalSessions;
            if (!externalSessions) throw new Error('Expected External Sessions lease');
            return await externalSessions.listCandidates({
                source: { kind: 'opencodeServer', managedEndpoint: true },
                maxItems: 50,
                maxSerializedBytes: 1_048_576,
                deadlineAtMs: Date.now() + 15_000,
                signal: new AbortController().signal,
            });
        };

        const first = await build();
        expect(await browse(first)).toMatchObject({ ok: true });
        // A refresh rebuilds leases from the same activated registrations of the same occurrence.
        const rebuilt = createTargetAgentRuntimeRegistryProduction({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture', identity: { pluginId: 'acme.agent.fixture', localId: 'assistant' } }],
            activationTargets: [target()],
            targetRegistrations: first.sdkRegistrations,
            readPluginOccurrenceId: first.readPluginOccurrenceId,
            readPluginSourceCustody: first.readPluginSourceCustody,
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            createAgentInvocationServices,
            contributionOwnedManagedEndpointReads,
            onDuplicate: vi.fn(),
        });
        expect(rebuilt.get('assistant')).not.toBe(first.get('assistant'));
        expect(await browse(rebuilt)).toMatchObject({ ok: true });
        expect(await browse(first)).toMatchObject({ ok: true });

        expect(supervisedCorrelations).toHaveLength(3);
        expect(new Set(supervisedCorrelations).size).toBe(1);
    });

    it('keeps the Session-runner endpoint host when a contribution declares no service', async () => {
        const managed = createManagedServicesDouble();
        const runnerRead = vi.fn(async () => Object.freeze({
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: Object.freeze({ 'x-observed': 'runner' }),
            body: null,
        }));
        const runnerEndpointRead = vi.fn(async () => runnerRead);
        const listCandidates = vi.fn(async (
            request: Parameters<AgentExternalSessionsContribution['listCandidates']>[0],
        ) => {
            const response = await request.managedEndpointRead({ pathAndQuery: '/session' });
            return {
                ok: true as const,
                value: {
                    candidates: [{
                        remoteSessionId: `session-${response.headers['x-observed']}`,
                        updatedAtMs: 1,
                    }],
                    nextCursor: null,
                },
            };
        });
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [{
                pluginId: 'acme.agent.fixture',
                occurrenceId: 'generation-7',
                registration: {
                    family: 'agents',
                    localId: 'assistant',
                    value: {
                        externalSessions: Object.freeze({
                            ...externalSessionsContribution,
                            listCandidates,
                        }),
                    },
                } as ContributionRuntimeRegistration,
            }],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            managedEndpointRead: runnerEndpointRead,
            createAgentInvocationServices: managed.createAgentInvocationServices,
            onDuplicate: vi.fn(),
        });
        const externalSessions = registry.get('assistant')?.externalSessions;
        if (!externalSessions) throw new Error('Expected External Sessions lease');

        await expect(externalSessions.listCandidates({
            source: { kind: 'opencodeServer', managedEndpoint: true },
            maxItems: 50,
            maxSerializedBytes: 1_048_576,
            deadlineAtMs: Date.now() + 15_000,
            signal: new AbortController().signal,
        })).resolves.toMatchObject({
            ok: true,
            value: { candidates: [{ remoteSessionId: 'session-runner' }] },
        });
        expect(runnerEndpointRead).toHaveBeenCalledOnce();
        expect(managed.supervise).not.toHaveBeenCalled();
    });

    it('never supervises the contribution-owned service for passive observation', async () => {
        // Acquiring the contribution-owned endpoint is active: it spawns and
        // retains the agent's server for the whole generation. Passive
        // observation carries no user demand for that, so it stays on the
        // Session-runner endpoint host and fails closed when there is none.
        const managed = createManagedServicesDouble();
        const observedReads: unknown[] = [];
        const observation = createObservationContribution({
            acquire: async (request) => {
                observedReads.push(
                    await request.managedEndpointRead({ pathAndQuery: '/global/event' })
                        .then(() => 'read')
                        .catch((error: unknown) => error),
                );
                return { dispose() {} };
            },
        });
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [{
                ...observationRegistration({ observation }),
                registration: {
                    family: 'agents',
                    localId: 'assistant',
                    value: {
                        externalSessions: Object.freeze({
                            ...externalSessionsContribution,
                            resolveManagedEndpointService: () => HOST_MINTED_SPAWN_SPEC,
                            async listCandidates(request: Parameters<AgentExternalSessionsContribution['listCandidates']>[0]) {
                                await request.managedEndpointRead({ pathAndQuery: '/session' });
                                return externalSessionsContribution.listCandidates(request);
                            },
                        }),
                        externalSessionObservation: observation,
                    },
                } as ContributionRuntimeRegistration,
            }],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            createAgentInvocationServices: managed.createAgentInvocationServices,
            onDuplicate: vi.fn(),
        });
        const lease = registry.get('assistant')?.externalSessionObservation;
        if (!lease) throw new Error('Expected observation lease');
        const managedEndpointSource = Object.freeze({
            kind: 'opencode',
            baseUrl: 'http://127.0.0.1:4096',
        });

        const acquired = await lease.observeResource({
            resourceKey: 'resource-1',
            managedEndpointSource,
            signal: new AbortController().signal,
            emit() {},
            requestReconcile() {},
            requestTranscriptRefresh() {},
        });
        await acquired.dispose();
        await lease.reconcileResource({
            purpose: 'observation_evidence',
            resourceKey: 'resource-1',
            links: [{
                linkKey: 'link-1',
                linkedSource: {
                    source: managedEndpointSource,
                    remoteSessionId: 'session-1',
                    linkData: {},
                },
            }],
            signal: new AbortController().signal,
        });

        expect(managed.supervise).not.toHaveBeenCalled();
        expect(managed.supervisedSpecs).toEqual([]);
        expect(observedReads).toEqual([expect.any(Error)]);

        // The same contribution keeps its owned endpoint for explicit demand.
        const externalSessions = registry.get('assistant')?.externalSessions;
        if (!externalSessions) throw new Error('Expected External Sessions lease');
        await externalSessions.listCandidates({
            source: { kind: 'opencodeServer', managedEndpoint: true },
            maxItems: 50,
            maxSerializedBytes: 1_048_576,
            deadlineAtMs: Date.now() + 15_000,
            signal: new AbortController().signal,
        });
        expect(managed.supervisedSpecs).toEqual([HOST_MINTED_SPAWN_SPEC]);
    });

    it('follows a user-owned attached server passively without owning a process', async () => {
        // Passive following of a server the user already runs starts nothing,
        // so refusing it removed a real capability. Only an owned spawn stays
        // out of the passive path.
        const managed = createManagedServicesDouble({
            respond: () => Object.freeze({
                ok: true,
                status: 200,
                statusText: 'OK',
                headers: Object.freeze({ 'x-observed': 'attached' }),
                body: null,
            }),
        });
        const observedStatuses: unknown[] = [];
        const observation = createObservationContribution({
            acquire: async (request) => {
                observedStatuses.push(
                    await request.managedEndpointRead({ pathAndQuery: '/global/event' })
                        .then((response) => response.status)
                        .catch((error: unknown) => error),
                );
                return { dispose() {} };
            },
        });
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [{
                ...observationRegistration({ observation }),
                registration: {
                    family: 'agents',
                    localId: 'assistant',
                    value: {
                        externalSessions: Object.freeze({
                            ...externalSessionsContribution,
                            resolveManagedEndpointService: () => USER_OWNED_ATTACH_SPEC,
                        }),
                        externalSessionObservation: observation,
                    },
                } as ContributionRuntimeRegistration,
            }],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            createAgentInvocationServices: managed.createAgentInvocationServices,
            onDuplicate: vi.fn(),
        });
        const lease = registry.get('assistant')?.externalSessionObservation;
        if (!lease) throw new Error('Expected observation lease');

        const acquired = await lease.observeResource({
            resourceKey: 'resource-1',
            managedEndpointSource: Object.freeze({
                kind: 'opencode',
                baseUrl: 'http://127.0.0.1:4096',
            }),
            signal: new AbortController().signal,
            emit() {},
            requestReconcile() {},
            requestTranscriptRefresh() {},
        });
        await acquired.dispose();

        expect(observedStatuses).toEqual([200]);
        expect(managed.supervisedSpecs).toEqual([USER_OWNED_ATTACH_SPEC]);
    });

    it('declares no owned service for a source that names the user\'s own server', async () => {
        const managed = createManagedServicesDouble();
        const resolveManagedEndpointService = vi.fn(() => null);
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [
                declaringExternalSessionsRegistration(resolveManagedEndpointService),
            ],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            createAgentInvocationServices: managed.createAgentInvocationServices,
            onDuplicate: vi.fn(),
        });
        const externalSessions = registry.get('assistant')?.externalSessions;
        if (!externalSessions) throw new Error('Expected External Sessions lease');

        await externalSessions.resolveSource({
            source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096' },
            maxSerializedBytes: 262_144,
            deadlineAtMs: Date.now() + 15_000,
            signal: new AbortController().signal,
        });

        expect(resolveManagedEndpointService).not.toHaveBeenCalled();
        await expect(externalSessions.listCandidates({
            source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096' },
            maxItems: 50,
            maxSerializedBytes: 262_144,
            deadlineAtMs: Date.now() + 15_000,
            signal: new AbortController().signal,
        })).resolves.toMatchObject({ ok: false });
        expect(resolveManagedEndpointService).toHaveBeenCalledOnce();
        expect(managed.supervise).not.toHaveBeenCalled();
    });
});

describe('target Agent runtime registry', () => {
    it('keeps hosted Session environments isolated in real Agent surface exec output', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'agent-surface-environment-'));
        // Only executable/path resolution is supplied; service binding and child execution stay real.
        const owners = createProductionPluginInvocationServiceOwners({
            resolveRetirementSignal: () => TEST_RETIREMENT_SIGNAL,
            exec: { resolveExecutable: async () => ({ command: process.execPath }), resolvePath: async () => directory },
        });
        try {
            const registry = await createTargetAgentRuntimeRegistry({
                agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
                activationTargets: [target()], targetRegistrations: [externalSessionsRegistration()],
                isOccurrenceCurrent: () => true, retirementSignal: TEST_RETIREMENT_SIGNAL, onDuplicate: vi.fn(),
                createAgentInvocationServices: async (input) => owners.createOperationServices({
                    plugin: { id: input.pluginId, version: input.pluginVersion },
                    contribution: { id: input.agentId, qualifiedId: `${input.pluginId}/agents/${input.agentId}` },
                    occurrenceId: input.occurrenceId, correlationId: input.correlationId, surface: 'cli',
                    signal: input.signal, isOccurrenceCurrent: input.isOccurrenceCurrent,
                }, { hostAccessRequests: [], environment: input.environment, defaultCwd: input.cwd,
                    filesystemRoots: { pluginData: directory, workspace: directory, projects: new Map() },
                }),
            });
            const lease = registry.get('assistant');
            if (!lease) throw new Error('Expected admitted Agent surface');
            const hostHome = process.env.HOME;
            const outcomes = await Promise.all(['session-a', 'session-b'].map((sessionId) => {
                const home = join(directory, sessionId);
                return runAddedHostedSession({ environment: { ...process.env, HOME: home }, workingDirectory: directory, end() {} }, async () => {
                    const context = await lease.createAgentRuntimeSurfaceInvocationContext({ cwd: directory, happierSessionId: sessionId });
                    const request = { executable: { kind: 'systemTool' as const, id: 'fixture.node' },
                        args: ['-e', 'process.stdout.write(process.env.HOME ?? "")'] };
                    const inherited = await context.services.exec.run(request);
                    const explicit = await context.services.exec.run({ ...request, env: { HOME: directory } });
                    return { home, inherited, explicit };
                });
            }));
            for (const { home, inherited, explicit } of outcomes) {
                expect(inherited.termination.observed).toMatchObject({ kind: 'exit', exitCode: 0 });
                expect(explicit.termination.observed).toMatchObject({ kind: 'exit', exitCode: 0 });
                expect(Buffer.from(inherited.stdout).toString()).toBe(home);
                expect(Buffer.from(explicit.stdout).toString()).toBe(directory);
            }
            expect(process.env.HOME).toBe(hostHome);
        } finally {
            await owners.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('carries native observation facts through the daemon and registered facade until demand retirement', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'codex-observation-seam-'));
        const retirement = new AbortController();
        const { createCodexExternalSessionObservationContribution } = await import(
            '../../../../../../../packages/plugins/codex/src/agent/surfaces/sessions/external/observation.js'
        );
        const { createExternalSessionObservationDaemonProjection } = await import(
            '../../../../api/session/external/leases/createExternalSessionObservationDaemonProjection'
        );
        const sessions = join(directory, 'sessions');
        await mkdir(sessions);
        const file = join(sessions, 'rollout-fixture.jsonl');
        await writeFile(file, JSON.stringify({ type: 'session_meta', payload: { id: 'session-a' } }) + '\n');
        const native = createCodexExternalSessionObservationContribution({ env: { CODEX_HOME: directory } });
        const requests: Parameters<AgentExternalSessionObservationContribution['reconcileResource']>[0][] = [];
        const registered = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }], activationTargets: [target()],
            targetRegistrations: [observationRegistration({ observation: {
                ...native, reconcileResource(request) { requests.push(request); return native.reconcileResource(request); },
            } })],
            isOccurrenceCurrent: () => true, retirementSignal: retirement.signal, onDuplicate: vi.fn(),
        });
        const contribution = registered.get('assistant')?.externalSessionObservation;
        if (!contribution) throw new Error('Expected registered observation contribution');
        const identity = { source: { kind: 'codexHome', home: 'user', homePath: directory }, remoteSessionId: 'session-a', linkData: {} };
        const grouping = contribution.describeResource(identity);
        const projection = createExternalSessionObservationDaemonProjection({ publishField: async () => {},
            acquireObservationContribution: async () => ({ contribution,
                filesystemReadAllowedPaths: new Set([directory]), release: async () => {} }),
        });
        try {
            await projection.reconcileLink({
                resource: { pluginId: 'acme.agent.fixture', agentLocalId: 'assistant', occurrenceId: 'generation-7', resourceKey: grouping.resourceKey },
                link: { sessionId: 'observation-seam', linkGeneration: 'link-1', linkKey: grouping.linkKey, linkedSource: identity },
                target: { qualifiedLinkIdentity: { v: 1, agent: { pluginId: 'acme.agent.fixture', localId: 'assistant' },
                    source: { kind: 'codexHome', contractVersion: 1 } }, linkGeneration: 'link-1' },
                demand: { passiveEvent: true, persistedPolicy: false, fallbackDemand: false },
            });
            await vi.waitFor(() => expect(requests[0]?.observation?.lifetime.aborted).toBe(false));
            const lifetime = requests[0]!.observation!.lifetime;
            // The facade retires each invocation signal after settlement. Native
            // facts must instead live with the physical observation demand.
            await vi.waitFor(() => expect(requests[0]!.signal.aborted).toBe(true));
            expect(lifetime.aborted).toBe(false);
            await projection.dispose();
            expect(lifetime.aborted).toBe(true);
            expect(retirement.signal.aborted).toBe(false);
        } finally { await projection.dispose(); retirement.abort(); await rm(directory, { recursive: true, force: true }); }
    });
    it('binds managed endpoint reads once on demand for each observation and reconciliation', async () => {
        const observeExactRead = vi.fn(async () => Object.freeze({
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: Object.freeze({ 'x-next-cursor': 'cursor-2' }),
            body: null,
        }));
        const reconcileExactRead = vi.fn(async () => Object.freeze({
            ok: true,
            status: 201,
            statusText: 'Created',
            headers: Object.freeze({}),
            body: null,
        }));
        const replacementRead = vi.fn(async () => Object.freeze({
            ok: true,
            status: 299,
            statusText: 'Replacement',
            headers: Object.freeze({}),
            body: null,
        }));
        let selectedRead: AgentExternalSessionsManagedEndpointRead = observeExactRead;
        const managedEndpointRead = vi.fn(async () => selectedRead);
        const observeRead = vi.fn();
        const reconcileRead = vi.fn();
        const retainedReads: AgentExternalSessionsManagedEndpointRead[] = [];
        const observation = createObservationContribution({
            acquire: async (request) => {
                expect(managedEndpointRead).not.toHaveBeenCalled();
                retainedReads.push(request.managedEndpointRead);
                observeRead(await request.managedEndpointRead({
                    pathAndQuery: '/global/event',
                    headers: { accept: 'text/event-stream' },
                }));
                selectedRead = replacementRead;
                await request.managedEndpointRead({ pathAndQuery: '/global/event' });
                expect(managedEndpointRead).toHaveBeenCalledOnce();
                return { dispose() {} };
            },
            reconcile: async (request) => {
                expect(managedEndpointRead).toHaveBeenCalledOnce();
                retainedReads.push(request.managedEndpointRead);
                reconcileRead(await request.managedEndpointRead({
                    pathAndQuery: '/session',
                }));
                selectedRead = replacementRead;
                await request.managedEndpointRead({ pathAndQuery: '/session' });
                expect(managedEndpointRead).toHaveBeenCalledTimes(2);
                return {
                    purpose: 'observation_evidence' as const,
                    outcomes: request.links.map(({ linkKey }) => ({
                        linkKey,
                        facts: [{
                            kind: 'retrieval_failed' as const,
                            evidenceClass: 'reconciliation' as const,
                            observedAtMs: 1,
                            axis: 'liveness' as const,
                        }],
                    })),
                };
            },
        });
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({ observation })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            managedEndpointRead,
            onDuplicate: vi.fn(),
        });
        const lease = registry.get('assistant')?.externalSessionObservation;
        if (!lease) throw new Error('Expected observation lease');
        const managedEndpointSource = Object.freeze({
            kind: 'opencode',
            baseUrl: 'http://127.0.0.1:4096',
        });

        const acquired = await lease.observeResource({
            resourceKey: 'resource-1',
            managedEndpointSource,
            signal: new AbortController().signal,
            emit() {},
            requestReconcile() {},
            requestTranscriptRefresh() {},
        });
        await acquired.dispose();
        const retainedObserveRead = retainedReads[0];
        if (!retainedObserveRead) throw new Error('Expected retained observe read');
        await expect(retainedObserveRead({ pathAndQuery: '/global/event' }))
            .rejects.toBe('disposed');
        expect(observeExactRead).toHaveBeenCalledTimes(2);
        expect(replacementRead).not.toHaveBeenCalled();
        selectedRead = reconcileExactRead;
        await lease.reconcileResource({
            purpose: 'observation_evidence',
            resourceKey: 'resource-1',
            links: [{
                linkKey: 'link-1',
                linkedSource: {
                    source: managedEndpointSource,
                    remoteSessionId: 'session-1',
                    linkData: {},
                },
            }],
            signal: new AbortController().signal,
        });
        const retainedReconcileRead = retainedReads[1];
        if (!retainedReconcileRead) throw new Error('Expected retained reconcile read');
        await expect(retainedReconcileRead({ pathAndQuery: '/session' }))
            .rejects.toBe('disposed');

        expect(observeRead).toHaveBeenCalledWith(expect.objectContaining({
            status: 200,
        }));
        expect(reconcileRead).toHaveBeenCalledWith(expect.objectContaining({
            status: 201,
        }));
        const admittedCustody = registry.readPluginSourceCustody('acme.agent.fixture');
        if (admittedCustody?.kind !== 'managed') throw new Error('Expected admitted managed fixture custody');
        expect(managedEndpointRead).toHaveBeenNthCalledWith(1, expect.objectContaining({
            identity: {
                pluginId: 'acme.agent.fixture',
                agentId: 'assistant',
                occurrenceId: registry.readPluginOccurrenceId('acme.agent.fixture'),
                contributionQualifiedId:
                    'acme.agent.fixture/agents/assistant',
                sourceCustody: {
                    kind: 'managed',
                    immutableGenerationId: admittedCustody.immutableGenerationId,
                    installSource: 'localPath',
                },
            },
            source: managedEndpointSource,
        }));
        expect(managedEndpointRead).toHaveBeenNthCalledWith(2, expect.objectContaining({
            source: managedEndpointSource,
        }));
        expect(observeExactRead).toHaveBeenCalledWith({
            pathAndQuery: '/global/event',
            headers: { accept: 'text/event-stream' },
        });
        expect(reconcileExactRead).toHaveBeenCalledWith({
            pathAndQuery: '/session',
        });
        expect(observeExactRead).toHaveBeenCalledTimes(2);
        expect(reconcileExactRead).toHaveBeenCalledTimes(2);
        expect(replacementRead).not.toHaveBeenCalled();
        expect(managedEndpointRead).toHaveBeenCalledTimes(2);
    });

    it('preserves a managed response above the former reconciliation byte cutoff', async () => {
        const responseCancelled = vi.fn();
        let pulls = 0;
        let releaseThirdPull: (() => void) | undefined;
        const exactRead = vi.fn(async () => Object.freeze({
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: Object.freeze({}),
            body: new ReadableStream<Uint8Array>({
                pull(controller) {
                    pulls += 1;
                    if (pulls === 1) {
                        controller.enqueue(new Uint8Array(262_144));
                        return;
                    }
                    if (pulls === 2) {
                        controller.enqueue(new Uint8Array(1));
                        return;
                    }
                    return new Promise<void>((resolve) => {
                        releaseThirdPull = resolve;
                    });
                },
                cancel(reason) {
                    responseCancelled(reason);
                    releaseThirdPull?.();
                },
            }),
        }));
        const reconcile = vi.fn(async (request: Parameters<
            NonNullable<AgentExternalSessionObservationContribution['reconcileResource']>
        >[0]) => {
            const response = await request.managedEndpointRead({ pathAndQuery: '/session' });
            const reader = response.body?.getReader();
            if (!reader) throw new Error('Expected managed endpoint response body');
            await reader.read();
            await reader.read();
            await reader.cancel();
            return {
                purpose: 'observation_evidence' as const,
                outcomes: request.links.map(({ linkKey }) => ({
                    linkKey,
                    facts: [{
                        kind: 'retrieval_failed' as const,
                        evidenceClass: 'reconciliation' as const,
                        observedAtMs: 1,
                        axis: 'liveness' as const,
                    }],
                })),
            };
        });
        const lease = (await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({
                observation: createObservationContribution({ reconcile }),
            })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            managedEndpointRead: vi.fn(async () => exactRead),
            onDuplicate: vi.fn(),
        })).get('assistant')?.externalSessionObservation;
        if (!lease) throw new Error('Expected observation lease');

        await expect(lease.reconcileResource({
            purpose: 'observation_evidence',
            resourceKey: 'resource-1',
            links: [{
                linkKey: 'link-1',
                linkedSource: {
                    source: { kind: 'opencode', baseUrl: 'http://127.0.0.1:4096' },
                    remoteSessionId: 'session-1',
                    linkData: {},
                },
            }],
            signal: new AbortController().signal,
        })).resolves.toMatchObject({
            purpose: 'observation_evidence',
            outcomes: [{ linkKey: 'link-1', facts: [{ kind: 'retrieval_failed' }] }],
        });

        expect(exactRead).toHaveBeenCalledWith({ pathAndQuery: '/session' });
        expect(responseCancelled).toHaveBeenCalledOnce();
        expect(reconcile).toHaveBeenCalledOnce();
    });

    it('accepts a managed response exactly at the finite reconciliation budget', async () => {
        const responseCancelled = vi.fn();
        const exactRead = vi.fn(async () => Object.freeze({
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: Object.freeze({}),
            body: new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new Uint8Array(262_144));
                    controller.close();
                },
                cancel: responseCancelled,
            }),
        }));
        const lease = (await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({
                observation: createObservationContribution({
                    reconcile: async (request) => {
                        const response = await request.managedEndpointRead({
                            pathAndQuery: '/session',
                        });
                        const reader = response.body?.getReader();
                        if (!reader) throw new Error('Expected managed endpoint response body');
                        while (!(await reader.read()).done) {
                            // Consume the exact-boundary response through the plugin-facing seam.
                        }
                        return {
                            purpose: 'observation_evidence' as const,
                            outcomes: request.links.map(({ linkKey }) => ({
                                linkKey,
                                facts: [{
                                    kind: 'retrieval_failed' as const,
                                    evidenceClass: 'reconciliation' as const,
                                    observedAtMs: 1,
                                    axis: 'liveness' as const,
                                }],
                            })),
                        };
                    },
                }),
            })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            managedEndpointRead: vi.fn(async () => exactRead),
            onDuplicate: vi.fn(),
        })).get('assistant')?.externalSessionObservation;
        if (!lease) throw new Error('Expected observation lease');

        await expect(lease.reconcileResource({
            purpose: 'observation_evidence',
            resourceKey: 'resource-1',
            links: [{
                linkKey: 'link-1',
                linkedSource: {
                    source: { kind: 'opencode', baseUrl: 'http://127.0.0.1:4096' },
                    remoteSessionId: 'session-1',
                    linkData: {},
                },
            }],
            signal: new AbortController().signal,
        })).resolves.toMatchObject({
            purpose: 'observation_evidence',
            outcomes: [{ linkKey: 'link-1' }],
        });

        expect(responseCancelled).not.toHaveBeenCalled();
    });

    it('leaves the managed event stream unbounded for long-lived observation', async () => {
        const responseCancelled = vi.fn();
        let observedBytes = 0;
        const exactRead = vi.fn(async () => Object.freeze({
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: Object.freeze({}),
            body: new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new Uint8Array(262_145));
                    controller.close();
                },
                cancel: responseCancelled,
            }),
        }));
        const lease = (await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({
                observation: createObservationContribution({
                    acquire: async (request) => {
                        const response = await request.managedEndpointRead({
                            pathAndQuery: '/global/event',
                        });
                        const reader = response.body?.getReader();
                        if (!reader) throw new Error('Expected managed endpoint response body');
                        for (;;) {
                            const result = await reader.read();
                            if (result.done) break;
                            observedBytes += result.value.byteLength;
                        }
                        return { dispose() {} };
                    },
                }),
            })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            managedEndpointRead: vi.fn(async () => exactRead),
            onDuplicate: vi.fn(),
        })).get('assistant')?.externalSessionObservation;
        if (!lease) throw new Error('Expected observation lease');

        const acquired = await lease.observeResource({
            resourceKey: 'resource-1',
            managedEndpointSource: { kind: 'opencode', baseUrl: 'http://127.0.0.1:4096' },
            signal: new AbortController().signal,
            emit() {},
            requestReconcile() {},
            requestTranscriptRefresh() {},
        });
        await acquired.dispose();

        expect(exactRead).toHaveBeenCalledWith({ pathAndQuery: '/global/event' });
        expect(observedBytes).toBe(262_145);
        expect(responseCancelled).not.toHaveBeenCalled();
    });

    it('settles retired observation while a managed endpoint bind ignores abort', async () => {
        vi.useFakeTimers();
        try {
            let settleBind!: (read: AgentExternalSessionsManagedEndpointRead) => void;
            let bindSignal: AbortSignal | undefined;
            let current = true;
            const retirement = new AbortController();
            const acquire = vi.fn(async (request: AgentExternalSessionObservationObserveResourceRequest) => {
                await request.managedEndpointRead({ pathAndQuery: '/global/event' });
                return { dispose() {} };
            });
            let bindStarted!: () => void;
            const binding = new Promise<void>((resolve) => { bindStarted = resolve; });
            const managedEndpointRead = vi.fn(({ signal }: { signal: AbortSignal }) => {
                bindSignal = signal;
                bindStarted();
                return new Promise<AgentExternalSessionsManagedEndpointRead>((resolve) => {
                    settleBind = resolve;
                });
            });
            const lease = (await createTargetAgentRuntimeRegistry({
                agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
                activationTargets: [target()],
                targetRegistrations: [observationRegistration({
                    observation: createObservationContribution({ acquire }),
                })],
                isOccurrenceCurrent: () => current,
                retirementSignal: retirement.signal,
                managedEndpointRead,
                onDuplicate: vi.fn(),
            })).get('assistant')?.externalSessionObservation;
            if (!lease) throw new Error('Expected observation lease');

            logger.flushSync();
            expect(vi.getTimerCount()).toBe(0);
            const acquisition = Promise.resolve(lease.observeResource({
                resourceKey: 'resource-1',
                managedEndpointSource: { kind: 'fixture' },
                signal: new AbortController().signal,
                emit() {},
                requestReconcile() {},
                requestTranscriptRefresh() {},
            }));
            void acquisition.catch(() => undefined);
            await binding;
            expect(managedEndpointRead).toHaveBeenCalledOnce();
            current = false;
            retirement.abort();

            expect(bindSignal?.aborted).toBe(true);
            expect(await readPromiseStateAfterMicrotasks(acquisition)).toBe('rejected');
            await expect(acquisition).rejects.toThrow(/retired generation/u);
            expect(acquire).toHaveBeenCalledOnce();
            expect(vi.getTimerCount()).toBe(0);

            const lateRead = vi.fn(async () => {
                throw new Error('Late managed endpoint read must remain unreachable');
            });
            settleBind(lateRead);
            await readPromiseStateAfterMicrotasks(acquisition);
            expect(lateRead).not.toHaveBeenCalled();
            expect(acquire).toHaveBeenCalledOnce();
            await expect(acquisition).rejects.toThrow(/retired generation/u);
            await expect(acquisition).rejects.toMatchObject({ code: 'unavailable', retryable: true });
        } finally {
            vi.useRealTimers();
        }
    });

    it('cancels reconciliation while a slow managed endpoint bind ignores abort', async () => {
        vi.useFakeTimers();
        try {
            let settleBind!: (read: AgentExternalSessionsManagedEndpointRead) => void;
            let bindSignal: AbortSignal | undefined;
            const caller = new AbortController();
            const reconcileResource = createObservationContribution().reconcileResource;
            const reconcile = vi.fn(async (request: Parameters<typeof reconcileResource>[0]) => {
                await request.managedEndpointRead({ pathAndQuery: '/session' });
                return reconcileResource(request);
            });
            let bindStarted!: () => void;
            const binding = new Promise<void>((resolve) => { bindStarted = resolve; });
            const managedEndpointRead = vi.fn(({ signal }: { signal: AbortSignal }) => {
                bindSignal = signal;
                bindStarted();
                return new Promise<AgentExternalSessionsManagedEndpointRead>((resolve) => {
                    settleBind = resolve;
                });
            });
            const lease = (await createTargetAgentRuntimeRegistry({
                agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
                activationTargets: [target()],
                targetRegistrations: [observationRegistration({
                    observation: createObservationContribution({ reconcile }),
                })],
                isOccurrenceCurrent: () => true,
                retirementSignal: new AbortController().signal,
                managedEndpointRead,
                onDuplicate: vi.fn(),
            })).get('assistant')?.externalSessionObservation;
            if (!lease) throw new Error('Expected observation lease');

            const reconciliation = Promise.resolve(lease.reconcileResource({
                purpose: 'observation_evidence',
                resourceKey: 'resource-1',
                links: [{
                    linkKey: 'link-1',
                    linkedSource: {
                        source: { kind: 'fixture' },
                        remoteSessionId: 'native-session',
                        linkData: {},
                    },
                }],
                signal: caller.signal,
            }));
            void reconciliation.catch(() => undefined);
            await binding;
            expect(managedEndpointRead).toHaveBeenCalledOnce();
            await vi.advanceTimersByTimeAsync(46_000);
            expect(await readPromiseStateAfterMicrotasks(reconciliation)).toBe('pending');
            caller.abort();

            expect(bindSignal?.aborted).toBe(true);
            expect(await readPromiseStateAfterMicrotasks(reconciliation)).toBe('rejected');
            await expect(reconciliation).rejects.toMatchObject({ code: 'cancelled' });
            expect(reconcile).toHaveBeenCalledOnce();
            expect(vi.getTimerCount()).toBe(0);

            const lateRead = vi.fn(async () => {
                throw new Error('Late managed endpoint read must remain unreachable');
            });
            settleBind(lateRead);
            await readPromiseStateAfterMicrotasks(reconciliation);
            expect(lateRead).not.toHaveBeenCalled();
            expect(reconcile).toHaveBeenCalledOnce();
            await expect(reconciliation).rejects.toMatchObject({ code: 'cancelled' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('fails closed when no retirement signal owns a generated runtime lease', async () => {
        await expect(createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [registration({
                factory: async () => ({
                    sessions: {
                        open: async () => ({
                            send: async () => ({ status: 'admitted' }),
                            watch: () => ({ dispose() {} }),
                            dispose() {},
                        }),
                    },
                }),
            })],
            isOccurrenceCurrent: () => true,
            onDuplicate: vi.fn(),
        } as never)).rejects.toThrow(/retirement signal/i);
    });

    it('leases a static ACP declaration as a native runtime that delegates only to the public composer', async () => {
        const open = vi.fn(async () => ({
            send: async () => ({ status: 'admitted' as const }),
            watch: () => ({ dispose() {} }),
            dispose() {},
        }));
        const transport = {
            kind: 'stdio' as const,
            executable: { kind: 'systemTool' as const, id: 'fixture-acp' },
        };
        const registry = await createDeclarativeAcpAgentRuntimeRegistry({
            agents: [{
                id: 'declarative-agent',
                identity: { pluginId: 'acme.declarative', localId: 'declarative-agent' },
                provenance: 'external',
                source: { kind: 'path' },
                definition: { kindVersion: 1, id: 'declarative-agent', ownedBackendIds: [] },
                richDefinition: {
                    provenance: 'external',
                    definition: {
                        id: 'declarative-agent',
                        title: 'Declarative Agent',
                        runtime: { kind: 'acp', transport },
                        primary: 'sessions',
                        capabilities: {
                            sessions: { open: ['create'], delivery: ['newTurn'], cancel: true },
                        },
                    },
                },
                pluginId: 'acme.declarative',
                sourceSpec: {
                    kind: 'path',
                    locator: '/plugins/acme.declarative',
                    trustPolicy: 'local_trusted',
                    installPolicy: 'link',
                    resolvedVersion: '2.3.4',
                },
            }],
            registered: new Map(),
            occurrenceId: 'generation-9',
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
        });

        const lease = registry.get('declarative-agent');
        expect(lease).toMatchObject({
            pluginId: 'acme.declarative',
            pluginVersion: '2.3.4',
            agentId: 'declarative-agent',
            occurrenceId: registry.readPluginOccurrenceId('acme.declarative'),
            hasPrimaryRuntime: true,
        });
        if (!lease?.hasPrimaryRuntime) throw new Error('Expected a primary Agent runtime lease');
        const runtime = await lease.createRuntime({ signal: new AbortController().signal });
        const request = { kind: 'create' as const, sessionId: 'host-session', cwd: '/tmp' };
        const context = {
            protocols: { acp: { open } },
        // Boundary fixture: this owner delegates only to the public protocol-composer surface.
        } as unknown as AgentSessionRuntimeContext;
        await runtime?.sessions?.open(request, context);

        expect(open).toHaveBeenCalledOnce();
        expect(open).toHaveBeenCalledWith(request, { transport });
        expect(runtime?.executionRuns).toBeUndefined();
    });

    it('composes a resume-only ACP list source and rejects a competing External Sessions owner', async () => {
        const pluginId = 'acme.declarative';
        const agentId = 'declarative-agent';
        const agent = {
            id: agentId,
            identity: { pluginId, localId: agentId },
            pluginId,
            provenance: 'external' as const,
            source: { kind: 'path' as const },
            definition: { kindVersion: 1 as const, id: agentId, ownedBackendIds: [] },
            richDefinition: {
                provenance: 'external' as const,
                definition: PluginContributesV2Schema.parse({ agents: [{
                    id: agentId,
                    title: 'Declarative Agent',
                    runtime: {
                        kind: 'acp',
                        transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture-acp' } },
                    },
                    primary: 'sessions',
                    capabilities: {
                        surfaces: ['externalSessions'],
                        sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
                    },
                    surfaces: { externalSession: { sources: [{
                        sourceKind: 'fixtureAcpSessions',
                        resumeOnly: true,
                        schema: { fields: [{ name: 'kind', kind: 'literal', value: 'fixtureAcpSessions' }] },
                        key: { segments: [{ kind: 'literal', value: 'fixtureAcpSessions' }] },
                        instances: [{ kind: 'default', constants: {} }],
                    }] } },
                }] }).agents[0]!,
            },
            sourceSpec: {
                kind: 'path' as const,
                locator: `/plugins/${pluginId}`,
                trustPolicy: 'local_trusted' as const,
                installPolicy: 'link' as const,
                resolvedVersion: '2.3.4',
            },
        };
        const common = {
            agents: [agent],
            occurrenceId: 'generation-9',
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
        };

        expect((await createDeclarativeAcpAgentRuntimeRegistry({
            ...common,
            registered: new Map(),
        })).get(agentId)?.externalSessions).toBeDefined();
        await expect(createDeclarativeAcpAgentRuntimeRegistry({
            ...common,
            registered: new Map([[agentId, {
                pluginId,
                pluginVersion: '2.3.4',
                agentId,
                localAgentId: agentId,
                occurrenceId: 'generation-9',
                immutableGenerationId: null,
                sourceCustody: {
                    kind: 'managed',
                    immutableGenerationId: 'fixture-custody:acme.declarative:generation-9',
                    installSource: 'localPath',
                },
                hasPrimaryRuntime: false,
                externalSessions: {} as never,
                retirementSignal: TEST_RETIREMENT_SIGNAL,
                isCurrent: () => true,
                createAgentRuntimeSurfaceInvocationContext: vi.fn(),
            }]]),
        })).rejects.toThrow(/competing External Sessions owners/);
    });

    it('fails closed when bypassed installed data declares resume-only sources without Session resume capability', async () => {
        const pluginId = 'acme.declarative';
        const agentId = 'declarative-agent';
        const registry = await createDeclarativeAcpAgentRuntimeRegistry({
            invalidOwnerInput: true,
            agents: [{
                id: agentId,
                identity: { pluginId, localId: agentId },
                pluginId,
                provenance: 'external',
                source: { kind: 'path' },
                definition: { kindVersion: 1, id: agentId, ownedBackendIds: [] },
                richDefinition: {
                    provenance: 'external',
                    // Deliberately not parsed through PluginContributesV2Schema: the
                    // host synthesis must fail closed against malformed installed
                    // data that bypassed manifest ingestion.
                    definition: {
                        id: agentId,
                        title: 'Declarative Agent',
                        runtime: {
                            kind: 'acp',
                            transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture-acp' } },
                        },
                        primary: 'sessions',
                        capabilities: {
                            surfaces: ['externalSessions'],
                            sessions: { open: ['create'], delivery: ['newTurn'], cancel: true },
                        },
                        surfaces: { externalSession: { sources: [{
                            sourceKind: 'fixtureAcpSessions',
                            resumeOnly: true,
                            schema: { fields: [{ name: 'kind', kind: 'literal', value: 'fixtureAcpSessions' }] },
                            key: { segments: [{ kind: 'literal', value: 'fixtureAcpSessions' }] },
                            instances: [{ kind: 'default', constants: {} }],
                        }] } },
                    },
                },
                sourceSpec: {
                    kind: 'path',
                    locator: `/plugins/${pluginId}`,
                    trustPolicy: 'local_trusted',
                    installPolicy: 'link',
                    resolvedVersion: '2.3.4',
                },
            }],
            registered: new Map(),
            occurrenceId: 'generation-9',
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
        });

        const lease = registry.get(agentId);
        expect(lease).toBeDefined();
        expect(lease?.externalSessions).toBeUndefined();
    });

    it('accepts a declarative Agent with an explicit qualified contribution identity', async () => {
        const definition = PluginContributesV2Schema.parse({
            agents: [{
                id: 'assistant/voice',
                title: 'Assistant Voice',
                runtime: {
                    kind: 'acp',
                    transport: {
                        kind: 'stdio',
                        executable: { kind: 'systemTool', id: 'fixture-acp' },
                    },
                },
                primary: 'sessions',
                capabilities: {
                    sessions: { open: ['create'], delivery: ['newTurn'], cancel: true },
                },
            }],
        }).agents[0]!;
        const routingId = 'acme.declarative/assistant/voice';
        const registry = await createDeclarativeAcpAgentRuntimeRegistry({
            agents: [{
                id: routingId,
                identity: { pluginId: 'acme.declarative', localId: 'assistant/voice' },
                pluginId: 'acme.declarative',
                provenance: 'external',
                source: { kind: 'path' },
                definition: { kindVersion: 1, id: 'assistant/voice', ownedBackendIds: [] },
                richDefinition: { provenance: 'external', definition },
                sourceSpec: {
                    kind: 'path',
                    locator: '/plugins/acme.declarative',
                    trustPolicy: 'local_trusted',
                    installPolicy: 'link',
                    resolvedVersion: '2.3.4',
                },
            }],
            registered: new Map(),
            occurrenceId: 'generation-9',
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
        });

        expect(registry.has(routingId)).toBe(true);
    });

    it('leases one manifest-joined factory with provider binding and canonical identity', async () => {
        const terminalPromptSubmitVerification = Object.freeze({
            shouldVerifyAfterSubmit: (promptText: string) => promptText.trim().length > 0,
            verifyAfterSubmit: ({ promptText, screenText }: Readonly<{
                promptText: string;
                screenText: string;
            }>) => screenText.includes(promptText),
        });
        const factory = vi.fn<AgentRuntimeFactory>(async () => ({
            sessions: {
                open: async () => ({
                    send: async () => ({ status: 'admitted' }),
                    watch: () => ({ dispose() {} }),
                    dispose() {},
                }),
            },
        }));
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [registration({ factory, terminalPromptSubmitVerification })],
            immutableGenerationIdsByPluginId: new Map([['acme.agent.fixture', 'immutable-generation-content-digest']]),
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });

        const lease = registry.get('assistant');
        const admittedCustody = registry.readPluginSourceCustody('acme.agent.fixture');
        if (admittedCustody?.kind !== 'managed') throw new Error('Expected admitted managed fixture custody');
        expect(lease).toMatchObject({
            pluginId: 'acme.agent.fixture',
            pluginVersion: '0.0.0',
            agentId: 'assistant',
            occurrenceId: registry.readPluginOccurrenceId('acme.agent.fixture'),
            immutableGenerationId: admittedCustody.immutableGenerationId,
            providerBinding: readAdmittedAgentRegistration(registry, 'acme.agent.fixture').providerBinding,
            hasPrimaryRuntime: true,
        });
        if (!lease?.hasPrimaryRuntime) throw new Error('Expected a primary Agent runtime lease');
        const verification = lease.terminalPromptSubmitVerification;
        if (!verification) throw new Error('Expected the admitted custom Agent prompt-verification option');
        expect(verification).toBe(readAdmittedAgentRegistration(registry, 'acme.agent.fixture').terminalPromptSubmitVerification);
        expect(verification.shouldVerifyAfterSubmit('hello')).toBe(true);
        expect(verification.shouldVerifyAfterSubmit('  ')).toBe(false);
        expect(verification.verifyAfterSubmit({ promptText: 'hello', screenText: 'hello' })).toBe(true);
        expect(verification.verifyAfterSubmit({ promptText: 'hello', screenText: 'not submitted' })).toBe(false);
        const signal = new AbortController().signal;
        const runtime = await lease.createRuntime({ signal });
        expect(factory).toHaveBeenCalledWith({
            plugin: { id: 'acme.agent.fixture', version: '0.0.0' },
            agent: { id: 'assistant' },
            signal: TEST_RETIREMENT_SIGNAL,
        });
        expect(runtime?.sessions).toBeDefined();
    });

    it('creates one direct Agent runtime for concurrent callers in the same generation', async () => {
        let releaseFactory!: () => void;
        const factoryEntered = new Promise<void>((resolve) => {
            releaseFactory = resolve;
        });
        const runtime = Object.freeze({
            sessions: Object.freeze({
                open: async () => ({
                    send: async () => ({ status: 'admitted' as const }),
                    watch: () => ({ dispose() {} }),
                    dispose() {},
                }),
            }),
        });
        const observedSignals: AbortSignal[] = [];
        const factory = vi.fn<AgentRuntimeFactory>(async (context) => {
            observedSignals.push(context.signal);
            await factoryEntered;
            return runtime;
        });
        const retirement = new AbortController();
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [registration({ factory })],
            isOccurrenceCurrent: () => !retirement.signal.aborted,
            retirementSignal: retirement.signal,
            onDuplicate: vi.fn(),
        });
        const lease = registry.get('assistant');
        if (!lease?.hasPrimaryRuntime) throw new Error('Expected a primary Agent runtime lease');
        const firstCaller = new AbortController();
        const secondCaller = new AbortController();

        const first = lease.createRuntime({ signal: firstCaller.signal });
        const second = lease.createRuntime({ signal: secondCaller.signal });
        await Promise.resolve();

        expect(factory).toHaveBeenCalledTimes(1);
        expect(observedSignals).toEqual([retirement.signal]);
        firstCaller.abort(new Error('first caller stopped waiting'));
        await expect(first).rejects.toThrow('first caller stopped waiting');
        releaseFactory();
        const secondRuntime = await second;
        const thirdRuntime = await lease.createRuntime({
            signal: new AbortController().signal,
        });
        expect(thirdRuntime).toBe(secondRuntime);
        expect(secondRuntime.sessions).toBe(runtime.sessions);
        expect(factory).toHaveBeenCalledTimes(1);
    });

    it('retains a direct runner factory binding without host-only lease fields', async () => {
        const host = createContributionRegistrationHost({
            pluginId: 'acme.agent.fixture',
            occurrenceId: 'generation-7',
            rights: [{
                family: 'agents',
                localId: 'assistant',
                target: { realm: 'daemon' },
                requiredFields: ['factory', 'sessionRunnerFactory'],
            }],
            isOccurrenceCurrent: () => true,
        });
        const factory: AgentRuntimeFactory = async () => ({
            sessions: {
                open: async () => ({
                    send: async () => ({ status: 'admitted' }),
                    watch: () => ({ dispose() {} }),
                    dispose() {},
                }),
            },
        });
        host.api.agents.register('assistant', factory, {
            sessionRunnerFactory: {
                module: './agent/runtime.js',
                export: 'createAssistantRuntime',
                runtimeApiVersion: 1,
            },
        });
        const [committed] = host.commit();
        if (committed?.family !== 'agents') {
            throw new Error('Expected an Agent runtime registration');
        }
        const locator = committed.value.sessionRunnerFactory;
        if (!locator) {
            throw new Error('Expected a session runner factory locator');
        }
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [{
                pluginId: 'acme.agent.fixture',
                occurrenceId: 'generation-7',
                registration: committed,
            }],
            immutableGenerationIdsByPluginId: new Map([
                ['acme.agent.fixture', 'immutable-generation-7'],
            ]),
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });
        const lease = registry.get('assistant');
        const admittedCustody = registry.readPluginSourceCustody('acme.agent.fixture');
        if (admittedCustody?.kind !== 'managed') throw new Error('Expected admitted managed fixture custody');

        if (!lease?.hasPrimaryRuntime) {
            throw new Error('Expected a primary Agent runtime lease');
        }
        expect(lease.sessionRunnerFactoryBinding).toEqual({
            v: 1,
            pluginId: 'acme.agent.fixture',
            pluginVersion: '0.0.0',
            agentId: 'assistant',
            localAgentId: 'assistant',
            sourceCustody: {
                kind: 'managed',
                immutableGenerationId: admittedCustody.immutableGenerationId,
                installSource: 'localPath',
            },
            locator,
            normalizedModulePath: 'agent/runtime.js',
            loadMode: 'immutable-js',
        });
        expect(lease).not.toHaveProperty('workflowRunRecordSessionOpen');
        expect(lease).not.toHaveProperty('issueRunnerExecutionGrant');
        expect(lease).not.toHaveProperty('manifestDigest');
    });

    it('takes a bundled factory binding from the published manifest without attesting trusted callback identity', async () => {
        // Package-boundary input, not a release build or checkout-custody override.
        const runtimeRoot = await mkdtemp(join(tmpdir(), 'happier-target-agent-bundled-'));
        let activation: Awaited<ReturnType<typeof activateContributionModule>> | undefined;
        try {
            const pluginId = 'happier.agent.fixture';
            const packageName = '@happier-dev/plugins-target-agent-fixture';
            const packageRoot = join(runtimeRoot, 'node_modules', '@happier-dev', 'plugins-target-agent-fixture');
            const publishedFactory = {
                localAgentId: 'assistant',
                locator: { module: './agent/a.mjs', export: 'createA', runtimeApiVersion: 1 as const },
                normalizedModulePath: '.happier-plugin/agent/a.mjs',
                loadMode: 'immutable-js' as const,
            };
            const registeredLocator = {
                module: './agent/b.mjs', export: 'createB', runtimeApiVersion: 1 as const,
            };
            const rawManifest = createPluginManifestV2Fixture({
                id: pluginId,
                runtime: { apiVersion: 1, agentFactories: [publishedFactory] },
                entrypoints: { daemon: './.happier-plugin/daemon.mjs' },
                contributes: { agents: [{
                    id: 'assistant', title: 'Fixture Agent', runtime: { kind: 'custom' }, primary: 'sessions',
                    capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                }] },
            });
            const ingested = ingestCanonicalPluginManifest(rawManifest, {
                manifestAuthority: 'bundled_first_party', sourceProvenance: 'registryCustodied',
            });
            if (!ingested.ok) throw new Error(ingested.diagnostics.map(({ message }) => message).join('\n'));
            const publishedTarget: ActivationTarget = {
                provenance: 'first_party', source: { kind: 'bundled' }, pluginId,
                manifestPath: join(packageRoot, '.happier-plugin', 'plugin.json'),
                daemonEntryPath: packageName, devDaemonEntryPath: null,
                sourceSpec: { kind: 'bundled', locator: packageName, trustPolicy: 'local_trusted', installPolicy: 'link' },
                manifest: ingested.manifest,
            };
            await mkdir(join(packageRoot, '.happier-plugin', 'agent'), { recursive: true });
            await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: packageName, version: '1.0.0', type: 'module' }));
            await writeFile(publishedTarget.manifestPath, JSON.stringify(rawManifest));
            const runtime = `({ sessions: { open: async () => ({
                send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose() {},
            }) } })`;
            await writeFile(join(packageRoot, '.happier-plugin', 'agent', 'a.mjs'), `export const createA = async () => ${runtime};\n`);
            await writeFile(join(packageRoot, '.happier-plugin', 'agent', 'b.mjs'), `export const createB = async () => ${runtime};\n`);
            await writeFile(join(packageRoot, '.happier-plugin', 'daemon.mjs'), `
                import { createB } from './agent/b.mjs';
                export function activate(api) {
                    api.agents.register('assistant', (...args) => createB(...args), { sessionRunnerFactory: ${JSON.stringify(registeredLocator)} });
                }
            `);
            const packaged = resolvePackagedBundledActivationPaths({
                runtimeRoot, activationTargets: [publishedTarget],
                metadata: [{ pluginId, packageName }], locators: [{ pluginId, manifest: rawManifest }],
            });
            const source = createBundledActivationSourceResolver({
                bundledPackageNames: [packageName], immutableArtifactPackageNames: [packageName],
                immutableArtifactEntryPathsByPackageName: packaged.entryPathsByPackageName,
                immutableArtifactRootPathsByPackageName: packaged.rootPathsByPackageName,
                packagedRuntime: { kind: 'cli_version_root', versionRootId: 'fixture-cli-version' },
                canImportFirstPartyPluginSource: () => false, repoRoot: join(runtimeRoot, 'no-source-checkout'),
            })(publishedTarget);
            if (!source?.sourceAuthority) throw new Error('Expected packaged activation source authority');
            const custody = resolvePluginSourceCustody(source.sourceAuthority);
            expect(custody.kind).toBe('bundled_first_party');
            const occurrenceId = 'bundled-fixture-occurrence';
            activation = await activateContributionModule({
                pluginId, manifestAuthority: 'bundled_first_party', occurrenceId, manifest: ingested.manifest,
                moduleNamespace: await source.load(), resolveRelativeModule: source.resolveRelativeModule,
                isOccurrenceCurrent: () => true,
            });
            expect(activation.status, JSON.stringify(activation.diagnostics)).toBe('active');
            expect(activation.validatedAgentSessionRunnerFactories).toEqual([{
                localAgentId: 'assistant', locator: registeredLocator,
                normalizedModulePath: '.happier-plugin/agent/b.mjs', loadMode: 'immutable-js',
            }]);
            const lease = createTargetAgentRuntimeRegistryProduction({
                agents: [{ id: 'assistant', pluginId }],
                activationTargets: [publishedTarget],
                targetRegistrations: activation.registrations.map((registration) => ({
                    pluginId, occurrenceId, registration,
                    ...(registration.family === 'agents'
                        ? { agentSessionRunnerFactory: activation!.validatedAgentSessionRunnerFactories.find((fact) => fact.localAgentId === registration.localId) }
                        : {}),
                })),
                readPluginOccurrenceId: (id) => id === pluginId ? occurrenceId : null,
                readPluginSourceCustody: (id) => id === pluginId ? custody : null,
                isOccurrenceCurrent: () => true,
                retirementSignal: TEST_RETIREMENT_SIGNAL,
                onDuplicate: vi.fn(),
            }).get('assistant');
            if (!lease?.hasPrimaryRuntime) throw new Error('Expected primary Agent lease');
            expect(lease.sessionRunnerFactoryBinding).toMatchObject({
                sourceCustody: custody,
                locator: publishedFactory.locator,
                normalizedModulePath: publishedFactory.normalizedModulePath,
            });
            const factoryBinding = lease.sessionRunnerFactoryBinding;
            if (!factoryBinding || !('locator' in factoryBinding)) throw new Error('Expected the published Agent factory binding');
            expect(factoryBinding.locator).not.toEqual(registeredLocator);
        } finally {
            await activation?.dispose();
            await rm(runtimeRoot, { recursive: true, force: true });
        }
    });

    it('leases an auxiliary-only External Sessions contribution without claiming primary runtime ownership', async () => {
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [externalSessionsRegistration()],
            immutableGenerationIdsByPluginId: new Map([
                ['acme.agent.fixture', 'immutable-generation-content-digest'],
            ]),
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });

        const admittedCustody = registry.readPluginSourceCustody('acme.agent.fixture');
        if (admittedCustody?.kind !== 'managed') throw new Error('Expected admitted managed fixture custody');
        expect(registry.get('assistant')).toMatchObject({
            pluginId: 'acme.agent.fixture',
            agentId: 'assistant',
            occurrenceId: registry.readPluginOccurrenceId('acme.agent.fixture'),
            immutableGenerationId: admittedCustody.immutableGenerationId,
            hasPrimaryRuntime: false,
        });
        expect(registry.get('assistant')?.externalSessions).toBeDefined();
        expect(registry.get('assistant')?.externalSessions).not.toBe(externalSessionsContribution);
        expect(registry.get('assistant')?.createRuntime).toBeUndefined();
    });

    it('leases a generation-bound auxiliary terminal contribution without claiming runtime ownership', async () => {
        let current = true;
        const resolveLaunch = vi.fn(async () => ({ argv: ['fixture-terminal'] }));
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [terminalRegistration({
                terminal: Object.freeze({ resolveLaunch }),
            })],
            isOccurrenceCurrent: () => current,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });
        const lease = registry.get('assistant');

        expect(lease).toMatchObject({ hasPrimaryRuntime: false });
        await expect(lease?.terminal?.resolveLaunch({
            sessionId: 'session-1',
            cwd: '/tmp/project',
            metadata: {},
            modelSelection: null,
        })).resolves.toEqual({ argv: ['fixture-terminal'] });
        current = false;
        await expect(lease?.terminal?.resolveLaunch({
            sessionId: 'session-1',
            cwd: '/tmp/project',
            metadata: {},
            modelSelection: null,
        })).rejects.toThrow(/retired generation/i);
    });

    it('binds the generic invocation ExecService into an External Sessions callback', async () => {
        const services = createUnavailablePluginServices();
        const createAgentInvocationServices = vi.fn(async (
            _params: Parameters<CreateAgentInvocationServices>[0],
        ) => services);
        let receivedRequest: Parameters<AgentExternalSessionsContribution['listCandidates']>[0] | undefined;
        const listCandidates = vi.fn<AgentExternalSessionsContribution['listCandidates']>(
            async (request) => {
                receivedRequest = request;
                return { ok: true, value: { candidates: [], nextCursor: null } };
            },
        );
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [{
                pluginId: 'acme.agent.fixture',
                occurrenceId: 'generation-7',
                registration: {
                    family: 'agents',
                    localId: 'assistant',
                    value: {
                        externalSessions: Object.freeze({
                            ...externalSessionsContribution,
                            listCandidates,
                        }),
                    },
                } as ContributionRuntimeRegistration,
            }],
            createAgentInvocationServices,
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });
        const externalSessions = registry.get('assistant')?.externalSessions;
        if (!externalSessions) throw new Error('Expected External Sessions lease');

        await expect(externalSessions.listCandidates({
            source: { kind: 'fixture' },
            maxItems: 50,
            maxSerializedBytes: 1_048_576,
            deadlineAtMs: Date.now() + 15_000,
            signal: new AbortController().signal,
        })).resolves.toEqual({
            ok: true,
            value: { candidates: [], nextCursor: null },
        });

        // The public invocation type gains this service with the owner change;
        // this narrow assertion makes the missing runtime wiring fail RED first.
        expect((receivedRequest as unknown as { exec?: unknown } | undefined)?.exec)
            .toBe(services.exec);
        expect(createAgentInvocationServices).toHaveBeenCalledOnce();
        if (!receivedRequest) throw new Error('Expected External Sessions callback request');
        expect(createAgentInvocationServices.mock.calls[0]?.[0].signal)
            .toBe(receivedRequest.signal);
    });

    it('leases observation beside the same auxiliary-only External Sessions identity and generation', async () => {
        const observation = createObservationContribution();
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({ observation })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });

        const lease = registry.get('assistant');
        expect(lease).toMatchObject({
            pluginId: 'acme.agent.fixture',
            agentId: 'assistant',
            occurrenceId: registry.readPluginOccurrenceId('acme.agent.fixture'),
            hasPrimaryRuntime: false,
        });
        expect(lease?.externalSessions).toBeDefined();
        expect(lease?.externalSessionObservation).toBeDefined();
        expect(lease?.externalSessionObservation).not.toBe(observation);
        expect(lease?.createRuntime).toBeUndefined();
    });

    it('carries one hook contribution on the same generation-owned External Sessions lease', async () => {
        const contribution = createExternalSessionHooksContribution();
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{
                id: 'assistant',
                identity: { pluginId: 'acme.agent.fixture', localId: 'assistant' },
                pluginId: 'acme.agent.fixture',
            }],
            activationTargets: [target()],
            targetRegistrations: [externalSessionHooksRegistration({ contribution })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });

        const lease = registry.get('assistant');
        expect(lease?.externalSessions).toBeDefined();
        expect(lease?.externalSessionHooks).toBeDefined();
        expect(lease?.externalSessionHooks).not.toBe(contribution);
        expect(lease?.externalSessionHooks?.installationVariants)
            .toBe(readAdmittedAgentRegistration(registry, 'acme.agent.fixture').externalSessionHooks?.installationVariants);
    });

    it('preserves a caller deadline beyond 15 seconds for hook installation', async () => {
        vi.useFakeTimers();
        const contribution = createExternalSessionHooksContribution();
        const resolveInstallation: AgentExternalSessionHooksContribution['resolveInstallation'] = async (request, context) => {
            await new Promise<void>((resolve) => setTimeout(resolve, 46_000));
            return await contribution.resolveInstallation(request, context);
        };
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [externalSessionHooksRegistration({ contribution: createExternalSessionHooksContribution({ resolveInstallation }) })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });
        const hooks = registry.get('assistant')?.externalSessionHooks;
        if (!hooks) throw new Error('Expected hook lease');
        try {
            const result = hooks.resolveInstallation({ ...resolveInstallationRequest(new AbortController().signal), deadlineAtMs: Date.now() + 60_000 });
            void result.catch(() => undefined);
            await vi.advanceTimersByTimeAsync(46_000);
            await expect(result).resolves.toMatchObject({ ok: true });
        } finally {
            vi.useRealTimers();
        }
    });

    it('passes the canonical composed invocation context only to resolveInstallation', async () => {
        let receivedContext: PluginInvocationContext | undefined;
        let receivedRequestSignal: AbortSignal | undefined;
        const resolveInstallation = vi.fn<AgentExternalSessionHooksContribution['resolveInstallation']>(
            async (request, context) => {
                receivedRequestSignal = request.signal;
                receivedContext = context;
                return {
                    ok: true,
                    value: {
                        kind: 'supported',
                        variantId: 'fixture-variant',
                        targets: [{
                            targetId: 'settings',
                            absolutePath: '/var/lib/arbitrary-agent/settings.json',
                        }],
                        readiness: { kind: 'ready' },
                    },
                };
            },
        );
        const mapHookEvent = vi.fn<AgentExternalSessionHooksContribution['mapHookEvent']>(
            async () => ({
                ok: true,
                value: { kind: 'ignored' },
            }),
        );
        const services = createUnavailablePluginServices();
        const createAgentInvocationServices = vi.fn(async () => services);
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{
                id: 'assistant',
                identity: { pluginId: 'acme.agent.fixture', localId: 'assistant' },
                pluginId: 'acme.agent.fixture',
            }],
            activationTargets: [target()],
            targetRegistrations: [externalSessionHooksRegistration({
                contribution: createExternalSessionHooksContribution({
                    resolveInstallation,
                    mapHookEvent,
                }),
            })],
            createAgentInvocationServices,
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });
        const externalSessionHooks = registry.get('assistant')?.externalSessionHooks;
        if (!externalSessionHooks) throw new Error('Expected hook lease');

        const approvalContext = { surface: 'agent', runtimeAccountId: 'requester-account',
            externalActionTarget: { kind: 'machine', machineId: 'installed-machine' } } as const;
        await externalSessionHooks.resolveInstallation(
            resolveInstallationRequest(new AbortController().signal),
            approvalContext,
        );

        expect(receivedContext).toMatchObject({
            plugin: { id: 'acme.agent.fixture', version: '0.0.0' },
            contribution: {
                id: 'assistant',
                qualifiedId: 'acme.agent.fixture/agents/assistant',
            },
            surface: 'agent',
            invokedAtMs: expect.any(Number),
        });
        expect(receivedContext?.signal).toBe(receivedRequestSignal);
        expect(receivedContext?.services).toBe(services);
        expect(createAgentInvocationServices).toHaveBeenCalledWith(
            expect.objectContaining({
                pluginId: 'acme.agent.fixture',
                pluginVersion: '0.0.0',
                agentId: 'assistant',
                occurrenceId: registry.readPluginOccurrenceId('acme.agent.fixture'),
                cwd: process.cwd(),
                signal: receivedRequestSignal,
                approvalContext,
                isOccurrenceCurrent: expect.any(Function),
            }),
        );

        await externalSessionHooks.mapHookEvent({
            signal: new AbortController().signal,
            deadlineAtMs: Date.now() + 500,
            maxSerializedBytes: 65_536,
            installationIdentity: 'installation-1',
            variantId: 'fixture-variant',
            eventId: 'session-start',
            observedAtMs: Date.now(),
            nativePayload: {},
        });
        expect(mapHookEvent.mock.calls[0]).toHaveLength(1);
        expect(createAgentInvocationServices).toHaveBeenCalledOnce();
    });

    it.each(['cancelled', 'retired'] as const)(
        'fences hook callback settlement after the invocation is %s',
        async (terminal) => {
            let settle!: () => void;
            const callbackSettled = new Promise<void>((resolve) => {
                settle = resolve;
            });
            const resolveInstallation = vi.fn(async () => {
                await callbackSettled;
                return {
                    ok: true as const,
                    value: {
                        kind: 'supported' as const,
                        variantId: 'fixture-variant',
                        targets: [{
                            targetId: 'settings',
                            absolutePath: '/var/lib/arbitrary-agent/settings.json',
                        }],
                        readiness: { kind: 'ready' as const },
                    },
                };
            });
            let current = true;
            const retirement = new AbortController();
            const registry = await createTargetAgentRuntimeRegistry({
                agents: [{
                    id: 'assistant',
                    identity: { pluginId: 'acme.agent.fixture', localId: 'assistant' },
                    pluginId: 'acme.agent.fixture',
                }],
                activationTargets: [target()],
                targetRegistrations: [externalSessionHooksRegistration({
                    contribution: createExternalSessionHooksContribution({ resolveInstallation }),
                })],
                isOccurrenceCurrent: () => current,
                retirementSignal: retirement.signal,
                onDuplicate: vi.fn(),
            });
            const externalSessionHooks = registry.get('assistant')?.externalSessionHooks;
            if (!externalSessionHooks) throw new Error('Expected hook lease');
            const caller = new AbortController();
            const invocation = externalSessionHooks.resolveInstallation(
                resolveInstallationRequest(caller.signal),
            );
            await vi.waitFor(() => {
                expect(resolveInstallation).toHaveBeenCalledOnce();
            });

            if (terminal === 'cancelled') {
                caller.abort();
            } else {
                current = false;
                retirement.abort();
            }
            await expect(invocation).rejects.toThrow(
                terminal === 'cancelled' ? /cancelled/u : /retired generation/u,
            );
            settle();
            await Promise.resolve();
            await Promise.resolve();
        },
    );

    it('rejects malformed hook callback input and output at the occurrence boundary', async () => {
        const mapHookEvent = vi.fn<AgentExternalSessionHooksContribution['mapHookEvent']>();
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [externalSessionHooksRegistration({
                contribution: createExternalSessionHooksContribution({ mapHookEvent }),
            })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });
        const externalSessionHooks = registry.get('assistant')?.externalSessionHooks;
        if (!externalSessionHooks) throw new Error('Expected hook lease');
        const request = {
            signal: new AbortController().signal,
            deadlineAtMs: Date.now() + 15_000,
            maxSerializedBytes: 65_536,
            installationIdentity: 'installation-1',
            variantId: 'fixture-variant',
            eventId: 'session-start',
            observedAtMs: Date.now(),
            nativePayload: {},
        };

        // Simulate malformed native data before the SDK boundary, bypassing its TS type.
        await expect(externalSessionHooks.mapHookEvent({ ...request, nativePayload: { invalid: undefined } as never }))
            .rejects.toThrow(/nativePayload/u);
        expect(mapHookEvent).not.toHaveBeenCalled();

        // Simulate a vendor returning an undeclared mapper result.
        mapHookEvent.mockResolvedValueOnce({ ok: true, value: { kind: 'malformed' } } as never);
        await expect(externalSessionHooks.mapHookEvent(request)).rejects.toThrow(/mapHookEvent/u);
    });

    it('enforces the caller serialized-result ceiling after callback validation', async () => {
        const resolveInstallation = vi.fn(async () => ({
            ok: true as const,
            value: {
                kind: 'supported' as const,
                variantId: 'x'.repeat(512),
                targets: [{
                    targetId: 'settings',
                    absolutePath: '/var/lib/arbitrary-agent/settings.json',
                }],
                readiness: { kind: 'ready' as const },
            },
        }));
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [externalSessionHooksRegistration({
                contribution: createExternalSessionHooksContribution({ resolveInstallation }),
            })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });
        const externalSessionHooks = registry.get('assistant')?.externalSessionHooks;
        if (!externalSessionHooks) throw new Error('Expected hook lease');
        const request = {
            ...resolveInstallationRequest(new AbortController().signal),
            maxSerializedBytes: 256,
        };

        await expect(externalSessionHooks.resolveInstallation(request))
            .rejects.toThrow(/serialized-byte limit/u);
        expect(resolveInstallation).toHaveBeenCalledOnce();
    });

    it('does not invoke a hook callback after its admitted deadline', async () => {
        const resolveInstallation = vi.fn(async () => ({
            ok: true as const,
            value: {
                kind: 'supported' as const,
                variantId: 'fixture-variant',
                targets: [{
                    targetId: 'settings',
                    absolutePath: '/var/lib/arbitrary-agent/settings.json',
                }],
                readiness: { kind: 'ready' as const },
            },
        }));
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [externalSessionHooksRegistration({
                contribution: createExternalSessionHooksContribution({ resolveInstallation }),
            })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });
        const externalSessionHooks = registry.get('assistant')?.externalSessionHooks;
        if (!externalSessionHooks) throw new Error('Expected hook lease');
        const request = {
            ...resolveInstallationRequest(new AbortController().signal),
            deadlineAtMs: Date.now() - 1,
        };

        await expect(externalSessionHooks.resolveInstallation(request))
            .rejects.toThrow(/timed out/u);
        expect(resolveInstallation).not.toHaveBeenCalled();
    });

    it('carries primary runtime and External Sessions fields on the same Agent lease', async () => {
        const factory: AgentRuntimeFactory = async () => ({
            sessions: {
                open: async () => ({
                    send: async () => ({ status: 'admitted' }),
                    watch: () => ({ dispose() {} }),
                    dispose() {},
                }),
            },
        });
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [{
                pluginId: 'acme.agent.fixture',
                occurrenceId: 'generation-7',
                registration: {
                    family: 'agents',
                    localId: 'assistant',
                    value: { factory, externalSessions: externalSessionsContribution },
                } as ContributionRuntimeRegistration,
            }],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });

        expect(registry.get('assistant')?.externalSessions).toBeDefined();
        expect(registry.get('assistant')?.externalSessions).not.toBe(externalSessionsContribution);
        expect(registry.get('assistant')?.hasPrimaryRuntime).toBe(true);
        expect(registry.get('assistant')?.createRuntime).toBeTypeOf('function');
    });

    it('opens the same Agent through its retained Cloud factory or host ACP according to the admitted descriptor', async () => {
        const pluginId = 'acme.cloud-acp';
        const agentId = `${pluginId}/fixture`;
        const runtime = {
            kind: 'acp', cloud: true, transport: { kind: 'tcp', host: '127.0.0.1', port: 4242 },
        } as const;
        const agent = {
            id: agentId, pluginId, identity: { pluginId, localId: 'fixture' },
            provenance: 'external', source: { kind: 'path' },
            definition: { kindVersion: 1, id: agentId, ownedBackendIds: [] },
            richDefinition: {
                provenance: 'external',
                definition: {
                    id: 'fixture', title: 'Cloud fixture', primary: 'sessions', runtime,
                    capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                },
            },
        } satisfies Parameters<typeof createDeclarativeAcpAgentRuntimeRegistry>[0]['agents'][number];
        const signal = TEST_RETIREMENT_SIGNAL;
        const factory: AgentRuntimeFactory = async () => ({
            sessions: {
                resolveRetainedSourceDescriptor: () => ({ v: 1, agentId, agent: { source: 'cloud' } }),
                async open(request) {
                    if (request.runtimeDescriptorV1?.agent.source !== 'cloud') throw new Error('Unselected cloud factory');
                    return { runtimeDescriptorV1: request.runtimeDescriptorV1,
                        async send() { return { status: 'admitted' }; },
                        watch() { return { dispose() {} }; },
                        dispose() {},
                    };
                },
            },
        });
        const registered = await createTargetAgentRuntimeRegistry({
            agents: [agent], activationTargets: [target(pluginId)],
            targetRegistrations: [registration({ pluginId, localId: 'fixture', factory })],
            isOccurrenceCurrent: () => true, retirementSignal: signal, onDuplicate: vi.fn(),
        });
        const registry = await createDeclarativeAcpAgentRuntimeRegistry({
            agents: [agent], registered, admittedFixture: registered.fixture,
            isOccurrenceCurrent: () => true, retirementSignal: signal,
        });
        const lease = registry.get(agentId);
        if (!lease?.hasPrimaryRuntime) throw new Error('Expected a composed Agent runtime');
        expect(lease.providerBinding).toBeDefined();
        expect(lease.sessionRunnerFactoryBinding).toHaveProperty('locator');
        const sessions = (await lease.createRuntime({ signal })).sessions!;
        const descriptor = sessions.resolveRetainedSourceDescriptor?.({
            kind: 'provider_session.v1', source: 'cloud', savedEnvironmentId: 'project',
        });
        expect(descriptor).toEqual({ v: 1, agentId, agent: { source: 'cloud' } });
        const services = createUnavailablePluginServices();
        const fixture = createAcpSessionRuntimeContextFixture({ agent: agent.richDefinition.definition,
            pluginId, sessionId: 'session', directory: tmpdir(), signal, services,
            protocols: createPublicAcpRuntimeProtocols({ pluginId, agentId, signal, isCurrent: () => true, services }),
        });
        try {
            const request = { sessionId: 'session', cwd: tmpdir(), kind: 'create' } as const;
            await expect(sessions.open(request, fixture.context)).rejects.not.toThrow('Unselected cloud factory');
            await expect(sessions.open({ ...request, runtimeDescriptorV1: descriptor }, fixture.context))
                .resolves.toMatchObject({ runtimeDescriptorV1: descriptor });
        } finally {
            await fixture.dispose();
        }
    });

    it('merges a declarative ACP primary runtime into the same-plugin External Sessions lease', async () => {
        const pluginId = 'acme.declarative';
        const agentId = 'declarative-agent';
        let activationCurrent = true;
        let registryCurrent = true;
        const transport = {
            kind: 'stdio' as const,
            executable: { kind: 'systemTool' as const, id: 'fixture-acp' },
        };
        const agent = {
            id: agentId,
            identity: { pluginId, localId: agentId },
            provenance: 'external' as const,
            source: { kind: 'path' as const },
            definition: { kindVersion: 1 as const, id: agentId, ownedBackendIds: [] },
            richDefinition: {
                provenance: 'external' as const,
                definition: {
                    id: agentId,
                    title: 'Declarative Agent',
                    runtime: { kind: 'acp' as const, transport },
                    primary: 'sessions' as const,
                    capabilities: {
                        sessions: { open: ['create' as const], delivery: ['newTurn' as const], cancel: true },
                    },
                },
            },
            pluginId,
            sourceSpec: {
                kind: 'path' as const,
                locator: `/plugins/${pluginId}`,
                trustPolicy: 'local_trusted' as const,
                installPolicy: 'link' as const,
                resolvedVersion: '2.3.4',
            },
        };
        const observation = createObservationContribution();
        const externalSessionHooks = createExternalSessionHooksContribution();
        const externalSessionTakeover: AgentExternalSessionTakeoverContribution =
            Object.freeze({
                resolveLaunch: async () => ({
                    ok: true as const,
                    value: {},
                }),
            });
        const terminal: AgentTerminalSurface = Object.freeze({
            resolveLaunch: async () => ({ argv: ['declarative-terminal'] }),
        });
        const invocationServices = createUnavailablePluginServices();
        const createAgentInvocationServices = vi.fn(async () => invocationServices);
        const auxiliaryRetirement = new AbortController();
        const registered = await createTargetAgentRuntimeRegistry({
            agents: [{ id: agentId, pluginId }],
            activationTargets: [target(pluginId)],
            targetRegistrations: [observationRegistration({
                pluginId,
                localId: agentId,
                observation,
                externalSessionHooks,
                externalSessionTakeover,
                terminal,
            })],
            isOccurrenceCurrent: () => activationCurrent,
            retirementSignal: auxiliaryRetirement.signal,
            createAgentInvocationServices,
            onDuplicate: vi.fn(),
        });

        const registry = await createDeclarativeAcpAgentRuntimeRegistry({
            agents: [agent],
            registered,
            admittedFixture: registered.fixture,
            occurrenceId: 'generation-9',
            isOccurrenceCurrent: () => registryCurrent,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            createAgentInvocationServices,
        });

        const lease = registry.get(agentId);
        expect(lease).toMatchObject({
            pluginId,
            agentId,
            hasPrimaryRuntime: true,
        });
        expect(lease?.externalSessions).toBe(registered.get(agentId)?.externalSessions);
        expect(lease?.externalSessionObservation)
            .toBe(registered.get(agentId)?.externalSessionObservation);
        expect(lease?.externalSessionHooks)
            .toBe(registered.get(agentId)?.externalSessionHooks);
        expect(lease?.externalSessionTakeover)
            .toBe(registered.get(agentId)?.externalSessionTakeover);
        // The declarative primary adds its own currentness boundary, so the
        // terminal facet is deliberately re-bound rather than retained by
        // object identity like the already generation-bounded Session facets.
        expect(lease?.terminal).not.toBe(registered.get(agentId)?.terminal);
        await expect(lease?.terminal?.resolveLaunch({
            sessionId: 'session-1',
            cwd: '/tmp/declarative-agent',
            metadata: {},
            modelSelection: null,
        })).resolves.toEqual({
            argv: ['declarative-terminal'],
        });
        const invocationContext = await lease?.createAgentRuntimeSurfaceInvocationContext({
            cwd: '/tmp/declarative-agent',
            happierSessionId: 'happier-session-1',
        });
        expect(invocationContext?.services).toBe(invocationServices);
        expect(createAgentInvocationServices).toHaveBeenCalledWith(
            expect.objectContaining({
                pluginId,
                agentId,
                cwd: '/tmp/declarative-agent',
            }),
        );
        if (!lease?.hasPrimaryRuntime) throw new Error('Expected a primary Agent runtime lease');
        const runtime = await lease.createRuntime({ signal: new AbortController().signal });
        expect(runtime.sessions).toBeDefined();
        const disposeWatch = vi.fn();
        const reconciler = createExternalSessionObservationReconciler({
            acquireObserver: async () => ({ dispose() {} }),
            watchFile: () => disposeWatch,
        });
        await reconciler.reconcileLink({
            resource: {
                pluginId,
                agentLocalId: agentId,
                occurrenceId: lease.occurrenceId,
                resourceKey: 'resource-1',
                retirementSignal: lease.retirementSignal,
            },
            link: {
                sessionId: 'session-1',
                linkGeneration: 'link-generation-1',
                linkKey: 'link-1',
                linkedSource: {
                    source: { kind: 'fixture' },
                    remoteSessionId: 'native-session-1',
                    linkData: {},
                },
                changeObservation: 'watch_file_changes',
                watchFileChanges: { files: ['/tmp/declarative-agent-session.jsonl'] },
            },
            demand: {
                passiveEvent: true,
                persistedPolicy: false,
                fallbackDemand: false,
            },
            onFacts() {},
        });
        activationCurrent = false;
        auxiliaryRetirement.abort();
        await Promise.resolve();
        expect(disposeWatch).toHaveBeenCalledOnce();
        expect(lease.retirementSignal).toBe(auxiliaryRetirement.signal);
        await reconciler.dispose();
        expect(disposeWatch).toHaveBeenCalledOnce();
        expect(lease.isCurrent()).toBe(false);
        await expect(lease.createRuntime({ signal: new AbortController().signal }))
            .rejects.toThrow(/retired generation/i);
        activationCurrent = true;
        registryCurrent = false;
        expect(lease.isCurrent()).toBe(false);
    });

    it('settles retirement-bound observation before a non-cooperative late acquisition and disposes it once', async () => {
        vi.useFakeTimers();
        try {
            let settle!: (disposable: Readonly<{ dispose(): void }>) => void;
            let observedSignal: AbortSignal | undefined;
            let emit: ((event: never) => void) | undefined;
            let requestReconcile: AgentExternalSessionObservationObserveResourceRequest['requestReconcile'] | undefined;
            let requestTranscriptRefresh: AgentExternalSessionObservationObserveResourceRequest['requestTranscriptRefresh'] | undefined;
            let markEntered!: () => void;
            const entered = new Promise<void>((resolve) => {
                markEntered = resolve;
            });
            const dispose = vi.fn();
            const observation = createObservationContribution({
                acquire: ({
                    signal,
                    emit: emitValue,
                    requestReconcile: requestReconcileValue,
                    requestTranscriptRefresh: requestTranscriptRefreshValue,
                }) => {
                    observedSignal = signal;
                    emit = emitValue;
                    requestReconcile = requestReconcileValue;
                    requestTranscriptRefresh = requestTranscriptRefreshValue;
                    markEntered();
                    return new Promise((resolve) => {
                        settle = resolve;
                    });
                },
            });
            const retirement = new AbortController();
            let current = true;
            const publish = vi.fn();
            const reconcile = vi.fn();
            const refresh = vi.fn();
            const registry = await createTargetAgentRuntimeRegistry({
                agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
                activationTargets: [target()],
                targetRegistrations: [observationRegistration({ observation })],
                isOccurrenceCurrent: () => current,
                retirementSignal: retirement.signal,
                onDuplicate: vi.fn(),
            });
            const lease = registry.get('assistant');
            if (!lease?.externalSessionObservation) throw new Error('Expected observation lease');

            logger.flushSync();
            expect(vi.getTimerCount()).toBe(0);

            const acquisition = lease.externalSessionObservation.observeResource({
                resourceKey: 'resource-1',
                signal: new AbortController().signal,
                emit: publish,
                requestReconcile: reconcile,
                requestTranscriptRefresh: refresh,
            });
            await entered;
            requestReconcile?.('native-session-1', { accountingInferenceId: 'paid-message-1' });
            requestTranscriptRefresh?.('link-1', 'native-session-1', { accounting: false });
            expect(reconcile).toHaveBeenCalledExactlyOnceWith('native-session-1', { accountingInferenceId: 'paid-message-1' });
            expect(refresh).toHaveBeenCalledExactlyOnceWith('link-1', 'native-session-1', { accounting: false });
            current = false;
            retirement.abort();
            expect(observedSignal?.aborted).toBe(true);
            emit?.({} as never);
            requestReconcile?.();
            requestTranscriptRefresh?.('link-1');
            expect(publish).not.toHaveBeenCalled();
            expect(reconcile).toHaveBeenCalledOnce();
            expect(refresh).toHaveBeenCalledOnce();

            expect(await readPromiseStateAfterMicrotasks(acquisition)).toBe('rejected');
            expect(vi.getTimerCount()).toBe(0);
            settle({ dispose });
            await expect(acquisition).rejects.toThrow(/retired generation/u);
            await Promise.resolve();
            expect(dispose).toHaveBeenCalledOnce();
            retirement.abort();
            expect(dispose).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it('settles caller-cancelled observation without waiting for the plugin and releases listeners and deadline', async () => {
        vi.useFakeTimers();
        try {
            let settle!: (disposable: Readonly<{ dispose(): void }>) => void;
            let observedSignal: AbortSignal | undefined;
            let markEntered!: () => void;
            const entered = new Promise<void>((resolve) => {
                markEntered = resolve;
            });
            const dispose = vi.fn();
            const caller = new AbortController();
            const retirement = new AbortController();
            const callerRemove = vi.spyOn(caller.signal, 'removeEventListener');
            const retirementRemove = vi.spyOn(retirement.signal, 'removeEventListener');
            const observation = createObservationContribution({
                acquire: ({ signal }) => {
                    observedSignal = signal;
                    markEntered();
                    return new Promise((resolve) => {
                        settle = resolve;
                    });
                },
            });
            const lease = (await createTargetAgentRuntimeRegistry({
                agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
                activationTargets: [target()],
                targetRegistrations: [observationRegistration({ observation })],
                isOccurrenceCurrent: () => true,
                retirementSignal: retirement.signal,
                onDuplicate: vi.fn(),
            })).get('assistant')?.externalSessionObservation;
            if (!lease) throw new Error('Expected observation lease');

            logger.flushSync();
            expect(vi.getTimerCount()).toBe(0);

            const acquisition = lease.observeResource({
                resourceKey: 'resource-1',
                signal: caller.signal,
                emit() {},
                requestReconcile() {},
                requestTranscriptRefresh() {},
            });
            await entered;
            caller.abort();

            expect(observedSignal?.aborted).toBe(true);
            expect(await readPromiseStateAfterMicrotasks(acquisition)).toBe('rejected');
            expect(callerRemove).toHaveBeenCalled();
            expect(retirementRemove).toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);

            settle({ dispose });
            await expect(acquisition).rejects.toThrow(/cancelled/u);
            await Promise.resolve();
            expect(dispose).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it('preserves slow reconciliation until caller cancellation and ignores its late result', async () => {
        vi.useFakeTimers();
        let settle!: (
            result: Awaited<
                ReturnType<AgentExternalSessionObservationContribution['reconcileResource']>
            >,
        ) => void;
        const caller = new AbortController();
        const retirement = new AbortController();
        const callerRemove = vi.spyOn(caller.signal, 'removeEventListener');
        const retirementRemove = vi.spyOn(retirement.signal, 'removeEventListener');
        const observation = createObservationContribution({
            reconcile: () => new Promise((resolve) => {
                settle = resolve;
            }),
        });
        const lease = (await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({ observation })],
            isOccurrenceCurrent: () => true,
            retirementSignal: retirement.signal,
            onDuplicate: vi.fn(),
        })).get('assistant')?.externalSessionObservation;
        if (!lease) throw new Error('Expected observation lease');

        const reconciliation = lease.reconcileResource({
            purpose: 'observation_evidence',
            resourceKey: 'resource-1',
            links: [{
                linkKey: 'link-1',
                linkedSource: {
                    source: { kind: 'fixture' },
                    remoteSessionId: 'native-session',
                    linkData: {},
                },
            }],
            signal: caller.signal,
        });
        await vi.advanceTimersByTimeAsync(46_000);
        expect(await readPromiseStateAfterMicrotasks(reconciliation)).toBe('pending');
        caller.abort();

        expect(await readPromiseStateAfterMicrotasks(reconciliation)).toBe('rejected');
        await expect(reconciliation).rejects.toMatchObject({ code: 'cancelled' });
        expect(callerRemove).toHaveBeenCalled();
        expect(retirementRemove).toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);

        settle({
            purpose: 'observation_evidence',
            outcomes: [{
                linkKey: 'link-1',
                facts: [{
                    kind: 'turn_phase',
                    evidenceClass: 'agent_native',
                    value: 'working',
                    observedAtMs: 1,
                    expiresAtMs: 2,
                }],
            }],
        });
        await Promise.resolve();
        await expect(reconciliation).rejects.toMatchObject({ code: 'cancelled' });
        vi.useRealTimers();
    });

    it('lets reconciler teardown finish before a non-cooperative observation settles and disposes the late observer once', async () => {
        vi.useFakeTimers();
        try {
            let settle!: (disposable: Readonly<{ dispose(): void }>) => void;
            let markStarted!: () => void;
            const started = new Promise<void>((resolve) => {
                markStarted = resolve;
            });
            const dispose = vi.fn();
            const observation = createObservationContribution({
                acquire: () => {
                    markStarted();
                    return new Promise((resolve) => {
                        settle = resolve;
                    });
                },
            });
            const lease = (await createTargetAgentRuntimeRegistry({
                agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
                activationTargets: [target()],
                targetRegistrations: [observationRegistration({ observation })],
                isOccurrenceCurrent: () => true,
                retirementSignal: TEST_RETIREMENT_SIGNAL,
                onDuplicate: vi.fn(),
            })).get('assistant')?.externalSessionObservation;
            if (!lease) throw new Error('Expected observation lease');

            logger.flushSync();
            expect(vi.getTimerCount()).toBe(0);
            const reconciler = createExternalSessionObservationReconciler({
                acquireObserver: async (input) => await lease.observeResource({
                    resourceKey: input.resource.resourceKey,
                    signal: input.signal,
                    emit: input.emit,
                    requestReconcile: input.requestReconcile,
                    requestTranscriptRefresh() {},
                }),
            });
            const admission = reconciler.reconcileLink({
                resource: {
                    pluginId: 'acme.agent.fixture',
                    agentLocalId: 'assistant',
                    occurrenceId: 'generation-7',
                    resourceKey: 'resource-1',
                },
                link: {
                    sessionId: 'session-1',
                    linkGeneration: 'link-generation-1',
                    linkKey: 'link-1',
                    linkedSource: {
                        source: { kind: 'fixture' },
                        remoteSessionId: 'native-session',
                        linkData: {},
                    },
                    changeObservation: 'observe_resource',
                },
                demand: {
                    passiveEvent: true,
                    persistedPolicy: false,
                    fallbackDemand: false,
                },
                onFacts() {},
            });
            const admissionOutcome = admission.then(
                () => 'fulfilled' as const,
                (error: unknown) => {
                    expect(error).toBeInstanceOf(Error);
                    expect((error as Error).message).toMatch(/cancelled/u);
                    return 'rejected' as const;
                },
            );
            await started;

            const teardown = reconciler.dispose();
            expect(await readPromiseStateAfterMicrotasks(teardown)).toBe('fulfilled');
            await expect(admissionOutcome).resolves.toBe('rejected');
            expect(vi.getTimerCount()).toBe(0);

            settle({ dispose });
            await Promise.resolve();
            expect(dispose).toHaveBeenCalledOnce();
            await reconciler.dispose();
            expect(dispose).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it('retires an acquired observer exactly once without affecting a reloaded generation', async () => {
        const firstDispose = vi.fn();
        const secondDispose = vi.fn();
        const firstRetirement = new AbortController();
        const secondRetirement = new AbortController();
        let firstCurrent = true;
        const createRegistry = async (
            occurrenceId: string,
            retirement: AbortController,
            isOccurrenceCurrent: () => boolean,
            dispose: () => void,
        ) => await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({
                occurrenceId,
                observation: createObservationContribution({
                    acquire: async () => ({ dispose }),
                }),
            })],
            isOccurrenceCurrent,
            retirementSignal: retirement.signal,
            onDuplicate: vi.fn(),
        });
        const first = (await createRegistry(
            'generation-7',
            firstRetirement,
            () => firstCurrent,
            firstDispose,
        )).get('assistant')?.externalSessionObservation;
        const second = (await createRegistry(
            'generation-8',
            secondRetirement,
            () => true,
            secondDispose,
        )).get('assistant')?.externalSessionObservation;
        if (!first || !second) throw new Error('Expected observation leases');

        const firstLease = await first.observeResource({
            resourceKey: 'resource-1',
            signal: new AbortController().signal,
            emit() {},
            requestReconcile() {},
            requestTranscriptRefresh() {},
        });
        const secondLease = await second.observeResource({
            resourceKey: 'resource-1',
            signal: new AbortController().signal,
            emit() {},
            requestReconcile() {},
            requestTranscriptRefresh() {},
        });
        firstCurrent = false;
        firstRetirement.abort();
        expect(firstDispose).toHaveBeenCalledOnce();
        expect(secondDispose).not.toHaveBeenCalled();
        await firstLease.dispose();
        expect(firstDispose).toHaveBeenCalledOnce();
        await secondLease.dispose();
        secondRetirement.abort();
        expect(secondDispose).toHaveBeenCalledOnce();
    });

    it('sanitizes a rejecting observer disposal and retries the exact same cleanup', async () => {
        const dispose = vi.fn<() => Promise<void>>(async () => {
            throw new Error('plugin-private-observer-disposal-failure');
        });
        const observation = (await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({
                observation: createObservationContribution({
                    acquire: async () => ({ dispose }),
                }),
            })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        })).get('assistant')?.externalSessionObservation;
        if (!observation) throw new Error('Expected observation lease');

        const observer = await observation.observeResource({
            resourceKey: 'resource-1',
            signal: new AbortController().signal,
            emit() {},
            requestReconcile() {},
            requestTranscriptRefresh() {},
        });

        let failure: unknown = null;
        try {
            await observer.dispose();
        } catch (error) {
            failure = error;
        }
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toBe(
            'Agent External Session observation cleanup failed',
        );
        expect((failure as Error).message).not.toContain(
            'plugin-private-observer-disposal-failure',
        );
        // One physical disposal per attempt: the rejecting call is not repeated
        // inside the attempt that observed it.
        expect(dispose).toHaveBeenCalledOnce();

        // The observation reconciler deliberately retains an observer whose
        // disposal rejected so the next owned retirement retries it. Caching the
        // rejected attempt here would make that exact cleanup permanently
        // unreachable and leak the plugin-side resource for the daemon's lifetime.
        dispose.mockResolvedValueOnce(undefined);
        await expect(observer.dispose()).resolves.toBeUndefined();
        expect(dispose).toHaveBeenCalledTimes(2);
    });

    it('retries the exact plugin observer cleanup through generation retirement after it rejects once', async () => {
        // Every wrapper between the observation reconciler and the plugin leaf has to
        // preserve one contract: a cleanup that rejected keeps its custody and can be
        // retried physically. Fixing only one of them reads as fixed and is not, so
        // this drives the real chain — generation abort, the generation-bound facade,
        // the reconciler's resource retirement, and the disposal owner.
        const retirement = new AbortController();
        const dispose = vi.fn<() => Promise<void>>()
            .mockRejectedValueOnce(new Error('plugin-private-observer-disposal-failure'))
            .mockResolvedValue(undefined);
        const lease = (await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({
                observation: createObservationContribution({
                    acquire: async () => ({ dispose }),
                }),
            })],
            isOccurrenceCurrent: () => !retirement.signal.aborted,
            retirementSignal: retirement.signal,
            onDuplicate: vi.fn(),
        })).get('assistant')?.externalSessionObservation;
        if (!lease) throw new Error('Expected observation lease');
        const reconciler = createExternalSessionObservationReconciler({
            acquireObserver: async (input) => await lease.observeResource({
                resourceKey: input.resource.resourceKey,
                signal: input.signal,
                emit: input.emit,
                requestReconcile: input.requestReconcile,
                requestTranscriptRefresh() {},
            }),
        });
        await reconciler.reconcileLink({
            resource: {
                pluginId: 'acme.agent.fixture',
                agentLocalId: 'assistant',
                occurrenceId: 'generation-7',
                resourceKey: 'resource-1',
                retirementSignal: retirement.signal,
            },
            link: {
                sessionId: 'session-1',
                linkGeneration: 'link-generation-1',
                linkKey: 'link-1',
                linkedSource: {
                    source: { kind: 'fixture' },
                    remoteSessionId: 'native-session',
                    linkData: {},
                },
                changeObservation: 'observe_resource',
            },
            demand: {
                passiveEvent: true,
                persistedPolicy: false,
                fallbackDemand: false,
            },
            onFacts() {},
        });

        const unhandled: unknown[] = [];
        const onUnhandledRejection = (reason: unknown): void => {
            unhandled.push(reason);
        };
        process.on('unhandledRejection', onUnhandledRejection);
        try {
            retirement.abort();
            // Let Node run its unhandled-rejection detection for this turn.
            await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
            expect(unhandled).toEqual([]);
        } finally {
            process.off('unhandledRejection', onUnhandledRejection);
        }

        await reconciler.dispose();
        expect(dispose).toHaveBeenCalledTimes(2);
    });

    it('awaits the same slow physical observer disposal without an invented deadline', async () => {
        vi.useFakeTimers();
        try {
            let releaseDisposal!: () => void;
            const dispose = vi.fn(() => new Promise<void>((resolve) => { releaseDisposal = resolve; }));
            const observation = (await createTargetAgentRuntimeRegistry({
                agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
                activationTargets: [target()],
                targetRegistrations: [observationRegistration({
                    observation: createObservationContribution({
                        acquire: async () => ({ dispose }),
                    }),
                })],
                isOccurrenceCurrent: () => true,
                retirementSignal: TEST_RETIREMENT_SIGNAL,
                onDuplicate: vi.fn(),
            })).get('assistant')?.externalSessionObservation;
            if (!observation) throw new Error('Expected observation lease');

            const observer = await observation.observeResource({
                resourceKey: 'resource-1',
                signal: new AbortController().signal,
                emit() {},
                requestReconcile() {},
                requestTranscriptRefresh() {},
            });
            const disposal = observer.dispose();

            await vi.advanceTimersByTimeAsync(46_000);
            expect(await readPromiseStateAfterMicrotasks(disposal)).toBe('pending');
            releaseDisposal();
            await expect(disposal).resolves.toBeUndefined();
            expect(dispose).toHaveBeenCalledOnce();
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('admits a replacement occurrence after retirement while old physical cleanup is slow', async () => {
        vi.useFakeTimers();
        try {
            const firstRetirement = new AbortController();
            const secondRetirement = new AbortController();
            let firstCurrent = true;
            let releaseFirstDisposal!: () => void;
            const firstDispose = vi.fn(() => new Promise<void>((resolve) => { releaseFirstDisposal = resolve; }));
            const secondDispose = vi.fn(async () => undefined);
            const first = (await createTargetAgentRuntimeRegistry({
                agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
                activationTargets: [target()],
                targetRegistrations: [observationRegistration({
                    occurrenceId: 'generation-7',
                    observation: createObservationContribution({
                        acquire: async () => ({ dispose: firstDispose }),
                    }),
                })],
                isOccurrenceCurrent: () => firstCurrent,
                retirementSignal: firstRetirement.signal,
                onDuplicate: vi.fn(),
            })).get('assistant')?.externalSessionObservation;
            const second = (await createTargetAgentRuntimeRegistry({
                agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
                activationTargets: [target()],
                targetRegistrations: [observationRegistration({
                    occurrenceId: 'generation-8',
                    observation: createObservationContribution({
                        acquire: async () => ({ dispose: secondDispose }),
                    }),
                })],
                isOccurrenceCurrent: () => true,
                retirementSignal: secondRetirement.signal,
                onDuplicate: vi.fn(),
            })).get('assistant')?.externalSessionObservation;
            if (!first || !second) throw new Error('Expected observation leases');

            const reconciler = createExternalSessionObservationReconciler({
                acquireObserver: async (input) => await (
                    input.resource.occurrenceId === 'generation-7'
                        ? first
                        : second
                ).observeResource({
                    resourceKey: input.resource.resourceKey,
                    signal: input.signal,
                    emit: input.emit,
                    requestReconcile: input.requestReconcile,
                    requestTranscriptRefresh: input.requestTranscriptRefresh,
                }),
            });
            const link = {
                sessionId: 'session-1',
                linkKey: 'link-1',
                linkedSource: {
                    source: { kind: 'fixture' },
                    remoteSessionId: 'native-session',
                    linkData: {},
                },
                changeObservation: 'observe_resource' as const,
            };
            const demand = {
                passiveEvent: true,
                persistedPolicy: false,
                fallbackDemand: false,
            };

            await expect(reconciler.reconcileLink({
                resource: {
                    pluginId: 'acme.agent.fixture',
                    agentLocalId: 'assistant',
                    occurrenceId: 'generation-7',
                    resourceKey: 'resource-1',
                    retirementSignal: firstRetirement.signal,
                },
                link: { ...link, linkGeneration: 'link-generation-1' },
                demand,
                onFacts() {},
            })).resolves.toEqual({ state: 'observing' });

            firstCurrent = false;
            firstRetirement.abort();
            expect(firstDispose).toHaveBeenCalledOnce();

            await expect(reconciler.reconcileLink({
                resource: {
                    pluginId: 'acme.agent.fixture',
                    agentLocalId: 'assistant',
                    occurrenceId: 'generation-8',
                    resourceKey: 'resource-1',
                    retirementSignal: secondRetirement.signal,
                },
                link: { ...link, linkGeneration: 'link-generation-2' },
                demand,
                onFacts() {},
            })).resolves.toEqual({ state: 'observing' });

            await vi.advanceTimersByTimeAsync(46_000);
            releaseFirstDisposal();
            await reconciler.dispose();
            expect(firstDispose).toHaveBeenCalledOnce();
            expect(secondDispose).toHaveBeenCalledOnce();
            logger.flushSync();
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('admits only strict bounded observation descriptors, batches, and reconciliation DTOs', async () => {
        const reconcileResource = vi.fn(async () => ({
            outcomes: [],
        }) as unknown as AgentExternalSessionObservationReconcileResultV1);
        const observation: AgentExternalSessionObservationContribution = Object.freeze({
            describeResource: () => ({
                resourceKey: 'resource-1',
                linkKey: 'link-1',
                changeObservation: 'observe_resource',
            }) as unknown as ReturnType<
                AgentExternalSessionObservationContribution['describeResource']
            >,
            observeResource: async ({ emit }) => {
                emit({ items: [] });
                return { dispose() {} };
            },
            reconcileResource,
        });
        const lease = (await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({ observation })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        })).get('assistant')?.externalSessionObservation;
        if (!lease) throw new Error('Expected observation lease');

        expect(() => lease.describeResource({
            source: { kind: 'fixture' },
            remoteSessionId: 'native-session',
            linkData: {},
        })).toThrow();
        await expect(lease.observeResource({
            resourceKey: 'resource-1',
            signal: new AbortController().signal,
            emit() {},
            requestReconcile() {},
            requestTranscriptRefresh() {},
        })).rejects.toThrow();
        await expect(lease.reconcileResource({
            purpose: 'observation_evidence',
            resourceKey: 'resource-1',
            links: [{
                linkKey: 'link-1',
                linkedSource: {
                    source: { kind: 'fixture' },
                    remoteSessionId: 'native-session',
                    linkData: {},
                },
            }],
            signal: new AbortController().signal,
        })).rejects.toThrow();
        await expect(lease.reconcileResource({
            purpose: 'observation_evidence',
            resourceKey: 'resource-1',
            links: [],
            signal: new AbortController().signal,
        })).rejects.toThrow();
        expect(reconcileResource).toHaveBeenCalledOnce();
    });

    it('rejects an over-bound observation reconciliation result', async () => {
        const observation = createObservationContribution();
        const overBound: AgentExternalSessionObservationContribution = Object.freeze({
            ...observation,
            reconcileResource: async () => ({
                purpose: 'observation_evidence' as const,
                outcomes: Array.from({ length: 257 }, (_, index) => ({
                    linkKey: `link-${index}`,
                    facts: [{
                        kind: 'retrieval_failed' as const,
                        evidenceClass: 'reconciliation' as const,
                        observedAtMs: 1,
                        axis: 'liveness' as const,
                    }],
                })),
            }),
        });
        const lease = (await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({ observation: overBound })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        })).get('assistant')?.externalSessionObservation;
        if (!lease) throw new Error('Expected observation lease');

        await expect(lease.reconcileResource({
            purpose: 'observation_evidence',
            resourceKey: 'resource-1',
            links: [{
                linkKey: 'link-1',
                linkedSource: {
                    source: { kind: 'fixture' },
                    remoteSessionId: 'native-session',
                    linkData: {},
                },
            }],
            signal: new AbortController().signal,
        })).rejects.toThrow();
    });

    it('requires one reconciliation outcome per requested link and canonicalizes plugin order', async () => {
        const outcome = (linkKey: string) => ({
            linkKey,
            facts: [{
                kind: 'retrieval_failed' as const,
                evidenceClass: 'reconciliation' as const,
                observedAtMs: 1,
                axis: 'liveness' as const,
            }],
        });
        let pluginOutcomes = [outcome('link-2'), outcome('link-1')];
        const observation = createObservationContribution({
            reconcile: async () => ({
                purpose: 'observation_evidence',
                outcomes: pluginOutcomes,
            }),
        });
        const lease = (await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({ observation })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        })).get('assistant')?.externalSessionObservation;
        if (!lease) throw new Error('Expected observation lease');
        const request = {
            purpose: 'observation_evidence',
            resourceKey: 'resource-1',
            links: [
                {
                    linkKey: 'link-1',
                    linkedSource: {
                        source: { kind: 'fixture' },
                        remoteSessionId: 'native-session-1',
                        linkData: {},
                    },
                },
                {
                    linkKey: 'link-2',
                    linkedSource: {
                        source: { kind: 'fixture' },
                        remoteSessionId: 'native-session-2',
                        linkData: {},
                    },
                },
            ],
            signal: new AbortController().signal,
        } as const;

        await expect(lease.reconcileResource(request)).resolves.toEqual({
            purpose: 'observation_evidence',
            outcomes: [outcome('link-1'), outcome('link-2')],
        });

        pluginOutcomes = [outcome('link-1')];
        await expect(lease.reconcileResource(request)).rejects.toThrow(
            /must correspond exactly/u,
        );

        pluginOutcomes = [outcome('link-1'), outcome('link-extra')];
        await expect(lease.reconcileResource(request)).rejects.toThrow(
            /must correspond exactly/u,
        );

        pluginOutcomes = [
            outcome('link-1'),
            outcome('link-2'),
            outcome('link-extra'),
        ];
        await expect(lease.reconcileResource(request)).rejects.toThrow(
            /must correspond exactly/u,
        );

        pluginOutcomes = [outcome('link-1'), outcome('link-1')];
        await expect(lease.reconcileResource(request)).rejects.toThrow();
    });

    it('validates descriptor reconciliation purpose and exact link set before canonicalizing order', async () => {
        const descriptorOutcome = (linkKey: string) => ({
            kind: 'described' as const,
            descriptor: {
                resourceKey: 'resource-1',
                linkKey,
                changeObservation: 'observe_resource' as const,
            },
        });
        const unavailableOutcome = (linkKey: string) => ({
            kind: 'unavailable' as const,
            linkKey,
        });
        let pluginResult: AgentExternalSessionObservationReconcileResultV1 = {
            purpose: 'resource_descriptors',
            outcomes: [
                unavailableOutcome('link-2'),
                descriptorOutcome('link-1'),
            ],
        };
        const reconcile = vi.fn(async () => pluginResult);
        const lease = (await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({
                observation: createObservationContribution({ reconcile }),
            })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        })).get('assistant')?.externalSessionObservation;
        if (!lease) throw new Error('Expected observation lease');
        const request = {
            purpose: 'resource_descriptors',
            resourceKey: 'resource-1',
            links: [
                {
                    linkKey: 'link-1',
                    linkedSource: {
                        source: { kind: 'fixture' },
                        remoteSessionId: 'native-session-1',
                        linkData: {},
                    },
                },
                {
                    linkKey: 'link-2',
                    linkedSource: {
                        source: { kind: 'fixture' },
                        remoteSessionId: 'native-session-2',
                        linkData: {},
                    },
                },
            ],
            signal: new AbortController().signal,
        } as const;

        await expect(lease.reconcileResource(request)).resolves.toEqual({
            purpose: 'resource_descriptors',
            outcomes: [
                descriptorOutcome('link-1'),
                unavailableOutcome('link-2'),
            ],
        });
        expect(reconcile).toHaveBeenCalledWith(expect.objectContaining({
            purpose: 'resource_descriptors',
        }));

        pluginResult = {
            purpose: 'observation_evidence',
            outcomes: [{
                linkKey: 'link-1',
                facts: [{
                    kind: 'retrieval_failed',
                    evidenceClass: 'reconciliation',
                    observedAtMs: 1,
                    axis: 'liveness',
                }],
            }],
        };
        await expect(lease.reconcileResource(request)).rejects.toThrow(/purpose/u);

        pluginResult = {
            purpose: 'resource_descriptors',
            outcomes: [descriptorOutcome('link-1')],
        };
        await expect(lease.reconcileResource(request)).rejects.toThrow(
            /must correspond exactly/u,
        );

        pluginResult = {
            purpose: 'resource_descriptors',
            outcomes: [
                descriptorOutcome('link-1'),
                descriptorOutcome('link-extra'),
            ],
        };
        await expect(lease.reconcileResource(request)).rejects.toThrow(
            /must correspond exactly/u,
        );

        pluginResult = {
            purpose: 'resource_descriptors',
            outcomes: [
                descriptorOutcome('link-1'),
                descriptorOutcome('link-1'),
            ],
        };
        await expect(lease.reconcileResource(request)).rejects.toThrow();
    });

    it('rejects a malformed observer acquisition Disposable', async () => {
        const malformed = createObservationContribution({
            acquire: async () => ({ dispose: null }) as unknown as Readonly<{
                dispose(): void;
            }>,
        });
        const lease = (await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [observationRegistration({ observation: malformed })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        })).get('assistant')?.externalSessionObservation;
        if (!lease) throw new Error('Expected observation lease');

        await expect(lease.observeResource({
            resourceKey: 'resource-1',
            signal: new AbortController().signal,
            emit() {},
            requestReconcile() {},
            requestTranscriptRefresh() {},
        })).rejects.toThrow(/invalid Disposable/u);
    });

    it('releases observation listeners and deadline after a synchronous plugin acquisition throw', async () => {
        vi.useFakeTimers();
        try {
            const caller = new AbortController();
            const retirement = new AbortController();
            const callerRemove = vi.spyOn(caller.signal, 'removeEventListener');
            const retirementRemove = vi.spyOn(retirement.signal, 'removeEventListener');
            const failure = new Error('synchronous acquisition failure');
            const throwing = createObservationContribution({
                acquire: () => {
                    throw failure;
                },
            });
            const lease = (await createTargetAgentRuntimeRegistry({
                agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
                activationTargets: [target()],
                targetRegistrations: [observationRegistration({ observation: throwing })],
                isOccurrenceCurrent: () => true,
                retirementSignal: retirement.signal,
                onDuplicate: vi.fn(),
            })).get('assistant')?.externalSessionObservation;
            if (!lease) throw new Error('Expected observation lease');

            logger.flushSync();
            expect(vi.getTimerCount()).toBe(0);
            await expect(lease.observeResource({
                resourceKey: 'resource-1',
                signal: caller.signal,
                emit() {},
                requestReconcile() {},
                requestTranscriptRefresh() {},
            })).rejects.toBe(failure);

            expect(callerRemove).toHaveBeenCalled();
            expect(retirementRemove).toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('carries the trusted live Provider binding into the generation lease', async () => {
        const originalPrepare = providerBinding.prepare;
        const originalMaterialize = providerBinding.materialize;
        const mutableProviderBinding = { ...providerBinding };
        const host = createContributionRegistrationHost({
            pluginId: 'acme.agent.fixture',
            occurrenceId: 'generation-7',
            rights: [{ family: 'agents', localId: 'assistant', target: { realm: 'daemon' } }],
            isOccurrenceCurrent: () => true,
        });
        const factory: AgentRuntimeFactory = async () => ({
            sessions: {
                open: async () => ({
                    send: async () => ({ status: 'admitted' }),
                    watch: () => ({ dispose() {} }),
                    dispose() {},
                }),
            },
        });
        host.api.agents.register('assistant', factory, {
            providerBinding: mutableProviderBinding,
        });
        const committed = host.commit();
        const [committedRegistration] = committed;
        if (
            committedRegistration?.family !== 'agents'
            || !committedRegistration.value.providerBinding
        ) {
            throw new Error('Expected committed Provider binding snapshot');
        }
        mutableProviderBinding.adapterVersion = 2;
        mutableProviderBinding.prepare = () => ({ v: 1, materialization: 'configFile' });
        mutableProviderBinding.materialize = async () => ({ v: 1, kind: 'configFile', env: [], files: [] });

        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: committed.map((entry) => ({
                pluginId: 'acme.agent.fixture',
                occurrenceId: 'generation-7',
                registration: entry,
            })),
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });
        const lease = registry.get('assistant');

        const binding = lease?.providerBinding;
        if (!binding) throw new Error('Expected Provider binding lease');
        expect(binding).toBe(readAdmittedAgentRegistration(registry, 'acme.agent.fixture').providerBinding);
        expect(binding).toMatchObject({
            v: 1,
            adapterVersion: 2,
            prepare: expect.any(Function),
            materialize: expect.any(Function),
        });
        expect(binding.prepare).not.toBe(originalPrepare);
        expect(binding.materialize).not.toBe(originalMaterialize);
        expect(binding.prepare({
            v: 1,
            agentTargetKey: 'assistant',
            connectionId: 'connection-1',
        })).toEqual({ v: 1, materialization: 'configFile' });
        await expect(binding.materialize({
            v: 1,
            binding: {
                v: 1,
                agentTargetKey: 'assistant',
                selection: {
                    connectionId: 'connection-1',
                    model: { id: 'model-1', name: 'Model 1' },
                },
                contributionKey: null,
                endpoint: {
                    endpointTemplateId: 'fixture',
                    normalizedUrl: 'https://example.com/v1',
                    protocol: 'openai-responses',
                    publicHeaders: {},
                },
                runtimeCredentialTransport: null,
                compatibilityFingerprint: 'fixture',
            },
            prepared: { v: 1, materialization: 'spawnEnv' },
            credential: { kind: 'none' },
        })).resolves.toEqual({ v: 1, kind: 'configFile', env: [], files: [] });
    });

    it('carries the selected normalized startup-instructions capability into the runtime lease', async () => {
        const definition = PluginContributesV2Schema.parse({
            agents: [{
                id: 'assistant',
                title: 'Assistant',
                runtime: { kind: 'custom' },
                primary: 'sessions',
                capabilities: {
                    sessions: {
                        open: ['create'],
                        delivery: ['newTurn'],
                        cancel: true,
                        startupInstructions: { versions: [1] },
                    },
                },
            }],
        }).agents[0]!;
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{
                id: 'assistant',
                pluginId: 'acme.agent.fixture',
                richDefinition: {
                    provenance: 'external',
                    definition,
                },
            }],
            activationTargets: [target()],
            targetRegistrations: [registration({
                factory: async () => ({
                    sessions: {
                        open: async () => ({
                            send: async () => ({ status: 'admitted' }),
                            watch: () => ({ dispose() {} }),
                            dispose() {},
                        }),
                    },
                }),
            })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });

        expect(registry.get('assistant')?.startupInstructionsVersions)
            .toEqual([1]);
    });

    it('fails closed before and after asynchronous creation when the generation retires', async () => {
        let active = true;
        let resolveFactory: ((runtime: Awaited<ReturnType<AgentRuntimeFactory>>) => void) | undefined;
        const factory: AgentRuntimeFactory = () => new Promise((resolve) => {
            resolveFactory = resolve;
        });
        const lease = (await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [registration({ factory })],
            isOccurrenceCurrent: () => active,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        })).get('assistant')!;
        if (!lease.hasPrimaryRuntime) throw new Error('Expected a primary Agent runtime lease');
        const signal = new AbortController().signal;

        active = false;
        await expect(lease.createRuntime({ signal })).rejects.toThrow(/retired generation/i);
        active = true;
        const pending = lease.createRuntime({ signal });
        active = false;
        resolveFactory?.({
            sessions: {
                open: async () => ({
                    send: async () => ({ status: 'admitted' }),
                    watch: () => ({ dispose() {} }),
                    dispose() {},
                }),
            },
        });
        await expect(pending).rejects.toThrow(/retired generation/i);
    });

    it('rejects invalid factory results and skips an external registration without exact identity', async () => {
        const invalidFactory: AgentRuntimeFactory = async () => Object.freeze({}) as never;
        const onDuplicate = vi.fn();
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.alpha', identity: { pluginId: 'acme.agent.alpha', localId: 'assistant' } }],
            activationTargets: [target('acme.agent.zeta'), target('acme.agent.alpha')],
            targetRegistrations: [
                registration({ pluginId: 'acme.agent.zeta', factory: invalidFactory }),
                registration({ pluginId: 'acme.agent.alpha', factory: invalidFactory }),
            ],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate,
        });

        expect(registry.get('assistant')?.pluginId).toBe('acme.agent.alpha');
        expect(onDuplicate).not.toHaveBeenCalled();
        const lease = registry.get('assistant');
        if (!lease?.hasPrimaryRuntime) throw new Error('Expected a primary Agent runtime lease');
        await expect(lease.createRuntime({
            signal: new AbortController().signal,
        })).rejects.toThrow(/invalid Agent runtime/i);
    });

    it('rejects a Session Agent that registers a competing plugin-owned Run lifecycle', async () => {
        const competingFactory = (async () => ({
            sessions: {
                open: async () => ({
                    send: async () => ({ status: 'admitted' as const }),
                    watch: () => ({ dispose() {} }),
                    dispose() {},
                }),
            },
            executionRuns: {
                open: async () => ({
                    send: async () => ({ status: 'admitted' as const }),
                    stop: async () => ({ status: 'requested' as const }),
                    watch: () => ({ dispose() {} }),
                    dispose() {},
                }),
            },
        })) as unknown as AgentRuntimeFactory;
        const registry = await createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.fixture' }],
            activationTargets: [target()],
            targetRegistrations: [registration({
                factory: competingFactory,
            })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        });
        const lease = registry.get('assistant');
        if (!lease?.hasPrimaryRuntime) throw new Error('Expected a primary Agent runtime lease');

        await expect(lease.createRuntime({
            signal: new AbortController().signal,
        })).rejects.toThrow(/host derives finite Runs from sessions/i);
    });

    it('requires the detached execution-run facet and its manifest capability to be declared together', async () => {
        const definition = (executionRunContext: boolean) => PluginContributesV2Schema.parse({
            agents: [{
                id: 'assistant',
                title: 'Assistant',
                runtime: { kind: 'custom' },
                primary: 'sessions',
                capabilities: {
                    sessions: {
                        open: ['create'],
                        delivery: ['newTurn'],
                        cancel: true,
                        ...(executionRunContext
                            ? { executionRunContext: { versions: [1] } }
                            : {}),
                    },
                },
            }],
        }).agents[0]!;
        const sessionFactory = {
            open: async () => ({
                send: async () => ({ status: 'admitted' as const }),
                watch: () => ({ dispose() {} }),
                dispose() {},
            }),
        };
        const executionRunContextV1 = {
            open: async () => ({
                send: async () => ({ status: 'admitted' as const }),
                stop: async () => ({ status: 'requested' as const }),
                watch: () => ({ dispose() {} }),
                dispose() {},
            }),
        };
        const createLeaseFor = async (
            selectedDefinition: ReturnType<typeof definition>,
            sessions: typeof sessionFactory & Readonly<{
                executionRunContextV1?: typeof executionRunContextV1;
            }>,
        ) => (await createTargetAgentRuntimeRegistry({
            agents: [{
                id: 'assistant',
                pluginId: 'acme.agent.fixture',
                richDefinition: { provenance: 'external', definition: selectedDefinition },
            }],
            activationTargets: [target()],
            targetRegistrations: [registration({
                factory: async () => ({ sessions }),
            })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        })).get('assistant');

        const declaredWithoutFacet = await createLeaseFor(definition(true), sessionFactory);
        if (!declaredWithoutFacet?.hasPrimaryRuntime) throw new Error('Expected declared runtime lease');
        await expect(declaredWithoutFacet.createRuntime({
            signal: new AbortController().signal,
        })).rejects.toThrow(/declares detached execution-run context.*returned no matching runtime facet/i);

        const facetWithoutDeclaration = await createLeaseFor(definition(false), {
            ...sessionFactory,
            executionRunContextV1,
        });
        if (!facetWithoutDeclaration?.hasPrimaryRuntime) throw new Error('Expected undeclared runtime lease');
        await expect(facetWithoutDeclaration.createRuntime({
            signal: new AbortController().signal,
        })).rejects.toThrow(/returned a detached execution-run context facet without declaring/i);
    });

    it('validates the lazy factory facet against the manifest primary without a second factory call', async () => {
        const definition = PluginContributesV2Schema.parse({
            agents: [{
                id: 'assistant',
                title: 'Assistant',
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
        }).agents[0]!;
        const factory = vi.fn(async () => ({
            executionRuns: {
                open: async () => ({
                    send: async () => ({ status: 'admitted' as const }),
                    stop: async () => ({ status: 'requested' as const }),
                    watch: () => ({ dispose() {} }),
                    dispose() {},
                }),
            },
        })) as unknown as AgentRuntimeFactory;
        const lease = (await createTargetAgentRuntimeRegistry({
            agents: [{
                id: 'assistant',
                pluginId: 'acme.agent.fixture',
                richDefinition: {
                    provenance: 'external',
                    definition,
                },
            }],
            activationTargets: [target()],
            targetRegistrations: [registration({ factory })],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        })).get('assistant');
        if (!lease?.hasPrimaryRuntime) throw new Error('Expected a primary Agent runtime lease');

        const signal = new AbortController().signal;
        const first = lease.createRuntime({ signal });
        const second = lease.createRuntime({ signal });
        await Promise.all([
            expect(first).rejects.toThrow(/Session-primary.*no session runtime/i),
            expect(second).rejects.toThrow(/Session-primary.*no session runtime/i),
        ]);
        expect(factory).toHaveBeenCalledOnce();
    });

    it('publishes a manifest-local registration under its canonical Agent id', async () => {
        const pluginId = 'happier.agent.ohmypi';
        const fixture = await createAdmittedPluginRuntimeFixture({
            runtimeOptions: { pluginIds: [pluginId] },
        });
        try {
            const registry = fixture.registry.agentRuntimesByAgentId;
            expect(registry.has('ohmypi')).toBe(false);
            const lease = registry.get('ohMyPi');
            expect(lease).toMatchObject({
                agentId: 'ohMyPi',
                pluginId,
                localAgentId: 'ohmypi',
                hasPrimaryRuntime: true,
            });
            if (!lease?.hasPrimaryRuntime) throw new Error('Expected the canonical OhMyPi runtime lease');
            const signal = new AbortController().signal;
            const runtime = await lease.createRuntime({ signal });
            expect(runtime.sessions).toBeDefined();
            expect(lease.sessionRunnerFactoryBinding).toMatchObject({
                pluginId,
                agentId: 'ohMyPi',
                localAgentId: 'ohmypi',
                sourceCustody: fixture.registry.readPluginSourceCustody?.(pluginId),
            });
        } finally {
            await fixture.dispose();
        }
    });

    it('keeps executable Agent ownership aligned with the selected static contribution owner', async () => {
        const selectedProviderBinding: AgentProviderBindingAdapter = Object.freeze({
            ...providerBinding,
            adapterVersion: 2,
        });
        const collidingProviderBinding: AgentProviderBindingAdapter = Object.freeze({
            ...providerBinding,
            adapterVersion: 3,
        });
        const factory: AgentRuntimeFactory = async () => ({
            sessions: {
                open: async () => ({
                    send: async () => ({ status: 'admitted' }),
                    watch: () => ({ dispose() {} }),
                    dispose() {},
                }),
            },
        });
        const selectedPluginId = 'acme.agent.zeta';
        const collidingPluginId = 'acme.agent.alpha';
        const input = {
            agents: [{ id: 'assistant', pluginId: selectedPluginId, identity: { pluginId: selectedPluginId, localId: 'assistant' } }],
            activationTargets: [target(selectedPluginId), target(collidingPluginId)],
            targetRegistrations: [
                registration({
                    pluginId: collidingPluginId,
                    factory,
                    providerBinding: collidingProviderBinding,
                }),
                registration({
                    pluginId: selectedPluginId,
                    factory,
                    providerBinding: selectedProviderBinding,
                }),
            ],
            isOccurrenceCurrent: () => true,
            retirementSignal: TEST_RETIREMENT_SIGNAL,
            onDuplicate: vi.fn(),
        };

        const registry = await createTargetAgentRuntimeRegistry(input);
        const lease = registry.get('assistant');

        expect(lease).toMatchObject({
            pluginId: selectedPluginId,
            providerBinding: readAdmittedAgentRegistration(registry, selectedPluginId).providerBinding,
        });
        expect(input.onDuplicate).not.toHaveBeenCalled();

        const selectedRuntimeUnavailable = await createTargetAgentRuntimeRegistry({
            ...input,
            targetRegistrations: [registration({
                pluginId: collidingPluginId,
                factory,
                providerBinding: collidingProviderBinding,
            })],
        });
        expect(selectedRuntimeUnavailable.has('assistant')).toBe(false);
    });
});
