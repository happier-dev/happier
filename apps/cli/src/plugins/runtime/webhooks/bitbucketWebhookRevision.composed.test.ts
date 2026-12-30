import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import * as undici from 'undici';
import {
    AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1,
    AutomationEventActionHttpPathsV1,
    AutomationEventAdmitPlainHttpRequestV1Schema,
    AutomationEventStoredDefinitionsReadHttpRequestV1Schema,
    AutomationEventStoredDefinitionsReadResultV1Schema,
} from '@happier-dev/protocol/automations/event';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { PluginWebhookClaimResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/deliveryV1';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { executeContributedAction } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import type { PluginReloadController } from '@/plugins/runtime/reload/controller';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';
import { BITBUCKET_PLUGIN } from '../../../../../../packages/plugins/scm-bitbucket/src/manifest';
import { BITBUCKET_EVENT_ACTION_IDS } from '../../../../../../packages/plugins/scm-bitbucket/src/eventActionIds';
import { BITBUCKET_EVENT_LOCAL_ID, BITBUCKET_WEBHOOK_CONTRIBUTION_ID,
    BitbucketEventSourceConfigSchema } from '../../../../../../packages/plugins/scm-bitbucket/src/events';
import { accountRef } from '../../../../../../packages/plugins/scm-bitbucket/src/triage/source/testSupport';
import { executeWebhookHandlerV1 } from './pluginWebhookDaemonWorker';
import { processClaimedPluginWebhookDeliveryV1, type PluginWebhookDeliveryWorkerTransportV1 } from './webhookDeliveryWorker';

const runtime = vi.hoisted(() => ({ controller: undefined as PluginReloadController | undefined }));
vi.mock('@/plugins/runtime/reload/singleton', () => ({
    pluginReloadController: {
        tryAcquireRuntimeRegistry: () => runtime.controller?.tryAcquireRuntimeRegistry() ?? null,
    },
}));
vi.mock('@/plugins/installations/publisherProof', async original => ({
    ...await original<typeof import('@/plugins/installations/publisherProof')>(),
    createDefaultPluginInstallationPublisherHeader: async () => 'fixture-proof',
}));
vi.mock('socket.io-client', async original => ({
    ...await original<typeof import('socket.io-client')>(),
    io: () => createApiSessionSocketStub(),
}));
vi.mock('undici', async original => {
    const actual = await original<typeof import('undici')>();
    return { ...actual, fetch: vi.fn(actual.fetch) };
});

afterEach(() => {
    runtime.controller = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const homeOrigin = 'http://127.0.0.1:38017';
it('tries each source-owned Bitbucket account until one expands the delivered revision', async () => await runWithServerHttpBaseUrl(homeOrigin, async () => {
    const pluginId = BITBUCKET_PLUGIN.manifest.id;
    const machineId = 'webhook-machine';
    const repository = 'team/repo';
    const repositoryId = '{11111111-1111-4111-8111-111111111111}';
    const providerOrigin = 'https://api.bitbucket.org';
    const repositoryPath = `/2.0/repositories/${repository}`;
    const abbreviatedHead = 'a'.repeat(12);
    const exactHead = 'a'.repeat(40);
    const exactBase = 'b'.repeat(40);
    const revisionPath = `${repositoryPath}/commit/${abbreviatedHead}`;
    const endpointId = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
    const accountId = 'fixture-owner';
    const firstAccount = accountRef('source-account-a');
    const secondAccount = accountRef('source-account-b');
    const unusedAccount = accountRef('unused-account');
    const credentials = {
        token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.${randomUUID()}`,
        encryption: null,
    };
    const resolvedAccounts = new Set<string>();
    const materializations: string[] = [];
    const providerReads: Array<{ path: string; authorization: string | null }> = [];
    let delivering = false;

    const unexpected = async (): Promise<never> => { throw new Error('Unexpected account mutation'); };
    const knownAccounts = [firstAccount, secondAccount, unusedAccount];
    const providerCredentials = new Map(knownAccounts.map(account => [account.accountId, randomUUID()]));
    const authorizationFor = (id: string) => `Bearer ${providerCredentials.get(id)}`;
    const accounts = createConnectedAccountPurposeBindingOwner({
        store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
        selectTarget: unexpected,
        resolveTarget: async target => {
            if (target.kind !== 'account') return null;
            if (delivering) resolvedAccounts.add(target.account.accountId);
            if (delivering && target.account.accountId === firstAccount.accountId) {
                return null;
            }
            return knownAccounts.some(account => account.accountId === target.account.accountId)
                ? { account: target.account, displayName: target.account.accountId } : null;
        },
        projectTargetAccounts: async ({ target }) => ({
            status: 'complete', accounts: target.kind === 'account' ? [{
                account: target.account,
                displayName: target.account.accountId,
                state: 'connected',
                connectedAccountOrigins: [providerOrigin],
                connectedAccountBases: [providerOrigin],
            }] : [],
        }),
        assertTargetAccountMaterializable: async () => undefined,
        resolveCredentialRevision: async () => null,
        materializeAccount: async ({ account }) => {
            if (delivering) materializations.push(account.accountId);
            return { kind: 'httpHeaders', headers: { authorization: authorizationFor(account.accountId) } };
        },
    });
    const providerFetch: typeof undici.fetch = async (target, init) => {
        const url = new URL(String(target));
        if (url.origin !== providerOrigin) {
            if (url.pathname === '/v1/account/encryption/currentness') {
                return undici.Response.json(createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
            }
            return undici.Response.json({ features: {}, capabilities: {} });
        }
        const authorization = new undici.Headers(init?.headers).get('authorization');
        if (delivering) providerReads.push({ path: url.pathname, authorization });
        const allowed = delivering ? [secondAccount] : [firstAccount, secondAccount];
        if (!allowed.some(account => authorization === authorizationFor(account.accountId))) {
            return undici.Response.json({}, { status: 401 });
        }
        if (url.pathname === repositoryPath) {
            return undici.Response.json({ uuid: repositoryId, full_name: repository, is_private: true });
        }
        if (url.pathname === revisionPath) return undici.Response.json({ hash: exactHead });
        return undici.Response.json({}, { status: 404 });
    };
    vi.stubGlobal('fetch', providerFetch);
    vi.mocked(undici.fetch).mockImplementation(providerFetch);

    const bindings = [firstAccount, secondAccount].map((_, index) => ({
        v: 1 as const,
        automationId: `review-workflow-${index + 1}`,
        triggerId: AutomationTriggerIdSchema.parse(randomUUID()),
        triggerRevision: 1,
        triggerKind: 'pluginEvent' as const,
        eventRef: { pluginId, localId: BITBUCKET_EVENT_LOCAL_ID },
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(randomUUID()),
    }));
    let definitionPage: ReturnType<typeof AutomationEventStoredDefinitionsReadResultV1Schema.parse> | undefined;
    const leasedSourceReads: string[] = [];
    const admissionInputs: Array<ReturnType<typeof AutomationEventAdmitPlainHttpRequestV1Schema.parse>['input']> = [];
    const witness = { mode: 'plain' as const, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
    installAxiosRequestMethodAdapter();
    vi.spyOn(axios, 'get').mockImplementation(async target => {
        const path = new URL(String(target)).pathname;
        if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
        if (path === '/v2/changes') return { status: 200, data: { changes: [], nextCursor: 0 } };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
        return { status: 200, data: witness };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (target, data) => {
        const path = new URL(String(target)).pathname;
        if (path === AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1) {
            const read = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse(data);
            if (!definitionPage || definitionPage.kind !== 'page') throw new Error('Workflow definitions have not been saved');
            if (read.webhookInvocationReference) {
                leasedSourceReads.push(read.webhookInvocationReference.deliveryId);
                return { status: 200, data: { kind: 'unchanged', revision: definitionPage.revision,
                    scope: definitionPage.scope, eventDeclarationRelease: definitionPage.eventDeclarationRelease } };
            }
            return { status: 200, data: definitionPage };
        }
        if (path === AutomationEventActionHttpPathsV1['automation.event.admit']) {
            admissionInputs.push(AutomationEventAdmitPlainHttpRequestV1Schema.parse(data).input);
            return { status: 200, data: {
                results: bindings.map((_, index) => ({
                    kind: 'admitted', runId: `review-run-${index + 1}`, checkpointSafe: true,
                })),
                continuation: { kind: 'ready', accountCurrentness: {
                    mode: witness.mode, version: witness.version, contentKeyFingerprint: witness.contentKeyFingerprint,
                } },
            } };
        }
        return { status: 200, data: {} };
    });

    const pluginRoot = new URL('../../../../../../packages/plugins/scm-bitbucket/', import.meta.url);
    const packagedFiles = await Promise.all(BITBUCKET_PLUGIN.manifest.contributes.resources.flatMap(resource =>
        resource.path ? [readFile(new URL(resource.path, pluginRoot)).then(bytes => [resource.path, bytes] as const)] : [],
    ));
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{
            manifest: BITBUCKET_PLUGIN.manifest,
            files: { ...Object.fromEntries(packagedFiles), [BITBUCKET_PLUGIN.manifest.entrypoints!.daemon!]: 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate: BITBUCKET_PLUGIN.activate }),
        }],
        async resolveContributes(happyHomeDir) {
            return createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
            }));
        },
        runtimeOptions: {
            connectedAccounts: accounts,
            actionFormConnectedAccounts: accounts,
            scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() },
            resolveCurrentMachineId: () => machineId,
            resolveAuthenticatedAccountId: async () => accountId,
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_fixture_home', machineId }),
        },
    });
    runtime.controller = fixture.controller;
    const currentness = acquireRequesterAccountEncryptionCurrentness({
        accountId,
        token: credentials.token,
        serverBaseUrl: homeOrigin,
    });
    try {
        await currentness.read();
        const invokeFromApp = (localId: string, input: unknown) => executeContributedAction({
            runtimeRegistry: fixture.registry,
            actionId: `${pluginId}/${localId}`,
            input,
            approvalContext: { surface: 'ui', authority: 'present_user' },
            context: { surface: 'ui', invocationSurface: 'ui' },
        });
        const setupSource = async (credentialRef: typeof firstAccount) => {
            const setup = await invokeFromApp(BITBUCKET_EVENT_ACTION_IDS.setup, { credentialRef, repository });
            if (!setup.matched || !setup.result.ok) throw new Error('Expected Bitbucket repository setup');
            const source = setup.result.result as { sourceInstanceId: string; sourceConfig: unknown };
            return { ...source, sourceConfig: BitbucketEventSourceConfigSchema.parse(source.sourceConfig) };
        };
        const sources = [await setupSource(firstAccount), await setupSource(secondAccount)] as const;
        const [source] = sources;
        expect(sources.map(item => item.sourceInstanceId)).toEqual([source.sourceInstanceId, source.sourceInstanceId]);

        const materialization = fixture.registry.resolveCurrentPluginMaterializationRef?.(pluginId);
        if (!materialization) throw new Error('Bitbucket plugin was not materialized');
        const event = BITBUCKET_PLUGIN.manifest.contributes.events.find(item => item.id === BITBUCKET_EVENT_LOCAL_ID);
        if (!event || event.kind !== 'event') throw new Error('Missing Bitbucket lifecycle Event declaration');
        const version = BITBUCKET_PLUGIN.manifest.version;
        definitionPage = AutomationEventStoredDefinitionsReadResultV1Schema.parse({
            kind: 'page', revision: '1', nextCursor: null, scope: 'a'.repeat(43),
            eventDeclarationRelease: { release: { pluginId, version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}` },
            definitions: bindings.map((binding, index) => ({
                automationId: binding.automationId,
                triggerId: binding.triggerId,
                triggerRevision: binding.triggerRevision,
                eventRef: binding.eventRef,
                sourceSelectorId: binding.sourceSelectorId,
                sourceContractVersion: 1,
                payloadSchema: event.payloadSchema,
                observationTransport: {
                    kind: 'durablePush', webhookEndpointId: endpointId,
                    endpointMaterializationRef: materialization, observationStartsAt: 1,
                },
                storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: 'plain', binding, definition: {
                        v: 1,
                        sourceInstanceId: source.sourceInstanceId,
                        webhookRoutingSourceInstanceId: source.sourceInstanceId,
                        sourceConfig: sources[index]!.sourceConfig,
                        displayLabel: repository,
                        filter: null,
                        maximumObservationAgeMs: null,
                    },
                }),
            })),
        });

        const now = Date.now();
        const body = Buffer.from(JSON.stringify({
            accountId: unusedAccount.accountId,
            actor: { account_id: 'webhook-actor', nickname: 'actor' },
            repository: { uuid: repositoryId, full_name: repository },
            pullrequest: {
                id: 42, state: 'OPEN', author: { account_id: 'true-author', nickname: 'author' },
                source: { branch: { name: 'feature' }, commit: { hash: abbreviatedHead },
                    repository: { uuid: repositoryId, full_name: repository } },
                destination: { branch: { name: 'main' }, commit: { hash: exactBase },
                    repository: { uuid: repositoryId, full_name: repository } },
            },
        }));
        const parsed = PluginWebhookClaimResultV1Schema.parse({
            kind: 'delivery', deliveryId: 'delivery-1', pluginVersion: version,
            target: { materialization, machineInstallationId: 'installation-1' },
            endpoint: {
                webhookEndpointId: endpointId, revision: 1,
                webhookContribution: { pluginId, localId: BITBUCKET_WEBHOOK_CONTRIBUTION_ID },
                handlerActionLocalId: BITBUCKET_EVENT_ACTION_IDS.receive,
                sourceInstanceId: source.sourceInstanceId,
            },
            attempt: 1, replay: 0, receivedAtMs: now,
            envelope: { t: 'plain', v: {
                v: 1, receivedAtMs: now, contentType: 'application/json',
                headers: [{ name: 'x-event-key', value: 'pullrequest:push' }],
                rawBodyBytes: body.byteLength, rawBodyBase64: body.toString('base64'),
                verified: { verifier: 'bitbucket_hmac_sha256_v1', eventType: 'pullrequest:push',
                    providerDeliveryId: 'provider-1', credentialVersionId: 'credential-1' },
            } },
            lease: { leaseId: 'wh_lease_AAECAwQFBgcICQoLDA0ODw', revision: 1,
                firstClaimAtMs: now, expiresAtMs: now + 120_000, maxClaimUntilMs: now + 600_000 },
        });
        if (parsed.kind !== 'delivery') throw new Error('Expected a webhook claim');
        const fail = vi.fn<PluginWebhookDeliveryWorkerTransportV1['fail']>(async () => ({ kind: 'settled', state: 'queued' }));
        const complete = vi.fn<PluginWebhookDeliveryWorkerTransportV1['complete']>(async () => ({ kind: 'settled', state: 'succeeded' }));
        delivering = true;
        await processClaimedPluginWebhookDeliveryV1({
            claim: parsed,
            credentials,
            transport: {
                renew: async () => ({ kind: 'renewed', revision: 2, expiresAtMs: now + 120_000 }),
                complete,
                fail,
            },
            execute: (actionId, input, options) => executeWebhookHandlerV1(actionId, input, {
                ...options,
                target: parsed.target,
            }),
        });
        expect({
            adoptedSource: leasedSourceReads.includes(parsed.deliveryId),
            resolvedAccounts: [...resolvedAccounts],
            materializations,
            providerReads,
            deliveryFailure: fail.mock.calls.map(([call]) => call.result),
            deliveryCompleted: complete.mock.calls.length === 1,
        }).toEqual({
            adoptedSource: true,
            resolvedAccounts: [firstAccount.accountId, secondAccount.accountId],
            materializations: [secondAccount.accountId],
            providerReads: [{ path: revisionPath, authorization: authorizationFor(secondAccount.accountId) }],
            deliveryFailure: [],
            deliveryCompleted: true,
        });
        expect(admissionInputs).toHaveLength(1);
        expect(admissionInputs[0]).toMatchObject({ payload: { pullRequest: { headSha: exactHead } } });
        expect(admissionInputs[0]!.definitions.map(definition => definition.automationId).sort())
            .toEqual(bindings.map(binding => binding.automationId));
    } finally {
        await currentness.dispose();
        await fixture.dispose();
    }
}), 30_000);
