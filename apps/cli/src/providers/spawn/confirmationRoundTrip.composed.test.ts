import { createRuntimeProviderModelManagementServices } from '../modelManagement/runtimeServices';
import { createProviderProbeHttpClient } from '../probe/client';
import { createProviderRuntimeStateStore } from '../runtimeState';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse, ProviderConnectionIdSchema, formatSharedSavedSecretRefV1, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsRowMutationV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { createNativeInactiveGoalAdapter } from '@/agent/catalog/nativeInactiveSessionControlAdapters';
import { ApiClient } from '@/api/api';
import { prepareInactiveSessionControlLaunchScope } from '@/daemon/spawn/prepareInactiveSessionControlLaunchScope';
import { prepareDaemonProviderLaunch } from '@/daemon/spawn/prepareDaemonProviderLaunch';
import { requestInactiveSessionResume } from '@/session/services/requestInactiveSessionResume';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { createProviderLaunchResourceScope } from '../lifecycle/resourceScope';
import { withRealForegroundAdmissionFixture } from '@/daemon/agentRuntime/foregroundAdmission.testkit';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import * as persistence from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import { createCliAccountProviderActionExecuteV1 } from '../connections/accountActions';
import { resolveProviderConnectionForMachine } from '../registry/resolve';
import { readProviderSettingsForCli } from '../settings/read';
import { createRuntimeProviderSpawnAuthorizationAttempt, type ProviderSpawnMaterializationResult } from './authorize';
import { readPersistedProviderResumeState } from '../lifecycle/readPersistedResumeSelection';
import { applySessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { OPENCODE_CONFIG_CONTENT_ENV_KEY } from '../../../../../packages/plugins/opencode/src/agent/providerBinding/adapter';

afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

it.each([
  { agentId: 'pi', provider: 'vercel-ai-gateway', modelId: 'meta/llama-3.3-70b' },
  { agentId: 'codex', provider: 'vercel-ai-gateway', modelId: 'openai/gpt-4.1-mini' },
  { agentId: 'codex', provider: 'openrouter', modelId: 'liquid/lfm-3-1.7b:free' },
  { agentId: 'opencode', provider: 'openrouter', modelId: 'openai/gpt-4.1-mini' },
  { agentId: 'opencode', provider: 'vercel-ai-gateway', modelId: 'anthropic/claude-sonnet-5' },
] as const)(
  'launches a confirmed $provider model for $agentId from a cold requester Home', async ({ agentId, provider, modelId }) => {
    const vercelPublic = agentId === 'opencode' && provider === 'vercel-ai-gateway';
    const vercelPublicBase = 'https://ai-gateway.vercel.sh/v1';
    const alternateModelId = 'recursive/flint-v1.1:free';
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null };
    const secretContent = sealSavedSecretResourceStoredContentV1({ resourceId: 'confirmation-fixture', mode: 'plain', content: { v: 1, name: 'Test', kind: 'apiKey', value: 'test-only-secret' } });
    const readCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(null);
    let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
    let revision = 0;
    let boundaryError: unknown;
    const server = createServer(async (request, response) => {
      response.setHeader('Content-Type', 'application/json');
      try {
        if (request.url?.startsWith(PROJECT_ACCOUNT_ROWS_ROUTE_V1)) {
          let body = '';
          for await (const chunk of request) body += String(chunk);
          const reply = projectAccountRowsReadHttpResponse([], request.url, JSON.parse(body));
          response.statusCode = reply.status;
          response.end(JSON.stringify(reply.data));
        } else if (request.url === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']
          || request.url === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read']) {
          let body = '';
          for await (const chunk of request) body += String(chunk);
          response.end(JSON.stringify(readBundledPluginAvailabilityHttpFixture(request.url, JSON.parse(body))));
        } else if (request.url === '/v1/account/saved-secrets/resources') {
          response.end(JSON.stringify({ resources: [{ ref: formatSharedSavedSecretRefV1('confirmation-fixture'), source: 'shared_resource', relationship: 'owner', name: 'Test', kind: 'apiKey', ownerAccountId: 'owner', revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }] }));
        } else if (request.url?.startsWith('/v1/account/saved-secrets/resources/materials')) {
          response.end(JSON.stringify({ resources: [{ resourceId: 'confirmation-fixture', encryptionMode: 'plain', recipientEnvelope: null, entry: { ref: formatSharedSavedSecretRefV1('confirmation-fixture'), source: 'shared_resource', relationship: 'owner', name: 'Test', kind: 'apiKey', ownerAccountId: 'owner', revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }, storedContent: secretContent }] }));
        } else if (request.url === '/v1/features') {
          response.end(JSON.stringify({ features: { providers: { enabled: true }, teams: { enabled: true } }, capabilities: {} }));
        } else if (request.url === '/v1/account/encryption') {
          response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
        } else if (request.url === '/v1/account/encryption/currentness') {
          response.end(JSON.stringify({ mode: 'plain', version: 1, settingsVersion: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
        } else if (request.url === '/v1/account/profile') {
          // Optional External Session discovery is outside this catalog boundary.
          response.statusCode = 403;
          response.end(JSON.stringify({ error: 'forbidden' }));
        } else if (request.url === '/v2/account/settings') {
          response.end(JSON.stringify({ version: 1, content: { t: 'plain', v: {} } }));
        } else if (request.url === '/v2/account/settings/history') {
          response.end(JSON.stringify({ snapshots: [] }));
        } else if (request.url === '/v1/account/entity-rows/provider-connections' && request.method === 'GET') {
          response.end(JSON.stringify({ status: 'present', revision, content: { t: 'plain', v: catalog } }));
        } else if (request.url === '/v1/account/entity-rows/provider-connections' && request.method === 'POST') {
          let body = '';
          for await (const chunk of request) body += String(chunk);
          const mutation = ProviderConnectionsRowMutationV1Schema.parse(JSON.parse(body));
          expect(mutation.expectedRevision).toBe(revision);
          if (mutation.content?.t !== 'plain') throw new Error('Expected Plain fixture catalog');
          catalog = mutation.content.v;
          revision++;
          response.end(JSON.stringify({ status: 'updated', revision, cursor: revision }));
        } else {
          const history = emptyAccountSettingsHistoryCaptureResponse(request.url ?? '');
          if (!history) throw new Error(`Unexpected catalog boundary: ${request.method} ${request.url}`);
          response.statusCode = history.status;
          response.end(JSON.stringify(history.data));
        }
      } catch (error) {
        boundaryError = error;
        response.statusCode = 500;
        response.end(JSON.stringify({ error: 'invalid-fixture-request' }));
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback catalog boundary');
    const base = `http://127.0.0.1:${address.port}`;
    try {
      await withRealForegroundAdmissionFixture({ runtimeOptions: { pluginIds: ['happier.agent.' + agentId, 'happier.provider.' + provider] } }, async foreground => {
        const runtime = foreground.runtime;
        let attempt: Awaited<ReturnType<typeof createRuntimeProviderSpawnAuthorizationAttempt>> | undefined;
        try {
          await runWithServerHttpBaseUrl(base, async () => {
            // These credentials belong only to the loopback Account catalog, after runtime fixture admission.
            readCredentials.mockResolvedValue(credentials);
            const scopeKey = resolveAccountSettingsScopeKey(credentials);
            setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
              settingsVersion: 1, loadedAtMs: 1, scopeKey, settingsSecretsReadKeys: [],
              providerConnectionsCatalog: { status: 'ready', revision, catalog }, savedSecretCatalogState: 'ready', savedSecretResources: [{ resourceId: 'confirmation-fixture', ownerAccountId: 'owner', displayName: 'Test', kind: 'apiKey', encryptionMode: 'plain', revision: 1, materialStatus: 'ready', storedContent: secretContent }] });
            const execute = createCliAccountProviderActionExecuteV1({ credentials, serverHttpBaseUrl: base });
            const connectionId = ProviderConnectionIdSchema.parse('pc_round_trip_confirmation');
            const agentTargetKey = `agent:happier.agent.${agentId}/${agentId}`;
            const model = { id: modelId, name: modelId };
            catalog = { ...catalog, connections: [{ v: 1, id: connectionId,
              source: { kind: 'contribution', contributionKey: `happier.provider.${provider}/${provider}` },
              ...(vercelPublic ? { endpointOverrides: [{ endpointTemplateId: 'vercel-responses', baseUrl: vercelPublicBase }] } : {}),
              role: 'named', displayName: provider, displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
              secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: formatSharedSavedSecretRefV1('confirmation-fixture') } } } };
            revision++;
            const initial = getActiveAccountSettingsSnapshot()!;
            setActiveAccountSettingsSnapshot({ ...initial, settingsVersion: initial.settingsVersion + revision, providerConnectionsCatalog: { status: 'ready', revision, catalog } });
            const snapshot = getActiveAccountSettingsSnapshot();
            if (!snapshot) throw new Error('Expected authored catalog snapshot');
            const providerSettings = readProviderSettingsForCli(snapshot).settings;
            const registry = runtime.registry.contributes;
            const resolved = resolveProviderConnectionForMachine({ connectionId, machineId: 'machine-a', providerSettings,
              registry, dnsEvidenceByEndpointUrl: new Map(['https://ai-gateway.vercel.sh/claude-code', 'https://ai-gateway.vercel.sh/codex/v1', 'https://ai-gateway.vercel.sh/coding-agent/v1', 'https://openrouter.ai/api/v1', 'https://openrouter.ai/api', vercelPublicBase].map(url => [url, ['1.1.1.1']])) });
            if (resolved.status !== 'resolved') throw new Error(`Authored Provider connection: ${resolved.status}`);
            revision++;
            catalog = { ...catalog, accountGrants: [{ v: 1, connectionId, connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1 }] };
            setActiveAccountSettingsSnapshot({ ...initial, settingsVersion: initial.settingsVersion + revision, providerConnectionsCatalog: { status: 'ready', revision, catalog } });
            await runtime.registry.acquireAgentCatalogEntry(agentId);
            const adapter = readLeasedAgentProviderBindingAdapter({ lease: runtime.lease, agentId });
            if (!adapter) throw new Error(`Expected actual ${agentId} Provider binding`);
            const runtimeStore = createProviderRuntimeStateStore({ happyHomeDir: join(runtime.happyHomeDir, 'source'), machineId: 'machine-a' });
            const services = createRuntimeProviderModelManagementServices({ machineId: 'machine-a', runtimeStore,
              acquireRuntimeLease: async () => runtime.lease, featureGate: { isEnabled: () => true },
              getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot, resolveAddresses: async () => ['1.1.1.1'],
              client: createProviderProbeHttpClient({ resolveAddresses: async () => ['1.1.1.1'], transport: async ({ url }) => {
                const data = provider === 'openrouter'
                  ? [modelId, alternateModelId].map(id => ({ id, name: id, supported_parameters: ['tools'] }))
                  : [{ ...model, type: 'language', tags: ['tool-use'] }];
                const payload = new URL(url).pathname === '/api/v1/presets' ? { data: [], total_count: 0 } : { data };
                return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(payload)) };
              } }), modelSettingsMutation: async () => { throw new Error('Use Account mutation'); } });
            const projection = await services.projectModels({ machineId: 'machine-a', agentTargetKey, sourceConnectionId: connectionId, mode: 'management' });
            if (boundaryError) throw boundaryError;
            if (projection.status !== 'success') throw new Error(JSON.stringify(projection));
            const row = projection.groups.flatMap(group => group.rows).find(row => row.descriptor.id === modelId);
            if (!row) throw new Error(JSON.stringify({ failures: projection.refreshFailures, hidden: projection.hiddenSources, groups: projection.groups.map(group => ({ authorization: group.authorization, rows: group.rows.map(row => row.descriptor.id) })), runtime: (await runtimeStore.read()).catalogs.map(c => c.state) }));
            const compatibility = row.compatibility;
            expect(compatibility.result.status).toBe('experimental');
            if (compatibility.result.status !== 'experimental') throw new Error('Expected confirmation requirement');
            const launchStore = createProviderRuntimeStateStore({ happyHomeDir: join(runtime.happyHomeDir, 'requester'), machineId: 'machine-a' });
            const cancellation = new AbortController();
            const initialSelection = { v: 1 as const, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: connectionId, modelId: model.id } };
            const admit = (sessionId: string, selection: import('@happier-dev/protocol/providers/selection/v2').SessionModelSelection = initialSelection) => createRuntimeProviderSpawnAuthorizationAttempt({
              signal: cancellation.signal,
              selection,
              machineId: 'machine-a', agentTargetKey, agentId, lease: runtime.lease, runtimeStateStore: launchStore,
              readModelProjection: (request, signal) => services.projectModels(request, signal),
              getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot,
              resolveAddresses: async () => ['1.1.1.1'], materializationBaseDir: runtime.happyHomeDir, sessionId,
            });
            await expect(admit('unconfirmed-session')).resolves.toMatchObject({ ok: false,
              error: { code: 'provider_compatibility_unverified' } });
            const confirmation = await execute(parseProviderActionRequestV1('providers.models.experimental.confirm', {
              action: 'confirmExperimental', connectionId, expectedConnectionRevision: resolved.record.connection.revision,
              agentTargetKey, modelId: compatibility.result.confirmationScope.kind === 'connection' ? null : compatibility.result.confirmationScope.modelId,
              compatibilityFingerprint: compatibility.compatibilityFingerprint,
            }), { surface: 'cli' });
            if (!confirmation.ok) throw new Error(JSON.stringify({ confirmation, boundaryError: boundaryError instanceof Error ? boundaryError.message : boundaryError }));
            expect(confirmation).toMatchObject({ ok: true });
            const confirmedProjection = await services.projectModels({ machineId: 'machine-a', agentTargetKey, sourceConnectionId: connectionId, mode: 'management' });
            expect(confirmedProjection.status).toBe('success');
            if (confirmedProjection.status !== 'success') throw new Error('Expected confirmed Provider projection');
            expect(confirmedProjection.groups.flatMap(group => group.rows).find(candidate => candidate.descriptor.id === modelId)?.compatibility.confirmed).toBe(true);
            attempt = await admit('confirmed-session');
            if (!attempt.ok) throw new Error(JSON.stringify(attempt.error));
            expect(attempt).toMatchObject({ ok: true });
            if (!attempt.ok || !('materializeAfterHooks' in attempt.attempt)) throw new Error('Expected external Provider binding');
            const materialized = await attempt.attempt.materializeAfterHooks();
            expect(materialized.ok ? null : materialized.error).toBeNull();
            expect(materialized).toMatchObject({ ok: true, sessionBindingMetadata: { connectionId, model: { id: model.id } } });
            if (agentId === 'codex' && provider === 'openrouter') {
              if (!materialized.ok) throw new Error('Expected first Provider materialization');
              const alternate = projection.groups.flatMap(group => group.rows).find(candidate => candidate.descriptor.id === alternateModelId);
              expect(compatibility.result.confirmationScope.kind).toBe('connection');
              expect(alternate?.compatibility.result).toMatchObject({ status: 'experimental', confirmationScope: { kind: 'connection' } });
              if (!alternate) throw new Error('Expected alternate OpenRouter model');
              expect(alternate.compatibility.compatibilityFingerprint).not.toBe(compatibility.compatibilityFingerprint);

              const executable = await writeExecutableShim({
                dir: foreground.directory, fileName: process.platform === 'win32' ? 'resume-codex.cmd' : 'resume-codex',
                contents: process.platform === 'win32' ? '@echo off\r\necho 1.0.0\r\n' : '#!/bin/sh\necho 1.0.0\n',
              });
              const sessionId = 'confirmed-session';
              const backendTarget = { kind: 'backend', backendId: agentId, sourceKind: 'built_in' } as const;
              const metadata = {
                machineId: 'machine-a', path: foreground.directory, codexSessionId: 'native-confirmed-session',
                runtimeDescriptorV1: { v: 1, agentId, agent: {} },
                modelSelectionIntentV1: { v: 1, updatedAt: 1, selection: row.ref },
                providerBindingV1: materialized.sessionBindingMetadata,
                sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 2 },
              };
              const processEnv = { [resolveAgentCliOverrideEnvKey(agentId)]: executable };
              const rawSession = createSessionRecordFixture({ id: sessionId });
              const resume = (localId: string) => requestInactiveSessionResume({
                sessionId, credentials, metadata, localId, executionAuthority: 'present_user',
                rawSession,
                spawnSession: async options => {
                  const launchResourceScope = createProviderLaunchResourceScope();
                  try {
                    const launch = await prepareDaemonProviderLaunch({
                      options, modelSelection: options.modelSelection, effectiveBackendTarget: backendTarget,
                      catalogAgentId: agentId, profileEnvironmentVariables: {}, daemonSpawnHooks: null,
                      persistedProviderBinding: readPersistedProviderResumeState(metadata).binding,
                      normalizedExistingSessionId: options.existingSessionId ?? '',
                      pluginRuntimeLease: { currentRegistry: runtime.registry, acquire: async () => runtime.lease, release: async () => {} },
                      launchResourceScope, resolveProvidersFeatureEnabled: () => true,
                      providerRuntimeHomeDir: foreground.home,
                      processEnv,
                      signal: cancellation.signal, readModelProjection: (request, signal) => services.projectModels(request, signal),
                    });
                    if (!launch.ok) return launch.result;
                    expect(launch.attempt?.authorization.sessionBindingMetadata.model.id).toBe(modelId);
                    expect(launch.providerSessionId).toBe(sessionId);
                    return { type: 'success', sessionId };
                  } finally {
                    await launchResourceScope.release();
                  }
                },
              });
              await expect(resume('reopen-before-alternate-confirmation')).resolves.toEqual({ ok: true });
              expect(await execute(parseProviderActionRequestV1('providers.models.experimental.confirm', {
                action: 'confirmExperimental', connectionId, expectedConnectionRevision: resolved.record.connection.revision,
                agentTargetKey, modelId: null, compatibilityFingerprint: alternate.compatibility.compatibilityFingerprint,
              }), { surface: 'cli' })).toMatchObject({ ok: true });
              await expect(resume('reopen-after-alternate-confirmation')).resolves.toEqual({ ok: true });
              const refreshedProjection = await services.projectModels({
                machineId: 'machine-a', agentTargetKey, sourceConnectionId: connectionId, mode: 'management',
              });
              if (refreshedProjection.status !== 'success') throw new Error('Expected both confirmed OpenRouter models');
              const confirmedModels = refreshedProjection.groups.flatMap(group => group.rows)
                .filter(candidate => candidate.compatibility.confirmed)
                .map(candidate => candidate.descriptor.id);
              expect(confirmedModels).toEqual(expect.arrayContaining([modelId, alternateModelId]));

              expect(await execute(parseProviderActionRequestV1('providers.connections.endpoint.set', {
                action: 'setEndpointOverride', connectionId, expectedRevision: 1, scope: 'account',
                endpointTemplateId: 'openrouter-openai-responses', publicHeaders: { 'x-openrouter-cache': 'false' },
              }), { surface: 'cli' })).toMatchObject({ ok: true });
              expect(catalog.connections.find(connection => connection.id === connectionId)?.revision).toBe(2);
              // Admit the edited endpoint so retained binding continuity owns the refusal.
              expect(await execute(parseProviderActionRequestV1('providers.connections.enabled.set', {
                action: 'setEnabled', scope: 'account', connectionId, enabled: true,
              }), { surface: 'cli' })).toMatchObject({ ok: true });
              await services.projectModels({ machineId: 'machine-a', agentTargetKey, sourceConnectionId: connectionId, mode: 'management' });
              await expect(resume('edited-connection-reopen')).resolves.toMatchObject({
                ok: false, code: 'provider_binding_changed',
              });
              const api = await ApiClient.create(credentials);
              const admission: Parameters<typeof prepareInactiveSessionControlLaunchScope>[1] = {
                credentials, api, processEnv, activeServerDir: foreground.home,
                connectedServicesMaterializationBaseDir: join(foreground.home, 'connected-services'),
                connectedServiceRefreshCoordinator: null, providerRuntimeHomeDir: foreground.home,
                resolveProvidersFeatureEnabled: () => true, readAccountSettingsSnapshot: getActiveAccountSettingsSnapshot,
                readModelProjection: (request, signal) => services.projectModels(request, signal),
                async assertCurrent() {},
              };
              const controlParams = { sessionId, rawSession, metadata, cwd: foreground.directory, credentials,
                token: credentials.token, sessionMachineId: 'machine-a', currentMachineId: 'machine-a',
                mode: 'plain' as const, ctx: null, signal: cancellation.signal };
              const openControl = (retainedMetadata: Record<string, unknown>) => prepareInactiveSessionControlLaunchScope({
                agentId, runtimeRegistryLease: runtime.lease, signal: cancellation.signal,
                adapterParams: { ...controlParams, metadata: retainedMetadata },
              }, admission);
              const bindingRefusal = { code: 'provider_binding_changed',
                details: { providerError: { code: 'provider_binding_changed', connectionId, retryable: false } } };
              await expect.soft(openControl(metadata)).rejects.toMatchObject(bindingRefusal);
              await expect(openControl({ ...metadata, modelSelectionIntentV1: undefined })).rejects.toMatchObject(bindingRefusal);
              const goal = createNativeInactiveGoalAdapter({ agentId, native: { get: true, set: false, clear: false },
                dependencies: {
                  // The fixture owns the enclosing registry lease.
                  acquireRuntimeRegistryLease: async () => ({ ...runtime.lease, async release() {} }),
                  resolveLaunchScope: input => prepareInactiveSessionControlLaunchScope(input, admission),
                },
              });
              await expect(goal.getGoal!(controlParams)).resolves.toMatchObject({
                ok: false, errorCode: bindingRefusal.code, details: bindingRefusal.details, retryable: false,
              });
              expect(boundaryError).toBeUndefined();
              return;
            }
            const foregroundAdmission = await foreground.prepare({
              machineId: 'machine-a', agentId, sessionId: 'foreground-confirmed-session',
              backendTarget: { kind: 'backend', backendId: agentId, sourceKind: 'built_in' },
              selection: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: connectionId, modelId: model.id } },
            }, { signal: cancellation.signal, readModelProjection: (request, signal) => services.projectModels(request, signal) });
            if (boundaryError) throw boundaryError;
            expect(foregroundAdmission, JSON.stringify(foregroundAdmission)).toMatchObject({ ok: true });
            if (foregroundAdmission.ok) await foregroundAdmission.prepared.cleanup();
            if (agentId === 'opencode') {
              if (!materialized.ok) throw new Error('Expected baseline OpenCode materialization');
              expect(materialized.sessionBindingMetadata.protocol).toBe('openai-responses');
              attempt.attempt.cleanupOnFailure();
              attempt = undefined;
              const providers = vercelPublic ? ['bedrock', 'anthropic'] : ['openai', 'azure'];
              const fallback = vercelPublic ? 'anthropic/claude-opus-5' : 'openai/gpt-4.1';
              const update = await execute(parseProviderActionRequestV1('providers.connections.update', {
                action: 'update', connectionId, expectedRevision: materialized.sessionBindingMetadata.connectionRevision,
                modelSettings: {
                  [model.id]: { requestRouting: {
                    providerOrder: providers, providerOnly: providers, fallbackModelIds: [fallback],
                    ...(provider === 'openrouter' ? { providerIgnore: ['example-provider'], allowProviderFallbacks: false } : {}),
                  } },
                  [fallback]: { requestRouting: { providerOrder: ['different-provider'] } },
                },
              }), { surface: 'cli' });
              expect(update).toMatchObject({ ok: true });
              const assertNativeRouting = (result: ProviderSpawnMaterializationResult) => {
                if (!result.ok) throw new Error(JSON.stringify(result.error));
                const config = result.materialization.providerEnvironmentOverlay.find(
                  ({ name }) => name === OPENCODE_CONFIG_CONTENT_ENV_KEY,
                )?.value;
                if (typeof config !== 'string') throw new Error('Expected OpenCode config');
                expect(JSON.parse(config)).toMatchObject({
                  model: `${result.sessionBindingMetadata.adapterBindingKey}/${model.id}`,
                  provider: { [result.sessionBindingMetadata.adapterBindingKey!]: {
                    npm: '@ai-sdk/openai',
                    ...(vercelPublic ? { options: { baseURL: vercelPublicBase } } : {}),
                    models: { [model.id]: { options: { extraBody: vercelPublic ? {
                      providerOptions: { gateway: { order: providers, only: providers, models: [fallback] } },
                    } : {
                      provider: { order: providers, only: providers, ignore: ['example-provider'], allow_fallbacks: false },
                      models: [fallback],
                    } } } },
                  } },
                });
              };
              attempt = await admit('confirmed-session');
              if (!attempt.ok || !('materializeAfterHooks' in attempt.attempt)) throw new Error(JSON.stringify(attempt));
              const first = await attempt.attempt.materializeAfterHooks();
              assertNativeRouting(first);
              if (!first.ok) throw new Error(JSON.stringify(first.error));
              const reopen = readPersistedProviderResumeState(JSON.parse(JSON.stringify(applySessionProviderBindingMetadataV1({
                modelSelectionIntentV2: { v: 2, updatedAt: 1, ref: {
                  source: 'account_provider_connection', agentTargetKey, providerConnectionId: connectionId, modelId: model.id,
                } },
              }, first.sessionBindingMetadata))));
              if (!reopen.selection) throw new Error('Expected persisted model selection');
              expect(reopen.binding?.modelSettings?.requestRouting).toMatchObject({
                providerOrder: expect.any(Array), fallbackModelIds: expect.any(Array),
              });
              expect(reopen.binding?.modelSettings?.requestRouting).toEqual(first.sessionBindingMetadata.modelSettings?.requestRouting);
              expect(reopen.binding?.runtimeBindingBasis?.endpoint).toEqual(materialized.sessionBindingMetadata.runtimeBindingBasis?.endpoint);
              attempt.attempt.cleanupOnFailure();
              attempt = await admit('confirmed-session', reopen.selection);
              if (!attempt.ok || !('materializeAfterHooks' in attempt.attempt)) throw new Error(JSON.stringify(attempt));
              assertNativeRouting(await attempt.attempt.materializeAfterHooks());
            }
            if (agentId === 'codex' && provider === 'vercel-ai-gateway') {
              if (!materialized.ok) throw new Error('Expected baseline Codex materialization');
              const update = await execute(parseProviderActionRequestV1('providers.connections.update', {
                action: 'update', connectionId, expectedRevision: materialized.sessionBindingMetadata.connectionRevision,
                modelSettings: { [model.id]: { requestRouting: {} } },
              }), { surface: 'cli' });
              expect(update).toMatchObject({ ok: true });
              const saved = readPersistedProviderResumeState(JSON.parse(JSON.stringify(applySessionProviderBindingMetadataV1({
                modelSelectionIntentV2: { v: 2, updatedAt: 1, ref: {
                  source: 'account_provider_connection', agentTargetKey, providerConnectionId: connectionId, modelId: model.id,
                } },
              }, materialized.sessionBindingMetadata))));
              if (!saved.selection) throw new Error('Expected persisted model selection');
              attempt.attempt.cleanupOnFailure();
              attempt = await admit('confirmed-session', saved.selection);
              if (!attempt.ok || !('materializeAfterHooks' in attempt.attempt)) throw new Error(JSON.stringify(attempt));
              expect(await attempt.attempt.materializeAfterHooks()).toMatchObject({
                ok: true, sessionBindingMetadata: { connectionId, model: { id: model.id } },
              });
            }
            // A subsequent admission observes the changed Account grant.
            expect(await execute(parseProviderActionRequestV1('providers.connections.enabled.set', {
              action: 'setEnabled', scope: 'account', connectionId, enabled: false,
            }), { surface: 'cli' })).toMatchObject({ ok: true });
            await expect(admit('disabled-session')).resolves.toMatchObject({ ok: false,
              error: { code: 'provider_connection_disabled', connectionId, retryable: false } });
            expect(boundaryError).toBeUndefined();
          });
        } finally {
          if (attempt?.ok) attempt.attempt.cleanupOnFailure();
        }
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  },
);
