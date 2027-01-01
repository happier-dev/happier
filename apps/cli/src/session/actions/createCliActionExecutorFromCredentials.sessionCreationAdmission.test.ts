import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openExternalActionRequestV2 } from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { createDiscussionParticipantLaunchSaltV1, discussionParticipantLaunchTagV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { buildManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { answerOtherComputerSignIn } from '@/testkit/http/otherComputerSignIn';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
// Transform the Account host graph during collection; the test clock measures execution.
import '@/plugins/runtime/accountExecutionRuntime';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import axios, { AxiosError } from 'axios';
import nacl from 'tweetnacl';
import { TeamSummaryV1Schema, resolveTeamAdmissionProjectionV1 } from '@happier-dev/protocol/teams/projections';
import { NO_TEAM_CAPABILITIES_V1 } from '@happier-dev/protocol/teams/capabilities';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { stubUndiciFetch } from '@/testkit/http/stubUndiciFetch';
import { ActionsSettingsV1Schema, setScopedActionApprovalPreference } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec, PUBLIC_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/actionSpecs';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { PROFILE_RECORD_READ_ROUTE_V1, PROFILE_ROWS_ROUTE_V1, ProfileRecordV1Schema, ProfileRowReadWithTransferV1Schema, ProfileRowsListResponseV1Schema } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { SessionSpawnNewInputV2Schema, FeaturesResponseSchema } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationRequestV1Schema, projectExternalActionHttpError,
    projectExternalActionProjectSessionDefaultsEnvelopeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { configuration } from '@/configuration';
import { writeDaemonState } from '@/persistence';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { decryptSessionPayload, encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { AccessibleMachineAccessV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { McpServerCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { createCliMcpServerStore } from '@/settings/mcp/mcpServerStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { BotTemplateInstantiateInputV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// The daemon uses bundled Undici; keep the file's HTTP fixtures at that same
// network boundary while retaining its real control transport and parsers.
beforeEach(() => {
    stubUndiciFetch((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
});

describe('paired terminal Action admission', () => {
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it('carries the encrypted waiting Crew Agent reservation to the Session-start computer', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-discussion-start-' }, async () => {
            const accountId = 'owner';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const machineKey = new Uint8Array(32).fill(17);
            const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
            const material = { type: 'dataKey' as const, machineKey };
            const credentials = { token, credentialProvenance: 'stored_session' as const,
                encryption: { ...material, publicKey } };
            const serverId = configuration.activeServerId;
            const serverIdentityId = 'srv_home';
            const machineId = 'own-machine';
            writeDaemonState({ pid: process.pid, httpPort: 43123, startedAt: Date.now(), startedWithCliVersion: 'test',
                controlToken: 'fixture-control-token', machineId, accountId });
            const agentIdentity = { pluginId: 'happier.agent.opencode', localId: 'opencode' };
            const participant = { discussionId: 'their-discussion', participantSlotId: 'reviewer-slot' };
            const launch = { kind: 'crew_member' as const, crewId: 'crew', crewRowId: 'row',
                display: { name: 'Crew Reviewer', agentIdentity } };
            const salt = createDiscussionParticipantLaunchSaltV1();
            const reservation = { launch, salt, reserved: { kind: 'sealed' as const, agentIdentity, crewInvitation: true as const,
                launch: sealAccountScopedBlobCiphertext({ kind: 'discussion_participant_launch',
                    material, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    randomBytes: nacl.randomBytes, payload: { ...participant, salt, launch } }),
                tag: discussionParticipantLaunchTagV1(launch, salt) } };
            const input = SessionSpawnNewInputV2Schema.parse({ creationKey: participant.participantSlotId,
                executionTarget: { serverId, machineId }, directory: { kind: 'path', path: '/tmp' },
                agentTarget: { kind: 'agent', identity: agentIdentity }, crewId: launch.crewId, crewRowId: launch.crewRowId,
                discussionParticipant: participant });
            const keys = installationKeyPairFixture();
            const machine = { id: machineId, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
                installationId: 'installed', installationPublicKey: Buffer.from(keys.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url'),
                dataEncryptionKey: null, runnerContentKeyBinding: null,
                access: AccessibleMachineAccessV1Schema.parse({ custodian: { accountId, displayName: 'Owner' },
                    role: 'manage', resourceMode: 'e2ee', accessState: 'ready' }) };
            const requests: string[] = [];
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                requests.push(`GET ${url}`);
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
                if (url.endsWith('/v1/account/encryption/currentness')) return createAccountEncryptionCurrentnessRequestFixture(credentials)();
                if (url.endsWith(`/v1/machines/${machineId}`)) return { status: 200, data: { machine } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            vi.stubGlobal('fetch', async (url: unknown) => {
                if (String(url).endsWith('/ping')) return Response.json({ status: 'ok' });
                throw new Error(`Unexpected HTTP request: ${url}`);
            });
            const openedReservations: unknown[] = [];
            vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                requests.push(`POST ${url}`);
                expect(url).toBe('https://home.test/v1/actions/session.spawn_new/execution-authorization');
                const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                if (envelope.v !== 2) throw new Error('Expected the encrypted start envelope');
                const opened = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                    envelope, material, binding: { serverIdentityId, accountId,
                        authentication: { kind: 'account', tokenEpoch: 4 }, actionId: 'session.spawn_new',
                        requestId: envelope.requestId, target: { kind: 'machine', machineId } } });
                openedReservations.push(opened?.reservedDiscussionParticipantLaunch);
                return { status: 409, data: { error: 'target_unavailable' } };
            });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                serverId, serverIdentityId, serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            const result = await executor.execute('session.spawn_new', input, { surface: 'cli',
                reservedDiscussionParticipantLaunch: reservation,
                sessionCreationDefaults: { context: buildManagedSessionDefaultsContext({}), authoredChoices: {} } });
            expect(openedReservations, JSON.stringify({ result, requests })).toHaveLength(1);
            expect(openedReservations[0], 'admitted Crew reservation in encrypted Session-start envelope').toEqual(reservation);
        });
    });

    it('streams approval for ordinary results at signed-root ingress', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'cli-ordinary-approval-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 0,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            writeDaemonState({ pid: process.pid, httpPort: 43123, startedAt: Date.now(), startedWithCliVersion: 'test',
                controlToken: 'fixture-control-token', machineId: 'own-machine', accountId: 'owner' });
            const actionId = 'plugins.list';
            const input = {};
            const presented = vi.fn();
            vi.stubGlobal('fetch', async (url: unknown, options: RequestInit) => {
                if (String(url).endsWith('/ping')) return Response.json({ status: 'ok' });
                expect(new Headers(options.headers).get('accept')).toBe('application/x-ndjson');
                return new Response([
                    { ok: true, result: { kind: 'approval_request_created', artifactId: 'ordinary-approval', actionId } },
                    { ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' },
                ].map(value => JSON.stringify(value) + '\n').join(''), { headers: { 'content-type': 'application/x-ndjson' } });
            });
            const executor = createCliActionExecutorFromCredentials({
                credentials: { token, encryption: null, credentialProvenance: 'stored_session' }, externalActionClient: true,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                machineId: 'own-machine', onApprovalRequested: presented,
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }), getAccountSettings: () => accountSettingsParse({}) },
            });
            const result = await executor.execute(actionId, input, { surface: 'cli' });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'approval_rejected' });
            expect(presented.mock.calls[0]?.[0]).toBe('ordinary-approval');
        });
    });


    it.each(['execute', 'prepare'] as const)('consumes a forwarded approval at the real signed-root %s ingress', async method => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-terminal-deferred-approval-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 0,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            writeDaemonState({ pid: process.pid, httpPort: 43123, startedAt: Date.now(), startedWithCliVersion: 'test',
                controlToken: 'fixture-control-token', machineId: 'own-machine', accountId: 'owner' });
            const actionId = 'mcp.servers.signIn.start';
            const input = { serverId: 'fixture' };
            const receipt = { attemptId: 'attempt', machineId: 'own-machine', authorizationUrl: 'https://issuer.fixture.test/authorize', expiresAtMs: 5000 };
            const onApprovalRequested = vi.fn(async () => ({ ok: true as const,
                result: { ok: true, status: 'executed', liveExecution: { ok: true, result: receipt } } }));
            // Only the authenticated local daemon HTTP transport is substituted.
            const ingress = vi.fn(async (url: unknown, options: RequestInit) => {
                expect(String(url)).toBe('http://127.0.0.1:43123/actions/root/execute');
                expect(JSON.parse(String(options.body))).toMatchObject({ actionId, input });
                return Response.json({ ok: true, result: { kind: 'approval_request_created', actionId, artifactId: 'signed-root-approval' } });
            });
            vi.stubGlobal('fetch', (url: unknown, options: RequestInit) => String(url).endsWith('/ping')
                ? Promise.resolve(Response.json({ status: 'ok' })) : ingress(url, options));
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                machineId: 'own-machine', onApprovalRequested,
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            const result = method === 'execute' ? await executor.execute(actionId, input, { surface: 'cli' })
                : await (async () => {
                    const prepared = await executor.prepare(actionId, input, { surface: 'cli' });
                    return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
                })();
            expect(result).toEqual({ ok: true, result: receipt });
            expect(onApprovalRequested).toHaveBeenCalledOnce();
            expect(ingress).toHaveBeenCalledOnce();
        });
    });

    it('delivers a selected own-Machine Provider model read through existing CLI Account admission', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-own-provider-catalog-' }, async () => {
            const accountId = 'provider-owner';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            const machineId = 'installed-provider-machine';
            writeDaemonState({ pid: process.pid, httpPort: 43123, startedAt: Date.now(), startedWithCliVersion: 'test',
                controlToken: 'provider-control-fixture', machineId, accountId });
            const actionId = 'providers.models.list';
            const input = { machineId, connectionId: 'pc_owned' };
            const home = 'https://home.test';
            const target = { kind: 'machine', machineId } as const;
            const keys = installationKeyPairFixture();
            const machine = { id: machineId, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
                installationId: 'provider-installation', installationPublicKey: Buffer.from(keys.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url'),
                dataEncryptionKey: null, runnerContentKeyBinding: null,
                access: AccessibleMachineAccessV1Schema.parse({ custodian: { accountId, displayName: 'Owner' },
                    role: 'manage', resourceMode: 'plain', accessState: 'ready' }) };
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (url === `${home}/v1/account/encryption`) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (url === `${home}/v1/machines/${machineId}`) return { status: 200, data: { machine } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            const result = { ok: true, result: { status: 'success', connectionId: input.connectionId, connectionRevision: 7,
                manualModelPolicy: 'allowed', modelLoadAction: 'descriptor_absent',
                models: [{ id: 'owned-model', source: 'manual', stale: false, loadState: 'unknown', visibility: 'visible' }] } };
            const actionPath = `${home}/v1/actions/${actionId}`;
            const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                expect(request).toMatchObject({ machineId, envelope: { v: 1, input, target } });
                const requestId = request.envelope.requestId;
                if (url === `${actionPath}/execution-authorization`) {
                    return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({
                        v: 1, token: 'provider-read-root', installationRecipient: installationRecipientAnswerFixture(keys, machine.installationId), binding: { accountId, custodianAccountId: accountId,
                            authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
                            serverIdentityId: 'srv_home', machineId, installationId: machine.installationId,
                            actionId, requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) },
                    }) };
                }
                expect(url).toBe(actionPath);
                expect(request.executionAuthorization?.token).toBe('provider-read-root');
                const opened = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                    purpose: { kind: 'external_action' }, machineId, installationId: machine.installationId,
                    serverIdentityId: 'srv_home', installationXWing: installationXWingFixture(keys.secretKey), includeInvocation: true });
                expect(opened).toMatchObject({ credentials: { token }, invocation: { surface: 'cli', authority: 'present_user' } });
                return { status: 200, data: { v: 1, actionId, requestId, execution: result } };
            });
            const loopback = vi.fn(async (url: unknown) => {
                if (String(url).endsWith('/ping')) return Response.json({ status: 'ok' });
                throw new Error(`Unexpected direct daemon execution: ${url}`);
            });
            vi.stubGlobal('fetch', loopback);
            const executor = createCliActionExecutorFromCredentials({
                credentials, externalActionClient: true, serverId: configuration.activeServerId,
                serverIdentityId: 'srv_home', serverApiUrl: home, machineId,
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
            });
            expect(await executor.execute(actionId, input, { surface: 'cli', externalActionTarget: target })).toEqual(result);
            expect(post.mock.calls.map(([url]) => url)).toEqual([`${actionPath}/execution-authorization`, actionPath]);
            expect(loopback.mock.calls.some(([url]) => String(url).endsWith('/actions/root/execute'))).toBe(false);
        });
    });

    it('retains the canonical selector refusal when an explicit terminal Machine conflicts with the envelope', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-terminal-selection-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const executor = createCliActionExecutorFromCredentials({
                credentials: { token, encryption: null, credentialProvenance: 'stored_session' }, externalActionClient: true,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
            });
            const result = await executor.execute('machines.terminal.list', {
                serverId: configuration.activeServerId, machineId: 'selected-machine',
            }, { surface: 'cli', externalActionTarget: { kind: 'machine', machineId: 'envelope-machine' } });
            expect(result).toEqual({ ok: false, errorCode: 'target_not_local', error: 'target_not_local',
                details: { phase: 'target_machine_selection' } });
        });
    });

    it.each([
        { method: 'execute', admitted: false, disabled: false }, { method: 'prepare', admitted: false, disabled: false },
        { method: 'execute', admitted: true, disabled: false }, { method: 'prepare', admitted: true, disabled: false },
        { method: 'execute', admitted: true, disabled: true }, { method: 'prepare', admitted: true, disabled: true },
    ] as const)('admits template $method locally before reading its source without requiring any daemon (admitted=$admitted, disabled by requester=$disabled)', async ({ method, admitted, disabled }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-template-requester-admission-',
            env: disabled ? { HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto' } : undefined }, async () => {
            resetActiveAccountSettingsSnapshotForTests();
            onTestFinished(resetActiveAccountSettingsSnapshotForTests);
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const input = { source: { kind: 'artifact' as const, serverId: 'srv_home', artifactId: '84a6bc9c-0418-44f6-a593-8a751bde13e0' },
                expectedVersion: '1.0.0', creation: { creationKey: 'private-template-creation-key', environmentVariables: { PRIVATE_TOKEN: 'private-template-env-secret' },
                    executionTarget: { serverId: 'srv_home', machineId: 'asleep-machine' }, directory: { kind: 'managed' as const },
                    agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } };
            const sourceReads: string[] = [];
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (String(url).includes('/v1/artifacts/')) {
                    sourceReads.push(String(url));
                    return { status: 404, data: { error: 'not_found' } };
                }
                if (disabled && String(url) === 'https://home.test/v1/account/security') return { status: 404, data: {} };
                if (disabled && String(url) === 'https://home.test/v2/account/settings') {
                    return { status: 200, data: { version: 1, content: { t: 'plain', v: {
                        actionsSettingsV1: { v: 1, actions: { 'template.instantiate': { enabled: false } } },
                    } } } };
                }
                expect(String(url)).toBe('https://home.test/v1/account/encryption');
                return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            });
            let admittedRequest: unknown;
            const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                expect(String(url)).toBe('https://home.test/v1/actions/template.instantiate/execution-authorization');
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                admittedRequest = request;
                expect(request).toMatchObject({ machineId: 'asleep-machine', envelope: { input: { source: input.source,
                    expectedVersion: input.expectedVersion, creation: { executionTarget: input.creation.executionTarget } },
                    target: { kind: 'machine', machineId: 'asleep-machine' } } });
                expect(request.installationProof).toBeUndefined();
                if (admitted) return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({
                    v: 1, token: 'home-admission-proof', binding: { accountId: 'owner', custodianAccountId: 'owner',
                        authentication: { kind: 'account', tokenEpoch: 4 }, serverIdentityId: 'srv_home',
                        machineId: 'asleep-machine', installationId: 'asleep-installation', actionId: 'template.instantiate',
                        requestId: request.envelope.requestId, target: request.envelope.target, accountEncryptionMode: 'plain',
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) } }) };
                const refusal = projectExternalActionHttpError('credential_scope_denied', request.envelope.requestId);
                return { status: refusal.statusCode, data: refusal.payload };
            });
            vi.stubGlobal('fetch', async () => { throw new Error('Requester-local creation must not contact a daemon'); });
            const executor = createCliActionExecutorFromCredentials({
                credentials: { token, encryption: null, credentialProvenance: 'stored_session' }, externalActionClient: true,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                ...(disabled ? {} : { actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } }),
            });
            const context = { surface: 'cli' as const, authority: 'present_user' as const };
            const result = method === 'execute' ? await executor.execute('template.instantiate', input, context)
                : await (async () => {
                    const prepared = await executor.prepare('template.instantiate', input, context);
                    return prepared.kind === 'ready' ? prepared.invocation.run() : prepared.result;
                })();
            if (disabled) {
                expect(result).toMatchObject({ ok: false, errorCode: 'action_disabled' });
                expect(sourceReads).toEqual([]);
            } else if (admitted) {
                expect(sourceReads).toHaveLength(1);
                expect(result).toMatchObject({ ok: false });
            } else {
                expect(result).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
                expect(sourceReads).toEqual([]);
            }
            expect(JSON.stringify(admittedRequest)).not.toContain('private-template-creation-key');
            expect(JSON.stringify(admittedRequest)).not.toContain('private-template-env-secret');
            expect(post).toHaveBeenCalledTimes(1);
        });
    });

    it.each(['execute', 'prepare'] as const)('keeps template %s target refusal typed when creation omits its Machine', async method => {
        await withConfiguredDaemonTestHome({ prefix: 'template-omitted-machine-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const input = BotTemplateInstantiateInputV1Schema.parse({
                source: { kind: 'artifact', serverId: 'srv_home', artifactId: '84a6bc9c-0418-44f6-a593-8a751bde13e0' },
                expectedVersion: '1.0.0', creation: { directory: { kind: 'managed' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            });
            const sourceReads: string[] = [];
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                const path = new URL(String(url)).pathname;
                if (path.startsWith('/v1/artifacts/')) sourceReads.push(path);
                if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                throw new Error(`Unexpected template read ${path}`);
            });
            const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Untargeted creation must not request Home admission'));
            vi.stubGlobal('fetch', async () => { throw new Error('Requester template admission must not contact a daemon'); });
            const executor = createCliActionExecutorFromCredentials({
                credentials: { token, encryption: null, credentialProvenance: 'stored_session' }, externalActionClient: true,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
            });
            const context = { surface: 'cli' as const, authority: 'present_user' as const };
            const result = method === 'execute' ? await executor.execute('template.instantiate', input, context)
                : await (async () => {
                    const prepared = await executor.prepare('template.instantiate', input, context);
                    return prepared.kind === 'ready' ? prepared.invocation.run() : prepared.result;
                })();
            expect(result).toMatchObject({ ok: false, errorCode: 'target_required' });
            expect(sourceReads).toEqual([]);
            expect(post).not.toHaveBeenCalled();
        });
    });

    it('keeps the Account-scoped configured Machine ahead of the global default', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-session-create-configured-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            await updateMachineRegistration(registration => ({
              ...registration,
              accountId: 'owner',
              machineIdByAccountId: { ...registration.machineIdByAccountId, owner: 'account-scoped-machine' },
            }));
            const get = vi.spyOn(axios, 'get').mockRejectedValue(new Error('A configured target needs no inventory read'));
            const executor = createCliActionExecutorFromCredentials({
                credentials: { token, encryption: null, credentialProvenance: 'stored_session' }, externalActionClient: true,
            });
            expect(await executor.resolveMachineTarget()).toEqual({ ok: true, machineId: 'account-scoped-machine' });
            expect(get).not.toHaveBeenCalled();
        });
    });

    it('refuses Session creation before dispatch when the Machine is missing', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-session-create-offline-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const machineId = 'offline-machine';
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            const input = { creationKey: 'offline-create', executionTarget: { serverId: configuration.activeServerId, machineId },
                directory: { kind: 'managed' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (String(url).endsWith('/v1/machines')) return { status: 200, data: [] };
                if (String(url).endsWith(`/v1/machines/${machineId}`)) return { status: 404 };
                if (String(url).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                throw new Error('Unexpected Home read');
            });
            const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('No create may be dispatched'));
            const localRequests: unknown[] = [];
            vi.stubGlobal('fetch', async () => { localRequests.push(true); throw new Error('No daemon request expected'); });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                resolveServerFeaturesSnapshot: async () => ({ status: 'unsupported', reason: 'endpoint_missing' }),
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            expect(await executor.execute('session.spawn_new', input, { surface: 'cli' })).toMatchObject({
                ok: false, errorCode: 'access_denied',
            });
            expect(post).not.toHaveBeenCalled();
            expect(localRequests).toEqual([]);
        });
    });

    it.each([
        { method: 'execute', omitTarget: false }, { method: 'prepare', omitTarget: false },
        { method: 'execute', omitTarget: true }, { method: 'prepare', omitTarget: true },
    ] as const)('rejects raw terminal CLI observer authoring before $method transport (omitted target: $omitTarget)', async ({ method, omitTarget }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-terminal-observer-admission-', }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            if (omitTarget) await updateMachineRegistration(registration => ({ ...registration,
                accountId: 'owner', machineIdByAccountId: { ...registration.machineIdByAccountId, owner: 'own-machine' } }));
            writeDaemonState({ pid: process.pid, httpPort: 43123, startedAt: Date.now(), startedWithCliVersion: 'test',
                controlToken: 'fixture-control-token', machineId: 'own-machine', accountId: 'owner' });
            const input = { creationKey: 'terminal-observer-admission',
                ...(!omitTarget ? { executionTarget: { serverId: configuration.activeServerId, machineId: 'own-machine' } } : {}),
                directory: { kind: 'managed' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
            const transported: unknown[] = [];
            const keys = installationKeyPairFixture();
            const machine = { id: 'own-machine', kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
                installationId: 'installed', installationPublicKey: Buffer.from(keys.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url'),
                dataEncryptionKey: null, runnerContentKeyBinding: null,
                access: AccessibleMachineAccessV1Schema.parse({ custodian: { accountId: 'owner', displayName: 'Owner' },
                    role: 'manage', resourceMode: 'plain', accessState: 'ready' }) };
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (url.endsWith('/v1/machines/own-machine')) return { status: 200, data: { machine } };
                throw new Error(`Unexpected observer-admission Home read ${url}`);
            });
            const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                if (url.endsWith('/execution-authorization')) return { status: 200, data: { v: 1, token: 'observer-admission-root', installationRecipient: installationRecipientAnswerFixture(keys, machine.installationId), binding: {
                    accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 4 },
                    accountEncryptionMode: 'plain', serverIdentityId: 'srv_home', machineId: machine.id, installationId: machine.installationId,
                    actionId: 'session.spawn_new', requestId: request.envelope.requestId, target: request.envelope.target,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) } } };
                expect(url).toBe('https://home.test/v1/actions/session.spawn_new');
                expect(request.envelope.v).toBe(1);
                if (request.envelope.v !== 1) throw new Error('Observer admission fixture is plain');
                transported.push(request.envelope.input);
                return { status: 200, data: { v: 1, actionId: 'session.spawn_new', requestId: request.envelope.requestId,
                    execution: { ok: true, result: { type: 'error', code: 'spawn_failed', retryable: false } } } };
            });
            vi.stubGlobal('fetch', async (url: unknown, options: RequestInit) => {
                if (String(url).endsWith('/ping')) return Response.json({ status: 'ok' });
                const request: unknown = JSON.parse(String(options.body));
                transported.push(request && typeof request === 'object' ? Reflect.get(request, 'input') : null);
                return Response.json({ ok: true, result: { type: 'error', code: 'spawn_failed', retryable: false } });
            });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                resolveServerFeaturesSnapshot: async () => ({ status: 'unsupported', reason: 'endpoint_missing' }),
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            const invoke = async (value: unknown) => {
                if (method === 'execute') return await executor.execute('session.spawn_new', value, { surface: 'cli' });
                const prepared = await executor.prepare('session.spawn_new', value, { surface: 'cli' });
                return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
            };
            expect(await invoke(input)).toMatchObject({ ok: true, result: { type: 'error', code: 'spawn_failed', retryable: false } });
            expect(transported).toHaveLength(1);
            const executionTarget = { serverId: configuration.activeServerId, machineId: 'own-machine' };
            expect(transported[0]).toEqual({ ...SessionSpawnNewInputV2Schema.parse({ ...input, executionTarget }),
                ...(!omitTarget ? { sessionPlacement: { kind: 'machine', target: executionTarget } } : {}) });
            const postCount = post.mock.calls.length;
            const observed = await invoke({ ...input, observeSessionCommit: true });
            expect(observed).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
            // An Agent can only repair its input when the refusal names the field.
            expect(await invoke({ ...input, directory: '/tmp' })).toMatchObject({ ok: false, errorCode: 'invalid_parameters',
                details: { issues: expect.arrayContaining([expect.objectContaining({ path: ['directory'] })]) } });
            expect(transported).toHaveLength(1);
            expect(post).toHaveBeenCalledTimes(postCount);
        });
    });

    // These Machine Actions read the requester's own Account content, so even this computer's sign-in enters through
    // its Home. No local policy, native observation or Ask comes before that admission.
    const homeAdmittedActions = {
        'localServices.actions.restartManaged': {
            input: { requestId: 'restart', action: 'restart_managed',
                target: { kind: 'managed_service', machineId: 'own-machine', managedServiceId: 'service' }, force: false },
            expected: { ok: true, result: { kind: 'approval_request_created', actionId: 'localServices.actions.restartManaged', artifactId: 'restart-review' } },
            settings: ActionsSettingsV1Schema.parse({ v: 1 }),
        },
        'machines.services.logs.read': {
            input: { serverId: 'srv_home', machineId: 'own-machine', serviceId: 'instance/db' },
            expected: { ok: true, result: { kind: 'page', page: {
                sourceRevision: 'container-a', text: 'db output', nextCursor: null, truncated: false } } },
            settings: setScopedActionApprovalPreference({ actionId: 'machines.services.logs.read', scope: { kind: 'environment', environmentId: 'environment-a' },
                surface: 'cli', mode: 'waived', settings: ActionsSettingsV1Schema.parse({ v: 1,
                    actions: { 'machines.services.logs.read': { approvalRequiredSurfaces: ['cli'] } } }) }),
        },
        'machines.services.adopt': {
            input: { serverId: 'srv_home', machineId: 'own-machine', serviceId: 'watched-compose',
                expectedGeneration: 'generation', requestKey: 'adopt', profiles: [], mode: 'review' },
            expected: { ok: true, result: { kind: 'review', reviewedDigest: `sha256:${'a'.repeat(64)}`,
                originalProfiles: 'unknown', document: 'services: {}', variables: [], services: [], profiles: [], availableProfiles: [] } },
            settings: ActionsSettingsV1Schema.parse({ v: 1 }),
        },
    } as const;
    it.each(Object.keys(homeAdmittedActions).flatMap(actionId => (['execute', 'prepare'] as const)
        .map(method => ({ actionId: actionId as keyof typeof homeAdmittedActions, method }))))(
        'admits own-Machine $actionId ($method) at its Account Home and runs it on the exact Machine', async ({ actionId, method }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-service-home-admission-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 0,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            writeDaemonState({ pid: process.pid, httpPort: 43123, startedAt: Date.now(), startedWithCliVersion: 'test',
                controlToken: 'fixture-control-token', machineId: 'own-machine', accountId: 'owner' });
            const { expected, settings } = homeAdmittedActions[actionId];
            const input = getActionSpec(actionId).inputSchema.parse(homeAdmittedActions[actionId].input);
            const keys = installationKeyPairFixture();
            const machine = { id: 'own-machine', kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
                installationId: 'installed', installationPublicKey: Buffer.from(keys.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url'),
                dataEncryptionKey: null, runnerContentKeyBinding: null,
                access: AccessibleMachineAccessV1Schema.parse({ custodian: { accountId: 'owner', displayName: 'Owner' },
                    role: 'manage', resourceMode: 'plain', accessState: 'ready' }) };
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (url.endsWith('/v1/machines/own-machine')) return { status: 200, data: { machine } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            const admittedInvocations: unknown[] = [];
            const homePost = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                expect(request.envelope.target).toEqual({ kind: 'machine', machineId: machine.id });
                expect(request.envelope).toMatchObject({ v: 1, input });
                if (url.endsWith('/execution-authorization')) {
                    expect(request.machineId).toBe(machine.id);
                    return { status: 200, data: { v: 1, token: 'machine-root', installationRecipient: installationRecipientAnswerFixture(keys, machine.installationId), binding: {
                        accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 0 },
                        accountEncryptionMode: 'plain', serverIdentityId: 'srv_home', machineId: machine.id, installationId: machine.installationId,
                        actionId, requestId: request.envelope.requestId, target: request.envelope.target,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) } } };
                }
                expect(url).toBe(`https://home.test/v1/actions/${actionId}`);
                const opened = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                    purpose: { kind: 'external_action' }, machineId: machine.id, installationId: machine.installationId,
                    serverIdentityId: 'srv_home', installationXWing: installationXWingFixture(keys.secretKey), includeInvocation: true });
                expect(opened?.credentials).toEqual({ token });
                admittedInvocations.push(opened?.invocation);
                return { status: 200, data: { v: 1, actionId, requestId: request.envelope.requestId, execution: expected } };
            });
            const loopbackExecutions: unknown[] = [];
            vi.stubGlobal('fetch', async (url: unknown) => {
                if (String(url).endsWith('/ping')) return Response.json({ status: 'ok' });
                loopbackExecutions.push(url);
                throw new Error('This Action requires original Account Home admission before Machine execution');
            });
            const executor = createCliActionExecutorFromCredentials({ credentials,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => settings,
                    getAccountSettings: () => accountSettingsParse({ actionsSettingsV1: settings }) } });
            const result = method === 'execute' ? await executor.execute(actionId, input, { surface: 'cli' })
                : await (async () => {
                    const prepared = await executor.prepare(actionId, input, { surface: 'cli' });
                    return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
                })();
            expect(result).toEqual(expected);
            expect(homePost.mock.calls.map(([url]) => url)).toEqual([
                `https://home.test/v1/actions/${actionId}/execution-authorization`,
                `https://home.test/v1/actions/${actionId}`,
            ]);
            expect(admittedInvocations).toHaveLength(1);
            expect(admittedInvocations[0]).toMatchObject({ surface: 'cli', authority: 'present_user', caller: { kind: 'host' } });
            expect(loopbackExecutions).toEqual([]);
        });
    });

    it.each([false, true])('routes protected CLI input through its existing Session custody before the native runtime is ready (other local daemon: %s)', async otherLocalDaemon => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-starting-session-input-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const secret = new Uint8Array(32).fill(17);
            const credentials = { token, encryption: { type: 'legacy' as const, secret }, credentialProvenance: 'stored_session' as const };
            const sessionId = 'c123456789012345678901234';
            const input = { sessionId: otherLocalDaemon ? 'startup' : sessionId,
                message: 'queue while starting', localId: 'startup-cli-input', reply: 'none' };
            const machineId = 'session-machine';
            const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'e2ee', share: null,
                metadata: encryptSessionPayload({ ctx: { encryptionKey: secret, encryptionVariant: 'legacy' },
                    payload: { machineId, path: '/workspace', flavor: 'claude' } }) });
            if (otherLocalDaemon) writeDaemonState({ pid: process.pid, httpPort: 43123, startedAt: Date.now(), startedWithCliVersion: 'test',
                controlToken: 'fixture-control-token', machineId: 'other-machine', accountId: 'requester' });
            const requests: unknown[] = [];
            onTestFinished(installAxiosRequestMethodAdapter());
            // HTTP is substituted; credential provenance, Session decryption,
            // target selection, encrypted dispatch and output parsing stay real.
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'e2ee', version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
                if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
                if (new URL(url).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
                throw new Error(`Unexpected HTTP read: ${url}`);
            });
            vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                if (url.endsWith('/v2/sessions/lookup-by-tags')) {
                    expect(body).toEqual({ tags: ['startup'] });
                    return { status: 200, data: { sessions: [session] } };
                }
                // This computer's own sign-in queues at Home for the Session's own Machine, before that Machine is ready.
                expect(url).toBe(`https://home.test/v2/sessions/${sessionId}/pending`);
                expect(body).toMatchObject({ localId: input.localId, messageRole: 'user' });
                expect(body).not.toHaveProperty('content');
                expect(decryptSessionPayload({ ctx: { encryptionKey: secret, encryptionVariant: 'legacy' }, ciphertextBase64: (body as { ciphertext: string }).ciphertext }))
                    .toMatchObject({ content: { text: input.message } });
                requests.push(body);
                return { status: 200, data: { didWrite: true, terminal: false } };
            });
            const executor = createCliActionExecutorFromCredentials({ credentials,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            expect(await executor.execute('session.message.send', input, { surface: 'cli' }))
                .toEqual({ ok: true, result: { status: 'accepted', localId: input.localId } });
            expect(await executor.execute('session.message.send', input,
                { surface: 'cli', externalActionTarget: { kind: 'machine', machineId: 'wrong-machine' } }))
                .toMatchObject({ ok: false, errorCode: 'target_unavailable' });
            const pinned = createCliActionExecutorFromCredentials({ credentials, machineId,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            expect(await pinned.execute('session.message.send', input, { surface: 'cli',
                externalActionTarget: { kind: 'machine', machineId } }))
                .toEqual({ ok: true, result: { status: 'accepted', localId: input.localId } });
            const mismatched = createCliActionExecutorFromCredentials({ credentials,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test', machineId: 'wrong-machine',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            expect(await mismatched.execute('session.message.send', input, { surface: 'cli' }))
                .toMatchObject({ ok: false, errorCode: 'target_unavailable' });
            expect(requests).toHaveLength(2);
            expect(requests[0]).not.toHaveProperty('targetMachineId');
            expect(requests[1]).toHaveProperty('targetMachineId', machineId);
        });
    });

    it.each([
        { explicitMachine: false, daemonAccountId: 'owner' },
        { explicitMachine: true, daemonAccountId: 'owner' },
        { explicitMachine: false, daemonAccountId: null },
        { explicitMachine: false, daemonAccountId: 'another-account' },
    ])('retains a blocking private result on the same-Account daemon invocation without ingress opt-in (%j)', async ({ explicitMachine, daemonAccountId }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-live-result-admission-', }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            if (daemonAccountId) writeDaemonState({ pid: process.pid, httpPort: 43123, startedAt: Date.now(), startedWithCliVersion: 'test',
                controlToken: 'fixture-control-token', machineId: 'own-machine', accountId: daemonAccountId });
            const outputSchema = getActionSpec('mcp.servers.signIn.start').outputSchema;
            if (!outputSchema) throw new Error('Sign-in requires a schema-backed result');
            const result = { ok: true, result: outputSchema.parse({
                attemptId: 'attempt', machineId: 'own-machine', authorizationUrl: 'https://issuer.fixture.test/authorize', expiresAtMs: 5000 }) };
            // Only the daemon HTTP transport is substituted. The credentialed
            // factory, Machine publication, authority and response parser stay real.
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (daemonAccountId !== 'owner' && url.endsWith('/v1/machines')) return { status: 200, data: [] };
                throw new Error('Unexpected Home request');
            });
            vi.spyOn(axios, 'post').mockRejectedValue(new Error('Unexpected Home mutation'));
            const requests: unknown[] = [];
            vi.stubGlobal('fetch', async (url: unknown, options: RequestInit) => {
                if (String(url).endsWith('/ping')) return Response.json({ status: 'ok' });
                expect(String(url)).toBe('http://127.0.0.1:43123/actions/root/execute');
                expect(options.headers).toMatchObject({ 'x-happier-daemon-token': 'fixture-control-token' });
                // Human approval follows this caller's lifetime, without the
                // generic daemon-control timeout creating a competing signal.
                expect(options.signal).toBeUndefined();
                requests.push(JSON.parse(String(options.body)));
                return Response.json(result);
            });
            const executor = createCliActionExecutorFromCredentials({ credentials,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                ...(explicitMachine ? { machineId: 'own-machine' } : {}),
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
                    actions: { 'mcp.servers.signIn.start': { approvalRequiredSurfaces: ['cli'] } } }) } });
            expect(await executor.execute('mcp.servers.signIn.start', { serverId: 'fixture' }, { surface: 'cli' }))
                .toEqual(daemonAccountId === 'owner' ? result : { ok: false, errorCode: 'daemon_unavailable', error: 'daemon_unavailable' });
            expect(requests).toEqual(daemonAccountId === 'owner'
                ? [{ actionId: 'mcp.servers.signIn.start', actionRequestId: expect.any(String), input: { serverId: 'fixture' },
                    ...(explicitMachine ? { target: { kind: 'machine', machineId: 'own-machine' } } : {}) }]
                : []);
        });
    });

    it('keeps default private-result administration reachable through Home when no local daemon is installed', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-live-result-remote-' }, async () => {
            const currentness = await createRequesterCurrentnessSocketHarness();
            onTestFinished(() => currentness.close());
            onTestFinished(() => resetActiveAccountSettingsSnapshotForTests());
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            onTestFinished(installAxiosRequestMethodAdapter());
            setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
                settingsVersion: 1, loadedAtMs: Date.now(), settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
            vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
                if (new URL(url).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
                    expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                    return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
                }
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
                    settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
                if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'owner' } };
                if (url.endsWith('/v1/account/entity-rows/mcp')) return { status: 200, data: McpServerCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
                    content: { t: 'plain', v: { v: 1, bindings: [], servers: [{ id: 'fixture', name: 'fixture', transport: 'http',
                        remote: { url: 'https://issuer.fixture.test/mcp', headers: {}, auth: { kind: 'oauth' } },
                        env: {}, createdAt: 1, updatedAt: 1 }] } } }) };
                if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
                if (url.endsWith('/v1/machines/remote-machine')) return { status: 200, data: { machine: {
                    id: 'remote-machine', kind: 'persistent', storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                    revokedAt: null, replacedByMachineId: null,
                } } };
                if (url.endsWith('/v1/machines')) return { status: 200, data: [{ id: 'remote-machine', active: true,
                    activeAt: Date.now(), kind: 'persistent', revokedAt: null, replacedByMachineId: null,
                    access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage',
                        resourceMode: 'plain', accessState: 'ready' } }] };
                throw new Error(`Unexpected Home request: ${url}`);
            });
            const result = { ok: true, result: { attemptId: 'attempt', machineId: 'remote-machine',
                authorizationUrl: 'https://issuer.fixture.test/authorize', expiresAtMs: 5000 } };
            const requests: unknown[] = [];
            vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                // Account authentication selects executable custody before Machine RPC.
                const availability = readBundledPluginAvailabilityHttpFixture(new URL(url).pathname, body);
                if (availability) return { status: 200, data: availability };
                throw new Error('MCP sign-in must use its current catalog and Machine transport');
            });
            // Home HTTP and the real Socket.IO peer are the only substituted
            // boundaries; MCP and Connected Account composition remain real.
            currentness.server.on('connection', socket => socket.on('rpc-call', (packet, acknowledge) => {
                requests.push(packet);
                expect(packet.method).toMatch(/^remote-machine:/);
                if (packet.method === `remote-machine:${CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD}`) {
                    expect(packet.params.command).toMatchObject({ operation: 'describeService', service: HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1 });
                    acknowledge({ ok: true, result: { status: 'described', service: HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1,
                        descriptor: { id: HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1.localId, title: 'MCP sign-in',
                            authentication: { defaultModeId: 'oauth', modes: [{ id: 'oauth', kind: 'oauthAuthorizationCode',
                                callbackUrl: 'https://cloud.happier.dev/oauth/mcp/callback', pkce: 'required', outcomeReconciliation: 'none' }] } },
                        accounts: [], operationTransport: { kind: 'v4' }, occurrenceId: 'host-occurrence', sourceCustody: { kind: 'host' } } });
                } else {
                    expect(packet.method).toBe(`remote-machine:${CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD}`);
                    expect(packet.params.command).toMatchObject({ operation: 'beginConnect', service: HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1, modeId: 'oauth' });
                    acknowledge({ ok: true, result: { status: 'awaitingOAuth', attemptId: 'attempt',
                        authorizationUrl: 'https://issuer.fixture.test/authorize', expiresAtMs: 5000,
                        callbackUrl: 'https://cloud.happier.dev/oauth/mcp/callback' } });
                }
            }));
            const admittedCatalog = await runWithServerHttpBaseUrl('https://home.test', () =>
                createCliMcpServerStore({ credentials, serverId: configuration.activeServerId }).readCatalogForOperation());
            expect(admittedCatalog, JSON.stringify(admittedCatalog)).toMatchObject({ status: 'ready', authority: 'active' });
            const executor = createCliActionExecutorFromCredentials({ credentials,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
                    approvalWaivedSurfaces: { 'mcp.servers.signIn.start': ['cli'] } }) } });
            const remoteResult = await executor.execute('mcp.servers.signIn.start', { serverId: 'fixture' }, { surface: 'cli' });
            expect(remoteResult, JSON.stringify(remoteResult)).toEqual(result);
            expect(requests).toHaveLength(2);
        });
    });

    it.each([
        { method: 'execute', placement: 'machine' },
        { method: 'prepare', placement: 'machine' },
        { method: 'execute', placement: 'account' },
    ] as const)('uses selected-Machine plugin discovery without borrowing Account custody ($method/$placement)', async ({ method, placement }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-plugin-selected-machine-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            const id = 'acme.source/actions/discover';
            const descriptor = PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse({ actionSpec: {
                id, title: 'Discover', description: null, safety: 'safe', executionPlacement: placement,
                placements: [], slash: null, bindings: null, examples: null, surfaces: { cli: true }, inputHints: null,
                inputSchema: { type: 'object' } } });
            // Only Home/daemon HTTP is substituted. Account placement, credential
            // provenance, target selection and both Action factories stay real.
            const homeRequests: unknown[] = [];
            const keys = installationKeyPairFixture();
            const selectedMachine = { id: 'selected-machine', active: true, activeAt: Date.now(), kind: 'persistent',
                installationId: 'installed', installationPublicKey: Buffer.from(keys.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url'),
                dataEncryptionKey: null, runnerContentKeyBinding: null,
                revokedAt: null, replacedByMachineId: null, access: { custodian: { accountId: 'owner', displayName: 'Owner' },
                    role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                homeRequests.push({ method: 'get', url });
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (url.endsWith('/v1/machines')) return { status: 200, data: [selectedMachine] };
                if (url.endsWith('/v1/machines/selected-machine')) return { status: 200, data: { machine: selectedMachine } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            const routed: string[] = [];
            vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
                homeRequests.push({ method: 'post', url, body });
                if (url.endsWith(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'])) return { status: 200,
                    data: { availabilityCursor: 1, pluginIds: [], intentReads: [], failedPluginIds: [] } };
                if (url.endsWith(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'])) return { status: 200,
                    data: { availabilityCursor: 1, hostingCapability: { enabled: true, maxArtifactBytes: 16777216, maxAccountBytes: 268435456 },
                        intent: null, release: null, uiArtifacts: [], packageAssets: [] } };
                const actionId = url.endsWith('/v1/actions/action.spec.get') ? 'action.spec.get' : 'action.invoke';
                const minting = url === 'https://home.test/v1/actions/action.invoke/execution-authorization';
                if (!minting) expect(url).toBe(`https://home.test/v1/actions/${actionId}`);
                // The invoked Action may read Account content, so its Machine takes the caller's own sealed admission.
                const signed = actionId === 'action.invoke' ? ExternalActionExecutionAuthorizationRequestV1Schema.parse(body) : null;
                if (minting || !signed) expect(options?.headers).toMatchObject({ [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' });
                const envelope = (signed?.envelope ?? body) as { requestId: string; target: { kind: 'machine'; machineId: string }; input: unknown };
                expect(envelope.target).toEqual({ kind: 'machine', machineId: 'selected-machine' });
                expect(envelope.input).toEqual(actionId === 'action.spec.get' ? { id }
                    : { action: { pluginId: 'acme.source', localId: 'discover' }, input: { limit: 100 } });
                if (minting && signed) return { status: 200, data: { v: 1, token: 'invoke-root', installationRecipient: installationRecipientAnswerFixture(keys, 'installed'), binding: {
                    accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 4 },
                    accountEncryptionMode: 'plain', serverIdentityId: 'srv_home', machineId: selectedMachine.id, installationId: 'installed',
                    actionId, contributedActionId: id, requestId: envelope.requestId, target: envelope.target,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(signed.envelope) } } };
                if (signed) expect(openExternalActionRequesterAccountContextV1({ authorization: signed.executionAuthorization,
                    purpose: { kind: 'external_action' }, machineId: selectedMachine.id, installationId: 'installed',
                    serverIdentityId: 'srv_home', installationXWing: installationXWingFixture(keys.secretKey), includeInvocation: true }))
                    .toMatchObject({ credentials: { token }, invocation: { authority: 'account_automation' } });
                routed.push(actionId);
                return { status: 200, data: { v: 1, actionId, requestId: envelope.requestId,
                    execution: { ok: true, result: actionId === 'action.spec.get' ? descriptor : { candidates: ['retained'] } } } };
            });
            vi.stubGlobal('fetch', async () => { throw new Error('A separate CLI identity has no local daemon'); });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test', machineId: 'selected-machine',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            const run = async (actionId: 'action.spec.get' | 'action.invoke', input: unknown) => {
                const context = { surface: 'cli' as const, authority: 'account_automation' as const };
                if (method === 'execute') return await executor.execute(actionId, input, context);
                const before = [...routed];
                const prepared = await executor.prepare(actionId, input, context);
                expect(routed).toEqual(before);
                if (prepared.kind !== 'ready') return prepared.result;
                const result = await prepared.invocation.run();
                expect(await prepared.invocation.run()).toEqual(result);
                return result;
            };
            const discovered = await run('action.spec.get', { id });
            if (placement === 'account') {
                expect(discovered, JSON.stringify(homeRequests)).toMatchObject({ ok: false, errorCode: 'plugin_action_execution_placement_unavailable' });
                expect(routed).toEqual(['action.spec.get']);
                return;
            }
            expect(discovered, JSON.stringify(homeRequests)).toEqual({ ok: true, result: descriptor });
            expect(await run('action.invoke', { action: { pluginId: 'acme.source', localId: 'discover' }, input: { limit: 100 } }))
                .toEqual({ ok: true, result: { candidates: ['retained'] } });
            // One exact descriptor per invocation, then the effect: no inventory
            // fan-out or fallback to a different daemon on refusal.
            expect(routed).toEqual(['action.spec.get', 'action.spec.get', 'action.invoke']);
        });
    });

    it.each([
        { actionId: 'session.read_state.set', input: { sessionId: 'session-one', state: 'read' }, method: 'execute',
            output: { state: 'read', lastViewedSessionSeq: 7, didChange: true } },
        { actionId: 'action.spec.search', input: { query: 'qzxvwk' }, method: 'execute', output: { actionSpecs: [] } },
    ] as const)('keeps an own-Machine terminal $actionId $method on its authenticated daemon ingress', async ({ actionId, input, method, output }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-terminal-action-admission-', }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 0,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            const serverId = configuration.activeServerId;
            writeDaemonState({ pid: process.pid, httpPort: 43123, startedAt: Date.now(), startedWithCliVersion: 'test',
                controlToken: 'fixture-control-token', machineId: 'own-machine', accountId: 'owner' });
            const outputSchema = getActionSpec(actionId).outputSchema;
            if (!outputSchema) throw new Error('Fixture requires a schema-backed Action');
            const expected = { ok: true, result: outputSchema.parse(output) };
            // HTTP is the boundary; credential, exact daemon discovery and Action composition stay real.
            vi.spyOn(axios, 'get').mockRejectedValue(new Error('Unexpected Home request'));
            vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                const availability = readBundledPluginAvailabilityHttpFixture(new URL(String(url)).pathname, body);
                return availability ? { status: 200, data: availability } : { status: 401, data: { error: 'invalid_token' } };
            });
            // An explicit Machine uses the original CLI's signed root owner,
            // including the placement-aware plugin discovery/invocation path.
            let ingressRequests = 0;
            vi.stubGlobal('fetch', async (url: unknown, options: RequestInit) => {
                if (String(url).endsWith('/ping')) return Response.json({ status: 'ok' });
                ingressRequests++;
                expect(String(url)).toBe('http://127.0.0.1:43123/actions/root/execute');
                expect(options.headers).toMatchObject({ 'x-happier-daemon-token': 'fixture-control-token' });
                const body = JSON.parse(String(options.body));
                expect(body).toMatchObject({ actionId, input });
                return Response.json(expected);
            });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                serverId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test', machineId: 'own-machine',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            const result = method === 'execute' ? await executor.execute(actionId, input, { surface: 'cli' })
                : await (async () => {
                    const prepared = await executor.prepare(actionId, input, { surface: 'cli' });
                    return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
                })();
            expect(result, JSON.stringify(result)?.slice(0, 1500)).toEqual(expected);
            expect(ingressRequests).toBeGreaterThan(0);
        });
    });

    it.each([
        { explicitMachine: false, daemonAccountId: 'owner', own: true },
        { explicitMachine: true, daemonAccountId: 'owner', own: true },
        { explicitMachine: false, daemonAccountId: 'different-account', own: false },
    ])('routes a declared client Action only through its own Account daemon ($explicitMachine/$daemonAccountId)', async ({ explicitMachine, daemonAccountId, own }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-terminal-client-admission-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            const serverId = configuration.activeServerId;
            writeDaemonState({ pid: process.pid, httpPort: 43123, startedAt: Date.now(), startedWithCliVersion: 'test',
                controlToken: 'fixture-control-token', machineId: 'own-machine', accountId: daemonAccountId });
            const surface = { serverId: 'srv_home', accountId: 'owner',
                owner: { kind: 'project' as const, projectId: 'project', layoutId: 'notes' } };
            // Mock only HTTP: both Action factories, stored provenance and daemon discovery remain real.
            onTestFinished(installAxiosRequestMethodAdapter());
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (new URL(String(url)).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return {
                    status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }),
                };
                throw new Error('Own client placement must not need Home Machine admission');
            });
            vi.spyOn(axios, 'post').mockRejectedValue(new Error('A terminal is not a PAT'));
            vi.stubGlobal('fetch', async (url: unknown, options: RequestInit) => {
                if (String(url).endsWith('/ping')) return Response.json({ status: 'ok' });
                expect(String(url)).toBe('http://127.0.0.1:43123/actions/root/execute');
                expect(options.headers).toMatchObject({ 'x-happier-daemon-token': 'fixture-control-token' });
                expect(JSON.parse(String(options.body))).toMatchObject({ actionId: 'widgets.area.layout.select', input: { surface } });
                expect(new Headers(options.headers).get(AUTHORITY_CEILING_HEADER_V1)).toBe('account_automation');
                return Response.json({ ok: true, result: { surface } });
            });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                serverId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                ...(explicitMachine ? { machineId: 'own-machine' } : {}),
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            expect(await executor.execute('widgets.area.layout.select', { surface }, { surface: 'cli', authority: 'account_automation' }))
                .toEqual(own ? { ok: true, result: { surface } }
                    : { ok: false, errorCode: 'unavailable', error: 'noClient' });
        });
    });

    it.each([
        { start: 'explicit managed placement', preset: false },
        { start: 'Work Preset', preset: true },
        { start: 'requester Preset with a Saved Secret', preset: false, privatePreset: 'guest-preset' },
        { start: 'custodian-only Preset', preset: false, privatePreset: 'custodian-preset' },
    ])('carries inherited Team defaults and $start to the receiving Machine', async ({ preset, privatePreset }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-inherited-team-defaults-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            const custodianAccountId = privatePreset ? 'machine-owner' : 'owner';
            const createProfileRow = (id: string, savedSecretId: string) => ProfileRecordV1Schema.parse({
                v: 1, id, enabled: true, definition: { kind: 'inline', profile: {
                    v: SESSION_PRESET_BODY_VERSION, id, name: id, createdAt: 1, updatedAt: 1,
                    placement: { kind: 'managed' }, envVarRequirements: [{ name: 'TEST_ACCESS_TOKEN', kind: 'secret', required: true }],
                } }, secretBindings: { TEST_ACCESS_TOKEN: savedSecretId },
            });
            const requesterRow = privatePreset ? createProfileRow('guest-preset', 'guest-secret') : undefined;
            const custodianRow = privatePreset ? createProfileRow('custodian-preset', 'custodian-secret') : undefined;
            const keys = installationKeyPairFixture();
            const machine = { id: 'remote-machine', kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
                installationId: 'installed', installationPublicKey: Buffer.from(keys.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url'),
                dataEncryptionKey: null, runnerContentKeyBinding: null,
                // Home names the person's access class; a start on another person's Machine needs it.
                accessClass: 'full',
                access: AccessibleMachineAccessV1Schema.parse({ custodian: { accountId: custodianAccountId, displayName: 'Owner' },
                    role: 'manage', resourceMode: 'plain', accessState: 'ready' }) };
            const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
            const agentTargetKey = 'agent:happier.agent.codex/codex';
            const managedDefaults = { team: {
                permissionModeByAgentTargetKey: { [agentTargetKey]: 'read-only' },
                modelByAgentTargetKey: { [agentTargetKey]: { v: 2, updatedAt: 1, ref: {
                    source: 'team_resource', teamId: 'team', resourceId: '2eda983b-875b-4028-a0d1-f800449ec1f3',
                    expectedResourceRevision: 0, deliveryMode: 'brokered', agentTargetKey, modelId: 'muse-spark-1.3-contributor' } } },
            }, groups: {} };
            const team = TeamSummaryV1Schema.parse({ id: 'team', name: 'Team', description: null, logo: null, archivedAt: null, recovery: null,
                policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
                    defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null,
                    managedDefaults, homeDefaults: null }, managedDefaultsGroupIds: [], viewerRole: 'member',
                capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true }, admission: resolveTeamAdmissionProjectionV1(), counts: null });
            const work = preset ? readBuiltInSessionPreset('builtin:work') : undefined;
            if (preset && !work) throw new Error('Expected the Work Preset');
            const input = { creationKey: 'inherited-team-model', executionTarget: { serverId: 'srv_home', machineId: machine.id },
                ...(work || privatePreset ? { profileId: work?.id ?? privatePreset } : { directory: { kind: 'managed' as const } }),
                agentTarget, primaryTeamId: team.id };
            // Home reports a plaintext Account with no Role overrides.
            if (work || privatePreset) {
                const scopeKey = runWithServerHttpBaseUrl('https://home.test', () => resolveAccountSettingsScopeKey(credentials));
                setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
                    scopeKey, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [] });
                onTestFinished(resetActiveAccountSettingsSnapshotForTests);
            }
            const transferControl = { status: 'present' as const, revision: 1, content: { t: 'plain' as const, v: {
                v: 1 as const, phase: 'active' as const, sourceSettingsVersion: 1, migratedLogicalRevision: 1, inventory: [],
            } } };
            const profileReads: string[] = [];
            // Each Account has its own Preset; the sign-in on the request decides whose rows Home reads.
            const profileRowOf = <Row>(authorization: unknown, requester: Row, custodian: Row): Row => {
                const own = authorization === `Bearer ${token}`;
                profileReads.push(own ? 'requester' : 'custodian');
                return own ? requester : custodian;
            };
            vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
                if (url.endsWith(PROFILE_TRANSFER_ROUTE_V1)) return { status: 200, data: transferControl };
                if (url.endsWith(`${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`)) return { status: 200, data: { status: 'absent' } };
                if (url.endsWith(`${PROFILE_ROWS_ROUTE_V1}/reference-guard`)) return { status: 200, data: { status: 'ready', revision: 1 } };
                if (new URL(url, 'https://home.test').pathname === PROFILE_ROWS_ROUTE_V1 && requesterRow && custodianRow) {
                    const row = profileRowOf(options?.headers?.Authorization, requesterRow, custodianRow);
                    return { status: 200, data: ProfileRowsListResponseV1Schema.parse({
                        status: 'listed', rows: [{ id: row.id, revision: 1, content: { t: 'plain', v: row } }],
                        nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl,
                    }) };
                }
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
                    mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
                if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
                if (url.endsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1)) return { status: 200, data: PromptLibraryRowsListResponseV1Schema.parse({
                    status: 'listed', rows: [{ key: 'role-overrides', revision: 1,
                        content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {} } } } }],
                }) };
                if (new URL(url, 'https://home.test').pathname === '/v1/artifacts') {
                    return { status: 200, data: artifactListResponse(url, []) };
                }
                if (url.endsWith('/v1/machines')) return { status: 200, data: [machine] };
                if (url.endsWith(`/v1/machines/${machine.id}`)) return { status: 200, data: { machine } };
                throw new Error(`Unexpected Home GET ${url}`);
            });
            vi.spyOn(axios, 'request').mockImplementation(async request => {
                const path = new URL(String(request.url)).pathname;
                if (path === '/v1/teams/get') return { status: 200, data: team };
                if (path === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
                if (path === '/v1/machines/managed/actions/list') return { status: 200, data: { machines: [] } };
                throw new Error(`Unexpected Home request ${path}`);
            });
            let receivedDefaults: unknown;
            let receivedPresetBindings: unknown;
            let receivingAccount: unknown;
            const dispatched: unknown[] = [];
            vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
                const otherComputer = answerOtherComputerSignIn(url, body, options);
                if (otherComputer) return otherComputer;
                if (url.endsWith(PROFILE_RECORD_READ_ROUTE_V1) && requesterRow && custodianRow) {
                    const row = profileRowOf(options?.headers?.Authorization, requesterRow, custodianRow);
                    return { status: 200, data: ProfileRowReadWithTransferV1Schema.parse({ transferControl,
                        row: row.id === (body as { id: string }).id
                            ? { status: 'present', revision: 1, content: { t: 'plain', v: row } } : { status: 'absent' } }) };
                }
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                if (url.endsWith('/execution-authorization')) return { status: 200, data: { v: 1, token: 'root-proof', installationRecipient: installationRecipientAnswerFixture(keys, 'installed'), binding: {
                    accountId: 'owner', custodianAccountId, authentication: { kind: 'account', tokenEpoch: 4 },
                    accountEncryptionMode: 'plain', serverIdentityId: 'srv_home', machineId: machine.id, installationId: 'installed',
                    actionId: 'session.spawn_new', requestId: request.envelope.requestId, target: request.envelope.target,
                    projectSessionDefaultsAdmission: projectExternalActionProjectSessionDefaultsEnvelopeAdmissionV1({
                        actionId: 'session.spawn_new', envelope: request.envelope }),
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) } } };
                const opened = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                    purpose: { kind: 'external_action' }, machineId: machine.id, installationId: 'installed',
                    serverIdentityId: 'srv_home', installationXWing: installationXWingFixture(keys.secretKey), includeInvocation: true });
                receivingAccount = request.executionAuthorization?.binding.accountId;
                receivedDefaults = opened?.invocation?.sessionCreationDefaults?.context;
                receivedPresetBindings = opened?.invocation?.admittedPresetSecretBindingsV1;
                if (request.envelope.v !== 1) throw new Error('This signed Home fixture is plaintext');
                dispatched.push(request.envelope.input);
                return { status: 200, data: { v: 1, actionId: 'session.spawn_new', requestId: request.envelope.requestId,
                    execution: { ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' } } } };
            });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                resolveServerFeaturesSnapshot: async () => ({ status: 'unsupported', reason: 'endpoint_missing' }),
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            const result = await executor.execute('session.spawn_new', input, { surface: 'cli', actionRequestId: 'inherited-team-model' });
            if (privatePreset) {
                expect(new Set(profileReads), JSON.stringify(result)).toEqual(new Set(['requester']));
            }
            if (privatePreset === 'custodian-preset') {
                expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { reason: 'profile_unavailable' } });
                expect(dispatched).toEqual([]);
                return;
            }
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'accepted' } });
            expect(receivingAccount).toBe('owner');
            expect(receivedDefaults).toMatchObject({ primaryTeamId: team.id, teamDefaults: team.policy.managedDefaults });
            expect(dispatched).toHaveLength(1);
            expect(dispatched[0]).toMatchObject({ agentTarget, directory: { kind: 'managed' } });
            expect(dispatched[0]).not.toHaveProperty('admittedPresetSecretBindingsV1');
            expect(receivedPresetBindings).toEqual(privatePreset ? {
                requirements: [{ name: 'TEST_ACCESS_TOKEN', required: true }],
                bindings: { TEST_ACCESS_TOKEN: { ref: 'guest-secret' } },
            } : work ? { requirements: [], bindings: {} } : undefined);
            if (work) expect(dispatched[0]).toMatchObject({
                profileId: work.id, roleId: work.startsAs?.kind === 'role' ? work.startsAs.roleId : undefined, initialToolCalls: 'hidden',
            });
        });
    });

    it.each([
        { outerTarget: false, daemonAccountId: 'owner', authority: undefined, errorCode: null },
        { outerTarget: false, daemonAccountId: 'owner', authority: undefined, errorCode: null, machineInitiallyOffline: true },
        { outerTarget: false, daemonAccountId: 'owner', authority: undefined, errorCode: 'machine_offline', machineInitiallyOffline: true },
        { outerTarget: false, daemonAccountId: 'owner', authority: undefined, errorCode: 'server_unreachable', requesterProbeUnavailable: true },
        { outerTarget: false, daemonAccountId: 'owner', authority: undefined, errorCode: null, discoverIdentity: true },
        { outerTarget: false, daemonAccountId: 'owner', authority: undefined, errorCode: null, discoverIdentity: true, prepare: true },
        { outerTarget: true, daemonAccountId: 'owner', authority: undefined, errorCode: null },
        // Original-Account Home admission owns Machine authority independently
        // of an unrelated local daemon publication.
        { outerTarget: false, daemonAccountId: 'different-account', authority: undefined, errorCode: null },
        { outerTarget: false, daemonAccountId: 'owner', authority: 'account_automation', errorCode: null },
    ] as const)('preserves exact Home/Account and terminal authority (%j)', async scenario => {
        const { outerTarget, daemonAccountId, authority, errorCode } = scenario;
        await withConfiguredDaemonTestHome({ prefix: 'happier-terminal-create-admission-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            const serverId = configuration.activeServerId;
            writeDaemonState({ pid: process.pid, httpPort: 43123, startedAt: Date.now(), startedWithCliVersion: 'test',
                controlToken: 'fixture-control-token', machineId: 'own-machine', accountId: daemonAccountId });
            const input = SessionSpawnNewInputV2Schema.parse({ creationKey: 'terminal-create',
                executionTarget: { serverId, machineId: 'own-machine' }, directory: { kind: 'managed' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } });
            const keys = installationKeyPairFixture();
            const machine = { id: 'own-machine', kind: 'persistent', active: !('machineInitiallyOffline' in scenario), revokedAt: null, replacedByMachineId: null,
                installationId: 'installed', installationPublicKey: Buffer.from(keys.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url'),
                dataEncryptionKey: null, runnerContentKeyBinding: null,
                access: AccessibleMachineAccessV1Schema.parse({ custodian: { accountId: 'owner', displayName: 'Owner' },
                    role: 'manage', resourceMode: 'plain', accessState: 'ready' }) };
            const admittedInvocations: unknown[] = [];
            // HTTP and persisted daemon publication are the system boundaries;
            // credential provenance, target resolution and both Action factories are real.
            vi.spyOn(axios, 'get').mockImplementation(async (url) => {
                if ('requesterProbeUnavailable' in scenario) throw new AxiosError('connect ECONNREFUSED 127.0.0.1:3005', 'ECONNREFUSED');
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (url.endsWith('/v1/machines/own-machine')) return { status: 200, data: { machine } };
                throw new Error(`Unexpected HTTP read: ${url}`);
            });
            const homePost = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                expect(request.envelope.target).toEqual({ kind: 'machine', machineId: machine.id });
                if (url.endsWith('/execution-authorization')) {
                    expect(request.machineId).toBe(machine.id);
                    return { status: 200, data: { v: 1, token: 'terminal-create-root', installationRecipient: installationRecipientAnswerFixture(keys, machine.installationId), binding: {
                        accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 4 },
                        accountEncryptionMode: 'plain', serverIdentityId: 'srv_home', machineId: machine.id, installationId: machine.installationId,
                        actionId: 'session.spawn_new', requestId: request.envelope.requestId, target: request.envelope.target,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) } } };
                }
                expect(url).toBe('https://home.test/v1/actions/session.spawn_new');
                const opened = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                    purpose: { kind: 'external_action' }, machineId: machine.id, installationId: machine.installationId,
                    serverIdentityId: 'srv_home', installationXWing: installationXWingFixture(keys.secretKey), includeInvocation: true });
                expect(opened?.credentials).toEqual({ token });
                admittedInvocations.push(opened?.invocation);
                if (errorCode === 'machine_offline') {
                    const refusal = projectExternalActionHttpError('target_unavailable', request.envelope.requestId, undefined, undefined, undefined,
                        { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' });
                    return { status: refusal.statusCode, data: refusal.payload };
                }
                return { status: 200, data: { v: 1, actionId: 'session.spawn_new', requestId: request.envelope.requestId,
                    execution: { ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' } } } };
            });
            const loopbackExecutions: unknown[] = [];
            vi.stubGlobal('fetch', async (url: unknown) => {
                if (String(url).endsWith('/ping')) return Response.json({ status: 'ok' });
                loopbackExecutions.push(url);
                throw new Error('Home-admitted Session creation must not execute on a local daemon');
            });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                serverId, serverIdentityId: 'discoverIdentity' in scenario ? undefined : 'srv_home', serverApiUrl: 'https://home.test',
                resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated',
                    features: FeaturesResponseSchema.parse({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_home' } } }) }),
                ...(outerTarget ? { machineId: 'own-machine' } : {}),
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            const context = { surface: 'cli' as const, ...(authority ? { authority } : {}) };
            const result = 'prepare' in scenario
                ? await (async () => {
                    const prepared = await executor.prepare('session.spawn_new', input, context);
                    return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
                })()
                : await executor.execute('session.spawn_new', input, context);
            if (errorCode === null) expect(result, JSON.stringify({ result, admittedInvocations })).toEqual(
                { ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' } });
            else if (errorCode === 'machine_offline') expect(result, JSON.stringify(result)).toMatchObject({
                ok: false, errorCode, details: { reason: 'machine_offline', remedy: 'reconnect_machine' },
            });
            else expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode, error: errorCode });
            expect(loopbackExecutions).toEqual([]);
            if ('requesterProbeUnavailable' in scenario) expect(homePost).not.toHaveBeenCalled();
            else {
                expect(admittedInvocations).toHaveLength(1);
                expect(admittedInvocations[0]).toMatchObject({ surface: 'cli', authority: authority ?? 'present_user', caller: { kind: 'host' } });
            }
        });
    });
});
