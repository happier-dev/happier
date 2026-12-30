import { generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPurposeTargetResolver } from '@happier-dev/cli-common/connectedAccounts';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { createInMemoryAccountCollection, type PluginAccountCollectionForDefinition } from '@happier-dev/plugin-sdk/collections';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { QualifiedConnectedAccountProfileV4Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { describeApprovalRequestFields, projectTargetActionApprovalInput, resolveApprovalRequestApproveAdmission, resolveTargetActionConfirmationPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';

import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';

import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import axios from '@/api/client/credentialAxios';
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { readCanonicalPluginManifest } from '@/plugins/manifest/normalize';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { buildPluginContributionRegistry } from '@/plugins/projection/registry/normalize/package';
import { createStablePluginHttpHost } from '@/plugins/runtime/fetch/service';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createDefaultPluginAccessScopeRegistry } from '@/plugins/store/install/accessScopeRegistry';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { crawlSite } from '../../../../../../packages/plugins/seo/src/crawler';
import { createCrawlRecord, persistMachineCrawl } from '../../../../../../packages/plugins/seo/src/crawlRepository';
import { seoDatabase } from '../../../../../../packages/plugins/seo/src/database';
import { GSC_API_ORIGIN, GSC_PURPOSE, GSC_SERVICE, GSC_TOKEN_ORIGIN } from '../../../../../../packages/plugins/seo/src/gscAccount';
import { activate as activateSeo, PLUGIN_MANIFEST as seoManifest } from '../../../../../../packages/plugins/seo/src/manifest';
import { SEO_ACTION_IDS } from '../../../../../../packages/plugins/seo/src/seoActionIds';
import { sites } from '../../../../../../packages/plugins/seo/src/sites';
import { activate as activateSocialAuthentication, connectedAccounts } from '../../../../../../packages/plugins/social/src/accounts';
import { SOCIAL_ACTIONS, SOCIAL_PURPOSE } from '../../../../../../packages/plugins/social/src/actionIds';
import { activate as activateSocial, PLUGIN_MANIFEST as socialManifest } from '../../../../../../packages/plugins/social/src/manifest';
import { socialAccountActions } from '../../../../../../packages/plugins/social/src/socialAccountActions';
import { activateAccount as activateSocialAccount } from '../../../../../../packages/plugins/social/src/socialAccountRuntime';
import { resolveDraft } from '../../../../../../packages/plugins/social/src/postDraft';
import { scheduledPosts } from '../../../../../../packages/plugins/social/src/postRecords';
import { X_API } from '../../../../../../packages/plugins/social/src/providers/x';
import { createCaptureSqliteFixture } from '../../../../../../packages/plugins/telemetry/src/testing/sqlite';
import { buildTargetActionInvocationRegistry } from './buildTargetActionRegistry';
import type { TargetActionCurrentIntentRequest } from './actionExecutor';
import { projectContributedActionFailure } from './actions/contributedActionFailure';
import { createProductionPluginInvocationServiceOwners } from './services/production';

const requester = 'session-requester';
const custodian = 'daemon-custodian';
const machine = { machineId: 'serving-machine', installationId: 'serving-installation' };
const sharedProfileId = 'provider-account';
const date = '2026-11-03';
const activateSocialAccountArtifact: NonNullable<TestkitOptions['module']['activateAccount']> = (api, target) => {
    if (target?.artifactId === socialAccountActions[SOCIAL_ACTIONS.publish].execution.account.artifactId) {
        return activateSocialAccount(api, target);
    }
    if (target?.artifactId === connectedAccounts.x.declaration.authentication.account.artifactId) {
        return activateSocialAuthentication(api);
    }
    throw new Error(`Unexpected Social Account artifact: ${target?.artifactId}`);
};
const socialPublish = {
    manifest: socialManifest, activate: activateSocial, localId: SOCIAL_ACTIONS.publish,
    accountAction: { activateAccount: activateSocialAccountArtifact, computerActionId: SOCIAL_ACTIONS.publishOnComputer },
    serviceId: 'x', purpose: SOCIAL_PURPOSE,
};
const unexpected = async (): Promise<never> => { throw new Error('Unexpected fixture boundary'); };
const disposals: Array<() => void | Promise<void>> = [];
afterEach(async () => {
    while (disposals.length) await disposals.pop()!();
});

type TestkitOptions = Parameters<typeof createPluginTestkit>[0];
type ProductionOwners = NonNullable<Parameters<typeof createProductionPluginInvocationServiceOwners>[0]>;
type ProviderRequest = Parameters<typeof createStablePluginHttpHost>[0]['adapter']['request'];

function accountCollectionFixture(options: Parameters<typeof createInMemoryAccountCollection>[0],
    row?: Readonly<Record<string, JsonValue>>): PluginAccountStorageScope {
    const { collection, control } = createInMemoryAccountCollection(options);
    if (row) control.seed(row);
    return accountStorageFixture(definition => {
        if (!Object.is(definition, options.definition)) throw new Error(`Unexpected Collection: ${definition.id}`);
        return { ...collection, put: unexpected };
    });
}

/** Account storage with only the Collection operations a case needs. */
function accountStorageFixture(open: (definition: Parameters<PluginAccountStorageScope['collection']>[0]) => object): PluginAccountStorageScope {
    return {
        get kv(): never { throw new Error('Expected Account Collection storage'); },
        collection(definition) {
            // The schema-backed test adapter erases the checked declaration's type.
            return open(definition) as unknown as PluginAccountCollectionForDefinition<typeof definition>;
        },
    };
}

async function actionFixture(options: {
    manifest: TestkitOptions['manifest'];
    activate: NonNullable<TestkitOptions['module']['activate']>;
    localId: string;
    accountAction?: {
        activateAccount: NonNullable<TestkitOptions['module']['activateAccount']>;
        computerActionId: string;
    };
    serviceId: string;
    purpose: string;
    additionalProfileId?: string;
    authenticationModeId?: string;
    surface?: 'plugin';
    requesterHome?: SavedSecretOperationContextV1;
    inputWithoutAccount?: JsonValue;
    input: (account: { service: { pluginId: string; localId: string }; accountId: string }) => JsonValue;
    secrets: (owner: string, accountId: string) => Readonly<Record<string, string>>;
    request: ProviderRequest;
    onAsk?: (request: TargetActionApprovalRequestV1) => void;
    storage: Pick<ProductionOwners, 'accountStorage' | 'daemonDatabase'>;
}) {
    const { manifest, activate, localId, serviceId, purpose, accountAction } = options;
    const pluginId = manifest.id;
    const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
    const kit = await createPluginTestkit({ manifest, module: { activate, ...(accountAction && { activateAccount: accountAction.activateAccount }) } });
    disposals.push(() => kit.dispose());
    const materialize = kit.registration('connectedAccountDescriptors', serviceId)?.materialize;
    const canonical = readCanonicalPluginManifest(manifest);
    const descriptor = canonical?.contributes.connectedAccountDescriptors.find(entry => entry.id === serviceId);
    const access = [...canonical?.hostAccess?.required ?? [], ...canonical?.hostAccess?.optional ?? []].find(entry => entry.id === purpose);
    if (!materialize || !canonical || !descriptor || !access) {
        throw new Error('The authored Action and Connected Account must activate');
    }
    const materializeRegisteredAccount = materialize;

    const root = '/tmp/growth-pack-action-fixture';
    const source = { kind: 'path' as const };
    const loaded: LoadedPlugin = {
        pluginId, pluginRootPath: root, manifestPath: root + '/plugin.json', daemonEntryPath: root + '/daemon.js',
        devDaemonEntryPath: null, manifest: canonical,
        sourceSpec: { kind: 'path', locator: root, trustPolicy: 'local_trusted', installPolicy: 'link' },
    };
    const contributions = buildPluginContributionRegistry({ loadedPlugins: [loaded] });
    const contributes = createResolvedContributionRegistry({
        actions: contributions.actions.map(action => ({ ...action, provenance: 'external' as const, source })),
        activationTargets: [{ ...loaded, provenance: 'external', source }],
        occurrenceIdsByPluginId: { [pluginId]: occurrenceId },
    });
    const optionalAccess = createDefaultPluginAccessScopeRegistry().createSelection({
        pluginId, accessId: access.id, capability: access.capability, scope: access.scope, selectedAtMs: 1,
    });
    const service = { pluginId, localId: serviceId };
    const account = { service, accountId: sharedProfileId };
    const foreign = { service, accountId: 'custodian-only-profile' };
    const additional = options.additionalProfileId ? { service, accountId: options.additionalProfileId } : null;
    const authentication = descriptor.authentication;
    const modeId = options.authenticationModeId ?? authentication.defaultModeId;
    const revision = 'csr_abcdefghijklmnopqrstuv';
    const request = vi.fn<ProviderRequest>(options.request);
    const materialized = vi.fn<(owner: string) => void>();
    const reviews: TargetActionCurrentIntentRequest[] = [];
    const http = createStablePluginHttpHost({ adapter: { request, openWebSocket: unexpected } });

    type TargetRegistry = ReturnType<typeof buildTargetActionInvocationRegistry>;
    function targetFor(owner: string, accounts: readonly (typeof account)[], accountAccess = true,
        computer?: TargetRegistry): TargetRegistry {
        const targetId = accountAction && !computer ? accountAction.computerActionId : localId;
        const binding = { family: 'actions' as const, localId: targetId };
        const handler = kit.registration('actions', targetId);
        if (!handler) throw new Error(`The authored Action did not activate: ${targetId}`);

        const custody = createConnectedAccountPurposeBindingOwner({
            credentialOwnerAccountId: owner,
            store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
            selectTarget: unexpected,
            resolveTarget: createPurposeTargetResolver({
                available: true, resolveService: async () => ({ service, authentication }),
                listAccounts: async () => accounts.map(ref => QualifiedConnectedAccountProfileV4Schema.parse({
                    ref, status: 'connected', authenticationModeId: modeId,
                    revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true,
                    configurationRevision: null, kind: 'token', expiresAt: null, displayName: owner, scopes: [],
                })),
            }),
            resolveCredentialRevision: async () => revision,
            materializeAccount: async ({ account, request: material, credentialRevisionBasis, signal }) => {
                materialized(owner);
                credentialRevisionBasis?.captureCredentialRevision(revision);
                const secrets = options.secrets(owner, account.accountId);
                const credentialContext = {
                    signal, credentials: { get: async (key: string) => secrets[key] ?? null },
                    configuration: { target: { kind: 'account', service, accountId: account.accountId, modeId } },
                    services: { http: { request } },
                };
                // The fixture's context holds only what these descriptors read.
                return materializeRegisteredAccount(material, credentialContext as unknown as Parameters<typeof materializeRegisteredAccount>[1], { signal });
            },
            projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected,
        });
        const target = buildTargetActionInvocationRegistry({
            ...createProductionPluginInvocationServiceOwners({
                ...options.storage, connectedAccounts: custody, http, storagePaths: resolvePluginStorePaths({ happyHomeDir: root }),
                filesystemRoots: { workspace: root, pluginData: root, projects: new Map() },
                // The fixture transport carries the Account handler's admitted child to the Computer registry.
                ...(computer ? { invokeContributedAction: unexpected, actionExecutor: { async execute(actionId, operands, context) {
                    const child = ActionInvokeInputSchema.parse(operands);
                    expect(actionId).toBe(ACTION_INVOKE_ACTION_ID_V1);
                    expect(child.action).toEqual({ pluginId, localId: accountAction?.computerActionId });
                    if (!context) throw new Error('Expected the child Action’s admission');
                    expect(context.actionCaller).toMatchObject({ kind: 'plugin', pluginId, contributionLocalId: localId });
                    expect(context.machineAdmission).toMatchObject({ actorAccountId: requester, custodianAccountId: custodian });
                    const result = await computer.invoke({ ...child.action, input: child.input, surface: 'plugin',
                        ...(typeof context.defaultSessionId === 'string' ? { sessionId: context.defaultSessionId } : {}),
                        approvalContext: context, signal: context.signal });
                    if (result.status === 'executed') return { ok: true, result: result.value };
                    if (result.status === 'deferred') throw new Error('The Computer Action must not Ask again');
                    return projectContributedActionFailure({ ...result, errorCode: result.code, error: result.message });
                } } } : {}),
            }),
            readMachineLocalDatabaseAgentLevel: async () => undefined,
            contributes,
            ...(computer ? { executionRealm: 'account' as const } : {}),
            readCurrentPluginOccurrenceId: () => occurrenceId,
            readCurrentPluginSourceCustody: () => ({
                kind: 'managed', immutableGenerationId: 'fixture-generation', installSource: 'localPath',
            }),
            resolveAuthorizationFacts: () => ({
                generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
                resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [],
            }),
            ...(accountAccess ? { resolveOptionalAccess: () => [optionalAccess], actionFormConnectedAccounts: custody } : {}),
            targetActivationFacts: [{
                pluginId, pluginVersion: canonical!.version, source: 'localPath', occurrenceId, host: 'daemon', platform: 'linux',
                occurredAtMs: 1, status: 'active', required: [binding], bound: [binding], diagnostics: [],
            }],
            targetRegistrations: [{ pluginId, occurrenceId, registration: { ...binding, value: handler } }],
        });
        disposals.push(() => target.dispose());
        return target;
    }

    function targetForCustody(owner: string, accounts: readonly (typeof account)[], accountAccess = true) {
        const computer = accountAction ? targetFor(owner, accounts, accountAccess) : undefined;
        return targetFor(owner, accounts, accountAccess, computer);
    }

    // Both transport endpoints can dispatch real handlers and hold the same provider profile ID.
    // The host must refuse the custodian inventory even when that reference resolves there.
    const requesterTarget = targetForCustody(requester, additional ? [account, additional] : [account]);
    const daemonTarget = targetForCustody(custodian, [account, foreign]);
    const surface = options.surface ?? 'agent';
    const invoke = (target: typeof requesterTarget, selected: typeof account, input = options.input(selected)) => target.invoke({
        pluginId, localId, surface, sessionId: 'requester-session',
        ...(options.requesterHome ? { requesterAccount: options.requesterHome } : {}),
        approvalContext: {
            surface,
            runtimeAccountId: custodian,
            machineAdmission: { ...machine, actorAccountId: requester, custodianAccountId: custodian, role: 'use', encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => true,
        },
        requestCurrentIntent: async review => {
            reviews.push(review);
            if (options.additionalProfileId) expect(request).not.toHaveBeenCalled();
            const onAsk = options.onAsk;
            if (onAsk) {
                const artifactId = randomUUID();
                let retained: TargetActionApprovalRequestV1 | null = null;
                return createTargetActionCurrentIntentAdapter({
                    create: async (open, onReady) => {
                        expect(request).not.toHaveBeenCalled();
                        onAsk(open);
                        retained = open;
                        onReady?.({ artifactId, request: open });
                        setImmediate(() => {
                            const decidedAtMs = Date.now();
                            const approved = { ...open, status: 'approved', updatedAtMs: decidedAtMs,
                                decision: { kind: 'approve', decidedAtMs } } satisfies TargetActionApprovalRequestV1;
                            retained = approved;
                            void getSharedBlockingApprovalCoordinator().resolveBlockingDecision({
                                artifactId, request: approved, decision: 'approve', decisionAuthority: 'present_user',
                            });
                        });
                        return { artifactId };
                    },
                    read: async () => retained,
                    update: async ({ request: next }) => {
                        if (!retained) throw new Error('Missing approval');
                        const transition = admitTargetActionApprovalTransition(retained, next);
                        if (transition.ok) retained = next;
                        return transition;
                    },
                })({ ...review, approvalInputCustody: 'live_only' });
            }
            return { status: 'approved', fingerprint: review.fingerprint };
        },
        input,
    });
    const expectRefusal = async (result: ReturnType<typeof invoke>) => {
        await expect(result).resolves.toMatchObject({
            status: 'failed', code: 'plugin_action_form_connected_account_options_unavailable',
        });
        expect(materialized).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
    };
    return {
        request, materialized, reviews,
        invokeOwn: () => invoke(requesterTarget, account),
        invokeWithoutAccount: () => invoke(targetForCustody(requester, [], false), account, options.inputWithoutAccount),
        refuseForeign: () => expectRefusal(invoke(requesterTarget, foreign)),
        refuseDaemonFallback: () => expectRefusal(invoke(daemonTarget, account)),
    };
}

function providerResponse(url: string, status: number, body: JsonValue) {
    return { status, finalUrl: url, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
}

function requesterMachineHistory() {
    const requesterHome = createInvocationSavedSecretOperationContextV1({
        serverHttpBaseUrl: 'https://requester-home.example', credentials: { token: 'requester-token', encryption: null },
        snapshot: null, isCurrent: async () => true,
    });
    const placementRead = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
        placement: { revision: 1, placement: { kind: 'machine', machineId: machine.machineId } },
    } });
    disposals.push(() => { placementRead.mockRestore(); });
    return { requesterHome, placementRead };
}

