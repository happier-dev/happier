import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import { PluginError } from '@happier-dev/plugin-sdk';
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
import { createConnectedAccountPurposeBindingOwner, readUnavailableBindingReason } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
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
import { GITLAB_PLUGIN } from '../../../../../../packages/plugins/scm-gitlab/src/manifest';
import { GITLAB_EVENT_ACTION_IDS } from '../../../../../../packages/plugins/scm-gitlab/src/eventActionIds';
import { GITLAB_EVENT_LOCAL_IDS, GITLAB_WEBHOOK_CONTRIBUTION_ID, GitlabEventSourceConfigSchema } from '../../../../../../packages/plugins/scm-gitlab/src/events';
import { GITLAB_CONNECTED_ACCOUNT_PURPOSE } from '../../../../../../packages/plugins/scm-gitlab/src/triage/contribution';
import { GITLAB_TEST_ACCOUNT } from '../../../../../../packages/plugins/scm-gitlab/src/triage/testkit/gitlabTriage.test-support';
import { executeWebhookHandlerV1 } from './pluginWebhookDaemonWorker';
import { processClaimedPluginWebhookDeliveryV1, type PluginWebhookDeliveryWorkerTransportV1 } from './webhookDeliveryWorker';

const runtime = vi.hoisted(() => ({ controller: undefined as PluginReloadController | undefined }));
// Route the singleton to the isolated daemon's real published registry lease.
vi.mock('@/plugins/runtime/reload/singleton', () => ({
    pluginReloadController: {
        tryAcquireRuntimeRegistry: () => runtime.controller?.tryAcquireRuntimeRegistry() ?? null,
    },
}));
// The corresponding Home and installation signer are fixture peers.
vi.mock('@/plugins/installations/publisherProof', async original => ({
    ...await original<typeof import('@/plugins/installations/publisherProof')>(),
    createDefaultPluginInstallationPublisherHeader: async () => 'fixture-proof',
}));
// Home's authenticated channel is a fixture peer; its CLI observation owner stays real.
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
it.each(['saved-account', 'renamed-project', 'fallback-account', 'all-refused', 'removed-account', 'removed-during-read', 'withdrawn-use', 'push'] as const)(
    'dispatches a verified GitLab delivery with %s', async mode => await runWithServerHttpBaseUrl(homeOrigin, async () => {
    const account = GITLAB_TEST_ACCOUNT;
    const fallbackAccount = { ...account, accountId: 'other-saved-gitlab-account' };
    const forgedAccount = { ...account, accountId: 'unrelated-gitlab-account' };
    const savedAccounts = mode === 'fallback-account' ? [account, account, fallbackAccount]
        : mode === 'all-refused' ? [account, fallbackAccount] : [account];
    const inventory = [account, fallbackAccount, forgedAccount];
    const push = mode === 'push';
    const eventType = push ? 'Push Hook' : 'Merge Request Hook';
    const pluginId = GITLAB_PLUGIN.manifest.id;
    const machineId = 'webhook-machine';
    const baseUrl = 'https://10.44.0.17:9443/gitlab';
    const origin = new URL(baseUrl).origin;
    const repository = 'fixture/pantry';
    const deliveredRepository = mode === 'renamed-project' ? 'fixture/new-pantry' : repository;
    const projectPath = '/gitlab/api/v4/projects/fixture%2Fpantry';
    const versionsPath = `/gitlab/api/v4/projects/${encodeURIComponent(deliveredRepository)}/merge_requests/2/versions`;
    const head = 'b'.repeat(40);
    const base = 'a'.repeat(40);
    const endpointId = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
    const accountId = 'fixture-owner';
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.${randomUUID()}`, encryption: null };
    const providerCredential = randomUUID();
    const credentialsByAccount = new Map(inventory.map(candidate => [candidate.accountId,
        candidate === account ? providerCredential : randomUUID()]));
    const providerPaths: string[] = [];
    const versionReadAccounts: string[] = [];
    const materializedAccounts: string[] = [];
    let delivering = false;
    let readingAccount = false;
    const accountReads: Array<{ action: string; purpose: string; selected: boolean; refusal?: unknown }> = [];

    const unexpected = async (): Promise<never> => { throw new Error('Unexpected account mutation'); };
    const accounts = createConnectedAccountPurposeBindingOwner({
        store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
        selectTarget: unexpected,
        resolveTarget: async target => {
            if (delivering && (mode === 'removed-account' || (mode === 'removed-during-read' && readingAccount))) return null;
            const selected = target.kind === 'account'
                ? inventory.find(candidate => target.account.accountId === candidate.accountId) : undefined;
            return selected ? { account: selected, displayName: selected.accountId } : null;
        },
        projectTargetAccounts: async ({ target }) => ({ status: 'complete', accounts: inventory
            .filter(candidate => target.kind === 'account' && target.account.accountId === candidate.accountId)
            .map(candidate => ({
                account: candidate, displayName: candidate.accountId, state: 'connected',
                connectedAccountOrigins: [origin], connectedAccountBases: [baseUrl],
            })) }),
        assertTargetAccountMaterializable: async () => undefined,
        resolveCredentialRevision: async () => null,
        materializeAccount: async ({ account: selected }) => {
            if (delivering) materializedAccounts.push(selected.accountId);
            if (delivering && mode === 'withdrawn-use') {
                throw new PluginError({ code: 'connected_service_credential_reconnect_required', message: 'Reconnect the selected account' });
            }
            return { kind: 'httpHeaders', headers: { authorization: `Bearer ${credentialsByAccount.get(selected.accountId)}` } };
        },
    });
    const connectedAccounts = {
        ...accounts,
        async listAccounts(input: Parameters<typeof accounts.listAccounts>[0]) {
            const read: (typeof accountReads)[number] = {
                action: input.purpose.consumer.localId, purpose: input.purpose.purpose,
                selected: input.exactPurposeBindingSubjectId !== undefined,
            };
            accountReads.push(read);
            readingAccount = true;
            try {
                return await accounts.listAccounts(input);
            } catch (error) {
                const refusal = readUnavailableBindingReason(error);
                if (refusal !== undefined) read.refusal = refusal;
                throw error;
            } finally {
                readingAccount = false;
            }
        },
    };
    const providerFetch: typeof undici.fetch = async (target, init) => {
        const url = new URL(String(target));
        if (url.origin !== origin) {
            if (url.pathname === '/v1/account/encryption/currentness') {
                return undici.Response.json(createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
            }
            return undici.Response.json({ features: {}, capabilities: {} });
        }
        providerPaths.push(url.pathname);
        if (!new undici.Headers(init?.headers).get('authorization')) return undici.Response.json({}, { status: 401 });
        if (url.pathname === projectPath) return undici.Response.json({ id: 77, path_with_namespace: repository, visibility: 'private' });
        if (url.pathname === '/gitlab/api/v4/user') return undici.Response.json({ id: 15, username: 'reviewer' });
        if (url.pathname === versionsPath) {
            const authorization = new undici.Headers(init?.headers).get('authorization');
            const selected = inventory.find(candidate => authorization === `Bearer ${credentialsByAccount.get(candidate.accountId)}`);
            if (!selected) return undici.Response.json({}, { status: 401 });
            versionReadAccounts.push(selected.accountId);
            if ((mode === 'fallback-account' || mode === 'all-refused') && selected === account) {
                return undici.Response.json({}, { status: 403 });
            }
            if (mode === 'all-refused') return undici.Response.json({}, { status: 401 });
            return undici.Response.json([{ id: 1, head_commit_sha: head, start_commit_sha: base, base_commit_sha: base }]);
        }
        if (url.pathname.endsWith('/merge_requests') || url.pathname.endsWith('/issues')) return undici.Response.json([]);
        return undici.Response.json({}, { status: 404 });
    };
    vi.stubGlobal('fetch', providerFetch);
    vi.mocked(undici.fetch).mockImplementation(providerFetch);
    const bindings = savedAccounts.map((_, index) => ({
        v: 1 as const, automationId: `workflow-${index}`,
        triggerId: AutomationTriggerIdSchema.parse(`00000000-0000-4000-8000-00000000000${index + 1}`),
        triggerRevision: 1, triggerKind: 'pluginEvent' as const,
        eventRef: { pluginId, localId: push ? GITLAB_EVENT_LOCAL_IDS.push : GITLAB_EVENT_LOCAL_IDS.pullRequestLifecycle },
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(randomUUID()),
    }));
    const [binding] = bindings;
    if (!binding) throw new Error('Expected at least one saved definition');

    let definitionPage: ReturnType<typeof AutomationEventStoredDefinitionsReadResultV1Schema.parse> | undefined;
    const leasedSourceReads: string[] = [];
    const homePaths: string[] = [];
    const admissionInputs: unknown[] = [];
    const witness = { mode: 'plain' as const, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
    installAxiosRequestMethodAdapter();
    vi.spyOn(axios, 'get').mockImplementation(async target => {
        const path = new URL(String(target)).pathname;
        homePaths.push(path);
        if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
        if (path === '/v2/changes') return { status: 200, data: { changes: [], nextCursor: 0 } };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
        return { status: 200, data: witness };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (target, data) => {
        const path = new URL(String(target)).pathname;
        homePaths.push(path);
        if (path === AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1) {
            const read = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse(data);
            if (!definitionPage || definitionPage.kind !== 'page') throw new Error('Workflow definition has not been saved');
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
                results: bindings.map((_, index) => ({ kind: 'admitted', runId: `workflow-run-${index}`, checkpointSafe: true })),
                continuation: { kind: 'ready', accountCurrentness: {
                    mode: witness.mode, version: witness.version, contentKeyFingerprint: witness.contentKeyFingerprint,
                } },
            } };
        }
        return { status: 200, data: {} };
    });

    const pluginRoot = new URL('../../../../../../packages/plugins/scm-gitlab/', import.meta.url);
    const packagedFiles = await Promise.all(GITLAB_PLUGIN.manifest.contributes.resources.flatMap(resource =>
        resource.path ? [readFile(new URL(resource.path, pluginRoot)).then(bytes => [resource.path, bytes] as const)] : [],
    ));
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{
            manifest: GITLAB_PLUGIN.manifest,
            files: { ...Object.fromEntries(packagedFiles), [GITLAB_PLUGIN.manifest.entrypoints!.daemon!]: 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate: GITLAB_PLUGIN.activate }),
        }],
        async resolveContributes(happyHomeDir) {
            return createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
            }));
        },
        runtimeOptions: {
            connectedAccounts, actionFormConnectedAccounts: accounts,
            scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() },
            resolveCurrentMachineId: () => machineId,
            resolveAuthenticatedAccountId: async () => accountId,
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_fixture_home', machineId }),
        },
    });
    runtime.controller = fixture.controller;
    const currentness = acquireRequesterAccountEncryptionCurrentness({
        accountId, token: credentials.token, serverBaseUrl: homeOrigin,
    });
    try {
        await currentness.read();
        const invokeFromApp = (localId: string, input: unknown) => executeContributedAction({
            runtimeRegistry: fixture.registry, actionId: `${pluginId}/${localId}`, input,
            approvalContext: { surface: 'ui', authority: 'present_user' },
            context: { surface: 'ui', invocationSurface: 'ui' },
        });
        const sources = [];
        for (const credentialRef of savedAccounts) {
            const setup = await invokeFromApp(GITLAB_EVENT_ACTION_IDS.setup, { credentialRef, baseUrl, repository });
            expect(setup).toMatchObject({ matched: true, result: { ok: true } });
            if (!setup.matched || !setup.result.ok) throw new Error('Expected GitLab repository setup');
            const source = setup.result.result as { sourceInstanceId: string; sourceConfig: unknown };
            sources.push({ sourceInstanceId: source.sourceInstanceId, sourceConfig: GitlabEventSourceConfigSchema.parse(source.sourceConfig) });
        }
        const [source] = sources;
        if (!source) throw new Error('Expected a saved GitLab source');

        expect(providerPaths).toContain(projectPath);
        expect(accountReads).toContainEqual({
            action: GITLAB_EVENT_ACTION_IDS.setup, purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE, selected: true,
        });

        const materialization = fixture.registry.resolveCurrentPluginMaterializationRef?.(pluginId);
        if (!materialization) throw new Error('GitLab plugin was not materialized');
        const event = GITLAB_PLUGIN.manifest.contributes.events.find(item => item.id === binding.eventRef.localId);
        if (!event || event.kind !== 'event') throw new Error('Missing GitLab lifecycle Event declaration');
        const version = GITLAB_PLUGIN.manifest.version;
        definitionPage = AutomationEventStoredDefinitionsReadResultV1Schema.parse({
            kind: 'page', revision: '1', nextCursor: null, scope: 'a'.repeat(43),
            eventDeclarationRelease: { release: { pluginId, version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}` },
            definitions: bindings.map((binding, index) => ({
                automationId: binding.automationId, triggerId: binding.triggerId, triggerRevision: binding.triggerRevision,
                eventRef: binding.eventRef, sourceSelectorId: binding.sourceSelectorId, sourceContractVersion: 1,
                payloadSchema: event.payloadSchema,
                observationTransport: {
                    kind: 'durablePush', webhookEndpointId: endpointId,
                    endpointMaterializationRef: materialization, observationStartsAt: 1,
                },
                storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: 'plain', binding, definition: { v: 1, sourceInstanceId: source.sourceInstanceId,
                        webhookRoutingSourceInstanceId: source.sourceInstanceId, sourceConfig: sources[index]!.sourceConfig,
                        displayLabel: repository, filter: null, maximumObservationAgeMs: null },
                }),
            })),
        });

        const now = Date.now();
        const project = { id: 77, path_with_namespace: deliveredRepository };
        const body = Buffer.from(JSON.stringify(push ? {
            project, ref: 'refs/heads/main', before: base, after: head,
        } : {
            project, user: { id: 15, username: 'reviewer' }, credentialRef: forgedAccount,
            object_attributes: {
                id: 123, iid: 2, action: 'update', state: 'opened', author_id: 15,
                source_project_id: 77, target_project_id: 77, source_branch: 'feature', target_branch: 'main',
                source: { id: 77, path_with_namespace: deliveredRepository }, last_commit: { id: head }, oldrev: base,
            },
        }));
        const claim = {
            kind: 'delivery', deliveryId: 'delivery-1', pluginVersion: version,
            target: { materialization, machineInstallationId: 'installation-1' },
            endpoint: {
                webhookEndpointId: endpointId, revision: 1,
                webhookContribution: { pluginId, localId: GITLAB_WEBHOOK_CONTRIBUTION_ID },
                handlerActionLocalId: GITLAB_EVENT_ACTION_IDS.webhook, sourceInstanceId: source.sourceInstanceId,
            },
            attempt: 1, replay: 0, receivedAtMs: now,
            envelope: { t: 'plain', v: {
                v: 1, receivedAtMs: now, contentType: 'application/json',
                headers: [{ name: 'x-gitlab-event', value: eventType }],
                rawBodyBytes: body.byteLength, rawBodyBase64: body.toString('base64'),
                verified: { verifier: 'gitlab_token_v1', eventType,
                    providerDeliveryId: 'provider-1', credentialVersionId: 'credential-1' },
            } },
            lease: { leaseId: 'wh_lease_AAECAwQFBgcICQoLDA0ODw', revision: 1,
                firstClaimAtMs: now, expiresAtMs: now + 120_000, maxClaimUntilMs: now + 600_000 },
        };
        // Home keeps only the verified event header in the stored delivery.
        expect(PluginWebhookClaimResultV1Schema.safeParse({ ...claim, envelope: { ...claim.envelope, v: {
            ...claim.envelope.v, headers: [{ name: 'x-happier-account', value: forgedAccount.accountId }],
        } } }).success).toBe(false);
        const parsed = PluginWebhookClaimResultV1Schema.parse(claim);
        if (parsed.kind !== 'delivery') throw new Error('Expected a webhook claim');
        const fail = vi.fn<PluginWebhookDeliveryWorkerTransportV1['fail']>(async () => ({ kind: 'settled', state: 'queued' }));
        const complete = vi.fn<PluginWebhookDeliveryWorkerTransportV1['complete']>(async () => ({ kind: 'settled', state: 'succeeded' }));
        accountReads.length = 0;
        homePaths.length = 0;
        providerPaths.length = 0;
        delivering = true;
        await processClaimedPluginWebhookDeliveryV1({
            claim: parsed, credentials,
            transport: {
                renew: async () => ({ kind: 'renewed', revision: 2, expiresAtMs: now + 120_000 }),
                complete,
                fail,
            },
            execute: (actionId, input, options) => executeWebhookHandlerV1(actionId, input, { ...options, target: parsed.target }),
        });
        expect(leasedSourceReads).toContain(parsed.deliveryId);
        if (mode === 'withdrawn-use' || mode === 'removed-account' || mode === 'removed-during-read' || mode === 'all-refused') {
            const code = mode === 'withdrawn-use' ? 'connected_service_credential_reconnect_required'
                : mode === 'removed-account' ? 'plugin_action_form_connected_account_options_unavailable'
                    : mode === 'removed-during-read' ? 'plugin_connected_account_binding_unavailable' : 'forbidden';
            const attempted = mode === 'all-refused' ? [account.accountId, fallbackAccount.accountId]
                : mode === 'withdrawn-use' ? [account.accountId] : [];
            expect(materializedAccounts).toEqual(attempted);
            expect(versionReadAccounts).toEqual(mode === 'all-refused' ? attempted : []);
            if (mode === 'removed-during-read') expect(accountReads[0]?.refusal).toBe('target_unavailable');
            expect(fail.mock.calls.map(([call]) => call.result)).toEqual([{ kind: 'retry', code }]);
            expect(complete).not.toHaveBeenCalled();
            expect(admissionInputs).toEqual([]);
        } else {
            if (mode === 'renamed-project') expect(providerPaths).toEqual([versionsPath]);
            const used = push ? [] : mode === 'fallback-account'
                ? [account.accountId, fallbackAccount.accountId] : [account.accountId];
            expect({ materializedAccounts, versionReadAccounts }, `Home routes: ${homePaths.join(', ')}`)
                .toEqual({ materializedAccounts: used, versionReadAccounts: used });
            expect(accountReads.every(read => read.selected && read.action === GITLAB_EVENT_ACTION_IDS.webhookVersionRead
                && read.purpose === GITLAB_CONNECTED_ACCOUNT_PURPOSE)).toBe(true);
            expect(accountReads.length > 0).toBe(!push);
            expect(fail).not.toHaveBeenCalled();
            expect(complete).toHaveBeenCalledOnce();
            expect(admissionInputs).toEqual([expect.objectContaining({
                definitions: bindings.map(({ automationId, triggerId, triggerRevision, sourceSelectorId }) =>
                    ({ automationId, triggerId, triggerRevision, sourceSelectorId })),
                ...(push ? {} : { payload: expect.objectContaining({ reviewTarget: expect.objectContaining({
                    occurrenceNativeRevision: head,
                    comparisonSource: expect.objectContaining({ locator: expect.objectContaining({ baseOid: base, headOid: head }) }),
                }) }) }),
            })]);
        }
    } finally {
        await currentness.dispose();
        await fixture.dispose();
    }
}), 30_000);
