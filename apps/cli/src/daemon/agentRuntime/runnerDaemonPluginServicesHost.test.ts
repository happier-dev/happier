import { materializeCapturedAgentProviderBinding } from '@/plugins/runtime/providerBindings/adapter';
import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';

import { PluginError } from '@happier-dev/plugin-sdk';
import { resolveScmAccountStorageKey } from '@/scm/accountScope';
import type {
    JsonValue,
} from '@happier-dev/plugin-sdk';
import type {
    HostEventEnvelope,
    HostEventId,
    HostEventTarget } from '@happier-dev/plugin-sdk/events';
import type {
    McpClient as PluginMcpClient } from '@happier-dev/plugin-sdk/mcp';
import type {
    PluginServices,
    PluginServiceId } from '@happier-dev/plugin-sdk';
import type {
    DaemonDatabaseStorageScope,
    StorageScopeService,
} from '@happier-dev/plugin-sdk/storage';

import {
    decodeRunnerDaemonPluginServiceWireValueV1,
    encodeRunnerDaemonPluginServiceWireValueV1,
    RunnerDaemonManagedProviderBootstrapV1Schema,
    RunnerDaemonPluginServiceOperationV1Schema,
    type RunnerDaemonPluginServiceOperationV1,
    type RunnerDaemonPluginServiceWireInput,
} from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import {
    prepareRunnerDaemonPluginServices,
} from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import {
    createPluginInvocationActionsService,
} from '@/plugins/runtime/invocation/services/actions';
import {
    createPluginActionCallerMaterializationFixture,
} from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import {
    authorizeResolvedAgentNativeExecLaunchForHost,
    createStablePluginExecService,
    issueAgentNativeLaunchQualifierForHost,
    resolveNativeExecutableForHost,
} from '@/plugins/runtime/invocation/services/exec';
import { withTempDir } from '@/testkit/fs/tempDir';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createStablePluginStorageService } from '@/plugins/runtime/context/storage';
import { createPublicAcpManagedDependencies, createPublicAcpSystemTools, resolveAcpTransportLaunch } from '@/agent/acp/runtime/launch/acpTransportLaunch';
import { createPublicAcpSession } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { ghBinPath } from '@happier-dev/cli-common/agents';
import {
    createPluginInvocationServicesFromDescriptors,
    createUnavailablePluginServices,
} from '@/plugins/runtime/invocation/services/unavailable';
import {
    createAgentSessionRunnerFactoryBinding,
} from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import {
    createRunnerDaemonPluginServicesHost,
    createRunnerDaemonPluginServicesPreparationError,
    projectRunnerDaemonPluginServiceOperationFailure,
    projectRunnerDaemonPluginServicesFailure,
    projectRunnerDaemonPluginServicesFailureDiagnostic,
    type RunnerDaemonCurrentGlobalExternalSessionsOwner,
    type RunnerDaemonCurrentGlobalMcpOwner,
} from './runnerDaemonPluginServicesHost';
import { PluginAgentContributionV2Schema, type ExternalSessionsSource } from '@happier-dev/protocol';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { createConfiguredPluginExternalSessionsAdapter } from '@/session/external/configuredSourceMaterializer';
import { createPluginExternalSessionsAdapter } from '@/session/external/pluginExternalSessionsAdapter';
import { createBoundedAgentExternalSessionsContribution } from '@/session/external/agentExternalSessionsInvocation';
import { createAgentExternalSessionsExecutionSurface } from '@/agent/runtime/registry/agentExternalSessionsExecutionSurface';
import { createCodexExternalSessionsContribution } from '../../../../../packages/plugins/codex/src/agent/surfaces/sessions/external/contribution';
import { createGrokExternalSessionsContribution } from '../../../../../packages/plugins/grok/src/agent/externalSessions/contribution';
import { createGrokNativeHistoryFixture } from '../../../../../packages/plugins/grok/src/agent/externalSessions/__fixtures__/grokNative.test-support';
import { createServer, request as requestHttp, type Server } from 'node:http';
import { createRunnerManagedProviderConsumerAccess } from '@/agent/runtime/session/process/runnerManagedProviderConsumerAccess';
import { createSessionBrokerApplicationEvidence } from '@/providers/broker/sessionBrokerApplicationEvidence';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import type { RuntimeSessionTurnMutationV1 } from '@/api/session/client/transport/mutations/createRuntimeSessionClientDurableMutationOutbox';
import { AgentRuntimeDaemonServiceRequestV1Schema, AgentRuntimeDaemonServiceResponseV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { dispatchCurrentRunnerDaemonPluginService } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority } from './sessionBridgeAuthorization';
import { createConnectedAccountHttpPurposeHost, createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { createStablePluginHttpHost } from '@/plugins/runtime/fetch/service';
import { createPluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import { createCurrentRuntimeProviderOperationsSource } from '@/providers/runtimeServices';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';

import { accountSettingsParse, applyAccountSettingsSavedSecretMutation, formatSavedSecretCatalogReferenceV1 } from '@happier-dev/protocol';
import { createAccountPluginSecretCustodyRouter } from '@/plugins/runtime/context/accountPluginSecretCustody';
import { createDeclaredPluginSecretsService } from '@/plugins/runtime/context/secrets';
import { createSecretSourceHostFixture } from '@/plugins/testkit/secretSources';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';

const binding = createAgentSessionRunnerFactoryBinding({
    v: 1,
    pluginId: 'fixture.plugin',
    pluginVersion: '1.0.0',
    agentId: 'fixture.agent',
    localAgentId: 'agent',
    sourceCustody: {
        kind: 'managed',
        immutableGenerationId: 'generation-1',
        installSource: 'localPath',
    },
    locator: {
        module: './agent.js',
        export: 'createRuntime',
        runtimeApiVersion: 1,
    },
    normalizedModulePath: '/plugins/fixture/agent.js',
    loadMode: 'immutable-js',
});

const sessionId = 'session-1';
const runner = {
    pid: 123,
    processStartTimeMs: 1,
    processCommandHash: '4'.repeat(64),
    snapshotIdentity: 'snapshot-1',
};
const direct = Object.freeze({
    sessionId,
    runner,
    retainedAgent: binding,
});
const fixturePluginMaterialization = createPluginActionCallerMaterializationFixture(
    'fixture.plugin',
);

it('preserves coalesced binding authority changes through the real daemon and runner bridge', async () => {
    const unavailable = createUnavailablePluginServices();
    const lifetime = new AbortController();
    let publish: Parameters<PluginServices['connectedAccounts']['watch']>[1] = () => {};
    const services = {
        ...unavailable,
        connectedAccounts: {
            ...unavailable.connectedAccounts,
            watch(_purpose: string, listener: typeof publish) {
                publish = listener;
                // Model producer arrivals before the runner begins its next wait.
                listener({ kind: 'resync', authorityChanged: false });
                listener({ kind: 'resync', authorityChanged: true });
                listener({ kind: 'resync', authorityChanged: false });
                return { dispose() {} };
            },
        },
        availability: (id: PluginServiceId) => id === 'connectedAccounts'
            ? { status: 'available' as const }
            : unavailable.availability(id),
    };
    const host = createRunnerDaemonPluginServicesHost({ async createInvocation() {
        return {
            services,
            resourceDescriptors: {},
            subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
            dispose() {},
            authorizeOperation: () => true,
            executeCurrentGlobalAction: services.actions.execute,
            currentGlobalMcp: services.mcp,
            currentGlobalExternalSessions: services.sessions.external,
        };
    } });
    try {
        const runnerServices = await prepareRunnerDaemonPluginServices({
            invocationId: 'binding-authority',
            signal: lifetime.signal,
            local: unavailable,
            readActiveTurnAdmissionWitness: () => witness,
            dispatch: async (operation, options) => {
                const response = await host.dispatch({ ...direct,
                    operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation),
                    ...options,
                });
                return decodeRunnerDaemonPluginServiceWireValueV1(response.value);
            },
        });
        const events: Array<{ kind: 'resync'; authorityChanged: boolean }> = [];
        const subscription = runnerServices.connectedAccounts.watch('upstream', event => events.push(event));
        await vi.waitFor(() => expect(events).toEqual([
            { kind: 'resync', authorityChanged: true },
        ]));
        publish({ kind: 'resync', authorityChanged: false });
        await vi.waitFor(() => expect(events).toEqual([
            { kind: 'resync', authorityChanged: true },
            { kind: 'resync', authorityChanged: false },
        ]));
        subscription.dispose();
    } finally {
        lifetime.abort();
        await host.dispose();
    }
});

it('preserves the canonical Provider usage refusal through the real runner and daemon bridge', async () => {
    const unavailable = createUnavailablePluginServices();
    const lifetime = new AbortController();
    const providers = createCurrentRuntimeProviderOperationsSource(() => null).bind({
        signal: lifetime.signal,
        isCurrent: () => true,
    });
    const services = {
        ...unavailable,
        providers,
        availability: (id: PluginServiceId) => id === 'providers'
            ? { status: 'available' as const }
            : unavailable.availability(id),
    };
    const host = createRunnerDaemonPluginServicesHost({ async createInvocation() {
        return {
            services,
            resourceDescriptors: {},
            subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
            dispose() {},
            authorizeOperation: () => true,
            executeCurrentGlobalAction: services.actions.execute,
            currentGlobalMcp: services.mcp,
            currentGlobalExternalSessions: services.sessions.external,
        };
    } });
    try {
        const runnerServices = await prepareRunnerDaemonPluginServices({
            invocationId: 'provider-usage',
            signal: lifetime.signal,
            local: unavailable,
            dispatch: async (operation, options) => {
                const response = await host.dispatch({ ...direct,
                    operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation),
                    ...options,
                });
                return decodeRunnerDaemonPluginServiceWireValueV1(response.value);
            },
        });
        // Deferred Provider bootstrap owns this refusal; the bridge preserves it.
        await expect(runnerServices.providers.usage.refresh({ connectionId: ProviderConnectionIdSchema.parse('pc_usage') }))
            .rejects.toMatchObject({ code: 'plugin_service_unavailable' });
    } finally {
        lifetime.abort();
        await host.dispose();
    }
});

const witness = Object.freeze({
    inputId: 'input-1',
    turnId: 'turn-1',
    userMessageSeq: 1,
    userMessageSeqs: [1],
});

it('reopens native plugin data through the runner bridge as the same logical filesystem bytes', async () => {
    await withTempDir('runner-plugin-data-', async directory => {
        await mkdir(join(directory, 'fixture.plugin'));
        const unavailable = createUnavailablePluginServices();
        const lifetime = new AbortController();
        const host = createRunnerDaemonPluginServicesHost({ async createInvocation({ signal }) {
            const services = createPluginInvocationServicesFromDescriptors({
                plugin: { id: 'fixture.plugin', version: '1.0.0' },
                contribution: { id: 'review', qualifiedId: 'fixture.plugin/actions/review' },
                occurrenceId: 'runner-plugin-data', correlationId: 'runner-plugin-data', surface: 'agent',
                signal, isOccurrenceCurrent: () => true,
            }, createPluginInvocationServiceBinding('runner-plugin-data', 'runner-plugin-data-binding'), {
                loggerSink: { write() {} },
                filesystemRoots: { pluginData: join(directory, 'fixture.plugin'), projects: new Map() },
            });
            return { services, resourceDescriptors: {},
                subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                dispose() {}, authorizeOperation: () => true, executeCurrentGlobalAction: services.actions.execute,
                currentGlobalMcp: services.mcp, currentGlobalExternalSessions: services.sessions.external };
        } });
        const prepare = (invocationId: string) => prepareRunnerDaemonPluginServices({ invocationId,
            signal: lifetime.signal, local: unavailable, readActiveTurnAdmissionWitness: () => witness,
            dispatch: async (operation, options) => decodeRunnerDaemonPluginServiceWireValueV1((await host.dispatch({
                ...direct, operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation), signal: options?.signal,
            })).value),
        });
        try {
            const services = await prepare('runner-plugin-data-first');
            // Control: the same bridge reaches the real filesystem before exercising the missing operation.
            const bytes = new Uint8Array([0, 255, 128, 10]);
            const path = { root: 'pluginData' as const, relativePath: 'config-one/native-state/run.bin' };
            await services.fs.writeFile(path, bytes);
            await expect(services.fs.readFile(path)).resolves.toEqual(bytes);
            const root = await services.fs.getPluginDataDirectory();
            const nativePath = await services.fs.getPluginDataDirectory({ relativePath: 'config-one/native-state' });
            expect(nativePath).toBe(join(root, 'config-one', 'native-state'));
            expect(new Uint8Array(await readFile(join(nativePath, 'run.bin')))).toEqual(bytes);
            const reopened = await prepare('runner-plugin-data-second');
            await expect(reopened.fs.getPluginDataDirectory({ relativePath: 'config-one/native-state' })).resolves.toBe(nativePath);
            await expect(services.fs.getPluginDataDirectory({ relativePath: '../outside' }))
                .rejects.toMatchObject({ code: 'plugin_fs_path_denied' });
            const cancellation = new AbortController();
            cancellation.abort();
            await expect(services.fs.getPluginDataDirectory({ relativePath: 'cancelled', signal: cancellation.signal }))
                .rejects.toMatchObject({ code: 'plugin_fs_aborted' });
        } finally {
            lifetime.abort();
            await host.dispose();
        }
    });
});

it('delivers admitted download bytes through the runner bridge and preserves custody refusal and cancellation', async () => {
    await withTempDir('runner-download-', async directory => {
        const unavailable = createUnavailablePluginServices();
        const destination = { destinationId: 'receiver-issued-destination' };
        let finishDelivery: (() => void) | undefined;
        let cancelDeliverySignal: AbortSignal | undefined;
        // The native receiver is the system boundary; service binding, custody and runner transport stay real.
        const publish: NonNullable<PluginInvocationServicesSeed['fileDownload']>['publish'] = async (input, options) => {
            if (input.name === 'cancel.bin') {
                cancelDeliverySignal = options?.signal;
                await new Promise<void>(resolve => options?.signal?.addEventListener('abort', () => resolve(), { once: true }));
                return { success: false, status: 'cancelled', errorCode: 'cancelled', error: 'Receiver cancelled.' };
            }
            if (typeof input.bytes === 'function') throw new Error('This fixture delivers whole bytes.');
            await new Promise<void>(resolve => { finishDelivery = resolve; });
            await writeFile(join(directory, input.name), input.bytes);
            return { success: true, status: 'completed', transferId: 'transfer-1',
                destinationId: input.destination.destinationId, name: input.name, sizeBytes: input.bytes.length,
                sha256: createHash('sha256').update(input.bytes).digest('hex') };
        };
        const host = createRunnerDaemonPluginServicesHost({ async createInvocation({ signal }) {
            const services = createPluginInvocationServicesFromDescriptors({
                plugin: { id: 'fixture.plugin', version: '1.0.0' },
                contribution: { id: 'download', qualifiedId: 'fixture.plugin/actions/download' },
                occurrenceId: 'runner-download', correlationId: 'runner-download', surface: 'agent',
                signal, isOccurrenceCurrent: () => true,
                fileDownload: { ...destination, retirementSignal: signal, publish },
            }, createPluginInvocationServiceBinding('runner-download', 'runner-download-binding'), {
                loggerSink: { write() {} },
            });
            return { services, resourceDescriptors: {},
                subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                dispose() {}, authorizeOperation: () => true, executeCurrentGlobalAction: services.actions.execute,
                currentGlobalMcp: services.mcp, currentGlobalExternalSessions: services.sessions.external };
        } });
        try {
            const services = await prepareRunnerDaemonPluginServices({ invocationId: 'runner-download',
                signal: new AbortController().signal, local: unavailable, readActiveTurnAdmissionWitness: () => witness,
                dispatch: async (operation, options) => decodeRunnerDaemonPluginServiceWireValueV1((await host.dispatch({
                    ...direct, operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation), signal: options?.signal,
                })).value),
            });
            const bytes = new Uint8Array([0, 255, 128, 10]);
            await expect(services.fs.prepareDownload({ name: 'denied.bin', bytes,
                destination: { destinationId: 'unadmitted-destination' } })).resolves.toMatchObject({
                success: false, status: 'failed', errorCode: 'filesystem_transfer_custody_required',
            });
            expect(finishDelivery).toBeUndefined();
            let settled = false;
            const download = services.fs.prepareDownload({ name: 'download.bin', bytes, destination })
                .then(result => { settled = true; return result; });
            await vi.waitFor(() => expect(finishDelivery).toBeDefined());
            expect(settled).toBe(false);
            finishDelivery?.();
            await expect(download).resolves.toMatchObject({ success: true, status: 'completed',
                destinationId: destination.destinationId, name: 'download.bin', sizeBytes: bytes.length,
                sha256: createHash('sha256').update(bytes).digest('hex') });
            expect(new Uint8Array(await readFile(join(directory, 'download.bin')))).toEqual(bytes);
            const cancellation = new AbortController();
            const cancelled = services.fs.prepareDownload({ name: 'cancel.bin', bytes, destination }, { signal: cancellation.signal });
            await vi.waitFor(() => expect(cancelDeliverySignal).toBeDefined());
            cancellation.abort();
            await expect(cancelled).resolves.toMatchObject({ success: false, status: 'cancelled' });
            expect(cancelDeliverySignal?.aborted).toBe(true);
        } finally { await host.dispose(); }
    });
});

function unavailableDaemonDatabaseScope(scope: StorageScopeService): DaemonDatabaseStorageScope {
    return Object.freeze({
        ...scope,
        async getMany(): Promise<never> {
            throw new Error('daemon snapshot reads were not expected by this runner service fixture');
        },
        async database(): Promise<never> {
            throw new Error('daemon database was not expected by this runner service fixture');
        },
    });
}

function managedProviderBootstrap() {
    return RunnerDaemonManagedProviderBootstrapV1Schema.parse({
        v: 1,
        scope: {
            v: 1,
            sessionId: 'session-1',
            runtimeBindingBasis: {
                v: 1,
                agentTargetKey: 'fixture.agent',
                connectionId: 'provider-connection-1',
                contributionKey: 'provider.plugin/gateway',
                runtimeCredentialTransport: null,
                prepared: { v: 1, materialization: 'spawnEnv' },
                adapterVersion: 1,
                agentSupport: {
                    acceptsProtocols: ['anthropic'],
                    required: { streaming: true },
                    credentialSupport: {
                        supportsNoAuth: true,
                        apiKeyTransports: [],
                    },
                    authIsolation: {
                        suppressConnectedServiceIds: [],
                        ownedEnvKeys: [],
                    },
                    materialization: 'spawnEnv',
                    applyPolicy: 'restart_session',
                    supportsFreeformModelIds: true,
                },
                deployment: {
                    kind: 'managedLocal',
                    implementationIdentity: {
                        pluginId: 'provider.plugin',
                        localId: 'gateway',
                    },
                    managedRuntime: {
                        kind: 'managed',
                        dependencies: [],
                        endpointTemplateIds: ['messages'],
                        connectedAccounts: [],
                        requestAuthUses: [],
                    },
                    purposeBindings: { v: 1, bindings: [] },
                },
                endpoint: {
                    endpointTemplateId: 'messages',
                    protocol: 'anthropic',
                    publicHeaders: {},
                },
                credentialAuthorization: {
                    connectionSecurityFingerprint: 'connection-security',
                    grantFingerprint: 'grant',
                },
            },
            pluginId: 'provider.plugin',
            providerLocalId: 'gateway',
            occurrenceId: 'occurrence:provider.plugin:17',
            sourceCustody: {
                kind: 'managed',
                immutableGenerationId: 'provider-generation-17',
                installSource: 'npm',
            },
            manifestAuthority: 'external',
            operationClaimId: 'session-provider-claim-1',
        },
        requestAuth: null,
        providerPluginHardRevocationRevisionAtAdmission: 3,
    });
}

function requestBase(options?: Readonly<{ lifecycle?: boolean }>) {
    return {
        requestId: crypto.randomUUID(),
        invocationId: 'invocation-1',
        ...(options?.lifecycle ? {} : { witness }),
    };
}

function isWireRecord(
    value: RunnerDaemonPluginServiceWireInput,
): value is Readonly<
    Record<string, RunnerDaemonPluginServiceWireInput>
> {
    return value !== null
        && typeof value === 'object'
        && !(value instanceof Uint8Array)
        && !Array.isArray(value);
}

