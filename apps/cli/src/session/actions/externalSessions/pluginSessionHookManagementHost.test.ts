import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { describe, expect, it, vi } from 'vitest';

import {
    PLUGIN_SESSION_HOOK_MANAGEMENT_FEATURE_ID,
    FeaturesResponseSchema,
    createActionExecutor,
    createFeatureDecision,
} from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { validateAgentExternalSessionHookResolveInstallationRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { EXTERNAL_SESSION_HOOKS_CATALOG_METADATA_KEY, PluginSessionHookStatusResponseV1Schema } from '@happier-dev/protocol/sessions/external/hookManagementV1';
import type {
    AgentExternalSessionHookInstallationVariant,
    AgentExternalSessionHookResolveInstallationRequest,
    AgentExternalSessionHookResolveInstallationResult,
    AgentExternalSessionHooksContribution,
    AgentExternalSessionsContribution,
} from '@happier-dev/plugin-sdk/sessions/external';

import { deliverAdmittedExternalActionRoot } from '@/api/externalActionExecutionAuthorization';
import { registerMachineExternalSessionsRpcHandlers } from '@/api/machine/rpcHandlers.externalSessions';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { detectCliSnapshotOnDaemonPath, type DetectCliSnapshot } from '@/capabilities/snapshots/cliSnapshot';
import { configuration } from '@/configuration';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { prepareRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import type { QualifiedExternalSessionHookListener } from '@/plugins/runtime/hooks/session/qualifiedExternalSessionHookTransport';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';

import type {
    ExternalSessionHookInstallationInventoryRecord,
    ExternalSessionHookInstallationRecord,
} from './hookInstallationConfiguration';
import {
    createPluginSessionHookManagementActionExecutor,
} from './pluginSessionHookManagementActionExecutor';
import {
    createManagedSessionHookControl,
    createPluginSessionHookManagementHost,
    type PluginSessionHookManagementHostDependencies,
} from './pluginSessionHookManagementHost';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

describe('managed Session hook control', () => {
    it('reports the live Session inventory without returning executable commands', async () => {
        const effects = [{
            id: 'user:commit-review', name: 'Commit review', event: 'Stop',
            source: 'settings.json', scope: 'user' as const, enabled: true,
            policyReadOnly: false, restartRequired: false, command: 'secret-bearing command',
        }];
        const control = createManagedSessionHookControl({
            sessionId: 'live-session',
            operations: {
                list: async () => ({ ok: true, hooks: effects }),
                setEnabled: async () => { throw new Error('unexpected vendor mutation'); },
            },
        });
        await expect(control({ operation: 'list' })).resolves.toEqual({
            ok: true, operation: 'list', sessionId: 'live-session',
            hooks: [{
                id: 'user:commit-review', name: 'Commit review', event: 'Stop',
                source: 'settings.json', scope: 'user', enabled: true,
                policyReadOnly: false, restartRequired: false,
            }],
        });
    });

    it('reports list-only hook sources as read-only and refuses toggles before vendor effects', async () => {
        const control = createManagedSessionHookControl({
            sessionId: 'live-session',
            operations: {
                list: async () => ({ ok: true, hooks: [{
                    id: 'vendor:notification', name: 'Notification', event: 'Stop',
                    source: 'native', scope: 'user', enabled: false, policyReadOnly: false, restartRequired: false,
                }] }),
            },
        });
        await expect(control({ operation: 'list' })).resolves.toMatchObject({
            ok: true, sessionId: 'live-session', hooks: [{ enabled: false, policyReadOnly: true }],
        });
        await expect(control({ operation: 'set_enabled', hookId: 'vendor:notification', enabled: true }))
            .resolves.toEqual({ ok: false, diagnostic: { code: 'unsupported', retryable: false } });
    });

    it('preserves the vendor policy refusal and the accepted toggle effect', async () => {
        const seen: Array<{ hookId: string; enabled: boolean }> = [];
        const control = createManagedSessionHookControl({
            sessionId: 'live-session',
            operations: {
                list: async () => { throw new Error('a toggle must not read the inventory'); },
                setEnabled: async request => {
                    seen.push({ hookId: request.hookId, enabled: request.enabled });
                    if (request.hookId === 'managed:enforced') {
                        return { ok: false, diagnostic: { code: 'permission_denied', retryable: false } };
                    }
                    return { ok: true, enabled: request.enabled, restartRequired: true };
                },
            },
        });
        await expect(control({ operation: 'set_enabled', hookId: 'managed:enforced', enabled: false }))
            .resolves.toEqual({ ok: false, diagnostic: { code: 'permission_denied', retryable: false } });
        await expect(control({ operation: 'set_enabled', hookId: 'user:commit-review', enabled: false }))
            .resolves.toEqual({ ok: true, operation: 'set_enabled', sessionId: 'live-session',
                hookId: 'user:commit-review', enabled: false, restartRequired: true });
        expect(seen).toEqual([{ hookId: 'managed:enforced', enabled: false }, { hookId: 'user:commit-review', enabled: false }]);
    });
});

const transportMocks = vi.hoisted(() => ({
    revokeDurableCredential: vi.fn(async () => undefined),
    startListener: vi.fn(),
}));

vi.mock(
    '@/plugins/runtime/hooks/session/qualifiedExternalSessionHookTransport',
    async (importOriginal) => ({
        ...await importOriginal<
            typeof import('@/plugins/runtime/hooks/session/qualifiedExternalSessionHookTransport')
        >(),
        revokeQualifiedExternalSessionHookDurableCredential:
            transportMocks.revokeDurableCredential,
        startQualifiedExternalSessionHookListener: transportMocks.startListener,
    }),
);

vi.mock('@/plugins/runtime/reload/runtimeLease', () => ({
    acquireAuthoritativePluginRuntimeRegistryLease: vi.fn(),
}));

vi.mock('@/capabilities/snapshots/cliSnapshot', () => ({
    detectCliSnapshotOnDaemonPath: vi.fn(),
}));

const agent = {
    pluginId: 'happier.agent.fixture',
    localId: 'fixture',
} as const;
const agentId = 'fixture';
/**
 * The catalog fact that makes an Agent an External Sessions participant. It is
 * declared in the manifest and readable without activating the plugin, which is
 * what lets a never-run Agent still appear in the passive hook inventory.
 */
/** Each case declares the source fields that it reads. */
type FixtureExternalSource = Readonly<{ sourceKind: string; resumeOnly?: boolean; schema?: unknown; key?: unknown; instances?: readonly unknown[] }>;
const fixtureExternalSources: readonly FixtureExternalSource[] = [{ sourceKind: 'fixtureSource' }];

const externalSessionRichDefinition = {
    provenance: 'external' as const,
    definition: {
        surfaces: {
            externalSession: {
                sources: fixtureExternalSources,
            },
        },
    },
};

const autoLinkSourceRichDefinition = {
    ...externalSessionRichDefinition,
    definition: {
        metadata: { [EXTERNAL_SESSION_HOOKS_CATALOG_METADATA_KEY]: true },
        surfaces: {
            externalSession: {
                sources: [{
                    sourceKind: 'fixtureSource',
                    schema: { fields: [{ name: 'kind', kind: 'literal', value: 'fixtureSource' }] },
                    key: { segments: [{ kind: 'literal', value: 'fixture-default' }] },
                    instances: [{ kind: 'default', constants: {} }],
                }, {
                    sourceKind: 'fixtureResumeOnly',
                    resumeOnly: true,
                    schema: { fields: [{ name: 'kind', kind: 'literal', value: 'fixtureResumeOnly' }] },
                    key: { segments: [{ kind: 'literal', value: 'fixture-resume' }] },
                    instances: [{ kind: 'default', constants: {} }],
                }],
            },
        },
    },
};

function withPlatform<T>(
    platform: NodeJS.Platform,
    run: () => Promise<T>,
): Promise<T> {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
    return run().finally(() => {
        Object.defineProperty(process, 'platform', descriptor);
    });
}
const variant = {
    variantId: 'fixture-variant',
    targets: [{
        targetId: 'settings',
        format: 'hook_event_json_arrays_v1',
        collectionId: 'hooks',
    }],
    events: [{
        eventId: 'session-start',
        targetId: 'settings',
        nativeEventName: 'SessionStart',
        command: {
            kind: 'happier_observation_v1',
            shellDialect: 'posix',
        },
    }],
} as const;

function digest(prefix: string, values: readonly string[]): string {
    return `${prefix}:${createHash('sha256')
        .update(JSON.stringify(values))
        .digest('hex')}`;
}

const fixtureHostInstallationId = digest('hook-installation-v1', [
    'machine-1',
    agent.pluginId,
    agent.localId,
]);
const fixtureTargetPath = '/private/tmp/agent-settings.json';
const fixturePreviewTargets = [{
    targetId: 'settings',
    absolutePath: fixtureTargetPath,
    changes: [{
        kind: 'append_json_array_entry' as const,
        collectionId: 'hooks',
        eventId: 'session-start',
        nativeEventName: 'SessionStart',
        entry: {
            matcher: null,
            hooks: [{
                type: 'command' as const,
                command: '/opt/happier hook --fixture',
                timeout: 1,
            }],
        },
    }],
}];
function expectedPreviewIdForTarget(absolutePath: string): string {
    return digest('hook-install-preview:v1', [
        JSON.stringify({
            targets: fixturePreviewTargets.map((target) => ({
                ...target,
                absolutePath,
            })),
        }),
        'generation-1',
        digest('agent-installation-v1', [
            'machine-1',
            agent.pluginId,
            agent.localId,
            digest('agent-executable-v1', ['/bin/fixture', '1.0.0']),
        ]),
        digest('agent-executable-v1', ['/bin/fixture', '1.0.0']),
        JSON.stringify([['settings', 'input-v1:fixture']]),
    ]);
}
const fixtureExpectedPreviewId = expectedPreviewIdForTarget(fixtureTargetPath);

function inventoryRecord(
    installationId: string,
    state: ExternalSessionHookInstallationInventoryRecord['state'] = 'active',
): ExternalSessionHookInstallationInventoryRecord {
    return {
        recordRef: installationId,
        machineId: 'machine-1',
        qualifiedAgent: agent,
        installationId,
        variantId: variant.variantId,
        state,
        updatedAtMs: 1,
        revision: 1,
    };
}

function installationRecord(
    state: ExternalSessionHookInstallationRecord['state'] = 'active',
    absolutePath: string = fixtureTargetPath,
): ExternalSessionHookInstallationRecord {
    return {
        schemaVersion: 1,
        machineId: 'machine-1',
        qualifiedAgent: agent,
        hostInstallationId: fixtureHostInstallationId,
        installationIdentity: digest('agent-installation-v1', [
            'machine-1',
            agent.pluginId,
            agent.localId,
            digest('agent-executable-v1', ['/bin/fixture', '1.0.0']),
        ]),
        executableIdentity:
            digest('agent-executable-v1', ['/bin/fixture', '1.0.0']),
        variantId: variant.variantId,
        targets: [{
            targetId: 'settings',
            absolutePath,
            collectionId: 'hooks',
            inputIdentity: 'input-v1:fixture',
        }],
        ownedEntries: [{
            targetId: 'settings',
            collectionId: 'hooks',
            eventId: 'session-start',
            nativeEventName: 'SessionStart',
            entryIdentity: 'entry-identity',
            entry: fixturePreviewTargets[0]!.changes[0]!.entry,
            occurrenceCount: 1,
            entryIndex: 0,
            identicalEntriesBefore: 0,
        }],
        state,
        ingressPrincipalRef: 'installation-principal',
        updatedAtMs: 1,
        revision: 1,
    };
}

function cliSnapshot(): DetectCliSnapshot {
    return {
        path: '/bin',
        clis: {
            [agentId]: {
                available: true,
                resolvedPath: '/bin/fixture',
                version: '1.0.0',
            },
        },
        tmux: { available: false },
        windowsTerminal: { available: false },
    };
}

function createFixture(input: Readonly<{
    contributes?: ResolvedExecutablePluginRuntimeRegistry['contributes'];
    richDefinition?: typeof externalSessionRichDefinition;
    cold?: boolean;
    currentAgentWithoutHooks?: Readonly<{
        agentId: string;
        identity: Readonly<{ pluginId: string; localId: string }>;
        cold?: boolean;
        richDefinition?: typeof externalSessionRichDefinition;
    }>;
    listener?: Promise<QualifiedExternalSessionHookListener>;
    isFeatureEnabled?: () => boolean;
    installationVariant?: AgentExternalSessionHookInstallationVariant;
    duplicateAgentDefinition?: boolean;
    /**
     * The path the Agent leaf declares, and the physical file it resolves to.
     * They differ only when a target alias is under test.
     */
    targetPaths?: Readonly<{ declared: string; physical: string }>;
    dependencyOverrides?: Partial<PluginSessionHookManagementHostDependencies>;
}> = {}) {
    let current = true;
    const retirement = new AbortController();
    const declaredTargetPath = input.targetPaths?.declared ?? fixtureTargetPath;
    const physicalTargetPath = input.targetPaths?.physical ?? fixtureTargetPath;
    const selectedVariant = input.installationVariant ?? variant;
    const resolveInstallation = vi.fn(async (
        _request: AgentExternalSessionHookResolveInstallationRequest,
        _context: PluginInvocationContext,
    ): Promise<AgentExternalSessionHookResolveInstallationResult> => ({
        ok: true,
        value: {
            kind: 'supported',
            variantId: selectedVariant.variantId,
            targets: [{
                targetId: 'settings',
                absolutePath: declaredTargetPath,
            }],
            readiness: { kind: 'ready' },
        },
    }));
    const hooks: AgentExternalSessionHooksContribution = {
        installationVariants: [selectedVariant],
        resolveInstallation,
        mapHookEvent: vi.fn(async () => ({
            ok: true as const,
            value: { kind: 'ignored' as const },
        })),
    };
    const runtime = {
        pluginId: agent.pluginId,
        pluginVersion: '1.0.0',
        agentId,
        occurrenceId: 'generation-1',
        hasPrimaryRuntime: false as const,
        externalSessions: {} as AgentExternalSessionsContribution,
        externalSessionHooks: hooks,
        retirementSignal: retirement.signal,
        isCurrent: () => current,
    };
    type FixtureRuntime = Omit<
        typeof runtime,
        'agentId' | 'externalSessionHooks'
    > & Readonly<{
        agentId: string;
        externalSessionHooks?: typeof hooks;
    }>;
    const runtimes = new Map<string, FixtureRuntime>();
    if (!input.cold) runtimes.set(agentId, runtime);
    const unsupported = input.currentAgentWithoutHooks;
    const unsupportedRuntime = unsupported
        ? {
            ...runtime,
            agentId: unsupported.agentId,
            externalSessionHooks: undefined,
        }
        : null;
    const activate = vi.fn(async () => {
        runtimes.set(agentId, runtime);
        if (unsupportedRuntime) {
            runtimes.set(unsupportedRuntime.agentId, unsupportedRuntime);
        }
        return [];
    });
    const agentDefinitionsById = new Map<string, Readonly<{
        id: string;
        identity: Readonly<{ pluginId: string; localId: string }>;
        richDefinition: typeof externalSessionRichDefinition;
    }>>([[
        agentId,
        {
            id: agentId,
            identity: agent,
            richDefinition: input.richDefinition ?? externalSessionRichDefinition,
        },
    ]]);
    if (unsupported && unsupportedRuntime) {
        agentDefinitionsById.set(unsupported.agentId, {
            id: unsupported.agentId,
            identity: unsupported.identity,
            richDefinition: unsupported.richDefinition ?? externalSessionRichDefinition,
        });
        if (!unsupported.cold) {
            runtimes.set(unsupported.agentId, unsupportedRuntime);
        }
    }
    if (input.duplicateAgentDefinition) {
        agentDefinitionsById.set(
            'happier.agent.fixture/duplicate',
            {
                id: 'happier.agent.fixture/duplicate',
                identity: agent,
                richDefinition: externalSessionRichDefinition,
            },
        );
    }
    const registry = {
        contributes: input.contributes ?? {
            agentDefinitionsById,
        },
        agentRuntimesByAgentId: runtimes,
        activateContributionsOnDemand: activate,
    } as unknown as ResolvedExecutablePluginRuntimeRegistry;
    const release = vi.fn(async () => undefined);
    const createFixtureCredential = async () => ({
        installationPrincipalRef: 'installation-principal',
        eventPrincipalRef: 'event-principal',
        eventId: 'session-start',
        secretFile: '/tmp/session-start.secret',
    });
    const createOrReuseCredential = vi.fn<
        QualifiedExternalSessionHookListener['createOrReuseCredential']
    >(createFixtureCredential);
    const restoreCredential = vi.fn<
        QualifiedExternalSessionHookListener['restoreCredential']
    >(async () => ({
        state: 'restored',
        credential: {
            installationPrincipalRef: 'installation-principal',
            eventPrincipalRef: 'event-principal',
            eventId: 'session-start',
            secretFile: '/tmp/session-start.secret',
        },
    }));
    const readCredentialState = vi.fn<
        QualifiedExternalSessionHookListener['readCredentialState']
    >(() => ({ state: 'enabled' }));
    const listener = {
        port: 1234,
        createOrReuseCredential,
        restoreCredential,
        rotateCredential: vi.fn<
            QualifiedExternalSessionHookListener['rotateCredential']
        >(createFixtureCredential),
        readCredentialState,
        enable: vi.fn<QualifiedExternalSessionHookListener['enable']>(
            () => ({ state: 'active' }),
        ),
        disable: vi.fn<QualifiedExternalSessionHookListener['disable']>(
            () => ({ state: 'disabled' }),
        ),
        disableDurableCredential: vi.fn<
            QualifiedExternalSessionHookListener['disableDurableCredential']
        >(() => ({ state: 'disabled' })),
        revokeDurableCredential: vi.fn<
            QualifiedExternalSessionHookListener['revokeDurableCredential']
        >(async () => undefined),
        buildOwnedEntry: vi.fn(() => ({
            hooks: [{
                type: 'command' as const,
                command: '/opt/happier hook --fixture',
                timeout: 1,
            }],
        })),
        buildOwnedEntryPreview: vi.fn(() => ({
            hooks: [{
                type: 'command' as const,
                command: '/opt/happier hook --fixture',
                timeout: 1,
            }],
        })),
        stop: vi.fn(async () => undefined),
    } satisfies QualifiedExternalSessionHookListener;
    const detectCliSnapshot = vi.fn(async () => cliSnapshot());
    const readInventory = vi.fn(async () => ({
        ok: true as const,
        records: [] as ExternalSessionHookInstallationInventoryRecord[],
        diagnostics: [],
    }));
    const readInstallationRecord = vi.fn(async () => (
        installationRecord('active', physicalTargetPath)
    ));
    const readConfigSnapshot = vi.fn(async () => ({
        ok: true as const,
        snapshot: {
            targets: [{
                targetId: 'settings',
                absolutePath: physicalTargetPath,
                collectionId: 'hooks',
                inputIdentity: 'input-v1:fixture',
            }],
        },
    }));
    const applyInstallationAction = vi.fn(async () => ({
        ok: true as const,
        state: 'installed_enabled' as const,
        changedConfiguration: false,
        revision: 2,
    }));
    const dependencies: PluginSessionHookManagementHostDependencies = {
        acquireRuntimeRegistryLease: async () => ({ registry, release }),
        detectCliSnapshot,
        readInventory,
        readInstallationRecord,
        readConfigSnapshot,
        applyInstallationAction,
        ...input.dependencyOverrides,
    };
    const listenerPromise = input.listener ?? Promise.resolve(listener);
    const host = createPluginSessionHookManagementHost({
        machineId: 'machine-1',
        activeServerDir: '/tmp/happier-host-test',
        listener: listenerPromise,
        ...(input.isFeatureEnabled
            ? { isFeatureEnabled: input.isFeatureEnabled }
            : {}),
        dependencies,
    });
    return {
        host,
        listener,
        runtime,
        registry,
        retirement,
        release,
        activate,
        resolveInstallation,
        detectCliSnapshot,
        readInventory: dependencies.readInventory,
        readInstallationRecord: dependencies.readInstallationRecord,
        readConfigSnapshot: dependencies.readConfigSnapshot,
        applyInstallationAction: dependencies.applyInstallationAction,
        setCurrent(value: boolean) {
            current = value;
        },
    };
}

describe('createPluginSessionHookManagementHost', () => {
    it('uses the generated bundled Agent declarations for the auto-link source inventory before activation', async () => {
        const claude = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const codex = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const bundled = loadCurrentBundledPluginLocatorResult({ pluginIds: [claude.pluginId, codex.pluginId] });
        expect(bundled.pluginFailures).toEqual([]);
        const contributes = createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: { loadedPlugins: bundled.loadedPlugins, diagnosticsByPluginId: {} },
            admittedGraph: bundled.admittedGraph,
            provenance: 'first_party',
            contributionDomain: 'daemonRuntime',
        }));
        const fixture = createFixture({ cold: true, contributes });
        try {
            await expect(fixture.host.status({
                machineId: 'machine-1', intent: 'passive_inventory', includeAutoLinkSources: true,
            })).resolves.toMatchObject({
                ok: true,
                autoLinkSourceResult: { ok: true, rows: expect.arrayContaining([
                    expect.objectContaining({
                        agent: claude,
                        qualifiedIdentity: { v: 1, agent: claude, source: { kind: 'claudeConfig', contractVersion: 1 } },
                        enabled: false,
                    }),
                    expect.objectContaining({
                        agent: codex,
                        qualifiedIdentity: { v: 1, agent: codex, source: { kind: 'codexHome', contractVersion: 1 } },
                        enabled: false,
                    }),
                ]) },
            });
            expect(fixture.activate).not.toHaveBeenCalled();
        } finally {
            await fixture.host.dispose();
        }
    });

    it('lists an unconfigured source as off without launching its Agent or listing resume-only sources', async () => {
        const { metadata: _metadata, ...browseOnly } = autoLinkSourceRichDefinition.definition;
        const fixture = createFixture({ cold: true, richDefinition: autoLinkSourceRichDefinition,
            currentAgentWithoutHooks: {
                cold: true, agentId: 'browse-only', identity: { pluginId: 'happier.agent.browse-only', localId: 'browse-only' },
                richDefinition: { ...autoLinkSourceRichDefinition, definition: browseOnly },
            } });
        const response = await fixture.host.status({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            includeAutoLinkSources: true,
        });
        expect(response).toMatchObject({
            ok: true,
            autoLinkSourceResult: { ok: true, rows: [{
                agent,
                qualifiedIdentity: { agent, source: { kind: 'fixtureSource', contractVersion: 1 } },
                sourcePolicyId: expect.stringMatching(/^es-source-policy:v1:[0-9a-f]{64}$/),
                sourceDisplayLabel: expect.any(String),
                enabled: false,
                canChange: false,
            }] },
        });
        expect(fixture.activate).not.toHaveBeenCalled();
    });

    it('preserves authorized hook rows when another Account has no admitted source custody', async () => {
        const secondAgent = { pluginId: agent.pluginId, localId: 'without-hooks' };
        const fixture = createFixture({
            cold: true,
            richDefinition: autoLinkSourceRichDefinition,
            currentAgentWithoutHooks: { cold: true, agentId: 'without-hooks', identity: secondAgent },
        });
        const target = { machineId: 'machine-1', intent: 'passive_inventory', limit: 1 } as const;
        const options = { context: { machineAdmission: {
            machineId: 'machine-1', installationId: 'fixture-installation', role: 'manage', encryptionMode: 'plain',
            actorAccountId: 'requester', custodianAccountId: 'installed-account',
        } } } as const;
        try {
            const hooks = await fixture.host.status(target, options);
            expect(hooks).toEqual({
                ok: true, rows: [{ agent, status: { state: 'not_installed' } }],
                nextCursor: expect.any(String), diagnostics: [],
            });
            await expect(fixture.host.status({ ...target, includeAutoLinkSources: true }, options)).resolves.toEqual({
                ...hooks,
                autoLinkSourceResult: { ok: false, diagnostic: { code: 'permission_denied', retryable: false } },
            });
            if (!hooks.ok || hooks.nextCursor === null) throw new Error('Expected the next hook page');
            await expect(fixture.host.status({
                ...target, cursor: hooks.nextCursor, includeAutoLinkSources: true,
            }, options)).resolves.toEqual({
                ok: true, rows: [{ agent: secondAgent, status: { state: 'not_installed' } }],
                nextCursor: null, diagnostics: [],
            });
        } finally {
            await fixture.host.dispose();
        }
    });

    it('refuses a signed source request before invoking the host and still delivers hooks alone', async () => {
        const fixture = createFixture({ cold: true, richDefinition: autoLinkSourceRichDefinition });
        const installation = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(27));
        const actionId = 'plugins.sessionHooks.status.get';
        const target = { kind: 'machine', machineId: 'machine-1' } as const;
        const principal = { accountId: 'signed-requester', authentication: { kind: 'account', tokenEpoch: 0 },
            authority: 'account_automation' } as const;
        const runStatus = vi.spyOn(fixture.host, 'status');
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
            pluginSessionHookManagementAction: ({ input, context, signal }) => {
                if (!('intent' in input)) throw new Error('Expected the hook inventory Action');
                return fixture.host.status({ ...input, machineId: target.machineId }, { context, signal });
            },
        });
        // The Home HTTP transport is the boundary. The receiver opens its signed Action normally.
        const relay = vi.spyOn(axios, 'post').mockImplementation(async (_url, raw) => {
            const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(raw);
            const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope: body.envelope,
                executionAuthorization: body.executionAuthorization, principal,
                currentMachineId: target.machineId, currentInstallationId: 'installation', currentServerId: 'test-home',
                externalActionMachineRequestPrivateKey: installation.secretKey,
                verifyExecutionAuthorization: async () => true,
                resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'installed-custody', encryption: null } }),
                executor,
            });
            if (result.kind !== 'response') throw new Error(`Unexpected relay result: ${result.kind}`);
            return { status: 200, data: result.response };
        });
        const deliver = (requestId: string, input: JsonValue) => {
            const envelope = { v: 1 as const, requestId, input, target };
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-root', binding: {
                serverIdentityId: 'srv_hook_requester_home', accountId: principal.accountId, authentication: principal.authentication,
                custodianAccountId: 'installed-account', machineId: target.machineId, installationId: 'installation',
                accountEncryptionMode: 'plain', admittedMachineRole: 'manage', actionId, requestId, target,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } });
            return deliverAdmittedExternalActionRoot({ authorization, envelope, credentials: { token: 'requester', encryption: null },
                serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => true });
        };
        try {
            const request = { intent: 'passive_inventory' };
            await expect(deliver('source-request', { ...request, includeAutoLinkSources: true })).resolves.toMatchObject({
                ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
            });
            expect(relay).not.toHaveBeenCalled();
            expect(runStatus).not.toHaveBeenCalled();
            await expect(deliver('hooks-request', request)).resolves.toEqual({
                ok: true, result: { ok: true, rows: [{ agent, status: { state: 'not_installed' } }], nextCursor: null, diagnostics: [] },
            });
            expect(runStatus).toHaveBeenCalledOnce();
        } finally {
            relay.mockRestore();
            await fixture.host.dispose();
        }
    });

    it.each(['plain', 'e2ee'] as const)('uses the admitted Agent Session Settings custody (%s)', async mode => {
        const fixture = createFixture({ cold: true, richDefinition: autoLinkSourceRichDefinition });
        const home = await mkdtemp(join(tmpdir(), 'happier-auto-link-requester-'));
        const channel = await createRequesterCurrentnessSocketHarness();
        const machineAdmission = {
            machineId: 'machine-1', installationId: 'installation', role: 'manage', encryptionMode: mode,
            actorAccountId: 'agent-requester', custodianAccountId: 'installed-account',
        } as const;
        const token = `fixture-agent-${mode}`;
        const key = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(28));
        const target = { machineId: machineAdmission.machineId, intent: 'passive_inventory', includeAutoLinkSources: true } as const;
        let prepared: Awaited<ReturnType<typeof prepareRequesterSessionBootstrap>> = null;
        try {
            const ambient = await fixture.host.status(target);
            const source = ambient.ok && ambient.autoLinkSourceResult?.ok ? ambient.autoLinkSourceResult.rows[0] : undefined;
            expect(source?.enabled).toBe(false);
            if (!source) throw new Error('Expected the Agent default source');
            const { machineId, qualifiedIdentity, sourcePolicyId } = source;
            let onConnectedProfileRead: ((signal: AbortSignal | undefined) => Promise<{ status: number; data: object }>) | undefined;
            const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
                expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
                switch (new URL(String(url)).pathname) {
                    case '/v1/account/profile':
                        return String(config?.headers?.Accept).includes('connected-accounts')
                            ? await (onConnectedProfileRead?.(config?.signal as AbortSignal | undefined) ?? { status: 503, data: {} })
                            : { status: 200, data: { id: machineAdmission.actorAccountId } };
                    case '/v1/account/encryption/currentness': return { status: 200, data: {
                        mode, version: 1, settingsVersion: 1, updatedAt: 1, accountScopedWriteV2At: mode === 'e2ee' ? 1 : null,
                        signingKeyFingerprint: null, contentKeyFingerprint: null,
                    } };
                    case '/v1/account/encryption': return { status: 200, data: { mode, updatedAt: 1 } };
                    case '/v2/account/settings': return { status: 200, data: {
                        version: 1,
                        content: { t: 'plain', v: { externalSessionsSettingsV1: {
                            v: 1, autoLinkSourcePolicies: [{ machineId, qualifiedIdentity, sourcePolicyId, enabledAtMs: 1 }],
                        } } },
                    } };
                    default: throw new Error(`Unexpected requester Home read ${String(url)}`);
                }
            });
            try {
                prepared = await prepareRequesterSessionBootstrap({
                    ownRequestEvidence: { kind: 'admitted' },
                    credentials: { token, encryption: mode === 'plain' ? null
                        : { type: 'dataKey', publicKey: key.publicKey, machineKey: key.secretKey } },
                    attribution: { serverId: 'test-home', accountId: machineAdmission.actorAccountId,
                        machineId, installationId: machineAdmission.installationId },
                    boundary: { serverId: 'test-home', serverHttpBaseUrl: channel.serverUrl, happyHomeDir: home,
                        getObservedServerIdentityId: () => 'srv_hook_requester_home' },
                    machineAdmission, verifyMachineAdmissionCurrent: async () => true,
                    boundSessionId: 'agent-session',
                });
                if (!prepared) throw new Error('Expected an admitted Agent Session');
                const executor = createPluginSessionHookManagementActionExecutor({ machineId, host: fixture.host,
                    readFeatureDecision: () => createFeatureDecision({ featureId: PLUGIN_SESSION_HOOK_MANAGEMENT_FEATURE_ID,
                        state: 'enabled', blockedBy: null, blockerCode: 'none', diagnostics: [], evaluatedAt: 1,
                        scope: { scopeKind: 'runtime', machineId } }),
                });
                const context = {
                    surface: 'agent', authority: 'account_automation', machineAdmission,
                    requesterSessionBootstrap: prepared.admitted,
                    actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
                } as const;
                await expect(executor.execute('plugins.sessionHooks.status.get', target, { context })).resolves.toMatchObject({ ok: true, result: {
                    ok: true, rows: [{ agent, status: { state: 'not_installed' } }],
                    autoLinkSourceResult: mode === 'plain'
                        ? { ok: true, rows: [expect.objectContaining({ sourcePolicyId, enabled: true, canChange: true })] }
                        : { ok: false, diagnostic: { code: 'permission_denied', retryable: false } },
                } });
                expect(get.mock.calls.some(([url]) => String(url).endsWith('/v2/account/settings'))).toBe(mode === 'plain');
                if (mode === 'plain') {
                    const catalog = autoLinkSourceRichDefinition.definition;
                    const profileFixture = createFixture({ cold: true, richDefinition: {
                        ...autoLinkSourceRichDefinition,
                        definition: { ...catalog, surfaces: { externalSession: { sources: [
                            ...catalog.surfaces.externalSession.sources,
                            {
                                sourceKind: 'fixtureProfile',
                                schema: { fields: [
                                    { name: 'kind', kind: 'literal', value: 'fixtureProfile' },
                                    { name: 'serviceId', kind: 'string' },
                                    { name: 'profileId', kind: 'string' },
                                ] },
                                key: { segments: [{ kind: 'field', field: 'profileId' }] },
                                instances: [{
                                    kind: 'connectedServiceProfiles', serviceId: 'openai-codex',
                                    fields: { serviceId: 'serviceId', profileId: 'profileId' },
                                }],
                            },
                        ] } } },
                    } });
                    try {
                        await expect(profileFixture.host.status(target, { context })).resolves.toMatchObject({
                            ok: true, rows: [{ agent, status: { state: 'not_installed' } }],
                            autoLinkSourceResult: { ok: false, diagnostic: { code: 'operation_failed', retryable: true } },
                        });

                        const profileStarted = Promise.withResolvers<AbortSignal | undefined>();
                        const profileReply = Promise.withResolvers<{ status: number; data: object }>();
                        onConnectedProfileRead = async signal => {
                            profileStarted.resolve(signal);
                            return await profileReply.promise;
                        };
                        const controller = new AbortController();
                        const profileExecutor = createPluginSessionHookManagementActionExecutor({
                            machineId, host: profileFixture.host,
                            readFeatureDecision: () => createFeatureDecision({
                                featureId: PLUGIN_SESSION_HOOK_MANAGEMENT_FEATURE_ID,
                                state: 'enabled', blockedBy: null, blockerCode: 'none', diagnostics: [], evaluatedAt: 1,
                                scope: { scopeKind: 'runtime', machineId },
                            }),
                        });
                        const pending = profileExecutor.execute('plugins.sessionHooks.status.get', target, {
                            context, signal: controller.signal,
                        });
                        const profileSignal = await Promise.race([
                            profileStarted.promise,
                            pending.then(() => undefined),
                        ]);
                        try {
                            controller.abort();
                            expect(profileSignal?.aborted).toBe(true);
                        } finally {
                            profileReply.resolve({ status: 503, data: {} });
                        }
                        await expect(pending).resolves.toMatchObject({ ok: false, errorCode: 'action_canceled' });
                    } finally {
                        await profileFixture.host.dispose();
                    }
                }
            } finally {
                await prepared?.cleanupOnFailure();
                get.mockRestore();
            }
        } finally {
            await channel.close();
            await fixture.host.dispose();
            await rm(home, { recursive: true, force: true });
        }
    });

    it('keeps passive mount and reconnect inventory launch-free', async () => {
        // Catalog presence, not an already-activated runtime lease, decides who
        // appears. A never-run Agent still owes the user a truthful row, and
        // producing it must not start the plugin.
        const cold = createFixture({ cold: true });
        for (const target of [
            { agent },
            {},
        ] as const) {
            await expect(cold.host.status({
                machineId: 'machine-1',
                intent: 'passive_inventory',
                ...target,
                limit: 50,
            })).resolves.toMatchObject({
                ok: true,
                rows: [{ agent, status: { state: 'not_installed' } }],
                nextCursor: null,
            });
        }
        expect(cold.activate).not.toHaveBeenCalled();
        expect(cold.detectCliSnapshot).not.toHaveBeenCalled();
        expect(cold.resolveInstallation).not.toHaveBeenCalled();
    });

    it('keeps a never-run Agent out of the inventory only when the catalog does not declare External Sessions', async () => {
        const cold = createFixture({
            cold: true,
            dependencyOverrides: {
                acquireRuntimeRegistryLease: async () => ({
                    registry: {
                        contributes: {
                            agentDefinitionsById: new Map([[
                                agentId,
                                { id: agentId, identity: agent },
                            ]]),
                        },
                        agentRuntimesByAgentId: new Map(),
                        activateContributionsOnDemand: async () => [],
                    } as unknown as ResolvedExecutablePluginRuntimeRegistry,
                    release: async () => undefined,
                }),
            },
        });

        await expect(cold.host.status({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            limit: 50,
        })).resolves.toMatchObject({ ok: true, rows: [] });
    });

    it('projects durable custody for a never-run Agent as uninstallable unavailable truth', async () => {
        const cold = createFixture({
            cold: true,
            dependencyOverrides: {
                readInventory: async () => ({
                    ok: true,
                    records: [inventoryRecord(fixtureHostInstallationId)],
                    diagnostics: [],
                }),
            },
        });

        await expect(cold.host.status({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            limit: 50,
        })).resolves.toMatchObject({
            ok: true,
            rows: [{
                agent,
                status: {
                    state: 'unavailable',
                    installationId: fixtureHostInstallationId,
                },
            }],
        });
        expect(cold.activate).not.toHaveBeenCalled();
        expect(cold.resolveInstallation).not.toHaveBeenCalled();
    });

    it('projects a current Agent without custody as passive not-installed truth without activating or resolving it', async () => {
        const fixture = createFixture();

        await expect(fixture.host.status({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            agent,
            limit: 50,
        })).resolves.toMatchObject({
            ok: true,
            rows: [{
                agent,
                status: { state: 'not_installed' },
            }],
        });

        expect(fixture.activate).not.toHaveBeenCalled();
        expect(fixture.detectCliSnapshot).not.toHaveBeenCalled();
        expect(fixture.resolveInstallation).not.toHaveBeenCalled();
    });

    it('projects a current External Sessions Agent without hook support as passive unsupported truth', async () => {
        const unsupportedAgent = {
            pluginId: 'happier.agent.fixture',
            localId: 'without-hooks',
        } as const;
        const fixture = createFixture({
            currentAgentWithoutHooks: {
                agentId: 'without-hooks',
                identity: unsupportedAgent,
            },
        });

        await expect(fixture.host.status({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            limit: 50,
        })).resolves.toMatchObject({
            ok: true,
            rows: [
                {
                    agent,
                    status: { state: 'not_installed' },
                },
                {
                    agent: unsupportedAgent,
                    status: {
                        state: 'unsupported',
                        reason: 'installation_unsupported',
                    },
                },
            ],
        });

        await expect(fixture.host.status({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            agent: unsupportedAgent,
            limit: 50,
        })).resolves.toMatchObject({
            ok: true,
            rows: [
                {
                    agent: unsupportedAgent,
                    status: {
                        state: 'unsupported',
                        reason: 'installation_unsupported',
                    },
                },
            ],
        });

        await expect(fixture.host.status({
            machineId: 'machine-1',
            intent: 'install_preview',
            agent: unsupportedAgent,
        })).resolves.toEqual({
            ok: false,
            diagnostic: {
                code: 'installation_unsupported',
                retryable: false,
            },
        });

        expect(fixture.activate).not.toHaveBeenCalled();
        expect(fixture.detectCliSnapshot).not.toHaveBeenCalled();
        expect(fixture.resolveInstallation).not.toHaveBeenCalled();

        const cold = createFixture({
            cold: true,
            currentAgentWithoutHooks: {
                agentId: 'without-hooks',
                identity: unsupportedAgent,
                cold: true,
            },
        });
        await expect(cold.host.status({
            machineId: 'machine-1',
            intent: 'install_preview',
            agent: unsupportedAgent,
        })).resolves.toEqual({
            ok: false,
            diagnostic: {
                code: 'installation_unsupported',
                retryable: false,
            },
        });
        expect(cold.activate).toHaveBeenCalledOnce();
        expect(cold.detectCliSnapshot).not.toHaveBeenCalled();
        expect(cold.resolveInstallation).not.toHaveBeenCalled();
    });

    it('refuses a selected variant whose shell dialect the current platform cannot execute', async () => {
        // The declared dialect selects the host serializer that quotes the
        // generated command. Installing a POSIX-quoted entry on Windows would
        // report a ready installation whose hook can never run, so resolution
        // fails closed before any credential, config, or custody effect.
        const dialectVariant = (
            shellDialect: string,
        ): AgentExternalSessionHookInstallationVariant => ({
            ...variant,
            // Fixture boundary: the host's platform table is keyed by the
            // declared dialect id, which this suite varies independently of
            // the SDK union currently published to the CLI.
            events: [{
                ...variant.events[0]!,
                command: { kind: 'happier_observation_v1', shellDialect },
            }],
        } as unknown as AgentExternalSessionHookInstallationVariant);

        for (const [platform, shellDialect] of [
            ['win32', 'posix'],
            ['darwin', 'windows_cmd'],
            ['darwin', 'powershell_encoded'],
            ['linux', 'windows_cmd'],
        ] as const) {
            const fixture = createFixture({
                installationVariant: dialectVariant(shellDialect),
                dependencyOverrides: {
                    readInstallationRecord: async () => null,
                },
            });
            await withPlatform(platform, async () => {
                await expect(fixture.host.status({
                    machineId: 'machine-1',
                    intent: 'install_preview',
                    agent,
                })).resolves.toEqual({
                    ok: false,
                    diagnostic: {
                        code: 'installation_unsupported',
                        retryable: false,
                    },
                });
                await expect(fixture.host.install({
                    machineId: 'machine-1',
                    agent,
                    expectedPreviewId: fixtureExpectedPreviewId,
                })).resolves.toEqual({
                    ok: false,
                    diagnostic: {
                        code: 'installation_unsupported',
                        retryable: false,
                    },
                });
            });
            expect(fixture.listener.createOrReuseCredential)
                .not.toHaveBeenCalled();
            expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
        }

        for (const [platform, shellDialect] of [
            ['win32', 'windows_cmd'],
            ['win32', 'powershell_encoded'],
            ['darwin', 'posix'],
            ['linux', 'posix'],
        ] as const) {
            const fixture = createFixture({
                installationVariant: dialectVariant(shellDialect),
                dependencyOverrides: {
                    readInstallationRecord: async () => null,
                },
            });
            await withPlatform(platform, async () => {
                await expect(fixture.host.status({
                    machineId: 'machine-1',
                    intent: 'install_preview',
                    agent,
                })).resolves.toMatchObject({
                    ok: true,
                    rows: [{
                        status: {
                            state: 'not_installed',
                            installPreview: { previewId: expect.any(String) },
                        },
                    }],
                });
            });
        }
    });

    it('activates and resolves exactly one cold-Agent install preview and fails closed when activation fails', async () => {
        const cold = createFixture({ cold: true });
        await expect(cold.host.status({
            machineId: 'machine-1',
            intent: 'install_preview',
            agent,
        })).resolves.toMatchObject({
            ok: true,
            rows: [{
                status: {
                    state: 'not_installed',
                    installPreview: {
                        previewId: expect.stringMatching(
                            /^hook-install-preview:v1:[0-9a-f]{64}$/u,
                        ),
                        targets: [{
                            targetId: 'settings',
                            absolutePath: '/private/tmp/agent-settings.json',
                            changes: [{
                                kind: 'append_json_array_entry',
                                collectionId: 'hooks',
                                eventId: 'session-start',
                                nativeEventName: 'SessionStart',
                                entry: {
                                    matcher: null,
                                    hooks: [{
                                        type: 'command',
                                        command:
                                            '/opt/happier hook --fixture',
                                        timeout: 1,
                                    }],
                                },
                            }],
                        }],
                    },
                },
            }],
        });
        expect(cold.activate).toHaveBeenCalledOnce();
        expect(cold.resolveInstallation).toHaveBeenCalledOnce();

        const failed = createFixture({
            cold: true,
            dependencyOverrides: {
                acquireRuntimeRegistryLease: async () => ({
                    registry: {
                        contributes: {
                            agentDefinitionsById: new Map([[
                                agentId,
                                {
                                    id: agentId,
                                    identity: agent,
                                    richDefinition:
                                        externalSessionRichDefinition,
                                },
                            ]]),
                        },
                        agentRuntimesByAgentId: new Map(),
                        activateContributionsOnDemand: async () => {
                            throw new Error('activation failed');
                        },
                    } as unknown as ResolvedExecutablePluginRuntimeRegistry,
                    release: async () => undefined,
                }),
            },
        });
        await expect(failed.host.status({
            machineId: 'machine-1',
            intent: 'install_preview',
            agent,
        })).resolves.toMatchObject({
            ok: false,
            diagnostic: { code: 'operation_failed' },
        });
    });

    it('fails install preview before readiness when custody already exists or appears during activation', async () => {
        const existing = createFixture({
            cold: true,
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [
                        inventoryRecord(
                            fixtureHostInstallationId,
                            'disabled',
                        ),
                    ],
                    diagnostics: [],
                })),
            },
        });
        await expect(existing.host.status({
            machineId: 'machine-1',
            intent: 'install_preview',
            agent,
        })).resolves.toMatchObject({
            ok: false,
            diagnostic: { code: 'concurrent_edit' },
        });
        expect(existing.activate).not.toHaveBeenCalled();
        expect(existing.detectCliSnapshot).not.toHaveBeenCalled();
        expect(existing.resolveInstallation).not.toHaveBeenCalled();

        let inventoryRead = 0;
        const appeared = createFixture({
            cold: true,
            dependencyOverrides: {
                readInventory: vi.fn(async () => {
                    inventoryRead += 1;
                    return {
                        ok: true as const,
                        records: inventoryRead === 1
                            ? []
                            : [inventoryRecord(
                                fixtureHostInstallationId,
                                'disabled',
                            )],
                        diagnostics: [],
                    };
                }),
            },
        });
        await expect(appeared.host.status({
            machineId: 'machine-1',
            intent: 'install_preview',
            agent,
        })).resolves.toMatchObject({
            ok: false,
            diagnostic: { code: 'concurrent_edit' },
        });
        expect(appeared.activate).toHaveBeenCalledOnce();
        expect(appeared.detectCliSnapshot).not.toHaveBeenCalled();
        expect(appeared.resolveInstallation).not.toHaveBeenCalled();
    });

    it('does not publish a stale install preview when custody appears during the sole Agent resolve', async () => {
        let custodyPresent = false;
        const fixture = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: custodyPresent
                        ? [inventoryRecord(fixtureHostInstallationId, 'disabled')]
                        : [],
                    diagnostics: [],
                })),
            },
        });
        fixture.resolveInstallation.mockImplementationOnce(async () => {
            custodyPresent = true;
            return {
                ok: true,
                value: {
                    kind: 'supported',
                    variantId: variant.variantId,
                    targets: [{
                        targetId: 'settings',
                        absolutePath: '/private/tmp/agent-settings.json',
                    }],
                    readiness: { kind: 'ready' },
                },
            };
        });

        await expect(fixture.host.status({
            machineId: 'machine-1',
            intent: 'install_preview',
            agent,
        })).resolves.toMatchObject({
            ok: false,
            diagnostic: { code: 'concurrent_edit' },
        });

        expect(fixture.resolveInstallation).toHaveBeenCalledOnce();
    });

    it('propagates caller cancellation into the Agent installation-resolution signal', async () => {
        const fixture = createFixture();
        const caller = new AbortController();

        await fixture.host.status({
            machineId: 'machine-1',
            intent: 'install_preview',
            agent,
        }, { signal: caller.signal });

        const resolutionRequest = fixture.resolveInstallation.mock.calls[0]?.[0];
        if (!resolutionRequest) throw new Error('expected installation resolution');
        expect(resolutionRequest.signal.aborted).toBe(false);
        caller.abort();
        expect(resolutionRequest.signal.aborted).toBe(true);
    });

    it('fails the whole status request when the authoritative registry is unavailable', async () => {
        const fixture = createFixture({
            dependencyOverrides: {
                acquireRuntimeRegistryLease: async () => {
                    throw new Error('registry unavailable');
                },
            },
        });
        await expect(fixture.host.status({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            limit: 50,
        })).resolves.toMatchObject({
            ok: false,
            diagnostic: { code: 'operation_failed' },
        });
    });

    it('resolves installed Agent readiness against its exact durable custody', async () => {
        const records = [inventoryRecord(fixtureHostInstallationId)];
        const fixture = createFixture({
            dependencyOverrides: {
                readInventory: async () => ({
                    ok: true,
                    records,
                    diagnostics: [],
                }),
            },
        });
        const result = await fixture.host.status({
            machineId: 'machine-1',
            intent: 'installation_recheck',
            agent,
            installationId: fixtureHostInstallationId,
        });
        expect(result).toMatchObject({ ok: true, rows: { length: 1 } });
        expect(fixture.detectCliSnapshot).toHaveBeenCalledOnce();
        expect(fixture.resolveInstallation).toHaveBeenCalledOnce();
    });

    it('waits for a concurrent Disable and rechecks the resulting custody instead of resolving stale active state', async () => {
        let record = installationRecord('active');
        let releaseDisable!: () => void;
        const disableGate = new Promise<void>((resolve) => {
            releaseDisable = resolve;
        });
        const disableStarted = vi.fn();
        const fixture = createFixture({
            dependencyOverrides: {
                readInstallationRecord: vi.fn(async () => record),
                applyInstallationAction: vi.fn(async (request) => {
                    if (request.action !== 'disable') {
                        throw new Error(`Unexpected action ${request.action}`);
                    }
                    disableStarted();
                    await disableGate;
                    record = {
                        ...record,
                        state: 'disabled',
                        revision: record.revision + 1,
                    };
                    return {
                        ok: true as const,
                        state: 'installed_disabled' as const,
                        changedConfiguration: false,
                        revision: record.revision,
                    };
                }),
            },
        });

        const disabling = fixture.host.disable({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        });
        await vi.waitFor(() => expect(disableStarted).toHaveBeenCalledOnce());
        const rechecking = fixture.host.status({
            machineId: 'machine-1',
            intent: 'installation_recheck',
            agent,
            installationId: fixtureHostInstallationId,
        });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(fixture.resolveInstallation).not.toHaveBeenCalled();

        releaseDisable();
        await expect(disabling).resolves.toMatchObject({
            ok: true,
            status: { state: 'installed_disabled' },
        });
        await expect(rechecking).resolves.toMatchObject({
            ok: true,
            rows: [{
                status: {
                    state: 'installed_disabled',
                    installationId: fixtureHostInstallationId,
                },
            }],
        });
        expect(fixture.resolveInstallation).toHaveBeenCalledOnce();
    });

    it('point-queries only the selected installation when one Agent has two durable rows', async () => {
        const fixture = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [
                        inventoryRecord('installation-other', 'disabled'),
                        inventoryRecord(
                            fixtureHostInstallationId,
                            'disabled',
                        ),
                    ],
                    diagnostics: [],
                })),
                readInstallationRecord: vi.fn(
                    async () => installationRecord('disabled'),
                ),
            },
        });

        await expect(fixture.host.status({
            machineId: 'machine-1',
            intent: 'installation_recheck',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toMatchObject({
            ok: true,
            rows: [{
                status: {
                    state: 'installed_disabled',
                    installationId: fixtureHostInstallationId,
                },
            }],
            nextCursor: null,
        });

        expect(fixture.readInventory).not.toHaveBeenCalled();
        expect(fixture.readInstallationRecord).toHaveBeenCalledTimes(3);
        expect(fixture.resolveInstallation).toHaveBeenCalledOnce();
        expect(fixture.resolveInstallation.mock.calls[0]![0])
            .toHaveProperty('custody');
    });

    it.each([
        [
            'missing record',
            null,
        ],
        [
            'cross-machine record',
            {
                ...installationRecord('disabled'),
                machineId: 'machine-2',
            },
        ],
        [
            'cross-Agent record',
            {
                ...installationRecord('disabled'),
                qualifiedAgent: {
                    pluginId: agent.pluginId,
                    localId: 'other',
                },
            },
        ],
        [
            'mismatched installation id',
            {
                ...installationRecord('disabled'),
                hostInstallationId: 'installation-other',
            },
        ],
    ])(
        'rejects an installation point query with a %s before activation or Agent work',
        async (_reason, record) => {
            const fixture = createFixture({
                cold: true,
                dependencyOverrides: {
                    readInstallationRecord: vi.fn(async () => record),
                },
            });

            await expect(fixture.host.status({
                machineId: 'machine-1',
                intent: 'installation_recheck',
                agent,
                installationId: fixtureHostInstallationId,
            })).resolves.toMatchObject({
                ok: false,
                diagnostic: { code: 'installation_replaced' },
            });

            expect(fixture.activate).not.toHaveBeenCalled();
            expect(fixture.readInventory).not.toHaveBeenCalled();
            expect(fixture.detectCliSnapshot).not.toHaveBeenCalled();
            expect(fixture.resolveInstallation).not.toHaveBeenCalled();
        },
    );

    it('rejects ambiguous and retired exact Agent generations before Agent work', async () => {
        const ambiguous = createFixture({ duplicateAgentDefinition: true });
        await expect(ambiguous.host.status({
            machineId: 'machine-1',
            intent: 'installation_recheck',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toMatchObject({
            ok: false,
        });
        expect(ambiguous.activate).not.toHaveBeenCalled();
        expect(ambiguous.detectCliSnapshot).not.toHaveBeenCalled();
        expect(ambiguous.resolveInstallation).not.toHaveBeenCalled();

        const retired = createFixture();
        retired.setCurrent(false);
        retired.retirement.abort();
        await expect(retired.host.status({
            machineId: 'machine-1',
            intent: 'installation_recheck',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toMatchObject({
            ok: false,
        });
        expect(retired.activate).not.toHaveBeenCalled();
        expect(retired.detectCliSnapshot).not.toHaveBeenCalled();
        expect(retired.resolveInstallation).not.toHaveBeenCalled();
    });

    it('reports an active installation as installation-bound needs-attention when listener startup failed', async () => {
        const fixture = createFixture({
            listener: Promise.reject(new Error('listener unavailable')),
            dependencyOverrides: {
                readInventory: async () => ({
                    ok: true,
                    records: [inventoryRecord(fixtureHostInstallationId)],
                    diagnostics: [],
                }),
            },
        });
        await expect(fixture.host.status({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            agent,
            limit: 50,
        })).resolves.toMatchObject({
            ok: true,
            rows: [{
                status: {
                    state: 'needs_attention',
                    installationId: fixtureHostInstallationId,
                    diagnostic: { code: 'listener_unavailable' },
                },
            }],
        });
        expect(fixture.detectCliSnapshot).not.toHaveBeenCalled();
        expect(fixture.resolveInstallation).not.toHaveBeenCalled();
        expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
    });

    it.each(['install', 'enable'] as const)(
        'refuses %s with listener_unavailable before changing durable custody',
        async (action) => {
            const unavailableListener = Promise.reject<
                QualifiedExternalSessionHookListener
            >(new Error('listener unavailable'));
            unavailableListener.catch(() => undefined);
            const fixture = createFixture({
                listener: unavailableListener,
                dependencyOverrides: {
                    readInstallationRecord: async () => (
                        action === 'install'
                            ? null
                            : installationRecord('disabled')
                    ),
                },
            });

            const response = action === 'install'
                ? await fixture.host.install({
                    machineId: 'machine-1',
                    agent,
                    expectedPreviewId: fixtureExpectedPreviewId,
                })
                : await fixture.host.enable({
                    machineId: 'machine-1',
                    agent,
                    installationId: fixtureHostInstallationId,
                });

            expect(response).toEqual({
                ok: false,
                diagnostic: {
                    code: 'listener_unavailable',
                    retryable: true,
                },
            });
            expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
            expect(fixture.listener.createOrReuseCredential)
                .not.toHaveBeenCalled();
        },
    );

    it('rejects an active installation recheck before Agent readiness when its ingress principal is not enabled', async () => {
        const fixture = createFixture();
        fixture.listener.readCredentialState.mockReturnValue({
            state: 'revoked',
        });

        await expect(fixture.host.status({
            machineId: 'machine-1',
            intent: 'installation_recheck',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toMatchObject({
            ok: true,
            rows: [{
                status: {
                    state: 'needs_attention',
                    installationId: fixtureHostInstallationId,
                    diagnostic: { code: 'listener_unavailable' },
                },
            }],
            nextCursor: null,
        });

        expect(fixture.detectCliSnapshot).not.toHaveBeenCalled();
        expect(fixture.resolveInstallation).not.toHaveBeenCalled();
    });

    it('reads custody once per hydration and queues one reload pass without config writes', async () => {
        let pass = 0;
        let releaseFirstRead!: () => void;
        const firstRead = new Promise<void>((resolve) => {
            releaseFirstRead = resolve;
        });
        const fixture = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => {
                    if (pass === 0) {
                        pass += 1;
                        await firstRead;
                    }
                    return {
                        ok: true as const,
                        records: [],
                        diagnostics: [],
                    };
                }),
            },
        });

        const firstHydration = fixture.host.hydrate();
        const queuedHydration = fixture.host.hydrate();
        releaseFirstRead();
        await Promise.all([firstHydration, queuedHydration]);

        expect(fixture.readInventory).toHaveBeenCalledTimes(2);
        expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
        expect(fixture.resolveInstallation).not.toHaveBeenCalled();
    });

    it('checks every active custody record without re-reading the inventory during hydration', async () => {
        const records = Array.from({ length: 51 }, (_, index) => inventoryRecord(`installation-${index}`));
        const fixture = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({ ok: true as const, records, diagnostics: [] })),
                readInstallationRecord: vi.fn(async () => null),
            },
        });
        await fixture.host.hydrate();
        expect(fixture.readInventory).toHaveBeenCalledOnce();
        expect(fixture.readInstallationRecord).toHaveBeenCalledTimes(records.length);
        expect(fixture.listener.enable).not.toHaveBeenCalled();
    });

    it('restores active Hook ingress before the first Agent demand on a cold daemon', async () => {
        const fixture = createFixture({
            cold: true,
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [inventoryRecord(fixtureHostInstallationId)],
                    diagnostics: [],
                })),
            },
        });
        await fixture.host.hydrate({ reason: 'bootstrap' });

        await expect(fixture.host.status({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            agent,
            limit: 50,
        })).resolves.toMatchObject({
            ok: true,
            rows: [{ status: {
                state: 'installed_enabled',
                installationId: fixtureHostInstallationId,
            } }],
        });
        expect(fixture.listener.enable).toHaveBeenCalledWith('event-principal');
        expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
    });

    it.each([null, 'omitted'] as const)('restores and rotates an installed hook with matcher %s without changing settings', async (matcher) => {
        const record = installationRecord();
        const ownedEntry = record.ownedEntries[0]!;
        const fixture = createFixture({
            dependencyOverrides: {
                readInstallationRecord: vi.fn(async () => ({
                    ...record,
                    ownedEntries: [{
                        ...ownedEntry,
                        entry: matcher === 'omitted'
                            ? { hooks: ownedEntry.entry.hooks! }
                            : ownedEntry.entry,
                    }],
                })),
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [inventoryRecord(fixtureHostInstallationId)],
                    diagnostics: [],
                })),
            },
        });
        await fixture.host.hydrate({ reason: 'bootstrap' });
        expect(fixture.listener.restoreCredential).toHaveBeenCalledOnce();
        expect(fixture.listener.createOrReuseCredential).not.toHaveBeenCalled();
        expect(fixture.listener.rotateCredential).not.toHaveBeenCalled();
        expect(fixture.listener.enable).toHaveBeenCalledOnce();
        expect(fixture.activate).not.toHaveBeenCalled();
        expect(fixture.detectCliSnapshot).not.toHaveBeenCalled();
        expect(fixture.resolveInstallation).not.toHaveBeenCalled();
        expect(fixture.applyInstallationAction).not.toHaveBeenCalled();

        fixture.listener.enable.mockClear();
        await fixture.host.hydrate({ reason: 'plugin_reload' });
        expect(fixture.listener.restoreCredential).toHaveBeenCalledTimes(2);
        expect(fixture.listener.rotateCredential).toHaveBeenCalledOnce();
        expect(fixture.listener.enable).toHaveBeenCalledOnce();
        expect(fixture.activate).not.toHaveBeenCalled();
        expect(fixture.detectCliSnapshot).not.toHaveBeenCalled();
        expect(fixture.resolveInstallation).not.toHaveBeenCalled();
        expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
    });

    it('revokes every event and leaves the installation disabled when reload rotation fails partway through', async () => {
        const twoEventVariant = {
            ...variant,
            events: [
                ...variant.events,
                {
                    eventId: 'session-stop',
                    targetId: 'settings',
                    nativeEventName: 'Stop',
                    command: {
                        kind: 'happier_observation_v1' as const,
                        shellDialect: 'posix' as const,
                    },
                },
            ],
        } satisfies AgentExternalSessionHookInstallationVariant;
        let durableRecord: ExternalSessionHookInstallationRecord = {
            ...installationRecord(),
            ownedEntries: [
                ...installationRecord().ownedEntries,
                {
                    ...installationRecord().ownedEntries[0]!,
                    eventId: 'session-stop',
                    nativeEventName: 'Stop',
                    entryIndex: 1,
                },
            ],
        };
        const durableSecrets = new Map<string, 'old' | 'new'>([
            ['session-start', 'old'],
            ['session-stop', 'old'],
        ]);
        const activeEventRefs = new Set<string>();
        const fixture = createFixture({
            installationVariant: twoEventVariant,
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [inventoryRecord(
                        fixtureHostInstallationId,
                        durableRecord.state,
                    )],
                    diagnostics: [],
                })),
                readInstallationRecord: vi.fn(async () => durableRecord),
                applyInstallationAction: vi.fn(async (request) => {
                    expect(request.action).toBe('disable');
                    durableRecord = {
                        ...durableRecord,
                        state: 'disabled',
                        revision: durableRecord.revision + 1,
                    };
                    return {
                        ok: true as const,
                        state: 'installed_disabled' as const,
                        changedConfiguration: false,
                        revision: durableRecord.revision,
                    };
                }),
            },
        });
        const credentialFor = (eventId: string) => ({
            installationPrincipalRef: 'installation-principal',
            eventPrincipalRef: `event-principal:${eventId}`,
            eventId,
            secretFile: `/private/tmp/${eventId}.secret`,
        });
        fixture.listener.restoreCredential.mockImplementation(async (input) => {
            const secret = durableSecrets.get(input.eventId);
            return secret
                ? {
                    state: 'restored' as const,
                    credential: credentialFor(input.eventId),
                }
                : {
                    state: 'unavailable' as const,
                    reason: 'missing' as const,
                };
        });
        fixture.listener.rotateCredential.mockImplementation(async (input) => {
            if (input.eventId === 'session-start') {
                durableSecrets.set(input.eventId, 'new');
                return credentialFor(input.eventId);
            }
            throw new Error('second event rotation failed');
        });
        fixture.listener.enable.mockImplementation((eventPrincipalRef) => {
            activeEventRefs.add(eventPrincipalRef);
            return { state: 'active' };
        });
        fixture.listener.disable.mockImplementation((eventPrincipalRef) => {
            activeEventRefs.delete(eventPrincipalRef);
            return { state: 'disabled' };
        });
        fixture.listener.revokeDurableCredential.mockImplementation(async (input) => {
            durableSecrets.delete(input.eventId);
        });

        await fixture.host.hydrate({ reason: 'plugin_reload' });

        expect(fixture.listener.rotateCredential).toHaveBeenCalledTimes(2);
        expect(fixture.listener.revokeDurableCredential).toHaveBeenCalledTimes(2);
        expect(new Set(fixture.listener.revokeDurableCredential.mock.calls.map(
            ([input]) => input.eventId,
        ))).toEqual(new Set(['session-start', 'session-stop']));
        expect(durableSecrets.size).toBe(0);
        expect(durableRecord.state).toBe('disabled');

        // A fresh bootstrap must see disabled durable custody and neither
        // restore nor enable the mixed old/new secrets that existed before
        // the failed rotation.
        fixture.listener.restoreCredential.mockClear();
        fixture.listener.enable.mockClear();
        await fixture.host.hydrate({ reason: 'bootstrap' });

        expect(fixture.listener.restoreCredential).not.toHaveBeenCalled();
        expect(fixture.listener.enable).not.toHaveBeenCalled();
        expect(activeEventRefs).toEqual(new Set());
    });

    /**
     * Drives the canonical two-event reload rotation failure: event one
     * rotates to a new durable secret, event two fails mid-rotation, and the
     * durable cleanup of the resulting mixed old/new set fails at the boundary
     * the caller names. The returned `state` holds the simulated durable
     * record, the surviving durable secrets, and every applied custody action.
     */
    function createTwoEventRotationWithFailedDurableCleanup(input: Readonly<{
        disablePersist: 'fails' | 'succeeds';
        secondRevoke: 'fails' | 'succeeds';
    }>) {
        const twoEventVariant = {
            ...variant,
            events: [
                ...variant.events,
                {
                    eventId: 'session-stop',
                    targetId: 'settings',
                    nativeEventName: 'Stop',
                    command: {
                        kind: 'happier_observation_v1' as const,
                        shellDialect: 'posix' as const,
                    },
                },
            ],
        } satisfies AgentExternalSessionHookInstallationVariant;
        const state: {
            record: ExternalSessionHookInstallationRecord;
            secrets: Map<string, 'old' | 'new'>;
            actions: string[];
        } = {
            record: {
                ...installationRecord(),
                ownedEntries: [
                    ...installationRecord().ownedEntries,
                    {
                        ...installationRecord().ownedEntries[0]!,
                        eventId: 'session-stop',
                        nativeEventName: 'Stop',
                        entryIndex: 1,
                    },
                ],
            },
            secrets: new Map<string, 'old' | 'new'>([
                ['session-start', 'old'],
                ['session-stop', 'old'],
            ]),
            actions: [],
        };
        const applyInstallationAction = vi.fn<
            PluginSessionHookManagementHostDependencies[
                'applyInstallationAction'
            ]
        >(async (request) => {
            state.actions.push(request.action);
            if (request.action === 'disable') {
                if (input.disablePersist === 'fails') {
                    return {
                        ok: false as const,
                        code: 'write_failed' as const,
                    };
                }
                state.record = {
                    ...state.record,
                    state: 'disabled',
                    revision: state.record.revision + 1,
                };
                return {
                    ok: true as const,
                    state: 'installed_disabled' as const,
                    changedConfiguration: false,
                    revision: state.record.revision,
                };
            }
            if (request.action === 'revoke') {
                state.record = {
                    ...state.record,
                    state: 'revoked',
                    revision: state.record.revision + 1,
                };
                return {
                    ok: true as const,
                    state: 'installed_disabled' as const,
                    changedConfiguration: false,
                    revision: state.record.revision,
                };
            }
            throw new Error(
                `Unexpected action ${String(request.action)}`,
            );
        });
        const fixture = createFixture({
            installationVariant: twoEventVariant,
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [inventoryRecord(
                        fixtureHostInstallationId,
                        state.record.state,
                    )],
                    diagnostics: [],
                })),
                readInstallationRecord: vi.fn(async () => state.record),
                applyInstallationAction,
            },
        });
        const credentialFor = (eventId: string) => ({
            installationPrincipalRef: 'installation-principal',
            eventPrincipalRef: `event-principal:${eventId}`,
            eventId,
            secretFile: `/private/tmp/${eventId}.secret`,
        });
        fixture.listener.restoreCredential.mockImplementation(
            async (restoreInput) => {
                const secret = state.secrets.get(restoreInput.eventId);
                return secret
                    ? {
                        state: 'restored' as const,
                        credential: credentialFor(restoreInput.eventId),
                    }
                    : {
                        state: 'unavailable' as const,
                        reason: 'missing' as const,
                    };
            },
        );
        fixture.listener.rotateCredential.mockImplementation(
            async (rotateInput) => {
                if (rotateInput.eventId === 'session-start') {
                    state.secrets.set(rotateInput.eventId, 'new');
                    return credentialFor(rotateInput.eventId);
                }
                throw new Error('second event rotation failed');
            },
        );
        fixture.listener.revokeDurableCredential.mockImplementation(
            async (revokeInput) => {
                if (
                    revokeInput.eventId === 'session-stop'
                    && input.secondRevoke === 'fails'
                ) {
                    throw new Error('durable revoke failed');
                }
                state.secrets.delete(revokeInput.eventId);
            },
        );
        return { fixture, state, applyInstallationAction };
    }

    it('persists non-enablable revoked custody when rotation cleanup fails durably, and bootstrap cannot revive the mixed set', async () => {
        const { fixture, state } = createTwoEventRotationWithFailedDurableCleanup({
            disablePersist: 'fails',
            secondRevoke: 'fails',
        });

        await fixture.host.hydrate({ reason: 'plugin_reload' });

        expect(fixture.listener.rotateCredential).toHaveBeenCalledTimes(2);
        // The nearest truthful custody is attempted first, then the durable
        // record is forced to the existing non-enablable `revoked` state even
        // though a durable secret may remain.
        expect(state.actions).toEqual(['disable', 'revoke']);
        expect(state.record.state).toBe('revoked');
        expect(state.secrets.has('session-start')).toBe(false);
        expect(state.secrets.has('session-stop')).toBe(true);

        // A restart must observe the non-enablable custody and neither
        // restore nor enable any member of the mixed old/new set.
        fixture.listener.restoreCredential.mockClear();
        fixture.listener.enable.mockClear();
        await fixture.host.hydrate({ reason: 'bootstrap' });

        expect(fixture.listener.restoreCredential).not.toHaveBeenCalled();
        expect(fixture.listener.enable).not.toHaveBeenCalled();
    });

    it.each(['preparing', 'revoked'] as const)(
        'rejects Enable before any credential materialization for %s custody',
        async (nonEnablableState) => {
            const fixture = createFixture({
                dependencyOverrides: {
                    readInstallationRecord: vi.fn(async () =>
                        installationRecord(nonEnablableState)),
                },
            });

            await expect(fixture.host.enable({
                machineId: 'machine-1',
                agent,
                installationId: fixtureHostInstallationId,
            })).resolves.toEqual({
                ok: true,
                status: {
                    state: 'needs_attention',
                    installationId: fixtureHostInstallationId,
                    diagnostic: {
                        code: 'hook_installation_reconciliation_required',
                        severity: 'error',
                    },
                },
            });

            expect(fixture.resolveInstallation).not.toHaveBeenCalled();
            expect(fixture.listener.createOrReuseCredential)
                .not.toHaveBeenCalled();
            expect(fixture.listener.buildOwnedEntry).not.toHaveBeenCalled();
            expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
            expect(fixture.listener.enable).not.toHaveBeenCalled();
        },
    );

    it('keeps Uninstall as the recovery path for rotation-reconciled non-enablable custody', async () => {
        const { fixture, state, applyInstallationAction } =
            createTwoEventRotationWithFailedDurableCleanup({
                disablePersist: 'fails',
                secondRevoke: 'fails',
            });
        await fixture.host.hydrate({ reason: 'plugin_reload' });
        expect(state.record.state).toBe('revoked');

        fixture.listener.revokeDurableCredential.mockImplementation(
            async (revokeInput) => {
                state.secrets.delete(revokeInput.eventId);
            },
        );
        state.actions.length = 0;
        applyInstallationAction.mockImplementation(async (request) => {
            state.actions.push(request.action);
            if (request.action !== 'uninstall') {
                throw new Error(`Unexpected action ${String(request.action)}`);
            }
            state.record = {
                ...state.record,
                revision: state.record.revision + 1,
            };
            return {
                ok: true as const,
                state: 'not_installed' as const,
                changedConfiguration: true,
                revision: state.record.revision,
            };
        });

        await expect(fixture.host.uninstall({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toEqual({
            ok: true,
            status: { state: 'not_installed' },
        });

        // Non-enablable custody is cleaned directly: the refused Disable is
        // not attempted, and the surviving mixed-set secret is revoked.
        expect(state.actions).toEqual(['uninstall']);
        expect(state.secrets.size).toBe(0);
    });

    it('holds the installation lock through reload hydration so Uninstall cannot be followed by credential recreation', async () => {
        const actions: string[] = [];
        const effects: string[] = [];
        let releaseRestore!: () => void;
        const restoreGate = new Promise<void>((resolve) => {
            releaseRestore = resolve;
        });
        const fixture = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [inventoryRecord(fixtureHostInstallationId)],
                    diagnostics: [],
                })),
                applyInstallationAction: vi.fn(async (request) => {
                    actions.push(request.action);
                    return {
                        ok: true as const,
                        state: request.action === 'uninstall'
                            ? 'not_installed' as const
                            : 'installed_disabled' as const,
                        changedConfiguration: request.action === 'uninstall',
                        revision: 2,
                    };
                }),
            },
        });
        fixture.listener.restoreCredential.mockImplementation(async () => {
            effects.push('restore');
            await restoreGate;
            return {
                state: 'restored' as const,
                credential: {
                    installationPrincipalRef: 'installation-principal',
                    eventPrincipalRef: 'event-principal',
                    eventId: 'session-start',
                    secretFile: '/private/tmp/session-start.secret',
                },
            };
        });
        fixture.listener.rotateCredential.mockImplementation(async () => {
            effects.push('rotate');
            return {
                installationPrincipalRef: 'installation-principal',
                eventPrincipalRef: 'event-principal',
                eventId: 'session-start',
                secretFile: '/private/tmp/session-start.secret',
            };
        });
        fixture.listener.enable.mockImplementation(() => {
            effects.push('enable');
            return { state: 'active' as const };
        });
        fixture.listener.revokeDurableCredential.mockImplementation(
            async () => {
                effects.push('revoke');
            },
        );

        const hydrating = fixture.host.hydrate({ reason: 'plugin_reload' });
        await vi.waitFor(() => {
            expect(effects).toEqual(['restore']);
        });
        const uninstalling = fixture.host.uninstall({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        });
        // Drain every already-resolvable continuation: an Uninstall that is
        // not serialized behind hydration would finish its whole cleanup here.
        await new Promise((resolve) => setTimeout(resolve, 0));
        await new Promise((resolve) => setTimeout(resolve, 0));
        releaseRestore();

        await hydrating;
        await expect(uninstalling).resolves.toEqual({
            ok: true,
            status: { state: 'not_installed' },
        });
        expect(effects).toEqual(['restore', 'rotate', 'enable', 'revoke']);
        expect(actions).toEqual(['disable', 'uninstall']);
    });

    it('rereads custody under the installation lock so hydration behind Uninstall recreates nothing', async () => {
        const actions: string[] = [];
        const effects: string[] = [];
        let uninstalled = false;
        let releaseUninstall!: () => void;
        const uninstallGate = new Promise<void>((resolve) => {
            releaseUninstall = resolve;
        });
        const fixture = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [inventoryRecord(fixtureHostInstallationId)],
                    diagnostics: [],
                })),
                readInstallationRecord: vi.fn(async () => (
                    uninstalled ? null : installationRecord()
                )),
                applyInstallationAction: vi.fn(async (request) => {
                    actions.push(request.action);
                    if (request.action !== 'uninstall') {
                        return {
                            ok: true as const,
                            state: 'installed_disabled' as const,
                            changedConfiguration: false,
                            revision: 2,
                        };
                    }
                    await uninstallGate;
                    uninstalled = true;
                    return {
                        ok: true as const,
                        state: 'not_installed' as const,
                        changedConfiguration: true,
                        revision: 2,
                    };
                }),
            },
        });
        fixture.listener.restoreCredential.mockImplementation(async () => {
            effects.push('restore');
            return {
                state: 'restored' as const,
                credential: {
                    installationPrincipalRef: 'installation-principal',
                    eventPrincipalRef: 'event-principal',
                    eventId: 'session-start',
                    secretFile: '/private/tmp/session-start.secret',
                },
            };
        });
        fixture.listener.rotateCredential.mockImplementation(async () => {
            effects.push('rotate');
            return {
                installationPrincipalRef: 'installation-principal',
                eventPrincipalRef: 'event-principal',
                eventId: 'session-start',
                secretFile: '/private/tmp/session-start.secret',
            };
        });
        fixture.listener.enable.mockImplementation(() => {
            effects.push('enable');
            return { state: 'active' as const };
        });
        fixture.listener.revokeDurableCredential.mockImplementation(
            async () => {
                effects.push('revoke');
            },
        );

        const uninstalling = fixture.host.uninstall({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        });
        await vi.waitFor(() => {
            expect(actions).toEqual(['disable', 'uninstall']);
        });
        // Hydration starts while Uninstall still holds the lock and custody is
        // still readable as active: a hydration that captured the record
        // before the lock would revive it after the removal committed.
        const hydrating = fixture.host.hydrate({ reason: 'plugin_reload' });
        await vi.waitFor(() => {
            expect(fixture.readInventory).toHaveBeenCalled();
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        await new Promise((resolve) => setTimeout(resolve, 0));
        releaseUninstall();

        await expect(uninstalling).resolves.toEqual({
            ok: true,
            status: { state: 'not_installed' },
        });
        await hydrating;
        expect(fixture.listener.restoreCredential).not.toHaveBeenCalled();
        expect(fixture.listener.rotateCredential).not.toHaveBeenCalled();
        expect(fixture.listener.enable).not.toHaveBeenCalled();
        expect(effects).toEqual(['revoke']);
        expect(actions).toEqual(['disable', 'uninstall']);
    });

    it('keeps disabled custody passive across bootstrap and reload', async () => {
        const fixture = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [inventoryRecord(
                        fixtureHostInstallationId,
                        'disabled',
                    )],
                    diagnostics: [],
                })),
                readInstallationRecord: vi.fn(
                    async () => installationRecord('disabled'),
                ),
            },
        });

        await fixture.host.hydrate({ reason: 'bootstrap' });
        await fixture.host.hydrate({ reason: 'plugin_reload' });

        expect(fixture.activate).not.toHaveBeenCalled();
        expect(fixture.detectCliSnapshot).not.toHaveBeenCalled();
        expect(fixture.resolveInstallation).not.toHaveBeenCalled();
        expect(fixture.listener.restoreCredential).not.toHaveBeenCalled();
        expect(fixture.listener.rotateCredential).not.toHaveBeenCalled();
        expect(fixture.listener.enable).not.toHaveBeenCalled();
        expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
    });

    it('projects only exact owned custody into installed status readiness and never auto-enables', async () => {
        const fixture = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [inventoryRecord(
                        fixtureHostInstallationId,
                        'disabled',
                    )],
                    diagnostics: [],
                })),
                readInstallationRecord: vi.fn(
                    async () => installationRecord('disabled'),
                ),
            },
        });

        await expect(fixture.host.status({
            machineId: 'machine-1',
            intent: 'installation_recheck',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toMatchObject({
            ok: true,
            rows: [{
                status: {
                    state: 'installed_disabled',
                    installationId: fixtureHostInstallationId,
                },
            }],
        });

        expect(fixture.resolveInstallation.mock.calls[0]?.[0]).toMatchObject({
            custody: {
                variantId: variant.variantId,
                targets: [{
                    targetId: 'settings',
                    absolutePath: '/private/tmp/agent-settings.json',
                    entries: [{
                        eventId: 'session-start',
                        nativeEventName: 'SessionStart',
                        entryIndex: 0,
                        entry:
                            fixturePreviewTargets[0]!.changes[0]!.entry,
                    }],
                }],
            },
        });
        expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
        expect(fixture.listener.enable).not.toHaveBeenCalled();
    });

    it.each([
        [
            'changed target bytes',
            vi.fn(async () => ({
                ok: true as const,
                snapshot: {
                    targets: [{
                        targetId: 'settings',
                        absolutePath: '/private/tmp/agent-settings.json',
                        collectionId: 'hooks',
                        inputIdentity: 'input-v1:changed',
                    }],
                },
            })),
        ],
        [
            'a target read failure',
            vi.fn(async () => {
                throw new Error('read failed');
            }),
        ],
    ])(
        'does not invoke installed readiness after %s',
        async (_reason, readConfigSnapshot) => {
            const fixture = createFixture({
                dependencyOverrides: {
                    readInventory: vi.fn(async () => ({
                        ok: true as const,
                        records: [inventoryRecord(
                            fixtureHostInstallationId,
                            'disabled',
                        )],
                        diagnostics: [],
                    })),
                    readInstallationRecord: vi.fn(
                        async () => installationRecord('disabled'),
                    ),
                    readConfigSnapshot,
                },
            });

            await expect(fixture.host.status({
                machineId: 'machine-1',
                intent: 'installation_recheck',
                agent,
                installationId: fixtureHostInstallationId,
            })).resolves.toMatchObject({
                ok: true,
                rows: [{
                    status: {
                        state: 'needs_attention',
                        installationId: fixtureHostInstallationId,
                        diagnostic: {
                            code:
                                'hook_installation_reconciliation_required',
                        },
                    },
                }],
            });

            expect(readConfigSnapshot).toHaveBeenCalledOnce();
            expect(fixture.resolveInstallation).not.toHaveBeenCalled();
            expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
            expect(fixture.listener.enable).not.toHaveBeenCalled();
        },
    );

    it('does not invoke installation readiness when the generation retires during the current-fact fence', async () => {
        let fixture!: ReturnType<typeof createFixture>;
        const readConfigSnapshot = vi.fn(async () => {
            fixture.setCurrent(false);
            fixture.retirement.abort();
            return {
                ok: true as const,
                snapshot: {
                    targets: [{
                        targetId: 'settings',
                        absolutePath: '/private/tmp/agent-settings.json',
                        collectionId: 'hooks',
                        inputIdentity: 'input-v1:fixture',
                    }],
                },
            };
        });
        fixture = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [inventoryRecord(
                        fixtureHostInstallationId,
                        'disabled',
                    )],
                    diagnostics: [],
                })),
                readInstallationRecord: vi.fn(
                    async () => installationRecord('disabled'),
                ),
                readConfigSnapshot,
            },
        });

        await expect(fixture.host.status({
            machineId: 'machine-1',
            intent: 'installation_recheck',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toMatchObject({
            ok: true,
            rows: [{
                status: {
                    state: 'needs_attention',
                    installationId: fixtureHostInstallationId,
                },
            }],
        });
        expect(fixture.resolveInstallation).not.toHaveBeenCalled();
    });

    it('requires every custodied target identity to match before invoking readiness', async () => {
        const secondTargetVariant = {
            variantId: 'fixture-two-target-variant',
            targets: [
                ...variant.targets,
                {
                    targetId: 'secondary',
                    format: 'hook_event_json_arrays_v1' as const,
                    collectionId: 'secondary-hooks',
                },
            ],
            events: [
                ...variant.events,
                {
                    eventId: 'session-stop',
                    targetId: 'secondary',
                    nativeEventName: 'SessionStop',
                    command: {
                        kind: 'happier_observation_v1' as const,
                        shellDialect: 'posix' as const,
                    },
                },
            ],
        } satisfies AgentExternalSessionHookInstallationVariant;
        const firstRecord = installationRecord('disabled');
        const record = {
            ...firstRecord,
            variantId: secondTargetVariant.variantId,
            targets: [
                ...firstRecord.targets,
                {
                    targetId: 'secondary',
                    absolutePath: '/tmp/agent-secondary.json',
                    collectionId: 'secondary-hooks',
                    inputIdentity: 'input-v1:secondary',
                },
            ],
            ownedEntries: [
                ...firstRecord.ownedEntries,
                {
                    targetId: 'secondary',
                    collectionId: 'secondary-hooks',
                    eventId: 'session-stop',
                    nativeEventName: 'SessionStop',
                    entryIdentity: 'secondary-entry-identity',
                    entry: fixturePreviewTargets[0]!.changes[0]!.entry,
                    occurrenceCount: 1,
                    entryIndex: 3,
                    identicalEntriesBefore: 0,
                },
            ],
        } satisfies ExternalSessionHookInstallationRecord;
        const fixture = createFixture({
            installationVariant: secondTargetVariant,
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [inventoryRecord(
                        fixtureHostInstallationId,
                        'disabled',
                    )],
                    diagnostics: [],
                })),
                readInstallationRecord: vi.fn(async () => record),
                readConfigSnapshot: vi.fn(async () => ({
                    ok: true as const,
                    snapshot: {
                        targets: [
                            {
                                targetId: 'settings',
                                absolutePath: '/private/tmp/agent-settings.json',
                                collectionId: 'hooks',
                                inputIdentity: 'input-v1:fixture',
                            },
                            {
                                targetId: 'secondary',
                                absolutePath: '/tmp/agent-secondary.json',
                                collectionId: 'secondary-hooks',
                                inputIdentity: 'input-v1:changed',
                            },
                        ],
                    },
                })),
            },
        });

        await expect(fixture.host.status({
            machineId: 'machine-1',
            intent: 'installation_recheck',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toMatchObject({
            ok: true,
            rows: [{
                status: {
                    state: 'needs_attention',
                    installationId: fixtureHostInstallationId,
                    diagnostic: {
                        code:
                            'hook_installation_reconciliation_required',
                    },
                },
            }],
        });

        expect(fixture.resolveInstallation).not.toHaveBeenCalled();
    });

    it('stages install disabled, retains attention with custody, and does not enable ingress', async () => {
        let installed = false;
        const actions: string[] = [];
        const fixture = createFixture({
            dependencyOverrides: {
                readInstallationRecord: vi.fn(async () => (
                    installed ? installationRecord('disabled') : null
                )),
                applyInstallationAction: vi.fn(async (request) => {
                    actions.push(request.action);
                    if (request.action === 'install') installed = true;
                    return {
                        ok: true as const,
                        state: 'installed_disabled' as const,
                        changedConfiguration: request.action === 'install',
                        revision: 2,
                    };
                }),
            },
        });
        fixture.resolveInstallation
            .mockResolvedValueOnce({
                ok: true,
                value: {
                    kind: 'supported',
                    variantId: variant.variantId,
                    targets: [{
                        targetId: 'settings',
                        absolutePath: '/private/tmp/agent-settings.json',
                    }],
                    readiness: { kind: 'ready' },
                },
            })
            .mockResolvedValueOnce({
                ok: true,
                value: {
                    kind: 'supported',
                    variantId: variant.variantId,
                    targets: [{
                        targetId: 'settings',
                        absolutePath: '/private/tmp/agent-settings.json',
                    }],
                    readiness: {
                        kind: 'needs_attention',
                        diagnostic: {
                            code: 'hooks_require_approval',
                            severity: 'warning',
                        },
                    },
                },
            });

        await expect(fixture.host.install({
            machineId: 'machine-1',
            agent,
            expectedPreviewId: fixtureExpectedPreviewId,
        })).resolves.toEqual({
            ok: true,
            status: {
                state: 'needs_attention',
                installationId: fixtureHostInstallationId,
                diagnostic: {
                    code: 'hooks_require_approval',
                    severity: 'warning',
                },
            },
        });

        expect(actions).toEqual(['install']);
        expect(fixture.resolveInstallation).toHaveBeenCalledTimes(2);
        expect(fixture.resolveInstallation.mock.calls[0]![0]).not
            .toHaveProperty('custody');
        expect(fixture.resolveInstallation.mock.calls[1]![0])
            .toHaveProperty('custody');
        expect(fixture.listener.enable).not.toHaveBeenCalled();
    });

    it.each([null, 'omitted'] as const)('activates after the SDK accepts staged custody for a native matcher of %s', async (matcher) => {
        let installed = false;
        const actions: string[] = [];
        const record = installationRecord('disabled');
        const ownedEntry = record.ownedEntries[0]!;
        const stagedRecord = matcher === 'omitted' ? {
            ...record,
            ownedEntries: [{ ...ownedEntry, entry: { hooks: ownedEntry.entry.hooks! } }],
        } : record;
        const fixture = createFixture({
            dependencyOverrides: {
                readInstallationRecord: vi.fn(async () => installed ? stagedRecord : null),
                applyInstallationAction: vi.fn(async (request) => {
                    actions.push(request.action);
                    if (request.action === 'install') installed = true;
                    return {
                        ok: true as const,
                        state: request.action === 'enable'
                            ? 'installed_enabled' as const
                            : 'installed_disabled' as const,
                        changedConfiguration: request.action === 'install',
                        revision: 2,
                    };
                }),
            },
        });
        const resolveInstallation = fixture.resolveInstallation.getMockImplementation()!;
        fixture.resolveInstallation.mockImplementation((request, context) => (
            resolveInstallation(validateAgentExternalSessionHookResolveInstallationRequest(request), context)
        ));

        await expect(fixture.host.install({
            machineId: 'machine-1',
            agent,
            expectedPreviewId: fixtureExpectedPreviewId,
        })).resolves.toMatchObject({
            ok: true,
            status: {
                state: 'installed_enabled',
                installationId: fixtureHostInstallationId,
            },
        });

        expect(actions).toEqual(['install', 'enable']);
        expect(fixture.resolveInstallation).toHaveBeenCalledTimes(2);
        expect(fixture.resolveInstallation.mock.calls[1]![0])
            .toHaveProperty('custody');
        expect(fixture.listener.enable).toHaveBeenCalledOnce();
    });

    it('installs through an aliased Agent target and keeps custody on its physical file', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-hook-alias-'));
        const physicalRoot = join(await realpath(root), 'agent-config');
        const aliasRoot = join(root, 'agent-config-current');
        await mkdir(physicalRoot, { recursive: true });
        await symlink(physicalRoot, aliasRoot, 'dir');
        const declared = join(aliasRoot, 'settings.json');
        const physical = join(physicalRoot, 'settings.json');
        let installed = false;
        const actions: {
            action: string;
            targets?: readonly Readonly<{ absolutePath: string }>[];
        }[] = [];
        const fixture = createFixture({
            targetPaths: { declared, physical },
            dependencyOverrides: {
                readInstallationRecord: vi.fn(async () => (
                    installed
                        ? installationRecord('disabled', physical)
                        : null
                )),
                applyInstallationAction: vi.fn(async (request) => {
                    actions.push({
                        action: request.action,
                        ...(request.targets ? { targets: request.targets } : {}),
                    });
                    if (request.action === 'install') installed = true;
                    return {
                        ok: true as const,
                        state: request.action === 'enable'
                            ? 'installed_enabled' as const
                            : 'installed_disabled' as const,
                        changedConfiguration: request.action === 'install',
                        revision: 2,
                    };
                }),
            },
        });

        try {
            await expect(fixture.host.install({
                machineId: 'machine-1',
                agent,
                expectedPreviewId: expectedPreviewIdForTarget(physical),
            })).resolves.toMatchObject({
                ok: true,
                status: {
                    state: 'installed_enabled',
                    installationId: fixtureHostInstallationId,
                },
            });
            expect(actions.map((entry) => entry.action))
                .toEqual(['install', 'enable']);
            // The configuration owner is handed the declared alias so it can
            // re-resolve it at its own compare-and-swap fence.
            expect(actions[0]!.targets)
                .toEqual([{ targetId: 'settings', absolutePath: declared }]);
        } finally {
            await fixture.host.dispose();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('explicit Enable keeps disabled custody when readiness still needs attention', async () => {
        const fixture = createFixture({
            dependencyOverrides: {
                readInstallationRecord: vi.fn(
                    async () => installationRecord('disabled'),
                ),
            },
        });
        fixture.resolveInstallation.mockResolvedValueOnce({
            ok: true,
            value: {
                kind: 'supported',
                variantId: variant.variantId,
                targets: [{
                    targetId: 'settings',
                    absolutePath: '/private/tmp/agent-settings.json',
                }],
                readiness: {
                    kind: 'needs_attention',
                    diagnostic: {
                        code: 'hooks_require_approval',
                        severity: 'warning',
                    },
                },
            },
        });

        await expect(fixture.host.enable({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toEqual({
            ok: true,
            status: {
                state: 'needs_attention',
                installationId: fixtureHostInstallationId,
                diagnostic: {
                    code: 'hooks_require_approval',
                    severity: 'warning',
                },
            },
        });

        expect(fixture.resolveInstallation.mock.calls[0]![0])
            .toHaveProperty('custody');
        expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
        expect(fixture.listener.enable).not.toHaveBeenCalled();
    });

    it('keeps explicit Enable disabled when current target identity no longer matches custody', async () => {
        const fixture = createFixture({
            dependencyOverrides: {
                readInstallationRecord: vi.fn(
                    async () => installationRecord('disabled'),
                ),
                readConfigSnapshot: vi.fn(async () => ({
                    ok: true as const,
                    snapshot: {
                        targets: [{
                            targetId: 'settings',
                            absolutePath: '/private/tmp/agent-settings.json',
                            collectionId: 'hooks',
                            inputIdentity: 'input-v1:changed',
                        }],
                    },
                })),
            },
        });

        await expect(fixture.host.enable({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toEqual({
            ok: true,
            status: {
                state: 'needs_attention',
                installationId: fixtureHostInstallationId,
                diagnostic: {
                    code: 'hook_installation_reconciliation_required',
                    severity: 'error',
                },
            },
        });

        expect(fixture.resolveInstallation).not.toHaveBeenCalled();
        expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
        expect(fixture.listener.enable).not.toHaveBeenCalled();
    });

    it('keeps staged Install disabled when its post-write target identity no longer matches custody', async () => {
        let installed = false;
        const actions: string[] = [];
        const readConfigSnapshot = vi.fn()
            .mockResolvedValueOnce({
                ok: true as const,
                snapshot: {
                    targets: [{
                        targetId: 'settings',
                        absolutePath: '/private/tmp/agent-settings.json',
                        collectionId: 'hooks',
                        inputIdentity: 'input-v1:fixture',
                    }],
                },
            })
            .mockResolvedValueOnce({
                ok: true as const,
                snapshot: {
                    targets: [{
                        targetId: 'settings',
                        absolutePath: '/private/tmp/agent-settings.json',
                        collectionId: 'hooks',
                        inputIdentity: 'input-v1:changed',
                    }],
                },
            });
        const fixture = createFixture({
            dependencyOverrides: {
                readInstallationRecord: vi.fn(async () => (
                    installed ? installationRecord('disabled') : null
                )),
                readConfigSnapshot,
                applyInstallationAction: vi.fn(async (request) => {
                    actions.push(request.action);
                    if (request.action === 'install') installed = true;
                    return {
                        ok: true as const,
                        state: 'installed_disabled' as const,
                        changedConfiguration: request.action === 'install',
                        revision: 2,
                    };
                }),
            },
        });

        await expect(fixture.host.install({
            machineId: 'machine-1',
            agent,
            expectedPreviewId: fixtureExpectedPreviewId,
        })).resolves.toEqual({
            ok: true,
            status: {
                state: 'needs_attention',
                installationId: fixtureHostInstallationId,
                diagnostic: {
                    code: 'hook_installation_reconciliation_required',
                    severity: 'error',
                },
            },
        });

        expect(actions).toEqual(['install']);
        expect(readConfigSnapshot).toHaveBeenCalledTimes(2);
        expect(fixture.resolveInstallation).toHaveBeenCalledOnce();
        expect(fixture.resolveInstallation.mock.calls[0]![0]).not
            .toHaveProperty('custody');
        expect(fixture.listener.enable).not.toHaveBeenCalled();
    });

    it.each(['install', 'enable'] as const)(
        'keeps %s custody disabled when the readiness callback rejects',
        async (action) => {
            let installed = action === 'enable';
            const actions: string[] = [];
            const fixture = createFixture({
                dependencyOverrides: {
                    readInstallationRecord: vi.fn(async () => (
                        installed ? installationRecord('disabled') : null
                    )),
                    applyInstallationAction: vi.fn(async (request) => {
                        actions.push(request.action);
                        if (request.action === 'install') installed = true;
                        return {
                            ok: true as const,
                            state: 'installed_disabled' as const,
                            changedConfiguration:
                                request.action === 'install',
                            revision: 2,
                        };
                    }),
                },
            });
            if (action === 'install') {
                fixture.resolveInstallation
                    .mockResolvedValueOnce({
                        ok: true,
                        value: {
                            kind: 'supported',
                            variantId: variant.variantId,
                            targets: [{
                                targetId: 'settings',
                                absolutePath:
                                    '/private/tmp/agent-settings.json',
                            }],
                            readiness: { kind: 'ready' },
                        },
                    })
                    .mockRejectedValueOnce(
                        new Error('readiness unavailable'),
                    );
            } else {
                fixture.resolveInstallation.mockRejectedValueOnce(
                    new Error('readiness unavailable'),
                );
            }

            const response = action === 'install'
                ? await fixture.host.install({
                    machineId: 'machine-1',
                    agent,
                    expectedPreviewId: fixtureExpectedPreviewId,
                })
                : await fixture.host.enable({
                    machineId: 'machine-1',
                    agent,
                    installationId: fixtureHostInstallationId,
                });

            expect(response).toEqual({
                ok: true,
                status: {
                    state: 'needs_attention',
                    installationId: fixtureHostInstallationId,
                    diagnostic: {
                        code: 'operation_failed',
                        severity: 'error',
                    },
                },
            });
            expect(actions).toEqual(
                action === 'install' ? ['install'] : [],
            );
            expect(fixture.listener.enable).not.toHaveBeenCalled();
        },
    );

    it('keeps bootstrap missing credentials non-admitted and durably disables failed reload rotation', async () => {
        const missing = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [inventoryRecord(fixtureHostInstallationId)],
                    diagnostics: [],
                })),
            },
        });
        missing.listener.restoreCredential.mockResolvedValue({
            state: 'unavailable',
            reason: 'missing',
        });
        missing.listener.readCredentialState.mockReturnValue({
            state: 'revoked',
        });
        await missing.host.hydrate({ reason: 'bootstrap' });
        expect(missing.listener.createOrReuseCredential).not.toHaveBeenCalled();
        expect(missing.listener.enable).not.toHaveBeenCalled();
        expect(missing.applyInstallationAction).not.toHaveBeenCalled();
        await expect(missing.host.status({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            agent,
            limit: 50,
        })).resolves.toMatchObject({
            ok: true,
            rows: [{
                status: {
                    state: 'needs_attention',
                    installationId: fixtureHostInstallationId,
                    diagnostic: { code: 'listener_unavailable' },
                },
            }],
        });

        let reloadRecord = installationRecord();
        const reload = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [inventoryRecord(fixtureHostInstallationId)],
                    diagnostics: [],
                })),
                readInstallationRecord: vi.fn(async () => reloadRecord),
                applyInstallationAction: vi.fn(async (request) => {
                    if (request.action !== 'disable') {
                        throw new Error(`Unexpected action ${request.action}`);
                    }
                    reloadRecord = {
                        ...reloadRecord,
                        state: 'disabled',
                        revision: reloadRecord.revision + 1,
                    };
                    return {
                        ok: true as const,
                        state: 'installed_disabled' as const,
                        changedConfiguration: false,
                        revision: reloadRecord.revision,
                    };
                }),
            },
        });
        reload.listener.rotateCredential.mockRejectedValue(
            new Error('rotation failed'),
        );
        await reload.host.hydrate({ reason: 'plugin_reload' });
        expect(reload.listener.enable).not.toHaveBeenCalled();
        expect(reload.listener.disable).toHaveBeenCalled();
        expect(reload.applyInstallationAction).toHaveBeenCalledOnce();
        expect(reload.applyInstallationAction).toHaveBeenCalledWith({
            action: 'disable',
            activeServerDir: '/tmp/happier-host-test',
            machineId: 'machine-1',
            qualifiedAgent: agent,
            hostInstallationId: fixtureHostInstallationId,
            installationIdentity: reloadRecord.installationIdentity,
            executableIdentity: reloadRecord.executableIdentity,
            ingressPrincipalRef: reloadRecord.ingressPrincipalRef,
        });
        expect(reload.listener.revokeDurableCredential).toHaveBeenCalledWith({
            qualifiedContributionId: agent,
            hostInstallationId: fixtureHostInstallationId,
            installationPrincipalRef: reloadRecord.ingressPrincipalRef,
            eventId: 'session-start',
        });
        expect(reloadRecord.state).toBe('disabled');
    });

    it('disposal awaits an active custody read and prevents every later effect', async () => {
        let releasePage!: () => void;
        const page = new Promise<void>((resolve) => {
            releasePage = resolve;
        });
        const fixture = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => {
                    await page;
                    return {
                        ok: true as const,
                        records: [inventoryRecord(fixtureHostInstallationId)],
                        diagnostics: [],
                    };
                }),
            },
        });
        const hydration = fixture.host.hydrate();
        await vi.waitFor(() => {
            expect(fixture.readInventory).toHaveBeenCalledOnce();
        });
        const disposal = fixture.host.dispose();
        releasePage();
        await Promise.all([hydration, disposal]);

        expect(fixture.listener.createOrReuseCredential).not.toHaveBeenCalled();
        expect(fixture.listener.enable).not.toHaveBeenCalled();
        expect(fixture.release).toHaveBeenCalledOnce();
        await fixture.host.hydrate();
        expect(fixture.readInventory).toHaveBeenCalledOnce();
    });

    it('disposal during credential hydration disables the late principal and leaks no lease', async () => {
        let releaseCredential!: () => void;
        const credentialGate = new Promise<void>((resolve) => {
            releaseCredential = resolve;
        });
        const fixture = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: [inventoryRecord(fixtureHostInstallationId)],
                    diagnostics: [],
                })),
                readInstallationRecord: vi.fn(
                    async () => installationRecord(),
                ),
            },
        });
        fixture.listener.restoreCredential.mockImplementation(
            async () => {
                await credentialGate;
                return {
                    state: 'restored' as const,
                    credential: {
                        installationPrincipalRef: 'installation-principal',
                        eventPrincipalRef: 'event-principal',
                        eventId: 'session-start',
                        secretFile: '/tmp/session-start.secret',
                    },
                };
            },
        );
        const hydration = fixture.host.hydrate();
        await vi.waitFor(() => {
            expect(
                fixture.listener.restoreCredential,
            ).toHaveBeenCalledOnce();
        });
        const disposal = fixture.host.dispose();
        releaseCredential();
        await Promise.all([hydration, disposal]);

        expect(fixture.listener.enable).not.toHaveBeenCalled();
        expect(fixture.listener.disable).toHaveBeenCalledWith(
            'event-principal',
        );
        expect(fixture.release).toHaveBeenCalledOnce();
    });

    it('commits disabled custody before disabling ingress and leaves ingress unchanged on write failure', async () => {
        const order: string[] = [];
        const fixture = createFixture({
            dependencyOverrides: {
                applyInstallationAction: vi.fn(async () => {
                    order.push('custody');
                    return {
                        ok: true as const,
                        state: 'installed_disabled' as const,
                        changedConfiguration: false,
                        revision: 2,
                    };
                }),
            },
        });
        fixture.listener.disableDurableCredential.mockImplementation(() => {
            order.push('ingress');
            return { state: 'disabled' };
        });
        await expect(fixture.host.disable({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toMatchObject({
            ok: true,
            status: { state: 'installed_disabled' },
        });
        expect(order).toEqual(['custody', 'ingress']);

        const failed = createFixture({
            dependencyOverrides: {
                applyInstallationAction: async () => ({
                    ok: false,
                    code: 'write_failed',
                }),
            },
        });
        await failed.host.disable({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        });
        expect(failed.listener.disableDurableCredential).not.toHaveBeenCalled();

        const listenerUnavailable = createFixture({
            listener: Promise.reject(new Error('listener unavailable')),
            dependencyOverrides: {
                applyInstallationAction: async () => ({
                    ok: true,
                    state: 'installed_disabled',
                    changedConfiguration: false,
                    revision: 2,
                }),
            },
        });
        await expect(listenerUnavailable.host.disable({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toMatchObject({
            ok: true,
            status: { state: 'installed_disabled' },
        });
    });

    it('revokes all newly-created install credentials when commit throws', async () => {
        const fixture = createFixture({
            dependencyOverrides: {
                readInstallationRecord: async () => null,
                applyInstallationAction: async () => {
                    throw new Error('commit failed');
                },
            },
        });
        await expect(fixture.host.install({
            machineId: 'machine-1',
            agent,
            expectedPreviewId: fixtureExpectedPreviewId,
        })).resolves.toMatchObject({
            ok: false,
            diagnostic: { code: 'operation_failed' },
        });
        expect(fixture.listener.revokeDurableCredential).toHaveBeenCalledWith({
            qualifiedContributionId: agent,
            hostInstallationId: expect.any(String),
            installationPrincipalRef: 'installation-principal',
            eventId: 'session-start',
        });
    });

    it('rejects a stale install preview before credential, config, or custody effects', async () => {
        const fixture = createFixture({
            dependencyOverrides: {
                readInstallationRecord: async () => null,
            },
        });
        await expect(fixture.host.install({
            machineId: 'machine-1',
            agent,
            expectedPreviewId:
                `hook-install-preview:v1:${'0'.repeat(64)}`,
        })).resolves.toMatchObject({
            ok: false,
            diagnostic: { code: 'concurrent_edit', retryable: true },
        });
        expect(fixture.listener.createOrReuseCredential).not.toHaveBeenCalled();
        expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
        expect(fixture.listener.enable).not.toHaveBeenCalled();
    });

    it('answers with the accepted installation, and changes nothing, when a matching custodied record already exists', async () => {
        // The preview digests the agent configuration's current bytes, so the
        // preview id the accepted install was admitted with is unreproducible
        // once its owned entries are in that file. The durable record decides
        // this case: there is nothing left to apply, so a retryable
        // `concurrent_edit` would only make the caller retry forever.
        const fixture = createFixture();

        await expect(fixture.host.install({
            machineId: 'machine-1',
            agent,
            expectedPreviewId: `hook-install-preview:v1:${'0'.repeat(64)}`,
        })).resolves.toMatchObject({
            ok: true,
            status: {
                state: 'installed_enabled',
                installationId: fixtureHostInstallationId,
            },
        });

        expect(fixture.listener.createOrReuseCredential).not.toHaveBeenCalled();
        expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
    });

    it('refuses an install replay whose durable custody no longer matches the current installation', async () => {
        // Durable custody is the accepted install's receipt, so the replay path
        // must still prove the record describes THIS installation. A record
        // written against a different Agent binary is a replacement, not a
        // receipt, and cannot be answered as an accepted install.
        const fixture = createFixture({
            dependencyOverrides: {
                readInstallationRecord: async () => ({
                    ...installationRecord(),
                    executableIdentity: digest('agent-executable-v1', [
                        '/bin/fixture',
                        '0.9.0',
                    ]),
                }),
            },
        });

        await expect(fixture.host.install({
            machineId: 'machine-1',
            agent,
            expectedPreviewId: fixtureExpectedPreviewId,
        })).resolves.toEqual({
            ok: false,
            diagnostic: {
                code: 'installation_replaced',
                retryable: false,
            },
        });
        expect(fixture.listener.createOrReuseCredential).not.toHaveBeenCalled();
        expect(fixture.applyInstallationAction).not.toHaveBeenCalled();
    });

    it('does not publish install or enable ingress after its runtime lease retires', async () => {
        const install = createFixture({
            dependencyOverrides: {
                readInstallationRecord: async () => null,
                applyInstallationAction: vi.fn(async () => {
                    install.setCurrent(false);
                    return {
                        ok: true as const,
                        state: 'installed_enabled' as const,
                        changedConfiguration: true,
                        revision: 2,
                    };
                }),
            },
        });
        await expect(install.host.install({
            machineId: 'machine-1',
            agent,
            expectedPreviewId: fixtureExpectedPreviewId,
        })).resolves.toMatchObject({
            ok: false,
            diagnostic: { code: 'installation_replaced' },
        });
        expect(install.listener.enable).not.toHaveBeenCalled();

        const enable = createFixture({
            dependencyOverrides: {
                applyInstallationAction: vi.fn(async () => {
                    enable.setCurrent(false);
                    return {
                        ok: true as const,
                        state: 'installed_enabled' as const,
                        changedConfiguration: false,
                        revision: 2,
                    };
                }),
            },
        });
        await expect(enable.host.enable({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toMatchObject({
            ok: false,
            diagnostic: { code: 'installation_replaced' },
        });
        expect(enable.listener.enable).not.toHaveBeenCalled();
    });

    it.each(['install', 'enable'] as const)(
        'finishes an admitted %s when the feature turns off and refuses the next request',
        async (action) => {
            let enabled = true;
            let staged = false;
            const stagedRecord = installationRecord('disabled');
            const applyInstallationAction: PluginSessionHookManagementHostDependencies[
                'applyInstallationAction'
            ] = vi.fn(async (request) => {
                enabled = false;
                if (request.isCurrent && !await request.isCurrent()) {
                    return { ok: false as const, code: 'generation_mismatch' as const };
                }
                if (request.action === 'install') staged = true;
                return {
                    ok: true as const,
                    state: request.action === 'install'
                        ? 'installed_disabled' as const
                        : 'installed_enabled' as const,
                    changedConfiguration: request.action === 'install',
                    revision: 2,
                };
            });
            const isFeatureEnabled = vi.fn(() => enabled);
            const fixture = createFixture({
                isFeatureEnabled,
                dependencyOverrides: {
                    applyInstallationAction,
                    ...(action === 'install'
                        ? {
                            readInstallationRecord: async () => staged ? stagedRecord : null,
                        }
                        : {}),
                },
            });

            const execute = () => action === 'install'
                ? fixture.host.install({
                    machineId: 'machine-1',
                    agent,
                    expectedPreviewId: fixtureExpectedPreviewId,
                })
                : fixture.host.enable({
                    machineId: 'machine-1',
                    agent,
                    installationId: fixtureHostInstallationId,
                });
            await expect(execute()).resolves.toMatchObject({
                ok: true,
                status: { state: 'installed_enabled' },
            });
            expect(fixture.listener.enable).toHaveBeenCalled();
            expect(isFeatureEnabled).toHaveBeenCalledTimes(1);

            await expect(execute()).resolves.toMatchObject({
                ok: false,
                diagnostic: { code: 'operation_failed' },
            });
            expect(isFeatureEnabled).toHaveBeenCalledTimes(2);
            await fixture.host.dispose();
        },
    );

    it('aborts and drains an install in custody commit before listener shutdown', async () => {
        let enteredCommit!: () => void;
        const commitEntered = new Promise<void>((resolve) => {
            enteredCommit = resolve;
        });
        let releaseCommit!: () => void;
        const commitGate = new Promise<void>((resolve) => {
            releaseCommit = resolve;
        });
        const applyInstallationAction: PluginSessionHookManagementHostDependencies[
            'applyInstallationAction'
        ] = vi.fn(async (request) => {
            enteredCommit();
            await commitGate;
            return request.isCurrent && !await request.isCurrent()
                ? {
                    ok: false as const,
                    code: 'generation_mismatch' as const,
                }
                : {
                    ok: true as const,
                    state: 'installed_enabled' as const,
                    changedConfiguration: false,
                    revision: 2,
                };
        });
        const fixture = createFixture({
            dependencyOverrides: {
                applyInstallationAction,
                readInstallationRecord: async () => null,
            },
        });
        const install = fixture.host.install({
            machineId: 'machine-1',
            agent,
            expectedPreviewId: fixtureExpectedPreviewId,
        });
        await commitEntered;
        const disposal = fixture.host.dispose();
        releaseCommit();
        await expect(install).resolves.toMatchObject({
            ok: false,
            diagnostic: { code: 'installation_replaced' },
        });
        await disposal;
        expect(fixture.listener.enable).not.toHaveBeenCalled();
        expect(fixture.release).toHaveBeenCalledOnce();
    });

    it('cancels Install waiting on the registered lifecycle and keeps the requester on an accepted Install', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-registered-hook-install-'));
        const absoluteRoot = await realpath(root);
        const target = join(absoluteRoot, 'settings.json');
        await writeFile(target, '{}\n');
        const descriptor = Object.getOwnPropertyDescriptor(configuration, 'activeServerDir')!;
        Object.defineProperty(configuration, 'activeServerDir', { ...descriptor, value: absoluteRoot });
        const fixture = createFixture({ targetPaths: { declared: target, physical: target } });
        const startup = Promise.withResolvers<QualifiedExternalSessionHookListener>();
        const entered = Promise.withResolvers<void>();
        transportMocks.startListener.mockImplementationOnce(() => {
            entered.resolve();
            return startup.promise;
        });
        vi.mocked(acquireAuthoritativePluginRuntimeRegistryLease).mockResolvedValue({
            registry: fixture.registry, source: 'active', durableRevision: 1, release: fixture.release,
        });
        vi.mocked(detectCliSnapshotOnDaemonPath).mockResolvedValue(cliSnapshot());
        const registration = registerMachineExternalSessionsRpcHandlers({
            rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'machine-1', encryptionMode: 'plain' }),
            machineId: 'machine-1',
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                features: { sessions: { enabled: true } },
            }) }),
        });
        const execute = registration.hostExternalSessionActionExecutor.execute;
        const machineAdmission = {
            machineId: 'machine-1', installationId: 'fixture-installation', role: 'manage', encryptionMode: 'plain',
            actorAccountId: 'requester', custodianAccountId: 'installed-account',
        } as const;
        try {
            await entered.promise;
            const caller = new AbortController();
            const mutations = [
                ['plugins.sessionHooks.install', { expectedPreviewId: expectedPreviewIdForTarget(target) }],
                ['plugins.sessionHooks.disable', { installationId: fixtureHostInstallationId }],
                ['plugins.sessionHooks.enable', { installationId: fixtureHostInstallationId }],
                ['plugins.sessionHooks.uninstall', { installationId: fixtureHostInstallationId }],
            ] as const;
            const dispatched = mutations.map(() => Promise.withResolvers<void>());
            const pending = mutations.map(([actionId, input], index) => execute(actionId, {
                machineId: 'machine-1', ...input,
                get agent() { dispatched[index]!.resolve(); return agent; },
            }, { machineAdmission, signal: caller.signal }));
            await Promise.all(dispatched.map(request => request.promise));
            caller.abort();
            startup.resolve(fixture.listener);
            for (const result of await Promise.all(pending)) {
                expect(result).toMatchObject({ ok: false, errorCode: 'action_canceled' });
            }
            expect(fixture.resolveInstallation).not.toHaveBeenCalled();
            expect(fixture.listener.createOrReuseCredential).not.toHaveBeenCalled();
            expect(await readFile(target, 'utf8')).toBe('{}\n');

            const preview = await execute('plugins.sessionHooks.status.get', {
                machineId: 'machine-1', agent, intent: 'install_preview',
            }, { machineAdmission });
            expect(preview).toMatchObject({ ok: true, result: { ok: true, rows: [{ status: {
                state: 'not_installed', installPreview: { previewId: expect.any(String) },
            } }] } });
            if (!preview.ok) throw new Error('Install preview was refused');
            const parsedPreview = PluginSessionHookStatusResponseV1Schema.parse(preview.result);
            const status = parsedPreview.ok ? parsedPreview.rows[0]?.status : undefined;
            if (status?.state !== 'not_installed' || !status.installPreview) throw new Error('Install preview was missing');
            fixture.resolveInstallation.mockClear();
            await expect(execute('plugins.sessionHooks.install', {
                machineId: 'machine-1', agent, expectedPreviewId: status.installPreview.previewId,
            }, { machineAdmission })).resolves.toMatchObject({ ok: true, result: { ok: true } });
            expect(fixture.resolveInstallation).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ machineAdmission }));
            expect(fixture.listener.createOrReuseCredential).toHaveBeenCalledOnce();
        } finally {
            startup.resolve(fixture.listener);
            await registration.dispose();
            vi.mocked(acquireAuthoritativePluginRuntimeRegistryLease).mockReset();
            vi.mocked(detectCliSnapshotOnDaemonPath).mockReset();
            Object.defineProperty(configuration, 'activeServerDir', descriptor);
            await rm(root, { recursive: true, force: true });
        }
    });

    it('threads caller cancellation into the canonical custody currentness fence', async () => {
        let enteredCommit!: () => void;
        const commitEntered = new Promise<void>((resolve) => {
            enteredCommit = resolve;
        });
        let releaseCommit!: () => void;
        const commitGate = new Promise<void>((resolve) => {
            releaseCommit = resolve;
        });
        const applyInstallationAction: PluginSessionHookManagementHostDependencies[
            'applyInstallationAction'
        ] = vi.fn(async (request) => {
            enteredCommit();
            await commitGate;
            return request.isCurrent && !await request.isCurrent()
                ? { ok: false as const, code: 'generation_mismatch' as const }
                : {
                    ok: true as const,
                    state: 'installed_enabled' as const,
                    changedConfiguration: false,
                    revision: 2,
                };
        });
        const fixture = createFixture({
            dependencyOverrides: {
                applyInstallationAction,
                readInstallationRecord: async () => null,
            },
        });
        const caller = new AbortController();
        const install = fixture.host.install({
            machineId: 'machine-1',
            agent,
            expectedPreviewId: fixtureExpectedPreviewId,
        }, { signal: caller.signal });
        await commitEntered;
        caller.abort(new Error('caller canceled'));
        releaseCommit();

        await expect(install).resolves.toMatchObject({
            ok: false,
            diagnostic: { code: 'installation_replaced' },
        });
        expect(fixture.listener.enable).not.toHaveBeenCalled();
        await fixture.host.dispose();
    });

    it('uninstalls custody before listener-independent credential cleanup when listener startup failed', async () => {
        const order: string[] = [];
        transportMocks.revokeDurableCredential.mockImplementation(
            async () => {
                order.push('credential');
            },
        );
        const fixture = createFixture({
            listener: Promise.reject(new Error('listener unavailable')),
            dependencyOverrides: {
                applyInstallationAction: vi.fn(async (request) => {
                    order.push(request.action);
                    return {
                        ok: true as const,
                        state: request.action === 'disable'
                            ? 'installed_disabled' as const
                            : 'not_installed' as const,
                        changedConfiguration: true,
                        revision: 2,
                    };
                }),
            },
        });
        await expect(fixture.host.uninstall({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toEqual({
            ok: true,
            status: { state: 'not_installed' },
        });
        expect(order).toEqual(['disable', 'credential', 'uninstall']);
        expect(transportMocks.revokeDurableCredential).toHaveBeenCalledWith({
            activeServerDir: '/tmp/happier-host-test',
            qualifiedContributionId: agent,
            hostInstallationId: fixtureHostInstallationId,
            installationPrincipalRef: 'installation-principal',
            eventId: 'session-start',
        });
    });

    it.each(['preparing', 'revoked'] as const)(
        'uninstalls crash-visible %s custody without attempting the refused Disable',
        async (transitionalState) => {
        const actions: string[] = [];
        const fixture = createFixture({
            dependencyOverrides: {
                readInstallationRecord: vi.fn(
                    async () => installationRecord(transitionalState),
                ),
                applyInstallationAction: vi.fn(async (request) => {
                    actions.push(request.action);
                    if (request.action === 'disable') {
                        // The configuration owner refuses Disable for
                        // transitional custody; see its focused suite.
                        return {
                            ok: false as const,
                            code: 'reconciliation_required' as const,
                        };
                    }
                    return {
                        ok: true as const,
                        state: 'not_installed' as const,
                        changedConfiguration: true,
                        revision: 2,
                    };
                }),
            },
        });

        await expect(fixture.host.uninstall({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toEqual({
            ok: true,
            status: { state: 'not_installed' },
        });
        expect(actions).toEqual(['uninstall']);
        expect(fixture.listener.revokeDurableCredential).toHaveBeenCalledOnce();
    },
    );

    it('keeps disabled custody retryable when durable credential revoke fails', async () => {
        const actions: string[] = [];
        transportMocks.revokeDurableCredential
            .mockRejectedValueOnce(new Error('revoke failed'))
            .mockResolvedValue(undefined);
        const fixture = createFixture({
            listener: Promise.reject(new Error('listener unavailable')),
            dependencyOverrides: {
                applyInstallationAction: vi.fn(async (request) => {
                    actions.push(request.action);
                    return {
                        ok: true as const,
                        state: request.action === 'disable'
                            ? 'installed_disabled' as const
                            : 'not_installed' as const,
                        changedConfiguration:
                            request.action === 'uninstall',
                        revision: 2,
                    };
                }),
            },
        });

        await expect(fixture.host.uninstall({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toMatchObject({
            ok: false,
            diagnostic: { code: 'operation_failed', retryable: true },
        });
        expect(actions).toEqual(['disable']);

        await expect(fixture.host.uninstall({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        })).resolves.toEqual({
            ok: true,
            status: { state: 'not_installed' },
        });
        expect(actions).toEqual(['disable', 'disable', 'uninstall']);
    });

    it('keeps repeated install credentials idempotent and does not rotate without a verified replacement', async () => {
        let recordExists = false;
        let releaseCommit!: () => void;
        const commitGate = new Promise<void>((resolve) => {
            releaseCommit = resolve;
        });
        const applyInstallationAction = vi.fn(async (request) => {
            await commitGate;
            recordExists = true;
            return {
                ok: true as const,
                state: request.action === 'enable'
                    ? 'installed_enabled' as const
                    : 'installed_disabled' as const,
                changedConfiguration: request.action === 'install',
                revision: 2,
            };
        });
        const fixture = createFixture({
            dependencyOverrides: {
                readInstallationRecord: async () => (
                    recordExists ? installationRecord('disabled') : null
                ),
                applyInstallationAction,
            },
        });
        const first = fixture.host.install({
            machineId: 'machine-1',
            agent,
            expectedPreviewId: fixtureExpectedPreviewId,
        });
        await vi.waitFor(() => {
            expect(applyInstallationAction).toHaveBeenCalledOnce();
        });
        const second = fixture.host.install({
            machineId: 'machine-1',
            agent,
            expectedPreviewId: fixtureExpectedPreviewId,
        });
        expect(fixture.listener.createOrReuseCredential).toHaveBeenCalledOnce();
        releaseCommit();
        await expect(Promise.all([first, second])).resolves.toEqual([
            expect.objectContaining({ ok: true }),
            expect.objectContaining({ ok: true }),
        ]);

        expect(fixture.listener.createOrReuseCredential).toHaveBeenCalledOnce();
        expect(applyInstallationAction).toHaveBeenCalledTimes(2);
        expect(
            fixture.listener.revokeDurableCredential,
        ).not.toHaveBeenCalled();
        expect(fixture.listener.rotateCredential).not.toHaveBeenCalled();
    });

    it('keeps the same accepted Install idempotent through the public action executor after custody exists', async () => {
        let record: ExternalSessionHookInstallationRecord | null = null;
        let configInputIdentity = 'input-v1:fixture';
        const applyInstallationAction = vi.fn<
            PluginSessionHookManagementHostDependencies[
                'applyInstallationAction'
            ]
        >(async (request) => {
            if (request.action === 'install') {
                // Installing appends the owned entries to the agent's own
                // configuration file, and `inputIdentity` is a digest of that
                // file's bytes. A replay therefore never sees the pre-install
                // identity again.
                configInputIdentity = 'input-v1:installed';
                const installed = installationRecord('disabled');
                record = {
                    ...installed,
                    targets: installed.targets.map((target) => ({
                        ...target,
                        inputIdentity: configInputIdentity,
                    })),
                };
                return {
                    ok: true,
                    state: 'installed_disabled',
                    changedConfiguration: true,
                    revision: 1,
                };
            }
            if (request.action === 'enable') {
                record = {
                    ...record!,
                    state: 'active',
                    revision: 2,
                };
                return {
                    ok: true,
                    state: 'installed_enabled',
                    changedConfiguration: false,
                    revision: 2,
                };
            }
            throw new Error(`Unexpected action ${request.action}`);
        });
        const fixture = createFixture({
            dependencyOverrides: {
                readInventory: vi.fn(async () => ({
                    ok: true as const,
                    records: record
                        ? [inventoryRecord(
                            fixtureHostInstallationId,
                            record.state,
                        )]
                        : [],
                    diagnostics: [],
                })),
                readInstallationRecord: vi.fn(async () => record),
                readConfigSnapshot: vi.fn(async () => ({
                    ok: true as const,
                    snapshot: {
                        targets: [{
                            targetId: 'settings',
                            absolutePath: '/private/tmp/agent-settings.json',
                            collectionId: 'hooks',
                            inputIdentity: configInputIdentity,
                        }],
                    },
                })),
                applyInstallationAction,
            },
        });
        const executor = createPluginSessionHookManagementActionExecutor({
            machineId: 'machine-1',
            readFeatureDecision: () => createFeatureDecision({
                featureId: PLUGIN_SESSION_HOOK_MANAGEMENT_FEATURE_ID,
                state: 'enabled',
                blockedBy: null,
                blockerCode: 'none',
                diagnostics: [],
                evaluatedAt: 1,
                scope: {
                    scopeKind: 'runtime',
                    machineId: 'machine-1',
                },
            }),
            host: fixture.host,
        });
        const request = {
            machineId: 'machine-1',
            agent,
            expectedPreviewId: fixtureExpectedPreviewId,
        } as const;

        const first = await executor.execute(
            'plugins.sessionHooks.install',
            request,
        );
        const replay = await executor.execute(
            'plugins.sessionHooks.install',
            request,
        );
        configInputIdentity = 'input-v1:concurrent';
        const concurrent = await executor.execute(
            'plugins.sessionHooks.install',
            request,
        );
        configInputIdentity = 'input-v1:installed';
        record = {
            ...record!,
            installationIdentity: digest(
                'agent-installation-v1',
                ['replaced-installation'],
            ),
        };
        const replaced = await executor.execute(
            'plugins.sessionHooks.install',
            request,
        );

        expect(first).toEqual({
            ok: true,
            result: {
                ok: true,
                status: {
                    state: 'installed_enabled',
                    installationId: fixtureHostInstallationId,
                },
            },
        });
        expect(replay).toEqual(first);
        expect(concurrent).toEqual({
            ok: true,
            result: {
                ok: false,
                diagnostic: {
                    code: 'concurrent_edit',
                    retryable: true,
                },
            },
        });
        expect(replaced).toEqual({
            ok: true,
            result: {
                ok: false,
                diagnostic: {
                    code: 'installation_replaced',
                    retryable: false,
                },
            },
        });
        expect(applyInstallationAction).toHaveBeenCalledTimes(2);
        expect(
            applyInstallationAction.mock.calls.map(([call]) => call.action),
        ).toEqual(['install', 'enable']);
        expect(fixture.listener.createOrReuseCredential).toHaveBeenCalledOnce();
        expect(fixture.listener.enable).toHaveBeenCalledOnce();
        expect(fixture.listener.rotateCredential).not.toHaveBeenCalled();
        expect(fixture.listener.revokeDurableCredential).not.toHaveBeenCalled();
    });

    it('serializes Enable before Uninstall so cleanup cannot be followed by principal recreation', async () => {
        const actions: string[] = [];
        let releaseEnable!: () => void;
        const enableGate = new Promise<void>((resolve) => {
            releaseEnable = resolve;
        });
        const applyInstallationAction: PluginSessionHookManagementHostDependencies[
            'applyInstallationAction'
        ] = vi.fn(async (request) => {
            actions.push(request.action);
            if (request.action === 'enable') await enableGate;
            return {
                ok: true as const,
                state: request.action === 'uninstall'
                    ? 'not_installed' as const
                    : request.action === 'disable'
                        ? 'installed_disabled' as const
                        : 'installed_enabled' as const,
                changedConfiguration:
                    request.action === 'uninstall',
                revision: 2,
            };
        });
        const fixture = createFixture({
            dependencyOverrides: { applyInstallationAction },
        });
        const enabling = fixture.host.enable({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        });
        await vi.waitFor(() => {
            expect(actions).toEqual(['enable']);
        });
        const uninstalling = fixture.host.uninstall({
            machineId: 'machine-1',
            agent,
            installationId: fixtureHostInstallationId,
        });
        expect(
            fixture.listener.revokeDurableCredential,
        ).not.toHaveBeenCalled();
        releaseEnable();
        await expect(Promise.all([enabling, uninstalling])).resolves.toEqual([
            expect.objectContaining({ ok: true }),
            expect.objectContaining({ ok: true }),
        ]);
        expect(actions).toEqual(['enable', 'disable', 'uninstall']);
        expect(
            fixture.listener.revokeDurableCredential,
        ).toHaveBeenCalledOnce();
    });
});
