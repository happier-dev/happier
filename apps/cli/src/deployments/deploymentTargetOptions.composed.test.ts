import { decodeBase64 } from '@happier-dev/protocol';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { installationRecipientFixture, machineRowKeysFixture, installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse, createActionExecutor, FeaturesResponseSchema, QualifiedConnectedAccountConfigurationSnapshotV4Schema, QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { PUBLIC_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/actionSpecs';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { projectInputOptionsDependencies } from '@happier-dev/protocol/inputs';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { registerAccountHomeHttp, registerMachineActionHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { createAuthoredAdmittedPluginRuntimeFixture, requireDaemonEntrypoint } from '@/plugins/testkit/admittedRuntime';
import { createCommittedContributedActionSchemaReader, createRegistryInputTypeDeps, listRuntimeContributedActionDefinitions }
    from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createPurposeTargetResolver } from '@/daemon/connectedServices/purposeBindings/resolveTarget';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import * as vercel from '../../../../packages/plugins/deploy-vercel/src/index';
import * as cloudflare from '../../../../packages/plugins/deploy-cloudflare/src/index';
import * as railway from '../../../../packages/plugins/deploy-railway/src/index';
import { PLUGIN_MANIFEST as railwayAccountManifest } from '../../../../packages/plugins/machine-railway/src/manifest';
import { PLUGIN_MANIFEST as accountManifest } from '../../../../packages/plugins/machine-vercel/src/manifest';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// Genuine HTTP boundary: Node's plugin adapter uses Undici's Fetch entry point.
// Keep its real Agent/TLS exports and route both Fetch APIs to the fixture handler.
vi.mock('undici', async importOriginal => ({
    ...await importOriginal<typeof import('undici')>(),
    fetch: (...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args),
}));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); });

