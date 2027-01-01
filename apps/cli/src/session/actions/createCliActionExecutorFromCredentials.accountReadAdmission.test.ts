import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import axios from 'axios';
import fastify from 'fastify';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApprovalRequestV1Schema, ARTIFACT_PLAIN_DATA_KEY_MARKER, deriveAccountMachineKeyFromRecoverySecret, encodePlainArtifactStoredContent, FeaturesResponseSchema } from '@happier-dev/protocol';
import { ExternalActionRequestEnvelopeV2Schema, openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { ApprovalQueueListResultV1Schema, ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { TEAM_CREDENTIAL_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { AccessibleMachineAccessV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { TeamCredentialUsageQueryResultV1Schema } from '@happier-dev/protocol/teams';
import { resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import tweetnacl from 'tweetnacl';
import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createAccountEncryptionCurrentnessFixture, createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';

describe('original CLI Account admission', () => {
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it.each([
        { actionId: 'review.get', input: { reviewId: '064c13ac-4fdb-4cfd-8903-ea4ba1755a91' },
            homeError: 'review_not_found', errorCode: 'review_not_found' },
        { actionId: 'usage.prices.get', input: {}, homeError: 'credential_scope_denied', errorCode: 'credential_scope_denied' },
        { actionId: 'deployments.environments.list', input: { serverId: 'srv_home' },
            homeError: 'e2ee_machine_required', errorCode: 'e2ee_machine_required' },
        { actionId: 'review.walkthrough', input: { target: { kind: 'detached' }, runId: 'run', comparisonId: 'comparison' },
            homeError: null, errorCode: 'machine_offline' },
    ] as const)('preserves the bare PAT outcome for $actionId without a Machine', async ({
        actionId, input, homeError, errorCode,
    }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-pat-home-placement-' }, async () => {
            const token = 'hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43);
            const app = fastify();
            app.get('/v1/machines', async () => []);
            app.post(`/v1/actions/${actionId}`, async request => {
                expect(homeError).not.toBeNull();
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.body);
                expect(envelope.target).toBeUndefined();
                expect(envelope.input).toEqual(input);
                expect(request.headers.authorization).toBe(`Bearer ${token}`);
                return { v: 1, actionId, requestId: envelope.requestId,
                    execution: { ok: false, errorCode: homeError, error: homeError } };
            });

            try {
                const serverApiUrl = await app.listen({ host: '127.0.0.1', port: 0 });
                const executor = createCliActionExecutorFromCredentials({
                    credentials: { token, encryption: null, credentialProvenance: 'api_token' },
                    serverId: configuration.activeServerId,
                    serverApiUrl,
                    externalActionClient: true,
                    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
                });
                expect(await executor.execute(actionId, input, { surface: 'cli' })).toMatchObject({
                    ok: false, errorCode,
                });
            } finally {
                await app.close();
            }
        });
    });

    it.each([
        { actionId: 'machines.list', input: { refresh: true }, path: '/v1/machines',
            result: { ok: true, result: { items: [{ machineId: 'offline-machine', active: false, serverId: 'srv_home' }] } } },
        { actionId: 'machines.roles.get', input: { serverId: 'srv_home', machineId: 'offline-machine' }, path: '/v1/machines/offline-machine',
            result: { ok: true, result: { status: 'ready', source: 'default', metadataVersion: 7 } } },
        { actionId: 'plugins.enable', input: { pluginId: 'example.plugin', scope: 'account' }, path: null,
            result: { ok: true, result: { scope: 'account', enabled: true } } },
    ] as const)('routes $actionId when the CLI has no local daemon', async ({ actionId, input, path, result }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-account-route-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'operator', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const serverId = configuration.activeServerId;
            const machine = { id: 'offline-machine', kind: 'persistent', active: false,
                revokedAt: null, replacedByMachineId: null, managedMachineRef: null, storageMode: 'plain',
                metadata: encodePlainMachineStoredContent({ host: 'offline-host', platform: 'linux', happyCliVersion: 'dev',
                    homeDir: '/h/operator', happyHomeDir: '/h/operator/.happier' }), metadataVersion: 7,
                daemonState: null, daemonStateVersion: 0, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER };
            const homeReads = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
                const pathname = new URL(url).pathname;
                if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
                expect(url).toBe(`https://home.test${path}`);
                expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                return { status: 200, data: pathname === '/v1/machines' ? [machine] : { machine } };
            });
            const intent = { pluginId: 'example.plugin', desiredVersion: null, enabled: false, offlineUiHosting: 'disabled',
                writableCollections: [], revision: '1' } as const;
            const homeWrites = vi.spyOn(axios, 'post').mockImplementation(async (url, _body, options) => {
                expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                if (url === `https://home.test${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read']}`) {
                    return { status: 200, data: { availabilityCursor: 1, hostingCapability: { enabled: false },
                        intent, release: null, uiArtifacts: [], packageAssets: [] } };
                }
                expect(url).toBe(`https://home.test${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.set']}`);
                return { status: 200, data: { intent: { ...intent, enabled: true, revision: '2' } } };
            });
            const executor = createCliActionExecutorFromCredentials({
                credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
                serverId, serverApiUrl: 'https://home.test', serverIdentityId: 'srv_home', externalActionClient: true,
                resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated',
                    features: FeaturesResponseSchema.parse({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_home' } } }) }),
                actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
            });
            const execution = await executor.execute(actionId, input, {
                surface: 'cli', serverId, authority: 'present_user', presentUserConfirmation: { actionId },
            });
            expect(execution, execution.ok ? undefined : execution.errorCode).toMatchObject(result);
            if (path) expect(homeReads.mock.calls.filter(([url]) => new URL(url).pathname === path)).toHaveLength(1);
            else expect(homeWrites.mock.calls.at(-1)?.[1]).toMatchObject({ pluginId: 'example.plugin', enabled: true, expectedRevision: '1' });
        });
    });

    it.each([
        { actionId: 'approval.request.get', input: { artifactId: 'owned-request' }, expected: 'owned-request' },
        { actionId: 'approval.request.list', input: {}, expected: 'queue' },
        { actionId: 'approval.request.get', input: { artifactId: 'other-request' }, expected: 'approval_not_found' },
        { actionId: 'approval.request.decide', input: { artifactId: 'other-request', decision: 'approve' }, expected: 'approval_not_found' },
    ] as const)('routes $actionId for a present user without an owned Machine to $expected', async ({ actionId, input, expected }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-approval-observation-' }, async () => {
            const accountId = 'reader';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const request = ApprovalRequestV1Schema.parse({ v: 1, actionId: 'session.title.set',
                status: 'open', summary: 'Review a title change', createdAtMs: 1, updatedAtMs: 1,
                createdBy: { surface: 'cli', sessionId: 'session' }, actionArgs: { sessionId: 'session', title: 'Reviewed' } });
            const serverId = configuration.activeServerId;
            const artifact = { id: 'owned-request', ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
                encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request, { legacyServerId: serverId })),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }),
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
            // The Home HTTP boundary exposes the caller's Artifact and conceals other Accounts' ids.
            vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
                const path = new URL(url).pathname;
                if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
                if (path === '/v1/machines') return { status: 200, data: [] };
                expect(options?.headers?.Authorization === `Bearer ${token}`).toBe(true);
                if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [artifact]) };
                if (path === '/v1/artifacts/owned-request') return { status: 200, data: artifact };
                if (path === '/v1/artifacts/other-request') return { status: 404, data: { error: 'artifact_not_found' } };
                throw new Error(`Unexpected Home read: ${path}`);
            });
            vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
                expect(new URL(url).pathname).toBe('/v1/artifacts/read');
                expect(options?.headers?.Authorization === `Bearer ${token}`).toBe(true);
                return artifactReadResponse(body, id => id === artifact.id ? artifact : null);
            });
            const executor = createCliActionExecutorFromCredentials({
                credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
                serverId, serverApiUrl: 'https://home.test', serverIdentityId: 'srv_home', externalActionClient: true,
                resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated',
                    features: FeaturesResponseSchema.parse({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_home' } } }) }),
                actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
            });
            const result = await executor.execute(actionId, input, {
                surface: 'cli', serverId, authority: 'present_user', presentUserConfirmation: { actionId },
            });
            if (!result.ok) {
                expect(result.errorCode).toBe(expected);
            } else if (actionId === 'approval.request.get') {
                const read = ApprovalRequestGetResultV1Schema.parse(result.result);
                expect(read.artifactId).toBe(expected);
            } else {
                expect(expected).toBe('queue');
                const read = ApprovalQueueListResultV1Schema.parse(result.result);
                expect(read.items.map(item => item.artifactId)).toEqual([artifact.id]);
            }
        });
    });

    it.each([
        { actionId: 'workflow.run.get', input: { runId: '46d53d20-11a7-4a49-93a8-cbf56381e2dc' } },
        { actionId: 'workflow.run.invocations.list', input: { runId: '46d53d20-11a7-4a49-93a8-cbf56381e2dc' } },
        { actionId: 'deployments.receipts.list', input: { serverId: 'srv_home', environmentId: 'environment' } },
        { actionId: 'approval.request.create', input: { actionId: 'session.title.set', actionArgs: { sessionId: 'session', title: 'Reviewed' },
            summary: 'Review title', createdBy: { surface: 'cli' } } },
    ] as const)('delivers $actionId with authenticated Home identity and the original terminal Account', async ({ actionId, input }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-account-read-admission-' }, async () => {
            const accountId = 'reader';
            const machineId = 'owned-offline-machine';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 4,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            const secret = new Uint8Array(32).fill(17);
            const material = { type: 'dataKey' as const, machineKey: deriveAccountMachineKeyFromRecoverySecret(secret) };
            const credentials = { token, credentialProvenance: 'stored_session' as const, encryption: { type: 'legacy' as const, secret } };
            const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
            const machine = { id: machineId, kind: 'persistent', active: false, revokedAt: null, replacedByMachineId: null,
                access: AccessibleMachineAccessV1Schema.parse({ custodian: { accountId, displayName: 'Reader' },
                    role: 'manage', resourceMode: 'e2ee', accessState: 'ready' }) };
            vi.spyOn(axios, 'request').mockImplementation(async request => {
                expect(request.url).toBe('https://home.test/v1/machines/managed/actions/list');
                return { status: 200, data: { machines: [] } };
            });
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
                if (new URL(url).pathname === '/v1/account/encryption/currentness') return await readCurrentness();
                if (url.endsWith('/v1/machines')) return { status: 200, data: [machine] };
                if (url.endsWith(`/v1/machines/${machineId}`)) return { status: 200, data: { machine } };
                throw new Error(`Unexpected admission read ${new URL(url).pathname}`);
            });
            let delivered = false;
            // HTTP is the boundary: routing, provenance, target admission and
            // E2EE request/response binding remain the real production owners.
            vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
                expect(url).toBe(`https://home.test/v1/actions/${actionId}`);
                expect(options?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
                const envelope = ExternalActionRequestEnvelopeV2Schema.parse(body);
                const binding = { serverIdentityId: 'srv_home', accountId,
                    authentication: { kind: 'terminal' as const, tokenEpoch: 4 }, actionId,
                    requestId: envelope.requestId, target: { kind: 'machine' as const, machineId } };
                expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding, material })?.input).toEqual(input);
                delivered = true;
                return { status: 200, data: prepareExternalActionResponseV2({ request: envelope, binding, material,
                    executedMachineId: machineId, randomBytes: length => new Uint8Array(length).fill(6),
                    execution: { ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' } }).response };
            });
            const executor = createCliActionExecutorFromCredentials({
                credentials,
                serverId: configuration.activeServerId, serverApiUrl: 'https://home.test', machineId, externalActionClient: true,
                resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated',
                    features: FeaturesResponseSchema.parse({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_home' } } }) }),
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
            });
            expect(getActionSpec(actionId).inputSchema.safeParse(input).success).toBe(true);
            expect(await executor.execute(actionId, input, { surface: 'cli', actionRequestId: 'account-read' }))
                .toEqual({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden', requestId: 'account-read' });
            expect(delivered).toBe(true);
        });
    });

    it.each(['current', 'predecessor'] as const)('builds a Team credential usage export with %s label custody without a connected UI', async kind => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-team-credential-export-' }, async () => {
            const accountId = 'reader';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 4,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            const homeId = 'srv_team_credential_export';
            const rotation = kind === 'predecessor' ? await createTwiceReplacedRecoveryAccount({ homeId, accountId }) : null;
            const oldRecipient = rotation && await resolveVerifiedResourceRecipientV1({ ...rotation.originalCurrentness, homeId, accountId });
            if (rotation && !oldRecipient) throw new Error('Expected the signed predecessor recipient');
            const secret = new Uint8Array(32).fill(17);
            const accountKey = deriveAccountMachineKeyFromRecoverySecret(secret);
            const accountPublicKey = tweetnacl.box.keyPair.fromSecretKey(accountKey).publicKey;
            const fingerprint = computeContentPublicKeyFingerprint(accountPublicKey);
            const resourceId = 'resource-1';
            const keyId = '11111111-1111-4111-8111-111111111111';
            const makeLabel = async (binding: Readonly<{ entity: string; field: string; id: string }>, value: string) => {
                const dataKey = tweetnacl.randomBytes(32);
                try {
                    const envelope = oldRecipient
                        ? await sealAccountRecipientDataKey({
                            recipient: { kind: 'other', recipient: oldRecipient }, purpose: 'private-label', dataKey, randomBytes: tweetnacl.randomBytes,
                        })
                        : { encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                            purpose: 'private-label', suite: 'legacy', dataKey, recipientPublicKey: accountPublicKey, randomBytes: tweetnacl.randomBytes,
                        }), 'base64'), recipientContentPublicKeyFingerprint: fingerprint };
                    const stored = sealPrivateLabelV1({
                        mode: 'e2ee', binding, value, dataKey,
                        recipients: [{ accountId, envelope: {
                            encryptedDataKey: envelope.encryptedDataKey,
                            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
                        } }],
                        randomBytes: length => new Uint8Array(length).fill(7),
                    });
                    return projectPrivateLabelForRecipientV1({ stored, recipientAccountId: accountId });
                } finally {
                    dataKey.fill(0);
                }
            };
            const totals = {
                eventCount: 1,
                requestCount: 1,
                tokens: { input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 2 },
                cost: { reportedUsd: 0, estimatedUsd: 1, effectiveUsd: 1, currency: 'USD' },
            };
            const resourceName = 'Never send this resource name';
            const keyLabel = 'Never send this key label';
            const result = TeamCredentialUsageQueryResultV1Schema.parse({
                v: 1,
                resourceDisplayName: await makeLabel({ entity: 'team_credential_resource', field: 'displayName', id: resourceId }, resourceName),
                totals,
                coverage: {
                    requestAdmissionCount: 1, agentObservationCount: 1, externalTerminalObservationCount: 0,
                    directRecordedUseOnly: false, requestCountCoverage: 'complete', tokenCoverage: 'complete',
                    costCoverage: 'complete', unobservedExternalRequestCount: 0,
                },
                series: [],
                breakdown: [{
                    key: keyId,
                    privateLabel: await makeLabel({ entity: 'team_credential_external_api_key', field: 'label', id: keyId }, keyLabel),
                    totals,
                }],
                nextCursor: null,
                limits: [],
            });
            const home = rotation ? await startReplacedRecoveryHome({ homeId, accountId, account: rotation }) : null;
            try {
                const serverApiUrl = home?.origin ?? 'https://home.test';
                const requests: unknown[] = [];
                vi.spyOn(axios, 'request').mockImplementation(async request => {
                    requests.push(request.data);
                    expect(request.url).toBe(serverApiUrl + '/v1/teams/credential-resources/usage/query');
                    expect(JSON.stringify(request.data)).not.toContain(resourceName);
                    expect(JSON.stringify(request.data)).not.toContain(keyLabel);
                    expect(request.data).not.toHaveProperty('resourceName');
                    return { status: 200, data: result };
                });
                const clientActionExecute = vi.fn(async () => {
                    throw new Error('A connected UI must not execute the headless CLI export');
                });
                const executor = createCliActionExecutorFromCredentials({
                    credentials: { token, credentialProvenance: 'stored_session', encryption: rotation
                        ? { type: 'rotatedContent', contentRoot: rotation.contentRoot, recoveryLocator: rotation.locator }
                        : { type: 'legacy', secret } },
                    serverId: configuration.activeServerId,
                    serverApiUrl,
                    clientActionExecute,
                    actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
                });
                const exported = await executor.execute('teams.credentials.usage.export', {
                    query: { resourceId, startMs: 0, endMs: 1000, granularity: 'day', costMode: 'estimated', breakdown: 'external_api_key' },
                    breakdownRowCount: 1,
                }, {
                    surface: 'cli', authority: 'account_automation', serverId: configuration.activeServerId,
                    bypassApprovals: true,
                });

                if (!exported.ok) throw new Error(`Expected export, received ${exported.errorCode} (UI calls: ${clientActionExecute.mock.calls.length})`);
                expect(exported).toMatchObject({ ok: true });
                expect(clientActionExecute).not.toHaveBeenCalled();
                const output = TEAM_CREDENTIAL_ACTION_OUTPUT_SCHEMAS_V1['teams.credentials.usage.export'].parse(exported.result);
                const csv = Buffer.from(output.base64, 'base64').toString('utf8');
                expect(csv).toContain(resourceName);
                expect(csv).toContain(keyLabel);
                expect(requests).toHaveLength(1);
                if (home) expect(home.state.historyReads).toBe(1);
            } finally {
                await home?.close();
                accountKey.fill(0);
            }
        });
    });
});
