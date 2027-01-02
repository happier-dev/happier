import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    GITHUB_CHANNEL_ACTION_IDS,
    GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID,
} from '@happier-dev/protocol/identity/githubApps';
import { GITHUB_EVENT_SETUP_ACTIONS_V1 } from '@happier-dev/plugin-sdk/events';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { QualifiedConnectedAccountRefJsonSchema } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { CONNECTED_ACCOUNT_AUTHORIZED_INVENTORY_BOUND } from '@happier-dev/cli-common/connectedAccounts';
import { connectedAccountActionFormSelectionV1JsonSchema } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol';
import { createDaemonConnectedAccountPurposeBindingRuntime } from '@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import type { RpcHandler } from '@/api/rpc/types';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { readCanonicalPluginManifest } from '@/plugins/manifest/normalize';
import { buildPluginContributionRegistry } from '@/plugins/projection/registry/normalize/package';
import { readBundledPluginManifestInput } from '@/plugins/projection/registry/builtIn/manifestFile';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { ResolvedActionContribution } from '@/plugins/projection/registry/types';
import {
    resolveRegistryConnectedAccountActionFormPurposeAuthorization,
    resolveRegistryConnectedAccountActionPurposeBindingSnapshot,
} from '@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations';
import { registerDaemonContributionRegistryProjectionHandler } from './daemonContributionRegistryProjection';

function resolveDeclaredActions(manifest: NonNullable<ReturnType<typeof readCanonicalPluginManifest>>, provenance: ResolvedActionContribution['provenance']) {
    const normalized = buildPluginContributionRegistry({ loadedPlugins: [{
        pluginId: manifest.id, manifest, pluginRootPath: `/plugins/${manifest.id}`,
        manifestPath: `/plugins/${manifest.id}/plugin.json`, daemonEntryPath: `/plugins/${manifest.id}/daemon.js`,
        devDaemonEntryPath: null,
        sourceSpec: { kind: 'path', locator: `/plugins/${manifest.id}`, trustPolicy: 'local_trusted', installPolicy: 'link' },
    }] });
    return createResolvedContributionRegistry({ actions: normalized.actions.map((action): ResolvedActionContribution => ({
        ...action, provenance, source: { kind: 'path' },
    })) });
}

