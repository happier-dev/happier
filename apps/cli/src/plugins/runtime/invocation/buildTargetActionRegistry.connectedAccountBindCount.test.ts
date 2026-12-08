import { describe, expect, it, vi } from 'vitest';
import type { ActionHandler } from '@happier-dev/plugin-sdk/actions';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import { readCanonicalPluginManifest } from '@/plugins/manifest/normalize';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { buildPluginContributionRegistry } from '@/plugins/projection/registry/normalize/package';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import type { ResolvedActionContribution } from '@/plugins/projection/registry/types';
import { createConnectedAccountPurposeBindingOwner, type ConnectedAccountPurposeBindingOwnerDependencies } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import type { PluginTargetActivationFact } from '../lifecycle/activation/facts';
import { buildTargetActionInvocationRegistry } from './buildTargetActionRegistry';
import { createProductionPluginInvocationServiceOwners } from './services/production';

describe('buildTargetActionInvocationRegistry connected_account.bind count contract', () => {
    it('resolves the inventory and binds once per Action across preDispatch and listed acquisitions', async () => {
        const pluginId = 'acme.perf.connected';
        const localId = 'read-item';
        const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
        const manifest = readCanonicalPluginManifest(createPluginManifestV2Fixture({
            id: pluginId,
            hostAccess: {
                required: [{
                    id: 'github-account',
                    capability: 'connectedAccounts',
                    reason: 'Read items with selected account',
                    scope: {
                        serviceRefs: ['account'],
                        operations: ['select', 'use'],
                    },
                }],
            },
            contributes: {
                connectedAccountDescriptors: [{
                    id: 'account',
                    title: 'Acme Account',
                    authentication: {
                        defaultModeId: 'manual',
                        modes: [{
                            id: 'manual',
                            kind: 'manual',
                            outcomeReconciliation: 'none',
                            fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }],
                        }],
                    },
                }],
                actions: [{
                    id: localId,
                    title: 'Read item',
                    scopes: ['global'],
                    surfaces: ['cli'],
                    dangerLevel: 'safe',
                    execution: { target: 'daemon' },
                    hostAccess: ['github-account'],
                    connectedAccountPurposeBindings: [{
                        path: 'credentialRef',
                        purpose: 'github-account',
                    }],
                    inputSchema: {
                        type: 'object',
                        properties: {
                            credentialRef: {
                                type: 'object',
                                properties: {
                                    service: {
                                        type: 'object',
                                        properties: {
                                            pluginId: { type: 'string' },
                                            localId: { type: 'string' },
                                        },
                                        required: ['pluginId', 'localId'],
                                        additionalProperties: false,
                                    },
                                    accountId: { type: 'string' },
                                },
                                required: ['service', 'accountId'],
                                additionalProperties: false,
                            },
                        },
                        required: ['credentialRef'],
                        additionalProperties: false,
                    },
                    resultSchema: {
                        type: 'object',
                        properties: { ok: { type: 'boolean' } },
                        required: ['ok'],
                        additionalProperties: false,
                    },
                    inputHints: {
                        fields: [{
                            path: 'credentialRef',
                            title: 'Connected Account',
                            widget: 'select',
                            connectedAccountOptions: true,
                        }],
                    },
                }],
            },
        }));
        expect(manifest).not.toBeNull();
        const loaded: LoadedPlugin = {
            pluginId,
            pluginRootPath: '/tmp/acme-perf-connected',
            manifestPath: '/tmp/acme-perf-connected/plugin.json',
            daemonEntryPath: '/tmp/acme-perf-connected/daemon.js',
            devDaemonEntryPath: null,
            sourceSpec: { kind: 'path', locator: '/tmp/acme-perf-connected', trustPolicy: 'local_trusted', installPolicy: 'link' },
            manifest: manifest!,
        };
        const contributions = buildPluginContributionRegistry({ loadedPlugins: [loaded] });
        const contributes = createResolvedContributionRegistry({
            actions: contributions.actions.map((action): ResolvedActionContribution => ({
                ...action,
                provenance: 'external',
                source: { kind: 'path' },
            })),
            activationTargets: [{
                provenance: 'external', source: { kind: 'path' }, pluginId,
                manifestPath: loaded.manifestPath, daemonEntryPath: loaded.daemonEntryPath,
                sourceSpec: loaded.sourceSpec, manifest: loaded.manifest,
            }],
            occurrenceIdsByPluginId: { [pluginId]: occurrenceId },
        });
        const resolveTarget = vi.fn(async (target: Parameters<ConnectedAccountPurposeBindingOwnerDependencies['resolveTarget']>[0]) => {
            if (target.kind !== 'account' || !target.account) return null;
            return {
                account: target.account,
                displayName: target.account.accountId,
            };
        });
        const unavailable = async (): Promise<never> => { throw new Error('Action fixture does not select Accounts'); };
        const materializeAccount = vi.fn(async () => ({ kind: 'environment' as const, env: { ACME_TOKEN: 'fixture' } }));
        const purposeOwner = createConnectedAccountPurposeBindingOwner({
            store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
            selectTarget: unavailable,
            resolveTarget,
            materializeAccount,
            projectTargetAccounts: unavailable,
            assertTargetAccountMaterializable: async () => undefined,
        });
        const activatePurposeBindings = vi.fn(purposeOwner.activatePurposeBindings);
        const handler: ActionHandler = async (input, context) => {
            if (!input || typeof input !== 'object' || !('credentialRef' in input)) throw new Error('Expected the admitted Account selection');
            const account = QualifiedConnectedAccountRefSchema.parse(input.credentialRef);
            for (let acquisition = 0; acquisition < 2; acquisition++) {
                await context.services.connectedAccounts.materializeListedAccount({
                    purpose: 'github-account', account,
                    materialization: { kind: 'environment', keys: ['ACME_TOKEN'] },
                });
            }
            return { ok: true };
        };
        const facts: PluginTargetActivationFact = {
            pluginId,
            pluginVersion: manifest!.version,
            source: 'localPath',
            occurrenceId,
            host: 'daemon',
            platform: 'linux',
            occurredAtMs: 1,
            status: 'active',
            required: [{ family: 'actions', localId }],
            bound: [{ family: 'actions', localId }],
            diagnostics: [],
        };
        const owners = createProductionPluginInvocationServiceOwners({ connectedAccounts: purposeOwner });
        const target = buildTargetActionInvocationRegistry({
            readMachineLocalDatabaseAgentLevel: async () => undefined,
            ...owners,
            contributes,
            targetActivationFacts: [facts],
            targetRegistrations: [{
                pluginId,
                occurrenceId,
                registration: {
                    family: 'actions',
                    localId,
                    value: handler,
                },
            }],
            readCurrentPluginOccurrenceId: () => occurrenceId,
            readCurrentPluginSourceCustody: () => ({ kind: 'managed', immutableGenerationId: 'gen-perf-1', installSource: 'localPath' }),
            resolveAuthorizationFacts: () => ({
                generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
                resourceSelections: [],
                scopedGrants: [],
                operatingSystemAuthorization: [],
            }),
            actionFormConnectedAccounts: {
                resolveBindingIntent: purposeOwner.resolveBindingIntent,
                resolveBindingIntentSelection: purposeOwner.resolveBindingIntentSelection,
                activatePurposeBindings,
            },
        });
        try {
            const first = await target.invoke({
                pluginId,
                localId,
                surface: 'cli',
                input: {
                    credentialRef: {
                        service: { pluginId, localId: 'account' },
                        accountId: 'acct-1',
                    },
                },
            });
            expect(first).toMatchObject({ status: 'executed', value: { ok: true } });
            expect(activatePurposeBindings).toHaveBeenCalledOnce();
            expect(resolveTarget).toHaveBeenCalledTimes(1);

            // Second distinct Action with a different account resolves fresh once (no stale cache).
            const second = await target.invoke({
                pluginId,
                localId,
                surface: 'cli',
                input: {
                    credentialRef: {
                        service: { pluginId, localId: 'account' },
                        accountId: 'acct-2',
                    },
                },
            });
            expect(second).toMatchObject({ status: 'executed', value: { ok: true } });
            expect(activatePurposeBindings).toHaveBeenCalledTimes(2);
            expect(resolveTarget).toHaveBeenCalledTimes(2);
            expect(materializeAccount).toHaveBeenCalledTimes(4);
        } finally {
            target.dispose();
        }
    });
});