it.each(['vercel', 'cloudflare', 'cloudflare-denied', 'railway'] as const)('resolves the initial UI %s platform draft through the authored Account Resource after runtime activation', async platform => {
    const railwayTarget = platform === 'railway';
    const selectedPlugin = railwayTarget ? railway : platform === 'vercel' ? vercel : cloudflare;
    const selectedAccountManifest = railwayTarget ? railwayAccountManifest : platform === 'vercel' ? accountManifest : cloudflare.manifest;
    const packageName = railwayTarget ? 'deploy-railway' : platform === 'vercel' ? 'deploy-vercel' : 'deploy-cloudflare';
    const accountId = 'options-owner', serverId = 'srv_ui_options_home', origin = 'https://options-home.test';
    const app = fastify();
    const features = registerAccountHomeHttp(app, { accountId, serverId });
    await registerAuthoredAccountActionRelease(app, accountId, { primary: { manifest: selectedPlugin.manifest,
        projectRoot: resolve(import.meta.dirname, '../../../../packages/plugins', packageName),
        entryPath: resolve(import.meta.dirname, '../../../../packages/plugins', packageName, 'src/accountRuntime.ts'), manifestExport: null } });
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
    const descriptor = selectedAccountManifest.contributes.connectedAccountDescriptors![0]!;
    const service = { pluginId: selectedAccountManifest.id, localId: descriptor.id };
    const account = { service, accountId: 'selected-account' };
    const revision = 'csr_abcdefghijklmnopqrstuv';
    const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref: account, status: 'connected',
        authenticationModeId: descriptor.authentication.defaultModeId, revisionSemantics: 'revisioned', credentialRevision: revision,
        configurationReady: true, configurationRevision: null, kind: 'token', expiresAt: null, displayName: 'Selected Vercel', scopes: [] });
    let acquisitions = 0;
    const unexpected = async (): Promise<never> => { throw new Error('Options never select or persist credentials'); };
    const custody = createConnectedAccountPurposeBindingOwner({ credentialOwnerAccountId: accountId,
        store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
        selectTarget: unexpected, resolveTarget: createPurposeTargetResolver({ available: true,
            resolveService: async () => ({ service, authentication: descriptor.authentication }), listAccounts: async () => [profile] }),
        resolveCredentialRevision: async () => revision, materializeAccount: async ({ credentialRevisionBasis, observeMaterializationPublicValues, request }) => {
            acquisitions++; credentialRevisionBasis?.captureCredentialRevision(revision);
            if (request.kind === 'environment') {
                if (railwayTarget) return { kind: 'environment', env: {} };
                observeMaterializationPublicValues?.(['team-selected']);
                return { kind: 'environment', env: { VERCEL_TEAM_ID: 'team-selected' } };
            }
            return { kind: 'httpHeaders', headers: { authorization: 'Bearer options-fixture-secret' } };
        }, projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected });
    const requests: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const parsed = new URL(String(url));
        if (parsed.origin === origin) return Response.json(features);
        expect(parsed.origin).toBe(railwayTarget ? 'https://backboard.railway.com' : platform === 'vercel' ? 'https://api.vercel.com' : 'https://api.cloudflare.com');
        expect(new Headers(init?.headers).get('authorization') === 'Bearer options-fixture-secret').toBe(true);
        requests.push(`${parsed.pathname}${parsed.search}`);
        if (railwayTarget && parsed.pathname === '/graphql/v2') {
            const { query, variables } = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
            const pageInfo = { endCursor: null, hasNextPage: false };
            if (query.includes('externalWorkspaces')) return Response.json({ data: {
                me: { workspaces: [{ id: 'workspace-selected', name: 'Selected Workspace' }] }, externalWorkspaces: [],
            } });
            if (query.includes('serviceInstances')) {
                expect(variables).toMatchObject({ projectId: 'project-selected', environmentId: 'environment-selected' });
                return Response.json({ data: { environment: { id: 'environment-selected', projectId: 'project-selected',
                    serviceInstances: { pageInfo, edges: [{ node: { serviceId: 'service-selected', serviceName: 'Backend', deletedAt: null } }] } } } });
            }
            if (query.includes('environments')) {
                expect(variables).toMatchObject({ projectId: 'project-selected' });
                return Response.json({ data: { project: { environments: { pageInfo,
                    edges: [{ node: { id: 'environment-selected', name: 'Production' } }] } } } });
            }
            if (query.includes('projects')) {
                expect(variables).toMatchObject({ workspaceId: 'workspace-selected' });
                return Response.json({ data: { projects: { pageInfo,
                    edges: [{ node: { id: 'project-selected', name: 'Selected project' } }] } } });
            }
        }
        if (parsed.pathname === '/client/v4/accounts') return Response.json(platform === 'cloudflare-denied'
            ? { success: false, errors: [{ code: 10000, message: 'provider-private-detail' }], result: null }
            : { success: true, result: [{ id: 'account-selected', name: 'Selected Account' }] },
            { status: platform === 'cloudflare-denied' ? 403 : 200 });
        if (parsed.pathname === '/v2/user') return Response.json({ user: { id: 'user-selected', username: 'Selected user' } });
        if (parsed.pathname === '/v2/teams') return Response.json({ teams: [{ id: 'team-selected', name: 'Selected team' }], pagination: { next: null } });
        if (platform === 'vercel' && parsed.pathname === '/v10/projects') {
            return Response.json({ error: { message: 'provider-private-detail' } }, { status: 403 });
        }
        throw new Error('Unexpected provider endpoint');
    });
    await app.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin });
    const lifetime = new AbortController();
    const mounted = await createAuthoredAdmittedPluginRuntimeFixture({
        runtimeOptions: { connectedAccounts: custody, actionFormConnectedAccounts: custody,
            accountExecution: { credentials, serverUrl: origin, serverId, serverIdentityId: serverId,
                machineId: 'machine-options', isCurrent: async () => true }, resolveCurrentMachineId: () => 'machine-options' },
        plugins: (selectedAccountManifest.id === selectedPlugin.manifest.id ? [selectedPlugin.manifest]
            : [selectedPlugin.manifest, selectedAccountManifest]).map(manifest => ({ manifest,
            files: { [requireDaemonEntrypoint(manifest)]: 'export function activate() {}' },
            ...(manifest.id === selectedPlugin.manifest.id ? { instantiateCommittedModule: () => ({ activate: selectedPlugin.activate }) } : {}) })),
        resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
    });
    try {
        const list = (selection?: Parameters<typeof listRuntimeContributedActionDefinitions>[1]) => listRuntimeContributedActionDefinitions(mounted.registry, selection);
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createRegistryInputTypeDeps(mounted.registry),
            listContributedActionDefinitions: list, readContributedActionSchemas: createCommittedContributedActionSchemaReader(list) });
        const localId = 'targets-inspect-v1';
        const actionId = `${selectedPlugin.manifest.id}/actions/${localId}`;
        const purpose = selectedPlugin.manifest.contributes.actions?.find(action => action.id === localId)
            ?.connectedAccountPurposeBindings?.find(binding => binding.path === 'credentialRef')?.purpose;
        if (!purpose) throw new Error('Expected the Inspect Action to declare its Connected Account purpose');
        const credentialPrincipal = { kind: 'account', accountId,
            purpose: { consumer: { pluginId: selectedPlugin.manifest.id, localId }, purpose },
            target: { kind: 'account', account } };
        const repository = { kind: 'github', deployment: 'https://github.com', repository: 'example/project' };
        const draftInput = projectInputOptionsDependencies({ v: 1, serverId, environmentId: 'environment-options', expectedRevision: 1,
            credentialRef: account, credentialPrincipal, repository, machineId: 'machine-options' }, undefined, actionId);
        const context = { surface: 'ui' as const, serverId, serverIdentityId: serverId, runtimeAccountId: accountId, signal: lifetime.signal };
        const request = { actionId, fieldPath: platform === 'vercel' || railwayTarget ? 'providerAccountId' : 'providerIdentity.providerAccountId', draftInput };
        const result = await executor.execute('action.options.resolve', request, context);
        if (railwayTarget) {
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true,
                result: { options: [{ value: 'project-selected', label: 'Selected project' }] } });
            const project = { ...draftInput, providerAccountId: 'project-selected' };
            const environments = await executor.execute('action.options.resolve', {
                ...request, fieldPath: 'railwayEnvironmentId', draftInput: project,
            }, context);
            expect(environments, JSON.stringify(environments)).toMatchObject({ ok: true,
                result: { options: [{ value: 'environment-selected', label: 'Production' }] } });
            const services = await executor.execute('action.options.resolve', {
                ...request, fieldPath: 'providerEnvironment', draftInput: { ...project, railwayEnvironmentId: 'environment-selected' },
            }, context);
            expect(services, JSON.stringify(services)).toMatchObject({ ok: true,
                result: { options: [{ value: { kind: 'native', selection: { projectId: 'project-selected',
                    environmentId: 'environment-selected', serviceId: 'service-selected' } }, label: 'Backend' }] } });
            expect(requests).toHaveLength(4); // Workspaces, projects, environments, services.
            return;
        }
        if (platform !== 'vercel') {
            expect(result, JSON.stringify(result)).toMatchObject(platform === 'cloudflare-denied'
                ? { ok: false, errorCode: 'deployment_platform_key_refused' }
                : { ok: true, result: { options: [{ value: 'account-selected', label: 'Selected Account' }] } });
            expect(requests).toEqual(['/client/v4/accounts']);
            expect(acquisitions).toBe(1);
            expect(JSON.stringify(result)).not.toContain('options-fixture-secret');
            expect(JSON.stringify(result)).not.toContain('provider-private-detail');
            return;
        }
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { options: [
            { value: 'team-selected', label: 'Selected Vercel' } ] } });
        expect(requests).toEqual([]);
        expect(acquisitions).toBe(1);
        expect(await executor.execute('action.options.resolve', { ...request, query: 'other-scope' }, context))
            .toMatchObject({ ok: true, result: { options: [] } });
        expect(requests).toEqual([]);
        expect(JSON.stringify(result).includes('options-fixture-secret')).toBe(false);
        const readsBeforeMissingCredential = requests.length;
        expect(await executor.execute('action.options.resolve', { ...request, draftInput: {} }, context))
            .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        expect(await executor.execute('action.options.resolve', { ...request, fieldPath: 'foreignField' }, context))
            .toMatchObject({ ok: false, errorCode: 'unavailable' });
        expect(requests).toHaveLength(readsBeforeMissingCredential);
        const inspected = await mounted.registry.targetActionInvocations.invoke({
            pluginId: selectedPlugin.manifest.id, localId, surface: 'plugin', approvalContext: context,
            input: { v: 1, serverId, credentialRef: account, credentialPrincipal, repository,
                providerAccountId: 'team-selected', projectId: 'project-selected',
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } } },
        });
        expect(requests.map(path => path.split('?')[0]), JSON.stringify(inspected)).toEqual(['/v10/projects']);
        expect(inspected, JSON.stringify(inspected)).toMatchObject({
            status: 'unavailable', code: 'deployment_platform_key_refused', message: 'deployment_platform_key_refused',
            actionHandlerInvocation: 'notStarted',
            data: { failureCause: { phase: 'deployment.provider', errorClass: 'Error', errorCode: null, httpStatus: 403 } },
        });
        expect(JSON.stringify(inspected)).not.toContain('provider-private-detail');
        expect(JSON.stringify(inspected)).not.toContain('options-fixture-secret');
    } finally { lifetime.abort(); await mounted.dispose(); restoreHttp(); await app.close(); }
});

