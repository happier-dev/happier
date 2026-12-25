import { expect, it, vi } from 'vitest';
import { createPurposeTargetResolver } from '@happier-dev/cli-common/connectedAccounts';
import { createUnavailablePluginServices } from './services/unavailable';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol';
import { activate, activateAccount, PLUGIN_MANIFEST as manifest } from '../../../../../../packages/plugins/seo-dataforseo/src/manifest';

import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { readCanonicalPluginManifest } from '@/plugins/manifest/normalize';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { buildPluginContributionRegistry } from '@/plugins/projection/registry/normalize/package';
import { createStablePluginHttpHost } from '@/plugins/runtime/fetch/service';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { buildTargetActionInvocationRegistry } from './buildTargetActionRegistry';
import { createProductionPluginInvocationServiceOwners } from './services/production';

it('admits only the agent Session requester’s DataForSEO Account through the Action form', async () => {
    const pluginId = manifest.id;
    const localId = 'keywords/metrics';
    const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
    const kit = await createPluginTestkit({ manifest, module: { activate, activateAccount } });
    try {
        const handler = kit.registration('actions', localId);
        if (!handler) throw new Error('The keyword metrics Action did not activate');
        const accountRuntime = kit.registration('connectedAccountDescriptors', 'dataforseo');
        if (!accountRuntime?.materialize) throw new Error('The DataForSEO Account did not activate');
        const canonical = readCanonicalPluginManifest(manifest);
        if (!canonical) throw new Error('The authored manifest did not ingest');
        const [descriptor] = canonical.contributes.connectedAccountDescriptors;
        if (!descriptor) throw new Error('The Account descriptor is missing');
        const root = '/tmp/dataforseo-action-fixture';
        const loaded: LoadedPlugin = {
            pluginId, pluginRootPath: root, manifestPath: root + '/plugin.json', daemonEntryPath: root + '/daemon.js',
            devDaemonEntryPath: null, manifest: canonical,
            sourceSpec: { kind: 'path', locator: root, trustPolicy: 'local_trusted', installPolicy: 'link' },
        };
        const contributions = buildPluginContributionRegistry({ loadedPlugins: [loaded] });
        const source = { kind: 'path' as const };
        const contributes = createResolvedContributionRegistry({
            actions: contributions.actions.map(action => ({ ...action, provenance: 'external' as const, source })),
            activationTargets: [{ ...loaded, provenance: 'external', source }],
            occurrenceIdsByPluginId: { [pluginId]: occurrenceId },
        });

        const service = { pluginId, localId: descriptor.id };
        const account = { service, accountId: 'requester-dataforseo' };
        const foreign = { service, accountId: 'machine-custodian-dataforseo' };
        const authentication = descriptor.authentication;
        const revision = 'csr_abcdefghijklmnopqrstuv';
        const requesterProfile = QualifiedConnectedAccountProfileV4Schema.parse({
            ref: account, status: 'connected', authenticationModeId: authentication.defaultModeId,
            revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true,
            configurationRevision: null, kind: 'token', expiresAt: null, displayName: 'Requester', scopes: [],
        });
        const unexpected = async (): Promise<never> => { throw new Error('Unexpected Account boundary'); };
        const credentials = { get: vi.fn(async (key: string) => key === 'apiLogin' ? 'requester-login' : 'fixture-password') };
        const materialize = accountRuntime.materialize;
        const custody = createConnectedAccountPurposeBindingOwner({
            credentialOwnerAccountId: 'requester',
            store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
            selectTarget: unexpected,
            resolveTarget: createPurposeTargetResolver({
                available: true, resolveService: async () => ({ service, authentication }),
                listAccounts: async () => [requesterProfile],
            }),
            resolveCredentialRevision: async () => revision,
            materializeAccount: async ({ request, credentialRevisionBasis, signal }) => {
                if (request.kind !== 'httpHeaders') return unexpected();
                credentialRevisionBasis?.captureCredentialRevision(revision);
                return materialize(request, {
                    plugin: { id: pluginId, version: canonical.version },
                    contribution: { id: descriptor.id, qualifiedId: `${pluginId}/connectedAccountDescriptors/${descriptor.id}` },
                    surface: 'plugin', invokedAtMs: Date.now(), signal, services: createUnavailablePluginServices(),
                    account, credentials, configuration: { revision, values: {}, getSecret: async () => null,
                        target: { kind: 'account', account, modeId: authentication.defaultModeId } },
                }, { signal });
            },
            projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected,
        });
        let providerStatus = 200;
        const request = vi.fn<Parameters<typeof createStablePluginHttpHost>[0]['adapter']['request']>(async input => ({
            status: providerStatus, finalUrl: input.url, headers: {},
            body: new TextEncoder().encode(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [
                { items: [{ keyword: 'research', keyword_info: { search_volume: 40 } }] },
            ] }] })),
        }));
        const owners = createProductionPluginInvocationServiceOwners({
            connectedAccounts: custody,
            http: createStablePluginHttpHost({ adapter: { request, openWebSocket: unexpected } }),
        });
        const binding = { family: 'actions' as const, localId };
        const shared = {
            readMachineLocalDatabaseAgentLevel: async () => undefined,
            ...owners,
            contributes,
            readCurrentPluginOccurrenceId: () => occurrenceId,
            readCurrentPluginSourceCustody: () => ({ kind: 'managed' as const, immutableGenerationId: 'fixture-generation', installSource: 'localPath' as const }),
            resolveAuthorizationFacts: () => ({
                generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
                resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [],
            }),
            actionFormConnectedAccounts: custody,
        };
        const daemonTarget = buildTargetActionInvocationRegistry({ ...shared, targetActivationFacts: [], targetRegistrations: [] });
        const target = buildTargetActionInvocationRegistry({
            ...shared, executionRealm: 'account',
            targetActivationFacts: [{
                pluginId, pluginVersion: canonical.version, source: 'localPath', occurrenceId, host: 'daemon', platform: 'linux',
                occurredAtMs: 1, status: 'active', required: [binding], bound: [binding], diagnostics: [],
            }],
            targetRegistrations: [{ pluginId, occurrenceId, registration: { ...binding, value: handler } }],
        });
        try {
            const invocation = (credentialRef: typeof account) => ({
                pluginId, localId, surface: 'agent' as const, sessionId: 'requester-session', approvalContext: { runtimeAccountId: 'requester' },
                // A paid lookup asks the person first; here they agree.
                requestCurrentIntent: async (review: { fingerprint: string }) => ({ status: 'approved' as const, fingerprint: review.fingerprint }),
                input: { credentialRef, keywords: ['research'], locationCode: 2840, languageCode: 'en' },
            });
            const denied = await target.invoke(invocation(foreign));
            expect(denied).toMatchObject({ status: 'unavailable', code: 'plugin_action_form_connected_account_options_unavailable' });
            expect(credentials.get).not.toHaveBeenCalled();
            expect(request).not.toHaveBeenCalled();

            const refusedCustodianFallback = await daemonTarget.invoke(invocation(account));
            expect(refusedCustodianFallback).toMatchObject({ status: 'unavailable', code: 'plugin_action_handler_missing' });
            expect(credentials.get).not.toHaveBeenCalled();
            expect(request).not.toHaveBeenCalled();

            const result = await target.invoke(invocation(account));
            expect(result).toMatchObject({ status: 'executed', value: { keywords: [{ keyword: 'research', searchVolume: 40 }] } });
            expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                url: 'https://api.dataforseo.com/v3/dataforseo_labs/google/keyword_overview/live',
                headers: expect.objectContaining({ authorization: 'Basic ' + Buffer.from('requester-login:fixture-password').toString('base64') }),
            }), expect.anything());
            expect(JSON.stringify(result)).not.toContain('fixture-password');

            for (const [status, code] of [[401, 'reconnect_required'], [402, 'insufficient_balance'], [429, 'rate_limited']] as const) {
                providerStatus = status;
                request.mockClear();
                await expect(target.invoke(invocation(account))).resolves.toMatchObject({ status: 'failed', code });
                expect(request).toHaveBeenCalledOnce();
            }
        } finally { target.dispose(); daemonTarget.dispose(); }
    } finally { await kit.dispose(); }
});
