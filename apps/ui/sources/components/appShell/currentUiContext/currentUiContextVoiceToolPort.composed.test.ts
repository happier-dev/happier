import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { createHomeGovernanceHarness, createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { ModalProvider, useOptionalModal } from '@/modal';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { getStorage } from '@/sync/domains/state/storage';
import { setRuntimeFetch, resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { parseToken } from '@/utils/auth/parseToken';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '@happier-dev/plugins-seo/identity';
import { PLUGIN_MANIFEST as seoManifest } from '@happier-dev/plugins-seo/manifest';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1, AutomationActionAdmitRequestV1Schema } from '../../../../../../packages/protocol/src/automations/automationActionOccurrenceV1';

// Exercise the native host's direct Account execution; browser placement has
// its own composed dispatcher/relay contract coverage.
vi.mock('@/utils/platform/tauri/transferFetch', () => ({
    resolveTauriRuntimeFetch: async () => (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
}));

import { DATABASE_ACCESS_READ_ACTION_ID_V1, DATABASE_PLUGIN_ID_V1, UI_DATABASE_HISTORY_CLEAR_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1, TriageMountedUiInputV1Schema } from '../../../../../../packages/plugins/triage/src/actions/mountedUiProtocol';
import { readPluginUiAccountExecutableOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';
import { derivePluginUiEphemeralSharedScopeIdentity, getPluginUiEphemeralSharedScope } from '@/components/plugins/surfaces/pluginUiEphemeralSharedScope';
import { PluginActionContributionV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import type { PluginClientApi } from '@happier-dev/plugin-sdk';
import type { PluginClientActionHandler } from '@happier-dev/plugin-sdk/actions';
import {
    manifest as publicAuthoringManifest,
} from '../../../../../../packages/plugin-sdk/examples/public-authoring/index.ts';
import {
    activate as activatePublicAuthoringReviewClientActions,
} from '../../../../../../packages/plugin-sdk/examples/public-authoring/ui/reviewClientActions.ts';
import {
    formatQualifiedPluginActionId} from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import {
    PluginProjectionInstalledPackageV2Schema,
    PluginProjectedActionV2Schema,
    type PluginProjectedActionV2,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
    CurrentUiContextSnapshotV1Schema, type CurrentUiContextSnapshotV1} from '@happier-dev/protocol/plugins/ui/currentUiContext';
import {
    type PluginContributionClientPlatform} from '@happier-dev/protocol/plugins/contributions/catalog';
import {
    type PluginMachineExecutionOriginV1} from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { PluginProjectedNotificationCategoryEntryV1Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginSessionInboxRowV1Schema } from '@happier-dev/protocol/plugins/contributions/ui/sessionInbox';
import type { PluginUiActionProjection, PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } from '@/sync/domains/plugins/ui/projectionUnion';
import { createPluginReactNativeBundleCache } from '@/components/plugins/reactNative/bundleCache';
import { getInstalledPluginUiClientExecutableComposition, resolvePluginUiClientActionRegistration } from '@/components/plugins/reactNative/clientExecutableContributions';
import { resolveProjectedPluginUiClientExecutables } from '@/components/plugins/reactNative/clientExecutableProjection';
import { dispatchPluginSurfaceAction } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import { createPluginSurfaceHostApi } from '@/components/plugins/surfaces/createPluginSurfaceHostApi';
import { createCanonicalPluginReactNativeHostApiAdapter } from '@/components/plugins/reactNative/hostApi';
import type {
    PluginReactNativeExecutableExport,
    PluginReactNativeLoaderBackend,
} from '@/components/plugins/reactNative/loader';
import type { PluginReactNativeBundleCacheIdentity } from '@/sync/domains/plugins/ui/reactNativeRuntime';
import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';
import { createPluginUiTranslationRuntime } from '@/sync/domains/plugins/ui/i18n';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import type { ExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

// Daemon replies are an external Socket boundary. Home selection, Account
// mode, machine transport, mediation policy and issuance/cancellation stay real.
const daemonReply = vi.hoisted(() => vi.fn<(request: Readonly<{
    machineId: string; method: string; payload: unknown; signal: AbortSignal;
}>) => Promise<unknown>>());
const clientExecutablePlatformState = vi.hoisted(() => ({
    platform: 'ios' as PluginContributionClientPlatform,
}));
const transportSockets = vi.hoisted(() => [] as import('socket.io-client').Socket[]);

vi.mock('socket.io-client', async original => {
    const boundary = await (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original);
    // Observe the canonical SDK boundary's wire receipts, not private RPC state.
    const createSocket = (...args: Parameters<typeof boundary.io>) => {
        const socket = boundary.io(...args);
        transportSockets.push(socket);
        return socket;
    };
    const io = Object.assign(createSocket, boundary.io, { io: createSocket, connect: createSocket });
    return { ...boundary, io, connect: io, default: io };
});
// Native OS identity is the input to the actual preview-platform resolver.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: {
        get OS() { return clientExecutablePlatformState.platform; },
        select: <T,>(values: Partial<Record<PluginContributionClientPlatform | 'default' | 'native', T>>) =>
            values[clientExecutablePlatformState.platform] ?? values.native ?? values.default,
    } });
});
const daemonRequests = installSessionActionRpcBoundary((request, context) => {
    const separator = request.method.indexOf(':');
    return daemonReply({ machineId: request.method.slice(0, separator), method: request.method.slice(separator + 1),
        payload: request.params, signal: context.signal });
});
let homes: ReturnType<typeof createHomeGovernanceHarness>;
let actionHomeId: string;
let clientHomeId: string;
let publicHomeId: string;
let modalScreen: Awaited<ReturnType<typeof renderScreen>>;
let visibleModalCount = 0;
let onVisibleVoiceConfirmation: (() => void) | undefined;
const credentialsToRestore: NonNullable<Awaited<ReturnType<typeof TokenStorage.setCredentialsForServerUrlWithRollback>>>[] = [];
const initialState = getStorage().getState();
function ModalStateProbe() {
    visibleModalCount = useOptionalModal()?.state.modals.length ?? 0;
    React.useEffect(() => { if (visibleModalCount > 0) onVisibleVoiceConfirmation?.(); });
    return null;
}

/** Declared Action schemas the daemon answers per Action; never projected. */
const actionSchemasByQualifiedId = new Map<string, Readonly<{ inputSchema?: object; outputSchema?: object }>>();

beforeAll(async () => {
    const { manifest } = await import('@happier-dev/plugins-social/manifest');
    const { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } =
        await import('../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const { installBundledPluginUiDeclarationsForTest } = await import('@/dev/testkit/mocks/bundledPluginUiAssets');
    const declaration = await projectBundledPluginUiDeclaration({
        manifest, packageName: '@happier-dev/plugins-social', packageVersion: manifest.version, artifactGraphs: [],
    });
    installBundledPluginUiDeclarationsForTest([{
        ...await projectBundledPluginUiFirstPaintDeclaration(declaration), loadDeclaration: async () => declaration,
    }]);
});

beforeEach(async () => {
    actionSchemasByQualifiedId.clear();
    resetMachineProjectionReadsForTests();
    daemonRequests.length = 0;
    transportSockets.length = 0;
    daemonReply.mockReset();
    daemonReply.mockImplementation(async (request) => {
        if (request.method !== RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) return undefined;
        const payload = request.payload;
        const schemas = payload && typeof payload === 'object' && 'qualifiedActionId' in payload
            && typeof payload.qualifiedActionId === 'string' ? actionSchemasByQualifiedId.get(payload.qualifiedActionId) : null;
        return schemas ? { ok: true, ...schemas } : { ok: false, code: 'plugin_action_schemas_unavailable' };
    });
    clientExecutablePlatformState.platform = 'ios';
    homes = createHomeGovernanceHarness();
    setRuntimeFetch(homes.request);
    const add = async (serverUrl: string, serverIdentityId: string, machineId: string) => {
        const serverId = await homes.addHome({ name: 'Current UI Home', serverUrl, serverIdentityId, accountId: 'current-ui-account', currentAccount: true });
        const credential = await TokenStorage.setCredentialsForServerUrlWithRollback(serverUrl, { serverId }, { token: createAccountTokenForTests('current-ui-account', { currentAccount: true }) });
        if (!credential) throw new Error('Current UI fixture credentials were not persisted');
        credentialsToRestore.push(credential);
        // The real scoped transport first proves this Home accepts its Account.
        homes.answer(serverId, '/v1/auth/ping', { body: { ok: true } });
        // Public feature discovery precedes credential-scoped transport preparation.
        homes.answer(serverId, '/health', { body: { status: 'ok' } });
        homes.answer(serverId, '/v1/machines/' + machineId, { body: { machine: createPlainMachineRowFixture({ id: machineId, accountId: 'current-ui-account' }) } });
        return serverId;
    };
    actionHomeId = await add('https://current-ui-actions.test', 'srv_actions', 'machine-actions');
    clientHomeId = await add('https://current-ui-client.test', 'srv_current_ui_client_action', 'machine-current-ui-client-action');
    publicHomeId = await add('https://current-ui-public.test', 'srv_public_authoring_client_action', 'machine-public-authoring-client-action');
    getStorage().getState().activateProfileScope({ serverId: publicHomeId, accountId: 'current-ui-account' });
    modalScreen = await renderScreen(React.createElement(ModalProvider, null, React.createElement(ModalStateProbe)));
});
afterEach(async () => {
    await modalScreen?.unmount();
    const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
    await serverScopedRpcSocketPool.stopAll();
    serverScopedRpcSocketPool.resetForTests();
    const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
    resetScopedMachineTransportCacheForTests();
    for (const credentials of credentialsToRestore.splice(0).reverse()) await credentials.rollback();
    await homes?.reset();
    resetRuntimeFetch();
    getStorage().setState(initialState, true);
});

import { resetMachineProjectionReadsForTests } from '@/sync/ops/machineContributionRegistryProjection';
import type { CurrentUiContextResolvedCommand } from './CurrentUiContextProvider';
import { executeCurrentUiContextAction, readCurrentUiContextActionReader, registerCurrentUiContextActionPort } from './currentUiContextActionRuntime';
import {
    createCurrentUiContributedActionRpcHandler,
    bindCurrentUiContextVoiceToolPortToAdmission,
    createCurrentUiContextVoiceToolPort,
    type CurrentUiContextVoiceInvocationOutcome,
} from './currentUiContextVoiceToolPort';

const COMMAND_ID = 'current-ui-command:1';
const ACTION_ID = Object.freeze({ pluginId: 'acme.triage', localId: 'file-ticket' });
const ACTION_DISCOVERY_ID = formatQualifiedPluginActionId(ACTION_ID);
const ACTION_ORIGIN = Object.freeze({
    machineId: 'machine-actions',
    get serverId() { return actionHomeId; },
    interactionEnabled: true,
    phase: 'current' as const,
    executionOrigin: {
        serverIdentityId: 'srv_actions',
        materializationRef: {
            pluginId: ACTION_ID.pluginId,
            machineId: 'machine-actions',
            materializationId: 'action-materialization-current',
        },
    },
});

const TRIAGE_MOUNTED_ACTION = Object.freeze({
    pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1,
});
const CLIENT_ACTION_ID = Object.freeze({ pluginId: 'acme.current-ui', localId: 'retiring-client-action' });
const CLIENT_ACTION_TARGET = Object.freeze({
    artifactId: 'current-ui-client-action-bundle',
    exportName: 'activate',
    platform: 'ios' as const,
});
const CLIENT_ACTION_GENERATION = 41;
const CLIENT_ACTION_OCCURRENCE_ID = `current-ui-client-action-occurrence-${CLIENT_ACTION_GENERATION}`;
const CLIENT_ACTION_EXECUTION_ORIGIN = Object.freeze({
    serverIdentityId: 'srv_current_ui_client_action',
    materializationRef: Object.freeze({
        pluginId: CLIENT_ACTION_ID.pluginId,
        machineId: 'machine-current-ui-client-action',
        materializationId: 'materialization-current-ui-client-action',
    }),
}) satisfies PluginMachineExecutionOriginV1;
const CLIENT_ACTION_HOST_ORIGIN = Object.freeze({
    machineId: CLIENT_ACTION_EXECUTION_ORIGIN.materializationRef.machineId,
    get serverId() { return clientHomeId; },
    interactionEnabled: true,
    phase: 'current' as const,
    executionOrigin: CLIENT_ACTION_EXECUTION_ORIGIN,
});
const CLIENT_ACTION_ARTIFACT_GRAPH = PluginUiArtifactsManifestEntryV2Schema.parse({
    artifactId: CLIENT_ACTION_TARGET.artifactId,
    tier: 'reactNative',
    entry: 'react-native/current-ui-client-action-bundle/entry.cjs.bundle',
    files: [{
        relativePath: 'react-native/current-ui-client-action-bundle/entry.cjs.bundle',
        digest: 'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
        byteSize: 10,
    }],
    digest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    builtWith: { bundler: 'esbuild', version: '0.27.2' },
    executable: { exports: [CLIENT_ACTION_TARGET.exportName] },
    hostUiApiRange: '^1.0.0',
});
const CLIENT_ACTION_AUTHORIZATION = Object.freeze({
    generation: Object.freeze({
        targetGeneration: CLIENT_ACTION_OCCURRENCE_ID,
        desiredGeneration: CLIENT_ACTION_OCCURRENCE_ID,
        appliedGeneration: CLIENT_ACTION_OCCURRENCE_ID,
    }),
    resourceSelections: Object.freeze([]),
    scopedGrants: Object.freeze([]),
    serviceAvailability: Object.freeze([]),
    operatingSystemAuthorization: Object.freeze([]),
});

const PUBLIC_AUTHORING_CLIENT_ACTION_GENERATION = 52;
const PUBLIC_AUTHORING_CLIENT_ACTION_OCCURRENCE_ID = `public-authoring-client-action-occurrence-${PUBLIC_AUTHORING_CLIENT_ACTION_GENERATION}`;
const PUBLIC_AUTHORING_CLIENT_ACTION_EXECUTION_ORIGIN = Object.freeze({
    serverIdentityId: 'srv_public_authoring_client_action',
    materializationRef: Object.freeze({
        pluginId: 'examples.public-sdk-review-assistant',
        machineId: 'machine-public-authoring-client-action',
        materializationId: 'materialization-public-authoring-client-action',
    }),
}) satisfies PluginMachineExecutionOriginV1;
const PUBLIC_AUTHORING_CLIENT_ACTION_HOST_ORIGIN = Object.freeze({
    machineId: PUBLIC_AUTHORING_CLIENT_ACTION_EXECUTION_ORIGIN.materializationRef.machineId,
    get serverId() { return publicHomeId; },
    interactionEnabled: true,
    phase: 'current' as const,
    executionOrigin: PUBLIC_AUTHORING_CLIENT_ACTION_EXECUTION_ORIGIN,
});
const PUBLIC_AUTHORING_CLIENT_ACTION_LOCAL_IDS = [
    'open-review-status',
    'open-review-status-web-only-fixture',
] as const;
type PublicAuthoringClientActionLocalId = (typeof PUBLIC_AUTHORING_CLIENT_ACTION_LOCAL_IDS)[number];

const PUBLIC_AUTHORING_CLIENT_ACTION_ARTIFACT_DIGESTS = Object.freeze({
    web: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ios: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    android: 'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
}) satisfies Readonly<Record<
    PluginContributionClientPlatform,
    PluginReactNativeBundleCacheIdentity['artifactDigest']
>>;

function publicAuthoringClientActionArtifactDigest(
    platform: PluginContributionClientPlatform,
): PluginReactNativeBundleCacheIdentity['artifactDigest'] {
    return PUBLIC_AUTHORING_CLIENT_ACTION_ARTIFACT_DIGESTS[platform];
}

function readPublicAuthoringActionDeclaration(
    value: unknown,
    localId: PublicAuthoringClientActionLocalId,
): object | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return Reflect.get(value, 'id') === localId ? value : null;
}