it.each([false, true])('resolves the captured partial draft through Account placement with receiver Settings hydration=%s', async hydrateReceiver => {
    const accountId = '5e3a0581-6f3d-4e73-bf40-383db0be6c3e';
    const serverId = 'srv_niq7wbpMyJviL4EtO5YlTEd0Us0Ou0nN';
    const machineId = 'c7911a7d-73f1-4657-a3ba-0e7d3f4d466b';
    const origin = 'https://r6-options-home.test';
    const app = fastify();
    const features = registerAccountHomeHttp(app, { accountId, serverId,
        qualifiedCredential: { read: () => credential, write: next => { credential = next; } } });
    const qualifiedFeatures = FeaturesResponseSchema.parse({ ...features,
        features: { ...features.features, connectedServices: { enabled: true } },
        capabilities: { ...features.capabilities, connectedServices: { qualifiedAccounts: { protocolVersion: 4 } } } });
    await registerAuthoredAccountActionRelease(app, accountId, { additional: [{ manifest: accountManifest,
        projectRoot: resolve(import.meta.dirname, '../../../../packages/plugins/machine-vercel'),
        entryPath: resolve(import.meta.dirname, '../../../../packages/plugins/machine-vercel/src/manifest.ts'), manifestExport: 'PLUGIN_MANIFEST' }], primary: {
        manifest: vercel.manifest, projectRoot: resolve(import.meta.dirname, '../../../../packages/plugins/deploy-vercel'),
        entryPath: resolve(import.meta.dirname, '../../../../packages/plugins/deploy-vercel/src/accountRuntime.ts'), manifestExport: null } });
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
    // External admission retains this private requester holder. Subsequent
    // calls must not borrow the receiving daemon's incumbent snapshot.
    const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) };
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
        serverHttpBaseUrl: origin, isCurrent: async () => true });
    const account = { service: { pluginId: accountManifest.id, localId: 'vercel-account' }, accountId: 'e200efeb-bcd4-417b-bad1-9c600b4fb89f' };
    const revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const configurationRevision = 'r6-vercel-configuration';
    const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref: account, status: 'connected', authenticationModeId: 'token',
        revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true, configurationRevision,
        kind: 'token', expiresAt: null, displayName: 'Selected Vercel', scopes: [] });
    const sentinel = 'r6-options-fixture-secret';
    let credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: account, authenticationModeId: 'token',
        revisionSemantics: 'revisioned', credentialRevision: revision, configurationRevision,
        content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
            payload: { v: 1, values: { token: sentinel } }, randomBytes: length => new Uint8Array(length) }), metadata: { scopes: [] } });
    const configuration = QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({ target: { kind: 'account', ref: account },
        authenticationModeId: 'token', revisionSemantics: 'revisioned', credentialRevision: revision, configurationRevision,
        configurationContent: sealQualifiedConnectedAccountContentEnvelope({ kind: 'configuration', accountMode: 'plain',
            payload: { values: { teamId: 'team-r6' }, secretRefs: {} }, randomBytes: length => new Uint8Array(length) }) });
    let credentialReads = 0;
    app.get('/v4/connect/qualified/accounts', async () => ({ service: account.service, accounts: [profile] }));
    app.get('/v4/connect/qualified/configuration', async () => configuration);
    app.get('/v4/connect/qualified/credential', async request => {
        const selected = JSON.parse(new URL(request.url, origin).searchParams.get('ref') ?? 'null');
        expect(selected).toEqual(account);
        credentialReads++;
        // The receiving daemon's incumbent is separate from the admitted
        // requester's Account. Its first Settings hydration may settle while
        // that portable Account Resource is materializing its credential.
        if (hydrateReceiver && credentialReads === 1) setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}),
            settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: 'receiver-incumbent' });
        return credential;
    });
    const providerReads: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const parsed = new URL(String(url));
        if (parsed.origin === origin) return Response.json(qualifiedFeatures);
        providerReads.push(`${parsed.pathname}${parsed.search}`);
        expect(parsed.origin).toBe('https://api.vercel.com');
        expect(new Headers(init?.headers).get('authorization') === `Bearer ${sentinel}`).toBe(true);
        if (parsed.pathname === '/v2/user') return Response.json({ user: { id: 'user-r6', username: 'R6 user' } });
        if (parsed.pathname === '/v2/teams') return Response.json({ teams: [], pagination: { next: null } });
        throw new Error('Unexpected provider endpoint');
    });
    await app.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin });
    const assets = (vercel.manifest.contributes.resources ?? []).filter(resource => resource.kind === 'asset');
    const assetFiles = Object.fromEntries(await Promise.all(assets.map(async resource => [resource.path,
        await readFile(new URL(`../../../../packages/plugins/deploy-vercel/${resource.path}`, import.meta.url))])));
    const mounted = await createAuthoredAdmittedPluginRuntimeFixture({
        runtimeOptions: { scopedActionRuntime: { credentials, savedSecretOperationContext: operationContext,
            actionsSettingsProvider: createActionSettingsProvider({ accountSettings: snapshot.settings }) },
            externalActionHomeBinding: { serverId, serverIdentityId: serverId }, resolveCurrentMachineId: () => machineId },
        plugins: [{ manifest: vercel.manifest, files: { ...assetFiles, [requireDaemonEntrypoint(vercel.manifest)]: 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate: vercel.activate }) }],
        resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
    });
    try {
        const list = (selection?: Parameters<typeof listRuntimeContributedActionDefinitions>[1]) => listRuntimeContributedActionDefinitions(mounted.registry, selection);
        // Same current-process owner and committed daemon dependencies as the
        // receiving external Action factory; no Account registry is injected.
        const daemon = createCliActionExecutorFromCredentials({ credentials, happyHomeDir: mounted.happyHomeDir,
            serverId, serverIdentityId: serverId, serverApiUrl: origin,
            savedSecretOperationContext: operationContext,
            pluginActionExecutionOwner: 'current_process', machineId,
            listContributedActionDefinitions: list, inputTypeDeps: createRegistryInputTypeDeps(mounted.registry) });
        const input = { actionId: 'happier.deploy.vercel/actions/targets-inspect-v1', fieldPath: 'providerAccountId',
            draftInput: { v: 1, serverId, environmentId: 'cmw0iact500c1mcns7bm1uoo5', expectedRevision: 1,
                credentialRef: account, credentialPrincipal: { kind: 'account', accountId,
                    purpose: { consumer: { pluginId: vercel.manifest.id, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                    target: { kind: 'account', account } }, machineId } };
        // The receiving adapter restores the UI surface and stamps its admitted
        // Home identity; neither fact is supplied by the public options input.
        const context = { surface: 'ui' as const, serverId, serverIdentityId: serverId,
            externalActionTarget: { kind: 'machine' as const, machineId }, runtimeAccountId: accountId };
        const result = await daemon.execute('action.options.resolve', input, context);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { options: [{ value: 'team-r6', label: 'Selected Vercel' }] } });
        expect(providerReads).toEqual([]);
        expect(credentialReads).toBeGreaterThan(0);
        expect(JSON.stringify(result)).not.toContain(sentinel);
        // This fixture retains one daemon registry. A native Account change
        // retires that registry; a later real ingress acquires its replacement.
        // Keep filtering the configured scope on the unchanged receiver.
        if (!hydrateReceiver) {
            const { draftInput, draftInput: { credentialPrincipal } } = input;
            const readsBeforeRefusals = credentialReads;
            const substitutedPrincipal = await daemon.execute('action.options.resolve', {
                ...input,
                draftInput: { ...draftInput, credentialPrincipal: {
                    ...credentialPrincipal, accountId: 'aa5cc58a-211f-4f35-8649-193c851be145',
                } },
            }, context);
            expect(substitutedPrincipal).toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });

            const mismatchedPurpose = await daemon.execute('action.options.resolve', {
                ...input,
                draftInput: { ...draftInput, credentialPrincipal: {
                    ...credentialPrincipal, purpose: { ...credentialPrincipal.purpose, purpose: 'different-purpose' },
                } },
            }, context);
            expect(mismatchedPurpose).toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
            expect(credentialReads).toBe(readsBeforeRefusals);
            expect(providerReads).toEqual([]);

            const prepared = await daemon.prepare('action.options.resolve', { ...input, query: 'other-scope' }, context);
            expect(prepared.kind).toBe('ready');
            expect(providerReads).toEqual([]);
            if (prepared.kind !== 'ready') throw new Error('Options preparation did not retain placement');
            const page = await prepared.invocation.run();
            expect(page, JSON.stringify(page)).toMatchObject({ ok: true, result: { options: [] } });
            expect(providerReads).toEqual([]);
        }
    } finally { await mounted.dispose(); restoreHttp(); await app.close(); }
});

