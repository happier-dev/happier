import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import fastify from 'fastify';
import nacl from 'tweetnacl';

import { describe, expect, it, vi } from 'vitest';
import { transform } from 'esbuild';
import { ConversationProvidersContributionProtocolV1 } from '@happier-dev/channels-protocol/v1';
import { buildQualifiedPluginContributionKey, PluginCollectionMutationRequestV1Schema } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { UsageCoachFindingSchema } from '@happier-dev/protocol/usage/coach/coachFinding';
import { DaemonPluginUiResourceReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import { logger } from '@/ui/logger';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';

import {
    inspectAction,
    manifest as usageCoachManifest,
} from '../../../../../packages/plugin-sdk/examples/public-authoring/usageCoach';

import * as persistence from '@/persistence';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createSelectedPluginOptionalAccess } from '@/plugins/daemon/optionalAccessSelections';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import {
    createResolvedContributionRegistry,
    resolveMergedContributionRegistry,
} from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { readCurrentCommittedPluginGenerations } from '@/plugins/store/registry/generationStore';
import { resolvePluginStorePaths } from '@/plugins/store/paths';

import { resolveExecutablePluginRuntimeRegistry as resolveExecutablePluginRuntimeRegistryProduction, type ResolvedExecutablePluginRuntimeRegistry } from './resolveExecutablePluginRuntimeRegistry';
import type { AccountPluginDataStorageHostDependencies } from './context/accountPluginDataStorage';
import { createPluginReloadController } from './reload/controller';
import { acquireAuthoritativePluginRuntimeRegistryLease } from './reload/runtimeLease';
import { createCommittedInputTypeDeps } from './invocation/actions/createCommittedContributedActionDeps';
import { executeContributedAction } from './invocation/actions/executeContributedAction';
import type { ResolveSessionResourceAccess } from './invocation/services/resources';

// Load the real fixture before registering the filesystem mock: its policy module also imports fs.
const { createBundledPluginPublicationFsFixture } = await vi.hoisted(
    () => import('@/plugins/projection/registry/builtIn/locators.testkit'),
);

// Only replace the packaged-publication filesystem read; all catalog and runtime owners remain real.
vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return createBundledPluginPublicationFsFixture(actual);
});

/**
 * The composed daemon half of the EU-4b live-resource vertical.
 *
 * Everything below the transport is real: a real external local-path plugin
 * declares one packaged and one dynamic resource, its own daemon entry
 * registers the dynamic producer through the public `api.resources`
 * registration scope, and the registry's `openUiResourceWatch` /
 * `pollUiResourceWatch` / `readUiResource` are the exact methods the daemon RPC
 * handler calls. No test stub is the only producer in any case here.
 */

const PLUGIN_ID = 'acme.live-resources';
const PEER_PLUGIN_ID = 'acme.scoped-resource-peer';
const PEER_RESOURCE_ID = 'peer-status';
const BUNDLED_CHANNELS_PLUGIN_ID = 'happier.channels';
const CHANNELS_PLUGIN_ID = BUNDLED_CHANNELS_PLUGIN_ID;
const CHANNELS_PROVIDER_FIXTURE_ID = 'acme.channel.resource-test';
const FIXTURE_HAPPIER_ENGINE = '^0.3.0';
const RESOURCE_ACCOUNT_STORAGE_REQUEST = {
    id: 'account-storage',
    capability: 'storage.account',
    reason: 'Read Account-scoped Resource state',
    scope: { enabled: true },
} as const;
const REQUESTER_COLLECTION = {
    id: 'mounted-connections',
    schemaVersion: 1,
    schema: {
        type: 'object',
        properties: { id: { type: 'string', maxLength: 256 }, title: { type: 'string', maxLength: 256 } },
        required: ['id', 'title'],
        additionalProperties: false,
    },
    rowIdField: 'id',
    serverReadable: ['id', 'title'],
    indexes: [],
};
const REQUESTER_SECRET_REF = formatSharedSavedSecretRefV1('dynamic-resource-fixture');
const CHANNELS_PROVIDER_OPERATIONS = ConversationProvidersContributionProtocolV1.operations;

function resolveExecutablePluginRuntimeRegistry(
    params: NonNullable<Parameters<typeof resolveExecutablePluginRuntimeRegistryProduction>[0]> = {},
) {
    return resolveExecutablePluginRuntimeRegistryProduction({
        ...params,
        resolveDevelopmentSourceAuthority:
            params.resolveDevelopmentSourceAuthority
            ?? (({ pluginId, rootPath }) => ({
                kind: 'development' as const,
                registeredRootId: `dynamic-resource-fixture:${pluginId}`,
                canonicalRoot: rootPath,
                observedRevision: 1,
            })),
    });
}

function requirePluginOccurrenceId(
    runtime: Readonly<{ readPluginOccurrenceId?: (pluginId: string) => string | null }>,
    pluginId: string,
): string {
    const occurrenceId = runtime.readPluginOccurrenceId?.(pluginId) ?? null;
    if (!occurrenceId) throw new Error(`Expected current occurrence for ${pluginId}`);
    return occurrenceId;
}

type DynamicResourceFixtureControl = {
    value: string;
    inputTypeActionInvocations?: number;
    dynamicReads?: number;
    readQuery?: (query: unknown) => string;
    observedAccountStorage?: boolean;
    factoryCreations?: number;
    producerDisposals?: number;
    producerSignal?: AbortSignal;
    invalidate?: () => void;
    publish(next: string): void;
};

declare global {
    // eslint-disable-next-line no-var
    var __HAPPIER_LIVE_RESOURCE_FIXTURE__: DynamicResourceFixtureControl | undefined;
}

async function seedFixture(options: Readonly<{
    accountStorage?: boolean;
    optionalAccountStorage?: 'selected' | 'unselected';
    registerDynamicProducer?: boolean;
    sessionScoped?: boolean;
    inputType?: boolean;
    usageCoach?: 'valid' | 'invalid';
    admissionFailure?: string;
    activationFailure?: boolean;
    dormantAction?: boolean;
    contextProducer?: boolean;
    requesterCustody?: boolean;
    requesterCollection?: boolean;
}> = {}): Promise<Readonly<{ happyHomeDir: string; pluginRoot: string }>> {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-live-resources-home-'));
    const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-live-resources-plugin-'));
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await mkdir(join(pluginRoot, 'resources'), { recursive: true });
    await writeFile(join(pluginRoot, 'resources', 'style.md'), '# Style guide\n', 'utf8');
    await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify(options.usageCoach ? usageCoachManifest : {
        schemaVersion: 2,
        id: PLUGIN_ID,
        version: '1.0.0',
        displayName: 'Live resources fixture',
        engines: { happier: '^0.3.0' },
        runtime: { apiVersion: 1 },
        entrypoints: { daemon: './daemon.mjs' },
        ...(options.dormantAction ? {} : { activation: { events: [{ kind: 'startup' }] } }),
        hostAccess: {
            required: options.accountStorage ? [RESOURCE_ACCOUNT_STORAGE_REQUEST] : [],
            optional: options.optionalAccountStorage ? [RESOURCE_ACCOUNT_STORAGE_REQUEST] : [],
        },
        contributes: {
            ...(options.requesterCollection ? { accountCollections: [REQUESTER_COLLECTION] } : {}),
            ...(options.dormantAction ? { actions: [{
                id: 'inspect', title: 'Inspect', scopes: ['global'], surfaces: ['cli'],
                execution: { target: 'daemon' }, placementBindings: ['commandPalette'], dangerLevel: 'safe',
            }] } : {}),
            ...(options.inputType ? { actions: [{ id: 'choose-repository', title: 'Choose repository', scopes: ['global'], surfaces: ['cli'],
                execution: { target: 'daemon' }, placementBindings: ['commandPalette'], dangerLevel: 'safe',
                inputSchema: { type: 'object', properties: { repository: { type: 'object', additionalProperties: true } },
                    required: ['repository'], additionalProperties: false },
                inputHints: { fields: [{ path: 'repository', title: 'Repository', widget: 'select',
                    inputType: { pluginId: PLUGIN_ID, localId: 'repository' } }] } }],
                inputTypes: [{ id: 'repository', title: 'Repository', semantic: 'repository',
                valueSchema: { type: 'object', properties: { repositoryId: { type: 'string' } },
                    required: ['repositoryId'], additionalProperties: false }, options: { resource: 'live-status' } }] } : {}),
            resources: [
                {
                    id: 'style-guide',
                    kind: 'asset',
                    path: 'resources/style.md',
                    contentType: 'text/markdown',
                },
                {
                    id: 'live-status',
                    source: 'dynamic',
                    kind: 'config',
                    contentType: 'application/json',
                    ...(options.contextProducer ? { scope: 'surface' } : options.sessionScoped ? { scope: 'session' } : {}),
                    ...(options.accountStorage || options.optionalAccountStorage
                        ? { hostAccess: [RESOURCE_ACCOUNT_STORAGE_REQUEST.id] }
                        : {}),
                },
            ],
        },
    }), 'utf8');
    // The producer publishes through a process-global control so the test can
    // change the bytes the way the real world does — from outside the host.
    const coachSource = options.usageCoach
        ? await readFile(new URL('../../../../../packages/plugin-sdk/examples/public-authoring/usageCoach.ts', import.meta.url), 'utf8')
        : null;
    const daemonSource = coachSource
        ? (await transform(options.usageCoach === 'invalid' ? coachSource.replace('asOfMs: 3', 'asOfMs: null') : coachSource, {
            loader: 'ts',
            format: 'esm',
        })).code
        : `${options.admissionFailure || options.contextProducer ? "import { PluginError } from '@happier-dev/plugin-sdk';" : ''}
        export function activate(api) {
        ${options.activationFailure ? "throw new Error('Resource fixture activation refused');" : ''}
        const usesAccountStorage = ${Boolean(options.accountStorage || options.optionalAccountStorage)};
        const registersDynamicResource = ${options.registerDynamicProducer !== false ? 'true' : 'false'};
        const sessionScoped = ${options.sessionScoped === true ? 'true' : 'false'};
        const listeners = new Set();
        const control = {
            value: JSON.stringify({ revision: 0 }),
            publish(next) {
                control.value = next;
                for (const listener of [...listeners]) listener();
            },
        };
        globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__ = control;
        ${options.dormantAction ? `api.actions.register('inspect', async (_input, context) => {
            const descriptor = context.services.resources.describe('live-status');
            const result = await context.services.resources.read('live-status');
            return { size: descriptor.size, value: new TextDecoder().decode(result.bytes) };
        });` : ''}
        ${options.inputType ? `api.actions.register('choose-repository', async () => {
            control.inputTypeActionInvocations = (control.inputTypeActionInvocations ?? 0) + 1;
            return { accepted: true };
        });` : ''}
        if (registersDynamicResource) {
            api.resources.registerDynamicResource('live-status', {
                read: async (options) => {
                    control.dynamicReads = (control.dynamicReads ?? 0) + 1;
                    ${options.contextProducer ? "throw new PluginError({ code: 'fixture_context_producer_required' });" : ''}
                    ${options.admissionFailure ? `throw new PluginError({ code: ${JSON.stringify(options.admissionFailure)} });` : ''}
                    if (control.readQuery && options.query) return control.readQuery(options.query);
                    return sessionScoped
                    ? JSON.stringify({
                        sessionId: options.context.kind === 'session' ? options.context.sessionId : null,
                    })
                    : usesAccountStorage
                        ? (async () => {
                            const entry = await options.accountStorage?.kv.get('status');
                            return JSON.stringify({
                                account: entry && 'value' in entry ? entry.value : null,
                            });
                        })()
                        : control.value;
                },
                observe: (invalidate, options) => {
                    ${options.contextProducer ? "throw new PluginError({ code: 'fixture_context_producer_required' });" : ''}
                    control.invalidate = invalidate;
                    control.observedAccountStorage = usesAccountStorage
                        ? options.accountStorage !== undefined
                        : undefined;
                    listeners.add(invalidate);
                    return { dispose: () => { listeners.delete(invalidate); } };
                },
                ${options.contextProducer ? `createProducer(options) {
                    control.factoryCreations = (control.factoryCreations ?? 0) + 1;
                    control.producerSignal = options.signal;
                    ${options.requesterCustody ? `if (!options.requesterAccount || !options.secrets) {
                        throw new PluginError({ code: 'plugin_resource_demand_unavailable' });
                    }` : ''}
                    return {
                        ${options.requesterCollection ? `async read() {
                            const connection = await options.accountStorage?.collection(${JSON.stringify(REQUESTER_COLLECTION)})
                                .sharing.get({ ownerAccountId: 'connection-owner', rowId: 'connection-1' });
                            return JSON.stringify({ accountId: options.requesterAccount.accountId,
                                connection: connection?.value.title ?? null });
                        },` : options.requesterCustody ? `async read() {
                            const value = await options.secrets.readSavedSecret(${JSON.stringify(REQUESTER_SECRET_REF)});
                            return JSON.stringify({ accountId: options.requesterAccount.accountId,
                                usesRequesterMaterial: value === 'requester-fixture-material' });
                        },` : 'read: () => control.value,'}
                        observe(invalidate) { listeners.add(invalidate); return { dispose() { listeners.delete(invalidate); } }; },
                        dispose() { control.producerDisposals = (control.producerDisposals ?? 0) + 1; },
                    };
                },` : ''}
            });
        }
    }`;
    await writeFile(join(pluginRoot, 'daemon.mjs'), daemonSource, 'utf8');
    await seedCurrentLocalPathPluginFixture({
        happyHomeDir,
        pluginRoot,
        pluginId: PLUGIN_ID,
        manifestVersion: '1.0.0',
        ...(options.optionalAccountStorage ? {
            optionalAccess: createSelectedPluginOptionalAccess({
                pluginId: PLUGIN_ID,
                declarations: [RESOURCE_ACCOUNT_STORAGE_REQUEST],
                decisions: [{
                    accessId: RESOURCE_ACCOUNT_STORAGE_REQUEST.id,
                    selected: options.optionalAccountStorage === 'selected',
                }],
                selectedAtMs: 1,
            }),
        } : {}),
    });
    return Object.freeze({ happyHomeDir, pluginRoot });
}