describe('Growth Pack Agent Session Connected Account custody', () => {
    it('runs Search Console reports only with the requesting person’s service account', async () => {
        const sqlite = createCaptureSqliteFixture();
        disposals.push(sqlite.close);
        await sqlite.db.transaction(async transaction => {
            for (const migration of seoDatabase.migrations) await migration.up(transaction);
        });
        const { privateKey, publicKey } = generateKeyPairSync('rsa', {
            modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
            publicKeyEncoding: { type: 'spki', format: 'pem' },
        });
        const property = 'https://example.test/';
        const analyticsUrl = GSC_API_ORIGIN + '/webmasters/v3/sites/' + encodeURIComponent(property) + '/searchAnalytics/query';
        const email = (owner: string) => owner + '@example.test';
        const token = 'requester-search-console-access-token';
        const get = async () => ({
            rowId: 'site', revision: 1, value: {
                id: 'site', displayName: 'Example', baseUrl: property, homeMachineId: machine.machineId,
                serverId: 'server', environmentId: null, gscProperty: property, gscConnectedAccountId: sharedProfileId,
                noSitemapPageLimit: 100, createdAt: 1, updatedAt: 1,
            },
        });
        const fixture = await actionFixture({
            manifest: seoManifest, activate: activateSeo, localId: SEO_ACTION_IDS.gscReportLocal,
            serviceId: GSC_SERVICE, purpose: GSC_PURPOSE, authenticationModeId: 'service-account',
            surface: 'plugin', requesterHome: requesterMachineHistory().requesterHome,
            input: connectedAccount => ({ siteId: 'site', connectedAccount, device: 'desktop', startDate: date, endDate: date }),
            secrets: owner => ({ client_email: email(owner), private_key: privateKey }),
            request: async ({ url, body }) => {
                if (url === GSC_TOKEN_ORIGIN + '/token') {
                    const assertion = new URLSearchParams(new TextDecoder().decode(body)).get('assertion');
                    const [header, claims, signature] = assertion?.split('.') ?? [];
                    expect(verify('RSA-SHA256', Buffer.from(header + '.' + claims), publicKey, Buffer.from(signature!, 'base64url'))).toBe(true);
                    return providerResponse(url, 200, { access_token: token });
                }
                expect(url).toBe(analyticsUrl);
                return providerResponse(url, 200, { rows: [{ keys: [date], clicks: 4, impressions: 20, ctr: 0.2, position: 7 }] });
            },
            storage: {
                // Persistence is a fixture boundary. The real report queries the migrated SQLite database.
                accountStorage: { bind: () => accountStorageFixture(() => ({ get })) },
                daemonDatabase: { bind: () => ({ database: async () => sqlite.db,
                    databaseExists: async () => true,
                    acquireDatabase: async () => ({ database: sqlite.db, close: async () => {} }),
                }) },
            },
        });
        await fixture.refuseForeign();
        const result = await fixture.invokeOwn();
        expect(result.status, result.status === 'failed' ? result.code : undefined).toBe('executed');
        expect(result).toMatchObject({ status: 'executed', value: { daily: [{ date, clicks: 4, impressions: 20 }] } });
        expect(fixture.materialized.mock.calls).toEqual([[requester]]);
        expect(fixture.request).toHaveBeenCalledTimes(2);
        const assertion = new URLSearchParams(new TextDecoder().decode(fixture.request.mock.calls[0]![0].body)).get('assertion')!;
        expect(JSON.parse(Buffer.from(assertion.split('.')[1]!, 'base64url').toString())).toMatchObject({ iss: email(requester) });
        expect(fixture.request).toHaveBeenLastCalledWith(expect.objectContaining({
            url: analyticsUrl, headers: expect.objectContaining({ authorization: 'Bearer ' + token }),
        }), expect.anything());
        for (const secret of [privateKey.trim(), token, assertion]) {
            expect(JSON.stringify(result)).not.toContain(JSON.stringify(secret).slice(1, -1));
        }

        fixture.materialized.mockClear();
        fixture.request.mockClear();
        await fixture.refuseDaemonFallback();
    });

    it('audits a retained Crawl for the requester with no Search Console selection', async () => {
        const sqlite = createCaptureSqliteFixture();
        disposals.push(sqlite.close);
        await sqlite.db.transaction(async transaction => {
            for (const migration of seoDatabase.migrations) await migration.up(transaction);
        });
        const baseUrl = 'https://audit.example.com/';
        const site = {
            id: 'site', displayName: 'Example', baseUrl, homeMachineId: machine.machineId,
            serverId: 'server', environmentId: null, gscProperty: null, gscConnectedAccountId: null,
            noSitemapPageLimit: 1, createdAt: 1, updatedAt: 1,
        };
        const signal = new AbortController().signal;
        const crawl = await crawlSite(site, { request: async ({ url }) => url === baseUrl ? {
            status: 200, finalUrl: url, headers: { 'content-type': 'text/html' },
            body: new TextEncoder().encode('<html><head><meta name="robots" content="noindex"></head></html>'),
        } : providerResponse(url, 404, {}) }, signal, undefined, {
            lookup: async () => [{ address: '93.184.216.34', family: 4 }], minHostDelayMs: 0,
        });
        const retained = createCrawlRecord('baseline-crawl', {
            trigger: 'manual', environmentId: null, deploymentId: null, receiptRevision: null,
            deploymentObservedAt: null, commitSha: null, servingUrl: baseUrl, startedAt: 1, finishedAt: 2,
        }, crawl);
        await persistMachineCrawl(sqlite.db, site.id, retained, signal);
        const input = { siteId: site.id, crawlId: retained.crawlId };
        const { requesterHome, placementRead } = requesterMachineHistory();
        const fixture = await actionFixture({
            manifest: seoManifest, activate: activateSeo, localId: SEO_ACTION_IDS.auditLocal,
            serviceId: GSC_SERVICE, purpose: GSC_PURPOSE, surface: 'plugin', requesterHome,
            input: connectedAccount => ({ ...input, connectedAccount }), inputWithoutAccount: input,
            secrets: () => ({}), request: unexpected,
            storage: {
                accountStorage: { bind: () => accountCollectionFixture({ pluginId: seoManifest.id, definition: sites }, site) },
                daemonDatabase: { bind: () => ({ database: async () => sqlite.db,
                    databaseExists: async () => true,
                    acquireDatabase: async () => ({ database: sqlite.db, close: async () => {} }),
                }) },
            },
        });
        await fixture.refuseForeign();
        await expect(fixture.invokeWithoutAccount()).resolves.toMatchObject({ status: 'executed', value: {
            crawl: { crawlId: retained.crawlId },
            findings: expect.arrayContaining([expect.objectContaining({ code: 'noindex', urls: [baseUrl] })]),
        } });
        expect(placementRead).toHaveBeenCalledWith(`https://requester-home.example/v1/growth/sites/${site.id}/placement`,
            expect.objectContaining({ headers: { authorization: 'Bearer requester-token' } }));
        expect(fixture.materialized).not.toHaveBeenCalled();
        expect(fixture.request).not.toHaveBeenCalled();
    });

    it('refuses an omitted account for the registered Search Console sync requiring it', async () => {
        const fixture = await actionFixture({
            manifest: seoManifest, activate: activateSeo, localId: SEO_ACTION_IDS.gscSync,
            serviceId: GSC_SERVICE, purpose: GSC_PURPOSE,
            input: connectedAccount => ({ siteId: 'site', connectedAccount }), inputWithoutAccount: { siteId: 'site' },
            secrets: () => ({}), request: unexpected, storage: {},
        });
        await expect(fixture.invokeWithoutAccount()).resolves.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
        expect(fixture.materialized).not.toHaveBeenCalled();
        expect(fixture.request).not.toHaveBeenCalled();
    });

    it('sends a contributed-only Social group to the contributed provider owner without a native selection', async () => {
        const contributedAccount = { service: { pluginId: 'fixture.social', localId: 'missing' }, accountId: 'requester-only' };
        const parts = [{ text: 'Release notes' }];
        const fixture = await actionFixture({
            ...socialPublish,
            input: account => ({ targets: [{ account, parts }] }),
            inputWithoutAccount: { targets: [{ contributedAccount, parts }] },
            secrets: () => ({}), request: unexpected,
            storage: { accountStorage: { bind: () => accountCollectionFixture({ pluginId: socialManifest.id, definition: scheduledPosts }) } },
        });
        await expect(fixture.invokeWithoutAccount()).resolves.toMatchObject({ status: 'executed', value: {
            targets: [{ account: contributedAccount, outcome: { status: 'failed', cause: { code: 'unsupported_by_provider' } } }],
        } });
        expect(fixture.materialized).not.toHaveBeenCalled();
        expect(fixture.request).not.toHaveBeenCalled();
    });

    it('publishes with the requesting person’s X account and preserves typed provider refusals', async () => {
        const token = (owner: string) => owner + '-x-access-token';
        const put = vi.fn(async (_value: JsonValue, _options: unknown) => {});
        let providerStatus = 201;
        const fixture = await actionFixture({
            ...socialPublish,
            input: account => ({ account, parts: [{ text: 'A new release is available.' }] }),
            secrets: owner => ({ token: token(owner), providerId: owner, scopes: 'tweet.write' }),
            request: async ({ url }) => providerResponse(url, providerStatus, providerStatus === 201
                ? { data: { id: '101' } } : { detail: token(requester) }),
            storage: { accountStorage: { bind: () => accountStorageFixture(() => ({ put })) } },
        });
        await fixture.refuseForeign();
        const result = await fixture.invokeOwn();
        expect(result).toEqual({ status: 'executed', value: {
            status: 'published', posts: [{ id: '101', url: 'https://x.com/i/web/status/101' }],
        } });
        expect(put).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            account: { service: { pluginId: socialManifest.id, localId: 'x' }, accountId: sharedProfileId },
            outcome: expect.objectContaining({ status: 'published' }),
        }), expect.anything());
        expect(fixture.materialized.mock.calls).toEqual([[requester]]);
        expect(fixture.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            url: X_API + '/2/tweets', headers: expect.objectContaining({ authorization: 'Bearer ' + token(requester) }),
        }), expect.anything());
        expect(JSON.stringify([result, put.mock.calls])).not.toContain(token(requester));

        for (const [status, code] of [[401, 'reconnect_required'], [429, 'rate_limited']] as const) {
            providerStatus = status;
            fixture.request.mockClear();
            put.mockClear();
            const refusal = await fixture.invokeOwn();
            expect(refusal).toMatchObject({ status: 'failed', code });
            expect(JSON.stringify(refusal)).not.toContain(token(requester));
            expect(fixture.request).toHaveBeenCalledOnce();
            expect(put).not.toHaveBeenCalled();
        }

        providerStatus = 201;
        fixture.materialized.mockClear();
        fixture.request.mockClear();
        await fixture.refuseDaemonFallback();
    });

    it.each(['network', 'account', 'two accounts'] as const)('shows the exact Social Ask and publishes resolved %s parts', async (scenario) => {
        const asks: TargetActionApprovalRequestV1[] = [];
        const payloads: string[] = [];
        const secondProfileId = 'second-provider-account';
        const base = [{ text: 'Original copy' }, { text: 'Unchanged second part' }];
        const overridesByNetwork = { x: [{ text: 'Network copy' }] };
        const overridesByAccount = { [sharedProfileId]: [{ text: 'Account copy' }] };
        const draft = scenario === 'network' ? { overridesByNetwork } : { overridesByNetwork, overridesByAccount };
        const group = scenario === 'two accounts';
        const fixture = await actionFixture({
            ...socialPublish,
            ...(group ? { additionalProfileId: secondProfileId } : {}),
            input: (account): JsonValue => {
                if (group) {
                    const peer = { ...account, accountId: secondProfileId };
                    return projectNativeJsonValueForTransport({
                        targets: [account, peer].map(account => ({ account, parts: resolveDraft(base, draft, account) })),
                    });
                }
                return projectNativeJsonValueForTransport({ account, parts: resolveDraft(base, draft, account) });
            },
            onAsk: ask => asks.push(ask),
            secrets: (owner, accountId) => ({ token: owner, providerId: accountId, scopes: 'tweet.write' }),
            request: async ({ url, body }) => {
                const { text } = JSON.parse(new TextDecoder().decode(body));
                payloads.push(text);
                return providerResponse(url, 201, { data: { id: String(100 + payloads.length) } });
            },
            storage: { accountStorage: { bind: () => accountStorageFixture(() => ({ put: async () => {} })) } },
        });
        expect(await fixture.invokeOwn()).toMatchObject({ status: 'executed' });
        expect(asks).toHaveLength(1);
        const admission = resolveApprovalRequestApproveAdmission(asks[0]!);
        if (admission.status !== 'available') throw new Error('Missing Social Ask');
        const { postThreads } = admission.presentation;
        if (!postThreads) throw new Error('Social Ask is missing its post preview');
        const threads = postThreads.map(thread => thread.parts.map(part => part.text));
        expect(threads).toEqual(group ? [
            ['Account copy', 'Unchanged second part'], ['Network copy', 'Unchanged second part'],
        ] : [[scenario === 'network' ? 'Network copy' : 'Account copy', 'Unchanged second part']]);
        // Group targets may publish concurrently. Each thread still preserves its own part order.
        expect(payloads.sort()).toEqual(threads.flat().sort());
    });

    it.each(['network', 'account'] as const)('refuses a legacy %s override before creating the Social Ask or reaching the provider', async (kind) => {
        const onAsk = vi.fn<(request: TargetActionApprovalRequestV1) => void>();
        const fixture = await actionFixture({
            ...socialPublish,
            input: account => ({ account, parts: [{ text: 'Original copy' }], ...(kind === 'network'
                ? { overridesByNetwork: { x: [{ text: 'Network copy' }] } }
                : { overridesByAccount: { [account.accountId]: [{ text: 'Account copy' }] } }) }),
            onAsk,
            secrets: () => ({ token: 'requester-token', providerId: 'requester-profile', scopes: 'tweet.write' }),
            request: async ({ url }) => providerResponse(url, 201, { data: { id: '101' } }),
            storage: { accountStorage: { bind: () => accountStorageFixture(() => ({ put: async () => {} })) } },
        });
        const result = await fixture.invokeOwn();
        expect(result).toMatchObject({ status: 'invalid', code: 'plugin_action_input_schema_invalid' });
        expect(onAsk).not.toHaveBeenCalled();
        expect(fixture.request).not.toHaveBeenCalled();
    });

    it('reviews two exact Social targets once and settles each under the Session requester', async () => {
        const secondProfileId = 'second-provider-account';
        const token = (owner: string, accountId: string) => `${owner}-${accountId}-access-token`;
        const put = vi.fn(async (_value: JsonValue) => {});
        const fixture = await actionFixture({
            ...socialPublish,
            additionalProfileId: secondProfileId,
            input: account => ({ targets: [
                { account, parts: [{ text: 'First variant' }] },
                { account: { ...account, accountId: secondProfileId }, parts: [{ text: 'Second variant' }] },
            ] }),
            secrets: (owner, accountId) => ({ token: token(owner, accountId), providerId: accountId, scopes: 'tweet.write' }),
            request: async ({ url, body, headers }) => {
                const text = JSON.parse(new TextDecoder().decode(body)).text;
                if (text === 'First variant') {
                    expect(headers?.authorization).toBe('Bearer ' + token(requester, sharedProfileId));
                    return providerResponse(url, 201, { data: { id: '101' } });
                }
                expect(text).toBe('Second variant');
                expect(headers?.authorization).toBe('Bearer ' + token(requester, secondProfileId));
                return providerResponse(url, 429, { detail: 'Too many requests' });
            },
            storage: { accountStorage: { bind: () => accountStorageFixture(() => ({ put })) } },
        });
        await expect(fixture.invokeOwn()).resolves.toMatchObject({ status: 'executed', value: { targets: [
            { account: { accountId: sharedProfileId }, outcome: { status: 'published', posts: [{ id: '101' }] } },
            { account: { accountId: secondProfileId }, outcome: { status: 'failed', cause: { code: 'rate_limited' } } },
        ] } });
        expect(fixture.reviews).toHaveLength(1);
        const { input, confirmation, secretInputPaths } = fixture.reviews[0]!.action;
        const presentation = resolveTargetActionConfirmationPresentation(confirmation, projectTargetActionApprovalInput(input, secretInputPaths));
        const review = describeApprovalRequestFields({ kind: 'plugin_target_action', input,
            inputFields: presentation?.inputFields, secretInputPaths: secretInputPaths ?? [],
        });
        expect(review.postThreads).toMatchObject([
            { account: { accountId: sharedProfileId }, parts: [{ text: 'First variant' }] },
            { account: { accountId: secondProfileId }, parts: [{ text: 'Second variant' }] },
        ]);
        // A plain question shows the rows alone, so they name every account too.
        expect(review.rows.find(row => row.path === 'input.targets.[].account')).toMatchObject({ entries: [
            { reference: { kind: 'connectedAccount', id: sharedProfileId } },
            { reference: { kind: 'connectedAccount', id: secondProfileId } },
        ] });
        expect(fixture.request).toHaveBeenCalledTimes(2);
        expect(put).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ account: expect.objectContaining({ accountId: sharedProfileId }) }), expect.anything());

        fixture.materialized.mockClear();
        fixture.request.mockClear();
        await fixture.refuseForeign();
        await fixture.refuseDaemonFallback();
    });
});