it.each(['own', 'plain', 'e2ee'] as const)('resolves signed Railway Team options and refuses unentitled requests (%s)', async mode => {
    const accountId = 'member-0f06654e', serverId = 'srv_cut81_railway_options', machineId = 'machine-1c1f9c85';
    const requesterAccountId = mode === 'own' ? accountId : 'foreign-team-member';
    const teamCredential = { resourceId: 'res-qa-cut74-railway-1202', installedAccountId: 'railway-credential-owner' };
    const origin = 'https://cut81-railway-options.test';
    const app = fastify();
    const features = registerAccountHomeHttp(app, { accountId, serverId });
    await registerAuthoredAccountActionRelease(app, accountId, {
        primary: {
            manifest: railway.manifest,
            projectRoot: resolve(import.meta.dirname, '../../../../packages/plugins/deploy-railway'),
            entryPath: resolve(import.meta.dirname, '../../../../packages/plugins/deploy-railway/src/accountRuntime.ts'),
            manifestExport: null,
        },
    });
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const requesterCredentials = mode === 'own' ? credentials : { ...credentials,
        token: `header.${Buffer.from(JSON.stringify({ sub: requesterAccountId, tokenEpoch: 0,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature` };
    const keys = installationKeyPairFixture();
    const installation = { version: 1 as const, installationId: '11111111-1111-4111-8111-111111111113', createdAt: 1,
        publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') };
    const snapshot = {
        source: 'network' as const,
        settings: accountSettingsParse({}),
        settingsVersion: 1,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
        scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    };
    setActiveAccountSettingsSnapshot(snapshot);
    const qualifiedFeatures = FeaturesResponseSchema.parse({
        ...features,
        capabilities: { ...features.capabilities, connectedServices: { quotas: true, qualifiedV4: true } },
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const parsed = new URL(String(url));
        if (parsed.origin === origin) return Response.json(qualifiedFeatures);
        throw new Error(`Unexpected external fetch ${parsed.toString()}`);
    });
    const brokerCalls: Array<{ actionId: string; resourceId: string; headers: Record<string, string> | null }> = [];
    const executeTeamCredentialBrokerAction = vi.fn(async (input: {
        subject: { actionId: string };
        input: unknown;
        teamResourceSelections: ReadonlyArray<{ selection: { resourceId: string } }>;
        resolveRequestHeaders?: (req: { method: string; path: string; body?: unknown; signal?: AbortSignal }) => Promise<Record<string, string> | null>;
    }) => {
        const headers = await input.resolveRequestHeaders?.({ method: 'POST', path: '/v1/provider-broker/open', body: {} }) ?? null;
        const resourceId = input.teamResourceSelections[0]!.selection.resourceId;
        brokerCalls.push({
            actionId: input.subject.actionId,
            resourceId,
            headers,
        });
        if (resourceId !== teamCredential.resourceId || !headers) {
            return { ok: false as const, errorCode: 'resource_forbidden', error: 'resource_forbidden' };
        }
        if (input.input && typeof input.input === 'object' && 'fieldPath' in input.input && input.input.fieldPath === 'workspaceId') {
            return { ok: true as const, result: { options: [{ value: 'workspace-cut81', label: 'Cut 81 Railway Workspace' }] } };
        }
        return {
            ok: true as const,
            result: { options: [{ value: 'proj-cut81', label: 'Cut 81 Brokered Railway Project', icon: 'folder' }] },
        };
    });
    // The requester owns the calling Machine. The selected Railway credential
    // is installed under a different Team member and is accessible only by broker.
    const daemon = createCliActionExecutorFromCredentials({
        credentials,
        serverId,
        serverIdentityId: serverId,
        serverApiUrl: origin,
        pluginActionExecutionOwner: 'current_process',
        machineId,
        externalActionMachineInstallationId: installation.installationId,
        externalActionMachineRequestPrivateKey: keys.secretKey,
        executeTeamCredentialBrokerAction: executeTeamCredentialBrokerAction as never,
    });
    app.get('/v1/features', async () => qualifiedFeatures);
    app.get('/v1/features/authenticated', async () => qualifiedFeatures);
    app.get(`/v1/machines/${machineId}`, async () => ({ machine: {
        id: machineId, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
        installationId: installation.installationId, ...machineRowKeysFixture(keys, installation.installationId),
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        metadata: JSON.stringify({ host: 'fixture', platform: 'linux', happyCliVersion: '0.3',
            homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier', installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(decodeBase64(readInstallationMlDsa65PublicKey(installation), 'base64url')) }),
        metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
        access: { custodian: { accountId, displayName: 'Requester' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    } }));
    await registerMachineActionHomeHttp(app, { accountId: requesterAccountId, machineId, serverId,
        serverIdentityId: serverId, serverHttpBaseUrl: origin, credentials: requesterCredentials,
        installation, executor: daemon, actionId: ACTION_OPTIONS_RESOLVE_ACTION_ID_V1,
        ...(mode === 'own' ? {} : { restrictedDeploymentPicker: true, accountEncryptionMode: mode,
            readInstalledAccount: () => ({ accountId, credentials }) }),
    });
    await app.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin });
    try {
        const brokeredSelection = {
            source: 'team_resource' as const,
            resourceId: teamCredential.resourceId,
            deliveryMode: 'brokered' as const,
        };
        const brokeredRef = {
            teamId: 'team-cut81-railway',
            selection: brokeredSelection,
        };
        const input = {
            actionId: 'happier.deploy.railway/actions/targets-inspect-v1',
            fieldPath: 'providerAccountId',
            draftInput: {
                v: 1,
                serverId,
                environmentId: 'cmw0iact500c1mcns7bm1uoo5',
                expectedRevision: 1,
                credentialRef: brokeredRef,
                credentialPrincipal: {
                    kind: 'team',
                    teamId: brokeredRef.teamId,
                    purpose: { consumer: { pluginId: railway.manifest.id, localId: 'targets-inspect-v1' }, purpose: 'cloud-api' },
                    selection: brokeredSelection,
                },
                machineId,
            },
        };
        if (mode !== 'own') {
            const target = { kind: 'machine', machineId } as const;
            const material = { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) };
            const authentication = { kind: 'account', tokenEpoch: 0 } as const;
            const relay = async (optionInput: unknown, requestId: string, teamPicker: boolean) => {
                const binding = { serverIdentityId: serverId, accountId: requesterAccountId, authentication,
                    actionId: ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, requestId, target };
                const envelope = sealExternalActionRequestV2({ binding, input: optionInput, material,
                    writePolicy: 'invocation', randomBytes: nacl.randomBytes,
                    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
                const headers = { authorization: `Bearer ${requesterCredentials.token}` };
                const mint = await app.inject({ method: 'POST', headers,
                    url: `/v1/actions/${ACTION_OPTIONS_RESOLVE_ACTION_ID_V1}/execution-authorization`,
                    payload: { v: 1, machineId, envelope },
                });
                expect(mint.statusCode, mint.body).toBe(200);
                const root = mint.json();
                const executionAuthorization = teamPicker ? sealManagedControllerActionCodecV1({ authorization: root,
                    material, ...installationRecipientFixture(keys, installation.installationId), randomBytes: nacl.randomBytes }) : root;
                const response = await app.inject({ method: 'POST', headers,
                    url: `/v1/actions/${ACTION_OPTIONS_RESOLVE_ACTION_ID_V1}`,
                    payload: { v: 1, machineId, envelope, executionAuthorization },
                });
                const wire = response.json();
                if (!teamPicker) {
                    expect(response.statusCode, response.body).toBeGreaterThanOrEqual(400);
                    return wire;
                }
                expect(response.statusCode, response.body).toBe(200);
                return wire.v === 2 ? openExternalActionResponseV2({ envelope: wire, binding, material, request: envelope }) : wire;
            };
            const result = await relay(input, `restricted-team-picker-${mode}`, true);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { options: [{ value: 'proj-cut81' }] } });
            const creator = { pluginId: railway.manifest.id, localId: 'project-create' };
            const workspace = await relay({ actionId: formatQualifiedPluginActionId(creator), fieldPath: 'workspaceId', draftInput: {
                serverId, machineId, credentialRef: brokeredRef,
                credentialPrincipal: { ...input.draftInput.credentialPrincipal,
                    purpose: { ...input.draftInput.credentialPrincipal.purpose, consumer: creator } },
            } }, `restricted-team-workspace-${mode}`, true);
            expect(workspace, JSON.stringify(workspace)).toMatchObject({ ok: true, result: { options: [{ value: 'workspace-cut81' }] } });
            const personalSelection = { service: {
                pluginId: railwayAccountManifest.id, localId: railwayAccountManifest.contributes.connectedAccountDescriptors![0]!.id,
            }, accountId: 'personal-railway' };
            const personal = await relay({ ...input, draftInput: { ...input.draftInput,
                credentialRef: personalSelection, credentialPrincipal: undefined } }, `restricted-personal-picker-${mode}`, false);
            expect(personal).toMatchObject({ code: 'requester_account_context_unavailable' });
            expect(brokerCalls).toEqual(Array.from({ length: 2 }, () => expect.objectContaining({ resourceId: teamCredential.resourceId,
                headers: expect.objectContaining({ 'x-happier-action-effect': ACTION_OPTIONS_RESOLVE_ACTION_ID_V1 }) })));
            return;
        }
        const makeSignedAuth = (bindingAccountId: string, projectionCurrent = true) => {
            const auth: Record<string, unknown> = {
                v: 1,
                token: 'signed-cut81-options-token',
                binding: {
                    v: 1,
                    requestId: 'req-cut81-railway-options',
                    actionId: 'action.options.resolve',
                    accountId: bindingAccountId,
                    custodianAccountId: accountId,
                    serverIdentityId: serverId,
                    machineId,
                    installationId: 'inst-1c1f9c85',
                    target: { kind: 'machine', machineId },
                    authority: 'present_user',
                    accountEncryptionMode: 'plain',
                    issuedAt: Date.now(),
                    expiresAt: Date.now() + 60_000,
                },
            };
            Object.defineProperty(auth, 'requesterHttpProjection', {
                enumerable: false,
                value: {
                    accountId: bindingAccountId,
                    serverId,
                    serverIdentityId: serverId,
                    serverHttpBaseUrl: origin,
                    isCurrent: async () => projectionCurrent,
                    createRequestHeaders: async () => ({ Authorization: `Bearer signed-${bindingAccountId}` }),
                },
            });
            return auth;
        };
        const sameAccountResult = await daemon.execute('action.options.resolve', input, {
            surface: 'cli',
            authority: 'present_user',
            serverId,
            serverIdentityId: serverId,
            runtimeAccountId: accountId,
            externalActionTarget: { kind: 'machine', machineId },
            externalActionExecutionAuthorization: makeSignedAuth(accountId) as never,
        });
        expect(sameAccountResult, JSON.stringify(sameAccountResult)).toMatchObject({
            ok: true,
            result: { options: [{ value: 'proj-cut81', label: 'Cut 81 Brokered Railway Project' }] },
        });
        expect(brokerCalls).toEqual([{
            actionId: 'happier.deploy.railway/actions/target-options-read',
            resourceId: 'res-qa-cut74-railway-1202',
            headers: { Authorization: `Bearer signed-${accountId}` },
        }]);

        // Negative security control 1: a foreign requester without requesterOperation must be refused with zero broker calls.
        const foreignResult = await daemon.execute('action.options.resolve', input, {
            surface: 'cli',
            authority: 'present_user',
            serverId,
            serverIdentityId: serverId,
            runtimeAccountId: 'foreign-account',
            externalActionTarget: { kind: 'machine', machineId },
            externalActionExecutionAuthorization: makeSignedAuth('foreign-account') as never,
        });
        expect(foreignResult, JSON.stringify(foreignResult)).toMatchObject({
            ok: false,
            errorCode: 'authorityChanged',
        });

        // Negative security control 2: cross-Home serverIdentityId mismatch must be refused with zero broker calls.
        const crossHomeAuth = makeSignedAuth(accountId);
        (crossHomeAuth.binding as Record<string, unknown>).serverIdentityId = 'srv_other_home';
        const crossHomeResult = await daemon.execute('action.options.resolve', input, {
            surface: 'cli',
            authority: 'present_user',
            serverId,
            serverIdentityId: serverId,
            runtimeAccountId: accountId,
            externalActionTarget: { kind: 'machine', machineId },
            externalActionExecutionAuthorization: crossHomeAuth as never,
        });
        expect(crossHomeResult, JSON.stringify(crossHomeResult)).toMatchObject({
            ok: false,
            errorCode: 'authorityChanged',
        });

        // Negative security control 3: same-account API token (externalActionCredential) or rpcSessionAuthorization
        // must never borrow the installed Account's captured credential/operation context.
        for (const extra of [
            { externalActionCredential: {
                accountId, principalId: accountId, credentialId: 'fixture-api-token', grant: API_TOKEN_FULL_GRANT_V1,
            } },
            { rpcSessionAuthorization: { kind: 'session.write', sessionId: 'sess-1' } },
        ] satisfies readonly Pick<ActionExecutorContext, 'externalActionCredential' | 'rpcSessionAuthorization'>[]) {
            const scopedResult = await daemon.execute('action.options.resolve', input, {
                surface: 'cli',
                authority: 'present_user',
                serverId,
                serverIdentityId: serverId,
                runtimeAccountId: accountId,
                externalActionTarget: { kind: 'machine', machineId },
                externalActionExecutionAuthorization: makeSignedAuth(accountId) as never,
                ...extra,
            });
            expect(scopedResult.ok, JSON.stringify(scopedResult)).toBe(false);
        }

        // Negative security control 4: revoked requesterHttpProjection (isCurrent => false) must fail closed.
        const revokedResult = await daemon.execute('action.options.resolve', input, {
            surface: 'cli',
            authority: 'present_user',
            serverId,
            serverIdentityId: serverId,
            runtimeAccountId: accountId,
            externalActionTarget: { kind: 'machine', machineId },
            externalActionExecutionAuthorization: makeSignedAuth(accountId, false) as never,
        });
        expect(revokedResult.ok, JSON.stringify(revokedResult)).toBe(false);

        expect(brokerCalls).toHaveLength(1);

        const requester = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
            serverId, serverIdentityId: serverId, serverApiUrl: origin, machineId });
        const stagedDraft = { ...input.draftInput, providerEnvironment: { selection: { kind: 'newProject' } } };
        for (const [localId, fieldPath, draftInput] of [
            ['targets-inspect-v1', 'providerAccountId', input.draftInput],
            ['service-create', 'providerAccountId', stagedDraft],
            ['project-create', 'workspaceId', stagedDraft],
        ] as const) {
            const result = await requester.execute('action.options.resolve', {
                actionId: `${railway.manifest.id}/actions/${localId}`, fieldPath,
                draftInput: { ...draftInput, credentialPrincipal: { ...draftInput.credentialPrincipal,
                    purpose: { ...draftInput.credentialPrincipal.purpose, consumer: { pluginId: railway.manifest.id, localId } } } },
            }, { surface: 'cli', actionRequestId: `cut84-railway-${localId}` });
            expect(result.ok, result.ok ? undefined : `${result.errorCode}: ${result.error}`).toBe(true);
            if (result.ok) expect(PUBLIC_ACTION_OUTPUT_SCHEMAS['action.options.resolve'].parse(result.result).options)
                .toMatchObject([{ value: fieldPath === 'workspaceId' ? 'workspace-cut81' : 'proj-cut81' }]);
        }
        expect(brokerCalls.slice(1)).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({
            resourceId: teamCredential.resourceId,
            headers: expect.objectContaining({ 'x-happier-action-effect': 'action.options.resolve' }),
        })));

        const inaccessible = { ...brokeredSelection, resourceId: `private-to-${teamCredential.installedAccountId}` };
        const refused = await requester.execute('action.options.resolve', {
            ...input,
            draftInput: { ...input.draftInput, credentialRef: { ...brokeredRef, selection: inaccessible },
                credentialPrincipal: { ...input.draftInput.credentialPrincipal, selection: inaccessible } },
        }, { surface: 'cli', actionRequestId: 'cut84-railway-nonmember' });
        expect(refused).toMatchObject({ ok: false, errorCode: 'resource_forbidden' });
    } finally {
        restoreHttp();
        await app.close();
    }
});
