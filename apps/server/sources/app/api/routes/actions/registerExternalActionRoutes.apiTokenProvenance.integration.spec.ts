import { signExternalActionMachineRequestV1 } from "@happier-dev/protocol/actions/externalActionMachineSignature";
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1, verifyExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import Fastify from "fastify";
import fastifyRateLimit from "@fastify/rate-limit";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ZodTypeProvider } from "fastify-type-provider-zod";
import { ExternalActionHttpErrorSchema, parseExternalActionResponseEnvelopeV1, prepareExternalActionResponseEnvelopeV1, sealExternalActionRequestV2 } from "@happier-dev/protocol/actions";
import { API_TOKEN_FULL_GRANT_V1, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER,
    ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, createDeploymentApprovalScopeResolverV1,
    DeploymentEnvironmentGetInputV1Schema } from "@happier-dev/protocol";
import { createDeploymentEnvironmentV1 } from '@happier-dev/deployments/testing/v1';
import { decodeBase64 } from "privacy-kit";
import { ApiTokenGrantV1Schema } from "@happier-dev/protocol/auth/apiTokenGrant";
import { AutomationV3RunMutationResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { ExternalActionDaemonDispatchRequestSchema, createExternalActionDaemonDispatchResponseV1,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
    type ExternalActionExecutionAuthorizationBindingV1 } from "@happier-dev/protocol/actions/externalActionApi";
import { computeExternalActionRequestEnvelopeDigestV1, encodeExternalActionResolvedTargetV1 } from "@happier-dev/protocol/actions/externalActionExecutionAuthorization";
import { Server } from "socket.io";

import { auth } from "@/app/auth/auth";
import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { resolveApiRateLimitPluginOptions } from "@/app/api/utils/apiRateLimitPolicy";
import { createExternalActionDaemonDispatcher, type ExternalActionDaemonDispatcher, type ExternalActionForwardRpcCall } from "@/app/api/socket/externalActionDispatcher";
import { verifyCurrentExternalActionPrincipal } from "@/app/auth/externalActionExecutionAuthorization";
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { db } from "@/storage/db";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { inTx } from '@/storage/inTx';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createDeploymentEnvironmentInTx, loadDeploymentEnvironmentInTx,
    projectDeploymentEnvironmentHeader } from '@/app/deployments/deploymentEnvironmentService';
import { registerDeploymentRoutes } from '../deployments/deploymentRoutes';
import { readDeploymentEnvironmentControllerInTx } from '@/app/deployments/deploymentReadService';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions';

import { registerExternalActionRoutes } from "./registerExternalActionRoutes";
import { registerRemoteMcpRoutes } from "../mcp/registerRemoteMcpRoutes";
import { remoteMcpTestRequest } from "../mcp/remoteMcpTestWire";
import { MCP_PROTOCOL_VERSION_2026_07_28 } from "@happier-dev/protocol/mcp/protocol2026V1";
import { getActionSpec } from "@happier-dev/protocol/actions/actionSpecs";
import { SessionSpawnNewResultV1Schema } from "@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1";
import { registerAutomationV3Routes } from "../automations/registerAutomationV3Routes";
import { registerAccountProfileRoute } from '../account/registerAccountProfileRoute';
import { WidgetInstanceActionInputSchemasV1 } from '@happier-dev/protocol/widgets/actionsV1';
import { clientActionUnavailable } from '@happier-dev/protocol/actions/clientDispatchV1';
import { deleteAccountFixtures } from "@/testkit/deleteAccountFixtures";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { createEmptyActionAutomationPort } from "../../../../../../cli/src/testkit/actionTransportDeps";

function dispatchedResponse(response: unknown) {
    return {
        kind: "response" as const,
        prepared: prepareExternalActionResponseEnvelopeV1(response),
    };
}

function createTestApp(
    dispatch: ExternalActionDaemonDispatcher,
    configure?: (app: AppFastify) => void,
): AppFastify {
    const app = Fastify({ logger: false });
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    configure?.(typed);
    registerExternalActionRoutes(typed, { dispatch });
    return typed;
}