async function seedScopedDynamicResourcePeerFixture(
    happyHomeDir: string,
): Promise<Readonly<{ activationLogPath: string; pluginRoot: string }>> {
    const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-scoped-resource-peer-'));
    const activationLogPath = join(happyHomeDir, 'scoped-resource-peer-activation.log');
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify({
        schemaVersion: 2,
        id: PEER_PLUGIN_ID,
        version: '1.0.0',
        displayName: 'Scoped dynamic Resource peer',
        engines: { happier: '^0.3.0' },
        runtime: { apiVersion: 1 },
        entrypoints: { daemon: './daemon.mjs' },
        activation: { events: [{ kind: 'startup' }] },
        hostAccess: { required: [], optional: [] },
        contributes: {
            resources: [{
                id: PEER_RESOURCE_ID,
                source: 'dynamic',
                kind: 'config',
                contentType: 'application/json',
            }],
        },
    }), 'utf8');
    await writeFile(join(pluginRoot, 'daemon.mjs'), [
        "import { appendFileSync } from 'node:fs';",
        '',
        'export function activate(api) {',
        `  appendFileSync(${JSON.stringify(activationLogPath)}, 'activate\\n');`,
        `  api.resources.registerDynamicResource(${JSON.stringify(PEER_RESOURCE_ID)}, {`,
        "    read: async () => JSON.stringify({ producer: 'peer' }),",
        '    observe: () => ({ dispose() {} }),',
        '  });',
        '}',
        '',
    ].join('\n'), 'utf8');
    await seedCurrentLocalPathPluginFixture({
        happyHomeDir,
        pluginRoot,
        pluginId: PEER_PLUGIN_ID,
        manifestVersion: '1.0.0',
    });
    return Object.freeze({ activationLogPath, pluginRoot });
}

async function resolveScopedDynamicResourceFixtureContributes(happyHomeDir: string) {
    const loadResult = await loadInstalledPlugins({ happyHomeDir });
    if (!loadResult.loadedPlugins.some(plugin => plugin.pluginId === PLUGIN_ID)) {
        throw new Error(JSON.stringify(loadResult.diagnosticsByPluginId[PLUGIN_ID]));
    }
    return createResolvedContributionRegistry(projectLoadedPluginContributes({
        loadResult,
        provenance: 'external',
        existingAgentIds: new Set(),
    }));
}