describe('runner daemon PluginServices host', () => {
    it('serves exact daemon KV snapshot reads from the runner through the bound store', async () => withTempDir('runner-daemon-kv-', async happyHomeDir => {
        const unavailable = createUnavailablePluginServices();
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const host = createRunnerDaemonPluginServicesHost({ async createInvocation({ signal }) {
            const storage = createStablePluginStorageService({
                paths, pluginId: 'fixture.plugin', occurrenceId: 'generation-1', signal, isOccurrenceCurrent: () => true,
            });
            const services = { ...unavailable, storage, availability: (id: PluginServiceId) => id === 'storage'
                ? { status: 'available' as const } : unavailable.availability(id) };
            return { services, resourceDescriptors: {},
                subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                dispose() {}, authorizeOperation: () => true, executeCurrentGlobalAction: services.actions.execute,
                currentGlobalMcp: services.mcp, currentGlobalExternalSessions: services.sessions.external };
        } });
        try {
            const services = await prepareRunnerDaemonPluginServices({ invocationId: 'invocation-1',
                signal: new AbortController().signal, local: unavailable, readActiveTurnAdmissionWitness: () => witness,
                dispatch: async (operation, options) => {
                    const response = await host.dispatch({ ...direct,
                        operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation), signal: options?.signal });
                    return decodeRunnerDaemonPluginServiceWireValueV1(response.value);
                },
            });
            await services.storage.daemon.set('dismissed', true);
            await expect(services.storage.daemon.getMany(['neighbor', 'dismissed', 'dismissed'])).resolves.toEqual([null, true, true]);
            await expect(services.storage.daemon.getMany(['@happier/reserved']))
                .rejects.toMatchObject({ code: 'plugin_storage_reserved_key' });
        } finally { await host.dispose(); }
    }));

    it('keeps saved-secret reads, inline intent and shared-save refusal in captured Account custody', async () => {
        let nativeReads = 0;
        const source = await createSecretSourceHostFixture({ runtime: { async acquire() {
            nativeReads += 1;
            return { ok: true, value: 'external-material' };
        } } });
        const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: 'external-field' });
        const ownRef = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: 'own-key' });
        let snapshot: ActiveAccountSettingsSnapshot = {
            source: 'network', scopeKey: resolveAccountSettingsScopeKeyForToken('fixture-token'), settingsVersion: 1, loadedAtMs: 1,
            settingsSecretsReadKeys: [], savedSecretCatalogState: 'ready',
            settings: accountSettingsParse(applyAccountSettingsSavedSecretMutation({}, { kind: 'replacePluginSecret', target: { pluginId: 'fixture.plugin', localId: 'token' },
                expectedSecretId: null, expectedSecretUpdatedAt: null, secretId: ref }).settings),
            savedSecretResources: [{ resourceId: 'own-key', ownerAccountId: 'owner', relationship: 'owner',
                displayName: 'Own key', kind: 'apiKey', encryptionMode: 'plain', revision: 1, materialStatus: 'ready',
                storedContent: { t: 'plain', v: { v: 1, name: 'Own key', kind: 'apiKey', value: 'own-material' } } },
            { resourceId: 'external-field', ownerAccountId: 'owner', relationship: 'owner',
                displayName: 'External field', kind: 'password', encryptionMode: 'plain', revision: 1, materialStatus: 'ready',
                storedContent: { t: 'plain', v: { v: 2, name: 'External field', kind: 'password', source: {
                    kind: 'external', contribution: source.contribution, account: 'owner', reference: 'op://vault/item/field',
                } } } }],
        };
        // Only persistence is replaced; Account binding, acquisition and SDK admission remain real.
        const write = vi.fn(async (): Promise<never> => { throw new Error('No resource write was admitted'); });
        const router = createAccountPluginSecretCustodyRouter({
            owner: { readSnapshot: () => snapshot, updateOnce: write, async admitSharedSecretForOperation() {} },
            resources: { create: write, createShared: write, delete: write },
            operationContext: createInvocationSavedSecretOperationContextV1({ snapshot,
                credentials: { token: 'fixture-token', encryption: null }, serverHttpBaseUrl: 'https://home.example',
                machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', role: 'manage' },
                isCurrent: async () => true, secretSources: source.host }),
        });
        const unavailable = createUnavailablePluginServices();
        const redacted: string[] = [];
        const host = createRunnerDaemonPluginServicesHost({ async createInvocation({ signal }) {
            const secrets = createDeclaredPluginSecretsService({ pluginId: 'fixture.plugin', declarations: [],
                resolveCustody: router.resolve, signal, isOccurrenceCurrent: () => true,
                registerRawForRedaction: value => { redacted.push(value); } });
            const services = { ...unavailable, secrets, availability: (id: PluginServiceId) => id === 'secrets'
                ? { status: 'available' as const } : unavailable.availability(id) };
            return { services, resourceDescriptors: {},
                subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                dispose() {}, authorizeOperation: () => true, executeCurrentGlobalAction: services.actions.execute,
                currentGlobalMcp: services.mcp, currentGlobalExternalSessions: services.sessions.external };
        } });
        try {
            const services = await prepareRunnerDaemonPluginServices({ invocationId: 'invocation-1',
                signal: new AbortController().signal, local: unavailable, readActiveTurnAdmissionWitness: () => witness,
                dispatch: async (operation, options) => {
                    const response = await host.dispatch({ ...direct,
                        operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation), signal: options?.signal });
                    return decodeRunnerDaemonPluginServiceWireValueV1(response.value);
                },
            });
            vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { resources: [{ resourceId: 'own-key', encryptionMode: 'plain',
                recipientEnvelope: null, storedContent: { t: 'plain', v: { v: 1, name: 'Own key', kind: 'apiKey', value: 'own-material' } },
                entry: { ref: ownRef, source: 'shared_resource', relationship: 'owner', name: 'Own key', kind: 'apiKey', ownerAccountId: 'owner',
                    revision: 1, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] } });
            await expect(services.secrets.readSavedSecret(ownRef)).resolves.toBe('own-material');
            expect(redacted).toContain('own-material');
            await expect(services.secrets.get('token', { sourceKind: 'inline' }))
                .rejects.toMatchObject({ code: 'plugin_secret_custody_unavailable' });
            expect(nativeReads).toBe(0);
            await expect(services.secrets.get('token')).resolves.toBe('external-material');
            expect(nativeReads).toBe(1);
            const bytes = new Uint8Array([0, 255, 195, 169]);
            await expect(services.secrets.saveShared('token', { label: 'Shared', bytes, audience: { teamGrants: ['team-1'] } }))
                .rejects.toMatchObject({ code: 'plugin_secret_save_not_admitted' });
            expect(write).not.toHaveBeenCalled();
            expect(bytes).toEqual(new Uint8Array([0, 255, 195, 169]));
            await expect(services.secrets.readSavedSecret('missing-secret')).rejects.toMatchObject({ code: 'secret_missing' });
            snapshot = { ...snapshot, scopeKey: 'account:other' };
            await expect(services.secrets.readSavedSecret(ownRef))
                .rejects.toMatchObject({ code: 'plugin_secret_custody_unavailable' });
        } finally { vi.restoreAllMocks(); await host.dispose(); await source.dispose(); }
    });
    it.each(['acp', 'terminal', 'exec'] as const)('keeps the daemon isolation authority on a forwarded %s launch', async agentLaunchKind => withTempDir('runner-other-workspace-', async otherWorkspace => {
        const unavailable = createUnavailablePluginServices();
        const signal = new AbortController().signal;
        const cwd = process.cwd();
        const release = vi.fn();
        const executable = { kind: 'systemTool', id: 'fixture-native-agent' } as const;
        const agentIsolation = { read: () => ({ enabled: true,
            status: { kind: 'applying' as const, phase: 'runtime_replacement' as const },
            workspaceRoots: [agentLaunchKind === 'exec' ? otherWorkspace : cwd] }) };
        const exec = createStablePluginExecService({ signal, agentIsolation,
            isOccurrenceCurrent: () => true, resolveExecutable: async () => ({ command: process.execPath, release }),
            resolvePath: async () => cwd });
        const services: PluginServices = { ...unavailable, exec,
            availability: id => id === 'exec' ? { status: 'available' } : unavailable.availability(id) };
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() { return { services, prepareAgentNativeLaunch: async () => undefined,
                agentIsolation,
                resourceDescriptors: {},
                subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                dispose() {}, authorizeOperation: () => true, executeCurrentGlobalAction: unavailable.actions.execute,
                currentGlobalMcp: unavailable.mcp, currentGlobalExternalSessions: unavailable.sessions.external,
            }; },
        });
        const runnerServices = await prepareRunnerDaemonPluginServices({ invocationId: 'invocation-1', signal,
            local: unavailable, readActiveTurnAdmissionWitness: () => witness,
            dispatch: async (operation, options) => decodeRunnerDaemonPluginServiceWireValueV1((await host.dispatch({
                ...direct, operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation), signal: options?.signal,
            })).value),
        });
        try {
            const launch = agentLaunchKind === 'exec'
                ? runnerServices.exec.run({ executable, args: ['--version'], cwd },
                    { nativeLaunch: issueAgentNativeLaunchQualifierForHost(runnerServices.exec) })
                : authorizeResolvedAgentNativeExecLaunchForHost(runnerServices.exec,
                    { command: process.execPath, args: ['--version'], env: {}, cwd, release }, undefined, undefined, agentLaunchKind);
            await expect(launch)
                .rejects.toMatchObject({ code: 'agent_isolation_unavailable', execLaunch: 'notStarted', retryable: false,
                    data: { details: { reason: process.platform === 'linux' ? 'isolation_not_ready' : 'unsupported_platform', launchKind: agentLaunchKind } } });
            expect(release).toHaveBeenCalledOnce();
            if (agentLaunchKind === 'exec') {
                const trusted = await runnerServices.exec.run({ executable, args: ['--version'], cwd });
                expect(trusted.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
                expect(release).toHaveBeenCalledTimes(2);
            }
        } finally { await host.dispose(); }
    }));

    it('streams requester-bound HTTP bytes through the runner and cancels an outstanding read with the turn', async () => {
        const unavailable = createUnavailablePluginServices();
        const invocation = new AbortController();
        const turn = new AbortController();
        const encoder = new TextEncoder();
        const token = 'synthetic-requester-stream-token';
        let upstreamSignal: NonNullable<RequestInit['signal']> | undefined;
        let releaseUpstream: (() => void) | undefined;
        let readPending: (() => void) | undefined;
        const pending = new Promise<void>(resolve => { readPending = resolve; });
        const upstreamReleased = new Promise<void>(resolve => { releaseUpstream = resolve; });
        const materialize = vi.fn(async () => ({
            kind: 'httpHeaders' as const, headers: { authorization: `Bearer ${token}` },
        }));
        const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
            upstreamSignal = init?.signal ?? undefined;
            let first = true;
            return new Response(new ReadableStream<Uint8Array>({
                pull(controller) {
                    if (first) {
                        first = false;
                        controller.enqueue(encoder.encode('data: first\n\n'));
                        return;
                    }
                    readPending?.();
                    return upstreamReleased;
                },
                cancel() { releaseUpstream?.(); },
            }, { highWaterMark: 0 }), { headers: { 'content-type': 'text/event-stream' } });
        });
        const httpHost = createStablePluginHttpHost({
            adapter: createFetchPluginHttpRuntime(fetch),
            purposeHost: createConnectedAccountHttpPurposeHost({ bind: () => ({ materialize }) }),
        });
        const httpBinding = createPluginInvocationServiceBinding('runner-stream', 'runner-stream-binding');
        const host = createRunnerDaemonPluginServicesHost({ async createInvocation({ signal }) {
            return {
                services: { ...unavailable, availability: id => id === 'http' ? { status: 'available' } : unavailable.availability(id),
                    http: httpHost.bind({ plugin: { id: 'fixture.plugin', version: '1.0.0' },
                        contribution: { id: 'agent', qualifiedId: 'fixture.plugin/agents/agent' },
                        occurrenceId: 'runner-stream', correlationId: 'runner-stream', surface: 'agent', signal,
                        isOccurrenceCurrent: () => true }, httpBinding) },
                resourceDescriptors: {},
                subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                dispose() {}, authorizeOperation: () => true, executeCurrentGlobalAction: unavailable.actions.execute,
                currentGlobalMcp: unavailable.mcp, currentGlobalExternalSessions: unavailable.sessions.external,
            };
        } });
        try {
            const services = await prepareRunnerDaemonPluginServices({ invocationId: 'runner-stream',
                signal: invocation.signal, local: unavailable, readActiveTurnAdmissionWitness: () => witness,
                dispatch: async (operation, options) => {
                    const response = await host.dispatch({ ...direct,
                        operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation), signal: options?.signal });
                    return decodeRunnerDaemonPluginServiceWireValueV1(response.value);
                },
            });
            const stream = await services.http.requestStream({ url: 'https://api.example.test/events', redirect: 'error',
                credentialBinding: { kind: 'connectedAccountPurpose', purpose: 'read',
                    origin: 'https://api.example.test', method: 'GET', headerNames: ['authorization'] } }, { signal: turn.signal });
            expect(stream.status).toBe(200);
            const bytes = stream.chunks[Symbol.asyncIterator]();
            const collected: Uint8Array[] = [];
            while (Buffer.concat(collected).length < encoder.encode('data: first\n\n').length) {
                const item = await bytes.next();
                if (item.done) throw new Error('HTTP stream ended before delivering the first frame');
                collected.push(item.value);
            }
            expect(Buffer.concat(collected).toString()).toBe('data: first\n\n');
            const waitForMore = bytes.next();
            const rejection = expect(waitForMore).rejects.toMatchObject({ name: 'AbortError' });
            await pending;
            turn.abort();
            await rejection;
            await stream.dispose();
            expect(upstreamSignal?.aborted).toBe(true);
            expect(fetch).toHaveBeenCalledOnce();
            expect(materialize).toHaveBeenCalledOnce();
        } finally {
            invocation.abort();
            await host.dispose();
        }
    });

    it('prepares Session HTTP reads once through the canonical host before executing and preserves typed refusals', async () => {
        const unavailable = createUnavailablePluginServices();
        let transportSignal: AbortSignal | undefined;
        const transport = vi.fn(async (request: Parameters<PluginServices['http']['request']>[0], options?: { signal?: AbortSignal }) => {
            if (request.url.endsWith('/blocked')) {
                const signal = options?.signal;
                if (!signal) throw new Error('Prepared transport requires its request owner signal');
                transportSignal = signal;
                await new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
            }
            return { status: 200, finalUrl: request.url, headers: {}, body: request.body ?? new Uint8Array() };
        });
        const httpHost = createStablePluginHttpHost({ adapter: { request: transport,
            async openWebSocket() { throw new Error('Session read must not open a socket'); } } });
        const httpBinding = createPluginInvocationServiceBinding('runner-http', 'runner-http-binding');
        const host = createRunnerDaemonPluginServicesHost({ async createInvocation({ signal }) { return {
            services: { ...unavailable, availability: id => id === 'http' ? { status: 'available' } : unavailable.availability(id),
                http: httpHost.bind({ plugin: { id: 'fixture.plugin', version: '1.0.0' },
                    contribution: { id: 'read', qualifiedId: 'fixture.plugin/actions/read' },
                    occurrenceId: 'runner-http', correlationId: 'runner-http', surface: 'agent', signal,
                    isOccurrenceCurrent: () => true }, httpBinding) },
            resourceDescriptors: {},
            subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
            dispose() {}, authorizeOperation: () => true, executeCurrentGlobalAction: unavailable.actions.execute,
            currentGlobalMcp: unavailable.mcp, currentGlobalExternalSessions: unavailable.sessions.external,
        }; } });
        const operations: string[] = [];
        const services = await prepareRunnerDaemonPluginServices({ invocationId: 'invocation-1',
            signal: new AbortController().signal, local: unavailable,
            readActiveTurnAdmissionWitness: () => witness,
            dispatch: async (operation, options) => {
                operations.push(operation.kind);
                const response = await host.dispatch({ ...direct, operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation),
                    signal: options?.signal });
                return decodeRunnerDaemonPluginServiceWireValueV1(response.value);
            },
        });
        try {
            const body = new TextEncoder().encode('query { viewer { login } }');
            const preparation = new AbortController();
            const read = await services.http.prepareRead({ intent: 'graphqlQuery', method: 'POST',
                url: 'https://api.example.test/graphql', redirect: 'error', body }, { signal: preparation.signal });
            expect(transport).not.toHaveBeenCalled();
            expect(operations.filter(kind => kind === 'plugin_fetch.prepare_read_v1')).toHaveLength(1);
            body.fill(0);
            preparation.abort();
            await expect(read.request({ signal: new AbortController().signal })).resolves.toMatchObject({
                status: 200, body: new TextEncoder().encode('query { viewer { login } }'),
            });
            expect(transport).toHaveBeenCalledOnce();
            await expect(read.request({ signal: new AbortController().signal })).rejects.toMatchObject({
                code: 'plugin_fetch_prepared_read_consumed',
            });
            await read.dispose();
            const mutation = { intent: 'get' as const, method: 'DELETE' as const,
                url: 'https://api.example.test/read', redirect: 'error' as const };
            // @ts-expect-error JavaScript callers still receive the canonical preparation refusal.
            await expect(services.http.prepareRead(mutation)).rejects.toMatchObject({ code: 'plugin_fetch_prepared_read_invalid' });
            const blocked = await services.http.prepareRead({ intent: 'get', url: 'https://api.example.test/blocked', redirect: 'error' });
            const pending = blocked.request({ signal: new AbortController().signal });
            const aborted = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
            await vi.waitFor(() => expect(transportSignal).toBeDefined());
            await blocked.dispose();
            await aborted;
            expect(transportSignal?.aborted).toBe(true);
            const unused = await services.http.prepareRead({ intent: 'get', url: 'https://api.example.test/unused', redirect: 'error' });
            await unused.dispose();
            await expect(unused.request({ signal: new AbortController().signal })).rejects.toMatchObject({ code: 'plugin_fetch_prepared_read_unavailable' });
            expect(transport).toHaveBeenCalledTimes(2);
            const closing = await services.http.prepareRead({ intent: 'get', url: 'https://api.example.test/blocked', redirect: 'error' });
            const stopped = expect(closing.request({ signal: new AbortController().signal })).rejects.toMatchObject({ name: 'AbortError' });
            await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(3));
            await host.dispose();
            await stopped;
            expect(transportSignal?.aborted).toBe(true);
        } finally { await host.dispose(); }
    });

    it('retires a resumed Run snapshot before preparation and rejects stale or foreign cleanup', async () => {
        const services = createUnavailablePluginServices();
        const disposed: string[] = [];
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation({ executionRunSnapshotId }) {
                if (executionRunSnapshotId === 'invalid-snapshot') {
                    throw new PluginError({ code: 'execution_run_contribution_snapshot_unavailable', message: 'Snapshot is unavailable' });
                }
                return {
                    services, resourceDescriptors: {},
                    subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                    dispose() { disposed.push(executionRunSnapshotId ?? 'session'); },
                    authorizeOperation: () => true,
                    executeCurrentGlobalAction: services.actions.execute,
                    currentGlobalMcp: services.mcp,
                    currentGlobalExternalSessions: services.sessions.external,
                };
            },
        });
        const parentBinding = { ...binding, pluginVersion: '2.0.0' };
        const first = { ...direct, executionRunSnapshotId: 'run-snapshot-1', runnerRetainedAgent: parentBinding };
        const second = { ...first, executionRunSnapshotId: 'run-snapshot-2' };
        const prepare = { kind: 'plugin_services.prepare_v1' as const, ...requestBase() };
        const close = { kind: 'plugin_services.close_v1' as const, ...requestBase({ lifecycle: true }) };
        try {
            await host.dispatch({ ...first, operation: prepare });
            await expect(host.dispatch({ ...first, operation: prepare })).rejects.toMatchObject({ code: 'plugin_services_invocation_duplicate' });
            await expect(host.dispatch({ ...first, executionRunSnapshotId: 'invalid-snapshot', operation: prepare }))
                .rejects.toMatchObject({ code: 'execution_run_contribution_snapshot_unavailable' });
            expect(disposed).toEqual([]);
            // A resumed occurrence may prepare before the old signal-driven close arrives.
            await host.dispatch({ ...second, operation: prepare });
            expect(disposed).toEqual(['run-snapshot-1']);
            await expect(host.dispatch({ ...second, executionRunSnapshotId: 'run-snapshot-3',
                runnerRetainedAgent: binding, operation: prepare }))
                .rejects.toMatchObject({ code: 'plugin_services_invocation_duplicate' });
            await expect(host.dispatch({ ...second, executionRunSnapshotId: 'run-snapshot-3',
                runnerRetainedAgent: undefined, operation: prepare }))
                .rejects.toMatchObject({ code: 'plugin_services_invocation_duplicate' });
            await expect(host.dispatch({ ...second, executionRunSnapshotId: 'run-snapshot-3',
                runner: { ...runner, snapshotIdentity: 'foreign-runner' }, operation: prepare }))
                .rejects.toMatchObject({ code: 'plugin_services_invocation_duplicate' });
            // Cleanup retains the daemon-authenticated parent binding after the child snapshot releases.
            const cleanup = { ...second, retainedAgent: parentBinding, operation: close };
            const read = { kind: 'plugin_storage.get_v1' as const, ...requestBase(), scope: 'ephemeral' as const, key: 'state' };
            await expect(host.dispatch({ ...second, executionRunSnapshotId: first.executionRunSnapshotId, operation: read }))
                .rejects.toMatchObject({ code: 'plugin_services_invocation_unavailable' });
            await expect(host.dispatch({ ...cleanup, operation: read }))
                .rejects.toMatchObject({ code: 'plugin_services_invocation_unavailable' });
            await expect(host.dispatch({ ...cleanup, executionRunSnapshotId: first.executionRunSnapshotId }))
                .rejects.toMatchObject({ code: 'plugin_services_invocation_unavailable' });
            await expect(host.dispatch({ ...cleanup, runnerRetainedAgent: binding }))
                .rejects.toMatchObject({ code: 'plugin_services_invocation_unavailable' });
            await expect(host.dispatch({ ...cleanup, retainedAgent: binding }))
                .rejects.toMatchObject({ code: 'plugin_services_invocation_unavailable' });
            await expect(host.dispatch({ ...cleanup, runner: { ...runner, snapshotIdentity: 'foreign-runner' } }))
                .rejects.toMatchObject({ code: 'plugin_services_invocation_unavailable' });
            await expect(host.dispatch({ ...cleanup, sessionId: 'foreign-session' }))
                .rejects.toMatchObject({ code: 'plugin_services_invocation_unavailable' });
            await expect(host.dispatch({ ...cleanup, executionRunSnapshotId: undefined, runnerRetainedAgent: undefined }))
                .rejects.toMatchObject({ code: 'plugin_services_invocation_unavailable' });
            expect(disposed).toEqual(['run-snapshot-1']);
            await host.dispatch(cleanup);
            expect(disposed).toEqual(['run-snapshot-1', 'run-snapshot-2']);
            const ordinaryPrepare = { ...prepare, invocationId: 'ordinary-session' };
            await host.dispatch({ ...direct, operation: ordinaryPrepare });
            await expect(host.dispatch({ ...second, operation: ordinaryPrepare }))
                .rejects.toMatchObject({ code: 'plugin_services_invocation_duplicate' });
            expect(disposed).toEqual(['run-snapshot-1', 'run-snapshot-2']);
        } finally {
            await host.dispose();
        }
    });

    it('projects only bounded preparation codes and owner stages through the strict refusal consumer', () => {
        const privateText = 'Bearer private-df43-secret /private/df43/path';
        for (const [error, retryable] of [
            [new Error(privateText), true],
            [Object.assign(new Error(privateText), { code: `invalid\n${privateText}` }), true],
            [new PluginError({ code: 'a'.repeat(129), message: privateText, retryable: false, details: { privateText } }), false],
        ] as const) {
            const preparedError = createRunnerDaemonPluginServicesPreparationError(error, 'registry_acquisition');
            const refusal = AgentRuntimeDaemonServiceResponseV1Schema.parse({ ok: false,
                error: projectRunnerDaemonPluginServicesFailure(preparedError, 'dispatch') });
            expect(refusal).toEqual({ ok: false, error: {
                code: 'runner_plugin_services_unavailable',
                message: 'Runner PluginServices preparation failed (registry_acquisition: runner_plugin_services_unavailable)',
                cause: { code: 'runner_plugin_services_unavailable', stage: 'registry_acquisition' },
                failureCause: expect.objectContaining({ phase: 'dispatch' }),
                retryable,
            } });
            expect(JSON.stringify(preparedError.data)).not.toContain(privateText);
        }
        const code = 'a'.repeat(128);
        const typed = new PluginError({ code, message: privateText, details: {
            cause: { code, stage: 'runner_authority', privateText }, privateText,
        } });
        const projected = projectRunnerDaemonPluginServicesFailure(typed, 'dispatch');
        expect(projected.cause).toEqual({ code, stage: 'dispatch' });
        expect(JSON.stringify(projected)).not.toContain(privateText);
        expect(AgentRuntimeDaemonServiceResponseV1Schema.safeParse({ ok: false,
            error: { ...projected, cause: { ...projected.cause, privateText } } }).success).toBe(false);
        expect(AgentRuntimeDaemonServiceResponseV1Schema.safeParse({ ok: false,
            error: { ...projected, cause: { code, stage: 'unrecognized_stage' } } }).success).toBe(false);
        expect(AgentRuntimeDaemonServiceResponseV1Schema.parse({ ok: false,
            error: projectRunnerDaemonPluginServicesFailure(typed) })).toEqual({ ok: false,
            error: { code, message: `Runner PluginServices operation failed (dispatch: ${code})`,
                cause: { code, stage: 'dispatch' },
                failureCause: expect.objectContaining({ phase: 'dispatch', errorCode: code }), retryable: false } });
        // Filesystem/loader failures use uppercase machine codes. Keep the
        // underlying code in the diagnostic, without exposing their path text.
        const missingFile = Object.assign(new Error(privateText), { code: 'ENOENT', path: privateText });
        const missingFileError = createRunnerDaemonPluginServicesPreparationError(missingFile, 'registry_acquisition');
        const missingFileRefusal = AgentRuntimeDaemonServiceResponseV1Schema.parse({ ok: false,
            error: projectRunnerDaemonPluginServicesFailure(missingFileError, 'dispatch') });
        expect(missingFileRefusal).toMatchObject({ ok: false, error: {
            code: 'runner_plugin_services_unavailable', cause: { code: 'ENOENT', stage: 'registry_acquisition' },
            failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: 'ENOENT', httpStatus: null },
        } });
        expect(missingFileError.details).toEqual({ cause: { code: 'ENOENT', stage: 'registry_acquisition' } });
        expect(JSON.stringify(missingFileRefusal)).not.toContain(privateText);
    });

    it('keeps an unknown preparation exception transient while retaining a definitive source refusal', () => {
        expect(createRunnerDaemonPluginServicesPreparationError(new TypeError('PRIVATE_SOURCE_CONTENT'), 'registry_acquisition'))
            .toMatchObject({ retryable: true });
        expect(createRunnerDaemonPluginServicesPreparationError(new PluginError({
            code: 'github_credential_unavailable', message: 'PRIVATE_SOURCE_CONTENT', retryable: false,
        }), 'invocation_context')).toMatchObject({ retryable: false });
    });

    it.each([true, false])('retains source refusal retryability %s through the strict daemon envelope', (retryable) => {
        const projected = projectRunnerDaemonPluginServicesFailure(new PluginError({
            code: 'github_credential_unavailable', message: 'PRIVATE_SOURCE_CONTENT', retryable,
        }), 'dispatch');
        expect(AgentRuntimeDaemonServiceResponseV1Schema.parse({ ok: false, error: projected }))
            .toMatchObject({ ok: false, error: { retryable } });
    });

    it('retains a source identifier through the strict daemon refusal without private exception text', () => {
        const projected = projectRunnerDaemonPluginServicesFailure(new PluginError({
            code: 'provider-busy', message: 'PRIVATE_SOURCE_CONTENT', retryable: true,
        }), 'dispatch');
        const response = AgentRuntimeDaemonServiceResponseV1Schema.parse({ ok: false, error: projected });
        expect(response).toMatchObject({ ok: false,
            error: { cause: { code: 'provider-busy', stage: 'dispatch' } } });
        expect(JSON.stringify(response)).not.toContain('PRIVATE_SOURCE_CONTENT');
    });

    it.each([Object.assign(new Error('PRIVATE_BODY'), { code: 'ECONNREFUSED' }), new TypeError('PRIVATE_BODY')])(
        'retains the materialization producer cause through daemon dispatch (%s)', async source => {
            const services = createUnavailablePluginServices();
            const bootstrap = managedProviderBootstrap();
            const host = createRunnerDaemonPluginServicesHost({ async createInvocation() {
                return { services, resourceDescriptors: {},
                    subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                    dispose() {}, authorizeOperation: () => true, authorizeManagedProviderMaterialization: () => true,
                    executeCurrentGlobalAction: services.actions.execute, currentGlobalMcp: services.mcp,
                    currentGlobalExternalSessions: services.sessions.external,
                    managedProvider: { bootstrap, connectedAccounts: services.connectedAccounts,
                        isCurrent: () => true, start: async () => {}, readSupervisionLaunchAuthority: () => null,
                        async materializeAgentBinding() {
                            // The plugin adapter is the external boundary; keep the real
                            // materialization producer and its sanitized cause projection.
                            return await materializeCapturedAgentProviderBinding({
                                resolved: {
                                    pluginId: 'fixture.plugin', isCurrent: () => true,
                                    adapter: { v: 1, adapterVersion: 1,
                                        prepare: () => ({ v: 1, materialization: 'engineConfig' }),
                                        materialize: async () => { throw source; } },
                                    support: { acceptsProtocols: ['openai-responses'],
                                        required: { streaming: true, toolRoundTrips: true },
                                        credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
                                        authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] },
                                        materialization: 'engineConfig', applyPolicy: 'restart_session',
                                        supportsFreeformModelIds: true },
                                },
                                binding: { v: 1, agentTargetKey: 'fixture.agent',
                                    selection: { connectionId: ProviderConnectionIdSchema.parse('pc_gateway'), model: { id: 'model-1', name: 'Model 1' } },
                                    contributionKey: 'fixture.gateway/main',
                                    endpoint: { endpointTemplateId: 'responses', normalizedUrl: 'https://gateway.example/v1', protocol: 'openai-responses', publicHeaders: {} },
                                    runtimeCredentialTransport: null,
                                    compatibilityFingerprint: 'provider-fingerprint:v1:compatibility:abc' },
                                prepared: { v: 1, materialization: 'engineConfig' },
                                credential: { kind: 'none' },
                            });
                        } },
                };
            } });
            const retained = { v: 1 as const, scope: bootstrap.scope,
                providerPluginHardRevocationRevisionAtAdmission: bootstrap.providerPluginHardRevocationRevisionAtAdmission };
            try {
                await host.dispatch({ ...direct, operation: { kind: 'plugin_services.prepare_v1', ...requestBase() } });
                await host.dispatch({ ...direct, operation: { kind: 'plugin_services.managed_provider.start_v1', ...requestBase(), retained } });
                const error = await host.dispatch({ ...direct, operation: {
                    kind: 'plugin_services.managed_provider.materialize_agent_binding_v1', ...requestBase(), retained,
                    endpointUrl: 'http://127.0.0.1:4312', credentialPlaceholder: null,
                } }).catch((error: unknown) => error);
                const response = AgentRuntimeDaemonServiceResponseV1Schema.parse({ ok: false,
                    error: projectRunnerDaemonPluginServicesFailure(error) });
                expect(response).toMatchObject({ ok: false, error: { cause: {
                    stage: 'managed_provider', code: source instanceof TypeError ? 'TypeError' : 'ECONNREFUSED',
                } } });
                expect(JSON.stringify(response)).not.toContain('PRIVATE_BODY');
            } finally { await host.dispose(); }
        });

    it('keeps a closed managed-provider refusal site through preparation wrappers only in file diagnostics', () => {
        const source = new PluginError({ code: 'plugin_services_managed_provider_authority_unavailable',
            message: 'PRIVATE_TOKEN_AND_PATH', details: { refusalSite: 'gateway_execution_identity', private: 'PRIVATE_TOKEN_AND_PATH' } });
        const wrapped = createRunnerDaemonPluginServicesPreparationError(
            createRunnerDaemonPluginServicesPreparationError(source, 'managed_provider'), 'managed_provider');
        const diagnostic = projectRunnerDaemonPluginServicesFailureDiagnostic(wrapped);
        expect(diagnostic).toMatchObject({ refusalSite: 'gateway_execution_identity',
            cause: { code: source.code, stage: 'managed_provider' } });
        expect(JSON.stringify(diagnostic)).not.toContain('PRIVATE_TOKEN_AND_PATH');
        expect(JSON.stringify(projectRunnerDaemonPluginServicesFailure(wrapped))).not.toContain('gateway_execution_identity');
        const untrusted = new PluginError({ code: source.code, message: 'PRIVATE_TOKEN_AND_PATH',
            details: { refusalSite: 'PRIVATE_TOKEN_AND_PATH' } });
        expect(projectRunnerDaemonPluginServicesFailureDiagnostic(untrusted)).not.toHaveProperty('refusalSite');
    });

    it('keeps the retained Provider currentness refusal when preparation cleanup fails', async () => {
        const services = createUnavailablePluginServices();
        const bootstrap = { ...managedProviderBootstrap(), custody: 'daemonShared' as const };
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services, resourceDescriptors: {},
                    subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                    authorizeOperation: () => true, authorizeManagedProviderMaterialization: () => true,
                    executeCurrentGlobalAction: services.actions.execute, currentGlobalMcp: services.mcp,
                    currentGlobalExternalSessions: services.sessions.external,
                    managedProvider: {
                        bootstrap, connectedAccounts: null, start: async () => {},
                        readSupervisionLaunchAuthority: () => null, isCurrent: async () => false,
                        materializeAgentBinding() { throw new Error('Unexpected Provider materialization'); },
                    },
                    async dispose() { throw new Error('Provider cleanup failed'); },
                };
            },
        });
        try {
            await expect(host.dispatch({ ...direct, operation: {
                kind: 'plugin_services.prepare_v1', ...requestBase(),
                managedProviderRetention: { v: 1, custody: bootstrap.custody, scope: bootstrap.scope,
                    providerPluginHardRevocationRevisionAtAdmission: bootstrap.providerPluginHardRevocationRevisionAtAdmission },
            } })).rejects.toMatchObject({
                code: 'plugin_services_managed_provider_authority_unavailable',
                details: { refusalSite: 'host_initial_currentness' },
            });
        } finally {
            await host.dispose();
        }
    });

    it('retains redacted native materialization details in file diagnostics while keeping RPC failures private', () => {
        const error = new Error('Provider binding refused token=synthetic-private-token\nPRIVATE_STDERR');
        const diagnostic = projectRunnerDaemonPluginServicesFailureDiagnostic(error);
        expect(diagnostic).toMatchObject({ providerErrorMessage: expect.stringContaining('Provider binding refused') });
        expect(JSON.stringify(diagnostic)).not.toMatch(/synthetic-private-token|PRIVATE_STDERR/);
        expect(JSON.stringify(projectRunnerDaemonPluginServicesFailure(error))).not.toContain('Provider binding refused');
    });

    it('preserves the SCM refusal when a Review has no admitted Account scope', () => {
        let refusal: unknown;
        try {
            resolveScmAccountStorageKey();
        } catch (error) {
            refusal = error;
        }
        const response = AgentRuntimeDaemonServiceResponseV1Schema.parse({
            ok: false, error: projectRunnerDaemonPluginServicesFailure(refusal),
        });
        expect(response).toMatchObject({ ok: false, error: {
            code: 'DIFF_UNAVAILABLE',
            cause: { code: 'DIFF_UNAVAILABLE', stage: 'dispatch' },
            failureCause: { errorCode: 'DIFF_UNAVAILABLE' },
        } });
    });

    it('retains bounded dispatch failure codes and exception types without exposing private exception text', () => {
        const privateText = 'Bearer private-r99-secret /private/r99/path';
        for (const [error, causeCode] of [
            [Object.assign(new Error(privateText), { code: 'EACCES' }), 'EACCES'],
            [new TypeError(privateText), 'TypeError'],
            [Object.assign(new Error(privateText), { name: 'privateSecretR99' }), 'runner_plugin_services_unavailable'],
            [Object.assign(new Error(privateText), { code: privateText, name: privateText }), 'runner_plugin_services_unavailable'],
        ] as const) {
            const response = AgentRuntimeDaemonServiceResponseV1Schema.parse({ ok: false,
                error: projectRunnerDaemonPluginServicesFailure(error) });
            expect(response).toEqual({ ok: false, error: {
                code: 'runner_plugin_services_unavailable',
                message: `Runner PluginServices operation failed (dispatch: ${causeCode})`,
                cause: { code: causeCode, stage: 'dispatch' },
                failureCause: expect.objectContaining({ phase: 'dispatch' }),
            } });
            expect(JSON.stringify(response)).not.toContain(privateText);
        }
    });

    it('refreshes private shared access after daemon replacement without rematerializing or replaying an Agent request', async () => withTempDir('runner-shared-access-', async happyHomeDir => {
        const unavailable = createUnavailablePluginServices();
        const bootstrap = { ...managedProviderBootstrap(), custody: 'daemonShared' as const };
        const lifetime = new AbortController();
        let current = true;
        let generation = 1;
        let materializations = 0;
        let effects = 0;
        let failUpstream = false;
        let hangUpstream = false;
        let upstreamStatus = 200;
        const poolResetAtMs = Date.parse('2030-01-02T03:04:05Z');
        let poolExhausted = false;
        let observeHangingRequest = () => {};
        const outageReports: string[] = [];
        let activeTurnId: string | null = null;
        const evidence = createSessionBrokerApplicationEvidence({
            sessionId: direct.sessionId, pid: process.pid,
            readActiveTurnId: () => activeTurnId, isCurrent: () => !lifetime.signal.aborted,
        });
        const mutations: RuntimeSessionTurnMutationV1[] = [];
        const turnLifecycle = createSessionTurnLifecycle({
            session: { sessionId: direct.sessionId, enqueueSessionTurnMutation: mutation => { mutations.push(mutation); } },
            agentId: 'claude', readTeamCredentialFailureEvidence: turnId => evidence.readFailureEvidence(turnId),
        });
        let sequence = 0;
        const observeTurn = (turnId: string, failed: boolean) => {
            turnLifecycle.observeRuntimeEvent({
                sessionId: direct.sessionId, turnId, emittedAtMs: ++sequence, sequence,
                ...(failed ? { kind: 'turn-failed', diagnostic: { code: 'claude_server_error', severity: 'error' } }
                    : { kind: 'turn-start', startedBy: 'host' }),
            });
        };
        const upstreams: Server[] = [];
        const ports: number[] = [];
        for (const upstreamGeneration of [1, 2]) {
            const upstream = createServer((request, response) => {
                effects += 1;
                expect(request.headers.authorization).toBe(`Bearer daemon-${upstreamGeneration}`);
                expect(request.headers['x-api-key']).toBeUndefined();
                if (failUpstream) { request.socket.destroy(); return; }
                if (hangUpstream) { observeHangingRequest(); return; }
                response.statusCode = upstreamStatus;
                response.end(`daemon-${upstreamGeneration}:${request.url}`);
            });
            await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
            const address = upstream.address();
            if (!address || typeof address === 'string') throw new Error('Expected loopback upstream');
            ports.push(address.port);
            upstreams.push(upstream);
        }
        const hosts: ReturnType<typeof createRunnerDaemonPluginServicesHost>[] = [];
        const makeHost = () => {
            const host = createRunnerDaemonPluginServicesHost({
                async createInvocation({ managedProviderRetention }) {
                    if (generation > 1) expect(managedProviderRetention).toMatchObject({ custody: 'daemonShared', scope: bootstrap.scope });
                    return {
                        services: unavailable, resourceDescriptors: {},
                        subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                        dispose() {}, authorizeOperation: () => current,
                        authorizeManagedProviderMaterialization: () => materializations === 0,
                        executeCurrentGlobalAction: unavailable.actions.execute,
                        currentGlobalMcp: unavailable.mcp, currentGlobalExternalSessions: unavailable.sessions.external,
                        managedProvider: {
                            bootstrap, connectedAccounts: unavailable.connectedAccounts, isCurrent: () => current,
                            readSupervisionLaunchAuthority: () => null,
                            start() {
                                if (poolExhausted) {
                                    throw createRunnerDaemonPluginServicesPreparationError(
                                        createProviderErrorV1('provider_endpoint_rate_limited', { usageLimitResetAtMs: poolResetAtMs }),
                                        'managed_provider', { preserveProviderError: true },
                                    );
                                }
                            },
                            materializeAgentBinding({ endpointUrl, credentialPlaceholder }) { materializations += 1; return { v: 1, kind: 'spawnEnv', env: [
                                { name: 'PROVIDER_URL', value: endpointUrl, source: 'provider' },
                                { name: 'PROVIDER_TOKEN', value: credentialPlaceholder, source: 'provider' },
                            ] }; },
                            async readSharedGatewayAccess() { return { endpointUrl: `http://127.0.0.1:${ports[generation - 1]}/v1`, headers: { authorization: `Bearer daemon-${generation}` } }; },
                            reportSharedGatewayOutage({ reason }) { outageReports.push(reason); return true; },
                        },
                    };
                },
            });
            hosts.push(host);
            return host;
        };
        let host = makeHost();
        const daemonFailures: { code: string; causeCode: string | undefined }[] = [];
        // Keep the real daemon response projection and runner RPC reader: raw
        // host exceptions do not carry the wire cause consumed by the gateway.
        const daemon = createServer(async (request, response) => {
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(Buffer.from(chunk));
            const envelope = AgentRuntimeDaemonServiceRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString()));
            const operation = RunnerDaemonPluginServiceOperationV1Schema.parse(envelope.operation);
            try {
                const result = await host.dispatch({ ...direct, operation, signal: lifetime.signal });
                response.end(JSON.stringify(AgentRuntimeDaemonServiceResponseV1Schema.parse({ ok: true, result })));
            } catch (error) {
                const failure = projectRunnerDaemonPluginServiceOperationFailure(error, operation);
                daemonFailures.push({ code: failure.code, causeCode: failure.cause?.code });
                response.end(JSON.stringify(AgentRuntimeDaemonServiceResponseV1Schema.parse({ ok: false,
                    error: failure })));
            }
        });
        await new Promise<void>(resolve => daemon.listen(0, '127.0.0.1', resolve));
        const daemonAddress = daemon.address();
        if (!daemonAddress || typeof daemonAddress === 'string') throw new Error('Expected loopback daemon');
        let consumer: Awaited<ReturnType<typeof createRunnerManagedProviderConsumerAccess>> | null = null;
        try {
            const authority = { ...direct, happyHomeDir, publicReleaseRing: 'stable' as const,
                path: await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir, publicReleaseRing: 'stable' }) };
            await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: daemonAddress.port });
            await prepareRunnerDaemonPluginServices({
                invocationId: 'shared-access', signal: lifetime.signal,
                dispatch: (operation, options) => dispatchCurrentRunnerDaemonPluginService({ authority, operation, ...options }),
                bindManagedServices: () => unavailable.managedServices,
                onManagedProviderStarted: async ({ materialize, readSharedGatewayAccess, reportSharedGatewayOutage }) => {
                    consumer = await createRunnerManagedProviderConsumerAccess({
                        signal: lifetime.signal,
                        connectedAccountProtocol: 'anthropic',
                        credentialTransport: { id: 'bearer', protocols: ['anthropic'], uses: ['runtime'], destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } },
                        readAccess: readSharedGatewayAccess, reportOutage: reportSharedGatewayOutage, materialize,
                        beginRequest: evidence.beginManagedGatewayRequest,
                    });
                },
                local: unavailable,
            });
            if (!consumer) throw new Error('Expected runner consumer access');
            const retainedConsumer = consumer as Awaited<ReturnType<typeof createRunnerManagedProviderConsumerAccess>>;
            const publicEnvironment = Object.fromEntries(retainedConsumer.materialization.env.flatMap((entry) => entry.value === null ? [] : [[entry.name, entry.value]]));
            const environment = retainedConsumer.transformLaunchEnvironment(publicEnvironment);
            const agentUrl = `${environment.PROVIDER_URL}/messages`;
            const headers = { authorization: `Bearer ${environment.PROVIDER_TOKEN}`, 'x-api-key': 'must-not-forward', connection: 'close' };
            const agentRequest = () => fetch(agentUrl, { method: 'POST', headers, body: '{}' });
            expect(await (await agentRequest()).text()).toBe('daemon-1:/v1/messages');
            await host.dispose();
            generation = 2;
            poolExhausted = true;
            host = makeHost();
            const exhausted = await agentRequest();
            expect(exhausted.status).toBe(429);
            expect(exhausted.headers.get('retry-after')).toBe(new Date(poolResetAtMs).toUTCString());
            expect(await exhausted.json()).toMatchObject({ error: { code: 'usage_limit', reset_at_ms: poolResetAtMs } });
            expect(effects).toBe(1);

            await host.dispose();
            poolExhausted = false;
            host = makeHost();
            expect(await (await agentRequest()).text()).toBe('daemon-2:/v1/messages');
            expect(materializations).toBe(1);
            failUpstream = true;
            const upstreamUnavailable = await agentRequest();
            expect(upstreamUnavailable.status).toBe(503);
            expect(await upstreamUnavailable.json()).toMatchObject({ error: { code: 'broker_unavailable' } });
            expect(effects).toBe(3);
            expect(outageReports).toEqual(['plugin_managed_server_connection_lost']);
            current = false;
            activeTurnId = 'binding-unavailable';
            observeTurn(activeTurnId, false);
            const retiredAuthority = await agentRequest();
            expect(retiredAuthority.status, JSON.stringify(daemonFailures)).toBe(503);
            expect(await retiredAuthority.json()).toMatchObject({ error: { code: 'broker_unavailable' } });
            expect(effects).toBe(3);
            observeTurn(activeTurnId, true);
            activeTurnId = null;
            await turnLifecycle.drainAcceptedLifecycle();
            expect(mutations.at(-1)).toMatchObject({
                action: 'fail', turnId: 'binding-unavailable', issue: {
                    code: 'provider_endpoint_unavailable', failureCause: { phase: 'turn', code: 'broker_unavailable' },
                },
            });

            current = true;
            failUpstream = false;
            upstreamStatus = 503;
            activeTurnId = 'upstream-unavailable';
            observeTurn(activeTurnId, false);
            const upstream503 = await agentRequest();
            expect(upstream503.status).toBe(503);
            expect(await upstream503.text()).toBe('daemon-2:/v1/messages');
            expect(effects).toBe(4);
            expect(outageReports).toEqual(['plugin_managed_server_connection_lost']);
            observeTurn(activeTurnId, true);
            activeTurnId = null;
            await turnLifecycle.drainAcceptedLifecycle();
            expect(mutations.at(-1)).toMatchObject({
                action: 'fail', turnId: 'upstream-unavailable', issue: {
                    code: 'claude_server_error', failureCause: { failureReason: 'unclassified_provider_error' },
                },
            });
            hangUpstream = true;
            const received = new Promise<void>(resolve => { observeHangingRequest = resolve; });
            const stop = new AbortController();
            const request = new Promise<number | undefined>((resolve, reject) => {
                const downstream = requestHttp(agentUrl, {
                    method: 'POST', headers: { ...headers, 'content-type': 'text/plain', 'content-length': 2 },
                    agent: false, signal: stop.signal,
                }, response => { response.resume(); resolve(response.statusCode); });
                downstream.once('error', reject);
                downstream.end('{}');
            });
            await Promise.race([received, request.then(status => { throw new Error(`The stalled upstream replied with ${status}`); })]);
            expect(outageReports).toHaveLength(1);
            stop.abort();
            await expect(request).rejects.toMatchObject({ name: 'AbortError' });
            await vi.waitFor(() => expect(outageReports).toEqual([
                'plugin_managed_server_connection_lost', 'plugin_managed_server_request_cancelled',
            ]));
            expect(effects).toBe(5);
        } finally {
            turnLifecycle.dispose();
            lifetime.abort();
            for (const upstream of upstreams) upstream.closeAllConnections();
            await (consumer as Awaited<ReturnType<typeof createRunnerManagedProviderConsumerAccess>> | null)?.cleanup();
            await Promise.all(hosts.map((owner) => owner.dispose()));
            await new Promise<void>((resolve, reject) => daemon.close(error => error ? reject(error) : resolve()));
            await Promise.all(upstreams.map(upstream => new Promise<void>((resolve, reject) => {
                upstream.close(error => error ? reject(error) : resolve());
                upstream.closeAllConnections();
            })));
        }
    }));

    it('retains and closes serializable list query demand through the real runner and daemon owners', async () => {
        const unavailable = createUnavailablePluginServices();
        let authorityCurrent = true;
        const basis = { accountSettingsRevision: 'account:1' };
        const definition = PluginAgentContributionV2Schema.parse({
            id: 'codex', title: 'Fixture', runtime: { kind: 'custom' }, primary: 'sessions',
            capabilities: { surfaces: ['externalSessions'], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
            surfaces: { externalSession: { sources: [{
                sourceKind: 'codexHome',
                schema: { fields: [{ name: 'kind', kind: 'literal', value: 'codexHome' }, { name: 'home', kind: 'literal', value: 'user' }] },
                key: { segments: [{ kind: 'literal', value: 'codexHome' }] },
                instances: [{ kind: 'default', constants: { home: 'user' } }],
            }] } },
        });
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation({ signal }) {
                const sources = await createConfiguredPluginExternalSessionsAdapter({
                    resolveCatalogEntry: async () => null,
                    agents: [{ id: 'codex', identity: { pluginId: 'fixture.plugin', localId: 'codex' },
                        richDefinition: { provenance: 'first_party', definition } }],
                    account: { connectedServicesV2: [] }, basis, readCurrentBasis: () => basis,
                    isCurrent: () => !signal.aborted,
                    resolveAgentOccurrence: () => ({ occurrenceId: 'fixture:1', isCurrent: () => !signal.aborted }),
                    retirementSignal: signal,
                    resolveProviderOps: async () => ({
                        validateSource: async ({ source }) => ({ ok: true as const, source }),
                        listCandidates: async ({ cursor, limit }) => {
                            const candidates = [
                                { remoteSessionId: 'first', updatedAtMs: 3 },
                                { remoteSessionId: 'second', updatedAtMs: 2 },
                                { remoteSessionId: 'last', updatedAtMs: 1 },
                            ];
                            const offset = cursor ? Number(cursor) : 0;
                            const next = offset + limit;
                            return { candidates: candidates.slice(offset, next), nextCursor: next < candidates.length ? String(next) : null };
                        },
                        pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
                    }),
                });
                return {
                    services: unavailable, resourceDescriptors: {},
                    subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                    dispose: () => sources.dispose(), authorizeOperation: () => authorityCurrent,
                    executeCurrentGlobalAction: async () => null, currentGlobalMcp: unavailable.mcp,
                    currentGlobalExternalSessions: sources.authorService,
                };
            },
        });
        const lifetime = new AbortController();
        const services = await prepareRunnerDaemonPluginServices({
            invocationId: 'paging-demand', signal: lifetime.signal,
            readActiveTurnAdmissionWitness: () => ({
                ...witness,
                causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
                callerPermissionMode: 'yolo',
            }),
            dispatch: async (operation, options) => decodeRunnerDaemonPluginServiceWireValueV1((await host.dispatch({
                ...direct, operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation),
                ...(options?.signal ? { signal: options.signal } : {}),
            })).value),
            local: { availability: unavailable.availability, logger: unavailable.logger, sessions: unavailable.sessions,
                managedServices: unavailable.managedServices, machineProvisioners: unavailable.machineProvisioners,
                exec: unavailable.exec, interactions: unavailable.interactions,
                targetedContributions: unavailable.targetedContributions, composerContent: unavailable.composerContent, backgroundServices: unavailable.backgroundServices, deploymentSource: unavailable.deploymentSource },
        });
        try {
            const first = await services.sessions.external.list({ limit: 1 });
            const other = await services.sessions.external.list({ limit: 1 });
            expect(first.nextCursor).toBeTypeOf('string');
            if (!first.nextCursor || !other.nextCursor) throw new Error('Expected query continuations');
            const second = await services.sessions.external.list({ cursor: first.nextCursor, limit: 1 });
            expect(second.items[0]?.ref.remoteSessionId).toBe('second');
            if (!second.nextCursor) throw new Error('Expected successor continuation');
            authorityCurrent = false;
            // Cleanup remains reachable after fresh read authority is withdrawn.
            await services.sessions.external.closeList(first.nextCursor);
            await services.sessions.external.closeList(first.nextCursor);
            authorityCurrent = true;
            await expect(services.sessions.external.list({ cursor: second.nextCursor, limit: 1 })).rejects.toMatchObject({
                code: 'plugin_external_cursor_invalid',
            });
            const survivor = await services.sessions.external.list({ cursor: other.nextCursor, limit: 1 });
            expect(survivor.items[0]?.ref.remoteSessionId).toBe('second');
            await services.sessions.external.closeList(other.nextCursor);
        } finally {
            lifetime.abort();
            await host.dispose();
        }
    });

    it.each(['codex', 'grok'] as const)('preserves %s transcript diagnostics through the SDK', async (agentId) =>
        withTempDir('runner-transcript-diagnostics-', async directory => {
            const unavailable = createUnavailablePluginServices();
            const remoteSessionId = '11111111-1111-4111-8111-111111111111';
            const ref = { agentId, sourceId: 'native-history', remoteSessionId };
            const source: ExternalSessionsSource = agentId === 'codex' ? { kind: 'codexHome', home: 'user' } : { kind: 'grokHome' };
            const contribution = agentId === 'codex'
                ? createCodexExternalSessionsContribution({ env: { CODEX_HOME: directory } })
                : createGrokExternalSessionsContribution(() => ({ GROK_HOME: join(directory, '.grok') }));
            const codexDirectory = join(directory, 'sessions', '2026', '07', '23');
            const codexPath = join(codexDirectory, `rollout-2026-07-23T08-00-00-${remoteSessionId}.jsonl`);
            const row = (value: unknown) => JSON.stringify(value) + '\n';
            const message = (text: string) => row({ type: 'response_item', payload: {
                type: 'message', role: 'user', content: [{ type: 'input_text', text }],
            } });
            let historyPath: string;
            if (agentId === 'codex') {
                await mkdir(codexDirectory, { recursive: true });
                await writeFile(codexPath, row({ type: 'session_meta', payload: { id: remoteSessionId, cwd: '/repo' } })
                    + message('Initial message'));
                historyPath = codexPath;
            } else {
                historyPath = (await createGrokNativeHistoryFixture(directory, remoteSessionId)).historyPath;
            }

            const host = createRunnerDaemonPluginServicesHost({
                async createInvocation({ signal }) {
                    const isCurrent = () => !signal.aborted;
                    const providerOps = createAgentExternalSessionsExecutionSurface(createBoundedAgentExternalSessionsContribution({
                        contribution,
                        identity: {
                            pluginId: binding.pluginId, agentId, occurrenceId: 'native-history',
                            contributionQualifiedId: `${binding.pluginId}/agents/${agentId}`,
                            sourceCustody: binding.sourceCustody,
                        },
                        isCurrent, retirementSignal: signal, createInvocationExec: async () => unavailable.exec,
                    }));
                    const { validateSource, listCandidates, pageTranscript } = providerOps;
                    if (!validateSource || !listCandidates || !pageTranscript) {
                        throw new Error('Expected native history operations');
                    }
                    const adapter = createPluginExternalSessionsAdapter({
                        isCurrent,
                        retirementSignal: signal,
                        sources: [{ agentId, sourceId: ref.sourceId, source }],
                        resolveProviderOps: async () => ({ ...providerOps, validateSource, listCandidates, pageTranscript }),
                    });
                    return {
                        services: unavailable, resourceDescriptors: {},
                        subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                        dispose: () => {}, authorizeOperation: () => true,
                        executeCurrentGlobalAction: async () => null, currentGlobalMcp: unavailable.mcp,
                        currentGlobalExternalSessions: {
                            ...unavailable.sessions.external,
                            readTranscript: adapter.authorService.readTranscript,
                        },
                    };
                },
            });
            const lifetime = new AbortController();
            try {
                const services = await prepareRunnerDaemonPluginServices({
                    invocationId: 'native-history', signal: lifetime.signal, local: unavailable,
                    readActiveTurnAdmissionWitness: () => witness,
                    dispatch: async (operation, options) => {
                        const response = await host.dispatch({ ...direct,
                            operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation), ...options });
                        return decodeRunnerDaemonPluginServiceWireValueV1(response.value);
                    },
                });
                const initial = await services.sessions.external.readTranscript(ref, { mode: 'page', direction: 'older' });
                if (initial.mode !== 'page' || !initial.tailCursor) throw new Error('Expected an intact native tail');
                const prefix = agentId === 'codex' ? '{"type":"response_item","payload":{"type":"message","role":"user","content":"' : '';
                const suffix = agentId === 'codex' ? '"}}\n' : '\n';
                const position = (await readFile(historyPath)).byteLength + Buffer.byteLength(prefix);
                await appendFile(historyPath, Buffer.concat([Buffer.from(prefix), Buffer.from([0xff]), Buffer.from(suffix)]));
                const diagnostics = [{ code: 'malformed_source_utf8', severity: 'required', count: 1, positions: [position] }];
                if (agentId === 'codex') {
                    const text = 'Readable message after the gap';
                    await appendFile(historyPath, message(text));
                    const page = await services.sessions.external.readTranscript(ref, { mode: 'page', direction: 'older' });
                    if (page.mode !== 'page') throw new Error('Expected native history page');
                    expect(page).toMatchObject({ diagnostics });
                    expect(JSON.stringify(page.items)).toContain(text);
                    await expect(services.sessions.external.readTranscript(ref, { mode: 'readAfter', cursor: initial.tailCursor }))
                        .resolves.toMatchObject({ mode: 'readAfter', outcome: 'advanced', diagnostics });
                } else {
                    await expect(services.sessions.external.readTranscript(ref, { mode: 'readAfter', cursor: initial.tailCursor }))
                        .resolves.toEqual({ mode: 'readAfter', outcome: 'read_failed', diagnostics });
                }
            } finally {
                lifetime.abort();
                await host.dispose();
            }
        }));

    it('projects retired runner authority as typed unavailable capability facts while effectful operations still reject', async () => {
        const services = createUnavailablePluginServices();
        const capabilities = vi.fn(
            services.sessions.external.capabilities,
        );
        let authorityCurrent = true;
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services,
                    resourceDescriptors: {},
                    subscriptionCapabilities: {
                        settingsWatch: false,
                        eventSubscriptions: [],
                        resourceWatches: [],
                        notificationPreferencesWatch: false,
                    },
                    dispose() {},
                    authorizeOperation: () => authorityCurrent,
                    executeCurrentGlobalAction: async () => null,
                    currentGlobalMcp: services.mcp,
                    currentGlobalExternalSessions: Object.freeze({
                        ...services.sessions.external,
                        capabilities,
                    }),
                };
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
            },
        });

        authorityCurrent = false;
        const result = await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_sessions.external.capabilities_v1',
                ...requestBase(),
            },
        });

        expect(decodeRunnerDaemonPluginServiceWireValueV1(
            result.value,
        )).toEqual({
            list: {
                status: 'unavailable',
                code: 'plugin_generation_retired',
            },
            attach: {
                status: 'unavailable',
                code: 'plugin_generation_retired',
            },
            takeover: {
                status: 'unavailable',
                code: 'plugin_generation_retired',
            },
            transcript: {
                status: 'unavailable',
                code: 'plugin_generation_retired',
            },
            follow: {
                status: 'unavailable',
                code: 'plugin_generation_retired',
            },
        });
        expect(capabilities).not.toHaveBeenCalled();
        await expect(host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_sessions.external.list_v1',
                ...requestBase(),
            },
        })).rejects.toMatchObject({
            code: 'plugin_services_turn_authority_unavailable',
        });
    });

    it('retires an invocation before reusing its id under changed direct runner correspondence', async () => {
        const services = createUnavailablePluginServices();
        const disposals: Array<ReturnType<typeof vi.fn>> = [];
        const createInvocation = vi.fn(async () => {
            const dispose = vi.fn();
            disposals.push(dispose);
            return {
                services,
                resourceDescriptors: {},
                subscriptionCapabilities: {
                    settingsWatch: false,
                    eventSubscriptions: [],
                    resourceWatches: [],
                    notificationPreferencesWatch: false,
                },
                dispose,
                authorizeOperation: () => true,
                executeCurrentGlobalAction: async () => null,
                currentGlobalMcp: services.mcp,
                currentGlobalExternalSessions:
                    services.sessions.external,
            };
        });
        const host = createRunnerDaemonPluginServicesHost({
            createInvocation,
        });
        const prepare = {
            kind: 'plugin_services.prepare_v1' as const,
            ...requestBase({ lifecycle: true }),
        };

        await host.dispatch({ ...direct, operation: prepare });
        const replacementRunner = {
            ...runner,
            processStartTimeMs: runner.processStartTimeMs + 1,
        };
        await host.dispatch({
            sessionId,
            runner: replacementRunner,
            retainedAgent: binding,
            operation: prepare,
        });

        expect(disposals[0]).toHaveBeenCalledOnce();
        expect(createInvocation).toHaveBeenNthCalledWith(1, {
            ...direct,
            correlationId: prepare.invocationId,
            invocationId: prepare.invocationId,
            witness: undefined,
            signal: expect.any(AbortSignal),
        });
        expect(createInvocation).toHaveBeenNthCalledWith(2, {
            sessionId,
            runner: replacementRunner,
            retainedAgent: binding,
            correlationId: prepare.invocationId,
            invocationId: prepare.invocationId,
            witness: undefined,
            signal: expect.any(AbortSignal),
        });
        await expect(host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.close_v1',
                ...requestBase({ lifecycle: true }),
            },
        })).rejects.toMatchObject({
            code: 'plugin_services_invocation_unavailable',
        });
    });

    it.each(['lets go', 'fails to let go', 'is stopped'] as const)(
        "starts a Session's managed Provider again when its last start %s", async (ending) => {
        const services = createUnavailablePluginServices();
        let finish!: () => void;
        const slowCleanup = new Promise<void>(resolve => { finish = resolve; });
        let held = 0;
        const createInvocation = vi.fn(async () => {
            // The purpose owner refuses a second binding for one Session.
            if (held > 0) throw new Error('connected_account_managed_provider_operation_binding_already_active');
            held += 1;
            return {
                services, resourceDescriptors: {},
                subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                authorizeOperation: () => true, authorizeManagedProviderMaterialization: () => true,
                executeCurrentGlobalAction: services.actions.execute, currentGlobalMcp: services.mcp,
                currentGlobalExternalSessions: services.sessions.external,
                managedProvider: {
                    bootstrap: managedProviderBootstrap(), connectedAccounts: null, start: async () => {},
                    readSupervisionLaunchAuthority: () => null, isCurrent: async () => true,
                    materializeAgentBinding() { throw new Error('Unexpected Provider materialization'); },
                },
                async dispose() {
                    await slowCleanup;
                    held -= 1;
                    if (ending === 'fails to let go') throw new Error('Provider cleanup failed');
                },
            };
        });
        const host = createRunnerDaemonPluginServicesHost({ createInvocation });
        const operation = (invocationId: string) => ({ ...requestBase({ lifecycle: true }), invocationId });
        const stopped = new AbortController();
        await host.dispatch({ ...direct, operation: { kind: 'plugin_services.prepare_v1', ...operation('before') } });
        const closing = host.dispatch({ ...direct, operation: { kind: 'plugin_services.close_v1', ...operation('before') } }).catch(() => undefined);
        const reopened = host.dispatch({ ...direct, signal: stopped.signal,
            operation: { kind: 'plugin_services.prepare_v1', ...operation('after') } }).then(() => 'started', (error: unknown) => error);
        if (ending === 'is stopped') {
            const reason = new Error('Session stopped');
            stopped.abort(reason);
            // The last start is still letting go.
            expect(await reopened).toBe(reason);
            expect(createInvocation).toHaveBeenCalledOnce();
        }
        await new Promise(resolve => setImmediate(resolve));
        finish();
        if (ending !== 'is stopped') expect(await reopened).toBe('started');
        await closing;
        await host.dispose().catch(() => undefined);
    });

    it.each(['host retirement', 'a disconnected prepare'] as const)('disposes a created invocation that settles after %s', async ending => {
        const services = createUnavailablePluginServices();
        let releaseCreation!: () => void;
        const creationGate = new Promise<void>((resolve) => {
            releaseCreation = resolve;
        });
        const creation = { signal: null as AbortSignal | null };
        const acquired = Promise.withResolvers<void>();
        const dispose = vi.fn(async () => undefined);
        const createInvocation = vi.fn(async (params: Readonly<{
            signal: AbortSignal;
        }>) => {
            creation.signal = params.signal;
            acquired.resolve();
            await creationGate;
            return {
                services,
                resourceDescriptors: {},
                subscriptionCapabilities: {
                    settingsWatch: false,
                    eventSubscriptions: [],
                    resourceWatches: [],
                    notificationPreferencesWatch: false,
                },
                dispose,
                authorizeOperation: () => true,
                executeCurrentGlobalAction: async () => null,
                currentGlobalMcp: services.mcp,
                currentGlobalExternalSessions: services.sessions.external,
            };
        });
        const host = createRunnerDaemonPluginServicesHost({
            createInvocation,
        });
        const request = new AbortController();
        const prepare = (signal?: AbortSignal) => host.dispatch({ ...direct, signal,
            operation: { kind: 'plugin_services.prepare_v1', ...requestBase() } });
        const preparation = prepare(request.signal);
        const settled = preparation.then(value => value, (error: unknown) => error);
        try {
            await acquired.promise;
            const reason = new Error('Prepare disconnected');
            const retirement = ending === 'host retirement' ? host.dispose() : null;
            if (!retirement) request.abort(reason);
            const acquisitionAborted = creation.signal?.aborted;
            releaseCreation();

            if (retirement) {
                expect(await settled).toMatchObject({ code: 'plugin_services_host_disposed' });
                await expect(retirement).resolves.toBeUndefined();
                await expect(prepare()).rejects.toMatchObject({ code: 'plugin_services_host_disposed' });
            } else {
                expect(await settled).toBe(reason);
                const next = new AbortController();
                expect(dispose).toHaveBeenCalledOnce();
                await prepare(next.signal);
                expect(createInvocation).toHaveBeenCalledTimes(2);
                next.abort();
                expect(creation.signal?.aborted).toBe(false);
            }
            expect(acquisitionAborted).toBe(true);
            expect(dispose).toHaveBeenCalledOnce();
        } finally {
            releaseCreation();
            await host.dispose();
        }
    });

    it('settles External Sessions follow delivery and close through the subscription carrier', async () => {
        const unavailable = createUnavailablePluginServices();
        let publishFollowEvent!:
            Parameters<
                RunnerDaemonCurrentGlobalExternalSessionsOwner[
                    'followTranscript'
                ]
            >[2];
        let finishFollowDisposal!: () => void;
        const followDisposal = new Promise<void>((resolve) => {
            finishFollowDisposal = resolve;
        });
        const disposeFollow = vi.fn(async () => {
            await followDisposal;
        });
        let registrationDeliverySettled = false;
        const followTranscript = vi.fn(async (
            ref: Parameters<
                RunnerDaemonCurrentGlobalExternalSessionsOwner[
                    'followTranscript'
                ]
            >[0],
            _options: Parameters<
                RunnerDaemonCurrentGlobalExternalSessionsOwner[
                    'followTranscript'
                ]
            >[1],
            listener: Parameters<
                RunnerDaemonCurrentGlobalExternalSessionsOwner[
                    'followTranscript'
                ]
            >[2],
        ) => {
            if (ref.remoteSessionId === 'remote-failure') {
                throw new Error('follow acquisition failed');
            }
            publishFollowEvent = listener;
            await listener({
                kind: 'data',
                items: [],
                fromCursor: null,
                nextCursor: 'cursor-0',
            });
            registrationDeliverySettled = true;
            return Object.freeze({
                status: 'following' as const,
                startingCursor: 'cursor-0',
                subscription: Object.freeze({
                    dispose: disposeFollow,
                }),
            });
        });
        const currentGlobalExternalSessions:
            RunnerDaemonCurrentGlobalExternalSessionsOwner =
            Object.freeze({
                ...unavailable.sessions.external,
                capabilities: vi.fn(async () => Object.freeze({
                    list: Object.freeze({ status: 'available' as const }),
                    attach: Object.freeze({ status: 'available' as const }),
                    takeover: Object.freeze({
                        status: 'unavailable' as const,
                        code: 'plugin_external_takeover_unavailable',
                    }),
                    transcript: Object.freeze({ status: 'available' as const }),
                    follow: Object.freeze({ status: 'available' as const }),
                })),
                followTranscript,
            });
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services: unavailable,
                    resourceDescriptors: {},
                    subscriptionCapabilities: {
                        settingsWatch: false,
                        eventSubscriptions: [],
                        resourceWatches: [],
                        notificationPreferencesWatch: false,
                    },
                    dispose() {},
                    authorizeOperation: () => true,
                    executeCurrentGlobalAction: async () => null,
                    currentGlobalMcp: unavailable.mcp,
                    currentGlobalExternalSessions,
                };
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
            },
        });
        const capabilitiesSignal = new AbortController().signal;
        const capabilities = await host.dispatch({
            ...direct,
            signal: capabilitiesSignal,
            operation: {
                kind: 'plugin_sessions.external.capabilities_v1',
                ...requestBase(),
            },
        });
        expect(decodeRunnerDaemonPluginServiceWireValueV1(
            capabilities.value,
        )).toMatchObject({
            list: { status: 'available' },
            attach: { status: 'available' },
            transcript: { status: 'available' },
            follow: { status: 'available' },
            takeover: {
                status: 'unavailable',
                code: 'plugin_external_takeover_unavailable',
            },
        });
        expect(currentGlobalExternalSessions.capabilities)
            .toHaveBeenCalledWith({ signal: capabilitiesSignal });
        const opening = await host.dispatch({
            ...direct,
            operation: {
                kind:
                    'plugin_sessions.external.follow_transcript.open_v1',
                ...requestBase(),
                subscriptionId: 'external-follow',
                ref: encodeRunnerDaemonPluginServiceWireValueV1({
                    agentId: 'fixture.agent',
                    sourceId: 'source-1',
                    remoteSessionId: 'remote-1',
                }),
                options:
                    encodeRunnerDaemonPluginServiceWireValueV1({}),
            },
        });
        expect(
            decodeRunnerDaemonPluginServiceWireValueV1(opening.value),
        ).toEqual({ status: 'opening' });

        const delivered = await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.subscription.next_v1',
                ...requestBase(),
                subscriptionId: 'external-follow',
            },
        });
        expect(
            decodeRunnerDaemonPluginServiceWireValueV1(delivered.value),
        ).toMatchObject({
            kind:
                'plugin_sessions.external.follow_transcript.event_v1',
        });
        await Promise.resolve();
        expect(registrationDeliverySettled).toBe(false);

        const opened = host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.subscription.next_v1',
                ...requestBase(),
                subscriptionId: 'external-follow',
                acknowledgement: 'settled',
            } as RunnerDaemonPluginServiceOperationV1,
        });
        const openedResult = await opened;
        expect(
            decodeRunnerDaemonPluginServiceWireValueV1(
                openedResult.value,
            ),
        ).toMatchObject({
            kind:
                'plugin_sessions.external.follow_transcript.opened_v1',
            result: {
                status: 'following',
                startingCursor: 'cursor-0',
            },
        });
        expect(registrationDeliverySettled).toBe(true);

        const openedAcknowledgement = await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.subscription.next_v1',
                ...requestBase(),
                subscriptionId: 'external-follow',
                acknowledgement: 'settled',
            },
        });
        expect(
            decodeRunnerDaemonPluginServiceWireValueV1(
                openedAcknowledgement.value,
            ),
        ).toBeNull();
        const nextDelivery = host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.subscription.next_v1',
                ...requestBase(),
                subscriptionId: 'external-follow',
            },
        });
        const rejectedAuthorDelivery = Promise.resolve(
            publishFollowEvent({
                kind: 'data',
                items: [],
                fromCursor: 'cursor-1',
                nextCursor: 'cursor-2',
            }),
        );
        const rejectedAuthorDeliveryExpectation = expect(
            rejectedAuthorDelivery,
        ).rejects.toMatchObject({
            code: 'plugin_external_follow_listener_failed',
        });
        await expect(nextDelivery).resolves.toMatchObject({
            kind: 'plugin_services.result_v1',
        });
        await expect(host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.subscription.next_v1',
                ...requestBase(),
                subscriptionId: 'external-follow',
                acknowledgement: 'rejected',
            },
        })).resolves.toMatchObject({
            kind: 'plugin_services.result_v1',
        });
        await rejectedAuthorDeliveryExpectation;

        let closeSettled = false;
        const close = host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.subscription.close_v1',
                ...requestBase({ lifecycle: true }),
                subscriptionId: 'external-follow',
            },
        }).then(() => {
            closeSettled = true;
        });
        await Promise.resolve();
        expect(closeSettled).toBe(false);
        expect(disposeFollow).toHaveBeenCalledOnce();

        finishFollowDisposal();
        await expect(close).resolves.toBeUndefined();

        await host.dispatch({
            ...direct,
            operation: {
                kind:
                    'plugin_sessions.external.follow_transcript.open_v1',
                ...requestBase(),
                subscriptionId: 'external-follow-failed',
                ref: encodeRunnerDaemonPluginServiceWireValueV1({
                    agentId: 'fixture.agent',
                    sourceId: 'source-1',
                    remoteSessionId: 'remote-failure',
                }),
                options:
                    encodeRunnerDaemonPluginServiceWireValueV1({}),
            },
        });
        const failed = await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.subscription.next_v1',
                ...requestBase(),
                subscriptionId: 'external-follow-failed',
            },
        });
        expect(
            decodeRunnerDaemonPluginServiceWireValueV1(failed.value),
        ).toMatchObject({
            kind:
                'plugin_sessions.external.follow_transcript.opened_v1',
            result: {
                status: 'failed',
                code: 'plugin_external_follow_failed',
                message: 'follow acquisition failed',
            },
        });
        await expect(host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.subscription.next_v1',
                ...requestBase(),
                subscriptionId: 'external-follow-failed',
                acknowledgement: 'settled',
            },
        })).resolves.toMatchObject({
            kind: 'plugin_services.result_v1',
        });
    });

    it('keeps follow disposer custody across acquisition-close races and rejected cleanup retries', async () => {
        const unavailable = createUnavailablePluginServices();
        let settleLateFollow!: () => void;
        const lateFollow = new Promise<void>((resolve) => {
            settleLateFollow = resolve;
        });
        const disposeLate = vi.fn(async () => undefined);
        const disposeRetry = vi.fn()
            .mockRejectedValueOnce(new Error('physical follow disposal rejected'))
            .mockResolvedValueOnce(undefined);
        const followTranscript: RunnerDaemonCurrentGlobalExternalSessionsOwner[
            'followTranscript'
        ] = vi.fn(async (ref) => {
            if (ref.remoteSessionId === 'late') await lateFollow;
            return Object.freeze({
                status: 'following' as const,
                startingCursor: null,
                subscription: Object.freeze({
                    dispose: ref.remoteSessionId === 'late'
                        ? disposeLate
                        : disposeRetry,
                }),
            });
        });
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services: unavailable,
                    resourceDescriptors: {},
                    subscriptionCapabilities: {
                        settingsWatch: false,
                        eventSubscriptions: [],
                        resourceWatches: [],
                        notificationPreferencesWatch: false,
                    },
                    dispose() {},
                    authorizeOperation: () => true,
                    executeCurrentGlobalAction: async () => null,
                    currentGlobalMcp: unavailable.mcp,
                    currentGlobalExternalSessions: Object.freeze({
                        ...unavailable.sessions.external,
                        followTranscript,
                    }),
                };
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
            },
        });
        const open = async (subscriptionId: string, remoteSessionId: string) => {
            await host.dispatch({
                ...direct,
                operation: {
                    kind:
                        'plugin_sessions.external.follow_transcript.open_v1',
                    ...requestBase(),
                    subscriptionId,
                    ref: encodeRunnerDaemonPluginServiceWireValueV1({
                        agentId: 'fixture.agent',
                        sourceId: 'source-1',
                        remoteSessionId,
                    }),
                    options:
                        encodeRunnerDaemonPluginServiceWireValueV1({}),
                },
            });
        };
        const close = async (subscriptionId: string) => await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.subscription.close_v1',
                ...requestBase({ lifecycle: true }),
                subscriptionId,
            },
        });

        await open('late-follow', 'late');
        let lateCloseSettled = false;
        const lateClose = close('late-follow').finally(() => {
            lateCloseSettled = true;
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(lateCloseSettled).toBe(false);
        settleLateFollow();
        await expect(lateClose).resolves.toMatchObject({
            kind: 'plugin_services.result_v1',
        });
        expect(disposeLate).toHaveBeenCalledOnce();

        await open('retry-follow', 'retry');
        await vi.waitFor(() => expect(followTranscript).toHaveBeenCalledTimes(2));
        await expect(close('retry-follow')).rejects.toThrow(
            'physical follow disposal rejected',
        );
        await expect(close('retry-follow')).resolves.toMatchObject({
            kind: 'plugin_services.result_v1',
        });
        expect(disposeRetry).toHaveBeenCalledTimes(2);
    });

    it.each(['ready', 'failed', 'cancelled', 'closed'] as const)('keeps Resource watch attachment in host custody until admission settles (%s)', async state => {
        const unavailable = createUnavailablePluginServices();
        let attach!: (value: { dispose(): Promise<void> }) => void;
        let rejectAttach!: (error: unknown) => void;
        const installed = vi.fn(async () => undefined);
        const failure = new PluginError({ code: 'plugin_action_read_observation_unavailable', message: 'Observer cannot attach' });
        const watch = vi.fn(async () => await new Promise<{ dispose(): Promise<void> }>((resolve, reject) => {
            attach = resolve; rejectAttach = reject;
        }));
        const host = createRunnerDaemonPluginServicesHost({ async createInvocation() { return {
            services: { ...unavailable, resources: { ...unavailable.resources, watch } }, resourceDescriptors: {},
            subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: ['prompt'], notificationPreferencesWatch: false },
            dispose() {}, authorizeOperation: () => true, executeCurrentGlobalAction: async () => null,
            currentGlobalMcp: unavailable.mcp, currentGlobalExternalSessions: unavailable.sessions.external,
        }; } });
        await host.dispatch({ ...direct, operation: { kind: 'plugin_services.prepare_v1', ...requestBase() } });
        const controller = new AbortController();
        let settled = false;
        const opening = host.dispatch({ ...direct, signal: controller.signal, operation: {
            kind: 'plugin_resources.watch.open_v1', ...requestBase(), subscriptionId: 'async-resource', id: 'prompt',
        } });
        void opening.then(() => { settled = true; }, () => { settled = true; });
        await vi.waitFor(() => expect(watch).toHaveBeenCalledOnce());
        expect(settled).toBe(false);
        if (state === 'failed') {
            rejectAttach(failure);
            await expect(opening).rejects.toBe(failure);
        } else if (state === 'cancelled') {
            controller.abort(failure);
            attach({ dispose: installed });
            await expect(opening).rejects.toBe(failure);
            await vi.waitFor(() => expect(installed).toHaveBeenCalledOnce());
        } else if (state === 'closed') {
            const closing = host.dispatch({ ...direct, operation: { kind: 'plugin_services.subscription.close_v1',
                ...requestBase({ lifecycle: true }), subscriptionId: 'async-resource' } });
            attach({ dispose: installed });
            await expect(closing).resolves.toMatchObject({ kind: 'plugin_services.result_v1' });
            await expect(opening).rejects.toMatchObject({ code: 'plugin_service_subscription_closed' });
            expect(installed).toHaveBeenCalledOnce();
        } else {
            attach({ dispose: installed });
            await expect(opening).resolves.toMatchObject({ kind: 'plugin_services.result_v1' });
            expect(installed).not.toHaveBeenCalled();
            await host.dispatch({ ...direct, operation: { kind: 'plugin_services.subscription.close_v1',
                ...requestBase({ lifecycle: true }), subscriptionId: 'async-resource' } });
            expect(installed).toHaveBeenCalledOnce();
        }
        await host.dispose();
        expect(installed).toHaveBeenCalledTimes(state === 'failed' ? 0 : 1);
    });

    it('routes MCP lookup through the current-global owner and keeps the selected client for later requests', async () => {
        const services = createUnavailablePluginServices();
        const list = vi.fn(async () => ({ items: [] }));
        const discover = vi.fn(async () => ({ items: [] }));
        const listTools = vi.fn(async () => ({
            items: [{
                name: 'selected-generation-tool',
                inputSchema: { type: 'object' as const },
            }],
        }));
        let finishClientDisposal!: () => void;
        const clientDisposal = new Promise<void>((resolve) => {
            finishClientDisposal = resolve;
        });
        const disposeClient = vi.fn(async () => {
            await clientDisposal;
        });
        const connect = vi.fn(async () => Object.freeze({
            listTools,
            async callTool() { return null; },
            async listResources() { return { items: [] }; },
            async listResourceTemplates() { return { items: [] }; },
            async readResource() { return { contents: [] }; },
            async subscribeResource() { return { dispose() {} }; },
            async listPrompts() { return { items: [] }; },
            async getPrompt() { return { messages: [] }; },
            dispose: disposeClient,
        }));
        const currentGlobalMcp: RunnerDaemonCurrentGlobalMcpOwner =
            Object.freeze({ list, discover, connect });
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services,
                    resourceDescriptors: {},
                    subscriptionCapabilities: {
                        settingsWatch: false,
                        eventSubscriptions: [],
                        resourceWatches: [],
                        notificationPreferencesWatch: false,
                    },
                    dispose() {},
                    authorizeOperation: () => true,
                    executeCurrentGlobalAction: async () => null,
                    currentGlobalMcp,
                    currentGlobalExternalSessions:
                        services.sessions.external,
                };
            },
        });

        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_mcp.list_v1',
                ...requestBase(),
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_mcp.discover_v1',
                ...requestBase(),
                provider: {
                    pluginId: 'current.plugin',
                    localId: 'discovery',
                },
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_mcp.connect_v1',
                ...requestBase(),
                clientId: 'selected-client',
                ref: {
                    pluginId: 'current.plugin',
                    localId: 'server',
                },
                elicitation: { mode: 'reject' },
            },
        });
        const tools = await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_mcp.client.list_tools_v1',
                ...requestBase(),
                clientId: 'selected-client',
            },
        });
        expect(decodeRunnerDaemonPluginServiceWireValueV1(tools.value))
            .toMatchObject({
                items: [{ name: 'selected-generation-tool' }],
            });
        let closeSettled = false;
        const close = host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_mcp.client.close_v1',
                ...requestBase(),
                clientId: 'selected-client',
            },
        }).then(() => {
            closeSettled = true;
        });
        await vi.waitFor(() => expect(disposeClient)
            .toHaveBeenCalledTimes(1));
        expect(closeSettled).toBe(false);
        finishClientDisposal();
        await close;

        expect(list).toHaveBeenCalledTimes(1);
        expect(discover).toHaveBeenCalledTimes(1);
        expect(connect).toHaveBeenCalledTimes(1);
        expect(listTools).toHaveBeenCalledTimes(1);
        expect(disposeClient).toHaveBeenCalledTimes(1);
    });

    it('awaits every MCP client before surfacing invocation disposal failure', async () => {
        const services = createUnavailablePluginServices();
        const firstFailure = new Error('first MCP cleanup failed');
        const disposeFirstClient = vi.fn(async () => {
            throw firstFailure;
        });
        let finishSecondClientDisposal!: () => void;
        const secondClientDisposal = new Promise<void>((resolve) => {
            finishSecondClientDisposal = resolve;
        });
        const disposeSecondClient = vi.fn(async () => {
            await secondClientDisposal;
        });
        const clients = [disposeFirstClient, disposeSecondClient].map(
            (dispose) => Object.freeze({
                async listTools() { return { items: [] }; },
                async callTool() { return null; },
                async listResources() { return { items: [] }; },
                async listResourceTemplates() { return { items: [] }; },
                async readResource() { return { contents: [] }; },
                async subscribeResource() {
                    return { dispose() {} };
                },
                async listPrompts() { return { items: [] }; },
                async getPrompt() { return { messages: [] }; },
                dispose,
            } satisfies PluginMcpClient),
        );
        const connect = vi.fn(async () => {
            const client = clients.shift();
            if (!client) throw new Error('No MCP client available');
            return client;
        });
        const disposeInvocationOwner = vi.fn();
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services,
                    resourceDescriptors: {},
                    subscriptionCapabilities: {
                        settingsWatch: false,
                        eventSubscriptions: [],
                        resourceWatches: [],
                        notificationPreferencesWatch: false,
                    },
                    dispose: disposeInvocationOwner,
                    authorizeOperation: () => true,
                    executeCurrentGlobalAction: async () => null,
                    currentGlobalMcp: Object.freeze({
                        list: async () => ({ items: [] }),
                        discover: async () => ({ items: [] }),
                        connect,
                    }),
                    currentGlobalExternalSessions:
                        services.sessions.external,
                };
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
            },
        });
        for (const clientId of ['first-client', 'second-client']) {
            await host.dispatch({
                ...direct,
                operation: {
                    kind: 'plugin_mcp.connect_v1',
                    ...requestBase(),
                    clientId,
                    ref: {
                        pluginId: 'current.plugin',
                        localId: 'server',
                    },
                    elicitation: { mode: 'reject' },
                },
            });
        }

        let closeSettled = false;
        const close = host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.close_v1',
                ...requestBase({ lifecycle: true }),
            },
        }).finally(() => {
            closeSettled = true;
        });
        await vi.waitFor(() => {
            expect(disposeFirstClient).toHaveBeenCalledOnce();
            expect(disposeSecondClient).toHaveBeenCalledOnce();
        });
        expect(closeSettled).toBe(false);

        finishSecondClientDisposal();
        await expect(close).rejects.toBe(firstFailure);
        expect(disposeInvocationOwner).toHaveBeenCalledOnce();
    });

    it('resolves runner ACP launches through the daemon exact system-tool tuple', async () => {
        const unavailable = createUnavailablePluginServices();
        const lifetime = new AbortController();
        const resolveSystemTool = vi.fn(async () => ({
            grantId: 'native-cli-grant', toolId: 'native-cli', displayName: 'Native CLI', source: 'system' as const,
            executablePath: '/selected/native-cli',
            launch: { kind: 'binary' as const, executablePath: '/daemon/native-wrapper',
                args: ['--selected', '/selected/native-cli'], env: { RESOLVED_NATIVE_HOME: '/daemon/native-home' } },
        }));
        const exec = createStablePluginExecService({
            signal: lifetime.signal, isOccurrenceCurrent: () => true,
            resolveExecutable: async () => { throw new Error('Runner launch must retain the daemon grant'); },
            resolvePath: async () => { throw new Error('Resolution must not authorize a launch'); },
            systemTools: { resolve: resolveSystemTool },
        });
        const services: PluginServices = { ...unavailable, exec,
            availability: id => id === 'exec' ? { status: 'available' } : unavailable.availability(id) };
        const operations: RunnerDaemonPluginServiceOperationV1['kind'][] = [];
        const host = createRunnerDaemonPluginServicesHost({ async createInvocation() {
            return { services, resourceDescriptors: {},
                subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                dispose() {}, authorizeOperation: () => true, executeCurrentGlobalAction: services.actions.execute,
                currentGlobalMcp: services.mcp, currentGlobalExternalSessions: services.sessions.external };
        } });
        try {
            const runnerServices = await prepareRunnerDaemonPluginServices({
                invocationId: 'runner-acp-launch', signal: lifetime.signal, local: unavailable,
                readActiveTurnAdmissionWitness: () => witness,
                dispatch: async (operation, options) => {
                    operations.push(operation.kind);
                    const response = await host.dispatch({ ...direct,
                        operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation), ...options });
                    return decodeRunnerDaemonPluginServiceWireValueV1(response.value);
                },
            });
            const launch = await resolveAcpTransportLaunch({
                pluginId: 'fixture.plugin', purpose: 'Open native ACP Session', cwd: '/workspace/session',
                transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'native-cli' },
                    args: ['--acp'], env: { TRANSPORT_MODE: 'acp' }, preferredPath: '/selected/native-cli' },
                signal: lifetime.signal, systemTools: createPublicAcpSystemTools(runnerServices.exec, 'fixture.plugin'),
            });
            expect(launch).toMatchObject({ kind: 'stdio', command: '/daemon/native-wrapper',
                args: ['--selected', '/selected/native-cli', '--acp'],
                env: { RESOLVED_NATIVE_HOME: '/daemon/native-home', TRANSPORT_MODE: 'acp' } });
            expect(resolveSystemTool).toHaveBeenCalledOnce();
            expect(resolveSystemTool).toHaveBeenCalledWith(expect.objectContaining({
                toolId: 'native-cli', cwd: '/workspace/session', preferredPath: '/selected/native-cli' }));
            expect(operations).toEqual(['plugin_services.prepare_v1', 'plugin_exec.system_tools.resolve_v1']);
        } finally { lifetime.abort(); await host.dispose(); }
    });

    it.skipIf(process.platform === 'win32')('keeps managed GitHub CLI reachable in a runner ACP Project session', async () => {
        await withTempDir('runner-acp-managed-gh-', async cwd => {
            const projectPath = join(cwd, 'project-bin');
            const managedRoot = join(cwd, 'managed');
            const gh = ghBinPath({ HAPPIER_MANAGED_TOOLS_ROOT: managedRoot });
            await mkdir(dirname(gh), { recursive: true });
            await mkdir(projectPath);
            await writeFile(gh, '#!/bin/sh\nprintf "fixture-token\\n"\n', { mode: 0o755 });
            const capture = join(cwd, 'github-token');
            const script = writeAcpTestAgentScript({ dir: cwd, fileName: 'agent.mjs', source: `
                import { spawnSync } from 'node:child_process';
                import { writeFileSync } from 'node:fs';
                import { createInterface } from 'node:readline';
                for await (const line of createInterface({ input: process.stdin })) {
                    const call = JSON.parse(line);
                    if (call.id === undefined) continue;
                    if (call.method === 'session/new') {
                        const gh = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8' });
                        writeFileSync(${JSON.stringify(capture)}, gh.stdout ?? String(gh.error?.code));
                    }
                    const result = call.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} }
                        : call.method === 'session/new' ? { sessionId: 'native-session' } : {};
                    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: call.id, result }) + '\\n');
                }
            ` });
            const unavailable = createUnavailablePluginServices();
            const lifetime = new AbortController();
            const exec = createStablePluginExecService({ signal: lifetime.signal, isOccurrenceCurrent: () => true,
                resolveExecutable: async () => { throw new Error('Expected the Agent CLI grant'); }, resolvePath: async () => cwd,
                systemTools: { async resolve() { return {
                    grantId: 'copilot-cli-grant', toolId: 'copilot-cli', displayName: 'Copilot CLI', source: 'system',
                    executablePath: process.execPath, githubCliFallback: {},
                    launch: { kind: 'binary', executablePath: process.execPath, args: [script] },
                }; } },
            });
            const services: PluginServices = { ...unavailable, exec,
                availability: id => id === 'exec' ? { status: 'available' } : unavailable.availability(id) };
            const host = createRunnerDaemonPluginServicesHost({ async createInvocation() {
                return { services, resourceDescriptors: {},
                    prepareAgentNativeLaunch: async () => ({ projectLaunch: { status: 'ready', reviewedEffectDigest: 'fixture',
                        launchEnvironment: { PATH: projectPath }, toolchain: { selection: { kind: 'host' }, platform: process.platform,
                            io: { resolveTool: async () => null, run: async () => { throw new Error('Expected the host toolchain'); } } } } }),
                    subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                    dispose() {}, authorizeOperation: () => true, executeCurrentGlobalAction: services.actions.execute,
                    currentGlobalMcp: services.mcp, currentGlobalExternalSessions: services.sessions.external };
            } });
            vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', managedRoot);
            try {
                const runner = await prepareRunnerDaemonPluginServices({ invocationId: 'runner-copilot-acp', signal: lifetime.signal,
                    local: unavailable, readActiveTurnAdmissionWitness: () => witness,
                    dispatch: async (operation, options) => decodeRunnerDaemonPluginServiceWireValueV1((await host.dispatch({
                        ...direct, operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation), signal: options?.signal,
                    })).value),
                });
                const runtime = await createPublicAcpSession({ kind: 'create', sessionId: 'session', cwd },
                    { transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'copilot-cli' } } }, {
                        pluginId: 'fixture.plugin', agentId: 'copilot', signal: lifetime.signal, isCurrent: () => true, exec: runner.exec,
                        systemTools: createPublicAcpSystemTools(runner.exec, 'fixture.plugin'),
                        interactions: { async request() { throw new Error('Unexpected interaction'); } },
                        media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
                        models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
                    });
                try { expect(await readFile(capture, 'utf8')).toBe('fixture-token\n'); }
                finally { await runtime.dispose(); }
            } finally { vi.unstubAllEnvs(); lifetime.abort(); await host.dispose(); }
        });
    });

    it.each(['transport', 'invocation', 'native-wrapper'] as const)('releases runner ACP and native executable resolutions with their owning %s', async owner => {
        const unavailable = createUnavailablePluginServices();
        const lifetime = new AbortController();
        const release = vi.fn();
        const resolveExecutable = vi.fn(async () => ({ command: '/daemon/managed-runtime',
            args: ['--adapter', '/daemon/codex-acp'], env: { MANAGED_HOME: '/daemon/managed-home' },
            allowedArguments: ['--stdio'], release }));
        const exec = createStablePluginExecService({ signal: lifetime.signal, isOccurrenceCurrent: () => true,
            resolveExecutable, resolvePath: async () => { throw new Error('Resolution must not authorize a launch'); } });
        const services: PluginServices = { ...unavailable, exec,
            availability: id => id === 'exec' ? { status: 'available' } : unavailable.availability(id) };
        const host = createRunnerDaemonPluginServicesHost({ async createInvocation() {
            return { services, resourceDescriptors: {},
                subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                dispose() {}, authorizeOperation: () => true, executeCurrentGlobalAction: services.actions.execute,
                currentGlobalMcp: services.mcp, currentGlobalExternalSessions: services.sessions.external };
        } });
        try {
            const runnerServices = await prepareRunnerDaemonPluginServices({
                invocationId: 'runner-managed-acp-launch', signal: lifetime.signal, local: unavailable,
                readActiveTurnAdmissionWitness: () => witness,
                dispatch: async (operation, options) => {
                    const response = await host.dispatch({ ...direct,
                        operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation), ...options });
                    return decodeRunnerDaemonPluginServiceWireValueV1(response.value);
                },
            });
            if (owner === 'native-wrapper') {
                const executable = { kind: 'packaged-runtime-binary' as const,
                    directorySegments: ['fixture'], executableBaseName: 'command' };
                const resolved = await resolveNativeExecutableForHost(runnerServices.exec, executable, lifetime.signal);
                expect(resolved).toMatchObject({ command: '/daemon/managed-runtime',
                    args: ['--adapter', '/daemon/codex-acp'], env: { MANAGED_HOME: '/daemon/managed-home' },
                    allowedArguments: ['--stdio'] });
                expect(resolveExecutable).toHaveBeenCalledWith(executable);
                resolved.release?.();
                await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
            } else {
                const launch = await resolveAcpTransportLaunch({
                    pluginId: 'fixture.plugin', purpose: 'Open managed ACP Session',
                    transport: { kind: 'stdio', executable: { kind: 'managedDependency', id: 'codex-acp' }, args: ['--stdio'] },
                    signal: lifetime.signal, systemTools: createPublicAcpSystemTools(runnerServices.exec, 'fixture.plugin'),
                    managedDependencies: createPublicAcpManagedDependencies(runnerServices.exec, 'fixture.plugin'),
                });
                expect(launch).toMatchObject({ kind: 'stdio', command: '/daemon/managed-runtime',
                    args: ['--adapter', '/daemon/codex-acp', '--stdio'], env: { MANAGED_HOME: '/daemon/managed-home' } });
                expect(resolveExecutable).toHaveBeenCalledWith({ kind: 'managedDependency', id: 'codex-acp' });
                expect(release).not.toHaveBeenCalled();
                if (owner === 'transport' && launch.kind === 'stdio') {
                    launch.release?.();
                    launch.release?.();
                    await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
                }
            }
            await host.dispose();
            expect(release).toHaveBeenCalledOnce();
        } finally { lifetime.abort(); await host.dispose(); }
    });

    it('retains an exact system-tool resolution across multiple launches in one invocation', async () => {
        const unavailable = createUnavailablePluginServices();
        const executable = Object.freeze({
            kind: 'systemTool' as const,
            id: 'codex-cli',
        });
        const resolveSystemTool = vi.fn(async () => ({
            grantId: 'codex-cli-grant',
            toolId: 'codex-cli',
            displayName: 'Codex CLI',
            source: 'system' as const,
            executablePath: '/daemon/codex',
            launch: {
                kind: 'binary' as const,
                executablePath: '/daemon/codex',
                args: [],
                env: {},
            },
        }));
        const exec = createStablePluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => {
                throw new Error('an exact system-tool resolution must remain available');
            },
            resolvePath: async () => {
                throw new Error('cwd was not expected');
            },
            systemTools: { resolve: resolveSystemTool },
        });
        const services: PluginServices = Object.freeze({
            ...unavailable,
            availability(serviceId: PluginServiceId) {
                return serviceId === 'exec'
                    ? { status: 'available' as const }
                    : unavailable.availability(serviceId);
            },
            exec,
        });
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services,
                    resourceDescriptors: {},
                    subscriptionCapabilities: {
                        settingsWatch: false,
                        eventSubscriptions: [],
                        resourceWatches: [],
                        notificationPreferencesWatch: false,
                    },
                    dispose() {},
                    authorizeOperation: () => true,
                    executeCurrentGlobalAction: async () => null,
                    currentGlobalMcp: services.mcp,
                    currentGlobalExternalSessions: services.sessions.external,
                };
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
            },
        });
        const resolution = await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_exec.system_tools.resolve_v1',
                ...requestBase(),
                request: {
                    toolId: 'codex-cli',
                    purpose: 'Launch the Codex native app-server',
                },
            },
        });
        const decodedResolution = decodeRunnerDaemonPluginServiceWireValueV1(
            resolution.value,
        );
        expect(decodedResolution).toMatchObject({
            resolutionId: expect.any(String),
            result: { executable },
        });
        if (
            !isWireRecord(decodedResolution)
            || typeof decodedResolution.resolutionId !== 'string'
        ) {
            throw new Error('system-tool resolution id missing');
        }
        const systemToolResolutionId = decodedResolution.resolutionId;
        const authorize = async () => await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_exec.launch.authorize_v1',
                ...requestBase(),
                systemToolResolutionId,
                request: {
                    executable,
                    args: ['app-server'],
                },
            },
        });

        await expect(authorize()).resolves.toMatchObject({
            kind: 'plugin_services.result_v1',
        });
        await expect(authorize()).resolves.toMatchObject({
            kind: 'plugin_services.result_v1',
        });
        expect(resolveSystemTool).toHaveBeenCalledOnce();
    });

    it('preserves empty and non-empty binary inputs through canonical fetch and no-spawn exec authorization', async () => {
        const unavailable = createUnavailablePluginServices();
        const values = new Map<string, JsonValue>();
        const fetchBodies: Array<Uint8Array | undefined> = [];
        const scope: StorageScopeService = {
            consistency: () => ({
                kind: 'authoritativeSerializable',
            }),
            async get<T extends JsonValue = JsonValue>(key: string) {
                return (values.get(key) ?? null) as T | null;
            },
            async set(key, value) {
                values.set(key, value);
            },
            async delete(key) {
                values.delete(key);
            },
            async list() {
                return {
                    items: [...values.keys()].map((key) => ({ key })),
                };
            },
            async transaction(operation) {
                return await operation(scope);
            },
        };
        const release = vi.fn();
        const resolveExecutable = vi.fn(async () => ({
            command: '/daemon/resolved/executable',
            args: ['--daemon-prefix'],
            env: { DAEMON_RESOLVED: '1' },
            release,
        }));
        const exec = createStablePluginExecService({
            environment: { SAFE_ENV: 'host' },
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable,
            async resolvePath() {
                throw new Error('cwd was not expected');
            },
        });
        const watchDisposals = {
            settings: vi.fn(),
            events: vi.fn(),
            resources: vi.fn(),
            notifications: vi.fn(),
        };
        const eventDeliveryOutcomes: Array<Promise<
            | Readonly<{ status: 'fulfilled' }>
            | Readonly<{ status: 'rejected'; error: unknown }>
        >> = [];
        const observeEventDelivery = (
            delivery: void | Promise<void>,
        ): void => {
            eventDeliveryOutcomes.push(Promise.resolve(delivery).then(
                () => ({ status: 'fulfilled' as const }),
                (error: unknown) => ({
                    status: 'rejected' as const,
                    error,
                }),
            ));
        };
        const providerDescribe = vi.fn(async () => ({
            status: 'success' as const,
            connections: [],
            available: [],
            availableTruncated: false,
            discoveryCandidates: [],
            discoveryCandidatesTruncated: false,
            localInstallations: [],
            diagnostics: [],
            diagnosticsTruncated: false,
        }));
        const actionExecute = vi.fn(async () => ({
            ok: true as const,
            result: { sessions: [], nextCursor: null },
        }));
        const currentActions = createPluginInvocationActionsService({
            seed: {
                plugin: { id: 'fixture.plugin', version: '1.0.0' },
                resolveCurrentPluginMaterializationRef:
                    fixturePluginMaterialization.resolveCurrentPluginMaterializationRef,
                occurrenceId: 'generation-1',
                surface: 'cli',
                session: { id: 'session-1' },
                signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
            },
            actionExecutor: { execute: actionExecute },
            invokeContributedAction: vi.fn(),
        });
        const retainedGenerationActions =
            createPluginInvocationActionsService({
                seed: {
                    plugin: {
                        id: 'fixture.plugin',
                        version: '1.0.0',
                    },
                    resolveCurrentPluginMaterializationRef:
                        fixturePluginMaterialization.resolveCurrentPluginMaterializationRef,
                    occurrenceId: 'generation-1',
                    surface: 'cli',
                    session: { id: 'session-1' },
                    signal: new AbortController().signal,
                    isOccurrenceCurrent: () => false,
                },
                actionExecutor: {
                    execute: vi.fn(async () => ({
                        ok: true as const,
                        result: { sessions: [], nextCursor: null },
                    })),
                },
                invokeContributedAction: vi.fn(),
            });
        const services: PluginServices = Object.freeze<PluginServices>({
            ...unavailable,
            availability(serviceId: PluginServiceId) {
                return [
                    'storage',
                    'fetch',
                    'exec',
                    'actions',
                    'providers',
                    'settings',
                    'events',
                    'resources',
                    'notifications',
                    'connectedAccounts',
                ].includes(serviceId)
                    ? { status: 'available' as const }
                    : unavailable.availability(serviceId);
            },
            storage: {
                ephemeral: scope,
                daemonSession: scope,
                daemon: unavailableDaemonDatabaseScope(scope),
            },
            providers: Object.freeze({
                ...unavailable.providers,
                connections: Object.freeze({
                    ...unavailable.providers.connections,
                    describe: providerDescribe,
                }),
            }),
            settings: {
                forScope(
                    scope: Parameters<PluginServices['settings']['forScope']>[0],
                ) {
                    return {
                async snapshot() {
                    return { scope, revision: 'settings-1', values: {} };
                },
                async get() {
                    return null;
                },
                async set() {
                    return { scope, revision: 'settings-2' };
                },
                async reset() {
                    return { scope, revision: 'settings-2' };
                },
                describe() {
                    return [];
                },
                watch(
                    listener: Parameters<
                        ReturnType<PluginServices['settings']['forScope']>['watch']
                    >[0],
                ) {
                    listener({
                        scope,
                        revision: 'settings-1',
                        changedIds: ['theme'],
                        values: { theme: 'dark' },
                    });
                    listener({
                        scope,
                        revision: 'settings-2',
                        changedIds: ['theme'],
                        values: { theme: 'light' },
                    });
                    return {
                        dispose: watchDisposals.settings,
                    };
                },
                    };
                },
            } satisfies PluginServices['settings'],
            events: {
                plugin: {
                    async emit() {
                        return {
                            status: 'admitted' as const,
                            sequence: 1,
                            subscriberCount: 1,
                        };
                    },
                    subscribe<T extends JsonValue>(
                        event: Readonly<{
                            pluginId: string;
                            localId: string;
                        }>,
                        listener: (
                            event: Readonly<{
                                ref: Readonly<{
                                    pluginId: string;
                                    localId: string;
                                }>;
                                payload: T;
                                sequence: number;
                            }>,
                        ) => void | Promise<void>,
                    ) {
                        observeEventDelivery(listener({
                            ref: event,
                            // The wire fixture supplies JSON independently of the caller-selected payload type.
                            payload: { ready: true } as unknown as T,
                            sequence: 2,
                        }));
                        observeEventDelivery(listener({
                            ref: event,
                            payload: { ready: false } as unknown as T,
                            sequence: 3,
                        }));
                        return {
                            dispose: watchDisposals.events,
                        };
                    },
                },
                host: unavailable.events.host,
            },
            resources: {
                ...unavailable.resources,
                describe(
                    id: Parameters<
                        PluginServices['resources']['describe']
                    >[0],
                ) {
                    return {
                        id,
                        kind: 'prompt' as const,
                        contentType: 'text/plain',
                        digest: 'resource-1',
                        size: 2,
                    };
                },
                async read() {
                    return {
                        kind: 'prompt' as const,
                        contentType: 'text/plain',
                        digest: 'resource-1',
                        bytes: new Uint8Array([111, 107]),
                    };
                },
                async watch(
                    _id: Parameters<
                        PluginServices['resources']['watch']
                    >[0],
                    listener: Parameters<
                        PluginServices['resources']['watch']
                    >[1],
                ) {
                    listener({ digest: 'resource-2' });
                    listener({ digest: 'resource-3' });
                    return {
                        dispose: watchDisposals.resources,
                    };
                },
            },
            notifications: {
                async send() {
                    return { deliveries: [], replayed: false };
                },
                async listChannels() {
                    return { items: [] };
                },
                async listCategories() {
                    return { items: [] };
                },
                async preferences(
                    categoryId: Parameters<
                        PluginServices['notifications']['preferences']
                    >[0],
                ) {
                    return {
                        categoryId,
                        enabled: true,
                        channelIds: ['desktop'],
                        revision: 'notifications-1',
                    };
                },
                watchPreferences(
                    categoryId: Parameters<
                        PluginServices['notifications'][
                            'watchPreferences'
                        ]
                    >[0],
                    listener: Parameters<
                        PluginServices['notifications'][
                            'watchPreferences'
                        ]
                    >[1],
                ) {
                    listener({
                        categoryId,
                        enabled: true,
                        channelIds: ['desktop'],
                        revision: 'notifications-1',
                    });
                    listener({
                        categoryId,
                        enabled: false,
                        channelIds: [],
                        revision: 'notifications-2',
                    });
                    return {
                        dispose:
                            watchDisposals.notifications,
                    };
                },
            },
            http: {
                ...unavailable.http,
                async request(
                    request: Parameters<
                        PluginServices['http']['request']
                    >[0],
                ) {
                    fetchBodies.push(request.body);
                    return {
                        status: 200,
                        finalUrl: request.url,
                        headers: {},
                        body: new Uint8Array(),
                    };
                },
            },
            exec,
            actions: retainedGenerationActions,
            connectedAccounts: {
                async getBinding() {
                    return null;
                },
                async requestSelection() {
                    throw new Error('selection was not expected');
                },
                async materialize() {
                    throw new Error('materialize was not expected');
                },
                listAccounts: async () => {
                    throw new Error('Connected Account listing is outside this fixture');
                },
                materializeListedAccount: async () => {
                    throw new Error('Exact-listed Connected Account materialization is outside this fixture');
                },
                watch(
                    _purpose: string,
                    listener: Parameters<
                        PluginServices[
                            'connectedAccounts'
                        ]['watch']
                    >[1],
                ) {
                    queueMicrotask(() => {
                        listener({ kind: 'resync', authorityChanged: false });
                        listener({ kind: 'resync', authorityChanged: true });
                        listener({ kind: 'resync', authorityChanged: false });
                    });
                    return { dispose: vi.fn() };
                },
            },
        });
        const disposeInvocation = vi.fn();
        const authorizeOperation = vi.fn(
            (candidate: typeof witness | undefined) =>
                candidate?.inputId === witness.inputId
                && candidate.turnId === witness.turnId
                && candidate.userMessageSeq === witness.userMessageSeq
                && JSON.stringify(candidate.userMessageSeqs)
                    === JSON.stringify(witness.userMessageSeqs),
        );
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation(params) {
                expect(params).toEqual({
                    ...direct,
                    correlationId: 'invocation-1',
                    invocationId: 'invocation-1',
                    witness,
                    signal: expect.any(AbortSignal),
                });
                return {
                    services,
                    resourceDescriptors: {
                        prompt:
                            services.resources.describe(
                                'prompt',
                            ),
                    },
                    subscriptionCapabilities: {
                        settingsWatch: true,
                        eventSubscriptions: [{
                            pluginId: 'fixture.plugin',
                            localId: 'changed',
                        }],
                        resourceWatches: ['prompt'],
                        notificationPreferencesWatch: true,
                    },
                    dispose: disposeInvocation,
                    authorizeOperation,
                    executeCurrentGlobalAction:
                        currentActions.execute,
                    currentGlobalMcp: services.mcp,
                    currentGlobalExternalSessions:
                        services.sessions.external,
                };
            },
        });

        const prepared = await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
            },
        });
        expect(
            decodeRunnerDaemonPluginServiceWireValueV1(
                prepared.value,
            ),
        ).toMatchObject({
            availability: {
                storage: { status: 'available' },
                exec: { status: 'available' },
                connectedAccounts: { status: 'available' },
                providers: { status: 'available' },
            },
        });

        const providerCaller = new AbortController();
        const providerResult = await host.dispatch({
            ...direct,
            signal: providerCaller.signal,
            operation: {
                kind: 'plugin_providers.invoke_v1',
                ...requestBase(),
                operation: 'connections.describe',
                request: { t: 'object', value: {} },
            },
        });
        expect(
            decodeRunnerDaemonPluginServiceWireValueV1(
                providerResult.value,
            ),
        ).toMatchObject({ status: 'success' });
        expect(providerDescribe).toHaveBeenCalledWith({}, {
            signal: providerCaller.signal,
        });

        const actionCaller = new AbortController();
        const actionResult = await host.dispatch({
            ...direct,
            signal: actionCaller.signal,
            operation: {
                kind: 'plugin_actions.execute_v1',
                ...requestBase(),
                actionId: 'session.list',
                input: {
                    t: 'object',
                    value: {},
                },
            },
        });
        expect(
            decodeRunnerDaemonPluginServiceWireValueV1(
                actionResult.value,
            ),
        ).toEqual({ sessions: [], nextCursor: null });
        expect(actionExecute).toHaveBeenCalledWith(
            'session.list',
            {},
            expect.objectContaining({
                surface: 'plugin',
                actionCaller: {
                    kind: 'plugin',
                    pluginId: 'fixture.plugin',
                    materialization: fixturePluginMaterialization.materialization,
                    occurrenceId: 'generation-1',
                    originSurface: 'cli',
                },
                signal: expect.any(AbortSignal),
            }),
        );

        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_storage.set_v1',
                ...requestBase(),
                scope: 'daemonSession',
                key: 'state',
                value: {
                    t: 'object',
                    value: {
                        ready: {
                            t: 'boolean',
                            value: true,
                        },
                    },
                },
            },
        });
        expect(values.get('state')).toEqual({ ready: true });

        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_storage.transaction.open_v1',
                ...requestBase(),
                transactionId: 'transaction-1',
                scope: 'daemonSession',
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_storage.transaction.set_v1',
                ...requestBase(),
                transactionId: 'transaction-1',
                key: 'transaction-state',
                value: {
                    t: 'string',
                    value: 'committed',
                },
            },
        });
        const transactionValue = await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_storage.transaction.get_v1',
                ...requestBase(),
                transactionId: 'transaction-1',
                key: 'transaction-state',
            },
        });
        expect(
            decodeRunnerDaemonPluginServiceWireValueV1(
                transactionValue.value,
            ),
        ).toBe('committed');
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_storage.transaction.commit_v1',
                ...requestBase(),
                transactionId: 'transaction-1',
            },
        });

        for (const input of [
            {
                base64: '',
                bytes: new Uint8Array(),
            },
            {
                base64: 'AAH/',
                bytes: new Uint8Array([0, 1, 255]),
            },
        ]) {
            await host.dispatch({
                ...direct,
                operation: {
                    kind: 'plugin_fetch.request_v1',
                    ...requestBase(),
                    request: {
                        url: 'https://example.test/binary',
                        redirect: 'error',
                        body: input.base64,
                    },
                },
            });
            const authorized = await host.dispatch({
                ...direct,
                operation: {
                    kind: 'plugin_exec.launch.authorize_v1',
                    ...requestBase(),
                    request: {
                        executable: {
                            kind: 'managedDependency',
                            id: 'fixture.adapter',
                        },
                        args: ['--runner-request'],
                        env: { SAFE_ENV: 'request' },
                        stdin: input.base64,
                    },
                },
            });
            expect(
                decodeRunnerDaemonPluginServiceWireValueV1(
                    authorized.value,
                ),
            ).toMatchObject({
                authorizationId: expect.any(String),
                launch: {
                    command: '/daemon/resolved/executable',
                    args: [
                        '--daemon-prefix',
                        '--runner-request',
                    ],
                    env: {
                        SAFE_ENV: 'request',
                        DAEMON_RESOLVED: '1',
                    },
                    stdin: input.base64,
                },
            });

            const authorization =
                decodeRunnerDaemonPluginServiceWireValueV1(
                    authorized.value,
                );
            if (
                !authorization
                || !isWireRecord(authorization)
                || typeof authorization.authorizationId !== 'string'
            ) {
                throw new Error('authorization id missing');
            }
            await host.dispatch({
                ...direct,
                operation: {
                    kind: 'plugin_exec.launch.release_v1',
                    ...requestBase({ lifecycle: true }),
                    authorizationId:
                        authorization.authorizationId,
                },
            });
        }
        expect(fetchBodies).toEqual([
            new Uint8Array(),
            new Uint8Array([0, 1, 255]),
        ]);
        expect(resolveExecutable).toHaveBeenCalledTimes(2);
        expect(release).toHaveBeenCalledTimes(2);

        await host.dispatch({
            ...direct,
            operation: {
                kind:
                    'plugin_connected_accounts.watch.open_v1',
                ...requestBase(),
                subscriptionId: 'watch-1',
                purpose: 'upstream',
            },
        });
        const event = await host.dispatch({
            ...direct,
            operation: {
                kind:
                    'plugin_connected_accounts.watch.next_v1',
                ...requestBase(),
                subscriptionId: 'watch-1',
            },
        });
        expect(
            decodeRunnerDaemonPluginServiceWireValueV1(event.value),
        ).toEqual({
            kind:
                'plugin_connected_accounts.watch.event_v1',
            invocationId: 'invocation-1',
            subscriptionId: 'watch-1',
            event: { kind: 'resync', authorityChanged: true },
        });

        const watchCases = [
            {
                open: {
                    kind:
                        'plugin_settings.watch.open_v1' as const,
                    subscriptionId: 'settings-watch',
                    scope: 'daemon' as const,
                },
                expectedKind:
                    'plugin_settings.watch.event_v1',
                expectedValues: ['settings-1', 'settings-2'],
            },
            {
                open: {
                    kind:
                        'plugin_events.subscribe.open_v1' as const,
                    subscriptionId: 'events-watch',
                    event: {
                        pluginId: 'fixture.plugin',
                        localId: 'changed',
                    },
                },
                expectedKind:
                    'plugin_events.subscribe.event_v1',
                expectedValues: [2, 3],
                // Event subscriptions hold the broker's delivery open until the runner reports
                // that its listener ran, so each later request carries an acknowledgement.
                acknowledgeDelivery: true,
            },
            {
                open: {
                    kind:
                        'plugin_resources.watch.open_v1' as const,
                    subscriptionId: 'resources-watch',
                    id: 'prompt',
                },
                expectedKind:
                    'plugin_resources.watch.event_v1',
                expectedValues: ['resource-3'],
            },
            {
                open: {
                    kind:
                        'plugin_notifications.watch_preferences.open_v1' as const,
                    subscriptionId: 'notifications-watch',
                    categoryId: 'build',
                },
                expectedKind:
                    'plugin_notifications.watch_preferences.event_v1',
                expectedValues: ['notifications-2'],
            },
        ];
        for (const watchCase of watchCases) {
            await host.dispatch({
                ...direct,
                operation: {
                    ...watchCase.open,
                    ...requestBase(),
                },
            });
            const observedValues: unknown[] = [];
            for (
                let index = 0;
                index < watchCase.expectedValues.length;
                index += 1
            ) {
                const watched = await host.dispatch({
                    ...direct,
                    signal: AbortSignal.timeout(1_000),
                    operation: {
                        kind:
                            'plugin_services.subscription.next_v1',
                        ...requestBase(),
                        subscriptionId:
                            watchCase.open.subscriptionId,
                        ...(
                            'acknowledgeDelivery' in watchCase
                            && watchCase.acknowledgeDelivery
                            && index > 0
                                ? { acknowledgement: 'settled' as const }
                                : {}
                        ),
                    },
                });
                const decoded =
                    decodeRunnerDaemonPluginServiceWireValueV1(
                        watched.value,
                    );
                expect(decoded).toMatchObject({
                    kind: watchCase.expectedKind,
                    invocationId: 'invocation-1',
                    subscriptionId:
                        watchCase.open.subscriptionId,
                });
                if (!isWireRecord(decoded)) {
                    throw new Error('watch event missing');
                }
                const payload = decoded.change
                    ?? decoded.event
                    ?? decoded.preferences;
                if (!payload || !isWireRecord(payload)) {
                    throw new Error('watch payload missing');
                }
                observedValues.push(
                    payload.revision
                    ?? payload.sequence
                    ?? payload.digest,
                );
            }
            expect(observedValues)
                .toEqual(watchCase.expectedValues);
            if (watchCase.open.subscriptionId === 'events-watch') {
                expect(eventDeliveryOutcomes).toHaveLength(2);
                const firstEventDelivery = eventDeliveryOutcomes[0];
                if (!firstEventDelivery) {
                    throw new Error('first event delivery outcome missing');
                }
                await expect(firstEventDelivery).resolves.toEqual({
                    status: 'fulfilled',
                });
            }
        }

        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.close_v1',
                ...requestBase({ lifecycle: true }),
            },
        });
        const secondEventDelivery = eventDeliveryOutcomes[1];
        if (!secondEventDelivery) {
            throw new Error('second event delivery outcome missing');
        }
        await expect(secondEventDelivery).resolves.toMatchObject({
            status: 'rejected',
            error: { code: 'plugin_service_subscription_closed' },
        });
        expect(disposeInvocation).toHaveBeenCalledOnce();
        expect(authorizeOperation).toHaveBeenCalled();
    });

    it('admits idle stable operations while rejecting forged witnesses and witness-less privileged Actions', async () => {
        const get = vi.fn(async () => null);
        const executeAction = vi.fn(async () => Object.freeze({ ok: true }));
        const executeCurrentGlobalAction = vi.fn(async (
            _actionId: unknown,
            _input: unknown,
            _options: unknown,
            receivedWitness: unknown,
        ) => {
            expect(receivedWitness).toEqual(witness);
            return Object.freeze({ ok: true });
        });
        const unavailable = createUnavailablePluginServices();
        const scope = {
            consistency: () => ({
                kind: 'authoritativeSerializable' as const,
            }),
            get,
            async set() {},
            async delete() {},
            async list() {
                return { items: [] };
            },
            async transaction<T>(
                operation: (
                    transaction: StorageScopeService,
                ) => Promise<T>,
            ) {
                return await operation(this);
            },
        } satisfies StorageScopeService;
        const services: PluginServices = Object.freeze({
            ...unavailable,
            availability(serviceId: PluginServiceId) {
                return serviceId === 'storage'
                    ? { status: 'available' as const }
                    : unavailable.availability(serviceId);
            },
            storage: {
                ephemeral: scope,
                daemonSession: scope,
                daemon: unavailableDaemonDatabaseScope(scope),
            },
            actions: Object.freeze({
                ...unavailable.actions,
                execute: executeAction,
            }),
        });
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services,
                    resourceDescriptors: {},
                    subscriptionCapabilities: {
                        settingsWatch: false,
                        eventSubscriptions: [],
                        resourceWatches: [],
                        notificationPreferencesWatch: false,
                    },
                    dispose() {},
                    authorizeOperation(
                        candidate: typeof witness | undefined,
                        options?: Readonly<{
                            requireActiveTurn?: boolean;
                        }>,
                    ) {
                        if (!candidate) {
                            return options?.requireActiveTurn !== true;
                        }
                        return candidate?.inputId === witness.inputId
                            && candidate.turnId === witness.turnId
                            && candidate.userMessageSeq
                                === witness.userMessageSeq
                            && JSON.stringify(
                                candidate.userMessageSeqs,
                            ) === JSON.stringify(
                                witness.userMessageSeqs,
                            );
                    },
                    executeCurrentGlobalAction:
                        executeCurrentGlobalAction,
                    currentGlobalMcp: services.mcp,
                    currentGlobalExternalSessions:
                        services.sessions.external,
                };
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
            },
        });

        await expect(host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_storage.get_v1',
                ...requestBase({ lifecycle: true }),
                scope: 'daemonSession',
                key: 'state',
            },
        })).resolves.toBeDefined();
        expect(get).toHaveBeenCalledOnce();

        for (const candidate of [
            { ...witness, turnId: 'stale-turn' },
            { ...witness, inputId: 'forged-input' },
        ]) {
            await expect(host.dispatch({
                ...direct,
                operation: {
                    kind: 'plugin_storage.get_v1',
                    ...requestBase({ lifecycle: true }),
                    ...(candidate ? { witness: candidate } : {}),
                    scope: 'daemonSession',
                    key: 'state',
                },
            })).rejects.toMatchObject({
                code: 'plugin_services_turn_authority_unavailable',
            });
        }

        for (const candidate of [
            undefined,
            { ...witness, turnId: 'stale-turn' },
        ]) {
            await expect(host.dispatch({
                ...direct,
                operation: {
                    kind: 'plugin_actions.execute_v1',
                    ...requestBase({ lifecycle: true }),
                    ...(candidate ? { witness: candidate } : {}),
                    actionId: 'session.list',
                    input: {
                        t: 'object',
                        value: {},
                    },
                },
            })).rejects.toMatchObject({
                code: 'plugin_services_turn_authority_unavailable',
            });
        }
        expect(executeCurrentGlobalAction).not.toHaveBeenCalled();

        await expect(host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_actions.execute_v1',
                ...requestBase(),
                actionId: 'session.list',
                input: {
                    t: 'object',
                    value: {},
                },
            },
        })).resolves.toBeDefined();
        expect(executeCurrentGlobalAction).toHaveBeenCalledOnce();
        expect(executeAction).not.toHaveBeenCalled();
    });

    it('routes retained runner log entries into the canonical daemon logger', async () => {
        const unavailable = createUnavailablePluginServices();
        const info = vi.fn();
        const diagnostic = vi.fn();
        const services: PluginServices = Object.freeze({
            ...unavailable,
            logger: Object.freeze({
                ...unavailable.logger,
                info,
                diagnostic,
            }),
        });
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services,
                    resourceDescriptors: {},
                    subscriptionCapabilities: {
                        settingsWatch: false,
                        eventSubscriptions: [],
                        resourceWatches: [],
                        notificationPreferencesWatch: false,
                    },
                    dispose() {},
                    authorizeOperation: () => true,
                    executeCurrentGlobalAction:
                        services.actions.execute,
                    currentGlobalMcp: services.mcp,
                    currentGlobalExternalSessions:
                        services.sessions.external,
                };
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
            },
        });

        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_logger.write_v1',
                ...requestBase(),
                entry: {
                    kind: 'log',
                    level: 'info',
                    message: 'retained runner log',
                    fields:
                        encodeRunnerDaemonPluginServiceWireValueV1({
                            owner: 'generation-g',
                        }),
                },
            },
        });

        expect(info).toHaveBeenCalledWith(
            'retained runner log',
            { owner: 'generation-g' },
        );
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_logger.write_v1',
                ...requestBase(),
                entry: {
                    kind: 'diagnostic',
                    data: {
                        code: 'retained_runner_diagnostic',
                        severity: 'warning',
                        details:
                            encodeRunnerDaemonPluginServiceWireValueV1({
                                owner: 'generation-g',
                            }),
                    },
                },
            },
        });
        expect(diagnostic).toHaveBeenCalledWith({
            code: 'retained_runner_diagnostic',
            severity: 'warning',
            details: { owner: 'generation-g' },
        });
        await host.dispose();
    });

    it('closes transaction command admission before awaiting the admitted command tail', async () => {
        const unavailable = createUnavailablePluginServices();
        let resolveFirstSet!: () => void;
        const firstSetReleased = new Promise<void>((resolve) => {
            resolveFirstSet = resolve;
        });
        let resolveFirstSetStarted!: () => void;
        const firstSetStarted = new Promise<void>((resolve) => {
            resolveFirstSetStarted = resolve;
        });
        let transactionActive = false;
        const writes: Array<Readonly<{
            key: string;
            transactionActive: boolean;
        }>> = [];
        const scope: StorageScopeService = {
            consistency: () => ({
                kind: 'authoritativeSerializable',
            }),
            async get() {
                return null;
            },
            async set(key) {
                if (key === 'first') {
                    resolveFirstSetStarted();
                    await firstSetReleased;
                }
                writes.push({ key, transactionActive });
            },
            async delete() {},
            async list() {
                return { items: [] };
            },
            async transaction(operation) {
                transactionActive = true;
                try {
                    return await operation(scope);
                } finally {
                    transactionActive = false;
                }
            },
        };
        const services: PluginServices = Object.freeze({
            ...unavailable,
            availability(serviceId: PluginServiceId) {
                return serviceId === 'storage'
                    ? { status: 'available' as const }
                    : unavailable.availability(serviceId);
            },
            storage: {
                ephemeral: scope,
                daemonSession: scope,
                daemon: unavailableDaemonDatabaseScope(scope),
            },
        });
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services,
                    resourceDescriptors: {},
                    subscriptionCapabilities: {
                        settingsWatch: false,
                        eventSubscriptions: [],
                        resourceWatches: [],
                        notificationPreferencesWatch: false,
                    },
                    dispose() {},
                    authorizeOperation: () => true,
                    authorizeManagedProviderMaterialization:
                        () => true,
                    executeCurrentGlobalAction:
                        services.actions.execute,
                    currentGlobalMcp: services.mcp,
                    currentGlobalExternalSessions:
                        services.sessions.external,
                };
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_storage.transaction.open_v1',
                ...requestBase(),
                transactionId: 'transaction-race',
                scope: 'daemonSession',
            },
        });
        const first = host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_storage.transaction.set_v1',
                ...requestBase(),
                transactionId: 'transaction-race',
                key: 'first',
                value: { t: 'null' },
            },
        });
        await firstSetStarted;
        const commit = host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_storage.transaction.commit_v1',
                ...requestBase(),
                transactionId: 'transaction-race',
            },
        });
        const late = host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_storage.transaction.set_v1',
                ...requestBase(),
                transactionId: 'transaction-race',
                key: 'late',
                value: { t: 'null' },
            },
        });
        resolveFirstSet();
        await first;
        await commit;
        await expect(late).rejects.toMatchObject({
            code: 'plugin_storage_transaction_unavailable',
        });
        expect(writes).toEqual([{
            key: 'first',
            transactionActive: true,
        }]);
    });

    it('routes the bounded purpose-scoped listing and exact-listed materialization to the bound service', async () => {
        const unavailable = createUnavailablePluginServices();
        const listAccounts = vi.fn(async () => Object.freeze({
            status: 'truncated' as const,
            accounts: Object.freeze([Object.freeze({
                account: Object.freeze({
                    service: Object.freeze({
                        pluginId: 'acme.accounts',
                        localId: 'openai',
                    }),
                    accountId: 'account-1',
                }),
                displayName: 'EU account',
                state: 'connected' as const,
                connectedAccountOrigins: Object.freeze(['https://eu.example.test']),
                connectedAccountBases: Object.freeze(['https://eu.example.test']),
            })]),
        }));
        const materializeListedAccount = vi.fn(async () => Object.freeze({
            kind: 'environment' as const,
            env: Object.freeze({ TOKEN: 'listed-token' }),
        }));
        const services: PluginServices = Object.freeze({
            ...unavailable,
            availability(serviceId: PluginServiceId) {
                return serviceId === 'connectedAccounts'
                    ? { status: 'available' as const }
                    : unavailable.availability(serviceId);
            },
            connectedAccounts: Object.freeze({
                async getBinding() {
                    return null;
                },
                async requestSelection() {
                    throw new Error('selection was not expected');
                },
                async materialize() {
                    throw new Error('selected-binding materialization was not expected');
                },
                listAccounts,
                materializeListedAccount,
                watch() {
                    return Object.freeze({ dispose() {} });
                },
            }) as PluginServices['connectedAccounts'],
        });
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services,
                    resourceDescriptors: {},
                    subscriptionCapabilities: {
                        settingsWatch: false,
                        eventSubscriptions: [],
                        resourceWatches: [],
                        notificationPreferencesWatch: false,
                    },
                    dispose() {},
                    authorizeOperation: () => true,
                    executeCurrentGlobalAction: services.actions.execute,
                    currentGlobalMcp: services.mcp,
                    currentGlobalExternalSessions: services.sessions.external,
                };
            },
        });

        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
            },
        });

        const listed = await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_connected_accounts.list_accounts_v1',
                ...requestBase(),
                purpose: 'upstream',
                limit: 5,
            },
        });
        expect(decodeRunnerDaemonPluginServiceWireValueV1(listed.value)).toEqual({
            status: 'truncated',
            accounts: [{
                account: {
                    service: { pluginId: 'acme.accounts', localId: 'openai' },
                    accountId: 'account-1',
                },
                displayName: 'EU account',
                state: 'connected',
                connectedAccountOrigins: ['https://eu.example.test'],
                connectedAccountBases: ['https://eu.example.test'],
            }],
        });
        expect(listAccounts).toHaveBeenCalledWith(
            { purpose: 'upstream', limit: 5 },
            expect.anything(),
        );

        const materialized = await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_connected_accounts.materialize_listed_account_v1',
                ...requestBase(),
                purpose: 'upstream',
                account: {
                    service: { pluginId: 'acme.accounts', localId: 'openai' },
                    accountId: 'account-1',
                },
                request: { kind: 'environment', keys: ['TOKEN'] },
            },
        });
        expect(decodeRunnerDaemonPluginServiceWireValueV1(materialized.value)).toEqual({
            kind: 'environment',
            env: { TOKEN: 'listed-token' },
        });
        expect(materializeListedAccount).toHaveBeenCalledWith(
            {
                purpose: 'upstream',
                account: {
                    service: { pluginId: 'acme.accounts', localId: 'openai' },
                    accountId: 'account-1',
                },
                materialization: { kind: 'environment', keys: ['TOKEN'] },
            },
            expect.anything(),
        );
    });

    it('refuses a stale observed binding through the actual runner proxy', async () => {
        const unavailable = createUnavailablePluginServices();
        const accountA = {
            service: {
                pluginId: 'acme.accounts',
                localId: 'openai',
            },
            accountId: 'account-a',
        };
        const accountB = {
            service: accountA.service,
            accountId: 'account-b',
        };
        let currentAccount: Readonly<{
            service: Readonly<{ pluginId: string; localId: string }>;
            accountId: string;
        }> = accountA;
        const materialize = vi.fn(async (
            _purpose: string,
            _request: unknown,
            options?: Readonly<{
                expectedAccount?: typeof accountA;
                signal?: AbortSignal;
            }>,
        ) => {
            if (
                options?.expectedAccount
                && options.expectedAccount.accountId !== currentAccount.accountId
            ) {
                throw new PluginError({
                    code: 'plugin_host_access_resource_not_selected',
                    message: 'The observed Connected Account is no longer current',
                });
            }
            return Object.freeze({
                kind: 'environment' as const,
                env: Object.freeze({ TOKEN: 'current-token' }),
            });
        });
        const services: PluginServices = Object.freeze({
            ...unavailable,
            availability(serviceId: PluginServiceId) {
                return serviceId === 'connectedAccounts'
                    ? { status: 'available' as const }
                    : unavailable.availability(serviceId);
            },
            connectedAccounts: Object.freeze({
                async getBinding(purpose: string) {
                    return Object.freeze({
                        purpose,
                        service: currentAccount.service,
                        account: currentAccount,
                        target: Object.freeze({
                            kind: 'account' as const,
                            displayName: currentAccount.accountId,
                        }),
                    });
                },
                async requestSelection() {
                    throw new Error('selection was not expected');
                },
                materialize,
                async listAccounts() {
                    throw new Error('listing was not expected');
                },
                async materializeListedAccount() {
                    throw new Error('exact-listed materialization was not expected');
                },
                watch() {
                    return Object.freeze({ dispose() {} });
                },
            }) as PluginServices['connectedAccounts'],
        });
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services,
                    resourceDescriptors: {},
                    subscriptionCapabilities: {
                        settingsWatch: false,
                        eventSubscriptions: [],
                        resourceWatches: [],
                        notificationPreferencesWatch: false,
                    },
                    dispose() {},
                    authorizeOperation: () => true,
                    executeCurrentGlobalAction: services.actions.execute,
                    currentGlobalMcp: services.mcp,
                    currentGlobalExternalSessions: services.sessions.external,
                };
            },
        });
        let releaseMaterializationDispatch!: () => void;
        const materializationDispatchReleased = new Promise<void>((resolve) => {
            releaseMaterializationDispatch = resolve;
        });
        let markMaterializationDispatched!: () => void;
        const materializationDispatched = new Promise<void>((resolve) => {
            markMaterializationDispatched = resolve;
        });
        const runnerServices = await prepareRunnerDaemonPluginServices({
            invocationId: 'invocation-observed-account',
            signal: new AbortController().signal,
            dispatch: async (operation, options) => {
                if (operation.kind === 'plugin_connected_accounts.materialize_v1') {
                    markMaterializationDispatched();
                    await materializationDispatchReleased;
                }
                const result = await host.dispatch({
                    ...direct,
                    operation,
                    ...(options?.signal ? { signal: options.signal } : {}),
                });
                return decodeRunnerDaemonPluginServiceWireValueV1(result.value);
            },
            local: {
                availability: unavailable.availability,
                logger: unavailable.logger,
                sessions: unavailable.sessions,
                managedServices: unavailable.managedServices,
                machineProvisioners: unavailable.machineProvisioners,
                exec: unavailable.exec,
                interactions: unavailable.interactions,
                targetedContributions: unavailable.targetedContributions,
                composerContent: unavailable.composerContent,
                backgroundServices: unavailable.backgroundServices,
                deploymentSource: unavailable.deploymentSource,
            },
        });

        const observed = await runnerServices.connectedAccounts.getBinding(
            'provider.inference',
        );
        expect(observed?.account).toEqual(accountA);
        if (!observed) throw new Error('Expected an observed Connected Account binding');
        currentAccount = accountB;
        const cancellation = new AbortController();
        const expectedAccount = {
            service: { ...observed.account.service },
            accountId: observed.account.accountId,
        };

        const materialization = runnerServices.connectedAccounts.materialize(
            'provider.inference',
            { kind: 'environment', keys: ['TOKEN'] },
            {
                expectedAccount,
                signal: cancellation.signal,
            },
        );
        await materializationDispatched;
        expectedAccount.accountId = accountB.accountId;
        releaseMaterializationDispatch();

        await expect(materialization).rejects.toMatchObject({
            code: 'plugin_host_access_resource_not_selected',
        });
        expect(materialize).toHaveBeenLastCalledWith(
            'provider.inference',
            { kind: 'environment', keys: ['TOKEN'] },
            expect.objectContaining({
                expectedAccount: {
                    service: {
                        pluginId: 'acme.accounts',
                        localId: 'openai',
                    },
                    accountId: 'account-a',
                },
                signal: expect.any(AbortSignal),
            }),
        );
        const materializedSignal = materialize.mock.calls.at(-1)?.[2]?.signal;
        expect(materializedSignal?.aborted).toBe(false);
        cancellation.abort();
        expect(materializedSignal?.aborted).toBe(true);
        await host.dispose();
    });

    it('prepares and routes one exact current managed Provider projection without broadening Agent services', async () => {
        const unavailable = createUnavailablePluginServices();
        const agentGetBinding = vi.fn(async () => null);
        const providerGetBinding = vi.fn(async () => null);
        const connectedAccounts = (
            getBinding: typeof agentGetBinding,
        ): PluginServices['connectedAccounts'] => Object.freeze({
            getBinding,
            async requestSelection() {
                throw new Error('selection was not expected');
            },
            async materialize() {
                throw new Error('materialization was not expected');
            },
            listAccounts: async () => {
                throw new Error('Connected Account listing is outside this fixture');
            },
            materializeListedAccount: async () => {
                throw new Error('Exact-listed Connected Account materialization is outside this fixture');
            },
            watch() {
                return Object.freeze({ dispose() {} });
            },
        });
        const services: PluginServices = Object.freeze({
            ...unavailable,
            availability(serviceId: PluginServiceId) {
                return serviceId === 'connectedAccounts'
                    ? { status: 'available' as const }
                    : unavailable.availability(serviceId);
            },
            connectedAccounts:
                connectedAccounts(agentGetBinding),
        });
        let providerCurrent = true;
        let providerConnectedAccountsAvailable = true;
        const bootstrap = managedProviderBootstrap();
        const expectedLaunch = Object.freeze({
            serverId: 'provider-runtime',
            executable: Object.freeze({
                kind: 'packaged-runtime-binary' as const,
                directorySegments: Object.freeze(['tools', 'unpacked']),
                executableBaseName: 'provider-runtime',
            }),
            environmentKeys: Object.freeze(['HOST', 'PORT']),
        });
        const startManagedProvider = vi.fn(async () => undefined);
        let materializationAuthorized = false;
        const authorizeManagedProviderMaterialization =
            vi.fn(() => materializationAuthorized);
        const materializeAgentBinding = vi.fn(async () => ({
            v: 1,
            kind: 'spawnEnv',
            env: [{
                name: 'PROVIDER_API_KEY',
                value: 'provider-placeholder-aaaaaaaaaaaaaaaa',
                source: 'provider',
            }],
        }));
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services,
                    managedProvider: {
                        bootstrap,
                        connectedAccounts: providerConnectedAccountsAvailable
                            ? connectedAccounts(providerGetBinding)
                            : null,
                        isCurrent: () => providerCurrent,
                        readSupervisionLaunchAuthority: (serverId: string) =>
                            serverId === expectedLaunch.serverId
                                ? expectedLaunch
                                : null,
                        start: startManagedProvider,
                        materializeAgentBinding,
                    },
                    resourceDescriptors: {},
                    subscriptionCapabilities: {
                        settingsWatch: false,
                        eventSubscriptions: [],
                        resourceWatches: [],
                        notificationPreferencesWatch: false,
                    },
                    dispose() {},
                    authorizeOperation: () => true,
                    authorizeManagedProviderMaterialization:
                        authorizeManagedProviderMaterialization,
                    executeCurrentGlobalAction:
                        services.actions.execute,
                    currentGlobalMcp: services.mcp,
                    currentGlobalExternalSessions:
                        services.sessions.external,
                };
            },
        });

        const prepared = await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
            },
        });
        expect(decodeRunnerDaemonPluginServiceWireValueV1(
            prepared.value,
        )).toMatchObject({ managedProvider: bootstrap });

        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.managed_provider.start_v1',
                ...requestBase(),
                retained: {
                    v: 1,
                    scope: bootstrap.scope,
                    providerPluginHardRevocationRevisionAtAdmission:
                        bootstrap
                            .providerPluginHardRevocationRevisionAtAdmission,
                },
            },
        });
        expect(startManagedProvider).toHaveBeenCalledOnce();
        expect(authorizeManagedProviderMaterialization)
            .not.toHaveBeenCalled();

        materializationAuthorized = true;
        const materialized = await host.dispatch({
            ...direct,
            operation: {
                kind:
                    'plugin_services.managed_provider.materialize_agent_binding_v1',
                ...requestBase(),
                retained: {
                    v: 1,
                    scope: bootstrap.scope,
                    providerPluginHardRevocationRevisionAtAdmission:
                        bootstrap
                            .providerPluginHardRevocationRevisionAtAdmission,
                },
                endpointUrl: 'http://127.0.0.1:4312/v1',
                credentialPlaceholder:
                    'provider-placeholder-aaaaaaaaaaaaaaaa',
            },
        });
        expect(decodeRunnerDaemonPluginServiceWireValueV1(
            materialized.value,
        )).toMatchObject({
            kind: 'spawnEnv',
        });
        expect(materializeAgentBinding).toHaveBeenCalledWith({
            endpointUrl: 'http://127.0.0.1:4312/v1',
            credentialPlaceholder:
                'provider-placeholder-aaaaaaaaaaaaaaaa',
        });
        expect(authorizeManagedProviderMaterialization)
            .toHaveBeenCalledOnce();
        await expect(host.dispatch({
            ...direct,
            operation: {
                kind:
                    'plugin_services.managed_provider.materialize_agent_binding_v1',
                ...requestBase(),
                retained: {
                    v: 1,
                    scope: bootstrap.scope,
                    providerPluginHardRevocationRevisionAtAdmission:
                        bootstrap
                            .providerPluginHardRevocationRevisionAtAdmission,
                },
                endpointUrl: 'http://127.0.0.1:4312/v1',
                credentialPlaceholder:
                    'provider-placeholder-aaaaaaaaaaaaaaaa',
            },
        })).rejects.toMatchObject({
            code:
                'plugin_services_managed_provider_materialization_already_attempted',
        });
        expect(materializeAgentBinding).toHaveBeenCalledOnce();
        await expect(host.dispatch({
            ...direct,
            operation: {
                kind:
                    'plugin_services.managed_provider.materialize_agent_binding_v1',
                ...requestBase(),
                retained: {
                    v: 1,
                    scope: bootstrap.scope,
                    providerPluginHardRevocationRevisionAtAdmission:
                        bootstrap
                            .providerPluginHardRevocationRevisionAtAdmission,
                },
                endpointUrl: 'http://127.0.0.1:4312/other',
                credentialPlaceholder:
                    'provider-placeholder-aaaaaaaaaaaaaaaa',
            },
        })).rejects.toMatchObject({
            code:
                'plugin_services_managed_provider_materialization_already_attempted',
        });
        expect(startManagedProvider).toHaveBeenCalledOnce();

        const raceInvocationId = 'invocation-provider-race';
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
                invocationId: raceInvocationId,
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.managed_provider.start_v1',
                ...requestBase(),
                invocationId: raceInvocationId,
                retained: {
                    v: 1,
                    scope: bootstrap.scope,
                    providerPluginHardRevocationRevisionAtAdmission:
                        bootstrap
                            .providerPluginHardRevocationRevisionAtAdmission,
                },
            },
        });
        materializeAgentBinding.mockImplementationOnce(async () => {
            providerCurrent = false;
            return {
                v: 1,
                kind: 'spawnEnv',
                env: [],
            };
        });
        await expect(host.dispatch({
            ...direct,
            operation: {
                kind:
                    'plugin_services.managed_provider.materialize_agent_binding_v1',
                ...requestBase(),
                invocationId: raceInvocationId,
                retained: {
                    v: 1,
                    scope: bootstrap.scope,
                    providerPluginHardRevocationRevisionAtAdmission:
                        bootstrap
                            .providerPluginHardRevocationRevisionAtAdmission,
                },
                endpointUrl: 'http://127.0.0.1:4312/v1',
                credentialPlaceholder:
                    'provider-placeholder-bbbbbbbbbbbbbbbb',
            },
        })).rejects.toMatchObject({
            code:
                'plugin_services_managed_provider_authority_unavailable',
        });
        expect(materializeAgentBinding).toHaveBeenCalledTimes(2);
        providerCurrent = true;
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.close_v1',
                ...requestBase({ lifecycle: true }),
                invocationId: raceInvocationId,
            },
        });

        await expect(
            host.readManagedProviderSupervisionAuthority({
                ...direct,
                contributionId: 'provider.plugin/providers/gateway',
                operationClaimId:
                    bootstrap.scope.operationClaimId,
                serverId: expectedLaunch.serverId,
            }),
        ).resolves.toEqual({
            bootstrap,
            expectedLaunch,
        });
        await expect(
            host.readManagedProviderSupervisionAuthority({
                ...direct,
                contributionId: 'provider.plugin/providers/gateway',
                operationClaimId:
                    bootstrap.scope.operationClaimId,
                serverId: 'unknown-provider-runtime',
            }),
        ).resolves.toEqual({
            bootstrap,
            expectedLaunch: null,
        });
        await expect(
            host.readManagedProviderSupervisionAuthority({
                ...direct,
                contributionId: 'provider.plugin/providers/gateway',
                operationClaimId: 'another-provider-claim',
                serverId: expectedLaunch.serverId,
            }),
        ).resolves.toBeNull();

        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_connected_accounts.get_binding_v1',
                ...requestBase(),
                purpose: 'upstream',
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_connected_accounts.get_binding_v1',
                ...requestBase(),
                serviceScope: 'managedProvider',
                purpose: 'upstream',
            },
        });
        expect(agentGetBinding).toHaveBeenCalledOnce();
        expect(providerGetBinding).toHaveBeenCalledOnce();

        // Remote managed Providers have no local Connected Account service;
        // the current projection must refuse rather than borrow Agent authority.
        providerConnectedAccountsAvailable = false;
        const remoteInvocationId = 'invocation-remote-provider-no-accounts';
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
                invocationId: remoteInvocationId,
            },
        });
        await expect(host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_connected_accounts.get_binding_v1',
                ...requestBase(),
                invocationId: remoteInvocationId,
                serviceScope: 'managedProvider',
                purpose: 'upstream',
            },
        })).rejects.toMatchObject({ code: 'plugin_service_unavailable' });
        await expect(host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_connected_accounts.watch.open_v1',
                ...requestBase(),
                invocationId: remoteInvocationId,
                serviceScope: 'managedProvider',
                purpose: 'upstream',
                subscriptionId: 'remote-provider-accounts',
            },
        })).rejects.toMatchObject({ code: 'plugin_service_unavailable' });
        expect(agentGetBinding).toHaveBeenCalledOnce();
        expect(providerGetBinding).toHaveBeenCalledOnce();
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.close_v1',
                ...requestBase({ lifecycle: true }),
                invocationId: remoteInvocationId,
            },
        });
        providerConnectedAccountsAvailable = true;

        providerCurrent = false;
        await expect(
            host.readManagedProviderSupervisionAuthority({
                ...direct,
                contributionId: 'provider.plugin/providers/gateway',
                operationClaimId:
                    bootstrap.scope.operationClaimId,
                serverId: expectedLaunch.serverId,
            }),
        ).resolves.toBeNull();
        await expect(host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_connected_accounts.get_binding_v1',
                ...requestBase(),
                serviceScope: 'managedProvider',
                purpose: 'upstream',
            },
        })).rejects.toMatchObject({
            code: 'plugin_services_managed_provider_authority_unavailable',
        });
        expect(providerGetBinding).toHaveBeenCalledOnce();

        providerCurrent = true;
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.close_v1',
                ...requestBase({ lifecycle: true }),
            },
        });
        await expect(
            host.readManagedProviderSupervisionAuthority({
                ...direct,
                contributionId: 'provider.plugin/providers/gateway',
                operationClaimId:
                    bootstrap.scope.operationClaimId,
                serverId: expectedLaunch.serverId,
            }),
        ).resolves.toBeNull();
    });

    // The Event broker, not this transport, owns Host Event delivery accounting. Its `publish`
    // must therefore stay pending until the runner reports its listener ran, and the transport
    // must not carry a second count-only drop policy of its own.
    it('keeps Host Event delivery in broker custody until the runner acknowledges it', async () => {
        const unavailable = createUnavailablePluginServices();
        const diagnostic = vi.fn();
        let publishHostEvent!: (event: unknown) => Promise<void>;
        const deliveryOutcomes: Array<Promise<
            | Readonly<{ status: 'fulfilled' }>
            | Readonly<{ status: 'rejected'; error: unknown }>
        >> = [];
        const observeDelivery = (
            delivery: Promise<void>,
            onFulfilled?: () => void,
        ) => {
            const outcome = delivery.then(
                () => {
                    onFulfilled?.();
                    return { status: 'fulfilled' as const };
                },
                (error: unknown) => ({
                    status: 'rejected' as const,
                    error,
                }),
            );
            deliveryOutcomes.push(outcome);
            return outcome;
        };
        const services: PluginServices = Object.freeze({
            ...unavailable,
            logger: Object.freeze({
                ...unavailable.logger,
                diagnostic,
            }),
            events: Object.freeze({
                ...unavailable.events,
                host: Object.freeze({
                    subscribe<Id extends HostEventId>(
                        _target: HostEventTarget<Id>,
                        listener: (
                            event: HostEventEnvelope<Id>,
                        ) => void | Promise<void>,
                    ) {
                        publishHostEvent = async (event) => {
                            await listener(event as never);
                        };
                        return Object.freeze({ dispose() {} });
                    },
                }),
            }),
        });
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services,
                    resourceDescriptors: {},
                    subscriptionCapabilities: {
                        settingsWatch: false,
                        eventSubscriptions: [],
                        resourceWatches: [],
                        notificationPreferencesWatch: false,
                    },
                    dispose() {},
                    authorizeOperation: () => true,
                    executeCurrentGlobalAction:
                        services.actions.execute,
                    currentGlobalMcp: services.mcp,
                    currentGlobalExternalSessions:
                        services.sessions.external,
                };
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.prepare_v1',
                ...requestBase(),
            },
        });
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_events.host.subscribe.open_v1',
                ...requestBase(),
                subscriptionId: 'host-events',
                target: {
                    eventId: '@happier/runtime/turn-complete',
                    scope: {
                        kind: 'session',
                        sessionId: 'session-1',
                    },
                },
            },
        });

        const hostEvent = (sequence: number) => ({
            eventId: '@happier/runtime/turn-complete',
            scope: { kind: 'session', sessionId: 'session-1' },
            payload: {
                sequence,
                sessionId: 'session-1',
                emittedAtMs: sequence,
                kind: 'turn-complete',
                turnId: `turn-${sequence}`,
            },
        });
        let firstSettled = false;
        const firstDelivery = observeDelivery(
            publishHostEvent(hostEvent(1)),
            () => { firstSettled = true; },
        );
        await Promise.resolve();
        expect(firstSettled).toBe(false);

        await host.dispatch({
            ...direct,
            signal: AbortSignal.timeout(1_000),
            operation: {
                kind: 'plugin_services.subscription.next_v1',
                ...requestBase(),
                subscriptionId: 'host-events',
            },
        });
        await Promise.resolve();
        expect(firstSettled).toBe(false);

        const secondDelivery = observeDelivery(publishHostEvent(hostEvent(2)));
        await host.dispatch({
            ...direct,
            signal: AbortSignal.timeout(1_000),
            operation: {
                kind: 'plugin_services.subscription.next_v1',
                ...requestBase(),
                subscriptionId: 'host-events',
                acknowledgement: 'settled',
            },
        });
        await expect(firstDelivery).resolves.toEqual({ status: 'fulfilled' });

        // The second delivery remains in broker custody when the invocation closes. Its
        // fixture handler is attached immediately above, so the rejection is observed instead
        // of becoming an unhandled Promise rejection.
        await host.dispatch({
            ...direct,
            operation: {
                kind: 'plugin_services.close_v1',
                ...requestBase({ lifecycle: true }),
            },
        });
        expect(deliveryOutcomes).toHaveLength(2);
        await expect(secondDelivery).resolves.toMatchObject({
            status: 'rejected',
            error: { code: 'plugin_service_subscription_closed' },
        });
        expect(diagnostic).not.toHaveBeenCalled();
    });
});