describe("registerExternalActionRoutes (API-token provenance) (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-external-action-pat-provenance-",
            initAuth: true,
            initEncrypt: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
            },
        });
    }, 120_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        harness.resetEnv();
        await db.machine.deleteMany();
        await deleteAccountFixtures();
    });

    afterAll(async () => {
        await harness.close();
    });

    it("tells an Embed's visitor why an Action failed in codes, and its owner in full", async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id,
            tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false } });
        const machineId = (await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id, active: true, lastActiveAt: new Date(),
            metadata: encodePlainMachineStoredContent({ host: 'computer', platform: 'linux' }), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } })).id;
        const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: ['messaging'], ids: ['session.open', 'session.model.set', 'session.spawn_new'] }, targets: { sessions: [session.id], machines: [machineId] },
            create: { machineId, agentTargetKey: 'agent:happier.agent.claude/claude', directory: 'managed', placement: { folderId: null, tagIds: [] } } });
        const token = async () => ({ accountId: account.id, tokenId: crypto.randomUUID(), grant, label: await preparePlainAccountApiTokenLabel(account.id, 'Embed') });
        const embed = await auth.createApiToken({ ...await token(), embedConfig: { v: 1, ui: { attachments: false }, newChat: null,
            organization: { folderId: null, tagIds: [] }, style: null } });
        const visitor = await auth.createApiToken({ ...await token(), parentTokenId: embed.tokenId, expiresAt: new Date(Date.now() + 600_000) });
        const words = 'MARK-COMPUTER: cannot read My Project/MARK-FOLDER';
        const startFailure = { kind: 'launch_error', code: 'agent_signed_out', message: words, childExit: { code: 1, signal: null, stderrHead: words } };
        const model = (modelId: string) => ({ kind: 'native', modelId });
        const transition = { status: 'restart_required', activeSelection: model('one'), requestedSelection: model('two') };
        const failureCause = { phase: 'session.open', errorClass: 'Error', errorCode: 'resume_failed', httpStatus: null };
        const issue = { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 1, sanitizedPreview: words };
        const input = { sessionId: session.id };
        const start = { kind: 'launch_error', code: 'agent_signed_out', message: 'The Session could not start.' };
        const spawn = { creationKey: 'new-chat', executionTarget: { serverId: await getOrCreateServerIdentityId(), machineId }, directory: { kind: 'managed' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
        const newChatRefusal = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: true, sessionId: session.id,
            launchError: { ...startFailure, code: 'child_exited' } });
        const toldRefusal = { ...newChatRefusal, launchError: { ...start, code: 'child_exited' } };
        SessionSpawnNewResultV1Schema.parse(toldRefusal);
        const cases: Array<{ actionId: 'session.spawn_new' | 'session.open' | 'session.model.set' | 'session.message.send'; input: object; told: object;
            execution: { ok: boolean; errorCode?: string; result?: { [key: string]: unknown }; [key: string]: unknown } }> = [
            { actionId: 'session.open', input, execution: { ok: false, errorCode: 'resume_failed', error: words, effectAttempted: true, failureCause, details: { errorDetail: startFailure } },
                told: { ok: false, errorCode: 'resume_failed', error: 'resume_failed', effectAttempted: true, failureCause, details: { errorDetail: start } } },
            { actionId: 'session.open', input, execution: { ok: false, errorCode: 'target_unavailable', error: words, details: { note: words } },
                told: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' } },
            { actionId: 'session.model.set', input: { ...input, modelId: 'two' },
                execution: { ok: false, errorCode: 'restart_required', error: words, details: { ...transition, reason: words } },
                told: { ok: false, errorCode: 'restart_required', error: 'restart_required', details: transition } },
            { actionId: 'session.message.send', input: { ...input, message: 'hello' }, execution: { ok: true, result: { status: 'accepted', localId: 'one', startFailure } },
                told: { ok: true, result: { status: 'accepted', localId: 'one', startFailure: start } } },
            { actionId: 'session.message.send', input: { ...input, message: 'hello' },
                execution: { ok: true, result: { status: 'failed', localId: 'one', code: 'session_input_turn_failed', runtimeIssueV1: issue } },
                told: { ok: true, result: { status: 'failed', localId: 'one', code: 'session_input_turn_failed',
                    runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', source: 'unknown', occurredAt: 1, code: 'answer_failed_for_now' } } } },
            { actionId: 'session.spawn_new', input: spawn, execution: { ok: true, result: newChatRefusal }, told: { ok: true, result: toldRefusal } },
            { actionId: 'session.spawn_new', input: spawn, execution: { ok: false, errorCode: 'spawn_failed', error: words, details: newChatRefusal },
                told: { ok: false, errorCode: 'spawn_failed', error: 'spawn_failed', details: toldRefusal } },
        ];
        let execution: unknown;
        const dispatch: ExternalActionDaemonDispatcher = async request => dispatchedResponse({ v: 1, actionId: request.actionId,
            requestId: request.envelope.requestId, execution });
        const app = createTestApp(dispatch, app => registerRemoteMcpRoutes(app, { dispatch }));
        await app.ready();
        try {
            for (const entry of cases) {
                execution = entry.execution;
                const ask = async (bearer: string) => {
                    const response = await app.inject({ method: 'POST', url: `/v1/actions/${entry.actionId}`, headers: { authorization: `Bearer ${bearer}` },
                        payload: { v: 1, requestId: crypto.randomUUID(), input: entry.input,
                            target: entry.actionId === 'session.spawn_new' ? { kind: 'machine', machineId } : { kind: 'session', sessionId: session.id } } });
                    expect(response.statusCode, response.body).toBe(200);
                    return parseExternalActionResponseEnvelopeV1(response.json())?.execution;
                };
                expect(await ask(embed.token), entry.actionId).toEqual(entry.execution);
                expect.soft(await ask(visitor.token), entry.actionId).toEqual(entry.told);
                const askTool = async (bearer: string) => (await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
                    headers: { authorization: `Bearer ${bearer}`, 'mcp-protocol-version': MCP_PROTOCOL_VERSION_2026_07_28 },
                    payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
                        name: getActionSpec(entry.actionId).bindings?.mcpToolName, arguments: entry.input } } }))).body;
                expect(await askTool(embed.token), entry.actionId).toContain('MARK-FOLDER');
                const toldTool = await askTool(visitor.token);
                expect.soft(toldTool, entry.actionId).toContain(entry.execution.errorCode ?? entry.execution.result?.status ?? entry.execution.result?.code);
                expect.soft(toldTool, entry.actionId).not.toContain('MARK-');
            }
        } finally {
            await app.close();
            await db.session.delete({ where: { id: session.id } });
        }
    });

    it("refuses an ungranted Open before stopped-Session publisher discovery", async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id,
            tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false } });
        const parent = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Embed parent') });
        const principal = await auth.verifyPat(parent.token);
        if (!principal.ok) throw new Error('Expected verified test parent');
        const sendOnly = await auth.createChildApiToken({ principal, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(principal.accountId, 'Send only'),
            expiresAt: new Date(Date.now() + 60_000),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: ['messaging', 'session_transcripts'], ids: ['session.user_action.answer'] },
                targets: { sessions: [session.id], machines: [] } }) });
        const canOpen = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Open'),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: ['session.open'] }, targets: { sessions: [session.id], machines: [] } }) });
        const io = new Server();
        const discovery = vi.spyOn(io, 'in');
        const app = createTestApp(createExternalActionDaemonDispatcher({ io,
            sessionPublisherPresence: createSessionPublisherPresence() }));
        io.attach(app.server);
        await app.ready();
        try {
            // Real bearer admission, stored grant, dispatcher, publisher owner and
            // strict HTTP response reader; the stopped Session has no publisher.
            for (const actionId of ['session.open', 'teams.list'] as const) for (const v of [1, 2] as const) {
                const denied = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
                    headers: { authorization: `Bearer ${sendOnly.token}` },
                    payload: { v, requestId: crypto.randomUUID(), target: { kind: 'session', sessionId: session.id },
                        ...(v === 1 ? { input: actionId === 'teams.list' ? {} : { sessionId: session.id } }
                            : { payload: { t: 'encrypted', c: 'opaque' } }) } });
                expect(denied.statusCode).toBe(403);
                expect(ExternalActionHttpErrorSchema.parse(denied.json())).toMatchObject({ error: 'credential_scope_denied' });
                // An HTTP refusal is intentionally outside the success envelope.
                // Consumers must read the strict error union on a non-2xx response.
                expect(parseExternalActionResponseEnvelopeV1(denied.json())).toBeNull();
            }
            // An unavailable target cannot hide a known action denial or incur
            // publisher transport reads. A granted Open still checks availability.
            expect(discovery).not.toHaveBeenCalled();
            const unavailable = await app.inject({ method: 'POST', url: '/v1/actions/session.open',
                headers: { authorization: `Bearer ${canOpen.token}` }, payload: { v: 1,
                    requestId: crypto.randomUUID(), target: { kind: 'session', sessionId: session.id }, input: { sessionId: session.id } } });
            expect(unavailable.statusCode).toBe(200);
            expect(unavailable.json()).toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable' } });
            expect(discovery).toHaveBeenCalled();
        } finally {
            await new Promise<void>(resolve => { io.close(() => resolve()); });
            await app.close();
            await db.session.delete({ where: { id: session.id } });
        }
    });

    it("routes an Environment-only CI deploy without granting its controller Machine and retains exact token consent", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const serverId = await getOrCreateServerIdentityId();
        const installationKeys = installationKeyPairFixture();
        const controller = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
            metadata: encodePlainMachineStoredContent({ host: 'ci-controller', platform: 'linux' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeys.publicKey), active: true,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        } });
        const source = await inTx(tx => createProjectSourceInTx(tx, account.id, { serverId,
            requestKey: crypto.randomUUID(), name: 'CI app', audience: [],
            repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'owner/app', cloneUrl: 'https://github.com/owner/app.git' }, protocol: 'https' },
        }));
        if (!source.ok) throw new Error(source.error);
        const content = createDeploymentEnvironmentV1().content;
        if (content.t !== 'plain') throw new Error('Expected plain Environment fixture');
        const artifact = await createArtifact({ actorUserId: account.id, artifactId: crypto.randomUUID(),
            header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'CI app' }), 'base64'),
            body: decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(content.v) }), 'base64'),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') });
        if (!artifact.ok) throw new Error(artifact.error);
        const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, account.id, { serverId,
            requestKey: crypto.randomUUID(), projectSourceId: source.source.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: controller.id, buildMachineId: controller.id,
            contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        }));
        if (!environment.ok) throw new Error(environment.error);
        const environmentId = environment.environmentId;
        const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: ["deployments.deploy", "action.operations.get"] },
            targets: { sessions: [], machines: [], environments: [environmentId] }, approve: false, create: null,
        });
        const deployment = { serverId, environmentId, deployApproval: 'automatic' as const };
        const pat = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Staging CI"), grant, deployment });
        const askToken = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, 'Independent Ask token'), grant, deployment: { ...deployment, deployApproval: 'ask' } });
        const forwarded: string[] = [];
        const admittedShas: string[] = [];
        const holds: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'][] = [];
        const holdArtifacts: string[] = [];
        let requireApproval = false;
        let issuedBinding: ExternalActionExecutionAuthorizationBindingV1 | undefined;
        const preparedInput = { serverId, environmentId, requestKey: '1-1', targetLinkId: 'runtime', sha: 'a'.repeat(40) };
        // Socket delivery is the boundary. Home's real ingress, persisted token,
        // grant evaluator and dispatcher decide the Environment-only request.
        const io = new Server();
        const forwardRpc: ExternalActionForwardRpcCall = async ({ callParams }) => {
            const request = ExternalActionDaemonDispatchRequestSchema.parse(callParams);
            const authorization = request.executionAuthorization;
            if (!authorization) throw new Error("Expected signed Environment admission");
            expect(authorization.binding.environmentId).toBe(environmentId);
            expect(authorization.binding.machineId).toBe(controller.id);
            expect(await verifyCurrentExternalActionPrincipal(authorization.binding)).not.toBeNull();
            forwarded.push(authorization.binding.machineId);
            if ('authentication' in authorization.binding) throw new Error('Expected token principal');
            const binding = authorization.binding;
            issuedBinding = binding;
            await expect(auth.mintExternalActionExecutionAuthorization({ ...binding, environmentId: 'forged-environment' },
                { input: preparedInput })).rejects.toMatchObject({ code: 'credential_scope_denied' });
            // The deployment port is the authenticated storage/effect transport
            // boundary. Its typed refusal must survive the real decoded executor.
            const executor = createActionExecutor({
                actionAutomations: createEmptyActionAutomationPort(account.id),
                resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async (actionId, input) => {
                    if (actionId !== 'deployments.environments.get') throw new Error('Unexpected scope read');
                    const read = DeploymentEnvironmentGetInputV1Schema.parse(input);
                    const loaded = await inTx(tx => loadDeploymentEnvironmentInTx(tx, account.id, read.serverId, read.environmentId));
                    return loaded.ok ? { ok: true,
                        environment: projectDeploymentEnvironmentHeader(loaded.row, read.serverId, loaded.admission), targetLinks: [] } : loaded;
                }),
                deploymentAction: (async (actionId, input) => {
                    if (actionId !== 'deployments.deploy' || !('sha' in input) || typeof input.sha !== 'string')
                        throw new Error('Expected exact CI deploy at the native transport boundary');
                    admittedShas.push(input.sha);
                    return { ok: false, error: 'deployment_conflict' };
                }) satisfies NonNullable<ActionExecutorDeps['deploymentAction']>,
                // Durable Artifact storage is the boundary; the executor builds
                // the real scoped approval and its signed execution origin.
                approvalsCreate: (async ({ request }) => {
                    if (request.v !== 2) throw new Error('Expected current scoped approval');
                    const origin = request.executionOriginV1;
                    expect(origin.externalActionInputSignature).toBeDefined();
                    expect(verifyExternalActionApprovalInputV1({ actionId: request.actionId, input: request.actionArgs,
                        authorizationToken: authorization.token, target: binding.target, publicKey: installationKeys.publicKey,
                        signature: origin.externalActionInputSignature! })).toBe(true);
                    const created = await createArtifact({ actorUserId: account.id, artifactId: crypto.randomUUID(),
                        header: decodeBase64(encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request)), 'base64'),
                        body: decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(request) }), 'base64'),
                        dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') });
                    if (!created.ok) throw new Error(created.error);
                    holds.push(request);
                    holdArtifacts.push(created.artifact.id);
                    return { artifactId: created.artifact.id };
                }) satisfies NonNullable<ActionExecutorDeps['approvalsCreate']>,
            } as unknown as ActionExecutorDeps);
            const context: ActionExecutorContext = { surface: 'api', authority: 'account_automation',
                serverId, serverIdentityId: serverId, runtimeAccountId: account.id, actionRequestId: request.envelope.requestId,
                actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: requireApproval
                    ? { 'deployments.deploy': { approvalRequiredSurfaces: ['api'] } } : {} }),
                externalActionExecutionAuthorization: authorization,
                originalActionEnvelope: request.envelope,
                signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ actionId: args.actionId,
                    input: args.input, authorizationToken: args.authorization.token, target: args.target,
                    requesterConfirmation: args.requesterConfirmation, sessionTargetsV1: args.sessionTargetsV1,
                    privateKey: installationKeys.secretKey }),
                externalActionTarget: binding.target, externalActionCredential: { accountId: binding.accountId,
                    principalId: binding.principalId, credentialId: binding.credentialId, grant: binding.grant } };
            if (request.envelope.v !== 1) throw new Error('Expected plain test request');
            const execution = await executor.execute('deployments.deploy', request.envelope.input, context);
            for (const substitute of ['another-environment', undefined]) {
                expect(await executor.execute('deployments.deploy', { ...preparedInput,
                    environmentId: substitute }, context)).toMatchObject({ ok: false });
            }
            return { ok: true, result: createExternalActionDaemonDispatchResponseV1(
                prepareExternalActionResponseEnvelopeV1({ v: 1, actionId: request.actionId,
                    requestId: request.envelope.requestId, execution })) };
        };
        const app = createTestApp(createExternalActionDaemonDispatcher({ io, forwardRpc }), registerDeploymentRoutes);
        io.attach(app.server);
        await app.listen({ host: '127.0.0.1', port: 0 });
        try {
            const response = await app.inject({ method: "POST", url: "/v1/actions/deployments.deploy",
                headers: { authorization: `Bearer ${pat.token}` }, payload: { v: 1, requestId: "ci-run-1",
                    target: { kind: 'machine', machineId: controller.id }, input: preparedInput } });
            // An explicit reviewed target is routing, not a grant to that Machine.
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json(), response.body).toMatchObject({ execution: { ok: false, errorCode: 'deployment_conflict' } });
            expect(forwarded).toEqual([controller.id]);
            expect(admittedShas).toEqual([preparedInput.sha]);
            expect(holds).toEqual([]);
            if (!issuedBinding) throw new Error('Expected issued Environment root');
            const submit = (token: string, requestId: string, input: unknown = preparedInput, actionId = 'deployments.deploy') =>
                app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers: { authorization: `Bearer ${token}` },
                    payload: { v: 1, requestId, target: { kind: 'machine', machineId: controller.id }, input } });
            // Saved Automatic survives a Production edit and varies only the
            // commit/request identity; a second token cannot borrow that choice.
            await db.deploymentEnvironment.update({ where: { id: environmentId }, data: { protection: 'production' } });
            const next = await submit(pat.token, 'ci-sha-b', { ...preparedInput, sha: 'b'.repeat(40), requestKey: 'ci-sha-b' });
            expect(next.statusCode, next.body).toBe(200);
            expect(next.json()).toMatchObject({ execution: { ok: false, errorCode: 'deployment_conflict' } });
            expect(admittedShas).toEqual(['a'.repeat(40), 'b'.repeat(40)]);
            const independent = await submit(askToken.token, 'independent-token');
            expect(independent.statusCode, independent.body).toBe(200);
            expect(independent.json(), independent.json().execution?.errorCode).toMatchObject({ execution: { ok: true, result: { kind: 'approval_request_created' } } });
            // The Automatic saved on this token is the more specific choice, so the Account's Ask doesn't override it.
            requireApproval = true;
            const stricter = await submit(pat.token, 'stricter-policy');
            expect(stricter.statusCode, stricter.body).toBe(200);
            expect(stricter.json(), stricter.body).toMatchObject({ execution: { ok: false, errorCode: 'deployment_conflict' } });
            expect(holds).toHaveLength(1);
            expect(holds).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'open', actionId: 'deployments.deploy',
                actionArgs: preparedInput })]));
            expect(admittedShas).toEqual(['a'.repeat(40), 'b'.repeat(40), 'a'.repeat(40)]);
            requireApproval = false;
            for (const denied of [
                await submit(pat.token, 'wrong-environment', { ...preparedInput, environmentId: 'another-environment' }),
                await submit(pat.token, 'wrong-action', preparedInput, 'deployments.rollback'),
            ]) {
                expect(denied.statusCode, denied.body).toBe(403);
                expect(ExternalActionHttpErrorSchema.parse(denied.json())).toMatchObject({ error: 'credential_scope_denied' });
            }
            const forwardedBeforeMove = [...forwarded];
            const nextController = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
                metadata: controller.metadata, installationId: crypto.randomUUID() } });
            await db.deploymentEnvironment.update({ where: { id: environmentId }, data: { controllerMachineId: nextController.id } });
            // Moving future dispatch does not rewrite an already-issued root's native fact custody.
            expect(await verifyCurrentExternalActionPrincipal(issuedBinding)).not.toBeNull();
            const moved = await app.inject({ method: 'POST', url: '/v1/actions/deployments.deploy',
                headers: { authorization: `Bearer ${pat.token}` }, payload: { v: 1, requestId: 'after-controller-change',
                    target: { kind: 'machine', machineId: controller.id }, input: preparedInput } });
            expect(moved.statusCode).toBe(403);
            expect(forwarded).toEqual(forwardedBeforeMove);
            await auth.updateApiToken({ accountId: account.id, tokenId: pat.tokenId,
                deployment: { ...deployment, deployApproval: 'ask' } });
            expect(await verifyCurrentExternalActionPrincipal(issuedBinding)).toBeNull();
            await auth.updateApiToken({ accountId: account.id, tokenId: pat.tokenId, deployment });
            expect(await verifyCurrentExternalActionPrincipal(issuedBinding)).not.toBeNull();
            await db.accountApiToken.update({ where: { id: pat.tokenId }, data: { expiresAt: new Date(Date.now() - 1) } });
            expect(await verifyCurrentExternalActionPrincipal(issuedBinding)).toBeNull();
            await db.accountApiToken.update({ where: { id: pat.tokenId }, data: { expiresAt: null } });
            expect(await verifyCurrentExternalActionPrincipal(issuedBinding)).not.toBeNull();
            await auth.revokeApiToken({ accountId: account.id, tokenId: pat.tokenId });
            expect(await verifyCurrentExternalActionPrincipal(issuedBinding)).toBeNull();
            await db.deploymentEnvironment.update({ where: { id: environmentId }, data: { controllerMachineId: controller.id } });
            const revoked = await submit(pat.token, 'after-revoke');
            expect(revoked.statusCode).toBe(401);
            expect(ExternalActionHttpErrorSchema.parse(revoked.json())).toMatchObject({
                error: 'invalid_token',
                details: { message: 'The deploy token is invalid, expired, or has been revoked. Check the token or create a new one.' },
            });
            const revokedPlacement = await app.inject({ method: 'GET',
                url: `/v1/deployments/environments/${environmentId}/controller?serverId=${serverId}`,
                headers: { authorization: `Bearer ${pat.token}` } });
            expect(revokedPlacement.statusCode).toBe(401);
            expect(ExternalActionHttpErrorSchema.parse(revokedPlacement.json())).toEqual(
                ExternalActionHttpErrorSchema.parse(revoked.json()),
            );
            expect(forwarded).toEqual(forwardedBeforeMove);
            expect(admittedShas).toEqual(['a'.repeat(40), 'b'.repeat(40), 'a'.repeat(40)]);
        } finally {
            await db.artifact.deleteMany({ where: { id: { in: holdArtifacts } } });
            await db.deploymentEnvironment.delete({ where: { id: environmentId } });
            await db.artifact.delete({ where: { id: artifact.artifact.id } });
            await new Promise<void>(resolve => { io.close(() => resolve()); });
            await app.close();
        }
    });

    it("lets a token for one Environment roll back, restart and back up there, and never in another Project's Environment", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const serverId = await getOrCreateServerIdentityId();
        // Both Environments run on this one computer, so only the Environment can tell them apart.
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
            metadata: encodePlainMachineStoredContent({ host: 'shared-host', platform: 'linux' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey), active: true,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        } });
        const installationId = machine.installationId!;
        const content = async (kind: string) => {
            const created = await createArtifact({ actorUserId: account.id, artifactId: crypto.randomUUID(),
                header: decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'CI app' }), 'base64'),
                body: decodeBase64(encodePlainArtifactStoredContent({}), 'base64'),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') });
            if (!created.ok) throw new Error(created.error);
            return { contentArtifactId: created.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const deployedProject = async (name: string) => {
            const source = await inTx(tx => createProjectSourceInTx(tx, account.id, { serverId,
                requestKey: crypto.randomUUID(), name, audience: [] }));
            if (!source.ok) throw new Error(source.error);
            const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
                createdByAccountId: account.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                controllerMachineId: machine.id, buildMachineId: machine.id, ...await content('deployment-environment.v1') } });
            const link = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
                createdByAccountId: account.id, role: 'runtime', state: 'deployed', sourceKind: 'host', hostTargetId: 'own-server',
                targetKind: 'ownServer', machines: { create: [{ machineId: machine.id, installationId, position: 0, state: 'active' }] },
                ...await content('deployment-target-link.v1') } });
            const receipt = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
                operation: 'deploy', state: 'succeeded', requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
                requestedByAccountId: account.id, ...await content('deployment-receipt.v1') } });
            await db.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: receipt.id } });
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
            const runtime = { serverId, environmentId: environment.id, deploymentId: receipt.id, targetLinkId: link.id,
                machineId: machine.id, installationId };
            return { environmentId: environment.id, inputs: {
                'deployments.rollback': { serverId, environmentId: environment.id, deploymentId: receipt.id, requestKey: crypto.randomUUID() },
                'deployments.restart': { ...runtime, expectedGeneration: 'generation-1', service: { kind: 'deployment', machineId: machine.id,
                    environmentId: environment.id, environmentInstanceId: 'instance', composeService: 'web', serviceId: 'instance/web' } },
                'deployments.backups.run': { ...runtime, expectedRevision: environment.revision, configRevision: 1 },
            } };
        };
        const granted = await deployedProject('Granted app');
        const other = await deployedProject('Other app');
        const work = ['deployments.rollback', 'deployments.restart', 'deployments.backups.run'] as const;
        const token = async (ids: readonly string[], machines: string[] = []) => auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, 'CI'), grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: ['deployments.deploy', 'action.operations.get', ...ids] },
                targets: { sessions: [], machines, environments: [granted.environmentId] } }) });
        const forwarded: Array<readonly [string, string | undefined]> = [];
        // Socket delivery is the boundary. Home's ingress, persisted token, grant evaluator and mint decide.
        const io = new Server();
        const app = createTestApp(createExternalActionDaemonDispatcher({ io, forwardRpc: async ({ callParams }) => {
            const request = ExternalActionDaemonDispatchRequestSchema.parse(callParams);
            const binding = request.executionAuthorization!.binding;
            expect(await verifyCurrentExternalActionPrincipal(binding)).not.toBeNull();
            // What Home signed for one Environment cannot be made out to the other.
            await expect(auth.mintExternalActionExecutionAuthorization({ ...binding, environmentId: other.environmentId },
                { input: granted.inputs[request.actionId as typeof work[number]] })).rejects.toMatchObject({ code: 'credential_scope_denied' });
            forwarded.push([request.actionId, binding.environmentId]);
            return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({ v: 1,
                actionId: request.actionId, requestId: request.envelope.requestId,
                execution: { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' } })) };
        } }));
        io.attach(app.server);
        await app.listen({ host: '127.0.0.1', port: 0 });
        const submit = (bearer: string, actionId: typeof work[number], input: unknown) => app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
            headers: { authorization: `Bearer ${bearer}` },
            payload: { v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: machine.id }, input } });
        try {
            const all = await token(work);
            for (const actionId of work) {
                const allowed = await submit(all.token, actionId, granted.inputs[actionId]);
                expect(allowed.statusCode, `${actionId} ${allowed.body}`).toBe(200);
                expect(allowed.json(), allowed.body).toMatchObject({ execution: { ok: false, errorCode: 'deployment_conflict' } });
            }
            expect(forwarded).toEqual(work.map(actionId => [actionId, granted.environmentId]));
            const deployOnly = await token([]);
            // Also giving this token the shared computer does not open the other Project on it.
            const withComputer = await token(work, [machine.id]);
            for (const actionId of work) for (const denied of [
                await submit(all.token, actionId, other.inputs[actionId]),
                await submit(withComputer.token, actionId, other.inputs[actionId]),
                await submit(deployOnly.token, actionId, granted.inputs[actionId]),
            ]) {
                expect(denied.statusCode, `${actionId} ${denied.body}`).toBe(403);
                expect(ExternalActionHttpErrorSchema.parse(denied.json())).toMatchObject({ error: 'credential_scope_denied' });
            }
            expect(forwarded).toHaveLength(work.length);
            // CI finds the computer to ask only for the Environment it was given, whichever work it was given there.
            const rollbackOnly = ApiTokenGrantV1Schema.parse({ ...all.grant, actions: { families: [], ids: ['deployments.rollback'] } });
            const controller = (environmentId: string) => inTx(tx => readDeploymentEnvironmentControllerInTx(tx, account.id,
                { serverId, environmentId }, { authenticationAuthority: 'account_automation' }, rollbackOnly));
            expect(await controller(granted.environmentId)).toMatchObject({ ok: true, controllerMachineId: machine.id });
            expect(await controller(other.environmentId)).toMatchObject({ ok: false, error: 'deployment_access_denied' });
        } finally {
            await new Promise<void>(resolve => { io.close(() => resolve()); });
            await app.close();
            await db.deploymentEnvironment.updateMany({ where: { createdByAccountId: account.id }, data: { runtimeTargetLinkId: null } });
            await db.deploymentTargetLink.updateMany({ where: { createdByAccountId: account.id }, data: { activeDeploymentId: null } });
            await db.deployment.deleteMany({ where: { requestedByAccountId: account.id } });
            await db.deploymentTargetLinkMachine.deleteMany({ where: { machineId: machine.id } });
            await db.deploymentTargetLink.deleteMany({ where: { createdByAccountId: account.id } });
            await db.deploymentEnvironment.deleteMany({ where: { createdByAccountId: account.id } });
            await db.projectSource.deleteMany({ where: { createdByAccountId: account.id } });
            await db.artifact.deleteMany({ where: { accountId: account.id } });
        }
    });

    it("admits exactly the granted Automation through HTTP and the real signed relay", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = crypto.randomUUID();
        const installationId = crypto.randomUUID();
        const installationKeys = installationKeyPairFixture();
        await db.machine.create({ data: { id: machineId, accountId: account.id,
            metadata: encodePlainMachineStoredContent({ host: "grant-test", platform: "linux" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
            installationId, installationMlDsa65PublicKey: new Uint8Array(installationKeys.publicKey), active: true,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        } });
        const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: ["workflow.trigger.run_now"] },
            targets: { sessions: [], machines: [machineId] }, automationIds: ["brief"],
        });
        const pat = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "Brief only"), grant });
        const admitted: string[] = [];
        let signed: ReturnType<typeof ExternalActionDaemonDispatchRequestSchema.parse> | null = null;
        // The network hop is the only substitute: authentication, persisted
        // grant, Machine admission and signed request production remain real.
        const forwardRpc: ExternalActionForwardRpcCall = async ({ callParams }) => {
            const request = ExternalActionDaemonDispatchRequestSchema.parse(callParams);
            const authorization = request.executionAuthorization;
            if (!authorization) throw new Error("Expected signed execution admission");
            expect(await auth.verifyExternalActionExecutionAuthorization(authorization.token)).toEqual(authorization.binding);
            expect(await verifyCurrentExternalActionPrincipal(authorization.binding)).not.toBeNull();
            expect(authorization.binding.requestEnvelopeDigest).toBe(computeExternalActionRequestEnvelopeDigestV1(request.envelope));
            // Missing selection is pre_open (SEC-AUDIT-RED-1112 C3c). The
            // exact effect route must still enforce the persisted PAT grant.
            const runEffect = async (automationId: string) => {
                const method = "POST";
                const path = `/v3/automations/${encodeURIComponent(automationId)}/run-now`;
                return app.inject({ method, url: path, headers: {
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: request.actionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(authorization.binding.target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: authorization.token, effectActionId: request.actionId,
                        target: authorization.binding.target, installationId,
                        requestId: authorization.binding.requestId, method, path,
                        privateKey: installationKeys.secretKey,
                    }),
                } });
            };
            const otherEffect = await runEffect("other");
            expect(otherEffect.statusCode, otherEffect.body).toBe(401);
            const grantedEffect = await runEffect("brief");
            // This fixture has no Automation definition: reaching its real
            // handler proves authorization passed without scheduling a run.
            expect(grantedEffect.statusCode, grantedEffect.body).toBe(404);
            expect(grantedEffect.json()).toMatchObject({ error: "automation_not_found" });
            signed = request;
            admitted.push("brief");
            const result = AutomationV3RunMutationResponseSchema.parse({ run: {
                id: 'run-brief', automationId: 'brief', revision: 1, triggerId: null, triggerRetired: false,
                state: 'queued', cause: { kind: 'manual', invokedAt: 1 }, dueAt: 1,
                claimedAt: null, startedAt: null, finishedAt: null, claimedByMachineId: null, leaseExpiresAt: null,
                attempt: 0, errorCode: null, producedSessionId: null, executionDispatchState: null, executionAttempt: 0,
                replyHandoffState: 'none', replyHandoffAttempt: 0, replyHandoffDueAt: null, createdAt: 1, updatedAt: 1,
            } });
            return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({ v: 1,
                actionId: request.actionId, requestId: request.envelope.requestId,
                execution: { ok: true, result },
            })) };
        };
        const io = new Server();
        const app = createTestApp(createExternalActionDaemonDispatcher({ io, forwardRpc }), registerAutomationV3Routes);
        io.attach(app.server);
        await app.listen({ host: "127.0.0.1", port: 0 });
        try {
            const address = app.server.address();
            if (!address || typeof address === "string") throw new Error("Expected HTTP listener");
            const send = async (automationId: unknown) => fetch(`http://127.0.0.1:${address.port}/v1/actions/workflow.trigger.run_now`, {
                method: "POST", headers: { authorization: `Bearer ${pat.token}`, "content-type": "application/json" },
                body: JSON.stringify({ v: 1, requestId: crypto.randomUUID(), target: { kind: "machine", machineId },
                    input: { automationId } }),
            });
            const allowed = await send("brief");
            expect(allowed.status).toBe(200);
            expect(await allowed.json()).toMatchObject({ execution: { ok: true, result: { run: { automationId: "brief", state: 'queued' } } } });
            expect(ExternalActionDaemonDispatchRequestSchema.parse(signed).executionAuthorization?.binding.automationId).toBe("brief");
            const denied = await send("other");
            const deniedBody = await denied.json();
            expect(denied.status, JSON.stringify(deniedBody)).toBe(403);
            expect(deniedBody).toMatchObject({ error: "credential_scope_denied" });
            const preOpen = await send(undefined);
            expect(preOpen.status).toBe(200);
            expect(await preOpen.json()).toMatchObject({ execution: { ok: true, result: { run: { automationId: "brief", state: 'queued' } } } });
            expect(admitted).toEqual(["brief", "brief"]);
            expect(ExternalActionDaemonDispatchRequestSchema.parse(signed).executionAuthorization?.binding.automationId).toBeUndefined();
        } finally {
            await new Promise<void>(resolve => { io.close(() => resolve()); });
            await app.close();
        }
    });

    it("relays only the request-local PAT principal and refuses it after revocation", async () => {
        const account = await db.account.create({
            data: { publicKey: "external-action-pat-provenance" },
            select: { id: true },
        });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "External Action request-local provenance"),
            expiresAt: new Date("2030-08-22T12:01:00.000Z"),
        });
        const received = {
            request: null as Parameters<ExternalActionDaemonDispatcher>[0] | null,
        };
        const dispatch: ExternalActionDaemonDispatcher = async (request) => {
            received.request = request;
            return dispatchedResponse({
                v: 1,
                actionId: request.actionId,
                ...(request.envelope.requestId === undefined
                    ? {}
                    : { requestId: request.envelope.requestId }),
                execution: { ok: true, result: { accepted: true } },
            });
        };
        const app = createTestApp(dispatch);
        await app.ready();

        try {
            const response = await app.inject({
                method: "POST",
                url: "/v1/actions/session.spawn_new",
                headers: { authorization: `Bearer ${pat.token}` },
                payload: { v: 1, requestId: "one-verify", input: {} },
            });

            expect(response.statusCode).toBe(200);
            expect(received.request).toEqual({
                actionId: "session.spawn_new",
                envelope: { v: 1, requestId: "one-verify", input: {} },
                principal: {
                    accountId: account.id,
                    principalId: account.id,
                    credentialId: pat.tokenId,
                    authority: "account_automation",
                    grant: API_TOKEN_FULL_GRANT_V1,
                    patSurface: "api",
                },
            });
            const relayed = received.request;
            if (!relayed) throw new Error("Expected the authenticated request to reach the daemon relay");
            expect(relayed.principal).not.toHaveProperty("expiresAt");
            expect(JSON.stringify(relayed).includes(pat.token)).toBe(false);
            expect(await auth.revokeApiToken({ accountId: account.id, tokenId: pat.tokenId })).toMatchObject({ revoked: true });
            received.request = null;
            const revokedResponse = await app.inject({
                method: "POST",
                url: "/v1/actions/session.spawn_new",
                headers: { authorization: `Bearer ${pat.token}` },
                payload: { v: 1, requestId: "after-revocation", input: {} },
            });
            expect(revokedResponse.statusCode).toBe(401);
            expect(revokedResponse.json()).toEqual({ error: "invalid_token" });
            expect(received.request).toBeNull();
        } finally {
            await app.close();
        }
    });

    it("keeps the Action-owned limiter and PAT principal under global user-or-ip limiting", async () => {
        const account = await db.account.create({
            data: { publicKey: "external-action-global-rate-limit" },
            select: { id: true },
        });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "External Action global rate limiter"),
        });
        const dispatch = vi.fn<ExternalActionDaemonDispatcher>(async (request) => dispatchedResponse({
            v: 1 as const,
            actionId: request.actionId,
            execution: { ok: true as const, result: { accepted: true } },
        }));
        const rawApp = Fastify({ logger: false });
        await rawApp.register(fastifyRateLimit, resolveApiRateLimitPluginOptions({
            HAPPIER_API_RATE_LIMITS_ENABLED: "1",
            HAPPIER_API_RATE_LIMITS_GLOBAL_MAX: "100",
            HAPPIER_API_RATE_LIMITS_GLOBAL_KEY_STRATEGY: "user-or-ip",
        }));
        enableSchemaValidation(rawApp);
        const app = rawApp.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
        enableAuthentication(app);
        registerExternalActionRoutes(app, { dispatch });
        await app.ready();

        try {
            const response = await app.inject({
                method: "POST",
                url: "/v1/actions/session.spawn_new",
                headers: { authorization: `Bearer ${pat.token}` },
                payload: { v: 1, input: {} },
            });

            expect(response.statusCode).toBe(200);
            // The Action route owns its limiter even under a different global strategy.
            expect(response.headers["x-ratelimit-limit"]).toBe("600");
            expect(dispatch).toHaveBeenCalledOnce();
            expect(dispatch.mock.calls[0]?.[0].principal).toEqual({
                accountId: account.id,
                principalId: account.id,
                credentialId: pat.tokenId,
                authority: "account_automation",
                grant: API_TOKEN_FULL_GRANT_V1,
                patSurface: "api",
            });
        } finally {
            await app.close();
        }
    });

    it('distinguishes an authenticated Account Action refusal from a rejected bearer', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const dispatch = vi.fn<ExternalActionDaemonDispatcher>();
        const app = createTestApp(dispatch, registerAccountProfileRoute);
        const headers = { authorization: `Bearer ${token}` };
        const envelope = { v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: crypto.randomUUID() }, input: {} };
        try {
            const profile = () => app.inject({ method: 'GET', url: '/v1/account/profile', headers });
            expect((await profile()).statusCode).toBe(200);
            for (const suffix of ['', '/execution-authorization']) {
                const denied = await app.inject({ method: 'POST', url: `/v1/actions/ui.current_context.read${suffix}`,
                    headers, payload: envelope });
                expect(denied.statusCode).toBe(403);
                expect(denied.json()).toMatchObject({ error: 'credential_scope_denied', authorizationRefusal: 'credential_action_admission' });
            }
            const retained = await profile();
            expect(retained.statusCode).toBe(200);
            expect(retained.json()).toMatchObject({ id: account.id });
            const rejected = await app.inject({ method: 'POST', url: '/v1/actions/ui.current_context.read',
                headers: { authorization: 'Bearer invalid-fixture-token' }, payload: envelope });
            expect(rejected.statusCode).toBe(401);
            expect(rejected.json()).toEqual({ error: 'invalid_token' });
            expect(dispatch).not.toHaveBeenCalled();
        } finally { await app.close(); }
    });

    it.each(['account', 'terminal'] as const)('refuses unexposed client-only placement for an authenticated original Widget Refresh (%s)', async kind => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind,
            authority: kind === 'account' ? 'present_user' : 'account_automation' });
        const input = WidgetInstanceActionInputSchemasV1['widgets.item.refresh'].parse({ ref: {
            surface: { serverId: await getOrCreateServerIdentityId(), accountId: account.id, owner: { kind: 'home' } },
            instanceId: crypto.randomUUID(),
        } });
        // Only the remote daemon response is a boundary fixture. HTTP bearer,
        // epoch, original-root admission and response projection remain real.
        const dispatch = vi.fn<ExternalActionDaemonDispatcher>(async () => dispatchedResponse({
            v: 1, actionId: 'widgets.item.refresh',
            execution: clientActionUnavailable('widgets.item.refresh'),
        }));
        const app = createTestApp(dispatch, registerAccountProfileRoute);
        await app.ready();
        try {
            const headers = { authorization: `Bearer ${token}` };
            const profile = await app.inject({ method: 'GET', url: '/v1/account/profile', headers });
            expect(profile.statusCode).toBe(200);
            expect(profile.json()).toMatchObject({ id: account.id });
            const invalid = await app.inject({ method: 'POST', url: '/v1/actions/widgets.item.refresh',
                headers: { authorization: 'Bearer invalid-fixture-token' },
                payload: { v: 1, requestId: crypto.randomUUID(), input } });
            expect(invalid.statusCode).toBe(401);
            expect(invalid.json()).toEqual({ error: 'invalid_token' });
            expect(dispatch).not.toHaveBeenCalled();

            const response = await app.inject({ method: 'POST', url: '/v1/actions/widgets.item.refresh', headers,
                payload: { v: 1, requestId: crypto.randomUUID(), input } });
            expect({ status: response.statusCode, body: response.json(), dispatches: dispatch.mock.calls.length })
                .toMatchObject({ status: 403, dispatches: 0, body: { error: 'credential_scope_denied' } });
        } finally {
            await app.close();
        }
    });

    it.each((['plain', 'e2ee'] as const).flatMap(encryptionMode => ([
        { actionId: 'approval.request.create', kind: 'account', input: { actionId: 'session.title.set',
            actionArgs: { sessionId: 'reviewed-session', title: 'Reviewed title' }, summary: 'Review title change', createdBy: { surface: 'cli' } } },
        { actionId: 'action.invoke', kind: 'account', input: { action: { pluginId: 'happier.machine.services', localId: 'health/setup' }, input: {} } },
        { actionId: 'approval.request.list', kind: 'account', input: {} },
        { actionId: 'teams.list', kind: 'account', input: {} },
        { actionId: 'approval.request.get', kind: 'account', input: { artifactId: 'reviewed-approval' } },
        { actionId: 'workflow.run.get', kind: 'terminal', input: { runId: '46d53d20-11a7-4a49-93a8-cbf56381e2dc' } },
        { actionId: 'workflow.run.invocations.list', kind: 'terminal', input: { runId: '46d53d20-11a7-4a49-93a8-cbf56381e2dc' } },
        { actionId: 'deployments.receipts.list', kind: 'account', input: { serverId: 'srv_home', environmentId: 'environment' } },
    ] as const).map(row => ({ encryptionMode, ...row }))))('admits an original Account root after real bearer authentication ($actionId, $encryptionMode)', async ({ encryptionMode, actionId, kind, input }) => {
        const account = await db.account.create({ data: { encryptionMode } });
        const authority = kind === 'terminal' ? 'account_automation' : 'present_user';
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind, authority });
        const accountToken = kind === 'account' ? token
            : await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        // The daemon hop is the only substituted boundary: auth, provenance,
        // epoch and original-root admission use the actual HTTP owners and SQLite.
        const dispatch = vi.fn<ExternalActionDaemonDispatcher>(async request => dispatchedResponse({
            v: 1, actionId: request.actionId, requestId: request.envelope.requestId,
            execution: { ok: true, result: { reachedDaemon: true } },
        }));
        const app = createTestApp(dispatch, registerAccountProfileRoute);
        const headers = { authorization: `Bearer ${token}` };
        const requestId = crypto.randomUUID();
        const target = { kind: 'machine' as const, machineId: crypto.randomUUID() };
        const envelope = encryptionMode === 'e2ee' ? sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            binding: { serverIdentityId: await getOrCreateServerIdentityId(), accountId: account.id,
                authentication: { kind, tokenEpoch: account.tokenEpoch },
                actionId, requestId, target },
            input, material: { type: 'dataKey', machineKey: new Uint8Array(32) },
            randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
        }) : { v: 1, requestId, target, input };
        try {
            expect((await app.inject({ method: 'GET', url: '/v1/account/profile', headers })).statusCode).toBe(200);
            for (const refusal of [
                { actionId, headers: { authorization: 'Bearer invalid-fixture-token' }, status: 401, error: 'invalid_token' },
                { actionId: 'ui.current_context.read', headers: { authorization: `Bearer ${accountToken}` },
                    status: 403, error: 'credential_scope_denied' },
                { actionId: encodeURIComponent('happier.machine.services/actions/health/setup'),
                    headers: { authorization: `Bearer ${accountToken}` }, status: 403, error: 'credential_scope_denied' },
            ]) {
                const response = await app.inject({ method: 'POST', url: `/v1/actions/${refusal.actionId}`,
                    headers: refusal.headers, payload: envelope });
                expect(response.statusCode).toBe(refusal.status);
                expect(response.json()).toEqual({ error: refusal.error,
                    ...(refusal.error === 'credential_scope_denied' ? { authorizationRefusal: 'credential_action_admission' } : {}) });
            }
            expect(dispatch).not.toHaveBeenCalled();
            const response = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers, payload: envelope });
            expect({ status: response.statusCode, body: response.json() }).toMatchObject({ status: 200,
                body: { actionId, requestId, execution: { ok: true, result: { reachedDaemon: true } } } });
            expect(dispatch).toHaveBeenCalledOnce();
            expect(dispatch.mock.calls[0]?.[0]).toMatchObject({ envelope, principal: {
                accountId: account.id, authority, authentication: { kind, tokenEpoch: account.tokenEpoch },
            } });
        } finally { await app.close(); }
    });

    it('forwards a Machine Use grantee only as themself, and never to the owner\'s own surface', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'owner-host', platform: 'linux', happyCliVersion: '0.3.0',
                homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(32), active: true,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        // `view` is the Machine Use role.
        await db.machineGrant.create({ data: { principalKind: 'account', machineId: machine.id, accountId: grantee.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const surface = { serverId: await getOrCreateServerIdentityId(), accountId: owner.id,
            owner: { kind: 'companion' as const, sessionId: crypto.randomUUID() } };
        const inputs = {
            'widgets.item.list': { surface },
            'localServices.actions.copyUrl': { requestId: crypto.randomUUID(), action: 'copy_url',
                target: { kind: 'inventory_entry', inventoryEntryId: 'svc-1', machineId: machine.id } },
        } as const;
        // Only the daemon socket hop is substituted; HTTP, auth, SQLite, Machine
        // admission and the real dispatcher run.
        const forwarded: Array<{ actionId: string; requester: string | undefined }> = [];
        const forwardRpc: ExternalActionForwardRpcCall = async ({ callParams }) => {
            const request = ExternalActionDaemonDispatchRequestSchema.parse(callParams);
            const binding = request.executionAuthorization?.binding;
            forwarded.push({ actionId: request.actionId, requester: binding?.accountId });
            return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                v: 1, actionId: request.actionId, requestId: request.envelope.requestId,
                execution: { ok: true, result: { reachedDaemon: true } } })) } as Awaited<ReturnType<ExternalActionForwardRpcCall>>;
        };
        const io = new Server();
        const app = createTestApp(createExternalActionDaemonDispatcher({ io, forwardRpc }));
        await app.ready();
        try {
            const token = async (accountId: string, kind: 'account' | 'terminal') => {
                const minted = await auth.createToken(accountId, undefined,
                    { signIn: 'new', kind, authority: kind === 'account' ? 'present_user' : 'account_automation' });
                // A command-line sign-in belongs to one computer; that computer's reach decides (a406e279f0e).
                if (kind === 'terminal') {
                    const signInId = (await auth.verifyToken(minted))?.signIn?.id;
                    if (!signInId) throw new Error('Expected a signed-in terminal token');
                    await db.machine.create({ data: { id: crypto.randomUUID(), accountId, signInId,
                        metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                        installationId: crypto.randomUUID(), installationMlDsa65PublicKey: crypto.getRandomValues(new Uint8Array(32)) } });
                }
                return minted;
            };
            const send = async (actionId: keyof typeof inputs, bearer: string) => {
                const before = forwarded.length;
                const response = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
                    headers: { authorization: `Bearer ${bearer}` },
                    payload: { v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: machine.id },
                        input: inputs[actionId] } });
                return { forwards: forwarded.slice(before), status: response.statusCode, body: response.json() };
            };
            for (const actionId of Object.keys(inputs) as Array<keyof typeof inputs>) {
                for (const kind of ['account', 'terminal'] as const) {
                    // A Use grant covers copying a service URL (routePolicyV1); a Widget surface stays its Account's.
                    const granted = actionId === 'localServices.actions.copyUrl';
                    expect(await send(actionId, await token(grantee.id, kind))).toMatchObject(granted
                        ? { forwards: [{ actionId, requester: grantee.id }], status: 200, body: { execution: { ok: true } } }
                        : { forwards: [], status: 200, body: { execution: { ok: false } } });
                    expect(await send(actionId, await token(owner.id, kind)))
                        .toMatchObject({ forwards: [{ actionId, requester: owner.id }], status: 200, body: { execution: { ok: true } } });
                }
            }
        } finally {
            await app.close();
        }
    });

    it('admits External Session materialization for the Machine owner and refuses a different Account', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'owner-host', platform: 'linux', happyCliVersion: '0.3.0',
                homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(32), active: true,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        const actionId = 'sessions.external.materialize.start';
        const sessionId = crypto.randomUUID();
        const input = { request: { v: 1, idempotencyKey: crypto.randomUUID(), sessionId,
            plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null } };
        const result = { ok: true, operation: { sessionId, operationId: crypto.randomUUID(), revision: 1 } };
        const forwarded: Array<string | undefined> = [];
        // Replace only the daemon socket hop. Home resolves the Machine and carries the requester.
        const forwardRpc: ExternalActionForwardRpcCall = async ({ callParams }) => {
            const request = ExternalActionDaemonDispatchRequestSchema.parse(callParams);
            forwarded.push(request.executionAuthorization?.binding.accountId);
            return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                v: 1, actionId, requestId: request.envelope.requestId, execution: { ok: true, result },
            })) } as Awaited<ReturnType<ExternalActionForwardRpcCall>>;
        };
        const app = createTestApp(createExternalActionDaemonDispatcher({ io: new Server(), forwardRpc }));
        await app.ready();
        try {
            const pat = async (accountId: string) => auth.createApiToken({ accountId, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(accountId, 'External Session import') });
            const invoke = async (accountId: string) => app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
                headers: { authorization: `Bearer ${(await pat(accountId)).token}` },
                payload: { v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: machine.id }, input } });

            const admitted = await invoke(owner.id);
            expect(admitted.statusCode).toBe(200);
            expect(parseExternalActionResponseEnvelopeV1(admitted.json())).toMatchObject({
                actionId, execution: { ok: true, result },
            });
            expect(forwarded).toEqual([owner.id]);

            const refused = await invoke(other.id);
            expect(refused.statusCode).toBe(200);
            expect(parseExternalActionResponseEnvelopeV1(refused.json())).toMatchObject({
                actionId, execution: { ok: false, errorCode: 'target_not_local' },
            });
            expect(forwarded).toEqual([owner.id]);
        } finally {
            await app.close();
        }
    });

    it("rejects missing and invalid credentials before the JSON parser", async () => {
        const parse = vi.fn();
        const dispatch = vi.fn(async () => dispatchedResponse({
            v: 1 as const,
            actionId: "session.spawn_new" as const,
            execution: { ok: true as const, result: { accepted: true } },
        }));
        const app = createTestApp(dispatch, (configured) => {
            configured.removeContentTypeParser("application/json");
            configured.addContentTypeParser(
                "application/json",
                { parseAs: "string" },
                (_request, body, done) => {
                    parse();
                    done(null, { received: body });
                },
            );
        });
        await app.ready();

        try {
            for (const headers of [
                {},
                { authorization: "Bearer not-a-valid-token" },
            ]) {
                const response = await app.inject({
                    method: "POST",
                    url: "/v1/actions/session.spawn_new",
                    headers: {
                        ...headers,
                        "content-type": "application/json",
                    },
                    payload: "{not-json",
                });

                expect(response.statusCode).toBe(401);
                expect(response.json()).toEqual({ error: "invalid_token" });
            }

            expect(parse).not.toHaveBeenCalled();
            expect(dispatch).not.toHaveBeenCalled();
        } finally {
            await app.close();
        }
    });
});