function createPublicAuthoringClientActionFixture(input: Readonly<{
    localId: PublicAuthoringClientActionLocalId;
    platform: PluginContributionClientPlatform;
}>) {
    const declarations = publicAuthoringManifest.contributes.actions ?? [];
    const declaration = declarations
        .map((candidate) => readPublicAuthoringActionDeclaration(candidate, input.localId))
        .find((candidate) => candidate !== null);
    if (!declaration) {
        throw new Error(`public_authoring_client_action_missing:${input.localId}`);
    }
    const {
        inputSchema: declaredInputSchema,
        outputSchema: declaredOutputSchema,
        ...projectedDeclaration
    } = declaration as Readonly<Record<string, unknown>>;
    actionSchemasByQualifiedId.set(`${publicAuthoringManifest.id}/${input.localId}`, {
        inputSchema: (declaredInputSchema as object | undefined) ?? {},
        ...(declaredOutputSchema ? { outputSchema: declaredOutputSchema as object } : {}),
    });
    const action = PluginProjectedActionV2Schema.parse({
        ...projectedDeclaration,
        pluginId: publicAuthoringManifest.id,
        occurrenceId: PUBLIC_AUTHORING_CLIENT_ACTION_OCCURRENCE_ID,
        executionOrigin: PUBLIC_AUTHORING_CLIENT_ACTION_EXECUTION_ORIGIN,
        available: true,
        authorization: {
            generation: {
                targetGeneration: PUBLIC_AUTHORING_CLIENT_ACTION_OCCURRENCE_ID,
                desiredGeneration: PUBLIC_AUTHORING_CLIENT_ACTION_OCCURRENCE_ID,
                appliedGeneration: PUBLIC_AUTHORING_CLIENT_ACTION_OCCURRENCE_ID,
            },
            resourceSelections: [],
            scopedGrants: [],
            serviceAvailability: [],
            operatingSystemAuthorization: [],
        },
    });
    if (action.execution.target !== 'client') {
        throw new Error(`public_authoring_client_action_not_client:${input.localId}`);
    }
    const projectedAction = Object.freeze({
        ...action,
        [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: PUBLIC_AUTHORING_CLIENT_ACTION_HOST_ORIGIN,
    });
    const supportsPlatform = action.execution.platforms.includes(input.platform);
    const bundleId = `reactNativeBundle:${action.pluginId}:${action.id}`;
    const artifactDigest = publicAuthoringClientActionArtifactDigest(input.platform);
    const cacheIdentity: PluginReactNativeBundleCacheIdentity = Object.freeze({
        pluginId: action.pluginId,
        contributionId: action.id,
        artifactId: action.execution.client.artifactId,
        artifactDigest,
        platform: input.platform,
    });
    const artifactGraph = supportsPlatform
        ? PluginUiArtifactsManifestEntryV2Schema.parse({
            artifactId: action.execution.client.artifactId,
            tier: 'reactNative',
            entry: 'react-native/review-client-actions/entry.cjs.bundle',
            files: [{
                relativePath: 'react-native/review-client-actions/entry.cjs.bundle',
                digest: 'sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
                byteSize: 9,
            }],
            digest: artifactDigest,
            builtWith: { bundler: 'esbuild', version: '0.27.2' },
            executable: { exports: [action.execution.client.exportName] },
            hostUiApiRange: '^1.0.0',
        })
        : null;
    const projection = Object.freeze({
        ...EMPTY_PLUGIN_UI_PROJECTION,
        generation: PUBLIC_AUTHORING_CLIENT_ACTION_GENERATION,
        installedPackagesById: Object.freeze({
            [action.pluginId]: PluginProjectionInstalledPackageV2Schema.parse({
                id: action.pluginId,
                displayName: publicAuthoringManifest.displayName,
                version: publicAuthoringManifest.version,
                enabled: true,
                source: { kind: 'localPath', locator: action.pluginId },
            }),
        }),
        actionsById: Object.freeze({
            [`${action.pluginId}/${action.id}`]: projectedAction,
        }),
        reactNativeBundlesById: Object.freeze(artifactGraph === null ? {} : {
            [bundleId]: Object.freeze({
                id: bundleId,
                pluginId: action.pluginId,
                occurrenceId: action.occurrenceId,
                contributionKind: 'reactNativeBundle' as const,
                contributionId: action.id,
                generatedOwnerKind: 'clientContribution' as const,
                artifactGraph,
                runtime: Object.freeze({
                    decision: Object.freeze({ state: 'load' }),
                    loadPolicy: Object.freeze({ source: 'installedArtifact' }),
                    cacheIdentity: Object.freeze({ artifactDigest: cacheIdentity.artifactDigest }),
                }),
                [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: PUBLIC_AUTHORING_CLIENT_ACTION_HOST_ORIGIN,
            }),
        }),
    }) satisfies PluginUiProjectionModel;
    const resolved = resolveProjectedPluginUiClientExecutables({
        actionProjection: Object.freeze({ projection }),
        platform: input.platform,
    });
    const executable = resolved[0];
    if (supportsPlatform && (!executable || resolved.length !== 1)) {
        throw new Error('public_authoring_client_action_did_not_resolve_through_generic_projection');
    }
    const cache = createPluginReactNativeBundleCache();
    if (executable) {
        cache.putInstalledArtifact({
            identity: executable.cacheIdentity,
            bytes: new Uint8Array([47, 47, 32, 99, 108, 105, 101, 110, 116]),
            format: 'plainJs',
        });
    }
    const backend: PluginReactNativeLoaderBackend = Object.freeze({
        backendId: 'commonJs',
        available: true,
        loadInstalledBundle: vi.fn(async () => (
            activatePublicAuthoringReviewClientActions as PluginReactNativeExecutableExport
        )),
    });
    const activation = executable
        ? Object.freeze({
            pluginId: executable.pluginId,
            occurrenceId: executable.occurrenceId,
            hostUiApiRange: executable.hostUiApiRange,
            ...(executable.pluginVersion === undefined ? {} : { pluginVersion: executable.pluginVersion }),
            contributes: executable.contributes,
            target: executable.target,
            executionOrigin: executable.executionOrigin,
            cache,
            identity: executable.cacheIdentity,
            moduleReference: executable.moduleReference,
            backend,
            authority: executable.authority,
            isCurrent: () => true,
        })
        : null;
    return Object.freeze({
        action: projectedAction as PluginProjectedActionV2,
        projection,
        resolved,
        activation,
        composition: getInstalledPluginUiClientExecutableComposition(),
    });
}

function clientActionIdentity(): PluginReactNativeBundleCacheIdentity {
    return Object.freeze({
        pluginId: CLIENT_ACTION_ID.pluginId,
        contributionId: CLIENT_ACTION_ID.localId,
        artifactId: CLIENT_ACTION_TARGET.artifactId,
        artifactDigest: CLIENT_ACTION_ARTIFACT_GRAPH.digest,
        platform: CLIENT_ACTION_TARGET.platform,
    });
}

function createCurrentUiClientActionFixture(input: Readonly<{
    handler: PluginClientActionHandler;
    identity?: Readonly<{ pluginId: string; localId: string }>;
    occurrenceId?: string;
    accountLifetime?: import('@/sync/domains/scope/activeServerAccountScope').ActiveServerAccountScopeLifetime;
    scopes?: PluginProjectedActionV2['scopes'];
    surfaces?: PluginProjectedActionV2['surfaces'];
    serverId?: string;
    dangerLevel?: PluginProjectedActionV2['dangerLevel'];
    readOnly?: PluginProjectedActionV2['readOnly'];
    personOnly?: true;
    confirmation?: PluginProjectedActionV2['confirmation'];
    placementBindings?: PluginProjectedActionV2['placementBindings'];
}>) {
    const actionId = input.identity ?? CLIENT_ACTION_ID;
    actionSchemasByQualifiedId.set(`${actionId.pluginId}/${actionId.localId}`, { inputSchema: {} });
    const occurrenceId = input.occurrenceId ?? CLIENT_ACTION_OCCURRENCE_ID;
    const accountOrigin = input.accountLifetime ? {
        ...input.accountLifetime.scope,
        custodyId: occurrenceId,
        sourceCustody: { kind: 'bundled_first_party' as const,
            packagedRuntime: { kind: 'source_declaration' as const, packageName: actionId.pluginId } },
    } : undefined;
    const action = PluginProjectedActionV2Schema.parse({
        id: actionId.localId,
        pluginId: actionId.pluginId,
        occurrenceId,
        title: 'Retiring client action',
        scopes: input.scopes ?? ['global'],
        surfaces: input.surfaces ?? ['voice'],
        execution: {
            target: 'client',
            client: {
                artifactId: CLIENT_ACTION_TARGET.artifactId,
                exportName: CLIENT_ACTION_TARGET.exportName,
            },
            platforms: [CLIENT_ACTION_TARGET.platform],
        },
        ...(accountOrigin ? {} : { executionOrigin: CLIENT_ACTION_EXECUTION_ORIGIN }),
        dangerLevel: input.dangerLevel ?? 'safe',
        ...(input.personOnly ? { personOnly: true as const } : {}),
        ...(input.readOnly === undefined ? {} : { readOnly: input.readOnly }),
        ...(input.dangerLevel && input.dangerLevel !== 'safe' ? { confirmation: input.confirmation ?? { title: 'Confirm client mutation' } } : {}),
        available: true,
        authorization: { ...CLIENT_ACTION_AUTHORIZATION, generation: {
            targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId,
        } },
        ...(input.placementBindings ? { placementBindings: input.placementBindings } : {}),
    });
    const hostOrigin = { ...CLIENT_ACTION_HOST_ORIGIN, serverId: input.serverId ?? CLIENT_ACTION_HOST_ORIGIN.serverId };
    const projectedAction = Object.freeze({
        ...action,
        ...(accountOrigin ? {
            hostAccountOrigin: accountOrigin,
            accountActionDeclaration: PluginActionContributionV2Schema.parse({
                id: action.id, title: action.title, execution: action.execution, scopes: action.scopes,
                surfaces: action.surfaces, dangerLevel: action.dangerLevel, readOnly: action.readOnly,
                placementBindings: action.placementBindings, confirmation: action.confirmation, inputSchema: {},
            }),
        } : { [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: hostOrigin }),
    });
    const identity = clientActionIdentity();
    const bundleId = `reactNativeBundle:${actionId.pluginId}:${actionId.localId}`;
    const projection = Object.freeze({
        ...EMPTY_PLUGIN_UI_PROJECTION,
        generation: CLIENT_ACTION_GENERATION,
        installedPackagesById: Object.freeze({
            [actionId.pluginId]: PluginProjectionInstalledPackageV2Schema.parse({
                id: actionId.pluginId,
                displayName: 'Current UI test plugin',
                version: '1.2.3',
                enabled: true,
                source: { kind: 'localPath', locator: actionId.pluginId },
            }),
        }),
        actionsById: Object.freeze({
            [`${actionId.pluginId}/${actionId.localId}`]: projectedAction,
        }),
        reactNativeBundlesById: Object.freeze({
            [bundleId]: Object.freeze({
                id: bundleId,
                pluginId: actionId.pluginId,
                occurrenceId: action.occurrenceId,
                contributionKind: 'reactNativeBundle' as const,
                contributionId: actionId.localId,
                generatedOwnerKind: 'clientContribution' as const,
                artifactGraph: CLIENT_ACTION_ARTIFACT_GRAPH,
                runtime: Object.freeze({
                    decision: Object.freeze({ state: 'load' }),
                    loadPolicy: Object.freeze({ source: 'installedArtifact' }),
                    cacheIdentity: Object.freeze({ artifactDigest: identity.artifactDigest }),
                }),
                ...(accountOrigin ? { hostAccountOrigin: accountOrigin } : { [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: hostOrigin }),
            }),
        }),
    }) satisfies PluginUiProjectionModel;
    const resolved = resolveProjectedPluginUiClientExecutables({
        actionProjection: Object.freeze({ projection }),
        platform: CLIENT_ACTION_TARGET.platform,
    });
    const executable = resolved[0];
    if (!executable || resolved.length !== 1) {
        throw new Error('current UI client Action fixture did not resolve through the production projection');
    }
    const cache = createPluginReactNativeBundleCache();
    cache.putInstalledArtifact({
        identity: executable.cacheIdentity,
        bytes: new Uint8Array([47, 47, 32, 99, 108, 105, 101, 110, 116]),
        format: 'plainJs',
    });
    const activate = vi.fn((api: PluginClientApi) => {
        api.actions.register(actionId.localId, input.handler);
    });
    const backend: PluginReactNativeLoaderBackend = Object.freeze({
        backendId: 'commonJs',
        available: true,
        loadInstalledBundle: vi.fn(async () => activate as PluginReactNativeExecutableExport),
    });
    const activation = Object.freeze({
        pluginId: executable.pluginId,
        occurrenceId: executable.occurrenceId,
        hostUiApiRange: executable.hostUiApiRange,
        ...(executable.pluginVersion === undefined ? {} : { pluginVersion: executable.pluginVersion }),
        contributes: executable.contributes,
        target: executable.target,
        executionOrigin: executable.executionOrigin,
        cache,
        identity: executable.cacheIdentity,
        moduleReference: executable.moduleReference,
        backend,
        authority: executable.authority,
        accountLifetime: input.accountLifetime,
        isCurrent: () => input.accountLifetime?.isCurrent() ?? true,
    });
    return Object.freeze({
        action: projectedAction as PluginProjectedActionV2,
        projection,
        activation,
        composition: getInstalledPluginUiClientExecutableComposition(),
    });
}

function withoutAbortSignalAny(): () => void {
    const original = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
    Object.defineProperty(AbortSignal, 'any', {
        configurable: true,
        writable: true,
        value: undefined,
    });
    return () => {
        if (original) {
            Object.defineProperty(AbortSignal, 'any', original);
        } else {
            Reflect.deleteProperty(AbortSignal, 'any');
        }
    };
}

function createDaemonActionProjection(input: Readonly<{
    dangerLevel?: PluginProjectedActionV2['dangerLevel'];
    sessionTarget?: PluginProjectedActionV2['sessionTarget'];
    surfaces?: PluginProjectedActionV2['surfaces'];
    operation?: PluginProjectedActionV2['operation'];
}> = {}): PluginUiProjectionModel {
    const dangerLevel = input.dangerLevel ?? 'safe';
    const daemonAction = PluginProjectedActionV2Schema.parse({
        id: ACTION_ID.localId,
        pluginId: ACTION_ID.pluginId,
        occurrenceId: 'acme-triage-occurrence-27',
        title: 'File ticket',
        scopes: ['global'],
        surfaces: input.surfaces ?? ['voice'],
        execution: { target: 'daemon' },
        dangerLevel,
        ...(input.operation ? { operation: input.operation } : {}),
        ...(input.sessionTarget ? { sessionTarget: input.sessionTarget } : {}),
        ...(dangerLevel === 'safe'
            ? {}
            : { confirmation: { title: 'Confirm ticket creation' } }),
        available: true,
    });
    const action: PluginUiActionProjection = Object.freeze({
        ...daemonAction,
        [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: ACTION_ORIGIN,
    });
    return Object.freeze({
        ...EMPTY_PLUGIN_UI_PROJECTION,
        generation: 27,
        actionsById: Object.freeze({
            [`${ACTION_ID.pluginId}/${ACTION_ID.localId}`]: action,
        }),
    });
}

function createOpenCommand(): CurrentUiContextResolvedCommand {
    return {
        id: COMMAND_ID,
        command: {
            kind: 'openSurface',
            destination: { pluginId: 'acme.triage', localId: 'issues' },
            input: { issueNumber: 124, privateQuery: 'must-remain-local' },
        },
        retirementSignal: new AbortController().signal,
    };
}

function requireCommandInvoker(port: ReturnType<typeof createCurrentUiContextVoiceToolPort>) {
    if (!port.invokeCurrentUiCommand) throw new Error('missing current UI command invoker');
    return port.invokeCurrentUiCommand;
}

function requireActionInvoker(port: ReturnType<typeof createCurrentUiContextVoiceToolPort>) {
    if (!port.invokeAction) throw new Error('missing current UI action invoker');
    return port.invokeAction;
}

async function startSpokenConfirmation(serverId: string, adapterId: string, canApproveRequests = true) {
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'voice', true);
    homes.answer(serverId, '/v1/features', { body: features });
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    const voice = { ...settingsDefaults.voice, canApproveRequests };
    homes.answer(serverId, 'GET /v2/account/settings', { body: { version: 1, content: { t: 'plain', v: { voice } } } });
    getStorage().getState().applySettingsLocal({ voice });
    const store = await import('@/voice/session/voiceSessionStore');
    store.setVoiceSessionSnapshot({ adapterId, sessionId: 'contributed-voice', status: 'connected', mode: 'listening', canStop: true });
    return store;
}

describe('current UI context Voice tool port', () => {
    it('describes Social from its admitted App declaration when its Machine action is not current', async () => {
        const { manifest } = await import('@happier-dev/plugins-social/manifest');
        const { SOCIAL_ACTIONS } = await import('@happier-dev/plugins-social/action-ids');
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { ensureBundledPluginUiDeclarationsLoaded, replacePluginAccountAvailabilityProjection } =
            await import('@/sync/domains/plugins/availability/projection');
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://current-ui-public.test',
            accountId: 'current-ui-account', request: homes.request });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected current Account');
        await ensureBundledPluginUiDeclarationsLoaded();
        replacePluginAccountAvailabilityProjection({
            scope: lifetime.scope, snapshot: { availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{
                pluginId: manifest.id, response: { availabilityCursor: 1, hostingCapability: { enabled: false },
                    intent: null, release: null, uiArtifacts: [], packageAssets: [] },
            }] },
        });
        const identity = { pluginId: manifest.id, localId: SOCIAL_ACTIONS.scheduledList };
        const key = `${identity.pluginId}/${identity.localId}`;
        const id = formatQualifiedPluginActionId(identity);
        const declared = manifest.contributes.actions?.find(candidate => candidate.id === identity.localId);
        if (!declared) throw new Error('Expected Social scheduled-list declaration');
        const action = PluginProjectedActionV2Schema.parse({
            id: declared.id, pluginId: identity.pluginId, occurrenceId: 'social-machine-occurrence',
            title: declared.title, scopes: declared.scopes, surfaces: declared.surfaces, execution: declared.execution,
            dangerLevel: declared.dangerLevel, confirmation: declared.confirmation, available: true,
        });
        const origin = { ...ACTION_ORIGIN, executionOrigin: { ...ACTION_ORIGIN.executionOrigin,
            materializationRef: { ...ACTION_ORIGIN.executionOrigin.materializationRef, pluginId: identity.pluginId } } };
        const retainedProjection: PluginUiProjectionModel = { ...EMPTY_PLUGIN_UI_PROJECTION, actionsById: {
            [key]: { ...action, [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: { ...origin, phase: 'retainedOffline', interactionEnabled: false } },
        } };
        let projection = EMPTY_PLUGIN_UI_PROJECTION;
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => projection, readNavigationBinding: () => null,
            clientExecutableAdmission: { read: () => ({ projection, platform: 'web', activation: { status: 'ready' },
                accountLifetime: lifetime }), subscribe: () => () => {} },
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        }));
        const read = () => createDefaultActionExecutor().execute('action.spec.get', { id, includeOutputSchema: false },
            { surface: 'plugin', authority: 'present_user', actionCaller: { kind: 'plugin', pluginId: SEO_PLUGIN_ID } });
        const givesSpec = { ok: true, result: { actionSpec: { id, inputSchema: declared.inputSchema } } };
        try {
            const cold = await read();
            expect(cold, JSON.stringify(cold)).toMatchObject(givesSpec);
            projection = retainedProjection;
            const retained = await read();
            expect(retained, JSON.stringify(retained)).toMatchObject(givesSpec);
        } finally { unregister(); await connection.dispose(); }
    });

    it.each([
        { name: 'applied', buildResult: (value: unknown) => ({ applied: value }) },
        { name: 'pending', buildResult: () => ({ kind: 'approval_request_created', artifactId: 'approval', actionId: ACTION_INVOKE_ACTION_ID_V1 }) },
    ])('refuses another Design record before dispatch and delivers the bound $name Action result', async ({ buildResult }) => {
        const action = CLIENT_ACTION_ID;
        const handler = vi.fn(async (value: unknown) => buildResult(value));
        const fixture = createCurrentUiClientActionFixture({ handler, surfaces: ['agent'] });
        await fixture.composition.reconcile([fixture.activation]);
        const record = { kind: 'happier.design/design-work', id: 'mounted-work' };
        const ref = { serverId: clientHomeId, artifactId: record.id };
        const snapshot: CurrentUiContextSnapshotV1 = { navigation: { area: 'design', screen: 'work' },
            commands: [{ id: COMMAND_ID, title: 'Edit frame layers' }] };
        const receive = vi.fn();
        const command: CurrentUiContextResolvedCommand = {
            id: COMMAND_ID, actionInputKeys: ['operations'],
            command: { kind: 'executeAction', action, input: { ref, frameId: 'active-frame', expectedFrameRevision: 4 } },
            onActionResult: receive, retirementSignal: new AbortController().signal,
        };
        const matches = (pin: typeof record | undefined) => !pin || pin.kind === record.kind && pin.id === record.id;
        const port = createCurrentUiContextVoiceToolPort({ invocationSurface: 'agent',
            reader: { readCurrentUiContext: pin => matches(pin) ? snapshot : null,
                resolveCurrentUiCommand: (id, pin) => id === command.id && matches(pin) ? command : null,
                subscribe: () => () => {} },
            readProjection: () => fixture.projection, readNavigationBinding: () => null,
        });
        const operations = [{ op: 'set_text', nodeId: 'label', text: 'Updated' }];
        const invoke = port.invokeCurrentUiCommand!;
        try {
            await expect(invoke({ commandId: COMMAND_ID, recordPin: record, input: {
                ref: { ...ref, artifactId: 'foreign-work' }, operations,
            } })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_input', actionHandlerInvocation: 'notStarted' });
            await expect(invoke({ commandId: COMMAND_ID, recordPin: { ...record, id: 'foreign-work' }, input: { operations } }))
                .resolves.toMatchObject({ ok: false, errorCode: 'client_not_available' });
            expect(handler).not.toHaveBeenCalled();
            expect(receive).not.toHaveBeenCalled();
            const boundInput = { ref, frameId: 'active-frame', expectedFrameRevision: 4, operations };
            const result = buildResult(boundInput);
            await expect(invoke({ commandId: COMMAND_ID, recordPin: record, input: { operations },
                context: { surface: 'agent', actionCaller: { kind: 'session', sessionId: 'editing-chat', starterDepth: 0, turnDepth: 0 } } }))
                .resolves.toEqual({ ok: true, result });
            expect(receive).toHaveBeenCalledExactlyOnceWith({ action: action.localId, input: boundInput, result }, 'editing-chat');
        } finally {
            await fixture.composition.unload();
        }
    });

    it.each([
        { turnOrigin: 'person', policy: 'confirmation' },
        { turnOrigin: 'synthetic', policy: 'confirmation' },
        { turnOrigin: 'before_person_input', policy: 'confirmation' },
        { turnOrigin: 'person', policy: 'fixed' },
        { turnOrigin: 'synthetic', policy: 'fixed' },
        { turnOrigin: 'before_person_input', policy: 'fixed' },
    ] as const)(
        'uses the current turn for mounted Actions through the shared Voice handle ($turnOrigin, $policy)', async ({ turnOrigin, policy }) => {
        const handler = vi.fn(async (value: unknown) => ({ applied: value }));
        const fixture = createCurrentUiClientActionFixture({ handler, surfaces: ['voice'],
            ...(policy === 'fixed' ? { personOnly: true } : {
                dangerLevel: 'writesRemote',
                confirmation: { title: 'Confirm client mutation', inputFields: [{ path: 'ticket', title: 'Ticket' }] },
            }),
        });
        await fixture.composition.reconcile([fixture.activation]);
        const store = await startSpokenConfirmation(clientHomeId, 'shared-mounted');
        const command: CurrentUiContextResolvedCommand = { id: COMMAND_ID,
            command: { kind: 'executeAction', action: CLIENT_ACTION_ID, input: { ticket: 'command' } },
            retirementSignal: new AbortController().signal };
        const snapshot: CurrentUiContextSnapshotV1 = { navigation: { area: 'settings', screen: 'settings_page' }, commands: [] };
        const unpublish = publishCommittedAppShellPluginUiProjection(() => fixture.projection);
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => fixture.projection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => snapshot, resolveCurrentUiCommand: id => id === command.id ? command : null,
                subscribe: () => () => {} },
        }));
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(clientHomeId);
        const { DaemonVoiceAgentClient } = await import('@/voice/agent/daemonVoiceAgentClient');
        const playHostText = vi.fn(async () => ({ status: 'completed' as const }));
        const handle: import('@/voice/agent/types').VoiceAgentHandle = {
            client: new DaemonVoiceAgentClient(account.accountLifetime.scope), accountLifetime: account.accountLifetime,
            voiceAgentId: 'mounted-voice-run', rpcSessionId: 'mounted-voice-carrier', backend: 'daemon',
            transcriptEpoch: 0, metadataSessionId: null, agentBackendId: 'codex',
            actionInvocation: { caller: { kind: 'host' }, surface: 'voice', authority: 'present_user' },
            toolTurnContext: { current: { turnOrigin, playHostText } },
        };
        const controller = new AbortController();
        const { createVoiceRunActionReverseHandler } = await import('@/voice/agent/voiceRunActionReverseHandler');
        const reverse = createVoiceRunActionReverseHandler(handle, 'contributed-voice');
        const invoke = (actionId: import('@happier-dev/protocol/actions/actionIds').ActionId, input: unknown, actionRequestId: string) =>
            reverse({ v: 1, actionId, input, voiceRun: { runId: handle.voiceAgentId, sessionId: handle.rpcSessionId,
                occurrenceId: 'mounted-voice-occurrence', turnId: 'mounted-voice-turn', actionRequestId } }, { signal: controller.signal });
        try {
            expect(await invoke('ui.current_context.read', {}, 'mounted-read')).toMatchObject({ v: 1,
                execution: { ok: true, result: snapshot } });
            if (policy === 'fixed') {
                const expected = turnOrigin === 'person' ? { ok: true, result: { ok: true } }
                    : { ok: false, errorCode: 'present_user_required' };
                const outcome = await invoke('action.invoke', { action: CLIENT_ACTION_ID, input: { ticket: 'direct' } }, 'mounted-action');
                if (turnOrigin === 'person') {
                    expect(handler).toHaveBeenCalledOnce();
                } else {
                    expect(handler).not.toHaveBeenCalled();
                }
                expect(outcome, JSON.stringify(outcome)).toMatchObject({ v: 1, execution: expected });

                const { createVoiceToolHandlers } = await import('@/voice/tools/handlers');
                const handlers = createVoiceToolHandlers({
                    currentServerId: clientHomeId,
                    resolveSessionId: () => null,
                    readVoiceAgentHandle: () => handle,
                });
                const named = JSON.parse(await handlers.invokeAction!({
                    action: CLIENT_ACTION_ID, input: { ticket: 'named' },
                }, { serverId: clientHomeId, turnOrigin, effectId: 'mounted-named-action', signal: controller.signal }));
                if (turnOrigin === 'person') {
                    expect(named).toMatchObject({ ok: true, result: { applied: { ticket: 'named' } } });
                    expect(handler).toHaveBeenCalledTimes(2);
                } else {
                    expect(named).toMatchObject({ ok: false, errorCode: 'present_user_required' });
                    expect(handler).not.toHaveBeenCalled();
                }
                return;
            }
            const runMountedAction = async (start: () => ReturnType<typeof invoke>) => {
                if (turnOrigin === 'person') return start();
                const opened = new Promise<'tap'>(resolve => { onVisibleVoiceConfirmation = () => resolve('tap'); });
                const callsBefore = handler.mock.calls.length;
                let pending!: ReturnType<typeof invoke>;
                await act(async () => { pending = start(); });
                try {
                    expect(await Promise.race([pending, opened])).toBe('tap');
                    expect(handler).toHaveBeenCalledTimes(callsBefore);
                    await modalScreen.pressByTestIdAsync('app-shell-confirmation-confirm');
                    return await pending;
                } finally {
                    onVisibleVoiceConfirmation = undefined;
                }
            };
            expect(await runMountedAction(() => invoke('ui.current_context.command.invoke', { commandId: COMMAND_ID }, 'mounted-command')))
                .toMatchObject({ v: 1, execution: { ok: true, result: { ok: true } } });
            expect(await runMountedAction(() => invoke('action.invoke', { action: CLIENT_ACTION_ID, input: { ticket: 'direct' } }, 'mounted-action')))
                .toMatchObject({ v: 1, execution: { ok: true, result: { ok: true } } });
            expect(handler.mock.calls.map(([input]) => input)).toEqual([{ ticket: 'command' }, { ticket: 'direct' }]);
            if (turnOrigin === 'person') {
                expect(playHostText).toHaveBeenCalledTimes(2);
                expect(visibleModalCount).toBe(0);
            } else {
                expect(playHostText).not.toHaveBeenCalled();
            }
        } finally {
            controller.abort(); account.dispose(); unregister(); unpublish(); store.resetVoiceSessionStoreForTests();
            await fixture.composition.unload();
        }
    });
    it.each(['native', 'command', 'generic', 'tap', 'unavailable', 'synthetic', 'initial', 'missing'] as const)('binds spoken confirmation to the prepared contributed inner effect (%s)', async runtimeShape => {
        const handler = vi.fn(async (value: unknown) => ({ applied: value }));
        const fixture = createCurrentUiClientActionFixture({ handler, surfaces: ['voice'], dangerLevel: 'writesRemote',
            confirmation: { title: 'Confirm client mutation', inputFields: [{ path: 'ticket', title: 'Ticket' }] } });
        const summary = 'Confirm client mutation\n\nTicket: original';
        await fixture.composition.reconcile([fixture.activation]);
        const { resetVoiceSessionStoreForTests } = await startSpokenConfirmation(clientHomeId, runtimeShape, runtimeShape !== 'tap');
        const command: CurrentUiContextResolvedCommand = { id: COMMAND_ID, command: { kind: 'executeAction', action: CLIENT_ACTION_ID, input: { ticket: 'original' } }, retirementSignal: new AbortController().signal };
        // Voice's AppShell port is always bound to the focused Account (production supplies its admitted
        // lifetime); without that scope the front door has no credential to derive spoken authority from.
        const unpublish = publishCommittedAppShellPluginUiProjection(() => fixture.projection);
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const port = createCurrentUiContextVoiceToolPort({
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => command, subscribe: () => () => {} },
            hostAction: { execute: createFrontDoorActionExecute(),
                context: { surface: 'voice', serverId: clientHomeId, expectedAccountId: 'current-ui-account' } },
            readProjection: () => fixture.projection, readNavigationBinding: () => null,
        });
        const { createVoiceToolHandlers } = await import('@/voice/tools/handlers');
        const playHostText = vi.fn(async () => runtimeShape === 'unavailable'
            ? { status: 'unavailable' as const, code: 'host_text_playback_unavailable' }
            : { status: 'completed' as const });
        const handlers = createVoiceToolHandlers({ resolveSessionId: () => null, currentServerId: clientHomeId, currentUiContext: port,
            playHostText,
        });
        const controller = new AbortController();
        const tappedConfirmation = new Promise<'tap'>(resolve => { onVisibleVoiceConfirmation = () => resolve('tap'); });
        let pending!: Promise<string>;
        const invoke = (ticket = 'original') =>
            (runtimeShape === 'generic' ? handlers.action_execute! : runtimeShape === 'command' ? handlers.invokeCurrentUiCommand! : handlers.invokeAction!)(runtimeShape === 'generic'
                ? { actionId: 'action.invoke', input: { action: CLIENT_ACTION_ID, input: { ticket } } }
                : runtimeShape === 'command' ? { commandId: COMMAND_ID } : { action: CLIENT_ACTION_ID, input: { ticket } },
            { serverId: clientHomeId, effectId: 'contributed-person-request', signal: controller.signal,
                ...(runtimeShape === 'missing' ? {} : { turnOrigin: runtimeShape === 'synthetic' ? 'synthetic' as const
                    : runtimeShape === 'initial' ? 'before_person_input' as const : 'person' as const }) });
        await act(async () => { pending = invoke(); });
        try {
            const result = await Promise.race([pending.then(JSON.parse), tappedConfirmation]);
            if (runtimeShape === 'tap' || runtimeShape === 'unavailable' || runtimeShape === 'synthetic' || runtimeShape === 'initial' || runtimeShape === 'missing') {
                expect(result).toBe('tap');
                expect(handler).not.toHaveBeenCalled();
                if (runtimeShape !== 'unavailable') expect(playHostText).not.toHaveBeenCalled();
                else expect(playHostText).toHaveBeenCalledWith(expect.objectContaining({ text: summary }));
                await modalScreen.pressByTestIdAsync('app-shell-confirmation-confirm');
                expect(JSON.parse(await pending)).toMatchObject({ ok: true, result: { applied: { ticket: 'original' } } });
                expect(handler).toHaveBeenCalledOnce();
                return;
            }
            expect(result).not.toBe('tap');
            if (runtimeShape === 'native' || runtimeShape === 'command' || runtimeShape === 'generic') {
                expect(playHostText).toHaveBeenCalledWith(expect.objectContaining({ text: summary }));
                expect(result).toMatchObject({ ok: true, result: { applied: { ticket: 'original' } } });
                expect(handler).toHaveBeenCalledOnce();
            }
        } finally { onVisibleVoiceConfirmation = undefined; controller.abort(); await pending.catch(() => {}); unpublish(); resetVoiceSessionStoreForTests(); await fixture.composition.unload(); }
    });
    it.each(['native', 'retired', 'session'] as const)('binds spoken confirmation to the exact daemon target and occurrence (%s)', async runtimeShape => {
        const store = await startSpokenConfirmation(actionHomeId, runtimeShape);
        let projection = createDaemonActionProjection({ dangerLevel: 'writesRemote',
            ...(runtimeShape === 'session' ? { sessionTarget: { field: 'sessionId', cardinality: 'one' } as const } : {}) });
        if (runtimeShape === 'session') {
            const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
            await loadSyncSingletonForTests();
            const { createSessionFixture, createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
            const targetSession = createSessionFixture({ id: 'voice-target', serverId: actionHomeId });
            const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
            const state = getStorage().getState();
            getStorage().setState({
                sessions: { ...state.sessions, [targetSession.id]: targetSession },
                sessionListRowsByServerId: { ...state.sessionListRowsByServerId,
                    [actionHomeId]: { ...state.sessionListRowsByServerId[actionHomeId],
                        [targetSession.id]: buildSessionListRenderableFromSession(targetSession) } },
            });
            const session = createPlainSessionByIdResponseFixture(targetSession);
            for (const suffix of ['', '?accessProjectionVersion=1']) {
                homes.answer(actionHomeId, `/v2/sessions/voice-target${suffix}`, { body: session });
            }
        }
        const operands = { ticket: 'original', ...(runtimeShape === 'session' ? { sessionId: 'voice-target' } : {}) };
        actionSchemasByQualifiedId.set(`${ACTION_ID.pluginId}/${ACTION_ID.localId}`, { inputSchema: {
            type: 'object', properties: { ticket: { type: 'string' }, sessionId: { type: 'string' } }, required: ['ticket'], additionalProperties: false,
        } });
        const effects = vi.fn(async (_input: unknown, _context: Readonly<{ invocation: ExternalActionRequesterInvocationV1 }>) => ({ applied: true }));
        await answerExternalActionAccountForHome(homes, actionHomeId, {
            actionId: 'action.invoke', machineId: 'machine-actions', tokenEpoch: 0, requesterInvocation: 'required',
            execute: effects,
        });
        const port = createCurrentUiContextVoiceToolPort({
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            readProjection: () => projection, readNavigationBinding: () => null,
        });
        const playHostText = vi.fn(async () => {
            if (runtimeShape === 'retired') {
                const key = `${ACTION_ID.pluginId}/${ACTION_ID.localId}`;
                projection = { ...projection, actionsById: { [key]: { ...projection.actionsById[key]!, occurrenceId: 'replacement-occurrence' } } };
            }
            return { status: 'completed' as const };
        });
        const controller = new AbortController();
        const invoke = async () => JSON.stringify(await requireActionInvoker(port)({
            action: ACTION_ID, input: operands, signal: controller.signal,
            spokenActionRequest: { actionRequestId: 'daemon-person-request', turnOrigin: 'person', playHostText },
        }));
        const tapped = new Promise<'tap'>(resolve => { onVisibleVoiceConfirmation = () => resolve('tap'); });
        let pending!: Promise<string>;
        await act(async () => { pending = invoke(); });
        try {
            const result = await Promise.race([pending.then(JSON.parse), tapped]);
            expect(result).not.toBe('tap');
            if (runtimeShape === 'retired') {
                expect(result).toMatchObject({ ok: false });
                expect(effects).not.toHaveBeenCalled();
            } else {
                expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { applied: true } });
                expect(effects).toHaveBeenCalledOnce();
                if (runtimeShape === 'native' || runtimeShape === 'session') {
                    expect(playHostText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Confirm ticket creation' }));
                }
                expect(effects.mock.calls[0]![0]).toMatchObject({ action: ACTION_ID, input: operands,
                    expectedContributorOccurrenceId: 'acme-triage-occurrence-27' });
                expect(effects.mock.calls[0]![1].invocation).toMatchObject({ surface: 'voice',
                    presentUserConfirmation: { actionId: 'action.invoke', target: { kind: 'machine', machineId: 'machine-actions' } } });
                if (runtimeShape === 'session') {
                    // A Session operand must not re-enter the dispatcher and
                    // normalize the same operation before its inner read-back.
                    expect(daemonReply.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ)).toHaveLength(1);
                }
            }
        } finally { onVisibleVoiceConfirmation = undefined; controller.abort(); await pending.catch(() => {}); store.resetVoiceSessionStoreForTests(); }
    });
    it('dispatches shared cross-plugin controls with admission-time row custody, viewer confirmation and target CAS', async () => {
        const { definePlugin } = await import('@happier-dev/plugin-sdk');
        const { defineProtocolObject, defineProtocolNumber, defineProtocolString } = await import('@happier-dev/plugin-sdk/protocol');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { installPortableAccountPluginForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
        const { dispatchPluginDeclarativeButton } = await import('@/components/plugins/surfaces/pluginDeclarativeButtonDispatch');
        const account = await captureLazyActionAccountContext(actionHomeId);
        let revision = 1;
        let effects = 0;
        let handlerEntries = 0;
        const received: Array<Readonly<{ sessionId: string; surface: string; callerKind?: string }>> = [];
        const authored = definePlugin({ id: 'acme.row-control-target', version: '1.0.0', displayName: 'External row control target',
            actions: { apply: { title: 'Apply the current revision', surfaces: ['ui'], dangerLevel: 'writesRemote',
                confirmation: { title: 'Apply this revision?' },
                execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activate' } },
                inputSchema: defineProtocolObject({ expectedRevision: defineProtocolNumber({ integer: true }),
                    sessionId: defineProtocolString() }, { policy: 'closed' }),
                run: async (value, context) => {
                    handlerEntries += 1;
                    received.push({ sessionId: value.sessionId, surface: context.surface,
                        ...(context.caller ? { callerKind: context.caller.kind } : {}) });
                    if (value.expectedRevision !== revision) return { applied: false, revision };
                    revision += 1;
                    effects += 1;
                    return { applied: true, revision };
                },
            } } });
        const installed = await installPortableAccountPluginForTest({ manifest: authored.manifest,
            activate: api => authored.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activate' }),
            accountLifetime: account.accountLifetime });
        let currentProjection = installed.projection;
        let projectionChanged = () => {};
        const unpublish = publishCommittedAppShellPluginUiProjection(read => read?.scope.accountId === account.accountId
            && areServerProfileIdentifiersEquivalent(read.scope.serverId, account.serverId) ? currentProjection : null,
        undefined, listener => { projectionChanged = listener; return () => {}; });
        const row = PluginSessionInboxRowV1Schema.parse({ id: 'external-row',
            session: { serverId: account.serverId, sessionId: 'row-session' }, title: 'External review', detail: null,
            detailResource: { pluginId: 'acme.inbox-producer', resourceId: 'row-detail' }, controls: [
                { id: 'Continue / now', label: 'Continue', effect: { kind: 'action', invocation: {
                    action: { pluginId: authored.manifest.id, localId: 'apply' }, input: { expectedRevision: 1, sessionId: 'row-session' },
                } } },
                { id: 'Open', label: 'Open', effect: { kind: 'open', page: { pageId: 'review', subPath: 'items/124' } } },
            ],
        });
        const [button, open] = row.controls ?? [];
        if (!button || !open) throw new Error('Expected admitted Inbox controls');
        let current = true;
        const dispatch = (input?: Readonly<{ expectedRevision: number; sessionId: string }>, signal?: AbortSignal) => dispatchPluginDeclarativeButton({
            button, ownerPluginId: 'acme.inbox-producer', scope: account.accountLifetime.scope,
            defaultRoute: '/inbox', sessionId: row.session.sessionId, isCurrent: () => current,
            ...(input ? { input } : {}),
            ...(signal ? { signal } : {}),
        });
        const confirm = async (start: () => ReturnType<typeof dispatch>, beforeConfirm?: () => void) => {
            await vi.waitFor(() => expect(modalScreen.findByTestId('app-shell-confirmation-confirm')).toBeNull());
            let pending!: ReturnType<typeof dispatch>;
            await act(async () => { pending = start(); });
            await vi.waitFor(() => expect(modalScreen.findByTestId('app-shell-confirmation-confirm')).not.toBeNull());
            beforeConfirm?.();
            await modalScreen.pressByTestIdAsync('app-shell-confirmation-confirm');
            return pending;
        };
        try {
            expect(await dispatchPluginDeclarativeButton({ button: open, ownerPluginId: 'acme.inbox-producer',
                scope: account.accountLifetime.scope, defaultRoute: '/inbox', isCurrent: () => current }))
                .toEqual({ kind: 'open', route: `/plugins/acme.inbox-producer/review/items/124?serverId=${encodeURIComponent(account.serverId)}` });
            expect(await confirm(() => dispatch(), () => {
                current = false;
                currentProjection = { ...currentProjection, actionsById: Object.fromEntries(Object.entries(currentProjection.actionsById)
                    .map(([id, action]) => [id, { ...action }])) };
                projectionChanged();
            })).toMatchObject({ kind: 'action', result: { ok: true, result: { applied: true, revision: 2 } } });
            expect(effects).toBe(1);
            expect(received).toEqual([{ sessionId: 'row-session', surface: 'ui' }]);
            expect(await dispatch()).toEqual({ kind: 'unavailable' });
            current = true;
            // The target Action owns replay admission: the unchanged producer
            // input reaches its real handler again, and its CAS grants nothing.
            expect(await confirm(() => dispatch())).toMatchObject({ kind: 'action', result: { ok: true, result: { applied: false, revision: 2 } } });
            expect(handlerEntries).toBe(2);
            expect(effects).toBe(1);
            // A stale row cannot admit a new press. An explicit cancellation
            // still belongs to the admitted operation rather than its renderer.
            const cancellation = new AbortController();
            let retiring!: ReturnType<typeof dispatch>;
            await vi.waitFor(() => expect(modalScreen.findByTestId('app-shell-confirmation-confirm')).toBeNull());
            await act(async () => { retiring = dispatch(undefined, cancellation.signal); });
            await vi.waitFor(() => expect(modalScreen.findByTestId('app-shell-confirmation-confirm')).not.toBeNull());
            await act(async () => { cancellation.abort(); });
            await retiring;
            expect(handlerEntries).toBe(2);
            expect(revision).toBe(2);
            expect(daemonRequests).toEqual([]);
        } finally { unpublish(); await installed.dispose(); account.dispose(); }
    });

    it('executes a parsed external native notification binding with captured scope and per-notice input', async () => {
        const actionProjection = createDaemonActionProjection({ surfaces: ['ui'] });
        const category = PluginProjectedNotificationCategoryEntryV1Schema.parse({
            id: `${ACTION_ID.pluginId}/review`, pluginId: ACTION_ID.pluginId, pluginVersion: '1.0.0',
            occurrenceId: 'acme-triage-occurrence-27', definition: { id: 'review', title: 'Review', kind: 'plugin', eventIds: [],
                buttons: [
                    { id: 'Ship 🚀', label: 'Ship this', effect: { kind: 'action', invocation: { action: ACTION_ID, input: { title: 'default title' } } } },
                    { id: 'Show / review', label: 'Show review', effect: { kind: 'open' } },
                ] },
        });
        const projection: PluginUiProjectionModel = { ...actionProjection, notificationCategoriesById: { [category.id]: category } };
        const unpublish = publishCommittedAppShellPluginUiProjection(() => projection);
        // The front door runs an Action that carries a requester invocation through the Home's
        // Account transport; the executing Machine's installation key pin comes from the canonical producer.
        const execute = vi.fn(async (_input: unknown, _context: Readonly<{ invocation: ExternalActionRequesterInvocationV1 }>) => ({ ticketId: 'native-button-ticket' }));
        await answerExternalActionAccountForHome(homes, actionHomeId, {
            actionId: 'action.invoke', machineId: 'machine-actions', tokenEpoch: 0, requesterInvocation: 'required', execute,
        });
        const { parseNotificationTap } = await import('@/activity/notifications/notificationRouting');
        const { executePluginNotificationButton } = await import('@/activity/notifications/pluginNotificationActions');
        const commandFor = (buttonId: string, buttonInputs?: Record<string, { title: string }>) => {
            const parsed = parseNotificationTap({ defaultActionIdentifier: 'default', response: {
                actionIdentifier: `happier.pluginNotification.v1/${ACTION_ID.pluginId}/review/${encodeURIComponent(buttonId)}`,
                notification: { request: { identifier: 'external-button-notice', content: { data: {
                    v: 1, topic: 'account_notice', serverId: actionHomeId, serverUrl: 'https://current-ui-actions.test',
                    accountId: 'current-ui-account', artifactId: 'external-notice',
                    source: { kind: 'plugin', pluginId: ACTION_ID.pluginId, itemId: 'review-124' },
                    page: { pageId: 'review', subPath: 'items/124' },
                    pluginNotification: { pluginId: ACTION_ID.pluginId, categoryId: 'review', occurrenceId: 'acme-triage-occurrence-27',
                        clientRequestId: 'notice-send-one', ...(buttonInputs ? { buttonInputs } : {}) },
                } } } },
            } });
            if (parsed?.command.kind !== 'openNotice') throw new Error('Expected parsed plugin notice button');
            return parsed.command;
        };
        try {
            const open = commandFor('Show / review');
            expect(await executePluginNotificationButton(open, { allowExecution: true })).toBe(open.route);
            expect(daemonRequests).toEqual([]);
            const action = commandFor('Ship 🚀', { 'Ship 🚀': { title: 'notice-selected title' } });
            expect(await executePluginNotificationButton(action, { allowExecution: true })).toBeNull();
            expect(execute).toHaveBeenCalledOnce();
            expect(execute.mock.calls[0]![0]).toMatchObject({ input: { title: 'notice-selected title' },
                expectedContributorOccurrenceId: 'acme-triage-occurrence-27' });
            expect(execute.mock.calls[0]![1].invocation).toMatchObject({ surface: 'ui' });
            execute.mockClear();
            expect(await executePluginNotificationButton(commandFor('Ship 🚀'), { allowExecution: true })).toBeNull();
            expect(execute.mock.calls[0]![0]).toMatchObject({ input: { title: 'default title' } });
            execute.mockClear();
            expect(await executePluginNotificationButton(action, { allowExecution: false })).toBe(action.route);
            expect(execute).not.toHaveBeenCalled();
            expect(visibleModalCount).toBe(0);
        } finally { unpublish(); }
    });

    it('falls back from native notification buttons requiring review or carrying a stale category or foreign Account', async () => {
        const category = PluginProjectedNotificationCategoryEntryV1Schema.parse({
            id: `${ACTION_ID.pluginId}/review`, pluginId: ACTION_ID.pluginId, pluginVersion: '1.0.0',
            occurrenceId: 'acme-triage-occurrence-27', definition: { id: 'review', title: 'Review', kind: 'plugin', eventIds: [],
                buttons: [{ id: 'Ship 🚀', label: 'Ship this', effect: { kind: 'action', invocation: { action: ACTION_ID, input: {} } } }] },
        });
        const projection: PluginUiProjectionModel = { ...createDaemonActionProjection({ surfaces: ['ui'], dangerLevel: 'writesRemote' }),
            notificationCategoriesById: { [category.id]: category } };
        const unpublish = publishCommittedAppShellPluginUiProjection(() => projection);
        const { parseNotificationTap } = await import('@/activity/notifications/notificationRouting');
        const { executePluginNotificationButton } = await import('@/activity/notifications/pluginNotificationActions');
        try {
            for (const [accountId, occurrenceId] of [['current-ui-account', 'acme-triage-occurrence-27'],
                ['current-ui-account', 'retired-category'], ['foreign-account', 'acme-triage-occurrence-27']]) {
                const parsed = parseNotificationTap({ defaultActionIdentifier: 'default', response: {
                    actionIdentifier: `happier.pluginNotification.v1/${ACTION_ID.pluginId}/review/${encodeURIComponent('Ship 🚀')}`,
                    notification: { request: { identifier: 'external-button-refused', content: { data: {
                        v: 1, topic: 'plugin_session', serverId: actionHomeId, serverUrl: 'https://current-ui-actions.test', accountId,
                        sessionId: 'native-source-session', pluginNotification: { pluginId: ACTION_ID.pluginId, categoryId: 'review',
                            occurrenceId, clientRequestId: 'notice-send-refused' },
                    } } } },
                } });
                if (parsed?.command.kind !== 'openNotice') throw new Error('Expected parsed plugin Session notice');
                expect(await executePluginNotificationButton(parsed.command, { allowExecution: true })).toBe(parsed.command.route);
            }
            expect(daemonRequests).toEqual([]);
            expect(homes.requests.filter(request => request.path === '/v1/artifacts' && request.input != null)).toEqual([]);
            expect(visibleModalCount).toBe(0);
        } finally { unpublish(); }
    });

    it('runs an exact captured-scope native Action without a mounted port and retains one-shot preparation', async () => {
        const projection = createDaemonActionProjection({ surfaces: ['ui'], operation: {
            version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' },
        } });
        const unpublish = publishCommittedAppShellPluginUiProjection(read => areServerProfileIdentifiersEquivalent(read?.scope.serverId, actionHomeId)
            && read?.scope.accountId === 'current-ui-account' ? projection : null);
        // The front door runs an Action that carries a requester invocation through the Home's
        // Account transport; the executing Machine's installation key pin comes from the canonical producer.
        const execute = vi.fn(async (_input: unknown, _context: Readonly<{ invocation: ExternalActionRequesterInvocationV1; requestId?: string }>) => ({ ticketId: 'native-ticket' }));
        await answerExternalActionAccountForHome(homes, actionHomeId, {
            actionId: 'action.invoke', machineId: 'machine-actions', tokenEpoch: 0, requesterInvocation: 'required', execute,
        });
        try {
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            const prepared = await createFrontDoorActionExecute().prepare('action.invoke', {
                action: ACTION_ID, input: { title: 'native ticket' },
            }, { surface: 'ui', serverId: actionHomeId, expectedAccountId: 'current-ui-account',
                expectedContributedActionOccurrenceId: 'acme-triage-occurrence-27', interactivePresentation: 'unavailable',
                actionRequestId: 'native-contributed-request' });
            expect(prepared.kind).toBe('ready');
            expect(daemonRequests).toEqual([]);
            if (prepared.kind !== 'ready') throw new Error('Expected captured-scope prepared invocation');
            const result = prepared.invocation.run();
            expect(prepared.invocation.run()).toBe(result);
            await expect(result).resolves.toEqual({ ok: true, result: { ticketId: 'native-ticket' } });
            expect(execute).toHaveBeenCalledOnce();
            expect(execute.mock.calls[0]![0]).toMatchObject({ expectedContributorOccurrenceId: 'acme-triage-occurrence-27' });
            expect(execute.mock.calls[0]![1]).toMatchObject({ requestId: 'native-contributed-request', invocation: { surface: 'ui' } });
            expect(visibleModalCount).toBe(0);
        } finally { unpublish(); }
    });

    it('refuses native interactive review and retired occurrences before a prompt or contributed effect', async () => {
        let projection: PluginUiProjectionModel | null = createDaemonActionProjection({ dangerLevel: 'writesRemote', surfaces: ['ui'] });
        const unpublish = publishCommittedAppShellPluginUiProjection(() => projection);
        try {
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            const execute = createFrontDoorActionExecute();
            const context = { surface: 'ui' as const, serverId: actionHomeId, expectedAccountId: 'current-ui-account',
                interactivePresentation: 'unavailable' as const, expectedContributedActionOccurrenceId: 'acme-triage-occurrence-27' };
            await expect(execute('action.invoke', { action: ACTION_ID, input: {} }, context))
                .resolves.toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
            projection = createDaemonActionProjection({ surfaces: ['ui'] });
            await expect(execute('action.invoke', { action: ACTION_ID, input: {} }, {
                ...context, expectedContributedActionOccurrenceId: 'retired-occurrence',
            })).resolves.toMatchObject({ ok: false, errorCode: 'plugin_action_generation_retired' });
            const prepared = await execute.prepare('action.invoke', { action: ACTION_ID, input: {} }, context);
            expect(prepared.kind).toBe('ready');
            projection = null;
            if (prepared.kind !== 'ready') throw new Error('Expected prepared invocation');
            await expect(prepared.invocation.run()).resolves.toMatchObject({ ok: false });
            expect(visibleModalCount).toBe(0);
            expect(daemonRequests).toEqual([]);
        } finally { unpublish(); }
    });

    it('retains ordinary foreground confirmation for an exact captured-scope Action without a mounted port', async () => {
        const projection = createDaemonActionProjection({ dangerLevel: 'writesRemote', surfaces: ['ui'] });
        const unpublish = publishCommittedAppShellPluginUiProjection(() => projection);
        // The front door runs an Action that carries a requester invocation through the Home's
        // Account transport; the executing Machine's installation key pin comes from the canonical producer.
        const execute = vi.fn(async (_input: unknown, _context: Readonly<{ invocation: ExternalActionRequesterInvocationV1 }>) => ({ applied: true }));
        await answerExternalActionAccountForHome(homes, actionHomeId, {
            actionId: 'action.invoke', machineId: 'machine-actions', tokenEpoch: 0, requesterInvocation: 'required', execute,
        });
        try {
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            let pending!: ReturnType<ReturnType<typeof createFrontDoorActionExecute>>;
            await act(async () => { pending = createFrontDoorActionExecute()('action.invoke', { action: ACTION_ID, input: {} }, {
                surface: 'ui', serverId: actionHomeId, expectedAccountId: 'current-ui-account',
                expectedContributedActionOccurrenceId: 'acme-triage-occurrence-27',
            }); });
            await vi.waitFor(() => expect(modalScreen.findByTestId('app-shell-confirmation-confirm')).not.toBeNull());
            expect(daemonRequests).toEqual([]);
            await modalScreen.pressByTestIdAsync('app-shell-confirmation-confirm');
            await expect(pending).resolves.toEqual({ ok: true, result: { applied: true } });
        } finally { unpublish(); }
    });

    it('retains the captured Home when a mounted foreground port exposes a different origin', async () => {
        const projection = createDaemonActionProjection({ surfaces: ['ui'] });
        const key = `${ACTION_ID.pluginId}/${ACTION_ID.localId}`;
        const ambient: PluginUiProjectionModel = { ...projection, actionsById: { [key]: {
            ...projection.actionsById[key]!, hostOrigin: { ...ACTION_ORIGIN, serverId: clientHomeId,
                machineId: 'machine-current-ui-client-action' },
        } } };
        const unpublish = publishCommittedAppShellPluginUiProjection(() => projection);
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => ambient, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        }));
        // The front door runs an Action that carries a requester invocation through the Home's
        // Account transport; the executing Machine's installation key pin comes from the canonical producer.
        const execute = vi.fn(async (_input: unknown, _context: Readonly<{ invocation: ExternalActionRequesterInvocationV1 }>) => ({ applied: true }));
        await answerExternalActionAccountForHome(homes, actionHomeId, {
            actionId: 'action.invoke', machineId: 'machine-actions', tokenEpoch: 0, requesterInvocation: 'required', execute,
        });
        try {
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            await expect(createFrontDoorActionExecute()('action.invoke', { action: ACTION_ID, input: {} }, {
                surface: 'ui', serverId: actionHomeId, expectedAccountId: 'current-ui-account',
                expectedContributedActionOccurrenceId: 'acme-triage-occurrence-27',
            })).resolves.toEqual({ ok: true, result: { applied: true } });
            // The captured Home, not the mounted port's other origin, answered.
            expect(execute).toHaveBeenCalledOnce();
        } finally { unregister(); unpublish(); }
    });

    it('refuses a client-target native Action before entering its declared UI handler', async () => {
        const handler = vi.fn(async () => ({ applied: true }));
        const fixture = createCurrentUiClientActionFixture({ handler, surfaces: ['ui'] });
        await fixture.composition.unload();
        const unpublish = publishCommittedAppShellPluginUiProjection(() => fixture.projection);
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            await expect(createFrontDoorActionExecute()('action.invoke', { action: CLIENT_ACTION_ID, input: {} }, {
                surface: 'ui', serverId: clientHomeId, expectedAccountId: 'current-ui-account',
                expectedContributedActionOccurrenceId: fixture.action.occurrenceId, interactivePresentation: 'unavailable',
            })).resolves.toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
            expect(handler).not.toHaveBeenCalled();
            expect(visibleModalCount).toBe(0);
        } finally { unpublish(); await fixture.composition.unload(); }
    });

    it('uses the captured Account Action policy while another Account is focused', async () => {
        const { definePlugin } = await import('@happier-dev/plugin-sdk');
        const { defineProtocolObject } = await import('@happier-dev/plugin-sdk/protocol');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { installPortableAccountPluginForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
        const accountId = 'native-action-account';
        const serverUrl = 'https://captured-native-account.test';
        const serverId = await homes.addHome({ name: 'Captured Account', serverUrl, accountId, currentAccount: true });
        const credentials = await TokenStorage.setCredentialsForServerUrlWithRollback(serverUrl, { serverId }, {
            token: createAccountTokenForTests(accountId, { currentAccount: true }),
        });
        if (!credentials) throw new Error('Captured Account credential unavailable');
        credentialsToRestore.push(credentials);
        homes.answer(serverId, '/v1/auth/ping', { body: { ok: true } });
        const account = await captureLazyActionAccountContext(serverId);
        let effects = 0;
        const authored = definePlugin({ id: 'acme.native-account', version: '1.0.0', displayName: 'Native Account',
            actions: { apply: { title: 'Apply', surfaces: ['ui'],
                execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activate' } },
                inputSchema: defineProtocolObject({}, { policy: 'closed' }),
                run: async () => { effects += 1; return { applied: true }; },
            } } });
        const installed = await installPortableAccountPluginForTest({ manifest: authored.manifest,
            activate: api => authored.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activate' }),
            accountLifetime: account.accountLifetime });
        const action = { pluginId: authored.manifest.id, localId: 'apply' };
        const unpublish = publishCommittedAppShellPluginUiProjection(read => areServerProfileIdentifiersEquivalent(read?.scope.serverId, serverId)
            && read?.scope.accountId === accountId ? installed.projection : null);
        // The focused Account's policy forbids the Action; the addressed
        // Account's baseline allows it, so ambient settings would be decisive.
        getStorage().getState().activateProfileScope({ serverId: publicHomeId, accountId: 'current-ui-account' });
        getStorage().getState().applySettingsLocal({ actionsSettingsV1: { v: 1,
            actions: { [formatQualifiedPluginActionId(action)]: { disabledSurfaces: ['ui'] } } } });
        try {
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            await expect(createFrontDoorActionExecute()('action.invoke', { action, input: {} }, {
                surface: 'ui', serverId, expectedAccountId: accountId, interactivePresentation: 'unavailable',
                expectedContributedActionOccurrenceId: installed.projection.actionsById[`${action.pluginId}/${action.localId}`]!.occurrenceId,
            })).resolves.toEqual({ ok: true, result: { applied: true } });
            expect(effects).toBe(1);
            expect(visibleModalCount).toBe(0);
        } finally { unpublish(); await installed.dispose(); account.dispose(); }
    });

    it('reads exact Account schemas on demand when the listed descriptor carries no schema', async () => {
        const { definePlugin } = await import('@happier-dev/plugin-sdk');
        const { defineProtocolObject } = await import('@happier-dev/plugin-sdk/protocol');
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://current-ui-public.test',
            accountId: 'current-ui-account', request: homes.request });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected current Account');
        const authored = definePlugin({ id: 'acme.cold-schema', version: '1.0.0', displayName: 'Cold schema',
            actions: { read: { title: 'Read', surfaces: ['ui', 'voice'],
                execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activate' } },
                inputSchema: defineProtocolObject({}, { policy: 'closed' }), run: async () => null },
            guide: { title: 'Guide', surfaces: ['agent', 'plugin'], inputSchema: defineProtocolObject({}, { policy: 'closed' }), run: async () => null } } });
        const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
            activate: api => authored.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activate' }), accountLifetime: lifetime });
        const key = `${authored.manifest.id}/read`;
        const { accountActionDeclaration: _declaration, ...descriptor } = installed.projection.actionsById[key]!;
        const projection = { ...installed.projection, actionsById: { [key]: descriptor } };
        const port = createCurrentUiContextVoiceToolPort({ invocationSurface: 'ui', readProjection: () => projection,
            readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} } });
        try {
            expect(await port.readCurrentContributedActionSchemas?.(formatQualifiedPluginActionId({ pluginId: authored.manifest.id, localId: 'read' })))
                .toMatchObject({ inputSchema: { type: 'object', additionalProperties: false } });
            // Before anything of the plugin is open, the App lists none of its Actions. The Account still knows them.
            const cold = createCurrentUiContextVoiceToolPort({ invocationSurface: 'ui', readProjection: () => EMPTY_PLUGIN_UI_PROJECTION,
                readNavigationBinding: () => null,
                clientExecutableAdmission: { read: () => ({ projection: null, platform: 'web', activation: { status: 'ready' }, accountLifetime: lifetime }), subscribe: () => () => {} },
                reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} } });
            const readCold = (localId: string, surface?: 'allSurfaces') => cold.readCurrentContributedActionSchemas?.(
                formatQualifiedPluginActionId({ pluginId: authored.manifest.id, localId }), undefined, surface);
            for (const localId of ['read', 'guide']) expect(await readCold(localId, 'allSurfaces'))
                .toMatchObject({ inputSchema: { type: 'object', additionalProperties: false } });
            expect(await readCold('guide')).toBeNull();
            expect(await readCold('missing', 'allSurfaces')).toBeNull();
            // The same answer reaches a page that asks for the Action through the ordinary executor.
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const unregister = registerCurrentUiContextActionPort(() => cold);
            try {
                const ask = (localId: string) => createDefaultActionExecutor().execute('action.spec.get', {
                    id: formatQualifiedPluginActionId({ pluginId: authored.manifest.id, localId }), includeOutputSchema: false,
                }, { surface: 'plugin', authority: 'present_user', actionCaller: { kind: 'plugin', pluginId: 'acme.asking' } });
                expect(await ask('guide')).toMatchObject({ ok: true, result: { actionSpec: { title: 'Guide' } } });
                expect(await ask('missing')).toMatchObject({ ok: false });
            } finally { unregister(); }
        } finally { await installed.dispose(); await connection.dispose(); }
    });

    it.each(['ready', 'aborted', 'absent'] as const)(
        'settles a one-shot Action read during Account activation (%s)', async settlement => {
        const { definePlugin } = await import('@happier-dev/plugin-sdk');
        const { defineProtocolObject } = await import('@happier-dev/plugin-sdk/protocol');
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
        const { AppShellPluginUiProjectionValueProvider, useAppShellPluginUiProjection } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { CurrentUiContextBridge } = await import('./CurrentUiContextProvider');
        const { CurrentUiContextActionHost } = await import('./currentUiContextVoiceToolPort');
        const { readCurrentUiContextActionReader } = await import('./currentUiContextActionRuntime');
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://current-ui-public.test',
            accountId: 'current-ui-account', request: homes.request });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Account lifetime missing');
        let reads = 0;
        const authored = definePlugin({ id: 'acme.cold-catalog', version: '1.0.0', displayName: 'Cold catalog',
            actions: { read: { title: 'Read', surfaces: ['ui'],
                execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activate' } },
                inputSchema: defineProtocolObject({}, { policy: 'closed' }),
                run: async () => { reads += 1; return { offered: true }; },
            } } });
        const install = () => installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
            activate: api => authored.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activate' }),
            accountLifetime: lifetime });
        const installed = await install();
        await getInstalledPluginUiClientExecutableComposition().invalidatePlugin(authored.manifest.id);
        let replacement: typeof installed | undefined;
        let projection: PluginUiProjectionModel | null = installed.projection;
        let published = false;
        function AppShell() {
            const defaults = useAppShellPluginUiProjection(value => value);
            return React.createElement(AppShellPluginUiProjectionValueProvider, { declarationReady: true,
                value: { ...defaults, pluginUiProjection: projection, phase: 'current',
                    clientExecutableActivation: { status: published ? 'ready' : 'establishing' },
                    accountLifetime: lifetime, serverId: lifetime.scope.serverId },
                children: React.createElement(CurrentUiContextBridge, { publisher: null,
                    reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
                    children: React.createElement(CurrentUiContextActionHost) }),
            });
        }
        const screen = await renderScreen(React.createElement(AppShell));
        const controller = new AbortController();
        const currentPort = readCurrentUiContextActionReader({ surface: 'ui' });
        if (!currentPort?.invokeAction) throw new Error('Action invocation missing');
        let outcome: 'pending' | 'settled' = 'pending';
        const pending = currentPort.invokeAction({ action: { pluginId: authored.manifest.id, localId: 'read' },
            input: {}, signal: controller.signal }).then(result => { outcome = 'settled'; return result; });
        try {
            await act(async () => {});
            expect(outcome).toBe('pending');
            expect(reads).toBe(0);
            if (settlement === 'ready') { replacement = await install(); projection = replacement.projection; }
            if (settlement === 'aborted') controller.abort();
            if (settlement === 'absent') projection = null;
            published = true;
            await screen.update(React.createElement(AppShell));
            const result = await pending;
            expect(result, JSON.stringify(result)).toMatchObject(settlement === 'ready'
                ? { ok: true, result: { offered: true } } : { ok: false, code: 'unavailable' });
            expect(reads).toBe(settlement === 'ready' ? 1 : 0);
        } finally {
            controller.abort(); await pending; await screen.unmount();
            await replacement?.dispose(); await installed.dispose(); await connection.dispose();
        }
    });

    it('enables the investigation controls when Retry outlasts Machine client Action replacement', async () => {
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { AppShellPluginUiProjectionValueProvider, useAppShellPluginUiProjection } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { CurrentUiContextBridge } = await import('./CurrentUiContextProvider');
        const { CurrentUiContextActionHost } = await import('./currentUiContextVoiceToolPort');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { createAccountNoticeInvestigation } = await import('@/hooks/inbox/accountNoticeInvestigation');
        const { useBoundFailureInvestigation } = await import('@/hooks/inbox/useInvestigateFailure');
        const { InvestigationAgentActionButtons } = await import('@/components/inbox/detail/InvestigationAgentActionButtons');
        const { AgentActionButton } = await import('@happier-dev/plugin-ui/components');
        const { waitForTestEvent } = await import('@/dev/testkit');
        // Retry settles through a lazy Account declaration, which reads the Home's plugin availability census.
        // This Home has no intent for any plugin, but answers each exact intent read the client names.
        const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
        const { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentsListActionInputV1Schema,
            PluginAvailabilityIntentsListActionOutputV1Schema } = await import('@happier-dev/protocol/plugins/availability');
        const materializationsPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'];
        homes.answer(clientHomeId, `POST ${materializationsPath}`, { select: async () => {
            const response = createEmptyAccountBootstrapHttpResponse(materializationsPath, { method: 'POST' });
            if (!response) throw new Error(`Missing empty Account fixture: ${materializationsPath}`);
            return { body: await response.json() };
        } });
        homes.answer(clientHomeId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`, {
            select: input => {
                const { knownPluginIds, pluginIds } = PluginAvailabilityIntentsListActionInputV1Schema.parse(input);
                return { body: PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 0, pluginIds: [],
                    failedPluginIds: [], intentReads: (knownPluginIds ?? pluginIds ?? []).map(pluginId => ({ pluginId,
                        response: { availabilityCursor: 0, hostingCapability: { enabled: false }, intent: null, release: null,
                            packageAssets: [], uiArtifacts: [] } })) }) };
            },
        });
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://current-ui-client.test',
            accountId: 'current-ui-account', request: homes.request });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected current Account');
        const retired = createCurrentUiClientActionFixture({
            surfaces: ['ui'], handler: async () => ({ kind: 'presentation',
                outcome: { kind: 'unavailable', code: 'plugin_action_generation_retired' } }),
        });
        const choices = [
            { actionId: 'investigate', label: 'Investigate', launchMode: 'start', startable: true },
            { actionId: 'fix', label: 'Fix this deploy', launchMode: 'review', startable: true },
        ] as const;
        const successor = createCurrentUiClientActionFixture({
            occurrenceId: 'replacement-catalog', surfaces: ['ui'],
            handler: async () => ({ kind: 'actions', actions: choices.map(choice => ({ ...choice })) }),
        });
        const owner = createAccountNoticeInvestigation({ scope: lifetime.scope, isCurrent: lifetime.isCurrent,
            execute: createFrontDoorActionExecute(),
            binding: { pluginId: CLIENT_ACTION_ID.pluginId, action: CLIENT_ACTION_ID.localId },
        });
        const subject = { kind: 'deploymentReceipt', serverId: lifetime.scope.serverId,
            environmentId: 'environment', deploymentId: 'failed-receipt' } as const;
        // A Machine's client Action is addressed by its Machine, as `useInvestigateFailure` binds the failing Environment's.
        const externalActionTarget = { kind: 'machine', machineId: CLIENT_ACTION_HOST_ORIGIN.machineId } as const;
        const investigation = {
            readAgentActions: (includeDefault: boolean, options?: Parameters<typeof owner.readAgentActions>[2]) =>
                owner.readAgentActions(subject, includeDefault, { ...options, externalActionTarget }),
            launch: (intent: Parameters<typeof owner.launch>[1], options?: Parameters<typeof owner.launch>[2]) =>
                owner.launch(subject, intent, { ...options, externalActionTarget }),
        };
        const reader = { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} };
        let fixture = retired;
        let establishing = false;
        let status: ReturnType<typeof useBoundFailureInvestigation> | undefined;
        function Controls() {
            const state = useBoundFailureInvestigation(investigation, { agentActions: 'withDefault' });
            status = state;
            return React.createElement(InvestigationAgentActionButtons, {
                actions: state.actions ?? [], pending: state.pending,
                catalogOutcome: state.catalogOutcome, onRetry: state.retryCatalog, compact: false, onLaunch() {},
            });
        }
        function Shell() {
            const defaults = useAppShellPluginUiProjection(value => value);
            return React.createElement(AppShellPluginUiProjectionValueProvider, { declarationReady: true,
                value: { ...defaults, pluginUiProjection: fixture.projection, phase: 'current',
                    clientExecutableActivation: { status: establishing ? 'establishing' : 'ready' },
                    accountLifetime: lifetime, serverId: lifetime.scope.serverId },
                children: React.createElement(CurrentUiContextBridge, { publisher: null, reader },
                    React.createElement(React.Fragment, null, React.createElement(CurrentUiContextActionHost), React.createElement(Controls))),
            });
        }
        const { composition } = retired;
        await composition.reconcile([retired.activation]);
        const screen = await renderScreen(React.createElement(Shell));
        try {
            // An async read settles on its own publication; holding an act scope open would defer the commit it waits for.
            await waitForTestEvent(screen.subscribe, () => status?.catalogOutcome?.kind === 'unavailable', Boolean);
            expect(status?.catalogOutcome).toEqual({ kind: 'unavailable', code: 'plugin_action_generation_retired' });
            await composition.invalidatePlugin(CLIENT_ACTION_ID.pluginId);
            fixture = successor;
            establishing = true;
            await screen.update(React.createElement(Shell));
            await screen.pressByTestIdAsync('investigation.agentActions.unavailable-action');
            expect(status?.catalogOutcome).toEqual({ kind: 'loading' });
            expect(screen.findByTestId('investigation.agentActions.loading-action')).not.toBeNull();
            expect(screen.findAllByType(AgentActionButton)).toHaveLength(0);
            await act(async () => { await composition.reconcile([successor.activation]); });
            await waitForTestEvent(screen.subscribe, () => status?.actions, Array.isArray);
            // One agent control per failure (f2a5d902721): the first record is its face, the others are rows in its menu.
            const [control, ...extra] = screen.findAllByType(AgentActionButton);
            expect(extra).toEqual([]);
            expect([control?.props.title, control?.props.pending]).toEqual(['Investigate', false]);
            expect(control?.props.groups?.flatMap((group: { items: readonly { label: string }[] }) => group.items.map(item => item.label)))
                .toEqual(['Fix this deploy']);
        } finally {
            await screen.unmount();
            await composition.unload();
            await connection.dispose();
        }
    });

    it.each(['installed', 'initial', 'absent', 'aborted', 'retired', 'replaced', 'replacement-gap',
        'replacement-absent', 'replacement-disabled', 'replacement-aborted', 'replacement-retired', 'after-acquired',
        'activation-gap', 'target-unavailable', 'after-acquired-retired', 'during-attachment'] as const)(
        'settles cold Action acquisition from AppShell declaration publication (%s)', async settlement => {
        const { definePlugin } = await import('@happier-dev/plugin-sdk');
        const { defineProtocolObject } = await import('@happier-dev/plugin-sdk/protocol');
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
        const { AppShellPluginUiProjectionValueProvider, useAppShellPluginUiProjection } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { CurrentUiContextBridge } = await import('./CurrentUiContextProvider');
        const { useCurrentUiContextVoiceToolPort } = await import('./currentUiContextVoiceToolPort');
        const { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityMaterializationsReadActionOutputV1Schema,
            PluginAvailabilityIntentsListActionOutputV1Schema } = await import('@happier-dev/protocol/plugins/availability');
        // Supply the cold HTTP census below real Sync, parsing each boundary
        // reply with its owner schema before the real consumer reads it.
        const censusReplies = new Map<string, unknown>([
            [PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'],
                PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({ availabilityCursor: 0, snapshots: [] })],
            [PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'],
                PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 0, pluginIds: [], intentReads: [], failedPluginIds: [] })],
        ]);
        const request = vi.fn(async (...args: Parameters<typeof homes.request>) => {
            const reply = censusReplies.get(new URL(String(args[0])).pathname);
            return reply ? new Response(JSON.stringify(reply), { headers: { 'Content-Type': 'application/json' } })
                : homes.request(...args);
        });
        setRuntimeFetch(request);
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://current-ui-public.test',
            accountId: 'current-ui-account', request });
        // Join the actual startup discovery queue before measuring arrival
        // costs; its initial census is not a read caused by this acquisition.
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Account lifetime missing');
        let attachments = 0;
        let disposals = 0;
        const attachedVersions: string[] = [];
        let releaseAttachment!: () => void;
        const attachmentGate = new Promise<void>(resolve => { releaseAttachment = resolve; });
        const defineReadPlugin = (version: string) => definePlugin({ id: 'acme.cold-observation', version, displayName: 'Cold observation',
            actions: { read: { title: 'Read', surfaces: ['ui', 'voice'], readOnly: true,
                execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activate' } },
                inputSchema: defineProtocolObject({}, { policy: 'closed' }),
                run: async () => null,
                observeRead: async () => {
                    attachments += 1; attachedVersions.push(version);
                    if (settlement === 'during-attachment' && version === '1.0.0') await attachmentGate;
                    return { dispose() { disposals += 1; } };
                },
            } } });
        const authored = defineReadPlugin('1.0.0');
        const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
            activate: api => authored.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activate' }),
            accountLifetime: lifetime });
        const replacing = settlement.startsWith('replace') || settlement === 'after-acquired'
            || settlement === 'activation-gap' || settlement === 'target-unavailable' || settlement === 'after-acquired-retired'
            || settlement === 'during-attachment';
        const composition = getInstalledPluginUiClientExecutableComposition();
        if (replacing && settlement !== 'after-acquired' && settlement !== 'after-acquired-retired' && settlement !== 'during-attachment') {
            await composition.invalidatePlugin(authored.manifest.id);
        }
        let replacement: typeof installed | undefined;
        let projection: PluginUiProjectionModel | null = settlement === 'activation-gap' || settlement === 'target-unavailable'
            ? { ...installed.projection, reactNativeBundlesById: {} } : replacing ? installed.projection : null;
        let published = false;
        const installs = settlement === 'installed' || settlement === 'initial' || settlement === 'replaced'
            || settlement === 'replacement-gap' || settlement === 'after-acquired' || settlement === 'activation-gap'
            || settlement === 'during-attachment';
        let port: ReturnType<typeof useCurrentUiContextVoiceToolPort> = null;
        const reader = { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} };
        function Probe() { port = useCurrentUiContextVoiceToolPort(); return null; }
        function AppShell() {
            const defaults = useAppShellPluginUiProjection(value => value);
            return React.createElement(AppShellPluginUiProjectionValueProvider, { declarationReady: true,
                value: { ...defaults, pluginUiProjection: replacing ? projection : published && installs ? installed.projection : null,
                    // Keep the Account's cold publication distinct from passive Machine discovery.
                    phase: !published && settlement !== 'target-unavailable' && (settlement === 'initial' || replacing) ? 'establishing' : 'current',
                    accountCensusPending: !published && (!replacing || settlement === 'activation-gap'),
                    hasEstablishingMembers: !published && settlement !== 'initial' && settlement !== 'target-unavailable',
                    clientExecutableActivation: { status: replacing && !published ? 'establishing' : 'ready' },
                    accountLifetime: lifetime, serverId: lifetime.scope.serverId },
                children: React.createElement(CurrentUiContextBridge, { publisher: null, reader,
                    children: React.createElement(Probe) }),
            });
        }
        const screen = await renderScreen(React.createElement(AppShell));
        const controller = new AbortController();
        // Account restoration also bootstraps unrelated Session and settings
        // reads. Count physical plugin acquisition requests at the HTTP boundary.
        const acquisitionReads = () => request.mock.calls.filter(([url]) => new URL(String(url)).pathname.startsWith('/v1/plugins/')).length;
        const readCount = acquisitionReads();
        const daemonReadCount = daemonRequests.length;
        // Capture the real hook-produced port with its Account-scoped admission.
        const currentPort = port as ReturnType<typeof useCurrentUiContextVoiceToolPort>;
        if (!currentPort?.observeAction) throw new Error('Action observer missing');
        let outcome: 'pending' | 'attached' | 'refused' = 'pending';
        const refusalCodes: unknown[] = [];
        const observeAction = currentPort.observeAction;
        const observe = () => observeAction({ action: { pluginId: authored.manifest.id, localId: 'read' }, input: {},
            signal: controller.signal, isCurrent: settlement === 'after-acquired-retired' ? () => true : lifetime.isCurrent,
            invalidate: () => {} });
        const pending = observe().then(observer => { outcome = 'attached'; return { observer }; }, error => {
            refusalCodes.push(error !== null && typeof error === 'object' ? Reflect.get(error, 'code') : 'unexpected');
            outcome = 'refused'; return { error: isPluginError(error) ? error.code : 'unexpected' };
        });
        // Retire after acquire's synchronous read but before its awaiting
        // observation consumer resumes. Only the target lifetime ends.
        if (settlement === 'after-acquired') await composition.invalidatePlugin(authored.manifest.id);
        if (settlement === 'after-acquired-retired') await act(async () => {
            getStorage().getState().activateProfileScope({ serverId: lifetime.scope.serverId, accountId: 'retired-account' });
        });
        if (settlement === 'during-attachment') {
            await act(async () => {});
            expect(attachments).toBe(1);
            await composition.invalidatePlugin(authored.manifest.id);
            releaseAttachment();
        }
        try {
            await act(async () => {});
            if (settlement === 'after-acquired-retired') {
                expect(outcome).toBe('refused');
                expect(await pending).toEqual({ error: 'plugin_action_generation_retired' });
                expect(attachments).toBe(0);
                return;
            }
            if (settlement === 'target-unavailable') {
                // Global activation of unrelated targets supplies no exact
                // admission and no reason to wait after discovery settled.
                expect(outcome).toBe('refused');
                expect(await pending).toEqual({ error: 'contributed_action_unavailable' });
                expect(attachments).toBe(0);
                expect(acquisitionReads()).toBe(readCount);
                expect(daemonRequests.length).toBe(daemonReadCount);
                return;
            }
            expect(outcome, refusalCodes.join(',')).toBe('pending');
            expect(attachments).toBe(settlement === 'during-attachment' ? 1 : 0);
            for (let arrival = 0; arrival < 10; arrival += 1) await screen.update(React.createElement(AppShell));
            expect(outcome).toBe('pending');
            if (settlement === 'replacement-gap') {
                projection = null;
                await screen.update(React.createElement(AppShell));
                expect(outcome).toBe('refused');
                expect(await pending).toEqual({ error: 'contributed_action_unavailable' });
            }
            if (replacing && settlement !== 'replacement-absent'
                && settlement !== 'replacement-aborted' && settlement !== 'replacement-retired') {
                const successor = defineReadPlugin('1.0.1');
                replacement = await installPortableAccountPluginReleaseForTest({ manifest: successor.manifest,
                    activate: api => successor.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activate' }),
                    accountLifetime: lifetime });
                // The successor registration cannot settle the wait before AppShell publishes its declaration.
                expect(outcome).toBe(settlement === 'replacement-gap' ? 'refused' : 'pending');
                projection = settlement === 'replacement-disabled' ? replacement.disable() : replacement.projection;
            }
            if (settlement === 'replacement-absent') projection = null;
            if (settlement === 'aborted' || settlement === 'replacement-aborted') controller.abort();
            if (settlement === 'retired' || settlement === 'replacement-retired') await act(async () => {
                getStorage().getState().activateProfileScope({ serverId: lifetime.scope.serverId, accountId: 'different-account' });
            });
            published = true;
            await screen.update(React.createElement(AppShell));
            const result = settlement === 'replacement-gap' ? { observer: await observe() } : await pending;
            expect(attachments).toBe(settlement === 'during-attachment' ? 2 : installs ? 1 : 0);
            expect(attachedVersions).toEqual(settlement === 'during-attachment' ? ['1.0.0', '1.0.1']
                : installs ? [replacing ? '1.0.1' : '1.0.0'] : []);
            if ('observer' in result) await result.observer.dispose();
            else expect(result.error).toBe(settlement === 'absent' || settlement === 'replacement-absent'
                || settlement === 'replacement-disabled' ? 'contributed_action_unavailable' : 'plugin_action_generation_retired');
            expect(disposals).toBe(settlement === 'during-attachment' ? 2 : installs ? 1 : 0);
            expect(acquisitionReads(), JSON.stringify(request.mock.calls.map(([url]) => new URL(String(url)).pathname)
                .filter(path => path.startsWith('/v1/plugins/')))).toBe(readCount);
            expect(daemonRequests.length).toBe(daemonReadCount);
        } finally {
            releaseAttachment(); controller.abort(); await pending; await screen.unmount(); await replacement?.dispose(); await installed.dispose(); await connection.dispose();
        }
    });

    it.each([true, false])('retains cold Session observer attachment through equal Account declarations and refuses replacement, cancellation and retirement (caller current: %s)', async callerRemainsCurrent => {
        const { definePlugin } = await import('@happier-dev/plugin-sdk');
        const { defineProtocolObject, defineProtocolString } = await import('@happier-dev/plugin-sdk/protocol');
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { installPortableAccountPluginForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://current-ui-public.test',
            accountId: 'current-ui-account', request: homes.request });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the captured Account lifetime');
        let executions = 0;
        let invalidations = 0;
        let observerAttachments = 0;
        let observerDisposals = 0;
        let callerCurrent = true;
        let publish: (() => void) | undefined;
        const authored = definePlugin({ id: 'acme.portable-context', version: '1.0.0', displayName: 'Portable context',
            actions: { read: { title: 'Read portable context', surfaces: ['ui', 'voice'],
                readOnly: true,
                execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activate' } },
                inputSchema: defineProtocolObject({}, { policy: 'closed' }),
                resultSchema: defineProtocolObject({ value: defineProtocolString() }, { policy: 'closed' }),
                run: async () => { executions += 1; return { value: 'portable' }; },
                observeRead: (_input, invalidate) => { observerAttachments += 1; publish = invalidate; return { dispose() { observerDisposals += 1; } }; },
            } } });
        const installed = await installPortableAccountPluginForTest({ manifest: authored.manifest,
            activate: api => authored.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activate' }), accountLifetime: lifetime });
        let projection = installed.projection;
        getStorage().setState({ machines: {}, machineListByServerId: {} });
        const port = createCurrentUiContextVoiceToolPort({ invocationSurface: 'ui', readProjection: () => projection,
            readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} } });
        const action = { pluginId: authored.manifest.id, localId: 'read' };
        try {
            expect(bindCurrentUiContextVoiceToolPortToAdmission(port, new AbortController().signal).observeAction).toBeUndefined();
            expect(port.listCurrentContributedActionDefinitions?.('allSurfaces')).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: formatQualifiedPluginActionId(action) }),
            ]));
            expect(await port.readCurrentContributedActionSchemas?.(formatQualifiedPluginActionId(action)))
                .toMatchObject({ inputSchema: { type: 'object' }, outputSchema: { type: 'object' } });
            const observerAttachment = port.observeAction?.({ action, input: {}, defaultSessionId: 'cold-session',
                invalidate: () => { invalidations += 1; }, isCurrent: () => callerCurrent && lifetime.isCurrent() });
            const key = `${action.pluginId}/${action.localId}`;
            const current = projection.actionsById[key]!;
            // The first observer captures selected Account authority before
            // asynchronous admission. A reconstructed publication is not a replacement.
            projection = { ...projection, actionsById: { [key]: { ...current } } };
            const observer = await observerAttachment;
            expect(observer).toBeDefined();
            expect(executions).toBe(0);
            expect(observerAttachments).toBe(1);
            expect(observerDisposals).toBe(0);
            expect(invalidations).toBe(0);
            // Reconstruction after attachment must also retain the actual subscription.
            projection = { ...projection, actionsById: { [key]: { ...current } } };
            publish?.();
            expect(invalidations).toBe(1);
            expect(observerAttachments).toBe(1);
            expect(await port.invokeAction?.({ action, input: {} })).toEqual({ ok: true, result: { value: 'portable' } });
            for (const mismatched of [
                { ...current, hostAccountOrigin: { ...current.hostAccountOrigin!, accountId: 'another-account' } },
                { ...current, hostAccountOrigin: { ...current.hostAccountOrigin!, serverId: clientHomeId } },
                { ...current, occurrenceId: 'replacement-generation' },
            ]) {
                projection = { ...installed.projection, actionsById: { [key]: mismatched } };
                expect(await port.invokeAction?.({ action, input: {} })).toMatchObject({ ok: false });
            }
            projection = installed.projection;
            const canceled = new AbortController(); canceled.abort();
            expect(await port.invokeAction?.({ action, input: {}, signal: canceled.signal })).toMatchObject({ ok: false });
            callerCurrent = callerRemainsCurrent;
            await installed.dispose();
            // Target retirement invalidates a still-current caller once, but
            // never permits the retired observer to publish again.
            expect(invalidations).toBe(callerRemainsCurrent ? 2 : 1);
            publish?.();
            expect(invalidations).toBe(callerRemainsCurrent ? 2 : 1);
            getStorage().getState().activateProfileScope({ serverId: lifetime.scope.serverId, accountId: 'another-account' });
            expect(await port.invokeAction?.({ action, input: {} })).toMatchObject({ ok: false });
            publish?.();
            expect(invalidations).toBe(callerRemainsCurrent ? 2 : 1);
            await observer?.dispose();
            expect(observerDisposals).toBe(1);
            expect(executions).toBe(1);
            expect(daemonRequests).toEqual([]);
        } finally { await installed.dispose(); await connection.dispose(); }
    });

    it('borrows ready committed translation copy without demanding unseen catalog Resources', async () => {
        const previousLanguage = getPreferredLanguage();
        await preloadTranslationsForSettings('fr');
        setPreferredLanguageFromSettings('fr');
        const base = createDaemonActionProjection();
        const projection: PluginUiProjectionModel = { ...base, actionsById: {
            ...base.actionsById, [`${ACTION_ID.pluginId}/${ACTION_ID.localId}`]: {
                ...base.actionsById[`${ACTION_ID.pluginId}/${ACTION_ID.localId}`]!, title: { key: 'title', fallback: 'File ticket' },
            },
        }, translationsByPluginId: {
            [ACTION_ID.pluginId]: { id: `translations:${ACTION_ID.pluginId}`, pluginId: ACTION_ID.pluginId,
                contributionKind: 'translations', locales: ['en', 'fr'], resourceIdsByLocale: { en: 'copy-en', fr: 'copy-fr' } },
        } };
        let reads = 0;
        const runtime = createPluginUiTranslationRuntime({ projection, readResourceBytes: async (_projection, _pluginId, resourceId) => {
            reads++;
            return new TextEncoder().encode(JSON.stringify({ title: resourceId === 'copy-fr' ? 'Créer un ticket' : 'File ticket' }));
        } });
        let committed = projection;
        const unpublish = publishCommittedAppShellPluginUiProjection(() => committed, undefined, undefined, runtime);
        try {
            const port = createCurrentUiContextVoiceToolPort({
                reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
                readProjection: () => projection, readNavigationBinding: () => null,
            });
            expect(port.listCurrentContributedActionDefinitions?.()[0]?.title).toBe('File ticket');
            expect(reads).toBe(0);
            await runtime.demand(ACTION_ID.pluginId, 'fr');
            expect(port.listCurrentContributedActionDefinitions?.()[0]?.title).toBe('Créer un ticket');
            expect(reads).toBe(2);
            committed = EMPTY_PLUGIN_UI_PROJECTION;
            runtime.setProjection(committed);
            expect(port.listCurrentContributedActionDefinitions?.()[0]?.title).toBe('File ticket');
        } finally {
            unpublish(); runtime.dispose(); setPreferredLanguageFromSettings(previousLanguage);
        }
    });

    it('retains the strict daemon SessionTarget declaration in Voice discovery', () => {
        const projection = createDaemonActionProjection({ sessionTarget: { field: 'sessionId', cardinality: 'one' } });
        const port = createCurrentUiContextVoiceToolPort({
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            readProjection: () => projection, readNavigationBinding: () => null,
        });
        expect(port.listCurrentContributedActionDefinitions?.()).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: formatQualifiedPluginActionId(ACTION_ID), sessionTarget: { field: 'sessionId', cardinality: 'one' } }),
        ]));
    });

    it('resolves an opaque committed message reference after reverse CLI Action admission before the client handler sees text', async () => {
        const reference = { v: 1 as const, sessionId: 'message-session', messageId: 'committed-message', observedRevision: 'revision-1' };
        const snapshot = { sessionId: reference.sessionId, messageId: reference.messageId, observedRevision: reference.observedRevision,
            role: 'agent', contentCategory: 'text', seq: 3, visibleText: 'Committed task request',
            structuredPresentationSummary: null, provenanceCategory: 'owner' };
        const handler = vi.fn<PluginClientActionHandler>(async (_input, context) => ({ message: context.messageAction ?? null, surface: context.invocationSurface }));
        const fixture = createCurrentUiClientActionFixture({ handler, surfaces: ['cli'], scopes: ['message', 'session'],
            placementBindings: ['message.menu'], dangerLevel: 'writesRemote' });
        const defaultReply = daemonReply.getMockImplementation()!;
        daemonReply.mockImplementation(async request => request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE
            ? { ok: true, result: snapshot } : defaultReply(request));
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            readProjection: () => fixture.projection, readNavigationBinding: () => null,
        }));
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const receive = createCurrentUiContributedActionRpcHandler({ machineId: CLIENT_ACTION_HOST_ORIGIN.machineId,
                serverId: clientHomeId, readProjection: () => fixture.projection, isCurrent: () => true,
                execute: createDefaultActionExecutor().execute });
            const request = { v: 1, action: CLIENT_ACTION_ID, input: null, surface: 'cli',
                expectedContributorOccurrenceId: fixture.action.occurrenceId, messageActionReference: reference };
            let pending!: ReturnType<typeof receive>;
            await act(async () => { pending = receive(request); });
            await vi.waitFor(() => expect(modalScreen.findByTestId('app-shell-confirmation-confirm')).not.toBeNull());
            expect(daemonReply.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE)).toEqual([]);
            expect(handler).not.toHaveBeenCalled();
            await modalScreen.pressByTestIdAsync('app-shell-confirmation-confirm');
            expect(await pending).toEqual({ ok: true, result: { message: snapshot, surface: 'cli' } });
            expect(daemonReply).toHaveBeenCalledWith(expect.objectContaining({ method: RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE,
                payload: expect.objectContaining({ executionSurface: 'cli', resolveClientMessageContext: true,
                    messageActionReference: reference, invocation: { kind: 'clientPluginAction', clientActionBinding: expect.objectContaining({
                        pluginId: CLIENT_ACTION_ID.pluginId, contributionLocalId: CLIENT_ACTION_ID.localId, occurrenceId: fixture.action.occurrenceId,
                    }) } }) }));
            expect(handler).toHaveBeenCalledTimes(1);
            daemonReply.mockImplementation(async request => request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE
                ? { ok: false, code: 'plugin_message_action_unavailable' } : defaultReply(request));
            await act(async () => { pending = receive(request); });
            await vi.waitFor(() => expect(modalScreen.findByTestId('app-shell-confirmation-confirm')).not.toBeNull());
            await modalScreen.pressByTestIdAsync('app-shell-confirmation-confirm');
            expect(await pending).toMatchObject({ ok: false, errorCode: 'plugin_message_action_unavailable' });
            expect(handler).toHaveBeenCalledTimes(1);
        } finally { unregister(); await fixture.composition.unload(); }
    });
    it('borrows the current AppShell declaration when a reverse CLI Action arrives before publication', async () => {
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        // Acquiring a lazy Account declaration reads the Home's plugin availability census; this Home has none.
        const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
        const { PluginAvailabilityActionHttpPathsV1 } = await import('@happier-dev/protocol/plugins/availability');
        for (const path of [PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'],
            PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']]) {
            homes.answer(clientHomeId, `POST ${path}`, { select: async () => {
                const response = createEmptyAccountBootstrapHttpResponse(path, { method: 'POST' });
                if (!response) throw new Error(`Missing empty Account fixture: ${path}`);
                return { body: await response.json() };
            } });
        }
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { AppShellPluginUiProjectionValueProvider, useAppShellPluginUiProjection } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { readCurrentAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://current-ui-client.test',
            accountId: 'current-ui-account', request: homes.request });
        // The reverse request arrives before the AppShell publication, not before startup discovery settles.
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the current Account');
        const fixture = createCurrentUiClientActionFixture({ serverId: lifetime.scope.serverId, surfaces: ['cli'],
            handler: async (_input, context) => ({ surface: context.invocationSurface }) });
        function Runtime({ projection }: Readonly<{ projection: PluginUiProjectionModel }>) {
            const defaults = useAppShellPluginUiProjection(value => value);
            return React.createElement(AppShellPluginUiProjectionValueProvider, { declarationReady: true, value: { ...defaults,
                ...lifetime!.scope, accountLifetime: lifetime, pluginUiProjection: projection, phase: 'current',
                accountCensusPending: projection === EMPTY_PLUGIN_UI_PROJECTION, interactionEnabled: true,
                clientExecutableActivation: { status: 'ready' },
            } });
        }
        const screen = await renderScreen(React.createElement(Runtime, { projection: EMPTY_PLUGIN_UI_PROJECTION }));
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: readCurrentAppShellPluginUiProjection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        }));
        const receive = createCurrentUiContributedActionRpcHandler({ machineId: CLIENT_ACTION_HOST_ORIGIN.machineId,
            ...lifetime.scope, readProjection: readCurrentAppShellPluginUiProjection, isCurrent: lifetime.isCurrent,
            execute: createDefaultActionExecutor().execute });
        const controller = new AbortController();
        const request = { v: 1, action: CLIENT_ACTION_ID, input: null, surface: 'cli',
            expectedContributorOccurrenceId: fixture.action.occurrenceId };
        try {
            await fixture.composition.unload();
            const pending = receive(request, { signal: controller.signal });
            await fixture.composition.reconcile([fixture.activation]);
            await screen.update(React.createElement(Runtime, { projection: fixture.projection }));
            expect(await pending).toEqual({ ok: true, result: { surface: 'cli' } });
            expect(await receive({ ...request, expectedContributorOccurrenceId: 'retired' })).toMatchObject({
                ok: false, errorCode: 'contributed_action_unavailable', actionHandlerInvocation: 'notStarted',
            });
        } finally {
            controller.abort(); unregister(); await fixture.composition.unload(); await screen.unmount(); await connection.dispose();
        }
    });

    it('answers a caller with the Home\'s reason when the Account\'s plugins can\'t be read, and says nothing ran', async () => {
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { clearPluginAccountAvailabilityProjection, failPluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { AppShellPluginUiProjectionValueProvider, useAppShellPluginUiProjection } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { readCurrentAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://current-ui-client.test',
            accountId: 'current-ui-account', request: homes.request });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the current Account');
        // What the Availability reader publishes when the Home refuses the Account's plugin list.
        failPluginAccountAvailabilityProjection({ scope: lifetime.scope, code: 'plugin_availability_unavailable' });
        function Runtime() {
            const defaults = useAppShellPluginUiProjection(value => value);
            return React.createElement(AppShellPluginUiProjectionValueProvider, { declarationReady: true, value: { ...defaults,
                ...lifetime!.scope, accountLifetime: lifetime, pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, phase: 'current',
                accountCensusPending: false, interactionEnabled: true, clientExecutableActivation: { status: 'ready' } } });
        }
        const screen = await renderScreen(React.createElement(Runtime));
        const execute = vi.fn(async () => ({ ok: true as const, result: null }));
        const receive = createCurrentUiContributedActionRpcHandler({ machineId: CLIENT_ACTION_HOST_ORIGIN.machineId,
            ...lifetime.scope, readProjection: readCurrentAppShellPluginUiProjection, isCurrent: lifetime.isCurrent, execute });
        try {
            const reply = await receive({ v: 1, action: CLIENT_ACTION_ID, input: null, surface: 'agent',
                expectedContributorOccurrenceId: CLIENT_ACTION_OCCURRENCE_ID });
            expect(reply).toMatchObject({ ok: false, errorCode: 'plugin_availability_unavailable', actionHandlerInvocation: 'notStarted' });
            expect(execute).not.toHaveBeenCalled();
        } finally { clearPluginAccountAvailabilityProjection(); await screen.unmount(); await connection.dispose(); }
    });

    it('keeps the typed reason of a lookup that throws', async () => {
        const execute = vi.fn(async () => ({ ok: true as const, result: null }));
        const receive = createCurrentUiContributedActionRpcHandler({ machineId: CLIENT_ACTION_HOST_ORIGIN.machineId, serverId: clientHomeId,
            readProjection: () => { throw Object.assign(new Error('Account changed'), { code: 'action_account_scope_changed' }); },
            isCurrent: () => true, execute });
        expect(await receive({ v: 1, action: CLIENT_ACTION_ID, input: null, surface: 'agent',
            expectedContributorOccurrenceId: CLIENT_ACTION_OCCURRENCE_ID }))
            .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed', actionHandlerInvocation: 'notStarted' });
        expect(execute).not.toHaveBeenCalled();
    });

    it('delivers contributed Actions through the real Machine reverse registration and refuses a mis-bound receiver', async () => {
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://current-ui-client.test',
            accountId: 'current-ui-account', request: homes.request });
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const answeringServerId = getActiveServerSnapshot().serverId;
        const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
        const { AppShellPluginUiProjectionValueProvider, useAppShellPluginUiProjection } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { createClientActionMachineRpcExecutor } = await import('../../../../../cli/src/plugins/runtime/invocation/actions/clientActionMachineRpc');
        const machineId = CLIENT_ACTION_HOST_ORIGIN.machineId;
        let fixture = createCurrentUiClientActionFixture({ serverId: answeringServerId,
            surfaces: ['agent', 'mcp', 'cli'], handler: async (_input, context) => ({ surface: context.invocationSurface }) });
        const unregisterPort = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            readProjection: () => fixture.projection, readNavigationBinding: () => null,
        }));
        await fixture.composition.unload();
        await fixture.composition.reconcile([fixture.activation]);
        const machine = createMachineFixture({ id: machineId, activeAt: Date.now(), storageMode: 'plain' });
        getStorage().setState(state => ({ ...state, profile: { ...state.profile!, id: 'current-ui-account' } }));
        // 12edbadfec2: presence lives on the admitted row's activity slice; the canonical producer publishes it.
        const { publishMachineActivityForTest, publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const machineScope = captureActiveServerAccountScopeLifetime()?.scope;
        if (!machineScope) throw new Error('Expected the current Account scope');
        await publishMachineInventoryForTest(machineScope, [machine]);
        const publishedMachine = () => getStorage().getState().machines[machineId]!;
        const socket = transportSockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
        if (!socket) throw new Error('Real Account transport did not install its reverse receiver');
        const methods = new Set<string>();
        const emit = vi.spyOn(socket, 'emit').mockImplementation((event, ...args) => {
            const payload: unknown = args[0];
            if (payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string') {
                if (event === SOCKET_RPC_EVENTS.REGISTER) methods.add(payload.method);
                if (event === SOCKET_RPC_EVENTS.UNREGISTER) methods.delete(payload.method);
            }
            return socket;
        });
        let deliveries = 0;
        const dispatch = createClientActionMachineRpcExecutor(() => ({
            callConnectedClientRpc: async (method, payload, options) => {
                // The server's live RPC registry, not a client advertisement
                // preflight, owns the typed unavailable transport receipt.
                if (!methods.has(`${machineId}:${method}`)) return { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
                options.onIssued(); deliveries += 1;
                const result = await new Promise<unknown>(resolve => {
                    for (const receive of socket.listeners(SOCKET_RPC_EVENTS.REQUEST)) {
                        receive({ method: `${machineId}:${method}`, params: JSON.parse(JSON.stringify(payload)) }, resolve);
                    }
                });
                return { ok: true, result };
            },
        }));
        function Runtime({ projection }: Readonly<{ projection: PluginUiProjectionModel | null }>) {
            const defaults = useAppShellPluginUiProjection(value => value);
            return React.createElement(AppShellPluginUiProjectionValueProvider, { value: { ...defaults,
                pluginUiProjection: projection, phase: projection ? 'current' : 'unavailable',
                interactionEnabled: projection !== null, serverId: answeringServerId,
                accountLifetime: captureActiveServerAccountScopeLifetime(),
            }, children: React.createElement(ClientActionReverseRuntime) });
        }
        const runtime = await renderScreen(React.createElement(Runtime, { projection: null }));
        try {
            // Membership follows the published presence observation, so registration settles after the mount.
            await vi.waitFor(() => expect(methods.has(`${machineId}:${RPC_METHODS.UI_ACTION_EXECUTE}`)).toBe(true));
            // An App with no plugin loaded still answers: the call is what asks its Machine for the plugin.
            expect(await dispatch({ v: 1, action: CLIENT_ACTION_ID, input: null, surface: 'agent',
                expectedContributorOccurrenceId: fixture.action.occurrenceId }, {}))
                .toMatchObject({ ok: false, errorCode: 'contributed_action_unavailable' });
            await runtime.update(React.createElement(Runtime, { projection: fixture.projection }));
            const { readCurrentAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
            expect(readCurrentAppShellPluginUiProjection()).toBe(fixture.projection);
            expect(resolvePluginUiClientActionRegistration({ action: fixture.projection.actionsById[`${CLIENT_ACTION_ID.pluginId}/${CLIENT_ACTION_ID.localId}`]!, platform: CLIENT_ACTION_TARGET.platform })).not.toBeNull();
            for (const surface of ['agent', 'mcp', 'cli'] as const) {
                expect(await dispatch({ v: 1, action: CLIENT_ACTION_ID, input: null, surface,
                    expectedContributorOccurrenceId: fixture.action.occurrenceId }, {}))
                    .toEqual({ ok: true, result: { surface } });
            }
            await act(async () => {
                publishMachineActivityForTest([publishedMachine()], { active: false, activeAt: 1 });
            });
            expect(methods.has(`${machineId}:${RPC_METHODS.UI_CONTRIBUTED_ACTION_EXECUTE}`)).toBe(false);
            await act(async () => {
                publishMachineActivityForTest([publishedMachine()], { active: true, activeAt: Date.now() });
            });
            expect(methods.has(`${machineId}:${RPC_METHODS.UI_CONTRIBUTED_ACTION_EXECUTE}`)).toBe(true);
            await fixture.composition.unload();
            const dangerousHandler = vi.fn(async () => ({ applied: true }));
            fixture = createCurrentUiClientActionFixture({ serverId: answeringServerId,
                surfaces: ['cli'], dangerLevel: 'writesRemote', handler: dangerousHandler });
            await fixture.composition.reconcile([fixture.activation]);
            await runtime.update(React.createElement(Runtime, { projection: fixture.projection }));
            let dangerous!: ReturnType<typeof dispatch>;
            await act(async () => { dangerous = dispatch({ v: 1, action: CLIENT_ACTION_ID, input: null, surface: 'cli',
                expectedContributorOccurrenceId: fixture.action.occurrenceId }, {}); });
            await vi.waitFor(() => expect(modalScreen.findByTestId('app-shell-confirmation-decline')).not.toBeNull());
            let settled = false;
            void dangerous.then(() => { settled = true; });
            await runtime.update(React.createElement(Runtime, { projection: { ...fixture.projection,
                actionsById: { ...fixture.projection.actionsById } } }));
            expect(modalScreen.findByTestId('app-shell-confirmation-decline')).not.toBeNull();
            expect(settled).toBe(false);
            expect(dangerousHandler).not.toHaveBeenCalled();
            await modalScreen.pressByTestIdAsync('app-shell-confirmation-decline');
            await expect(dangerous).resolves.toMatchObject({ ok: false });
            expect(dangerousHandler).not.toHaveBeenCalled();
            methods.delete(`${machineId}:${RPC_METHODS.UI_CONTRIBUTED_ACTION_EXECUTE}`);
            expect(await dispatch({ v: 1, action: CLIENT_ACTION_ID, input: null, surface: 'cli',
                expectedContributorOccurrenceId: fixture.action.occurrenceId }, {}))
                .toMatchObject({ ok: false, errorCode: 'plugin_action_client_target_unavailable' });
            expect(deliveries).toBe(5);
        } finally {
            await runtime.unmount(); emit.mockRestore(); unregisterPort();
            await fixture.composition.unload(); await connection.dispose();
        }
    });
    it('delivers a retained launcher terminal to the viewed Session pane instance through the reverse receiver', async () => {
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { createUiClientActionReverseHandler } = await import('@/sync/ops/actions/clientActionReverseDispatch');
        const { appPaneReduce, createAppPaneState } = await import('@/components/appShell/panes/model/appPaneReducer');
        const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
        const { registerSessionTerminalWorkspaceOwner, readSessionTerminalWorkspaceForScope } =
            await import('@/components/sessions/terminal/sessionTerminalWorkspaceRuntime');
        const { resolveSessionTerminalIdentity } = await import('@/components/sessions/terminal/sessionTerminalMode');
        const { describeSessionTerminal } = await import('@/components/sessions/terminal/presentation/describeSessionTerminal');
        const { publishTerminalSurfaceSummary, peekTerminalSurfaceSummary, forgetTerminalSurfaceSummary } =
            await import('@/components/sessions/terminal/terminalSurfaceSummary');
        const { buildUiActionDispatchRequestV1 } = await import('@happier-dev/protocol/actions/clientDispatchV1');
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://current-ui-client.test',
            accountId: 'current-ui-account', request: homes.request });
        const serverId = connection.serverId;
        const sessionId = 'launcher-session';
        const scopeId = createSessionPaneScopeId(sessionId, serverId);
        const paneScopeId = createSessionPaneScopeId(sessionId, serverId, 'session-tab');
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId: paneScopeId });
        const retire = registerSessionTerminalWorkspaceOwner({
            getState: () => state, dispatch: action => { state = appPaneReduce(state, action); },
        });
        const receive = createUiClientActionReverseHandler({
            serverId, accountId: 'current-ui-account', isCurrent: () => true,
        });
        const target = { kind: 'terminal_view' as const, machineId: CLIENT_ACTION_HOST_ORIGIN.machineId,
            terminalId: '58cf29e4-425b-44b6-bac9-fd7de890bd5a', terminalKey: 'project-service:launcher',
            cwd: '/repo', workspace: { serverId, machineId: CLIENT_ACTION_HOST_ORIGIN.machineId, workspaceId: 'workspace', rootPath: '/repo' },
            interactive: true,
        };
        const open = () => receive(buildUiActionDispatchRequestV1({
            actionId: 'session.terminals.open', input: { scopeId, target }, context: {
                surface: 'mcp', authority: 'account_automation', defaultSessionId: sessionId,
                runtimeAccountId: 'current-ui-account', actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
            },
        }), { signal: new AbortController().signal });
        let summaryKey: string | undefined;
        try {
            const outcome = await open();
            expect(outcome.execution).toMatchObject({ ok: true, result: { ok: true, terminalId: expect.any(String) } });
            const members = () => readSessionTerminalWorkspaceForScope(paneScopeId)?.tabs
                .flatMap(tab => tab.terminals).filter(terminal => terminal.target.kind === 'terminal_view');
            const [member] = members() ?? [];
            if (!member) throw new Error('The viewed pane has no borrowed terminal');
            expect(member).toMatchObject({ target });
            expect(outcome.execution).toMatchObject({ result: { terminalId: member.id } });
            const { terminalKey } = resolveSessionTerminalIdentity({ scopeId: paneScopeId, sessionId, terminal: member });
            summaryKey = terminalKey;
            const describe = () => describeSessionTerminal(member, peekTerminalSurfaceSummary(terminalKey), {
                agentId: null, agentName: null, agentAsking: false, agentTerminalHost: null,
                sessionMachineId: target.machineId, sessionMachineName: null, machineName: () => null,
            });
            const summary = { title: null, bell: null, error: null, failure: null };
            publishTerminalSurfaceSummary(terminalKey, { ...summary, status: 'connected', url: 'http://localhost:4000' });
            expect(describe()).toMatchObject({ borrowed: true, status: 'running', url: 'http://localhost:4000' });
            publishTerminalSurfaceSummary(terminalKey, { ...summary, status: 'exited', url: null });
            await expect(open()).resolves.toMatchObject({ execution: { ok: true, result: { ok: true, terminalId: member.id } } });
            expect(members()).toEqual([member]);
            expect(describe()).toMatchObject({ borrowed: true, status: 'exited', url: null });
            expect(readSessionTerminalWorkspaceForScope(scopeId)).toBeNull();
            state = appPaneReduce(state, { type: 'activateScope', scopeId: createSessionPaneScopeId('other-session', serverId, 'other-tab') });
            await expect(open()).resolves.toMatchObject({ execution: { ok: false, errorCode: 'unsupported_action' } });
            expect(members()).toEqual([member]);
        } finally {
            if (summaryKey) forgetTerminalSurfaceSummary(summaryKey);
            retire();
            await connection.dispose();
        }
    });

    it('keeps a known reverse client Action result when its own navigation changes the viewed Session', async () => {
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        const { getStorage } = await import('@/sync/domains/state/storage');
        const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
        const initialState = getStorage().getState();
        const serverId = (await upsertAndActivateServer({ serverUrl: 'https://reverse-action.test', name: 'Reverse Action Home' })).id;
        getStorage().getState().activateProfileScope({ serverId, accountId: 'reverse-account' });
        const token = createAccountTokenForTests('reverse-account');
        const credentials = await TokenStorage.setCredentialsForServerUrlWithRollback(
            'https://reverse-action.test', { serverId }, { token },
        );
        if (!credentials) throw new Error('Reverse Action Home credentials were not persisted');
        const machineBatchRequests: unknown[] = [];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/health') return Response.json({ status: 'ok' });
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                expect(new URL(String(url)).origin).toBe('https://reverse-action.test');
                expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${token}`);
                const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
                machineBatchRequests.push(body);
                return createMachineReadBatchResponseFixture(body, id => id === 'machine-current-ui-client-action'
                    ? createPlainMachineRowFixture({ id, accountId: 'reverse-account' }) : null);
            }
            if (path === '/v1/machines/machine-current-ui-client-action') return Response.json({
                machine: createPlainMachineRowFixture({ id: 'machine-current-ui-client-action', accountId: 'reverse-account' }),
            });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            // The Home's Action automation index is read for every invocation; this Account has none.
            if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return Response.json({ v: 1, rows: [] });
            return new Response('{}', { status: 404 });
        });
        let viewedSessionId = 'unrelated-viewed-session';
        const listeners = new Set<() => void>();
        const fixture = createCurrentUiClientActionFixture({
            serverId, scopes: ['session'], surfaces: ['agent'],
            handler: async (_input, context) => {
                await context.ui.openSurface('result');
                return { navigated: true };
            },
        });
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction,
            reader: {
                readCurrentSessionId: () => viewedSessionId,
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: () => null,
                subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
            },
            readProjection: () => fixture.projection,
            readNavigationBinding: () => ({ targetKind: 'app', registerOwner: () => () => {}, openSurface: async () => {
                viewedSessionId = 'created-session';
                for (const listener of listeners) listener();
                return { ok: true };
            } }),
        }));
        await fixture.composition.unload();
        try {
            expect(await fixture.composition.reconcile([fixture.activation])).toMatchObject([{ result: { ok: true } }]);
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const handler = createCurrentUiContributedActionRpcHandler({
                machineId: CLIENT_ACTION_HOST_ORIGIN.machineId, serverId,
                readProjection: () => fixture.projection, isCurrent: () => true,
                execute: createDefaultActionExecutor().execute,
            });
            expect(await handler({ v: 1, action: CLIENT_ACTION_ID, input: null, surface: 'agent',
                expectedContributorOccurrenceId: fixture.action.occurrenceId, defaultSessionId: 'invoking-session' }))
                .toEqual({ ok: true, result: { navigated: true } });
            expect(viewedSessionId).toBe('created-session');
            expect(machineBatchRequests).toContainEqual({ machineIds: ['machine-current-ui-client-action'] });
        } finally {
            unregister(); await fixture.composition.unload(); await credentials.rollback(); resetRuntimeFetch();
            getStorage().setState(initialState, true); invalidateAccountEncryptionModeCache();
        }
    });

    it.each([
        { name: 'DB Workbench History Clear', mountId: '0dc76ace-1589-4749-bf0b-77189d8a19f1',
            action: { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(UI_DATABASE_HISTORY_CLEAR_ACTION_ID_V1) },
            status: 'cleared', operation: null, confirm: true },
        { name: 'Triage Summary', mountId: 'review-panel', action: TRIAGE_MOUNTED_ACTION, status: 'applied',
            operation: { kind: 'setPublicationSummary', summary: 'Keep the retry deadline across reconnects.' } },
        { name: 'Triage saved View', mountId: '_r_16_', action: TRIAGE_MOUNTED_ACTION, status: 'applied',
            operation: { kind: 'selectSavedView', viewId: 'c6027590-2b4c-42ea-8528-0d16be2a4d98' } },
    ])('admits $name from the mounted Account Client Action reverse ingress', async ({ mountId, action, operation, status, confirm }) => {
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { UiContributedActionExecuteResponseV1Schema } = await import('@happier-dev/protocol/plugins/actions/clientInvocationV1');
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://current-ui-public.test',
            accountId: 'current-ui-account', request: homes.request });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected current Account');
        const occurrenceId = 'account-client-custody';
        let mounted = true;
        const snapshot = { navigation: { area: 'plugin', screen: 'page' }, commands: [],
            detail: { address: { mountId } } } satisfies CurrentUiContextSnapshotV1;
        const actionInput = (address: { mountId: string }) => operation ? { ...address, operation } : { address };
        const accessRead = { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_ACCESS_READ_ACTION_ID_V1) };
        const accessReadKey = `${accessRead.pluginId}/${accessRead.localId}`;
        const machineId = 'machine-public-authoring-client-action';
        if (confirm) {
            const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
            const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
            await publishMachineInventoryForTest(lifetime.scope, [createHydratedPlainMachineFixture({
                id: machineId, accountId: lifetime.scope.accountId, machine: { activeAt: Date.now() },
            })]);
        }
        const applied = vi.fn();
        const publication = operation?.kind === 'setPublicationSummary' ? await import('./mountGithubReviewPublication.test-support') : null;
        const handler = vi.fn<PluginClientActionHandler>(async (input, context) => {
            if (publication) return publication.handleMountedReviewAction(TriageMountedUiInputV1Schema.parse(input), context);
            if (!mounted || JSON.stringify(input) !== JSON.stringify(actionInput({ mountId }))) return { status: 'unavailable' };
            if (confirm) await context.ui.executeAction(accessRead.localId, { target: { linkId: 'workbench-link' } });
            applied();
            return { status };
        });
        const fixture = createCurrentUiClientActionFixture({ identity: action, accountLifetime: lifetime, occurrenceId,
            surfaces: ['agent'], handler, dangerLevel: confirm ? 'writesLocal' : 'safe',
        });
        const accessReadOccurrence = 'daemon-access-read-occurrence';
        const projection: PluginUiProjectionModel = confirm ? {
            ...fixture.projection, actionsById: { ...fixture.projection.actionsById, [accessReadKey]: {
                ...PluginProjectedActionV2Schema.parse({
                    id: accessRead.localId, pluginId: accessRead.pluginId, occurrenceId: accessReadOccurrence,
                    title: 'Read database access', scopes: ['global'], surfaces: ['agent', 'plugin'],
                    execution: { target: 'daemon' }, dangerLevel: 'safe', available: true,
                }),
                [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: { ...ACTION_ORIGIN, machineId, serverId: lifetime.scope.serverId },
            } },
        } : fixture.projection;
        const defaultReply = daemonReply.getMockImplementation()!;
        daemonReply.mockImplementation(request => request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE
            ? Promise.resolve({ ok: true, result: { allowed: true } }) : defaultReply(request));
        await fixture.composition.unload();
        let publishedProjection = projection;
        const unpublish = publishCommittedAppShellPluginUiProjection(() => publishedProjection);
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => publishedProjection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => mounted ? snapshot : null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        }));
        const execute = createDefaultActionExecutor().execute;
        const binding = { machineId, ...lifetime.scope,
            readProjection: () => projection, isCurrent: lifetime.isCurrent, execute };
        const receive = createCurrentUiContributedActionRpcHandler(binding);
        let sheet: Awaited<ReturnType<NonNullable<typeof publication>['mountGithubReviewPublication']>> | undefined;
        try {
            expect(await fixture.composition.reconcile([fixture.activation])).toMatchObject([{ result: { ok: true } }]);
            if (publication) {
                const scope = getPluginUiEphemeralSharedScope({ ...derivePluginUiEphemeralSharedScopeIdentity({
                    accountLifetime: lifetime, pluginId: action.pluginId, occurrenceId: 'review-renderer',
                    accountExecutionOrigin: readPluginUiAccountExecutableOrigin(fixture.action),
                    artifactDigest: `sha256:${'c'.repeat(64)}`,
                }), isCurrent: lifetime.isCurrent });
                if (!scope) throw new Error('Expected the Account review renderer scope');
                sheet = await publication.mountGithubReviewPublication({ mountId, scope });
                expect(await sheet.getByRole('textbox', { name: 'Review summary' })).toHaveProperty('value', '');
            }
            const read = await executeCurrentUiContextAction({ actionId: 'ui.current_context.read', input: {}, context: { surface: 'agent' } });
            if (!read?.ok) throw new Error('Expected current mounted UI context');
            expect(read.result).toEqual(snapshot);
            const detail = CurrentUiContextSnapshotV1Schema.parse(read.result).detail;
            const address = detail && typeof detail === 'object' && 'address' in detail ? detail.address : null;
            if (!address || typeof address !== 'object' || !('mountId' in address) || typeof address.mountId !== 'string') {
                throw new Error('Missing current mount address');
            }
            const request = { v: 1, action, input: actionInput({ mountId: address.mountId }), surface: 'agent',
                expectedContributorOccurrenceId: occurrenceId };
            const invoke = async (requestParams: typeof request) => UiContributedActionExecuteResponseV1Schema.parse(await receive(requestParams));
            expect(await invoke({ ...request, expectedContributorOccurrenceId: 'retired-occurrence' })).toMatchObject({
                ok: false, errorCode: 'contributed_action_unavailable', actionHandlerInvocation: 'notStarted',
            });
            expect(await createCurrentUiContributedActionRpcHandler({ ...binding, accountId: 'different-account' })(request)).toMatchObject({
                ok: false, errorCode: 'contributed_action_unavailable', actionHandlerInvocation: 'notStarted',
            });
            expect(handler).not.toHaveBeenCalled();
            const answer = async (beforeConfirm: () => void) => {
                if (!confirm) {
                    if (!publication) return invoke(request);
                    let result!: Awaited<ReturnType<typeof invoke>>;
                    await act(async () => { result = await invoke(request); });
                    return result;
                }
                let pending!: ReturnType<typeof invoke>;
                await act(async () => { pending = invoke(request); });
                await vi.waitFor(() => expect(modalScreen.findByTestId('app-shell-confirmation-confirm')).not.toBeNull());
                beforeConfirm();
                await modalScreen.pressByTestIdAsync('app-shell-confirmation-confirm');
                return pending;
            };
            const answered = await answer(() => {
                expect(handler).not.toHaveBeenCalled();
                // Discovery refreshes independently of the still-registered occurrence.
                publishedProjection = { ...projection, actionsById: { [accessReadKey]: projection.actionsById[accessReadKey]! } };
            });
            publishedProjection = projection;
            expect(answered).toEqual({ ok: true, result: { status } });
            expect(handler).toHaveBeenCalledTimes(1);
            if (sheet && operation?.kind === 'setPublicationSummary') {
                expect(await sheet.getByRole('textbox', { name: 'Review summary' })).toHaveProperty('value', operation.summary);
                await act(async () => {
                    expect(await invoke({ ...request, input: { mountId, operation: { ...operation, summary: '' } } }))
                        .toEqual({ ok: true, result: { status: 'applied' } });
                });
                expect(await sheet.getByRole('textbox', { name: 'Review summary' })).toHaveProperty('value', '');
                await sheet.dispose();
                sheet = undefined;
                expect(await invoke(request)).toEqual({ ok: true, result: { status: 'unavailable' } });
                return;
            }
            expect(applied).toHaveBeenCalledTimes(1);
            if (confirm) expect(daemonReply).toHaveBeenCalledWith(expect.objectContaining({
                machineId, method: RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE,
                payload: expect.objectContaining({ qualifiedActionId: accessReadKey, expectedContributorOccurrenceId: accessReadOccurrence,
                    invocation: expect.objectContaining({ kind: 'clientPluginAction',
                        clientActionBinding: expect.objectContaining({ occurrenceId }) }) }),
            }));
            mounted = false;
            expect(await answer(() => expect(handler).toHaveBeenCalledTimes(1)))
                .toMatchObject({ ok: true, result: { status: 'unavailable' } });
            expect(applied).toHaveBeenCalledTimes(1);
            if (operation?.kind === 'selectSavedView') {
                mounted = true;
                const receiveFromSecondMachine = createCurrentUiContributedActionRpcHandler({ ...binding, machineId: 'second-machine' });
                expect(await receiveFromSecondMachine(request)).toEqual({ ok: true, result: { status } });
                expect(applied).toHaveBeenCalledTimes(2);
            }
        } finally {
            await sheet?.dispose();
            unregister(); unpublish(); await fixture.composition.unload(); await connection.dispose();
        }
    });

    it('carries an Agent’s invoking Account Action through the mounted UI and refuses retired or changed custody', async () => {
        const { definePlugin } = await import('@happier-dev/plugin-sdk');
        const { defineProtocolObject } = await import('@happier-dev/plugin-sdk/protocol');
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://current-ui-public.test',
            accountId: 'current-ui-account', request: homes.request });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected current Account');
        const account = { artifactId: 'account-runtime', exportName: 'activate' };
        const authored = definePlugin({ id: 'acme.invoking-account', version: '1.0.0', displayName: 'Invoking Account',
            actions: { compose: { title: 'Compose', surfaces: ['agent'],
                execution: { target: 'account', account, invokingUi: true, agentInvokingUi: { when: { op: 'eq', path: 'compose', value: true } } },
                inputSchema: defineProtocolObject({}, { policy: 'closed' }), run: async () => null } } });
        const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
            activate: api => authored.activateAccount(api, account), accountLifetime: lifetime });
        const action = { pluginId: authored.manifest.id, localId: 'compose' };
        const occurrenceId = installed.projection.actionsById[`${action.pluginId}/${action.localId}`]!.occurrenceId;
        const caller = { kind: 'session', sessionId: 'invoking-session', starterDepth: 1, turnDepth: 2 } as const;
        let mounted = true;
        let accountCurrent = true;
        const execute = vi.fn(async () => ({ ok: true as const, result: { opened: true } }));
        const receive = createCurrentUiContributedActionRpcHandler({
            machineId: 'invoking-machine', serverId: lifetime.scope.serverId, accountId: lifetime.scope.accountId,
            readProjection: () => installed.projection, isCurrent: () => accountCurrent, canExecute: () => mounted, execute,
        });
        const request = { v: 1, action, input: { compose: true }, surface: 'agent', expectedContributorOccurrenceId: occurrenceId,
            invokingAccountAction: { accountId: lifetime.scope.accountId, caller } };
        try {
            expect(await receive(request)).toEqual({ ok: true, result: { opened: true } });
            expect(execute).toHaveBeenCalledWith('action.invoke', { action, input: { compose: true } }, expect.objectContaining({
                actionCaller: caller, expectedAccountId: lifetime.scope.accountId, defaultSessionId: caller.sessionId,
            }));
            expect(await receive({ ...request, invokingAccountAction: { ...request.invokingAccountAction, accountId: 'other-account' } }))
                .toMatchObject({ ok: false, errorCode: 'client_not_available', actionHandlerInvocation: 'notStarted' });
            mounted = false;
            expect(await receive(request)).toMatchObject({
                ok: false, errorCode: 'client_not_available', actionHandlerInvocation: 'notStarted',
            });
            mounted = true;
            accountCurrent = false;
            expect(await receive(request)).toMatchObject({
                ok: false, errorCode: 'client_not_available', actionHandlerInvocation: 'notStarted',
            });
            expect(execute).toHaveBeenCalledTimes(1);
        } finally { await installed.dispose(); await connection.dispose(); }
    });

    it('routes generic action.invoke through the answering default UI executor', async () => {
        expect(visibleModalCount).toBe(0);
        const fixture = createCurrentUiClientActionFixture({
            surfaces: ['agent', 'mcp', 'cli'],
            handler: async (_input, context) => ({ surface: context.invocationSurface }),
        });
        await fixture.composition.unload();
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            readProjection: () => fixture.projection, readNavigationBinding: () => null,
        }));
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            for (const surface of ['agent', 'mcp', 'cli'] as const) {
                const outcome = await createDefaultActionExecutor().execute('action.invoke', { action: CLIENT_ACTION_ID, input: null }, {
                    surface, expectedContributedActionOccurrenceId: fixture.action.occurrenceId,
                });
                expect(daemonRequests, JSON.stringify(homes.requests)).not.toEqual([]);
                expect(outcome).toEqual({ ok: true, result: { surface } });
            }
            expect(visibleModalCount).toBe(0);
        } finally { unregister(); await fixture.composition.unload(); }
    });

    it('retains automation notices through the actual reverse UI host and reuses its Account index', async () => {
        const fixture = createCurrentUiClientActionFixture({ surfaces: ['cli'], handler: async () => ({ applied: true }) });
        const actionId = formatQualifiedPluginActionId(CLIENT_ACTION_ID);
        const notice = { code: 'action_automation_skipped', reason: 'machine_required', automationId: 'automation',
            triggerId: 'after', workflowId: 'workflow' } as const;
        // An own row carries its sealed private definition; the Account opens it once per invocation.
        const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } = await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
        const ownDefinitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, automationId: notice.automationId, triggerId: notice.triggerId, triggerRevision: 1, triggerKind: 'action' },
            definition: { kind: 'action', phase: 'after', actionIds: [actionId] } });
        homes.answer(clientHomeId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: { v: 1, rows: [{
            automationId: notice.automationId, triggerId: notice.triggerId, triggerRevision: 1,
            workflowId: notice.workflowId, workflowRevision: 1, ownerAccountId: 'current-ui-account',
            actionIds: [actionId], phase: 'after', ownDefinitionEnvelope,
        }] } });
        homes.answer(clientHomeId, AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1, { body: { results: [{
            automationId: notice.automationId, triggerId: notice.triggerId, kind: 'skipped', reason: notice.reason,
        }] } });
        await fixture.composition.unload();
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            readProjection: () => fixture.projection, readNavigationBinding: () => null,
        }));
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const receive = createCurrentUiContributedActionRpcHandler({
                machineId: CLIENT_ACTION_HOST_ORIGIN.machineId, serverId: clientHomeId,
                readProjection: () => fixture.projection, isCurrent: () => true,
                execute: createDefaultActionExecutor().execute,
            });
            for (let invocation = 0; invocation < 2; invocation += 1) {
                expect(await receive({ v: 1, action: CLIENT_ACTION_ID, input: null, surface: 'cli',
                    actionRequestId: `reverse-original-${invocation}`,
                    expectedContributorOccurrenceId: fixture.action.occurrenceId }))
                    .toMatchObject({ ok: true, result: { applied: true }, automationNotices: [notice] });
            }
            expect(homes.requests.filter(request => request.path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)).toHaveLength(1);
            const occurrences = homes.requests.filter(request => request.path === AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1)
                .map(request => AutomationActionAdmitRequestV1Schema.parse(request.input));
            expect(occurrences.map(value => value.evidence.requestId)).toEqual(['reverse-original-0', 'reverse-original-1']);
        } finally { unregister(); await fixture.composition.unload(); }
    });

    it('asks before executing a dangerous reverse client Action from an ordinary CLI caller', async () => {
        const handler = vi.fn(async () => ({ applied: true }));
        const fixture = createCurrentUiClientActionFixture({ handler, surfaces: ['cli'], dangerLevel: 'writesRemote' });
        await fixture.composition.unload();
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            readProjection: () => fixture.projection, readNavigationBinding: () => null,
        }));
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const receive = createCurrentUiContributedActionRpcHandler({
                machineId: CLIENT_ACTION_HOST_ORIGIN.machineId, serverId: clientHomeId,
                readProjection: () => fixture.projection, isCurrent: () => true,
                execute: createDefaultActionExecutor().execute,
            });
            let pending!: ReturnType<typeof receive>;
            await act(async () => { pending = receive({ v: 1, action: CLIENT_ACTION_ID, input: null, surface: 'cli',
                expectedContributorOccurrenceId: fixture.action.occurrenceId }); });
            await vi.waitFor(() => expect(modalScreen.findByTestId('app-shell-confirmation-confirm')).not.toBeNull());
            expect(handler).not.toHaveBeenCalled();
            await modalScreen.pressByTestIdAsync('app-shell-confirmation-confirm');
            await expect(pending).resolves.toEqual({ ok: true, result: { applied: true } });
        } finally { unregister(); await fixture.composition.unload(); }
    });

    it('rejects a reverse client Action for a replaced contributor occurrence before its handler runs', async () => {
        const handler = vi.fn(async () => ({ entered: true }));
        const fixture = createCurrentUiClientActionFixture({ handler, surfaces: ['agent', 'mcp', 'cli'] });
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const port = createCurrentUiContextVoiceToolPort({
                invocationSurface: 'agent',
                reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
                readProjection: () => fixture.projection, readNavigationBinding: () => null,
            });
            expect(await requireActionInvoker(port)({ action: CLIENT_ACTION_ID, expectedContributorOccurrenceId: 'retired-occurrence' }))
                .toMatchObject({ ok: false, code: 'stale_surface', actionHandlerInvocation: 'notStarted' });
            expect(handler).not.toHaveBeenCalled();
        } finally { await fixture.composition.unload(); }
    });

    it.each(['generic', 'voice'] as const)('retains authored recovery from the mounted contributed Action through the generic executor (%s)', async surface => {
        const failureCause = { phase: 'deployment.target.create', errorClass: 'Error', errorCode: null,
            nativeErrorCode: '10000', httpStatus: 403 } as const;
        const fixture = createCurrentUiClientActionFixture({ surfaces: [surface === 'voice' ? 'voice' : 'agent'], handler: async () => {
            throw new PluginError({ code: 'credential_unavailable', message: 'Sign in to the selected cloud account.',
                remediation: { kind: 'retry' }, failureCause, details: { nativeCause: { localCause: 'native_options_changed' } },
                diagnostics: [{ code: 'local_debug', severity: 'error', message: 'PRIVATE_DIAGNOSTIC' }],
            }, { cause: new Error('PRIVATE_CAUSE') });
        } });
        await fixture.composition.unload();
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            readProjection: () => fixture.projection, readNavigationBinding: () => null,
        }));
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const { createVoiceToolHandlers } = await import('@/voice/tools/handlers');
            const port = readCurrentUiContextActionReader({ surface: 'voice' });
            const result = surface === 'voice' ? JSON.parse(await createVoiceToolHandlers({
                resolveSessionId: () => null, currentServerId: clientHomeId, currentUiContext: port ?? undefined,
            }).action_execute!({ actionId: 'action.invoke', input: { action: CLIENT_ACTION_ID, input: null } }))
            : await createDefaultActionExecutor().execute('action.invoke', { action: CLIENT_ACTION_ID, input: null }, {
                surface: 'agent', expectedContributedActionOccurrenceId: fixture.action.occurrenceId,
            });
            expect(result).toMatchObject({ ok: false, errorCode: 'credential_unavailable',
                error: 'Sign in to the selected cloud account.', failureCause,
                details: { name: 'PluginError', code: 'credential_unavailable', remediation: { kind: 'retry' },
                    details: { nativeCause: { localCause: 'native_options_changed' } } } });
            expect(JSON.stringify(result)).not.toMatch(/PRIVATE_DIAGNOSTIC|PRIVATE_CAUSE/);
        } finally { unregister(); await fixture.composition.unload(); }
    });

    it('enforces the safe-only guard at generic default execution before a client handler can start', async () => {
        const handler = vi.fn(async () => ({ mutated: true }));
        const fixture = createCurrentUiClientActionFixture({ handler, surfaces: ['agent'], dangerLevel: 'writesRemote' });
        await fixture.composition.unload();
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            readProjection: () => fixture.projection, readNavigationBinding: () => null,
        }));
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            expect(await createDefaultActionExecutor().execute('action.invoke', { action: CLIENT_ACTION_ID, input: null }, {
                surface: 'agent', expectedContributedActionOccurrenceId: fixture.action.occurrenceId,
                requiredContributedActionDangerLevel: 'safe',
            })).toMatchObject({ ok: false, errorCode: 'plugin_action_read_requires_safe', error: 'plugin_action_read_requires_safe',
                details: { actionHandlerInvocation: 'notStarted' } });
            expect(handler).not.toHaveBeenCalled();
            unregister();
            expect(await createDefaultActionExecutor().execute('action.invoke', { action: CLIENT_ACTION_ID, input: null }, {
                surface: 'agent',
            })).toMatchObject({ ok: false, details: { actionHandlerInvocation: 'notStarted' } });
        } finally { unregister(); await fixture.composition.unload(); }
    });

    it('binds nested builtin Actions to the canonical executor for each automated client origin', async () => {
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const fixture = createCurrentUiClientActionFixture({
            surfaces: ['agent', 'mcp', 'cli'],
            handler: async (_input, context) => ({ surface: context.invocationSurface, projects: await context.ui.executeAction('projects.list', {}) }),
        });
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            for (const invocationSurface of ['agent', 'mcp', 'cli'] as const) {
                const port = createCurrentUiContextVoiceToolPort({
                    invocationSurface, hostAction: { execute: executor.execute },
                    reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
                    readProjection: () => fixture.projection, readNavigationBinding: () => null,
                });
                expect(await requireActionInvoker(port)({ action: CLIENT_ACTION_ID, expectedContributorOccurrenceId: fixture.action.occurrenceId }))
                    .toEqual({ ok: true, result: { surface: invocationSurface, projects: { items: [], truncated: false, coverage: 'complete' } } });
            }
        } finally { await fixture.composition.unload(); }
    });

    it('fails closed across every port capability after its admitting lifetime retires while preserving a known in-flight settlement', async () => {
        const admission = new AbortController();
        const snapshot: CurrentUiContextSnapshotV1 = { navigation: { area: 'settings', screen: 'settings_page' }, commands: [] };
        const sourceListeners = new Set<() => void>();
        let readCount = 0;
        let commandInvocations = 0;
        let forwardedSignal: AbortSignal | undefined;
        let settleKnownInvocation!: (outcome: CurrentUiContextVoiceInvocationOutcome) => void;
        const command: CurrentUiContextResolvedCommand = {
            id: 'current-ui-command:admission', retirementSignal: new AbortController().signal,
            command: { kind: 'hostLocal', invoke: ({ signal }) => {
                commandInvocations += 1;
                forwardedSignal = signal;
                return new Promise<CurrentUiContextVoiceInvocationOutcome>(resolve => { settleKnownInvocation = resolve; });
            } },
        };
        const source = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => { readCount += 1; return snapshot; },
                resolveCurrentUiCommand: id => id === command.id ? command : null,
                subscribe: listener => { sourceListeners.add(listener); return () => { sourceListeners.delete(listener); }; },
            },
            readProjection: () => null, readNavigationBinding: () => null,
        });
        const port = bindCurrentUiContextVoiceToolPortToAdmission(source, admission.signal);
        const listener = vi.fn();
        const release = port.subscribe(listener);
        if (!port.invokeCurrentUiCommand || !port.invokeAction || !port.listCurrentContributedActionDefinitions) throw new Error('expected bound current UI capability surface');
        expect(port.readCurrentUiContext()).toBe(snapshot);
        expect(port.resolveCurrentUiCommand(command.id)).toBe(command);
        expect(port.listCurrentContributedActionDefinitions()).toEqual([]);
        for (const notify of sourceListeners) notify();
        expect(listener).toHaveBeenCalledTimes(1);
        const pendingKnownInvocation = port.invokeCurrentUiCommand({ commandId: command.id });
        expect(forwardedSignal?.aborted).toBe(false);
        admission.abort(new Error('the admitting Account retired'));
        expect(forwardedSignal?.aborted).toBe(true);
        settleKnownInvocation({ ok: true, result: { committed: true } });
        await expect(pendingKnownInvocation).resolves.toEqual({ ok: true, result: { committed: true } });
        expect(port.readCurrentUiContext()).toBeNull();
        expect(port.resolveCurrentUiCommand(command.id)).toBeNull();
        expect(port.listCurrentContributedActionDefinitions()).toEqual([]);
        for (const notify of sourceListeners) notify();
        release();
        expect(listener).toHaveBeenCalledTimes(1);
        expect(sourceListeners.size).toBe(0);
        expect(readCount).toBe(1);
        await expect(port.invokeCurrentUiCommand({ commandId: 'current-ui-command:retired' })).resolves.toEqual({ ok: false, code: 'unavailable' });
        await expect(port.invokeAction({ action: ACTION_ID })).resolves.toEqual({ ok: false, code: 'unavailable' });
        expect(commandInvocations).toBe(1);
        expect(daemonRequests).toEqual([]);
    });

    it('keeps unconditional plugin reads out of effect triggers while predicates remain hookable', async () => {
        const { projectedActionToDefinition } = await import('./contributedActionDefinition');
        const { projectActionAutomationChoices } = await import('@happier-dev/protocol/actions/actionCatalog');
        const projection = createDaemonActionProjection({ surfaces: ['ui'] });
        const action = Object.values(projection.actionsById)[0]!;
        for (const readOnly of [true, false, { op: 'eq', path: 'mode', value: 'preview' }] as const) {
            const definition = projectedActionToDefinition({ ...action, readOnly }, projection);
            expect(projectActionAutomationChoices(definition)).toMatchObject({
                before: readOnly !== true, after: readOnly !== true,
            });
            expect(definition.sideEffectClass).toBe(readOnly === true ? 'read' : 'external');
        }
    });

    it('preserves client and daemon placement in the shared discovery definition', async () => {
        const { projectedActionToDefinition } = await import('./contributedActionDefinition');
        const daemon = createDaemonActionProjection({ surfaces: ['agent'] });
        const client = createCurrentUiClientActionFixture({ surfaces: ['agent'], handler: async () => null });
        const daemonAction = Object.values(daemon.actionsById)[0]!;
        expect(projectedActionToDefinition(daemonAction, daemon).executionPlacement).toBe('machine');
        expect(projectedActionToDefinition(client.action, client.projection).executionPlacement).toBe('client');
        if (client.action.execution.target !== 'client') throw new Error('Expected a client fixture');
        const accountAction = { ...client.action, id: 'account-only',
            execution: { target: 'account' as const, account: client.action.execution.client } };
        const definitions = [projectedActionToDefinition(daemonAction, daemon),
            projectedActionToDefinition(client.action, client.projection),
            projectedActionToDefinition(accountAction, client.projection)];
        const { searchSerializedActionSpecsForSurface } = await import('@happier-dev/protocol/actions/actionCatalog');
        const summaries = searchSerializedActionSpecsForSurface({ surface: 'agent', limit: null,
            includeOutputSchema: false, isActionEnabled: () => false, additionalDefinitions: definitions });
        expect(summaries.find(row => row.id === definitions[0]!.id)?.automation?.workflowStep).toBe(true);
        expect(summaries.find(row => row.id === definitions[1]!.id)?.automation?.workflowStep).toBe(false);
        // Account-placed Actions are Workflow steps since 3bcbdf260688.
        expect(summaries.find(row => row.id === definitions[2]!.id)?.automation?.workflowStep).toBe(true);
    });

    it('derives exact Voice Action definitions from the latest current AppShell projection', async () => {
        let projection = createDaemonActionProjection();
        const current = projection.actionsById[`${ACTION_ID.pluginId}/${ACTION_ID.localId}`]!;
        const inputSchema = {
            type: 'object',
            properties: {
                priority: { type: 'string', enum: ['normal', 'urgent'] },
            },
            required: ['priority'],
            additionalProperties: false,
        } as const;
        const outputSchema = {
            type: 'object',
            properties: { issueId: { type: 'string' } },
            required: ['issueId'],
            additionalProperties: false,
        } as const;
        actionSchemasByQualifiedId.set(`${ACTION_ID.pluginId}/${ACTION_ID.localId}`, { inputSchema, outputSchema });
        const voiceAction: PluginUiActionProjection = {
            ...current,
            description: 'Creates an issue in the current project.',
            inputHints: {
                title: 'File ticket',
                fields: [{
                    path: 'priority',
                    title: 'Priority',
                    widget: 'select',
                    options: [
                        { value: 'normal', label: 'Normal' },
                        { value: 'urgent', label: 'Urgent' },
                    ],
                }],
            },
        };
        const actionsById: Record<string, PluginUiActionProjection> = {
            ...projection.actionsById,
            [`${ACTION_ID.pluginId}/${ACTION_ID.localId}`]: voiceAction,
            'acme.triage/hidden': {
                ...current,
                id: 'hidden',
                available: false,
            },
            'acme.triage/ui-only': {
                ...current,
                id: 'ui-only',
                surfaces: ['ui'],
            },
            'acme.triage/stale': {
                ...current,
                id: 'stale',
                [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: Object.freeze({
                    ...ACTION_ORIGIN,
                    phase: 'retainedOffline',
                }),
            },
        };
        projection = Object.freeze({
            ...projection,
            actionsById: Object.freeze(actionsById),
        });
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: () => null,
                subscribe: () => () => undefined,
            },
            readProjection: () => projection,
            readNavigationBinding: () => null,
        });

        expect(port.listCurrentContributedActionDefinitions?.()).toEqual([{
            id: ACTION_DISCOVERY_ID,
            title: 'File ticket',
            description: 'Creates an issue in the current project.',
            safety: 'safe',
            executionPlacement: 'machine',
            approval: { result: 'none' },
            placements: [],
            slash: null,
            bindings: null,
            examples: null,
            surfaces: {
                ui: false,
                voice: true,
                agent: false,
                mcp: false,
                cli: false,
                rpc: false,
                api: false,
                plugin: false,
            },
            inputHints: {
                title: 'File ticket',
                fields: [{
                    path: 'priority',
                    title: 'Priority',
                    widget: 'select',
                    options: [
                        { value: 'normal', label: 'Normal' },
                        { value: 'urgent', label: 'Urgent' },
                    ],
                }],
            },
        }]);
        // Exact demand preserves the existing surface mode without borrowing
        // a sibling declaration or expanding back to the complete catalog.
        const uiOnlyId = formatQualifiedPluginActionId({ pluginId: ACTION_ID.pluginId, localId: 'ui-only' });
        expect(port.listCurrentContributedActionDefinitions?.(undefined, { id: uiOnlyId })).toEqual([]);
        expect(port.listCurrentContributedActionDefinitions?.('allSurfaces', { id: uiOnlyId }))
            .toEqual([expect.objectContaining({ id: uiOnlyId })]);
        expect(port.listCurrentContributedActionDefinitions?.('allSurfaces', {
            id: formatQualifiedPluginActionId({ pluginId: ACTION_ID.pluginId, localId: 'missing' }),
        })).toEqual([]);
        // Schemas are not listed; they are read per Action from its machine.
        await expect(port.readCurrentContributedActionSchemas?.(ACTION_DISCOVERY_ID)).resolves.toEqual({
            inputSchema,
            outputSchema,
        });
        await expect(port.readCurrentContributedActionSchemas?.(
            formatQualifiedPluginActionId({ pluginId: ACTION_ID.pluginId, localId: 'ui-only' }),
        )).resolves.toBeNull();
        expect(daemonRequests).toHaveLength(1);
        const machineRead = homes.requests.find(request => request.serverId === actionHomeId
            && request.path === '/v1/machines/read-batch');
        expect(machineRead).toMatchObject({ input: { machineIds: ['machine-actions'] } });
        expect(machineRead?.token && parseToken(machineRead.token)).toBe('current-ui-account');
        expect(daemonReply).toHaveBeenCalledWith(expect.objectContaining({
            machineId: ACTION_ORIGIN.machineId,
            method: RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ,
            payload: expect.objectContaining({
                qualifiedActionId: `${ACTION_ID.pluginId}/${ACTION_ID.localId}`,
                expectedOccurrenceId: current.occurrenceId,
            }),
        }));
    });

    it('describes a contributed Action offered only in the App to the page that asks for it', async () => {
        const projection = createDaemonActionProjection();
        const current = projection.actionsById[`${ACTION_ID.pluginId}/${ACTION_ID.localId}`]!;
        const uiOnly: PluginUiProjectionModel = Object.freeze({ ...projection, actionsById: Object.freeze({
            [`${ACTION_ID.pluginId}/${ACTION_ID.localId}`]: { ...current, surfaces: ['ui' as const] },
        }) });
        const inputSchema = { type: 'object', properties: { priority: { type: 'string' } } } as const;
        actionSchemasByQualifiedId.set(`${ACTION_ID.pluginId}/${ACTION_ID.localId}`, { inputSchema });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => uiOnly, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        }));
        try {
            const execute = createDefaultActionExecutor().execute;
            expect(await execute('action.spec.get', { id: ACTION_DISCOVERY_ID, includeOutputSchema: false },
                { surface: 'ui', authority: 'present_user' })).toMatchObject({
                ok: true, result: { actionSpec: { id: ACTION_DISCOVERY_ID, inputSchema } },
            });
            expect(await execute('action.spec.get', {
                id: formatQualifiedPluginActionId({ pluginId: ACTION_ID.pluginId, localId: 'missing' }), includeOutputSchema: false,
            }, { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: false });
        } finally { unregister(); }
    });

    it('describes the SEO crawl activity and progress through the App Action spec', async () => {
        const crawl = seoManifest.contributes.actions?.find(action => action.id === SEO_ACTION_IDS.crawlRun)!;
        const identity = { pluginId: SEO_PLUGIN_ID, localId: crawl.id };
        const key = `${identity.pluginId}/${identity.localId}`;
        const id = formatQualifiedPluginActionId(identity);
        const projection = createDaemonActionProjection();
        const declared = PluginProjectedActionV2Schema.parse({
            id: crawl.id, pluginId: SEO_PLUGIN_ID, occurrenceId: 'seo-crawl-occurrence',
            title: crawl.title, scopes: crawl.scopes, surfaces: crawl.surfaces, execution: crawl.execution,
            dangerLevel: crawl.dangerLevel, confirmation: crawl.confirmation, operation: crawl.operation, available: true,
        });
        const origin = { ...ACTION_ORIGIN, executionOrigin: { ...ACTION_ORIGIN.executionOrigin,
            materializationRef: { ...ACTION_ORIGIN.executionOrigin.materializationRef, pluginId: SEO_PLUGIN_ID } } };
        const crawlProjection: PluginUiProjectionModel = {
            ...projection, actionsById: { [key]: { ...declared, [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: origin } },
        };
        actionSchemasByQualifiedId.set(key, { inputSchema: { type: 'object' } });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readNavigationBinding: () => null,
            readProjection: () => crawlProjection,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        }));
        try {
            expect(await createDefaultActionExecutor().execute('action.spec.get', { id, includeOutputSchema: false },
                { surface: 'ui', authority: 'present_user' })).toMatchObject({
                ok: true, result: { actionSpec: { id, operation: {
                    version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'current' },
                } } },
            });
        } finally { unregister(); }
    });

    it('describes a current contributed Action without a declared input constraint', async () => {
        const projection = createDaemonActionProjection();
        actionSchemasByQualifiedId.set(`${ACTION_ID.pluginId}/${ACTION_ID.localId}`, {});
        const port = createCurrentUiContextVoiceToolPort({
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null,
                subscribe: () => () => {} },
            readProjection: () => projection,
            readNavigationBinding: () => null,
        });
        await expect(port.readCurrentContributedActionSchemas?.(ACTION_DISCOVERY_ID)).resolves.toEqual({ inputSchema: {} });
    });

    it('resolves the same localized Action title and input hints that UI presentation consumes', async () => {
        await preloadTranslationsForSettings('es');
        setPreferredLanguageFromSettings('es');
        try {
            const projection = createDaemonActionProjection();
            const current = projection.actionsById[`${ACTION_ID.pluginId}/${ACTION_ID.localId}`]!;
            const localizedAction: PluginUiActionProjection = {
                ...current,
                title: { key: 'actions.fileTicket.title', fallback: 'File ticket' },
                description: {
                    key: 'actions.fileTicket.description',
                    fallback: 'Creates an issue in the current project.',
                },
                inputHints: {
                    title: { key: 'actions.fileTicket.form.title', fallback: 'File ticket' },
                    submitLabel: { key: 'actions.fileTicket.form.submit', fallback: 'Create ticket' },
                    fields: [{
                        path: 'priority',
                        title: { key: 'actions.fileTicket.form.priority', fallback: 'Priority' },
                        widget: 'select',
                        options: [{
                            value: 'normal',
                            label: { key: 'actions.fileTicket.form.priority.normal', fallback: 'Normal' },
                        }],
                    }],
                },
            };
            const localizedProjection: PluginUiProjectionModel = Object.freeze({
                ...projection,
                translationsByPluginId: Object.freeze({
                    [ACTION_ID.pluginId]: Object.freeze({
                        id: `translations:${ACTION_ID.pluginId}`,
                        pluginId: ACTION_ID.pluginId,
                        contributionKind: 'translations' as const,
                        locales: ['en', 'es'],
                        bundles: Object.freeze({
                            en: Object.freeze({}),
                            es: Object.freeze({
                                'actions.fileTicket.title': 'Crear ticket',
                                'actions.fileTicket.description': 'Crea un ticket en el proyecto actual.',
                                'actions.fileTicket.form.title': 'Crear ticket',
                                'actions.fileTicket.form.submit': 'Crear ticket',
                                'actions.fileTicket.form.priority': 'Prioridad',
                                'actions.fileTicket.form.priority.normal': 'Normal',
                            }),
                        }),
                    }),
                }),
                actionsById: Object.freeze({
                    [`${ACTION_ID.pluginId}/${ACTION_ID.localId}`]: localizedAction,
                }),
            });
            const port = createCurrentUiContextVoiceToolPort({
                reader: {
                    readCurrentUiContext: () => null,
                    resolveCurrentUiCommand: () => null,
                    subscribe: () => () => undefined,
                },
                readProjection: () => localizedProjection,
                readNavigationBinding: () => null,
            });

            expect(port.listCurrentContributedActionDefinitions?.()).toEqual([
                expect.objectContaining({
                    title: 'Crear ticket',
                    description: 'Crea un ticket en el proyecto actual.',
                    inputHints: {
                        title: 'Crear ticket',
                        submitLabel: 'Crear ticket',
                        fields: [{
                            path: 'priority',
                            title: 'Prioridad',
                            widget: 'select',
                            options: [{ value: 'normal', label: 'Normal' }],
                        }],
                    },
                }),
            ]);

            await preloadTranslationsForSettings('ja');
            setPreferredLanguageFromSettings('ja');
            expect(port.listCurrentContributedActionDefinitions?.()).toEqual([
                expect.objectContaining({
                    title: 'File ticket',
                    description: 'Creates an issue in the current project.',
                    inputHints: {
                        title: 'File ticket',
                        submitLabel: 'Create ticket',
                        fields: [{
                            path: 'priority',
                            title: 'Priority',
                            widget: 'select',
                            options: [{ value: 'normal', label: 'Normal' }],
                        }],
                    },
                }),
            ]);
        } finally {
            setPreferredLanguageFromSettings(null);
        }
    });

    it('does not advertise a client Voice Action before its exact client registration commits', () => {
        const projection = createDaemonActionProjection();
        const current = projection.actionsById[`${ACTION_ID.pluginId}/${ACTION_ID.localId}`]!;
        const clientAction: PluginUiActionProjection = {
            ...current,
            id: 'client-only',
            surfaces: ['voice'],
            execution: {
                target: 'client',
                client: {
                    artifactId: 'client-runtime',
                    exportName: 'activate',
                },
                platforms: ['web'],
            },
        };
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: () => null,
                subscribe: () => () => undefined,
            },
            readProjection: () => Object.freeze({
                ...projection,
                actionsById: Object.freeze({
                    [`${ACTION_ID.pluginId}/${clientAction.id}`]: clientAction,
                }),
            }),
            readNavigationBinding: () => null,
        });

        expect(port.listCurrentContributedActionDefinitions?.()).toEqual([]);
    });

    it('activates and dispatches the public-authoring review Action through the generic executable projection on web, iOS, and Android', async () => {
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://current-ui-public.test',
            accountId: 'current-ui-account', request: homes.request });
        const lifetime = (await import('@/sync/domains/scope/activeServerAccountScope')).captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected current Account for Machine-contributed Voice Action');
        const composition = getInstalledPluginUiClientExecutableComposition();
        // Switching OS inputs also switches the real credential owner's storage
        // backend. Supply only browser-origin persistence, not credential readers.
        const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        const browserValues = new Map<string, string>();
        const browserStorage: Storage = {
            get length() { return browserValues.size; },
            key: index => [...browserValues.keys()][index] ?? null,
            getItem: key => browserValues.get(key) ?? null,
            setItem: (key, value) => { browserValues.set(key, value); },
            removeItem: key => { browserValues.delete(key); },
            clear: () => { browserValues.clear(); },
        };
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: browserStorage });
        await composition.unload();
        try {
            for (const platform of ['web', 'ios', 'android'] as const) {
                clientExecutablePlatformState.platform = platform;
                const credential = await TokenStorage.setCredentialsForServerUrlWithRollback('https://current-ui-public.test',
                    { serverId: publicHomeId }, { token: createAccountTokenForTests('current-ui-account', { currentAccount: true }) });
                if (!credential) throw new Error(`Public-authoring ${platform} credentials were not persisted`);
                const fixture = createPublicAuthoringClientActionFixture({
                    localId: 'open-review-status',
                    platform,
                });
                if (!fixture.activation) {
                    throw new Error(`public_authoring_client_action_activation_missing:${platform}`);
                }
                const openSurface = vi.fn(async () => ({ ok: true as const }));
                try {
                    expect(fixture.resolved).toHaveLength(1);
                    expect(await fixture.composition.reconcile([fixture.activation])).toMatchObject([{ result: { ok: true } }]);
                    const { resolvePluginUiClientExecutablePlatform } = await import('@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness');
                    expect(resolvePluginUiClientExecutablePlatform()).toBe(platform);
                    expect(resolvePluginUiClientActionRegistration({ action: fixture.action, platform })).not.toBeNull();

                    const outcome = await dispatchPluginSurfaceAction({
                        action: { pluginId: fixture.action.pluginId, localId: fixture.action.id },
                        resolveContributedAction: (identity) => (
                            identity.pluginId === fixture.action.pluginId
                                && identity.localId === fixture.action.id
                                ? fixture.action
                                : null
                        ),
                        invocationSurface: 'voice',
                        // Machine-contributed client Actions retain occurrence custody even with an Account lifetime.
                        actionAccountLifetime: lifetime,
                        clientAction: {
                            openSurface,
                        },
                        isCurrent: () => true,
                    });

                    expect(outcome).toEqual({ ok: true, result: null });
                    expect(openSurface).toHaveBeenCalledWith({
                        destination: {
                            pluginId: publicAuthoringManifest.id,
                            localId: 'review-session-status-details',
                        },
                    });
                } finally {
                    await fixture.composition.unload();
                    await credential.rollback();
                }
            }
        } finally {
            clientExecutablePlatformState.platform = 'ios';
            await composition.unload();
            if (originalLocalStorage) Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
            else Reflect.deleteProperty(globalThis, 'localStorage');
            await connection.dispose();
        }
    });

    it.each(['ios', 'android'] as const)(
        'keeps the public-authoring web-only fixture unavailable through the canonical dispatcher on %s',
        async (platform) => {
            const composition = getInstalledPluginUiClientExecutableComposition();
            await composition.unload();
            clientExecutablePlatformState.platform = platform;
            const fixture = createPublicAuthoringClientActionFixture({
                localId: 'open-review-status-web-only-fixture',
                platform,
            });
            try {
                expect(fixture.resolved).toEqual([]);
                await expect(dispatchPluginSurfaceAction({
                    action: { pluginId: fixture.action.pluginId, localId: fixture.action.id },
                    resolveContributedAction: (identity) => (
                        identity.pluginId === fixture.action.pluginId
                            && identity.localId === fixture.action.id
                            ? fixture.action
                            : null
                    ),
                    invocationSurface: 'voice',
                    clientAction: {
                    },
                    isCurrent: () => true,
                })).resolves.toMatchObject({
                    ok: false,
                    code: 'unavailable',
                    reason: 'plugin_surface_client_action_unavailable',
                });
            } finally {
                clientExecutablePlatformState.platform = 'ios';
                await composition.unload();
            }
        },
    );

    it('delegates the exact opaque open-surface command through the incumbent navigation binding without returning its semantic payload', async () => {
        let current: CurrentUiContextResolvedCommand | null = createOpenCommand();
        const openSurface = vi.fn(async () => ({ ok: true as const }));
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => ({
                    navigation: { area: 'plugin', screen: 'triage' },
                    commands: [{ id: COMMAND_ID, title: 'Open issue #124' }],
                }),
                resolveCurrentUiCommand: (id) => id === COMMAND_ID ? current : null,
                subscribe: () => () => {},
            },
            readProjection: () => null,
            readNavigationBinding: () => ({ targetKind: 'app' as const, openSurface, registerOwner: () => () => {} }),
        });

        const outcome = await requireCommandInvoker(port)({ commandId: COMMAND_ID });

        expect(openSurface).toHaveBeenCalledWith({
            destination: { pluginId: 'acme.triage', localId: 'issues' },
            input: { issueNumber: 124, privateQuery: 'must-remain-local' },
        });
        expect(outcome).toEqual({ ok: true });
        expect(JSON.stringify(outcome)).not.toContain('privateQuery');
        expect(JSON.stringify(outcome)).not.toContain(COMMAND_ID);
    });

    it('re-resolves an opaque command at the effect boundary and never opens a command retired before navigation starts', async () => {
        let current: CurrentUiContextResolvedCommand | null = createOpenCommand();
        const openSurface = vi.fn(async () => ({ ok: true as const }));
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: (id) => id === COMMAND_ID ? current : null,
                subscribe: () => () => {},
            },
            readProjection: () => null,
            readNavigationBinding: () => {
                current = null;
                return { targetKind: 'app' as const, openSurface, registerOwner: () => () => {} };
            },
        });

        await expect(requireCommandInvoker(port)({ commandId: COMMAND_ID })).resolves.toEqual({
            ok: false,
            code: 'stale_surface',
        });
        expect(openSurface).not.toHaveBeenCalled();
    });

    it('preserves a known navigation success when the publishing mount retires while navigation settles', async () => {
        let current: CurrentUiContextResolvedCommand | null = createOpenCommand();
        const openSurface = vi.fn(async () => {
            current = null;
            return { ok: true as const };
        });
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: (id) => id === COMMAND_ID ? current : null,
                subscribe: () => () => {},
            },
            readProjection: () => null,
            readNavigationBinding: () => ({ targetKind: 'app' as const, openSurface, registerOwner: () => () => {} }),
        });

        await expect(requireCommandInvoker(port)({ commandId: COMMAND_ID })).resolves.toEqual({ ok: true });
        expect(openSurface).toHaveBeenCalledTimes(1);
    });

    it('dispatches an opaque client command as Agent/MCP rather than borrowing Voice admission', async () => {
        const fixture = createCurrentUiClientActionFixture({
            surfaces: ['agent', 'mcp'],
            handler: async (_input, context) => ({ surface: context.invocationSurface }),
        });
        const current: CurrentUiContextResolvedCommand = {
            id: COMMAND_ID, retirementSignal: new AbortController().signal,
            command: { kind: 'executeAction', action: CLIENT_ACTION_ID },
        };
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            for (const invocationSurface of ['agent', 'mcp'] as const) {
                const port = createCurrentUiContextVoiceToolPort({
                    invocationSurface,
                    reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => current, subscribe: () => () => {} },
                    readProjection: () => fixture.projection, readNavigationBinding: () => null,
                });
                expect(await requireCommandInvoker(port)({ commandId: COMMAND_ID })).toEqual({ ok: true, result: { surface: invocationSurface } });
                const unregister = registerCurrentUiContextActionPort((surface) => surface === invocationSurface ? port : null);
                try {
                    expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke', input: { commandId: COMMAND_ID }, context: { surface: invocationSurface } }))
                        .toEqual({ ok: true, result: { value: { surface: invocationSurface } } });
                } finally { unregister(); }
                expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke', input: { commandId: COMMAND_ID }, context: { surface: invocationSurface } }))
                    .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
            }
        } finally {
            await fixture.composition.unload();
        }
    });

    it.each(['app', 'session', 'none'] as const)('uses the pane captured by a mounted client Action (%s)', async (target) => {
        const fixture = createCurrentUiClientActionFixture({
            surfaces: ['ui'],
            handler: async (_input, context) => {
                await context.ui.openSurface('issue-details');
                return { opened: true };
            },
        });
        const openApp = vi.fn(async () => ({ ok: true as const }));
        const openPane = vi.fn(async () => ({ ok: true as const }));
        const port = createCurrentUiContextVoiceToolPort({
            invocationSurface: 'ui',
            hostAction: {
                execute: (await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')).createFrontDoorActionExecute(),
                ...(target === 'none' ? {} : { openSurface: openPane }),
            },
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            readProjection: () => fixture.projection,
            readNavigationBinding: () => ({ targetKind: 'app', openSurface: openApp, registerOwner: () => () => {} }),
        });
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            await expect(requireActionInvoker(port)({ action: CLIENT_ACTION_ID })).resolves.toEqual({
                ok: true, result: { opened: true },
            });
            expect(target === 'none' ? openApp : openPane).toHaveBeenCalledOnce();
            expect(target === 'none' ? openPane : openApp).not.toHaveBeenCalled();
        } finally {
            await fixture.composition.unload();
        }
    });

    it('preserves a known client-Action navigation failure when its exact Action retires while navigation settles', async () => {
        type NavigationDeniedOutcome = Readonly<{
            ok: false;
            code: 'denied';
            reason: 'denied';
        }>;
        let settleNavigation!: (outcome: NavigationDeniedOutcome) => void;
        let navigationStarted!: () => void;
        const navigationStartedPromise = new Promise<void>((resolve) => { navigationStarted = resolve; });
        const openSurface = vi.fn(() => new Promise<NavigationDeniedOutcome>((resolve) => {
            settleNavigation = resolve;
            navigationStarted();
        }));
        const handler: PluginClientActionHandler = vi.fn(async (_input, context) => {
            try {
                await context.ui.openSurface('issue-details');
            } catch (error) {
                return { navigationFailure: isPluginError(error) ? error.code : 'unexpected' };
            }
            return { navigationFailure: 'unexpected_success' };
        });
        const fixture = createCurrentUiClientActionFixture({ handler });
        let currentProjection: PluginUiProjectionModel | null = fixture.projection;
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: () => null,
                subscribe: () => () => {},
            },
            readProjection: () => currentProjection,
            readNavigationBinding: () => ({ targetKind: 'app' as const, openSurface, registerOwner: () => () => {} }),
        });

        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const pending = requireActionInvoker(port)({ action: CLIENT_ACTION_ID });
            await navigationStartedPromise;
            currentProjection = null;
            settleNavigation({ ok: false, code: 'denied', reason: 'denied' });

            await expect(pending).resolves.toEqual({
                ok: true,
                result: { navigationFailure: 'denied' },
            });
            expect(handler).toHaveBeenCalledTimes(1);
        } finally {
            await fixture.composition.unload();
        }
    });

    it('preserves a known opaque-command navigation failure when its exact command retires while navigation settles', async () => {
        type NavigationDeniedOutcome = Readonly<{
            ok: false;
            code: 'denied';
            reason: 'denied';
        }>;
        let current: CurrentUiContextResolvedCommand | null = createOpenCommand();
        let settleNavigation!: (outcome: NavigationDeniedOutcome) => void;
        let navigationStarted!: () => void;
        const navigationStartedPromise = new Promise<void>((resolve) => { navigationStarted = resolve; });
        const openSurface = vi.fn(() => new Promise<NavigationDeniedOutcome>((resolve) => {
            settleNavigation = resolve;
            navigationStarted();
        }));
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: (id) => id === COMMAND_ID ? current : null,
                subscribe: () => () => {},
            },
            readProjection: () => null,
            readNavigationBinding: () => ({ targetKind: 'app' as const, openSurface, registerOwner: () => () => {} }),
        });

        const pending = requireCommandInvoker(port)({ commandId: COMMAND_ID });
        await navigationStartedPromise;
        current = null;
        settleNavigation({ ok: false, code: 'denied', reason: 'denied' });

        await expect(pending).resolves.toEqual({ ok: false, code: 'denied' });
        expect(openSurface).toHaveBeenCalledTimes(1);
    });

    it('returns only a typed navigation failure and never starts an effect after cancellation', async () => {
        const current = createOpenCommand();
        const openSurface = vi.fn(async () => ({
            ok: false as const,
            code: 'denied' as const,
            reason: 'private navigation policy detail',
        }));
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: (id) => id === COMMAND_ID ? current : null,
                subscribe: () => () => {},
            },
            readProjection: () => null,
            readNavigationBinding: () => ({ targetKind: 'app' as const, openSurface, registerOwner: () => () => {} }),
        });

        const failure = await requireCommandInvoker(port)({ commandId: COMMAND_ID });
        expect(failure).toEqual({ ok: false, code: 'denied' });
        expect(JSON.stringify(failure)).not.toContain('private navigation policy detail');

        const aborted = new AbortController();
        aborted.abort();
        await expect(requireCommandInvoker(port)({
            commandId: COMMAND_ID,
            signal: aborted.signal,
        })).resolves.toEqual({ ok: false, code: 'unavailable' });
        expect(openSurface).toHaveBeenCalledTimes(1);
    });

    it('delegates a generic Voice Action through the canonical dispatcher with its exact origin and returns only its bounded settlement', async () => {
        const execute = vi.fn(async (_input: unknown, _context: Readonly<{ invocation: ExternalActionRequesterInvocationV1 }>) => ({ ticketId: 'T-124' }));
        await answerExternalActionAccountForHome(homes, actionHomeId, {
            actionId: 'action.invoke', machineId: 'machine-actions', tokenEpoch: 0, requesterInvocation: 'required',
            execute,
        });
        const projection = createDaemonActionProjection();
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                readCurrentSessionId: () => 'host-daemon-session',
                resolveCurrentUiCommand: () => null,
                subscribe: () => () => {},
            },
            readProjection: () => projection,
            readNavigationBinding: () => null,
        });

        const outcome = await requireActionInvoker(port)({
            action: ACTION_ID,
            input: { title: 'private ticket title' },
        });

        expect(outcome).toEqual({ ok: true, result: { ticketId: 'T-124' } });
        expect(JSON.stringify(outcome)).not.toContain('private ticket title');
        expect(execute).toHaveBeenCalledOnce();
        expect(execute.mock.calls[0]![0]).toMatchObject({ action: ACTION_ID,
            expectedContributorOccurrenceId: 'acme-triage-occurrence-27',
            input: { title: 'private ticket title' } });
        // The host Session travels on the admitted requester invocation, not in the Action input.
        expect(execute.mock.calls[0]![1].invocation).toMatchObject({ surface: 'voice', defaultSessionId: 'host-daemon-session' });
    });

    it('projects an issued daemon Action acknowledgement loss to the retained Voice outcome_unknown settlement', async () => {
        const execute = vi.fn(async () => {
            throw new Error('active Action HTTP acknowledgement was lost after issuance');
        });
        await answerExternalActionAccountForHome(homes, actionHomeId, {
            actionId: 'action.invoke', machineId: 'machine-actions', tokenEpoch: 0, requesterInvocation: 'required', execute,
        });
        const projection = createDaemonActionProjection();
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: () => null,
                subscribe: () => () => {},
            },
            readProjection: () => projection,
            readNavigationBinding: () => null,
        });

        await expect(requireActionInvoker(port)({
            action: ACTION_ID,
            input: { title: 'private ticket title' },
        })).resolves.toEqual({ ok: false, code: 'outcome_unknown', retryable: false });
        expect(execute).toHaveBeenCalledOnce();
    });

    it('retains a post-handler daemon retirement as outcome_unknown', async () => {
        const execute = vi.fn(async () => ({ code: 'plugin_action_outcome_unknown' }));
        await answerExternalActionAccountForHome(homes, actionHomeId, {
            actionId: 'action.invoke', machineId: 'machine-actions', tokenEpoch: 0, requesterInvocation: 'required', execute,
            failure: () => ({ errorCode: 'plugin_action_outcome_unknown', error: 'plugin_action_outcome_unknown' }),
        });
        const projection = createDaemonActionProjection();
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: () => null,
                subscribe: () => () => {},
            },
            readProjection: () => projection,
            readNavigationBinding: () => null,
        });

        await expect(requireActionInvoker(port)({
            action: ACTION_ID,
            input: { title: 'private ticket title' },
        })).resolves.toEqual({ ok: false, code: 'outcome_unknown', retryable: false });
        expect(execute).toHaveBeenCalledOnce();
    });

    it('delegates an opaque execute-Action command through that same dispatcher and preserves a known success after its publication retires', async () => {
        let current: CurrentUiContextResolvedCommand | null = {
            id: COMMAND_ID,
            command: {
                kind: 'executeAction',
                action: ACTION_ID,
                input: { localSemanticInput: 'must-not-reach-provider-result' },
            },
            retirementSignal: new AbortController().signal,
        };
        await answerExternalActionAccountForHome(homes, actionHomeId, {
            actionId: 'action.invoke', machineId: 'machine-actions', tokenEpoch: 0, requesterInvocation: 'required',
            execute: async () => {
                current = null;
                return { ticketId: 'T-125' };
            },
        });
        const projection = createDaemonActionProjection();
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: (id) => id === COMMAND_ID ? current : null,
                subscribe: () => () => {},
            },
            readProjection: () => projection,
            readNavigationBinding: () => null,
        });

        const outcome = await requireCommandInvoker(port)({ commandId: COMMAND_ID });

        expect(outcome).toEqual({ ok: true, result: { ticketId: 'T-125' } });
        expect(JSON.stringify(outcome)).not.toContain('localSemanticInput');
        expect(JSON.stringify(outcome)).not.toContain(COMMAND_ID);
    });

    it('keeps a known daemon Action failure after its current command retires', async () => {
        let current: CurrentUiContextResolvedCommand | null = {
            id: COMMAND_ID,
            command: {
                kind: 'executeAction',
                action: ACTION_ID,
            },
            retirementSignal: new AbortController().signal,
        };
        const execute = vi.fn(async () => {
            current = null;
            return { code: 'plugin_action_unavailable' };
        });
        await answerExternalActionAccountForHome(homes, actionHomeId, {
            actionId: 'action.invoke', machineId: 'machine-actions', tokenEpoch: 0, requesterInvocation: 'required', execute,
            failure: () => ({ errorCode: 'plugin_action_unavailable', error: 'plugin_action_unavailable' }),
        });
        const projection = createDaemonActionProjection();
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: (id) => id === COMMAND_ID ? current : null,
                subscribe: () => () => {},
            },
            readProjection: () => projection,
            readNavigationBinding: () => null,
        });

        await expect(requireCommandInvoker(port)({ commandId: COMMAND_ID })).resolves.toEqual({
            ok: false,
            code: 'plugin_action_unavailable',
            errorCode: 'plugin_action_unavailable',
            message: 'plugin_action_unavailable',
            requestId: expect.any(String),
        });
        expect(current).toBeNull();
        expect(execute).toHaveBeenCalledOnce();
    });

    it('forwards exact command retirement before a non-safe daemon Action dispatches', async () => {
        const retirement = new AbortController();
        let current: CurrentUiContextResolvedCommand | null = {
            id: COMMAND_ID,
            command: { kind: 'executeAction', action: ACTION_ID },
            retirementSignal: retirement.signal,
        };
        const projection = createDaemonActionProjection({ dangerLevel: 'writesRemote' });
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: id => id === COMMAND_ID ? current : null,
                subscribe: () => () => {},
            },
            readProjection: () => projection,
            readNavigationBinding: () => null,
        });
        let pending!: Promise<CurrentUiContextVoiceInvocationOutcome>;
        await act(async () => { pending = requireCommandInvoker(port)({ commandId: COMMAND_ID }); });
        await vi.waitFor(() => expect(modalScreen.findByTestId('app-shell-confirmation-confirm')).not.toBeNull());
        current = null;
        await act(async () => {
            retirement.abort(new Error('the exact command retired before dispatch'));
            await expect(pending).resolves.toEqual({
                ok: false, code: 'unavailable', errorCode: 'plugin_ui_invocation_aborted', actionHandlerInvocation: 'notStarted',
            });
        });
        await vi.waitFor(() => expect(visibleModalCount).toBe(0));
        expect(daemonRequests).toEqual([]);
    });

    it.each(['retirement', 'caller cancellation'] as const)('retains an admitted daemon Action mutation settlement through %s', async cancellation => {
        const retirement = new AbortController();
        const attempt = new AbortController();
        let current: CurrentUiContextResolvedCommand | null = {
            id: COMMAND_ID,
            command: {
                kind: 'executeAction',
                action: ACTION_ID,
                input: { localSemanticInput: 'must-not-reach-provider-result' },
            },
            retirementSignal: retirement.signal,
        };
        let rpcStarted!: () => void;
        const rpcStartedPromise = new Promise<void>((resolve) => { rpcStarted = resolve; });
        type Reply = Readonly<{ ok: false; code: string }> | Readonly<{ ok: true; result: { ticketId: string } }>;
        let resolveRpc = (_result: Reply): void => {
            throw new Error('daemon Action RPC did not start');
        };
        let observedSignal: AbortSignal | undefined;
        await answerExternalActionAccountForHome(homes, actionHomeId, {
            actionId: 'action.invoke', machineId: 'machine-actions', tokenEpoch: 0, requesterInvocation: 'required',
            // Native host commands use the Home's private requester carrier.
            // Only its network response is simulated; custody and crypto stay real.
            execute: async (_input, context) => {
                observedSignal = context.signal ?? undefined;
                const reply = await new Promise<Reply>((resolve, reject) => {
                    resolveRpc = resolve;
                    context.signal?.addEventListener('abort', () => reject(new DOMException('Request aborted', 'AbortError')), { once: true });
                    rpcStarted();
                });
                return reply.ok ? reply.result : reply;
            },
            failure: result => result && typeof result === 'object' && 'ok' in result && result.ok === false
                && 'code' in result && typeof result.code === 'string' ? { errorCode: result.code, error: result.code } : null,
        });
        const projection = createDaemonActionProjection({ dangerLevel: 'writesRemote' });
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: (id) => id === COMMAND_ID ? current : null,
                subscribe: () => () => {},
            },
            readProjection: () => projection,
            readNavigationBinding: () => null,
        });

        let pending!: Promise<CurrentUiContextVoiceInvocationOutcome>;
        await act(async () => { pending = requireCommandInvoker(port)({ commandId: COMMAND_ID, signal: attempt.signal }); });
        await vi.waitFor(() => expect(modalScreen.findByTestId('app-shell-confirmation-confirm')).not.toBeNull());
        expect(homes.requestsFor('/v1/actions/action.invoke')).toEqual([]);
        await modalScreen.pressByTestIdAsync('app-shell-confirmation-confirm');
        await rpcStartedPromise;
        current = null;
        await act(async () => {
            if (cancellation === 'retirement') retirement.abort(new Error('the presenting command retired'));
            else attempt.abort(new Error('the caller cancelled its dispatched Action'));
        });
        try {
            // An admitted daemon operation owns its settlement; neither retirement nor caller
            // cancellation reaches the Home request once the daemon dispatch is admitted.
            expect(observedSignal?.aborted).toBe(false);
        } finally {
            resolveRpc({ ok: true, result: { ticketId: 'T-126' } });
        }
        await expect(pending).resolves.toEqual({ ok: true, result: { ticketId: 'T-126' } });
        expect(homes.requestsFor('/v1/actions/action.invoke')).toHaveLength(1);
    });

    it.each(['action', 'command'] as const)('admits a Session-scoped client %s using only the host current Session binding', async (entryPoint) => {
        const fixture = createCurrentUiClientActionFixture({
            scopes: ['session'],
            handler: async () => ({ admitted: true }),
        });
        const current: CurrentUiContextResolvedCommand = {
            id: COMMAND_ID,
            command: { kind: 'executeAction', action: CLIENT_ACTION_ID },
            retirementSignal: new AbortController().signal,
        };
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                readCurrentSessionId: () => 'host-current-session',
                resolveCurrentUiCommand: (id) => id === COMMAND_ID ? current : null,
                subscribe: () => () => {},
            },
            readProjection: () => fixture.projection,
            readNavigationBinding: () => null,
        });
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            await expect(entryPoint === 'action'
                ? requireActionInvoker(port)({ action: CLIENT_ACTION_ID })
                : requireCommandInvoker(port)({ commandId: COMMAND_ID })
            ).resolves.toEqual({ ok: true, result: { admitted: true } });
        } finally {
            await fixture.composition.unload();
        }
    });

    it('does not take Session authority from Action input when the host has no current Session', async () => {
        const handler = vi.fn(async () => ({ admitted: true }));
        const fixture = createCurrentUiClientActionFixture({ scopes: ['session'], handler });
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                readCurrentSessionId: () => null,
                resolveCurrentUiCommand: () => null,
                subscribe: () => () => {},
            },
            readProjection: () => fixture.projection,
            readNavigationBinding: () => null,
        });
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            await expect(requireActionInvoker(port)({
                action: CLIENT_ACTION_ID,
                input: { sessionId: 'caller-chosen-session' },
            })).resolves.toEqual({
                ok: false, code: 'unavailable', errorCode: 'plugin_action_session_required', actionHandlerInvocation: 'notStarted',
            });
            expect(handler).not.toHaveBeenCalled();
        } finally {
            await fixture.composition.unload();
        }
    });

    it('retires a pending Session Action when the host moves away and back before navigation', async () => {
        let sessionId = 'host-session-a';
        const listeners = new Set<() => void>();
        let entered!: () => void;
        const handlerEntered = new Promise<void>((resolve) => { entered = resolve; });
        let resume!: () => void;
        const providerReply = new Promise<void>((resolve) => { resume = resolve; });
        let observedSignal: AbortSignal | undefined;
        const navigation = vi.fn(async () => ({ ok: true as const }));
        const fixture = createCurrentUiClientActionFixture({
            scopes: ['session'],
            handler: async (_input, context) => {
                observedSignal = context.signal;
                entered();
                await providerReply;
                await context.ui.openSurface('review-status');
                return { opened: true };
            },
        });
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                readCurrentSessionId: () => sessionId,
                resolveCurrentUiCommand: () => null,
                subscribe: (listener) => {
                    listeners.add(listener);
                    return () => { listeners.delete(listener); };
                },
            },
            readProjection: () => fixture.projection,
            readNavigationBinding: () => ({ targetKind: 'app', openSurface: navigation, registerOwner: () => () => {} }),
        });
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const pending = requireActionInvoker(port)({ action: CLIENT_ACTION_ID });
            await handlerEntered;
            sessionId = 'host-session-b';
            for (const listener of listeners) listener();
            sessionId = 'host-session-a';
            for (const listener of listeners) listener();
            expect(observedSignal?.aborted).toBe(true);
            resume();
            await expect(pending).resolves.toEqual({
                ok: false, code: 'plugin_action_generation_retired', errorCode: 'plugin_action_generation_retired',
                message: 'plugin_action_generation_retired', retryable: false,
            });
            expect(navigation).not.toHaveBeenCalled();
            expect(listeners.size).toBe(0);
        } finally {
            resume();
            await fixture.composition.unload();
        }
    });

    it('does not enter a client handler when its exact current command retirement is already signaled', async () => {
        const handler = vi.fn(async () => ({ shouldNotRun: true }));
        const fixture = createCurrentUiClientActionFixture({ handler });
        const retirement = new AbortController();
        const attempt = new AbortController();
        const current: CurrentUiContextResolvedCommand = {
            id: COMMAND_ID,
            command: {
                kind: 'executeAction',
                action: CLIENT_ACTION_ID,
            },
            retirementSignal: retirement.signal,
        };
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: (id) => id === COMMAND_ID ? current : null,
                subscribe: () => () => {},
            },
            readProjection: () => fixture.projection,
            readNavigationBinding: () => null,
        });
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            retirement.abort(new Error('the exact current command retired before the client Action entered'));
            const restoreAbortSignalAny = withoutAbortSignalAny();
            try {
                await expect(requireCommandInvoker(port)({
                    commandId: COMMAND_ID,
                    signal: attempt.signal,
                })).resolves.toEqual({ ok: false, code: 'unavailable' });
            } finally {
                restoreAbortSignalAny();
            }
            expect(handler).not.toHaveBeenCalled();
        } finally {
            await fixture.composition.unload();
        }
    });

    // 9610fb2817a: a read is abort-wins; a started mutation keeps its handler's own result.
    it.each([
        { kind: 'read-only', readOnly: true as const },
        { kind: 'mutation', readOnly: undefined },
    ])('settles explicit caller withdrawal after a $kind client handler begins by the Action contract', async ({ kind, readOnly }) => {
        let handlerEntered!: () => void;
        const handlerEnteredPromise = new Promise<void>((resolve) => { handlerEntered = resolve; });
        let finishHandler!: (result: { kept: true }) => void;
        const handler = vi.fn(() => {
            handlerEntered();
            return new Promise<{ kept: true }>((resolve) => { finishHandler = resolve; });
        });
        const fixture = createCurrentUiClientActionFixture({ handler, readOnly });
        const retirement = new AbortController();
        const attempt = new AbortController();
        const current: CurrentUiContextResolvedCommand = {
            id: COMMAND_ID,
            command: {
                kind: 'executeAction',
                action: CLIENT_ACTION_ID,
            },
            retirementSignal: retirement.signal,
        };
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: (id) => id === COMMAND_ID ? current : null,
                subscribe: () => () => {},
            },
            readProjection: () => fixture.projection,
            readNavigationBinding: () => null,
        });
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const restoreAbortSignalAny = withoutAbortSignalAny();
            try {
                const pending = requireCommandInvoker(port)({
                    commandId: COMMAND_ID,
                    signal: attempt.signal,
                });
                await handlerEnteredPromise;
                attempt.abort(new Error('the caller withdrew after its client Action entered'));
                if (kind === 'mutation') finishHandler({ kept: true });
                await expect(pending).resolves.toEqual(kind === 'mutation'
                    ? { ok: true, result: { kept: true } }
                    : { ok: false, code: 'unavailable', errorCode: 'plugin_action_aborted', message: 'Plugin action invocation was aborted' });
            } finally {
                restoreAbortSignalAny();
            }
            expect(handler).toHaveBeenCalledTimes(1);
        } finally {
            await fixture.composition.unload();
        }
    });

    it('retains the client result when settling ephemeral input closes its publishing modal', async () => {
        const retirement = new AbortController();
        const attempt = new AbortController();
        const selectionAttempt = new AbortController();
        let modalOpen = true;
        let selectedInput: unknown;
        const requestSurface = {
            pluginId: CLIENT_ACTION_ID.pluginId, contributionId: 'comparison-picker',
            surfaceId: 'comparison-picker-modal', placement: 'ephemeralSurface' as const,
            platform: 'ios' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [],
        };
        const host = createPluginSurfaceHostApi({
            surfaceContext: requestSurface,
            isCurrent: () => modalOpen,
            handlers: { settleEphemeralInput: request => {
                selectedInput = request.payload;
                modalOpen = false;
                retirement.abort();
                // Closing the modal also runs the mounted selection's cleanup.
                selectionAttempt.abort();
                return null;
            } },
        });
        const carrier = createCanonicalPluginReactNativeHostApiAdapter({
            surface: {
                mount: { kind: 'destination', destination: { pluginId: CLIENT_ACTION_ID.pluginId, localId: 'comparison-picker' }, container: 'modal' },
                target: { kind: 'app' }, platform: 'ios', locale: 'en', direction: 'ltr',
                colorScheme: 'light', contrast: 'normal', textScale: 1, reducedMotion: false,
                screenReaderEnabled: false, safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 }, translations: {},
                targetedContributions: { target: { pluginId: CLIENT_ACTION_ID.pluginId, immutableGenerationId: 'generation' }, points: [] },
            },
            requestSurface,
            handleRequest: host.handleRequest,
            installedMethods: host.admissionMethods,
            isCurrent: () => modalOpen,
        });
        const handler = vi.fn(async () => {
            await carrier.api.settleEphemeralInput({ kind: 'completed', input: { pullRequestNumber: 63 } }, { signal: attempt.signal });
            return { status: 'applied' };
        });
        const fixture = createCurrentUiClientActionFixture({ handler });
        const current: CurrentUiContextResolvedCommand = {
            id: COMMAND_ID,
            command: {
                kind: 'executeAction',
                action: CLIENT_ACTION_ID,
            },
            retirementSignal: retirement.signal,
        };
        const port = createCurrentUiContextVoiceToolPort({
            reader: {
                readCurrentUiContext: () => null,
                resolveCurrentUiCommand: (id) => modalOpen && id === COMMAND_ID ? current : null,
                subscribe: () => () => {},
            },
            readProjection: () => fixture.projection,
            readNavigationBinding: () => null,
        });
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const restoreAbortSignalAny = withoutAbortSignalAny();
            try {
                await expect(requireCommandInvoker(port)({
                    commandId: COMMAND_ID,
                    signal: attempt.signal,
                })).resolves.toEqual({ ok: true, result: { status: 'applied' } });
                expect(modalOpen).toBe(false);
                expect(selectedInput).toEqual({ kind: 'completed', input: { pullRequestNumber: 63 } });
            } finally {
                restoreAbortSignalAny();
            }
            expect(handler).toHaveBeenCalledTimes(1);
        } finally {
            carrier.dispose();
            host.dispose?.();
            await fixture.composition.unload();
        }
    });

    it.each([undefined, { mountId: 'bound', operation: { kind: 'refresh' } }])('uses caller JSON only for an opaque Action with no authored input (%j)', async authoredInput => {
        const callerInput = { mountId: 'picker', operation: { kind: 'search', query: 'PR 63' } };
        const fixture = createCurrentUiClientActionFixture({ handler: async input => ({ received: input }) });
        const current: CurrentUiContextResolvedCommand = {
            id: COMMAND_ID,
            command: { kind: 'executeAction', action: CLIENT_ACTION_ID, ...(authoredInput === undefined ? {} : { input: authoredInput }) },
            retirementSignal: new AbortController().signal,
        };
        const port = createCurrentUiContextVoiceToolPort({
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: id => id === COMMAND_ID ? current : null, subscribe: () => () => {} },
            readProjection: () => fixture.projection, readNavigationBinding: () => null,
        });
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            await expect(requireCommandInvoker(port)({ commandId: COMMAND_ID, input: callerInput })).resolves.toEqual({
                ok: true, result: { received: authoredInput ?? callerInput },
            });
        } finally { await fixture.composition.unload(); }
    });
});
