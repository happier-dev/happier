import { describe, expect, it } from 'vitest';
import { PluginProjectionV2Schema, projectPluginSettingsContributionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { projectConnectedAccountDescriptorV1 } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import {
    QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountProfileV4Schema,
} from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import type { PluginConnectedAccountAuthenticationV2 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { MachineSetupObservationV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupObservationV1';
import { mcpPluginServerProjectionKeyV1 } from '@happier-dev/protocol/mcp/servers/pluginItemsV1';
import { mcpPluginItemIdV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { PluginSettingsContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/settings';

import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { mapV2EditableSettingsGroup } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';

import { projectInstalledPluginSetup, readInstalledPluginSetupDeclarations } from './installedPluginSetup';
import { installedPluginSetupDismissals, skipInstalledPluginSetupStep } from './installedPluginSetupDismissals';

describe('installed plugin setup', () => {
    it('labels repository access using the qualified credential declaration', () => {
        const pluginId = 'example.forge';
        const service = { pluginId, localId: 'repository-credential' };
        const title = 'Repository sign-in';
        const entry = projectConnectedAccountDescriptorV1({
            descriptor: { id: service.localId, title, authentication: { defaultModeId: 'api-key', modes: [
                { id: 'api-key', apiKey: true, kind: 'manual', credentialKind: 'token', outcomeReconciliation: 'none',
                    fields: [{ id: 'token', title: 'API key', schema: { type: 'string' }, secret: true }] },
            ] } },
            pluginId, serviceId: 'hosting-provider', sourceKind: 'bundled', provenance: 'first_party',
            availability: { state: 'available', reason: 'ready' }, diagnostics: [],
        });
        const projection = PluginProjectionV2Schema.parse({
            v: 2, generation: 1,
            agentsById: { agent: {
                id: 'agent', identity: { pluginId, localId: 'agent' },
                connectedAccounts: [{ purpose: 'repository', service, required: true }],
            } },
            familiesById: { connectedAccounts: { family: 'connectedAccounts',
                entriesById: { [`${pluginId}/${service.localId}`]: entry } } },
        });
        expect(readInstalledPluginSetupDeclarations(pluginId, projection).connections).toEqual([
            { kind: 'connectedAccount', key: `${pluginId}/${service.localId}`, service, title },
        ]);
    });

    describe('required Agent sign-in', () => {
        const pluginId = 'example.forge';
        const service = { pluginId, localId: 'repository' };
        const projection = PluginProjectionV2Schema.parse({
            v: 2, generation: 1,
            agentsById: { agent: { id: 'agent', identity: { pluginId, localId: 'agent' },
                connectedAccounts: [{ purpose: 'repository', service, required: true }] } },
        });
        const account = QualifiedConnectedAccountProfileV4Schema.parse({
            ref: { service, accountId: 'work' }, status: 'connected', authenticationModeId: 'oauth',
            revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
            configurationReady: true, configurationRevision: null, displayName: 'Work account', scopes: [],
        });
        const group = QualifiedConnectedAccountGroupV4Schema.parse({
            v: 1, ref: { service, groupId: 'pool' }, incarnation: 'qualified-group-row-pool',
            displayName: 'Pool', policy: {}, activeConnectedAccountId: 'work',
            generation: 1, runtimeStateRevision: 1, state: { status: 'ready' }, createdAt: 1, updatedAt: 1,
            members: [{ v: 1, connectedAccountId: 'work', priority: 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1 }],
        });
        const authentication: PluginConnectedAccountAuthenticationV2 = { defaultModeId: 'oauth', modes: [{
            id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl: 'http://127.0.0.1:4000/auth/callback',
            pkce: 'required', outcomeReconciliation: 'none',
        }] };
        const observe = (
            connections: NonNullable<Parameters<typeof projectInstalledPluginSetup>[0]['connections']>,
            descriptor: PluginConnectedAccountAuthenticationV2 | null = authentication,
        ) => {
            const input = {
                pluginId, projection, connections, settings: [], machineId: null, machineSetup: null,
                resolveAuthentication: () => descriptor,
            };
            return projectInstalledPluginSetup(input);
        };
        const signedOut = { ...account, status: 'needs_reauth' as const };

        it('offers sign-in for an empty pool', () => {
            const setup = observe({ profiles: [], groups: [{ ...group, activeConnectedAccountId: null, members: [] }] });
            expect(setup.rows).toMatchObject([{ kind: 'connectedAccount', service }]);
            expect(setup.settledKinds.has('connectedAccount')).toBe(false);
        });

        it('offers sign-in when a pool loses its last usable member and settles again when restored', () => {
            const attached = observe({ profiles: [account], groups: [group] });
            expect(attached.rows).toEqual([]);
            expect(attached.settledKinds.has('connectedAccount')).toBe(true);
            const lost = observe({ profiles: [signedOut], groups: [group] });
            expect(lost.rows).toMatchObject([{ kind: 'connectedAccount', service }]);
            expect(lost.settledKinds.has('connectedAccount')).toBe(false);
            const restored = observe({ profiles: [account], groups: [group] });
            expect(restored.rows).toEqual([]);
            expect(restored.settledKinds.has('connectedAccount')).toBe(true);
        });

        it('settles with a usable direct account and offers sign-in when it signs out', () => {
            const connected = observe({ profiles: [account], groups: [] });
            expect(connected.rows).toEqual([]);
            expect(connected.settledKinds.has('connectedAccount')).toBe(true);
            expect(observe({ profiles: [signedOut], groups: [] }).rows).toMatchObject([{ kind: 'connectedAccount', service }]);
        });

        it('offers sign-in for an Agent when the pool has only a shared Team account', () => {
            const sharedPool = QualifiedConnectedAccountGroupV4Schema.parse({
                ...group, activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'borrowed',
                members: [{ v: 1, memberKey: 'borrowed', teamCredential: { teamId: 'team', resourceId: 'shared' },
                    priority: 0, enabled: true, state: {}, createdAt: 1, updatedAt: 1 }],
            });
            expect(observe({ profiles: [], groups: [sharedPool] }).rows).toMatchObject([{ kind: 'connectedAccount', service }]);
        });

        it('withholds the signed-in fact until every required service has a settled observation', () => {
            const second = { ...service, localId: 'second-repository' };
            const agent = projection.agentsById.agent!;
            const setup = projectInstalledPluginSetup({
                pluginId,
                projection: { ...projection, agentsById: { agent: { ...agent,
                    connectedAccounts: [...agent.connectedAccounts!, { purpose: 'secondary', service: second, required: true }],
                } } },
                connections: { profiles: [account, { ...account, ref: { ...account.ref, service: second } }], groups: [] },
                settings: [], machineId: null, machineSetup: null,
                resolveAuthentication: candidate => candidate.localId === service.localId ? authentication : null,
            });
            expect(setup.steps).toMatchObject([{ kind: 'connectedAccount', service, status: 'done' }]);
            expect(setup.rows).toEqual([]);
            expect(setup.observationsPending).toBe(true);
            expect(setup.settledKinds.has('connectedAccount')).toBe(false);
        });

        it('waits for the authentication description without offering sign-in', () => {
            const setup = observe({ profiles: [account], groups: [group] }, null);
            expect(setup.observationsPending).toBe(true);
            expect(setup.rows).toEqual([]);
            expect(setup.settledKinds.has('connectedAccount')).toBe(false);
        });
    });

    it('counts configured and saved skipped steps without dismissing another Account or Machine’s setup', () => {
        const pluginId = 'example.setup';
        const service = { pluginId, localId: 'account' };
        const server = { pluginId, localId: 'remote' };
        const ref = { pluginId, recipeId: 'tools', revision: '1' };
        const projection = PluginProjectionV2Schema.parse({
            v: 2,
            generation: 1,
            agentsById: {
                agent: {
                    id: 'agent',
                    identity: { pluginId, localId: 'agent' },
                    connectedAccounts: [
                        { purpose: 'primary', service, required: true },
                        { purpose: 'duplicate', service, required: true },
                        { purpose: 'optional', service: { pluginId, localId: 'optional' } },
                    ],
                },
            },
            familiesById: {
                machineRecipes: {
                    family: 'machineRecipes',
                    entriesById: {
                        [`${pluginId}/${ref.recipeId}`]: {
                            id: `${pluginId}/${ref.recipeId}`, pluginId, pluginVersion: '1.0.0',
                            definition: { id: ref.recipeId, revision: ref.revision, title: 'Set up tools',
                                inputSchema: { type: 'object', properties: {}, additionalProperties: false }, steps: [] },
                        },
                    },
                },
                mcp: {
                    family: 'mcp',
                    entriesById: {
                        [mcpPluginServerProjectionKeyV1(server)]: {
                            id: 'remote', ...server, contributionKind: 'server', title: 'Remote tools',
                            kind: 'static', transport: { kind: 'http', url: 'https://mcp.example.test/', auth: { kind: 'oauth' } },
                        },
                    },
                },
            },
        });
        const declaration = PluginSettingsContributionV2Schema.parse({
            id: 'settings', title: 'Settings', target: { kind: 'plugin' }, scope: 'account',
            fields: [
                { id: 'workspace', title: 'Workspace', schema: { type: 'string' }, required: true },
                { id: 'token', title: 'Token', schema: { type: 'string' }, secret: true, required: true },
                { id: 'defaulted', title: 'Default', schema: { type: 'string' }, default: 'default', required: true },
                { id: 'optional', title: 'Optional', schema: { type: 'string' } },
            ],
        });
        const projectedSettings = projectPluginSettingsContributionV2({ pluginId, definition: declaration });
        const settings = mapV2EditableSettingsGroup(projectedSettings).fields.map(field => ({
            field,
            status: 'missing' as const,
        }));
        const machineSetup = MachineSetupObservationV1Schema.parse({
            version: 1, desiredRevision: 1, status: 'drifted',
            recipes: [{ ref, status: 'drifted', steps: [] }, {
                ref: { ...ref, pluginId: 'example.other' }, status: 'drifted', steps: [],
            }],
        });
        const input = { pluginId, projection, machineId: 'machine-a', machineSetup, connections: { groups: [], profiles: [] }, settings, resolveAuthentication: () => null };
        const pending = projectInstalledPluginSetup(input);
        expect(pending.progress).toEqual({ done: 0, total: 5 });
        expect(pending.rows).toMatchObject([
            { kind: 'connectedAccount', service, title: null },
            { kind: 'mcpSignIn', serverId: mcpPluginItemIdV1(server), title: 'Remote tools' },
            { kind: 'setting', fieldId: 'workspace', title: 'Workspace' },
            { kind: 'secret', fieldId: 'token', title: 'Token' },
            { kind: 'machineRecipe', item: { kind: 'setupRecipe', selection: { ref, inputs: {} } }, title: 'Set up tools' },
        ]);
        const scopeKey = serverAccountScopedResourceKey({ serverId: 'home-a', accountId: 'account-a' }, pluginId);
        const otherAccountKey = serverAccountScopedResourceKey({ serverId: 'home-a', accountId: 'account-b' }, pluginId);
        try {
            const mcpStep = pending.rows[1].id;
            const machineStep = pending.rows[4].id;
            skipInstalledPluginSetupStep(scopeKey, mcpStep);
            skipInstalledPluginSetupStep(scopeKey, machineStep);
            skipInstalledPluginSetupStep(scopeKey, mcpStep);
            // Admission reads the backing device record, independently of the owner’s in-memory observation.
            const persisted = installedPluginSetupDismissals.readStrict(scopeKey, value => {
                if (!Array.isArray(value)) throw new TypeError('Expected saved step IDs');
                return value;
            });
            expect(persisted).toEqual([mcpStep, machineStep]);
            const skipped = projectInstalledPluginSetup({
                ...input,
                skippedStepIds: installedPluginSetupDismissals.read(scopeKey),
                settings: settings.map(entry => entry.field.key === 'workspace' ? { ...entry, status: 'configured' as const } : entry),
            });
            expect(skipped.progress).toEqual({ done: 3, total: 5 });
            expect(skipped.steps.map(step => step.status)).toEqual(['pending', 'skipped', 'done', 'pending', 'skipped']);
            expect(skipped.rows.map(row => row.kind)).toEqual(['connectedAccount', 'secret']);
            expect(projectInstalledPluginSetup({
                ...input, machineId: 'machine-b', skippedStepIds: installedPluginSetupDismissals.read(scopeKey),
            }).progress).toEqual({ done: 1, total: 5 });
            expect(projectInstalledPluginSetup({
                ...input, skippedStepIds: installedPluginSetupDismissals.read(otherAccountKey),
            }).progress).toEqual({ done: 0, total: 5 });
        } finally {
            installedPluginSetupDismissals.remove(scopeKey);
        }
        const unresolved = projectInstalledPluginSetup({
            ...input, connections: null, machineSetup: null,
            settings: settings.map(entry => ({ ...entry, status: 'unknown' })),
        });
        expect(unresolved).toMatchObject({ progress: { done: 0, total: 1 }, observationsPending: true });
        expect(unresolved.rows.map(row => row.kind)).toEqual(['machineRecipe']);

        const observeRecipe = (revision: string) => projectInstalledPluginSetup({
            ...input, machineSetup: { ...machineSetup, recipes: [{ ref: { ...ref, revision }, status: 'satisfied', steps: [] }] },
        }).steps.find(step => step.kind === 'machineRecipe')?.status;
        expect(observeRecipe('older-revision')).toBe('pending');
        expect(observeRecipe(ref.revision)).toBe('done');
    });
});