describe('cold installed plugin Action form admission', () => {
    it('admits the bundled Azure DevOps Review Prepare form for the configured account service', () => {
        const manifest = readCanonicalPluginManifest(readBundledPluginManifestInput(
            { manifestRelativePath: 'assets/bundled-plugin-manifests/scm-azure-devops.json' },
            fileURLToPath(new URL('../../../', import.meta.url)),
        ));
        if (!manifest) throw new Error('Expected the bundled Azure DevOps manifest');
        const prepareActionId = manifest.contributes.targetedPluginContributions
            .find(contribution => contribution.target.pluginId === 'happier.triage')?.operations.prepareReviewWorkspace;
        if (!prepareActionId) throw new Error('Expected the Azure DevOps Review Prepare contribution');
        expect(resolveRegistryConnectedAccountActionFormPurposeAuthorization({
            registry: resolveDeclaredActions(manifest, 'first_party'),
            qualifiedActionId: `${manifest.id}/${prepareActionId}`,
            fieldPath: 'instance.binding.account',
        })).toMatchObject({ serviceRefs: [{ pluginId: manifest.id, localId: 'azure-devops-account' }] });
    });

    it.each([['channel-email', 'channel/setup-v1'], ['channel-telegram', 'telegram/prepare-bot']] as const)('admits the authored %s setup credential field through the canonical form-purpose owner', async (packageId, setupId) => {
        const { PLUGIN_MANIFEST }: Readonly<{ PLUGIN_MANIFEST: unknown }> = await import(
            new URL(`../../../../../packages/plugins/${packageId}/src/plugin.ts`, import.meta.url).href
        );
        const manifest = readCanonicalPluginManifest(PLUGIN_MANIFEST);
        if (!manifest) throw new Error('Expected authored provider manifest');
        const setup = manifest.contributes.actions.find(action => action.id === setupId);
        if (!setup) throw new Error('Expected declared provider setup Action');
        const registry = resolveDeclaredActions(manifest, 'external');
        expect(resolveRegistryConnectedAccountActionFormPurposeAuthorization({ registry,
            qualifiedActionId: `${manifest.id}/${setup.id}`, fieldPath: 'credentialRef' })).toMatchObject({
            action: { pluginId: manifest.id, localId: setup.id },
            serviceRefs: [expect.objectContaining({ pluginId: manifest.id })],
        });
    });

    it('offers GitHub App installations for Channels and keeps the ordinary Connect path for repository Triggers', async () => {
        const { PLUGIN_MANIFEST } = await import(
            '../../../../../packages/plugins/scm-github/src/manifest'
        );
        const { id: pluginId, contributes, hostAccess } = PluginManifestV2Schema.parse(PLUGIN_MANIFEST);
        const required = hostAccess.required.filter(request =>
            request.capability === 'connectedAccounts' || request.id === 'github-api',
        ).map(request => request.capability === 'network'
            ? { ...request, scope: { ...request.scope,
                targets: request.scope.targets.filter(target => target.kind !== 'scmProviderOrigin'),
            } }
            : request);
        const setupIds = [GITHUB_EVENT_SETUP_ACTIONS_V1.repository, GITHUB_CHANNEL_ACTION_IDS.setup];
        const actions = (contributes.actions ?? []).filter(action => setupIds.some(id => id === action.id));
        const descriptors = contributes.connectedAccountDescriptors ?? [];
        const descriptor = descriptors.find(account => account.authentication?.modes.some(
            mode => mode.id === GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID,
        ));
        if (!descriptor?.authentication) throw new Error('Expected GitHub authentication declaration');
        const service = { pluginId, localId: descriptor.id };
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            coldStart: true,
            plugins: [{ manifest: createPluginManifestV2Fixture({ id: pluginId, hostAccess: { required, optional: [] },
                contributes: { actions, connectedAccountDescriptors: [descriptor] },
            }), files: { 'daemon.mjs': 'export function activate() {}' } }],
            runtimeOptions: { resolveCurrentMachineId: () => 'machine-1' },
        });
        try {
            const profile: QualifiedConnectedAccountProfileV4 = {
                ref: { service, accountId: 'personal-token' }, status: 'connected',
                authenticationModeId: descriptor.authentication.defaultModeId,
                revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuv',
                configurationRevision: null, configurationReady: true,
                expiresAt: null, kind: 'token', displayName: 'Personal access token', scopes: [],
            };
            const app: QualifiedConnectedAccountProfileV4 = { ...profile,
                ref: { service, accountId: 'app-installation' },
                authenticationModeId: GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID,
                displayName: 'GitHub App installation',
            };
            let accounts = [profile, app];
            const credentials = createDaemonConnectedAccountPurposeBindingRuntime({
                reloadController: fixture.controller,
                resolveQualifiedConnectedAccountV4Support: () => 'advertised',
                establishedRuntimeOwner: {
                    invokeWithReceipt: async () => { throw new Error('Unexpected credential disclosure'); },
                    invokeDirectMaterial: async () => { throw new Error('Unexpected direct material'); },
                },
                qualifiedApi: {
                    listAccountsForServices: async services => ({ services, accounts }),
                    listAccounts: async () => ({ service, accounts }),
                    listGroups: async () => ({ groups: [] }), readGroup: async () => null,
                },
                store: { read: async () => ({ v: 1, bindings: [] }), update: async mutate => mutate({ v: 1, bindings: [] }),
                    subscribe: () => ({ dispose() {} }) },
            });
            const handlers = new Map<string, RpcHandler>();
            registerDaemonContributionRegistryProjectionHandler({ registerHandler(method, handler) { handlers.set(method, handler); } }, {
                resolveRuntimeRegistry: async () => fixture.registry,
                resolveConnectedAccountPurposeBindingRuntime: () => credentials,
            });
            const handler = handlers.get(RPC_METHODS.DAEMON_PLUGIN_ACTION_FORM_CONNECTED_ACCOUNT_OPTIONS_RESOLVE);
            if (!handler) throw new Error('Expected real Action-form RPC');
            const request = (localId: string) => handler({ machineId: 'machine-1',
                expectedOccurrenceId: fixture.registry.readPluginOccurrenceId?.(pluginId),
                qualifiedActionId: `${pluginId}/${localId}`, fieldPath: 'credentialRef',
            });
            const options = (localId: string, profiles: QualifiedConnectedAccountProfileV4[]) => ({
                ok: true, service,
                purpose: { consumer: { pluginId, localId }, purpose: 'github-connected-account' },
                options: profiles.map(row => ({ value: row.ref, label: row.displayName })),
            });
            const channel = GITHUB_CHANNEL_ACTION_IDS.setup;
            const trigger = GITHUB_EVENT_SETUP_ACTIONS_V1.repository;
            expect(await request(channel)).toEqual(options(channel, [app, profile]));
            expect.soft(await request(trigger)).toEqual(options(trigger, [profile]));
            accounts = [app];
            expect.soft(await request(trigger)).toEqual(options(trigger, []));

            const submit = (localId: string, credentialRef: QualifiedConnectedAccountProfileV4['ref']) =>
                resolveRegistryConnectedAccountActionPurposeBindingSnapshot({
                    registry: fixture.registry.contributes, qualifiedActionId: `${pluginId}/${localId}`,
                    value: { credentialRef, repository: 'owner/repo' }, actionFormConnectedAccounts: credentials,
                    signal: new AbortController().signal, isCurrent: () => true,
                });
            accounts = [profile, app];
            await expect(submit(GITHUB_CHANNEL_ACTION_IDS.setup, app.ref)).resolves.toMatchObject({
                bindings: [{ target: { kind: 'account', account: app.ref } }],
            });
            await expect(submit(GITHUB_EVENT_SETUP_ACTIONS_V1.repository, profile.ref)).resolves.toMatchObject({
                bindings: [{ target: { kind: 'account', account: profile.ref } }],
            });
            await expect.soft(submit(GITHUB_EVENT_SETUP_ACTIONS_V1.repository, app.ref)).rejects.toMatchObject({
                code: 'github_account_access_required',
                message: expect.stringMatching(/connect a github account/i),
                remediation: { kind: 'selectAccount', service },
            });
        } finally { await fixture.dispose(); }
    });

    it.each(['own', 'native', 'retained'] as const)('offers %s credentials before Action activation and refuses retirement', async kind => {
        const native = kind === 'native';
        const retained = kind === 'retained';
        const pluginId = 'acme.cold-setup';
        const service = { pluginId, localId: 'account' };
        const nativeServiceSchema = { type: 'object' as const, properties: {
            pluginId: { type: 'string' as const }, localId: { type: 'string' as const },
        }, required: ['pluginId', 'localId'], additionalProperties: false as const };
        const accountInputSchema = { type: 'object' as const, properties: {
            credentialRef: retained ? connectedAccountActionFormSelectionV1JsonSchema({ teamSharesOnly: true }) : QualifiedConnectedAccountRefJsonSchema,
        },
            required: ['credentialRef'], additionalProperties: false as const };
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            coldStart: true,
            plugins: [{ manifest: createPluginManifestV2Fixture({ id: pluginId,
                hostAccess: { required: [{ id: 'select-account', capability: 'connectedAccounts', reason: 'Select setup account',
                    scope: { serviceRefs: ['account'], operations: ['select', 'use'] } }], optional: [] },
                contributes: { connectedAccountDescriptors: [{ id: 'account', title: 'Account', authentication: {
                    ...(native ? { native: { systemTool: 'gh' as const } } : {}),
                    defaultModeId: 'manual', modes: [{ id: 'manual', kind: 'manual', outcomeReconciliation: 'none',
                        fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }] }],
                } }], actions: [{ id: 'setup', title: 'Setup', scopes: ['settings'], surfaces: ['plugin'],
                    dangerLevel: 'safe', execution: { target: 'daemon' }, hostAccess: ['select-account'],
                    connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'select-account',
                        ...(native ? { nativeServicePath: 'nativeService' } : {}) }],
                    inputSchema: native ? { oneOf: [accountInputSchema,
                        { type: 'object', properties: { nativeService: nativeServiceSchema }, required: ['nativeService'], additionalProperties: false }],
                    } : accountInputSchema,
                    inputHints: { fields: [{ path: 'credentialRef', title: 'Account', widget: 'select', connectedAccountOptions: true }] },
                }] },
            }), files: { 'daemon.mjs': "export function activate(api) { api.actions.register('setup', () => ({})); }" } }],
            runtimeOptions: { resolveCurrentMachineId: () => 'machine-1' },
        });
        try {
            const occurrenceId = fixture.registry.readPluginOccurrenceId?.(pluginId);
            expect(occurrenceId).toBeTruthy();
            expect(fixture.registry.targetActionInvocations?.has(pluginId, 'setup')).toBe(false);
            const handlers = new Map<string, RpcHandler>();
            const profile: QualifiedConnectedAccountProfileV4 = { ref: { service, accountId: 'account-1' },
                status: 'connected', authenticationModeId: 'manual', revisionSemantics: 'revisioned',
                credentialRevision: 'csr_abcdefghijklmnopqrstuv', configurationRevision: null, configurationReady: true,
                expiresAt: null, kind: 'token', displayName: 'Setup account', scopes: [] };
            const team = {
                id: 'resource-team', teamId: 'team-1', displayName: 'Team account', sourceOwnerDisplayName: null,
                resourceRevision: 1, readiness: { kind: 'available' as const }, recoveryAction: null,
                mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered' as const,
                sessionUsePolicy: 'personal_allowed' as const, providerModels: [],
                connectedServiceSelections: [{ source: 'team_resource' as const, resourceId: 'resource-team', deliveryMode: 'brokered' as const }],
                sourcePresentation: { kind: 'connected_service' as const, service },
            };
            const personal = Array.from({ length: CONNECTED_ACCOUNT_AUTHORIZED_INVENTORY_BOUND }, (_, index) => {
                const id = `personal-${index}`;
                return { ...team, id, teamId: null,
                    connectedServiceSelections: [{ ...team.connectedServiceSelections[0]!, resourceId: id }] };
            });
            const credentials = createDaemonConnectedAccountPurposeBindingRuntime({
                reloadController: fixture.controller, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
                establishedRuntimeOwner: { invokeWithReceipt: async () => { throw new Error('No credential disclosure for form options'); },
                    invokeDirectMaterial: async () => { throw new Error('No direct material for form options'); } },
                // Only the remote Account API is replaced; manifest admission,
                // registry leases, purpose scope and option projection stay real.
                qualifiedApi: { listAccountsForServices: async services => ({ services, accounts: native ? [] : [profile] }),
                    listAccounts: async () => ({ service, accounts: native ? [] : [profile] }),
                    listGroups: async () => ({ groups: [] }), readGroup: async () => null },
                listTeamResources: async () => retained ? [...personal, team] : [],
                store: { read: async () => ({ v: 1, bindings: [] }), update: async mutate => mutate({ v: 1, bindings: [] }),
                    subscribe: () => ({ dispose() {} }) },
            });
            registerDaemonContributionRegistryProjectionHandler({ registerHandler(method, handler) { handlers.set(method, handler); } }, {
                resolveRuntimeRegistry: async () => fixture.registry,
                resolveConnectedAccountPurposeBindingRuntime: () => credentials,
            });
            const handler = handlers.get(RPC_METHODS.DAEMON_PLUGIN_ACTION_FORM_CONNECTED_ACCOUNT_OPTIONS_RESOLVE);
            if (!handler) throw new Error('Expected real Action-form RPC');
            const request = { machineId: 'machine-1', expectedOccurrenceId: occurrenceId,
                qualifiedActionId: `${pluginId}/setup`, fieldPath: 'credentialRef' };
            expect(await handler(request)).toEqual({ ok: true, options: native
                ? [{ label: 'gh', value: service, nativeServicePath: 'nativeService' }]
                : [{ label: 'Setup account', value: profile.ref }, ...(retained ? [{
                    label: 'Team account', value: { teamId: team.teamId, selection: team.connectedServiceSelections[0] },
                }] : [])], service, purpose: { consumer: { pluginId, localId: 'setup' }, purpose: 'select-account' } });
            expect(fixture.registry.targetActionInvocations?.has(pluginId, 'setup')).toBe(false);
            fixture.registry.fencePluginConsumers?.([pluginId]);
            expect(await handler(request)).toMatchObject({ ok: false });
        } finally { await fixture.dispose(); }
    });
});