function control(): DynamicResourceFixtureControl {
    const value = globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
    if (!value) throw new Error('Dynamic resource fixture producer never activated');
    return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

describe('executable plugin dynamic resource observation (EU-4b)', () => {
    it('serves first-party locale bytes over the daemon RPC without an installed-store generation', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-bundled-locale-home-'));
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            const locales = [
                { pluginId: 'happier.triage', packageName: 'triage', locale: 'en' },
                { pluginId: 'happier.triage', packageName: 'triage', locale: 'de' },
                { pluginId: 'happier.triage', packageName: 'triage', locale: 'ja' },
                { pluginId: 'happier.scm.forge.github', packageName: 'scm-github', locale: 'en' },
            ];
            runtime = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir, pluginIds: [...new Set(locales.map(({ pluginId }) => pluginId))] });
            const handlers = new Map<string, RpcHandler>();
            registerDaemonContributionRegistryProjectionHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
                resolveRuntimeRegistry: async () => runtime!,
            });
            for (const { pluginId, packageName, locale } of locales) {
                const localId = `i18n-${locale}`;
                const bytes = await readFile(new URL(`../../../../../packages/plugins/${packageName}/assets/i18n/${locale}.json`, import.meta.url));
                const response = DaemonPluginUiResourceReadResponseSchema.parse(await handlers.get(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)!({
                    machineId: 'machine-resource-test',
                    expectedCallerOccurrenceId: requirePluginOccurrenceId(runtime, pluginId),
                    callerPluginId: pluginId, resource: { pluginId, localId },
                }));
                if (!response.ok) throw new Error(`${pluginId}/${localId}: ${response.code}`);
                expect(response).toMatchObject({ resource: { pluginId, localId }, contentType: 'application/json' });
                expect(Buffer.from(response.bytesBase64, 'base64')).toEqual(bytes);
            }
        } finally {
            await runtime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    }, 60_000);

    it.each([
        { service: 'Saved Secrets', requesterCollection: false },
        { service: 'Collection access', requesterCollection: true },
    ])('retains the admitted requester and $service until its declared Resource watch closes', async ({ requesterCollection }) => {
        const { happyHomeDir, pluginRoot } = await seedFixture({
            contextProducer: true, requesterCustody: true, accountStorage: requesterCollection, requesterCollection,
        });
        const channel = await createRequesterCurrentnessSocketHarness();
        const ingress = new AbortController();
        const accountId = 'resource-requester';
        const collectionRequests: Array<{ url: string; asRequester: boolean }> = [];
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const currentness = { mode: 'plain', version: 1, settingsVersion: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
        const resource = { resourceId: 'dynamic-resource-fixture', encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'Fixture', kind: 'apiKey', value: 'requester-fixture-material' } },
            entry: { ref: REQUESTER_SECRET_REF, source: 'shared_resource', relationship: 'owner', ownerAccountId: accountId,
                name: 'Fixture', kind: 'apiKey', revision: 1, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } };
        // Stub Home HTTP only. The requester projection, installed Resource factory and saved-secret reader are real.
        const reads = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
            switch (new URL(String(url)).pathname) {
                case '/v1/account/profile': return { status: 200, data: { id: accountId } };
                case '/v2/account/settings': return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
                case '/v1/account/encryption/currentness': return { status: 200, data: currentness };
                case '/v1/account/encryption': return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                case '/v2/changes': return { status: 200, data: { changes: [], nextCursor: 0 } };
                case '/v1/account/saved-secrets/resources/materials':
                    expect(config?.headers?.Authorization === `Bearer ${token}`).toBe(true);
                    return { status: 200, data: { resources: [resource] } };
                default: throw new Error(`Unexpected Home read: ${new URL(String(url)).pathname}`);
            }
        });
        const verify = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
        let runtime: ResolvedExecutablePluginRuntimeRegistry | undefined;
        let prepared: Awaited<ReturnType<typeof prepareRequesterAccountActionContext>> = null;
        try {
            prepared = await prepareRequesterAccountActionContext({
                authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-root', binding: {
                    accountId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 1 },
                    accountEncryptionMode: 'plain', serverIdentityId: 'fixture-home', machineId: 'fixture-machine',
                    installationId: 'fixture-installation', actionId: 'projects.context.update', requestId: 'fixture-request',
                    requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'fixture-machine' },
                } }),
                purpose: { kind: 'external_action' }, machineId: 'fixture-machine', installationId: 'fixture-installation',
                installationPrivateKey: nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(31)).secretKey,
                serverId: 'fixture-profile', serverIdentityId: 'fixture-home', serverHttpBaseUrl: 'https://resource-home.test',
                ownCredentials: { token, encryption: null, credentialProvenance: 'stored_session' },
                isCurrent: async () => !ingress.signal.aborted, isRetainedCustodyCurrent: async () => true, signal: ingress.signal,
                createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }),
            });
            const requester = readRequesterAccountActionContext(prepared?.authorization);
            if (!prepared || !requester) throw new Error('Missing admitted requester');
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                contributes: await resolveScopedDynamicResourceFixtureContributes(happyHomeDir),
                ...(requesterCollection ? { accountStorageDependencies: {
                    readCredentials: async () => ({ token: 'daemon-installed-account', encryption: null }),
                    resolveAccountScopeKey: () => 'daemon-installed-account',
                    resolveBaseUrl: () => 'https://installed-home.test',
                    http: {
                        async get() { throw new Error('Expected the sharing endpoint'); },
                        async post(url, _body, config) {
                            const authorization = (config.headers as Record<string, string>).Authorization;
                            collectionRequests.push({ url, asRequester: authorization === `Bearer ${token}` });
                            return { status: 200, data: {
                                ownerAccountId: 'connection-owner', pluginId: PLUGIN_ID,
                                collectionId: REQUESTER_COLLECTION.id, rowId: 'connection-1',
                                access: 'view', encryptionMode: 'plain', encryptedDataKey: null,
                                row: { rowId: 'connection-1', revision: 1, content: { t: 'plain', v: {} },
                                    projection: { id: 'connection-1', title: 'Shared connection' } },
                            } };
                        },
                    },
                } } : {}),
            });
            const request = { expectedCallerOccurrenceId: requirePluginOccurrenceId(runtime, PLUGIN_ID),
                callerPluginId: PLUGIN_ID, resourceId: 'live-status', requesterAccountId: accountId,
                context: { kind: 'surface' as const, mountInstanceKey: 'requester-custody', launchInput: null } };
            const requesterContext = { approvalContext: { surface: 'ui' as const, signal: ingress.signal,
                externalActionExecutionAuthorization: prepared.authorization } };
            const admissions = verify.mock.calls.length;
            expect(admissions).toBeGreaterThan(0);
            await runtime.openUiResourceWatch!({ ...request, subscriptionId: 'original', requesterContext });
            await expect(runtime.openUiResourceWatch!({ ...request, subscriptionId: 'foreign',
                requesterAccountId: 'another-account', requesterContext }))
                .rejects.toMatchObject({ code: 'plugin_resource_demand_unavailable' });
            await expect(runtime.openUiResourceWatch!({ ...request, subscriptionId: 'foreign',
                requesterAccountId: 'another-account', requesterContext,
                context: { ...request.context, mountInstanceKey: 'foreign-custody' },
            })).rejects.toMatchObject({ code: 'plugin_resource_demand_unavailable' });
            ingress.abort();
            await prepared.dispose();
            expect(control().producerSignal?.aborted).toBe(false);
            // Read through the live producer after ingress cleanup, including its private SDK service.
            const value = await runtime.readUiResource!(request);
            expect(JSON.parse(new TextDecoder().decode(value.bytes))).toEqual({
                accountId,
                ...(requesterCollection ? { connection: 'Shared connection' } : { usesRequesterMaterial: true }),
            });
            if (requesterCollection) {
                expect(collectionRequests.length).toBeGreaterThan(0);
                for (const request of collectionRequests) {
                    expect(request).toEqual({
                        url: 'https://resource-home.test' + PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.get,
                        asRequester: true,
                    });
                }
            }
            expect(verify.mock.calls).toHaveLength(admissions);
            expect(control().factoryCreations).toBe(1);
            expect(runtime.closeUiResourceWatch!({ callerPluginId: PLUGIN_ID, requesterAccountId: accountId,
                subscriptionId: 'original' })).toBe(true);
            expect(control().producerSignal?.aborted).toBe(true);
            await vi.waitFor(async () => {
                const release = (() => {
                    try { return requester.retain(); }
                    catch (error) {
                        expect(error).toMatchObject({ errorCode: 'requester_account_context_unavailable' });
                        return null;
                    }
                })();
                if (release) await release();
                expect(release).toBeNull();
            });
        } finally {
            ingress.abort();
            await runtime?.dispose();
            await prepared?.dispose();
            await channel.close();
            reads.mockRestore();
            verify.mockRestore();
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it.each([false, true])('preserves a cold registered context factory through the daemon Resource consumer (watch first: %s)', async watchFirst => {
        const { happyHomeDir, pluginRoot } = await seedFixture({ dormantAction: true, contextProducer: true });
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            runtime = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir,
                contributes: await resolveScopedDynamicResourceFixtureContributes(happyHomeDir) });
            expect(runtime.activatedPluginIds.has(PLUGIN_ID)).toBe(false);
            expect(globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__).toBeUndefined();
            const request = { expectedCallerOccurrenceId: requirePluginOccurrenceId(runtime, PLUGIN_ID),
                callerPluginId: PLUGIN_ID, resourceId: 'live-status',
                context: { kind: 'surface' as const, mountInstanceKey: 'factory-consumer', launchInput: null } };
            if (watchFirst) await runtime.openUiResourceWatch?.({ ...request, subscriptionId: 'factory-watch' });
            const value = await runtime.readUiResource?.(request);
            expect(new TextDecoder().decode(value?.bytes)).toBe(JSON.stringify({ revision: 0 }));
            expect(control().factoryCreations).toBe(1);
            if (watchFirst) {
                expect(control().producerSignal?.aborted).toBe(false);
                expect(control().producerDisposals ?? 0).toBe(0);
                expect(runtime.closeUiResourceWatch?.({ callerPluginId: PLUGIN_ID, subscriptionId: 'factory-watch' })).toBe(true);
            }
            expect(control().producerSignal?.aborted).toBe(true);
            await vi.waitFor(() => expect(control().producerDisposals).toBe(1));
        } finally {
            await runtime?.dispose();
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it.each([false, true])('describes and reads a dormant external dynamic Resource from its first demanded Action (scoped replacement: %s)', async (scopedReplacement) => {
        const { happyHomeDir, pluginRoot } = await seedFixture({ dormantAction: true });
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        let firstRuntime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        let peer: Awaited<ReturnType<typeof seedScopedDynamicResourcePeerFixture>> | null = null;
        try {
            if (scopedReplacement) peer = await seedScopedDynamicResourcePeerFixture(happyHomeDir);
            const contributes = await resolveScopedDynamicResourceFixtureContributes(happyHomeDir);
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir, contributes,
            });
            expect(runtime.activatedPluginIds.has(PLUGIN_ID)).toBe(false);
            expect(globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__).toBeUndefined();
            if (scopedReplacement) {
                firstRuntime = runtime;
                const occurrenceId = firstRuntime.readPluginOccurrenceId?.(PLUGIN_ID);
                const sourceCustody = firstRuntime.readPluginSourceCustody?.(PLUGIN_ID);
                if (!occurrenceId || !sourceCustody) throw new Error('Expected source-admitted dormant occurrence');
                expect(firstRuntime.retainPluginActivationComponent?.(PLUGIN_ID) ?? null).toBeNull();
                runtime = await resolveExecutablePluginRuntimeRegistry({
                    happyHomeDir, contributes, pluginIds: [PEER_PLUGIN_ID],
                    servingPluginOccurrences: new Map([[PLUGIN_ID, { occurrenceId, sourceCustody }]]),
                });
                expect(runtime.readPluginOccurrenceId?.(PLUGIN_ID)).toBe(occurrenceId);
                expect(runtime.activatedPluginIds.has(PLUGIN_ID)).toBe(false);
                expect(globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__).toBeUndefined();
            }
            const invoke = () => executeContributedAction({
                runtimeRegistry: runtime!,
                actionId: buildQualifiedPluginContributionKey({ pluginId: PLUGIN_ID, localId: 'inspect' }),
                input: {}, context: { surface: 'cli' },
            });
            const value = JSON.stringify({ revision: 0 });
            const first = await invoke();
            expect(first).toEqual({
                matched: true, result: { ok: true, result: { size: new TextEncoder().encode(value).byteLength, value } },
            });
            expect(runtime.activatedPluginIds.has(PLUGIN_ID)).toBe(true);
            await expect(invoke()).resolves.toEqual({
                matched: true, result: { ok: true, result: { size: new TextEncoder().encode(value).byteLength, value } },
            });
        } finally {
            await runtime?.dispose();
            await firstRuntime?.dispose();
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
            if (peer) await rm(peer.pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('preserves a refused Resource producer reason through public registration and the daemon RPC', async () => {
        const { happyHomeDir, pluginRoot } = await seedFixture({ admissionFailure: 'plugin_collection_contract_conflict' });
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir, contributes: await resolveScopedDynamicResourceFixtureContributes(happyHomeDir),
            });
            const handlers = new Map<string, RpcHandler>();
            const registrar: RpcHandlerRegistrar = { registerHandler: (method, handler) => { handlers.set(method, handler); } };
            registerDaemonContributionRegistryProjectionHandler(registrar, { resolveRuntimeRegistry: async () => runtime! });
            const response = DaemonPluginUiResourceReadResponseSchema.parse(await handlers.get(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)!({
                machineId: 'machine-resource-test',
                expectedCallerOccurrenceId: requirePluginOccurrenceId(runtime, PLUGIN_ID),
                callerPluginId: PLUGIN_ID, resource: { pluginId: PLUGIN_ID, localId: 'live-status' },
            }));
            expect(response).toEqual({ ok: false, code: 'plugin_collection_contract_conflict', reason: 'unavailable' });
            await expect(runtime.readUiResource?.({
                expectedCallerOccurrenceId: requirePluginOccurrenceId(runtime, PLUGIN_ID), callerPluginId: PLUGIN_ID, resourceId: 'style-guide',
            })).resolves.toMatchObject({ bytes: new Uint8Array(Buffer.from('# Style guide\n')) });
        } finally {
            await runtime?.dispose();
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);
    it('admits a public-author Coach finding Resource and Action and retires their occurrence', async () => {
        const { happyHomeDir, pluginRoot } = await seedFixture({ usageCoach: 'valid' });
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                contributes: await resolveScopedDynamicResourceFixtureContributes(happyHomeDir),
            });
            const expectedCallerOccurrenceId = requirePluginOccurrenceId(runtime, PLUGIN_ID);
            const request = { expectedCallerOccurrenceId, callerPluginId: PLUGIN_ID, resourceId: 'findings' };
            const resource = await runtime.readUiResource?.(request);
            const finding = UsageCoachFindingSchema.parse(JSON.parse(new TextDecoder().decode(resource?.bytes)));
            expect(finding).toMatchObject({ detectorId: 'repeated_file_reads', currentness: 'current',
                evidence: [{ kind: 'file_read', id: 'read-one' }, { kind: 'file_read', id: 'read-two' }],
                measurements: [{ metric: 'unchanged_reads', value: 1, unit: 'count' }] });
            const invoke = (surface: 'cli' | 'ui') => runtime!.targetActionInvocations!.invoke({
                ...inspectAction, surface, input: {},
            });
            const action = await invoke('cli');
            expect(action.status).toBe('executed');
            if (action.status !== 'executed') throw new Error(JSON.stringify(action));
            expect(UsageCoachFindingSchema.parse(action.value)).toEqual(finding);
            await expect(invoke('ui')).resolves.toMatchObject({ status: 'unavailable' });
            await expect(runtime.readUiResource?.({ ...request, expectedCallerOccurrenceId: 'retired-occurrence' }))
                .rejects.toMatchObject({ code: 'plugin_generation_stale' });
            await runtime.dispose();
            await expect(runtime.readUiResource?.(request)).rejects.toMatchObject({ code: 'plugin_generation_stale' });
            await expect(invoke('cli')).resolves.toMatchObject({ status: 'unavailable' });
        } finally {
            await runtime?.dispose();
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('refuses a current Coach finding without an observation time on both public carriers', async () => {
        const { happyHomeDir, pluginRoot } = await seedFixture({ usageCoach: 'invalid' });
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                contributes: await resolveScopedDynamicResourceFixtureContributes(happyHomeDir),
            });
            const expectedCallerOccurrenceId = requirePluginOccurrenceId(runtime, PLUGIN_ID);
            const [resource, action] = await Promise.allSettled([
                runtime.readUiResource?.({ expectedCallerOccurrenceId, callerPluginId: PLUGIN_ID, resourceId: 'findings' }),
                runtime.targetActionInvocations!.invoke({ ...inspectAction, surface: 'cli', input: {} }),
            ]);
            expect(resource).toMatchObject({ status: 'rejected', reason: { code: 'plugin_resource_producer_invalid' } });
            expect(action).toMatchObject({ status: 'fulfilled', value: { status: 'invalid', code: 'plugin_action_result_schema_invalid' } });
        } finally {
            await runtime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('reads an input type through its declared real Resource and refuses malformed or substituted reads', async () => {
        const { happyHomeDir, pluginRoot } = await seedFixture({ inputType: true });
        const controller = createPluginReloadController({ resolveRuntimeRegistry: async () =>
            resolveExecutablePluginRuntimeRegistry({ happyHomeDir,
                contributes: await resolveScopedDynamicResourceFixtureContributes(happyHomeDir) }) });
        try {
            const initial = await controller.acquireRuntimeRegistry();
            await initial.release();
            const deps = createCommittedInputTypeDeps({ acquireRuntimeRegistryLease: () =>
                acquireAuthoritativePluginRuntimeRegistryLease({ controller }) });
            const context = { surface: 'agent' as const, authority: 'account_automation' as const };
            const type = await deps.resolveInputType!({ pluginId: PLUGIN_ID, localId: 'repository' }, context);
            expect(type?.definition.semantic).toBe('repository');
            if (!type) throw new Error('Expected serving input type');
            const resource = { pluginId: PLUGIN_ID, localId: 'live-status' };
            const choices = [{ value: { repositoryId: 'repository-one' }, label: 'One' }];
            control().publish(JSON.stringify(choices));
            const runtime = await controller.acquireRuntimeRegistry();
            try {
                const invoke = (repositoryId: string) => runtime.registry.targetActionInvocations!.invoke({
                    pluginId: PLUGIN_ID, localId: 'choose-repository', surface: 'cli', input: { repository: { repositoryId } },
                });
                expect(await invoke('not-admitted')).toMatchObject({ status: 'invalid', code: 'input_type_option_invalid' });
                expect(control().inputTypeActionInvocations).toBeUndefined();
                expect(await invoke('repository-one')).toMatchObject({ status: 'executed', value: { accepted: true } });
                expect(control().inputTypeActionInvocations).toBe(1);
            } finally { await runtime.release(); }
            await expect(deps.readInputTypeResource!({ type, resource, context })).resolves.toEqual(choices);
            const pages: unknown[] = [];
            control().readQuery = query => {
                pages.push(query);
                const cursor = query && typeof query === 'object' && 'cursor' in query ? query.cursor : undefined;
                return JSON.stringify(cursor === 'repositories-next'
                    ? { options: [{ value: { repositoryId: 'repository-two' }, label: 'Two' }] }
                    : { options: choices, nextCursor: 'repositories-next' });
            };
            const pagedRuntime = await controller.acquireRuntimeRegistry();
            try {
                await expect(pagedRuntime.registry.targetActionInvocations!.invoke({ pluginId: PLUGIN_ID,
                    localId: 'choose-repository', surface: 'cli', input: { repository: { repositoryId: 'repository-two' } } }))
                    .resolves.toMatchObject({ status: 'executed', value: { accepted: true } });
                expect(pages).toMatchObject([{ fieldPath: 'repository', draftInput: { repository: { repositoryId: 'repository-two' } } },
                    { fieldPath: 'repository', cursor: 'repositories-next' }]);
            } finally { await pagedRuntime.release(); delete control().readQuery; }

            control().readQuery = () => { throw new PluginError({ code: 'deployment_access_denied', details: { phase: 'link' } }); };
            try {
                await expect(deps.readInputTypeResource!({ type, resource, context,
                    query: { fieldPath: 'repository', draftInput: { account: 'denied' } } }))
                    .resolves.toMatchObject({ ok: false, errorCode: 'deployment_access_denied', details: { phase: 'link' } });
            } finally { delete control().readQuery; }

            await expect(deps.readInputTypeResource!({ type, resource: { pluginId: PLUGIN_ID, localId: 'style-guide' },
                context })).resolves.toMatchObject({ ok: false, errorCode: 'input_type_options_unavailable' });
            control().publish('not JSON');
            await expect(deps.readInputTypeResource!({ type, resource, context }))
                .resolves.toMatchObject({ ok: false, errorCode: 'input_type_options_invalid' });
        } finally {
            await controller.shutdown();
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);
    it('keeps the bundled Channels dynamic Resource declaration cold when external install activation is scoped', async () => {
        const { happyHomeDir, pluginRoot } = await seedFixture();
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;

        try {
            const fullContributes = await resolveMergedContributionRegistry({ happyHomeDir });
            expect(fullContributes.resources).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    pluginId: BUNDLED_CHANNELS_PLUGIN_ID,
                    definition: expect.objectContaining({
                        id: 'connections-v1',
                        source: 'dynamic',
                    }),
                }),
            ]));
            // Candidate reloads retain the full catalog, but this focused
            // fixture needs only the unrelated bundled declaration and its
            // target alongside the external plugin being installed.
            const externalContributes = await resolveScopedDynamicResourceFixtureContributes(happyHomeDir);
            const contributes = createResolvedContributionRegistry({
                ...externalContributes,
                activationTargets: Object.freeze([
                    ...externalContributes.activationTargets,
                    ...fullContributes.activationTargets.filter((target) => (
                        target.pluginId === BUNDLED_CHANNELS_PLUGIN_ID
                    )),
                ]),
                resources: Object.freeze([
                    ...externalContributes.resources,
                    ...fullContributes.resources.filter((resource) => (
                        resource.pluginId === BUNDLED_CHANNELS_PLUGIN_ID
                    )),
                ]),
            });
            const baseGenerationAuthority = await readCurrentCommittedPluginGenerations(
                resolvePluginStorePaths({ happyHomeDir }),
                {},
            );
            if (!baseGenerationAuthority) {
                throw new Error('Expected the committed external fixture generation');
            }
            const generationAuthority = baseGenerationAuthority;

            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                contributes,
                generationAuthority,
                pluginIds: [PLUGIN_ID],
                accountStorageDependencies: {
                    readCredentials: async () => ({ token: 'bundled-resource-token', encryption: null }),
                    isCurrentAccount: () => true,
                    resolveAccountScopeKey: () => 'bundled-resource-account',
                    resolveBaseUrl: () => 'https://data.example.test',
                    resolveAccountEncryptionCurrentness: async () => ({
                        mode: 'plain' as const,
                        version: 1,
                        signingKeyFingerprint: null,
                        contentKeyFingerprint: null,
                        updatedAt: 1,
                        recipientEnvelopeReadiness: { status: 'unavailable' as const, reason: 'plain_account' as const },
                    }),
                    http: {
                        async get(url) {
                            if (url.endsWith('/v1/account/encryption')) {
                                return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                            }
                            return { status: 200, data: { status: 'absent' } };
                        },
                        async post(url) {
                            if (url.endsWith('/v1/plugins/data/query')) {
                                return { status: 200, data: { rows: [], changeCursor: 0 } };
                            }
                            throw new Error(`Bundled activation should not issue Account Data mutation: ${url}`);
                        },
                    },
                },
            });

            expect(runtime.activatedPluginIds).toEqual(new Set([PLUGIN_ID]));
            expect(runtime.activatedPluginIds.has('happier.agent.auggie')).toBe(false);
            expect(runtime.getPluginUiResourceCapability?.(BUNDLED_CHANNELS_PLUGIN_ID)).toEqual({
                readable: false,
                dynamic: false,
            });
        } finally {
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await runtime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('keeps unrelated dynamic Resource producers cold for a scoped external install', async () => {
        const { happyHomeDir, pluginRoot } = await seedFixture();
        let peer: Awaited<ReturnType<typeof seedScopedDynamicResourcePeerFixture>> | null = null;
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;

        try {
            peer = await seedScopedDynamicResourcePeerFixture(happyHomeDir);
            const contributes = await resolveScopedDynamicResourceFixtureContributes(happyHomeDir);
            const generationAuthority = await readCurrentCommittedPluginGenerations(
                resolvePluginStorePaths({ happyHomeDir }),
                {},
            );
            if (!generationAuthority) {
                throw new Error('Expected committed dynamic Resource fixture generations');
            }

            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                contributes,
                generationAuthority,
                pluginIds: [PLUGIN_ID],
            });

            expect(runtime.activatedPluginIds).toEqual(new Set([PLUGIN_ID]));
            const resource = await runtime.readUiResource?.({
                expectedCallerOccurrenceId: requirePluginOccurrenceId(runtime, PLUGIN_ID),
                callerPluginId: PLUGIN_ID,
                resourceId: 'live-status',
            });
            expect(new TextDecoder().decode(resource?.bytes)).toEqual(JSON.stringify({ revision: 0 }));
            await expect(readFile(peer.activationLogPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
            expect(runtime.getPluginUiResourceCapability?.(PEER_PLUGIN_ID)).toEqual({
                readable: false,
                dynamic: false,
            });
        } finally {
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await runtime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
            if (peer) await rm(peer.pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it.each([
        { activationFailure: false, cold: false },
        { activationFailure: true, cold: false },
        { activationFailure: true, cold: true },
    ])('records a missing dynamic producer activation refusal once while a healthy peer keeps serving ($activationFailure, $cold)', async ({ activationFailure, cold }) => {
        const { happyHomeDir, pluginRoot } = await seedFixture({
            registerDynamicProducer: false, activationFailure, dormantAction: cold,
        });
        const warning = vi.spyOn(logger, 'warnLocalFile');
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        let controller: ReturnType<typeof createPluginReloadController> | null = null;
        let lease: Awaited<ReturnType<ReturnType<typeof createPluginReloadController>['acquireRuntimeRegistry']>> | null = null;
        let peer: Awaited<ReturnType<typeof seedScopedDynamicResourcePeerFixture>> | null = null;
        try {
            peer = await seedScopedDynamicResourcePeerFixture(happyHomeDir);
            const contributes = await resolveScopedDynamicResourceFixtureContributes(happyHomeDir);
            const generationAuthority = await readCurrentCommittedPluginGenerations(
                resolvePluginStorePaths({ happyHomeDir }),
                {},
            );
            if (!generationAuthority) {
                throw new Error('Expected committed dynamic Resource fixture generation');
            }

            controller = createPluginReloadController({
                resolveRuntimeRegistry: async () => await resolveExecutablePluginRuntimeRegistry({
                    happyHomeDir,
                    contributes,
                    generationAuthority,
                    ...(!cold ? { pluginIds: [PLUGIN_ID, PEER_PLUGIN_ID] } : {}),
                }),
            });
            // A plugin-local refusal must not reject registry publication.
            lease = await controller.acquireRuntimeRegistry();
            runtime = lease.registry;
            expect(controller.getState().activeRegistry).toBe(runtime);
            if (cold) {
                expect(runtime.targetActivationFacts?.some(fact => fact.pluginId === PLUGIN_ID)).toBe(false);
            }
            const request = {
                expectedCallerOccurrenceId: requirePluginOccurrenceId(runtime, PLUGIN_ID),
                callerPluginId: PLUGIN_ID,
                resourceId: 'live-status',
            };
            await expect(runtime.readUiResource?.(request))
                .rejects.toMatchObject({ code: 'plugin_resource_producer_unavailable' });
            expect(runtime.activatedPluginIds.has(PLUGIN_ID)).toBe(false);
            expect(runtime.targetActivationFacts).toEqual(expect.arrayContaining([
                expect.objectContaining({ pluginId: PLUGIN_ID, status: 'unavailable', bound: [] }),
            ]));
            expect(runtime.pluginDiagnosticsByPluginId[PLUGIN_ID]).not.toHaveLength(0);
            if (activationFailure) {
                expect(runtime.pluginDiagnosticsByPluginId[PLUGIN_ID]).toEqual(expect.arrayContaining([
                    expect.objectContaining({ message: expect.stringContaining('Resource fixture activation refused') }),
                ]));
            }
            const subsequentCode = cold ? 'plugin_generation_stale' : 'plugin_resource_producer_unavailable';
            await expect(runtime.readUiResource?.(request)).rejects.toMatchObject({ code: subsequentCode });
            await expect(runtime.openUiResourceWatch?.({ ...request, subscriptionId: 'missing-producer' }))
                .rejects.toMatchObject({ code: subsequentCode });
            const refusals = warning.mock.calls.filter(([message, fields]) => (
                message === '[PLUGIN RUNTIME] Activation refused'
                && typeof fields === 'object' && fields !== null && 'pluginId' in fields && fields.pluginId === PLUGIN_ID
            ));
            expect(refusals).toEqual([[
                '[PLUGIN RUNTIME] Activation refused',
                expect.objectContaining({
                    pluginId: PLUGIN_ID,
                    occurrenceId: request.expectedCallerOccurrenceId,
                    required: expect.arrayContaining([{ family: 'resources', localId: 'live-status' }]),
                    bound: [],
                    diagnostics: expect.arrayContaining([expect.objectContaining({
                        code: 'plugin_activation_failed',
                        ...(activationFailure ? { cause: { code: 'PLUGIN_ACTIVATION_THROW', phase: 'activate', retryable: false } } : {}),
                    })]),
                }),
            ]]);
            const resource = await runtime.readUiResource?.({
                expectedCallerOccurrenceId: requirePluginOccurrenceId(runtime, PEER_PLUGIN_ID),
                callerPluginId: PEER_PLUGIN_ID,
                resourceId: PEER_RESOURCE_ID,
            });
            expect(new TextDecoder().decode(resource?.bytes)).toEqual(JSON.stringify({ producer: 'peer' }));
        } finally {
            warning.mockRestore();
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await lease?.release();
            await controller?.shutdown();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
            if (peer) await rm(peer.pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('reuses a retained dynamic Resource producer for a scoped external replacement', async () => {
        const { happyHomeDir, pluginRoot } = await seedFixture();
        let peer: Awaited<ReturnType<typeof seedScopedDynamicResourcePeerFixture>> | null = null;
        let firstRuntime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        let secondRuntime: ResolvedExecutablePluginRuntimeRegistry | null = null;

        try {
            peer = await seedScopedDynamicResourcePeerFixture(happyHomeDir);
            const contributes = await resolveScopedDynamicResourceFixtureContributes(happyHomeDir);
            const generationAuthority = await readCurrentCommittedPluginGenerations(
                resolvePluginStorePaths({ happyHomeDir }),
                {},
            );
            if (!generationAuthority) {
                throw new Error('Expected committed dynamic Resource fixture generations');
            }
            firstRuntime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                contributes,
                generationAuthority,
                pluginIds: [PLUGIN_ID, PEER_PLUGIN_ID],
            });
            const retainedPeerComponent = firstRuntime.retainPluginActivationComponent?.(PEER_PLUGIN_ID) ?? null;
            const retainedActivationRegistryLeases = retainedPeerComponent ? [retainedPeerComponent] : [];
            expect(retainedActivationRegistryLeases).toHaveLength(1);
            expect([...retainedActivationRegistryLeases[0]!.pluginIds]).toEqual([PEER_PLUGIN_ID]);

            secondRuntime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                contributes,
                generationAuthority,
                pluginIds: [PLUGIN_ID],
                retainedActivationRegistryLeases,
            });

            expect(secondRuntime.activatedPluginIds).toEqual(new Set([
                PLUGIN_ID,
                PEER_PLUGIN_ID,
            ]));
            expect(await readFile(peer.activationLogPath, 'utf8')).toBe('activate\n');
            const resource = await secondRuntime.readUiResource?.({
                expectedCallerOccurrenceId: requirePluginOccurrenceId(secondRuntime, PEER_PLUGIN_ID),
                callerPluginId: PEER_PLUGIN_ID,
                resourceId: PEER_RESOURCE_ID,
            });
            expect(new TextDecoder().decode(resource?.bytes)).toEqual(JSON.stringify({ producer: 'peer' }));
        } finally {
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await secondRuntime?.dispose();
            await firstRuntime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
            if (peer) await rm(peer.pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it.each([
        { access: 'required', storageAvailable: true },
        { access: 'selected', storageAvailable: true },
        { access: 'unselected', storageAvailable: false },
    ] as const)('binds Account storage for $access Resource HostAccess', async ({ access, storageAvailable }) => {
        const { happyHomeDir, pluginRoot } = await seedFixture(access === 'required'
            ? { accountStorage: true }
            : { optionalAccountStorage: access });
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        const accountDataRequests: string[] = [];
        const currentAccountChecks: string[] = [];
        const resolveAccountEncryptionCurrentness = vi.fn(async () => ({
            mode: 'plain' as const,
            version: 1,
            signingKeyFingerprint: null,
            contentKeyFingerprint: null,
            updatedAt: 1,
            recipientEnvelopeReadiness: { status: 'unavailable' as const, reason: 'plain_account' as const },
        }));
        try {
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                contributes: await resolveScopedDynamicResourceFixtureContributes(happyHomeDir),
                pluginIds: [PLUGIN_ID],
                accountStorageDependencies: {
                    readCredentials: async () => ({ token: 'resource-account-token', encryption: null }),
                    isCurrentAccount: (credentials) => {
                        currentAccountChecks.push(credentials.token);
                        return credentials.token === 'resource-account-token';
                    },
                    resolveAccountScopeKey: () => 'resource-account-scope',
                    resolveBaseUrl: () => 'https://data.example.test',
                    resolveAccountEncryptionCurrentness,
                    http: {
                        async get(url) {
                            accountDataRequests.push(url);
                            if (url.includes('/v1/account/plugin-storage/')) {
                                return {
                                    status: 200,
                                    data: {
                                        status: 'present',
                                        revision: 1,
                                        content: {
                                            t: 'plain',
                                            v: {
                                                v: 1,
                                                values: {
                                                    status: { version: 1, value: 'ready' },
                                                },
                                            },
                                        },
                                    },
                                };
                            }
                            throw new Error(`Unexpected Account Data GET: ${url}`);
                        },
                        async post() {
                            throw new Error('Resource callback should not mutate Account KV');
                        },
                    },
                },
            });
            const expectedCallerOccurrenceId = requirePluginOccurrenceId(runtime, PLUGIN_ID);
            const read = await runtime.readUiResource?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                resourceId: 'live-status',
            });
            expect.soft(new TextDecoder().decode(read?.bytes)).toEqual(JSON.stringify({
                account: storageAvailable ? 'ready' : null,
            }));
            const opened = await runtime.openUiResourceWatch?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                subscriptionId: 'account-surface',
                resourceId: 'live-status',
            });
            expect(opened).toMatchObject({ subscriptionId: 'account-surface' });
            expect.soft(control().observedAccountStorage).toBe(storageAvailable);
            if (storageAvailable) {
                expect(resolveAccountEncryptionCurrentness).toHaveBeenCalled();
                expect(accountDataRequests).not.toHaveLength(0);
                expect(accountDataRequests.every((url) => url.includes('/v1/account/plugin-storage/'))).toBe(true);
                expect(currentAccountChecks).toContain('resource-account-token');
            } else {
                expect(accountDataRequests).toEqual([]);
            }
        } finally {
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await runtime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('uses exact server Session proof for production UI reads and watches', async () => {
        const { happyHomeDir, pluginRoot } = await seedFixture({ sessionScoped: true });
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        const resolveSessionResourceAccess = vi.fn<ResolveSessionResourceAccess>(async (input) => ({
            accountId: input.accountId,
            throughCursor: 2,
            status: 'available',
        }));
        try {
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                resolveSessionResourceAccess,
            });
            expect(runtime.applyResourceSessionAccessWitness).toBeTypeOf('function');
            runtime.applyResourceSessionAccessWitness?.({
                accountId: 'account-a',
                witness: { v: 1, throughCursor: 1, entries: [] },
            });
            const expectedCallerOccurrenceId = requirePluginOccurrenceId(runtime, PLUGIN_ID);

            const read = await runtime.readUiResource?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                resourceId: 'live-status',
                context: { kind: 'session', sessionId: 'session-a' },
            });
            expect(new TextDecoder().decode(read?.bytes)).toEqual(JSON.stringify({ sessionId: 'session-a' }));

            const opened = await runtime.openUiResourceWatch?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                subscriptionId: 'session-surface',
                resourceId: 'live-status',
                context: { kind: 'session', sessionId: 'session-a' },
            });
            expect(opened).toMatchObject({ subscriptionId: 'session-surface', digest: expect.any(String) });
            expect(resolveSessionResourceAccess).toHaveBeenCalledTimes(2);
            expect(resolveSessionResourceAccess).toHaveBeenNthCalledWith(1, {
                accountId: 'account-a',
                sessionId: 'session-a',
                signal: expect.any(AbortSignal),
            });
            expect(resolveSessionResourceAccess).toHaveBeenNthCalledWith(2, {
                accountId: 'account-a',
                sessionId: 'session-a',
                signal: expect.any(AbortSignal),
            });
        } finally {
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await runtime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('delivers a real producer invalidation to a parked host poll and serves the admitted snapshot', async () => {
        const { happyHomeDir, pluginRoot } = await seedFixture();
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            runtime = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir });
            expect(runtime.pluginDiagnosticsByPluginId[PLUGIN_ID]).toEqual([]);
            const expectedCallerOccurrenceId = requirePluginOccurrenceId(runtime, PLUGIN_ID);

            const opened = await runtime.openUiResourceWatch?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                subscriptionId: 'surface-1',
                resourceId: 'live-status',
            });
            expect(opened).toMatchObject({ subscriptionId: 'surface-1', digest: expect.any(String) });

            const polled = runtime.pollUiResourceWatch?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                subscriptionId: 'surface-1',
                waitMs: 5_000,
            });
            control().publish(JSON.stringify({ revision: 1 }));
            await expect(polled).resolves.toMatchObject({
                status: 'event',
                event: { kind: 'invalidated', subscriptionId: 'surface-1' },
            });

            const readsAfterInvalidation = control().dynamicReads;
            expect(readsAfterInvalidation).toBeGreaterThan(0);
            // The owner settled the invalidation before waking the UI.
            const reread = await runtime.readUiResource?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                resourceId: 'live-status',
            });
            expect(new TextDecoder().decode(reread?.bytes)).toEqual(JSON.stringify({ revision: 1 }));
            expect(control().dynamicReads).toBe(readsAfterInvalidation);

            expect(runtime.closeUiResourceWatch?.({
                callerPluginId: PLUGIN_ID,
                subscriptionId: 'surface-1',
            })).toBe(true);
        } finally {
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await runtime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('converges a late mount that subscribes after the bytes already moved', async () => {
        // Resynchronization for a surface that mounts after the change: the
        // awaited establishment reads the current baseline, while the first poll
        // still carries the re-read instruction immediately rather than parking.
        // A silent stale view is what this refutes.
        const { happyHomeDir, pluginRoot } = await seedFixture();
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            runtime = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir });
            const expectedCallerOccurrenceId = requirePluginOccurrenceId(runtime, PLUGIN_ID);
            // Startup activation registers the producer but does not eagerly
            // observe its bytes. Establish the real old client baseline before
            // moving them; otherwise the first demanded value is already 9.
            const previous = await runtime.readUiResource?.({ expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID, resourceId: 'live-status' });
            expect(new TextDecoder().decode(previous?.bytes)).toBe(JSON.stringify({ revision: 0 }));
            control().publish(JSON.stringify({ revision: 9 }));

            const opened = await runtime.openUiResourceWatch?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                subscriptionId: 'late-surface',
                resourceId: 'live-status',
            });
            const polled = await runtime.pollUiResourceWatch?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                subscriptionId: 'late-surface',
                waitMs: 5_000,
            });
            expect(polled).toMatchObject({ status: 'event', event: { kind: 'invalidated' } });
            const currentDigest = polled?.status === 'event' && polled.event.kind === 'invalidated'
                ? polled.event.digest
                : null;
            expect(currentDigest).toEqual(opened?.digest);

            const reread = await runtime.readUiResource?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                resourceId: 'live-status',
            });
            expect(reread?.digest).toEqual(currentDigest);
            expect(new TextDecoder().decode(reread?.bytes)).toEqual(JSON.stringify({ revision: 9 }));
        } finally {
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await runtime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('reads the packaged resource in the same plugin and refuses to advertise a watch for it', async () => {
        const { happyHomeDir, pluginRoot } = await seedFixture();
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            runtime = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir });
            const expectedCallerOccurrenceId = requirePluginOccurrenceId(runtime, PLUGIN_ID);
            const packaged = await runtime.readUiResource?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                resourceId: 'style-guide',
            });
            expect(new TextDecoder().decode(packaged?.bytes)).toEqual('# Style guide\n');

            await expect(runtime.openUiResourceWatch?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                subscriptionId: 'surface-packaged',
                resourceId: 'style-guide',
            })).rejects.toMatchObject({ code: 'plugin_resource_watch_unavailable' });
        } finally {
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await runtime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('exposes only the Resource owner capability for the current runtime generation', async () => {
        const { happyHomeDir, pluginRoot } = await seedFixture();
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            runtime = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir });

            expect(runtime.getPluginUiResourceCapability?.(PLUGIN_ID)).toEqual({
                readable: true,
                dynamic: true,
            });
            expect(runtime.getPluginUiResourceCapability?.('acme.unknown')).toEqual({
                readable: false,
                dynamic: false,
            });
        } finally {
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await runtime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('contains retired producer callbacks and releases a parked poll when its occurrence is superseded', async () => {
        // Generation replacement must converge, not go silent. The RPC handler
        // that parks this poll holds a runtime-registry lease for its whole
        // duration, so a superseded generation that does not fence its live
        // resource watches cannot be disposed until the poll's own budget
        // expires — the observer sits on a stale view for up to a minute and the
        // old generation's producers stay subscribed behind it.
        const { happyHomeDir, pluginRoot } = await seedFixture();
        let firstRuntime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        let secondRuntime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        let reloadController: ReturnType<typeof createPluginReloadController> | null = null;
        let firstLease: Awaited<ReturnType<ReturnType<typeof createPluginReloadController>['acquireRuntimeRegistry']>> | null = null;
        try {
            const contributes = await resolveScopedDynamicResourceFixtureContributes(happyHomeDir);
            firstRuntime = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir, contributes });
            const expectedCallerOccurrenceId = requirePluginOccurrenceId(firstRuntime, PLUGIN_ID);
            const retiredProducer = control();
            await firstRuntime.openUiResourceWatch?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                subscriptionId: 'surface-1',
                resourceId: 'live-status',
            });
            const invalidateRetiredProducer = retiredProducer.invalidate;
            if (!invalidateRetiredProducer) throw new Error('Expected a live producer observation');
            reloadController = createPluginReloadController({
                resolveRuntimeRegistry: async () => firstRuntime!,
            });
            firstLease = await reloadController.acquireRuntimeRegistry();

            const polled = firstRuntime.pollUiResourceWatch?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                subscriptionId: 'surface-1',
                waitMs: 60_000,
            });

            secondRuntime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                contributes,
                generation: 2,
                stableEventsBroker: firstRuntime.stableEventsBroker,
            });
            await reloadController.adoptPreparedRuntimeRegistry({
                registry: secondRuntime,
                changedPluginIds: [PLUGIN_ID],
                durableRevision: 1,
                runningSessionDisposition: 'retainRunningSessions',
            });

            expect(firstRuntime.readPluginOccurrenceId?.(PLUGIN_ID)).toBeNull();
            // A native producer can retain an invalidation callback after its
            // occurrence loses authority. It must not escape into the daemon
            // or deliver bytes from that retired producer to its successor.
            expect(() => retiredProducer.publish(JSON.stringify({ revision: 'retired' }))).not.toThrow();
            expect(() => invalidateRetiredProducer()).not.toThrow();

            await expect(Promise.race([
                polled,
                new Promise((resolve) => { setTimeout(() => { resolve('still parked'); }, 2_000); }),
            ])).resolves.toMatchObject({
                status: 'event',
                event: { kind: 'error', code: 'stale_surface', diagnostics: ['plugin_generation_stale'] },
            });
            await expect(firstRuntime.readUiResource?.({
                expectedCallerOccurrenceId,
                callerPluginId: PLUGIN_ID,
                resourceId: 'live-status',
            })).rejects.toMatchObject({ code: 'plugin_generation_stale' });
            const currentOccurrenceId = requirePluginOccurrenceId(secondRuntime, PLUGIN_ID);
            expect(currentOccurrenceId).not.toBe(expectedCallerOccurrenceId);
            const current = await secondRuntime.readUiResource?.({
                expectedCallerOccurrenceId: currentOccurrenceId,
                callerPluginId: PLUGIN_ID,
                resourceId: 'live-status',
            });
            expect(new TextDecoder().decode(current?.bytes)).toBe(JSON.stringify({ revision: 0 }));
        } finally {
            delete globalThis.__HAPPIER_LIVE_RESOURCE_FIXTURE__;
            await firstLease?.release();
            await reloadController?.shutdown();
            if (!reloadController) {
                await firstRuntime?.dispose();
                await secondRuntime?.dispose();
            }
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('registers the bundled Channels global Resources before strict owner projection', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-channels-resource-home-'));
        const providerPluginRoot = await mkdtemp(join(tmpdir(), 'happier-channels-resource-provider-'));
        const accountOrigin = 'https://data.example.test';
        const accountHttp = fastify();
        accountHttp.post('*', async (request, reply) => {
            const response = absentAccountPluginAvailabilityHttpResponse(new URL(request.url, accountOrigin).href, request.body);
            if (!response) throw new Error('Unexpected Channels fixture Account request');
            return reply.code(response.status).send(response.data);
        });
        await accountHttp.ready();
        const restoreAccountHttp = installAxiosFastifyAdapter({ app: accountHttp, origin: accountOrigin });
        type AccountDataWireRow = Readonly<{
            rowId: string;
            revision: number;
            content: unknown;
            projection: Readonly<Record<string, unknown>>;
        }>;
        const rowsByCollection = new Map<string, Map<string, AccountDataWireRow>>();
        const subscriptions: Array<Readonly<{
            accountScopeKey: string;
            pluginId: string;
            collectionId: string;
            contractDigest: string;
            listener: (hint: Readonly<{
                accountScopeKey: string;
                kind: 'collection';
                pluginId: string;
                collectionId: string;
                contractDigest: string;
                changeCursor: number;
            }>) => void;
        }>> = [];
        const currentAccountChecks: string[] = [];
        const accountScopeKey = 'channels-resource-account';
        let changeCursor = 0;
        let accountDataAvailable = false;
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        let runtimeLease: Awaited<ReturnType<ReturnType<typeof createPluginReloadController>['acquireRuntimeRegistry']>> | null = null;
        let reloadController: ReturnType<typeof createPluginReloadController> | null = null;
        const readStoredCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({
            token: 'channels-resource-test-token',
            encryption: null,
        });

        const collectionRows = (collectionId: string): Map<string, AccountDataWireRow> => {
            let rows = rowsByCollection.get(collectionId);
            if (!rows) {
                rows = new Map();
                rowsByCollection.set(collectionId, rows);
            }
            return rows;
        };
        const accountStorageDependencies: AccountPluginDataStorageHostDependencies = {
            readCredentials: async () => ({
                token: 'channels-resource-test-token',
                encryption: null,
            }),
            isCurrentAccount: (credentials) => {
                currentAccountChecks.push(credentials.token);
                return credentials.token === 'channels-resource-test-token';
            },
            resolveAccountScopeKey: () => accountScopeKey,
            resolveBaseUrl: () => accountOrigin,
            resolveAccountEncryptionCurrentness: async () => ({
                mode: 'plain' as const,
                version: 1,
                signingKeyFingerprint: null,
                contentKeyFingerprint: null,
                updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'unavailable' as const, reason: 'plain_account' as const },
            }),
            http: {
                async get(url) {
                    if (url.endsWith('/v1/account/encryption')) {
                        return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                    }
                    if (url.includes('/v1/account/plugin-storage/')) {
                        return { status: 200, data: { status: 'absent' } };
                    }
                    throw new Error(`Unexpected Account Data GET: ${url}`);
                },
                async post(url, encodedBody) {
                    // The Account Data host encodes its own request body so a
                    // serializer refusal is identifiable at the serializer; this
                    // physical boundary therefore decodes the wire bytes exactly
                    // as the server would.
                    const body: unknown = JSON.parse(encodedBody);
                    if (!isRecord(body)) throw new Error('Expected an Account Data request object');
                    if (url.endsWith('/v1/plugins/data/get')) {
                        if (typeof body.collectionId !== 'string' || typeof body.rowId !== 'string') {
                            throw new Error('Expected a qualified Account Collection get request');
                        }
                        return {
                            status: 200,
                            data: {
                                row: collectionRows(body.collectionId).get(body.rowId) ?? null,
                            },
                        };
                    }
                    if (url.endsWith('/v1/plugins/data/query')) {
                        if (typeof body.collectionId !== 'string') {
                            throw new Error('Expected a qualified Account Collection query request');
                        }
                        if (!accountDataAvailable) {
                            return { status: 404, data: { error: 'collection_unavailable' } };
                        }
                        const prefix = Array.isArray(body.prefix) && typeof body.prefix[0] === 'string'
                            ? body.prefix[0]
                            : undefined;
                        const rows = [...collectionRows(body.collectionId).values()]
                            .filter((row) => prefix === undefined || row.projection['record-kind'] === prefix)
                            .sort((left, right) => left.rowId.localeCompare(right.rowId));
                        return {
                            status: 200,
                            data: {
                                rows,
                                changeCursor,
                            },
                        };
                    }
                    if (url.endsWith('/v1/plugins/data/mutate')) {
                        const parsed = PluginCollectionMutationRequestV1Schema.safeParse(body);
                        if (!parsed.success) {
                            throw new Error('Expected a qualified Account Collection mutation request');
                        }
                        const request = parsed.data;
                        const rows = collectionRows(request.collectionId);
                        const operations = request.operations;
                        const conflicts = operations.filter((operation) => {
                            const current = rows.get(operation.rowId);
                            if (operation.kind === 'assert' || operation.kind === 'delete') {
                                return typeof operation.expectedRevision !== 'number'
                                    || current?.revision !== operation.expectedRevision;
                            }
                            return operation.expectedRevision === 'absent'
                                ? current !== undefined
                                : typeof operation.expectedRevision !== 'number'
                                    || current?.revision !== operation.expectedRevision;
                        });
                        if (conflicts.length > 0) {
                            return {
                                status: 200,
                                data: {
                                    status: 'conflict',
                                    conflicts: conflicts.map((operation) => ({
                                        rowId: operation.rowId,
                                        revision: rows.get(operation.rowId)?.revision ?? null,
                                        deleted: operation.kind === 'delete',
                                    })),
                                },
                            };
                        }
                        const results = operations.flatMap((operation) => {
                            if (operation.kind === 'assert') return [];
                            const current = rows.get(operation.rowId);
                            const revision = (current?.revision ?? 0) + 1;
                            if (operation.kind === 'delete') {
                                rows.delete(operation.rowId);
                                return [{ rowId: operation.rowId, revision, deleted: true }];
                            }
                            if (!isRecord(operation.content) || !isRecord(operation.projection)) {
                                throw new Error('Expected a canonical Account Collection row payload');
                            }
                            rows.set(operation.rowId, Object.freeze({
                                rowId: operation.rowId,
                                revision,
                                content: operation.content,
                                projection: operation.projection,
                            }));
                            return [{ rowId: operation.rowId, revision, deleted: false }];
                        });
                        changeCursor += 1;
                        for (const subscription of subscriptions) {
                            if (subscription.accountScopeKey === accountScopeKey
                                && subscription.pluginId === request.pluginId
                                && subscription.collectionId === request.collectionId
                                && subscription.contractDigest === request.writerContext.contractDigest) {
                                subscription.listener({
                                    accountScopeKey,
                                    kind: 'collection',
                                    pluginId: request.pluginId,
                                    collectionId: request.collectionId,
                                    contractDigest: request.writerContext.contractDigest,
                                    changeCursor,
                                });
                            }
                        }
                        return { status: 200, data: { status: 'updated', results, changeCursor } };
                    }
                    throw new Error(`Unexpected Account Data POST: ${url}`);
                },
            },
            subscribeChanges(subscription, listener) {
                subscriptions.push(Object.freeze({ ...subscription, listener }));
                return () => {
                    const index = subscriptions.findIndex((entry) => entry.listener === listener);
                    if (index >= 0) subscriptions.splice(index, 1);
                };
            },
        };

        try {
            await mkdir(join(providerPluginRoot, '.happier-plugin'), { recursive: true });
            await mkdir(join(providerPluginRoot, 'src'), { recursive: true });
            await writeFile(join(providerPluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify({
                schemaVersion: 2,
                id: CHANNELS_PROVIDER_FIXTURE_ID,
                version: '1.0.0',
                displayName: 'Channels Resource provider boundary',
                engines: { happier: FIXTURE_HAPPIER_ENGINE },
                runtime: { apiVersion: 1 },
                entrypoints: { development: './src/index.ts' },
                contributes: {
                    actions: [
                        {
                            id: 'resource/prepare-provider',
                            title: 'Set up test conversation provider',
                            scopes: ['global'],
                            surfaces: CHANNELS_PROVIDER_OPERATIONS.setup.declaration.surfaces,
                            execution: { target: 'daemon' },
                            placementBindings: ['commandPalette'],
                            dangerLevel: CHANNELS_PROVIDER_OPERATIONS.setup.declaration.dangerLevel,
                            inputSchema: { type: 'object' },
                            resultSchema: CHANNELS_PROVIDER_OPERATIONS.setup.declaration.resultSchema.jsonSchema,
                        },
                        {
                            id: 'resource/test-provider-connection',
                            title: 'Test test conversation provider',
                            scopes: ['global'],
                            surfaces: CHANNELS_PROVIDER_OPERATIONS.connectionTest.declaration.surfaces,
                            execution: { target: 'daemon' },
                            placementBindings: ['commandPalette'],
                            dangerLevel: CHANNELS_PROVIDER_OPERATIONS.connectionTest.declaration.dangerLevel,
                            inputSchema: CHANNELS_PROVIDER_OPERATIONS.connectionTest.declaration.input.schema.jsonSchema,
                            resultSchema: CHANNELS_PROVIDER_OPERATIONS.connectionTest.declaration.resultSchema.jsonSchema,
                        },
                        {
                            id: 'resource/deliver-provider-message',
                            title: 'Deliver a test conversation message',
                            scopes: ['global'],
                            surfaces: CHANNELS_PROVIDER_OPERATIONS.messageDeliver.declaration.surfaces,
                            execution: { target: 'daemon' },
                            dangerLevel: CHANNELS_PROVIDER_OPERATIONS.messageDeliver.declaration.dangerLevel,
                            inputSchema: CHANNELS_PROVIDER_OPERATIONS.messageDeliver.declaration.input.schema.jsonSchema,
                            resultSchema: CHANNELS_PROVIDER_OPERATIONS.messageDeliver.declaration.resultSchema.jsonSchema,
                        },
                        {
                            id: 'resource/stop-provider-connection',
                            title: 'Stop a test conversation connection',
                            scopes: ['global'],
                            surfaces: CHANNELS_PROVIDER_OPERATIONS.connectionStop.declaration.surfaces,
                            execution: { target: 'daemon' },
                            dangerLevel: CHANNELS_PROVIDER_OPERATIONS.connectionStop.declaration.dangerLevel,
                            inputSchema: CHANNELS_PROVIDER_OPERATIONS.connectionStop.declaration.input.schema.jsonSchema,
                            resultSchema: CHANNELS_PROVIDER_OPERATIONS.connectionStop.declaration.resultSchema.jsonSchema,
                        },
                    ],
                    targetedPluginContributions: [{
                        id: 'resource-test-provider',
                        target: { pluginId: CHANNELS_PLUGIN_ID, pointId: 'providers' },
                        protocol: { id: 'happier.channels/providers', version: 1 },
                        descriptor: { v: 1, displayName: 'Resource test provider' },
                        operations: {
                            setup: 'resource/prepare-provider',
                            connectionTest: 'resource/test-provider-connection',
                            messageDeliver: 'resource/deliver-provider-message',
                            connectionStop: 'resource/stop-provider-connection',
                        },
                    }],
                },
            }), 'utf8');
            await writeFile(join(providerPluginRoot, 'src', 'index.ts'), [
                'export function activate(api) {',
                "  api.actions.register('resource/prepare-provider', async () => ({",
                '    v: 1,',
                "    credentialRef: { service: { pluginId: 'acme.channel.resource-test', localId: 'credential' }, accountId: 'credential-account-must-not-appear-in-resource' },",
                "    providerConnectionKey: 'resource-test:connection',",
                '    providerConfigVersion: 1,',
                "    providerConfig: { token: 'must-not-appear-in-resource' },",
                "    integrationPrincipal: { id: 'resource-test-principal', label: 'Resource test' },",
                "    supportedTransports: ['socket'],",
                "    recommendedTransport: 'socket',",
                "    overlapSafety: 'safe',",
                "    replayContinuity: 'sessionBound',",
                "    outboundTextLimit: { maximum: 4096, unit: 'unicodeCodePoints' },",
                '  }));',
                "  api.actions.register('resource/test-provider-connection', async () => ({",
                "    kind: 'ready',",
                "    providerConnectionKey: 'resource-test:connection',",
                "    integrationPrincipal: { id: 'resource-test-principal', label: 'Resource test' },",
                '  }));',
                "  api.actions.register('resource/deliver-provider-message', async () => ({ kind: 'delivered' }));",
                "  api.actions.register('resource/stop-provider-connection', async () => ({ kind: 'stopped' }));",
                '}',
                '',
            ].join('\n'), 'utf8');
            await seedCurrentLocalPathPluginFixture({
                happyHomeDir,
                pluginRoot: providerPluginRoot,
                pluginId: CHANNELS_PROVIDER_FIXTURE_ID,
                manifestVersion: '1.0.0',
                devWatch: true,
            });

            const installed = await loadInstalledPlugins({ happyHomeDir });
            const contributes = await resolveMergedContributionRegistry({ happyHomeDir, accountStorageDependencies });
            expect(installed.diagnosticsByPluginId).toEqual({
                [CHANNELS_PROVIDER_FIXTURE_ID]: [],
            });
            expect(contributes.activationTargets).toEqual(expect.arrayContaining([
                expect.objectContaining({ pluginId: CHANNELS_PLUGIN_ID }),
                expect.objectContaining({ pluginId: CHANNELS_PROVIDER_FIXTURE_ID }),
            ]));
            const generationAuthority = await readCurrentCommittedPluginGenerations(
                resolvePluginStorePaths({ happyHomeDir }),
                {},
            );
            if (!generationAuthority) throw new Error('Expected committed Channels fixture generations');
            reloadController = createPluginReloadController({
                resolveRuntimeRegistry: async () => {
                    const targetedContributions = reloadController?.getTargetedContributionsOwner();
                    if (!targetedContributions) {
                        throw new Error('Expected the reload controller targeted-contribution owner');
                    }
                    return await resolveExecutablePluginRuntimeRegistry({
                        happyHomeDir,
                        contributes,
                        generationAuthority,
                        resolveCurrentMachineId: () => 'resource-machine-1',
                        resolveCurrentMachineExecutionOriginContext: async () => ({
                            machineId: 'resource-machine-1',
                            serverIdentityId: 'srv_resource_server_1',
                        }),
                        accountStorageDependencies,
                        targetedContributions,
                    });
                },
            });
            runtimeLease = await reloadController.acquireRuntimeRegistry();
            runtime = runtimeLease.registry;
            expect(runtime.pluginDiagnosticsByPluginId[CHANNELS_PROVIDER_FIXTURE_ID] ?? []).toEqual([]);
            const expectedCallerOccurrenceId = requirePluginOccurrenceId(runtime, CHANNELS_PLUGIN_ID);
            const readUiResource = runtime.readUiResource;
            if (!readUiResource) throw new Error('Expected the Channels Resource reader');
            await expect(readUiResource({
                expectedCallerOccurrenceId,
                callerPluginId: CHANNELS_PLUGIN_ID,
                resourceId: 'connections-v1',
            })).rejects.toMatchObject({ code: 'collection_unavailable' });
            expect(runtime.activatedPluginIds.has(CHANNELS_PLUGIN_ID)).toBe(true);

            accountDataAvailable = true;
            const initialConnections = await readUiResource({
                expectedCallerOccurrenceId,
                callerPluginId: CHANNELS_PLUGIN_ID,
                resourceId: 'connections-v1',
            });
            const initialBindings = await readUiResource({
                expectedCallerOccurrenceId,
                callerPluginId: CHANNELS_PLUGIN_ID,
                resourceId: 'bindings-v1',
            });
            if (!initialConnections || !initialBindings) {
                throw new Error('Expected both global Channels Resource reads to resolve');
            }
            expect(new TextDecoder().decode(initialConnections.bytes)).toEqual(JSON.stringify({
                connections: [],
            }));
            expect(new TextDecoder().decode(initialBindings.bytes)).toEqual(JSON.stringify({
                bindings: [],
            }));
        } finally {
            readStoredCredentials.mockRestore();
            await runtimeLease?.release();
            await reloadController?.shutdown();
            if (!reloadController) await runtime?.dispose();
            restoreAccountHttp();
            await accountHttp.close();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(providerPluginRoot, { recursive: true, force: true });
        }
    }, 60_000);
});
