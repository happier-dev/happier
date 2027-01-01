import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { AccountSettingsSchema, ActionsSettingsV1Schema, FeaturesResponseSchema } from '@happier-dev/protocol';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { createCliActionExecutor } from './createCliActionExecutor';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST, TRIAGE_PLUGIN } from '@happier-dev/plugins-triage/manifest';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../../../../packages/plugins/triage/src/internalTasks/configuration';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { resolveSessionRoleRpcOrigin } from './sessionRoleRpcOrigin';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { sealReviewCommentSensitiveEnvelopeV1, splitReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import { REVIEW_COMMENT_PRINCIPAL_HEADER_V1, ReviewCommentPrincipalHeaderV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { buildWorkflowActionContext, createWorkflowActionContextResolver } from '@/daemon/workflows/workflowActionContext';
import { createWorkflowRunMachineTransport } from '@/daemon/workflows/workflowMachineTransport';
import { createCredentialedWorkflowMaterializationHostV1 } from '@/session/actions/workflowMaterializationHost';
import { prepareRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { callSessionMcpTool } from '@/cli/commands/toolsSessionMcp';
import { createNativeRunHappierMcpBridge } from '@/agent/runtime/bridges/executionRun/nativeRunHappierMcpBridge';
import { admitAgentNativeMcpPlacementForHost, createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import {
    REVIEW_TRY_IT_COMPARE_GET_ACTION_ID_V1,
    REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1,
    type ActionId,
} from '@happier-dev/protocol/actions/actionIds';
import { writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { captureScmComparison } from '@/scm/comparisons/captureScmComparison';
import { createGitWorkspace, createTestGitScmBackendRegistry, runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const socket = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: socket.io }));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(['signed Action', 'claimed Workflow'] as const)(
  'lets an own-requester detached Workflow verifier read and dismiss a durable finding through a %s while refusing a guest', (ingress) =>
  withConfiguredDaemonTestHome({ prefix: 'detached-verifier-custody-', machineId: 'machine' }, async ({ homeDir }) => {
    const issueToken = (accountId: string) => `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const token = issueToken('owner');
    const executor = createCliActionExecutor({ token, credentials: { token, encryption: null },
        sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.example.test',
        pluginActionExecutionOwner: 'current_process', actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({
            v: 1, approvalWaivedSurfaces: { 'reviews.comments.transition': ['agent'] },
        }) } });
    const runId = '8efb5a70-5620-4ba4-982c-165e54f52dc1';
    const invocationId = 'b6ce47df-7e70-4d23-9b66-7c6af1c1e810';
    const requestId = `${runId}/${invocationId}/0`;
    const workflowScope = { actionRequestId: requestId, invocationId, sessions: [{ serverId: 'home', sessionId: 'review-source' }] };
    const verifier = async (accountId: string) => {
        const attribution = { accountId, serverId: 'home', machineId: 'machine', installationId: 'installation' };
        const context = buildWorkflowActionContext({ runId, authorization: { principal: { kind: 'host' },
            admittedPermissionCeiling: 'read-only' } }, attribution);
        if (ingress === 'claimed Workflow') {
            bindApiSessionSocketMock(socket.io, createApiSessionSocketStub());
            const machineAdmission = { actorAccountId: accountId, custodianAccountId: 'owner', machineId: 'machine',
                installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
            const verifyMachineAdmissionCurrent = async () => true;
            const prepared = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials: { token: issueToken(accountId), encryption: null },
                attribution, machineAdmission, verifyMachineAdmissionCurrent,
                boundary: { serverId: 'home', serverHttpBaseUrl: 'https://home.example.test', happyHomeDir: homeDir,
                    getObservedServerIdentityId: () => 'srv_home' } });
            if (!prepared) throw new Error('The claimed Workflow requester could not be prepared');
            onTestFinished(prepared.cleanupOnFailure);
            return { ...context, requesterSessionBootstrap: prepared.admitted, machineAdmission, verifyMachineAdmissionCurrent,
                executionRunWorkflowScope: workflowScope };
        }
        const callerInputAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-verified-review', binding: {
            accountId, custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
            serverIdentityId: 'srv_home', machineId: 'machine', installationId: 'installation', actionId: 'review.start',
            requestId, workflowActionOrigin: { runId, requestId }, target: { kind: 'machine', machineId: 'machine' },
            accountEncryptionMode: 'plain', admittedMachineRole: 'manage', requestEnvelopeDigest: 'a'.repeat(43),
        } });
        return { ...context, callerInputAuthorization };
    };
    let finding = ReviewCommentV1Schema.parse({ v: 1, id: 'finding', accountId: 'owner', projectId: 'project',
        anchor: { kind: 'file', filePath: 'example.ts' }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Verify this finding.',
        bodyVersion: 1, edits: [], author: { kind: 'workflow', runId }, state: 'proposed', flags: {}, dispositions: {},
        threadId: 'finding', transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 });
    const expectWorkflowPrincipal = (header: unknown, method: 'GET' | 'POST', path: string) => {
        expect(typeof header).toBe('string');
        const principal = ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(Buffer.from(String(header), 'base64url').toString()));
        expect(principal).toMatchObject({ actor: { kind: 'workflow', runId }, proof: { machineId: 'machine', method, path } });
        if (ingress === 'claimed Workflow') expect(principal.workflowScope).toEqual(workflowScope);
    };
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id:
            config?.headers?.Authorization === `Bearer ${token}` ? 'owner' : 'guest' } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
            mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        if (url.endsWith('/v2/account/settings')) return { status: 200, data: {
            content: { t: 'plain', v: AccountSettingsSchema.parse({}) }, version: 1,
        } };
        expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        expect(url).toBe('https://home.example.test/v1/reviews/comments');
        const principal = config?.headers?.[REVIEW_COMMENT_PRINCIPAL_HEADER_V1];
        if (principal) expectWorkflowPrincipal(principal, 'GET', '/v1/reviews/comments');
        const { structural, sensitive } = splitReviewCommentV1(finding);
        return { status: 200, data: { items: [{ v: 1, structural,
            sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ structural, sensitive, mode: 'plain' }) }], cursor: null } };
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
        expect(url).toBe('https://home.example.test/v1/reviews/comments/finding/transition');
        expectWorkflowPrincipal(config?.headers?.[REVIEW_COMMENT_PRINCIPAL_HEADER_V1], 'POST', '/v1/reviews/comments/finding/transition');
        expect(body).toMatchObject({ projectId: finding.projectId, expectedState: finding.state,
            expectedServerRevision: finding.serverRevision, toState: 'dismissed', clientMutationId: 'verify-finding' });
        finding = { ...finding, state: 'dismissed', serverRevision: 2 };
        return { status: 200, data: { comment: finding } };
    });
    const detachedVerifier = async (accountId: string) => {
        const approvalContext = await verifier(accountId);
        if (ingress === 'signed Action') return (actionId: ActionId, input: unknown) => executor.execute(actionId, input, approvalContext);
        const controller = new AbortController();
        const { signal } = controller;
        const pluginId = 'acme.detached';
        const isOccurrenceCurrent = () => !signal.aborted;
        const exec = createStablePluginExecService({ signal, isOccurrenceCurrent,
            agentIsolation: { requesterIdentity: { kind: 'isolated', separationRequired: false, accountAutomation: true,
                requester: { serverId: 'home', accountId, machineId: 'machine', installationId: 'installation' } },
                read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
            async resolveExecutable() { throw new Error('No native process is used by the MCP fixture'); },
            async resolvePath() { throw new Error('No path lookup is used by the MCP fixture'); },
        });
        const placement = await admitAgentNativeMcpPlacementForHost(exec, signal);
        if (!placement) throw new Error('Detached MCP placement was unavailable');
        const witness = () => ({ turnId: 'turn', inputId: 'input', userMessageSeq: null, userMessageSeqs: [],
            callerPermissionMode: 'default' as const,
            causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const } });
        const actions = createPluginInvocationActionsService({ seed: {
            ...createPluginActionCallerMaterializationFixture(pluginId), plugin: { id: pluginId, version: '1.0.0' },
            contribution: { id: 'default', qualifiedId: `${pluginId}/agents/default` }, occurrenceId: 'detached-review-verifier',
            surface: 'agent', signal, processOwner: { kind: 'run', runId: `verifier-${accountId}` },
            approvalContext: { ...approvalContext, workspaceWrites: 'deny' }, isOccurrenceCurrent, readActiveTurnAdmissionWitness: witness,
        }, actionExecutor: executor, async invokeContributedAction() { throw new Error('No contributed Action is expected'); } });
        const mcp = await createNativeRunHappierMcpBridge({ services: { ...createUnavailablePluginServices(), actions, exec },
            signal, placement, directory: homeDir, machineId: 'machine', runId: 'run', readPermission: () => ({ mode: 'default', witness: witness() }) });
        onTestFinished(async () => { controller.abort(); await mcp.dispose(); });
        return (actionId: ActionId, input: unknown) => callSessionMcpTool({ source: 'happier', toolName: 'action_execute',
            args: { actionId, input }, sessionContext: mcp.readContext() });
    };
    const scope = { projectId: 'project' };
    const installedControl = { surface: 'cli' as const, authority: 'present_user' as const };
    await expect(executor.execute('reviews.comments.list', scope, installedControl))
        .resolves.toMatchObject({ ok: true, result: { items: [{ id: 'finding', state: 'proposed' }] } });
    const guest = await detachedVerifier('guest');
    get.mockClear();
    const verdict = { ...scope, commentId: 'finding', expectedState: 'proposed', expectedServerRevision: 1,
        toState: 'dismissed', reason: 'The finding does not apply to the captured change.', clientMutationId: 'verify-finding' };
    for (const [actionId, input] of [['reviews.comments.list', scope], ['reviews.comments.transition', verdict]] as const) {
        await expect(guest(actionId, input)).resolves.toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
    }
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    const own = await detachedVerifier('owner');
    const before = await own('reviews.comments.list', scope);
    expect(before, JSON.stringify(before)).toMatchObject({ ok: true, result: { items: [{ id: 'finding', state: 'proposed' }] } });
    const after = await own('reviews.comments.transition', verdict);
    expect(after, JSON.stringify(after)).toMatchObject({ ok: true, result: { comment: { id: 'finding', state: 'dismissed', serverRevision: 2 } } });
    await expect(executor.execute('reviews.comments.list', { ...scope, includeHistory: true }, installedControl))
        .resolves.toMatchObject({ ok: true, result: { items: [{ id: 'finding', state: 'dismissed', serverRevision: 2 }] } });
  }));

it.each([
    { name: 'original own Account', accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 }, allowed: true },
    { name: 'foreign Account on the shared Machine', accountId: 'guest', authentication: { kind: 'account', tokenEpoch: 1 }, allowed: false },
    { name: 'restricted API token', accountId: 'owner', authentication: null, allowed: false },
    { name: 'Session-origin Account', accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 }, sessionOrigin: true, allowed: false },
    { name: 'own Account with Session-scoped transport', accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 }, sessionTransport: true, allowed: false },
] as const)('keeps the actual Triage selected-finding read bound to $name', async scenario => {
    const { accountId, authentication, allowed } = scenario;
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const executor = createCliActionExecutor({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain',
        ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.example.test', serverIdentityId: 'srv_home', pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const sessionActionOrigin = 'sessionOrigin' in scenario ? resolveSessionRoleRpcOrigin({
        actionCaller: { kind: 'session', sessionId: 'owner-session', starterDepth: 0, turnDepth: 0 },
        sessionInputSource: { sourceSessionId: 'owner-session', sourceTurnId: 'turn', sourceInputId: 'input' },
        actionRequestId: 'task-press', callerPermissionMode: 'default', workspaceWrites: 'deny',
    }) : undefined;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-verified-root', binding: {
        accountId, custodianAccountId: 'owner',
        ...(authentication ? { authentication } : { principalId: accountId, credentialId: '00000000-0000-4000-8000-000000000001',
            grant: ApiTokenGrantV1Schema.parse({ v: 1, actions: { families: [], ids: ['reviews.comments.list'] }, targets: { sessions: [], machines: ['machine'] },
                approve: false, origins: [], models: null, permissionModes: null, create: null }) }),
        ...(sessionActionOrigin ? { sessionActionOrigin, sessionActionSource: { machineId: 'machine', installationId: 'installation' } } : {}),
        serverIdentityId: 'srv_home', machineId: 'machine',
        installationId: 'installation', actionId: 'action.invoke', requestId: 'task-press', target,
        accountEncryptionMode: 'plain', admittedMachineRole: 'manage', requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const controller = new AbortController();
    const caller = createPluginActionCallerMaterializationFixture(TRIAGE_MANIFEST.id, { machineId: 'machine' });
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        runtimeAccountId: 'owner', serverId: 'home', serverIdentityId: 'srv_home', externalActionTarget: target,
        externalActionExecutionAuthorization: authorization, ...(sessionActionOrigin ? { sessionActionOrigin } : {}),
        ...('sessionTransport' in scenario ? { rpcSessionAuthorization: { kind: 'session.write' as const, sessionId: 'owner-session' } } : {}) };
    const actions = createPluginInvocationActionsService({ seed: {
        plugin: { id: TRIAGE_MANIFEST.id, version: TRIAGE_MANIFEST.version }, occurrenceId: 'triage-task-press',
        contribution: { id: 'tasks/create-v1', qualifiedId: `${TRIAGE_MANIFEST.id}/actions/tasks/create-v1` },
        sourceCustody: createManagedPluginSourceCustody('triage-task-generation'),
        surface: 'ui', signal: controller.signal, isOccurrenceCurrent: () => !controller.signal.aborted,
        resolveCurrentPluginMaterializationRef: caller.resolveCurrentPluginMaterializationRef,
        approvalContext: context,
    }, actionExecutor: executor, invokeContributedAction: async () => { throw new Error('No task effect should precede the Review read'); } });
    const plugin = await createPluginTestkit({ manifest: TRIAGE_MANIFEST, module: { ...TRIAGE_PLUGIN, activateAccount(api) {
        // The SDK's self-contribution fixture is replaced by the real host Action service, as in the Task owner tests.
        TRIAGE_PLUGIN.activateAccount({ ...api, actions: { register(id, handler, options) {
            api.actions.register(id, (input, context) => handler(input,
                { ...context, services: { ...context.services, actions } }), options);
        } } });
    } } });
    // Home HTTP is the boundary. A missing Review gives an observable control after credential admission, before task writes.
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 404, data: { error: 'not_found' } });
    const configured = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
    try {
        await expect(plugin.invokeAction('tasks/create-v1', { v: 1, source: configured.instance.source,
            sourceInstanceId: configured.instance.sourceInstanceId, kindId: 'task', fields: { title: 'Selected finding' },
            originReview: { reviewId: 'missing-review', findingIds: ['finding'] } }, { surface: 'ui' }))
            .rejects.toMatchObject({ code: allowed ? 'review_comment_encryption_material_unavailable' : 'review_comment_account_custody_denied' });
        if (allowed) expect(get).toHaveBeenCalled();
        else expect(get).not.toHaveBeenCalled();
        const services = await executor.resolveReviewServices!(context);
        if (allowed) expect(services.comments).toBeTypeOf('function');
        else expect(services).toEqual({});
    } finally { controller.abort(); await plugin.dispose(); }
});

it.each([
    { name: 'owner', accountId: 'owner', actorAccountId: 'owner', allowed: true },
    { name: 'Manage guest', accountId: 'guest', actorAccountId: 'guest', allowed: false },
    { name: 'guest with owner attribution', accountId: 'owner', actorAccountId: 'guest', allowed: false },
    { name: 'foreign runtime Account', accountId: 'guest', allowed: false },
])('admits $name before handing installed Account Review services to a Workflow', async ({ accountId, actorAccountId, allowed }) => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const executor = createCliActionExecutor({ token, credentials: { token, encryption: null },
        sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.example.test',
        pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
    let current = true;
    const verifyMachineAdmissionCurrent = vi.fn(async () => current);
    const context: ActionExecutorContext = { surface: 'cli', authority: 'account_automation', runtimeAccountId: accountId,
        ...(actorAccountId ? { machineAdmission: { actorAccountId, custodianAccountId: 'owner', machineId: 'machine',
            installationId: 'installation', role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent } : {}) };
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 404, data: { error: 'not_found' } });
    const direct = await executor.execute('reviews.comments.list', { reviewId: 'missing-review' }, context);
    if (allowed) {
        expect(direct, JSON.stringify(direct)).toMatchObject({ ok: false, error: 'review_comment_encryption_material_unavailable' });
        expect(get).toHaveBeenCalled();
    } else {
        expect(direct, JSON.stringify(direct)).toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
        expect(get).not.toHaveBeenCalled();
    }
    if (!allowed) {
        await expect(executor.prepare!('reviews.comments.list', { reviewId: 'missing-review' }, context))
            .resolves.toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'review_comment_account_custody_denied' } });
        expect(get).not.toHaveBeenCalled();
    }
    verifyMachineAdmissionCurrent.mockClear();
    const services = await executor.resolveReviewServices!(context);
    if (!allowed) {
        expect(services).toEqual({});
        return;
    }
    expect(services.records).toBeDefined();
    expect(services.comments).toBeTypeOf('function');
    // The port has been admitted. Later finite work consumes it without a new
    // Machine admission check after withdrawal.
    current = false;
    await expect(services.records!.read('missing-review')).resolves.toBeNull();
    await expect(services.comments!({ actionId: 'reviews.comments.list', input: { reviewId: 'missing-review' } }))
        .rejects.toThrow('review_comment_encryption_material_unavailable');
    expect(verifyMachineAdmissionCurrent).toHaveBeenCalledTimes(1);
});

it.each([
    { name: 'owner', actorAccountId: 'owner', runtimeAccountId: 'owner', allowed: true },
    { name: 'Manage guest', actorAccountId: 'guest', runtimeAccountId: 'guest', allowed: false },
    { name: 'guest with owner attribution', actorAccountId: 'guest', runtimeAccountId: 'owner', allowed: false },
    { name: 'guest signing as their own Account', actorAccountId: 'guest', runtimeAccountId: 'guest', allowed: 'requester' },
] as const)('keeps installed Account Review record writes from a $name Machine caller', async ({ actorAccountId, runtimeAccountId, allowed }) => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const executor = createCliActionExecutor({ token, credentials: { token, encryption: null },
        sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.example.test',
        pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
    // Home HTTP is the boundary: an owner-credential Review read is the first record effect of a new round.
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 404, data: { error: 'not_found' } });
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 404, data: { error: 'not_found' } });
    for (const [actionId, input] of [
        ['review.new_round', { reviewId: 'owner-review' }],
        [REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1, {
            reviewId: 'owner-review', roundOrdinal: 1, reviewerId: 'tester', baseUrl: 'https://comparison.example.test',
        }],
        [REVIEW_TRY_IT_COMPARE_GET_ACTION_ID_V1, { reviewId: 'owner-review', roundOrdinal: 1, reviewerId: 'tester' }],
    ] as const) {
        const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', runtimeAccountId,
            machineAdmission: { actorAccountId, custodianAccountId: 'owner', machineId: 'machine',
                installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => true,
            ...(allowed === 'requester' ? { externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1,
                token: 'home-verified-root', binding: { accountId: 'guest', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
                    serverIdentityId: 'srv_home', machineId: 'machine', installationId: 'installation', actionId,
                    requestId: 'guest-review-action', target: { kind: 'machine', machineId: 'machine' }, accountEncryptionMode: 'plain',
                    admittedMachineRole: 'manage', requestEnvelopeDigest: 'a'.repeat(43) } }) } : {}) };
        get.mockClear();
        post.mockClear();
        const result = await executor.execute(actionId, input, context);
        const homeCalls = [...get.mock.calls, ...post.mock.calls];
        if (allowed === 'requester') {
            // The requester's own signed authority is Home's to decide; only installed credentials are withheld.
            expect(result).not.toMatchObject({ errorCode: 'review_comment_account_custody_denied' });
            expect(homeCalls.flatMap(call => JSON.stringify(call.at(-1) ?? null).includes(token) ? [call[0]] : [])).toEqual([]);
        } else if (allowed) expect(homeCalls.length, JSON.stringify(result)).toBeGreaterThan(0);
        else {
            expect(homeCalls.map(call => [call[0], (call.at(-1) as { headers?: unknown } | undefined)?.headers])).toEqual([]);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
        }
    }
});

it.each([
    { name: 'Session share editor', context: { rpcSessionAuthorization: { kind: 'session.write' as const, sessionId: 'owner-session' } }, allowed: false },
    { name: 'Manage guest', context: { runtimeAccountId: 'guest', machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner',
        machineId: 'machine', installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const },
        verifyMachineAdmissionCurrent: async () => true }, allowed: false },
    { name: 'owner', context: { runtimeAccountId: 'owner' }, allowed: true },
    // Home admits the Run action RPC only for the Session owner and stamps that proof.
    { name: 'Session owner over Session RPC', context: { rpcSessionAuthorization: { kind: 'session.write' as const,
        sessionId: 'owner-session', authority: 'sessionOwner' as const } }, allowed: true },
])('admits a $name before a generic Run call spends installed Account Review ports', async ({ context, allowed }) => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const executor = createCliActionExecutor({ token, credentials: { token, encryption: null },
        sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.example.test',
        pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
    const callerContext: ActionExecutorContext = { surface: 'cli', authority: 'present_user', ...context };
    for (const input of [
        // Triage moves the named comment through the hosting Session's Account, whatever Review it belongs to.
        { runId: 'run', actionId: 'review.triage', input: { findings: [{ id: 'finding', commentId: 'owner-comment', status: 'accepted' }] } },
        { runId: 'run', actionId: 'review.new_round', input: {} },
    ]) {
        const prepared = await executor.prepare!('execution.run.action', input, callerContext);
        if (allowed) expect(prepared).not.toMatchObject({ kind: 'settled', result: { errorCode: 'review_comment_account_custody_denied' } });
        else expect(prepared, input.actionId).toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'review_comment_account_custody_denied' } });
    }
});

it('lets an API token use the Review comment Action signed for it, and never the installed Account', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const executor = createCliActionExecutor({ token, credentials: { token, encryption: null },
        sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.example.test',
        pluginActionExecutionOwner: 'current_process',
        externalActionMachineRequestPrivateKey: nacl.sign.keyPair().secretKey, externalActionMachineInstallationId: 'installation',
        serverIdentityId: 'srv_home',
        actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
    const credential = { principalId: 'owner', credentialId: '00000000-0000-4000-8000-000000000001', grant: API_TOKEN_FULL_GRANT_V1 };
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 404, data: {} });
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 404, data: {} });
    const transition = { reviewId: 'own-review', commentId: 'comment', expectedState: 'proposed', expectedServerRevision: 1,
        toState: 'dismissed', reason: 'Not relevant.', clientMutationId: 'token-verdict' } as const;
    const run = (actionId: 'execution.run.action' | 'reviews.comments.list' | 'reviews.comments.transition' | 'review.apply', input: Readonly<Record<string, unknown>>,
        signedActionId: string, accountId = 'owner') => {
        const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-token',
            binding: { ...credential, principalId: accountId, accountId, custodianAccountId: 'owner', serverIdentityId: 'srv_home', machineId: 'machine',
                installationId: 'installation', actionId: signedActionId, requestId: 'token-request', target: { kind: 'machine', machineId: 'machine' },
                accountEncryptionMode: 'plain', admittedMachineRole: 'manage', requestEnvelopeDigest: 'a'.repeat(43) } });
        return executor.execute(actionId, input, { surface: 'cli', authority: 'account_automation', runtimeAccountId: accountId,
            externalActionTarget: { kind: 'machine', machineId: 'machine' },
            externalActionExecutionAuthorization, externalActionCredential: { accountId, ...credential, principalId: accountId } });
    };
    for (const [actionId, input] of [
        // The token's own finished Review is no exception: only the person gives a verdict.
        ['execution.run.action', { runId: 'own-review-run', actionId: 'review.triage', input: { findings: [{ id: 'finding', commentId: 'comment', status: 'accepted' }] } }],
        ['reviews.comments.transition', transition],
        ['review.apply', { reviewId: 'own-review' }],
    ] as const) {
        for (const signedActionId of actionId === 'reviews.comments.transition' ? ['review.start'] : [actionId, 'review.start']) {
            await expect(run(actionId, input, signedActionId), `${actionId} signed for ${signedActionId}`)
                // The answer says what is missing: a sign-in, not another token.
                .resolves.toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied', error: expect.stringMatching(/token.*signed in/) });
        }
    }
    // Another person's computer has no key of theirs, so it can't open their comments.
    await expect(run('reviews.comments.transition', transition, 'reviews.comments.transition', 'guest'))
        .resolves.toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
    const { reviewId: _reviewId, ...withoutReview } = transition;
    await expect(run('reviews.comments.transition', withoutReview, 'reviews.comments.transition'))
        .resolves.toMatchObject({ ok: false, error: expect.stringContaining('reviewId') });
    expect([...get.mock.calls, ...post.mock.calls]).toEqual([]);

    // Home reads the Review for the token itself: its signed authority goes out, never the installed sign-in.
    const signed = await run('reviews.comments.list', { reviewId: 'own-review' }, 'reviews.comments.list');
    const calls = [...get.mock.calls, ...post.mock.calls];
    expect(calls.length, JSON.stringify(signed)).toBeGreaterThan(0);
    expect(JSON.stringify(calls)).toContain('home-signed-token');
    expect(JSON.stringify(calls)).not.toContain(token);
});

it('keeps host Review services on their captured Home with refreshed Account credentials', async () => {
    const serverApiUrl = 'https://review-home.example.test';
    const serverIdentityId = 'srv_niq7wbpMyJviL4EtO5YlTEd0Us0Ou0nN';
    const credential = (accountId: string, revision: number) => ({
        token: `header.${Buffer.from(JSON.stringify({ sub: accountId, revision,
            provenance: { v: 2, kind: 'terminal', authority: 'account_automation',
                evidence: [{ kind: 'home_method', methodId: 'key_challenge' }] },
        })).toString('base64url')}.signature`,
        encryption: null, credentialProvenance: 'stored_session' as const,
    });
    const installed = credential('requester-account', 1);
    let current: ReturnType<typeof credential> | null = credential('requester-account', 1);
    const reads: Array<{ url: string; authorization: unknown }> = [];
    // HTTP is the boundary; credential selection, host context and Review ports remain real.
    vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        expect(String(input)).toBe(`${serverApiUrl}/v1/features/authenticated`);
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${current?.token}`);
        return Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId } } }));
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        reads.push({ url: String(url), authorization: config?.headers?.Authorization });
        expect(String(url)).toBe(`${serverApiUrl}/v1/artifacts/missing-review`);
        expect(config?.headers?.Authorization).toBe(`Bearer ${current?.token}`);
        return { status: 404, data: { error: 'not_found' } };
    });
    const executor = createCliActionExecutorFromCredentials({ credentials: installed,
        readCredentials: async () => current, serverId: 'review-home-profile', serverApiUrl,
        pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
    const resolve = executor.resolveReviewServices;
    expect(resolve).toBeTypeOf('function');
    if (!resolve) throw new Error('Review services resolver missing');
    const context = { surface: 'cli' as const, authority: 'account_automation' as const };
    for (const revision of [1, 2]) {
        current = credential('requester-account', revision);
        await runWithServerHttpBaseUrl('https://other-home.example.test', async () => {
            const services = await resolve(context);
            expect(services.records).toBeDefined();
            expect(services.comments).toBeTypeOf('function');
            await expect(services.records!.read('missing-review')).resolves.toBeNull();
            await expect(services.comments!({ actionId: 'reviews.comments.list',
                input: { reviewId: 'missing-review' } }))
                .rejects.toMatchObject({ code: 'review_comment_encryption_material_unavailable' });
            await expect(services.comments!.createBatch!([{ input: {
                reviewId: 'missing-review', anchor: { kind: 'file', filePath: 'review.ts' },
                snapshot: { kind: 'none', capturedAt: 1 }, body: 'Retained finding',
                clientMutationId: `session-finding-${revision}`,
            } }])).resolves.toMatchObject([{ ok: false, errorCode: 'review_comment_encryption_material_unavailable' }]);
        });
    }
    expect(reads).toHaveLength(6);
    current = credential('foreign-account', 1);
    await expect(resolve(context)).resolves.toEqual({});
    expect(reads).toHaveLength(6);
    current = null;
    await expect(resolve(context)).resolves.toEqual({});
    expect(reads).toHaveLength(6);
});

it('opens Review records with admitted requester custody on an installed custodian executor', () =>
  withConfiguredDaemonTestHome({ prefix: 'review-service-requester-', machineId: 'review-worker' }, async () => {
    const serverApiUrl = 'https://admitted-review-home.example.test';
    const serverIdentityId = 'srv_niq7wbpMyJviL4EtO5YlTEd0Us0Ou0nN', serverId = 'admitted-review-home';
    const machineId = 'review-worker', installationId = 'review-installation', actionId = 'review.start';
    const sessionId = 'c123456789012345678901234';
    const requesterId = 'review-requester', custodianId = 'review-custodian';
    const credential = (accountId: string) => ({
        token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
        encryption: null, credentialProvenance: 'stored_session' as const,
    });
    const requester = credential(requesterId), installed = credential(custodianId);
    const target = { kind: 'session' as const, sessionId };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-review', binding: {
        accountId: requesterId, custodianAccountId: custodianId, authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId, machineId, installationId, actionId, requestId: 'requester-review-call', target,
        accountEncryptionMode: 'plain', admittedMachineRole: 'manage', requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const featureAccounts = new Set<string>();
    vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        expect(String(input)).toBe(`${serverApiUrl}/v1/features/authenticated`);
        const bearer = new Headers(init?.headers).get('authorization');
        featureAccounts.add(bearer === `Bearer ${requester.token}` ? requesterId
            : bearer === `Bearer ${installed.token}` ? custodianId : 'unknown');
        return Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId } } }));
    });
    bindApiSessionSocketMock(socket.io, createApiSessionSocketStub());
    const reviewReads: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const address = new URL(String(url));
        expect(address.origin).toBe(serverApiUrl);
        switch (address.pathname) {
            case '/v1/account/profile':
                expect(config?.headers?.Authorization === `Bearer ${requester.token}`).toBe(true);
                return { status: 200, data: { id: requesterId } };
            case '/v1/account/encryption/currentness':
                return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
            case '/v1/account/encryption':
                return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            case '/v2/account/settings':
                return { status: 200, data: { content: { t: 'plain', v: AccountSettingsSchema.parse({}) }, version: 1 } };
            case '/v2/changes':
                return { status: 200, data: { changes: [], nextCursor: 0 } };
            case '/v1/artifacts/requester-review':
                expect(config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === root.token).toBe(true);
                expect(config?.headers?.[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe(actionId);
                expect(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]).toBeTypeOf('string');
                expect(config?.headers?.Authorization === undefined).toBe(true);
                reviewReads.push(address.pathname);
                return { status: 404, data: { error: 'not_found' } };
            default:
                throw new Error(`Unexpected Home GET ${address.pathname}`);
        }
    });
    const admitted = await admitRequesterAccountActionContext({ authorization: root, credentials: requester,
        serverId, serverIdentityId, serverHttpBaseUrl: serverApiUrl, isCurrent: async () => true });
    if (!admitted) throw new Error('Requester Account admission failed');
    try {
        const projected = await projectExternalActionRequesterHttpAuthorization({
            authorization: admitted.authorization, serverId, serverIdentityId, serverHttpBaseUrl: serverApiUrl,
            target, installationId, privateKey: nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(13)).secretKey,
            rootAdmitted: true,
        });
        if (!projected) throw new Error('Admitted requester HTTP custody unavailable');
        const executor = createCliActionExecutorFromCredentials({ credentials: installed,
            serverId, serverApiUrl, machineId, pluginActionExecutionOwner: 'current_process',
            actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
        const context = { surface: 'cli' as const, authority: 'account_automation' as const };
        const ownerContext: ActionExecutorContext = { ...context, surface: 'rpc', externalActionTarget: target,
            rpcSessionAuthorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' } };
        expect((await executor.resolveReviewServices!(context)).records).toBeDefined();
        await expect(executor.resolveReviewServices!({ ...ownerContext, externalActionExecutionAuthorization: root })).resolves.toEqual({});
        expect(reviewReads).toEqual([]);
        featureAccounts.clear();
        await runWithServerHttpBaseUrl('https://other-home.example.test', async () => {
            const services = await executor.resolveReviewServices!({ ...ownerContext, externalActionExecutionAuthorization: projected });
            expect(services.records).toBeDefined();
            await expect(services.records!.read('requester-review')).resolves.toBeNull();
        });
        expect([...featureAccounts]).toEqual([requesterId]);
        expect(reviewReads).toEqual(['/v1/artifacts/requester-review']);
    } finally { await admitted.dispose(); }
  }));

it('allows a guest-owned Workflow step to run review.prepare_round and review.settle_round under guest custody on a shared Machine while refusing cross-person and custodian borrowing', () =>
  withConfiguredDaemonTestHome({
    prefix: 'guest-workflow-review-custody-',
    machineId: 'machine',
    env: { HAPPIER_ACTIVE_SERVER_ID: 'home', HAPPIER_SERVER_URL: 'https://home.example.test' },
  }, async ({ homeDir }) => {
    const issueToken = (accountId: string) => `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const guestToken = issueToken('guest');
    const custodianToken = issueToken('custodian');
    const serverApiUrl = 'https://home.example.test';
    const runId = '00000000-0000-4000-8000-00000000a680';
    const reviewId = 'review-a68-guest';
    const attribution = { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' };
    let admissionCurrent = true;
    const machineAdmission = {
      actorAccountId: 'guest', custodianAccountId: 'custodian',
      machineId: 'machine', installationId: 'installation',
      role: 'manage' as const, encryptionMode: 'plain' as const,
    };

    const artifacts = new Map<string, {
      id: string; ownerAccountId: string; access: 'owner'; encryptionMode: 'plain'; publicAudience: 'none';
      header: string; headerVersion: number; body: string; bodyVersion: number;
      dataEncryptionKey: string; seq: number; createdAt: number; updatedAt: number;
    }>();
    const observedArtifactAuthHeaders: Array<string | undefined> = [];
    bindApiSessionSocketMock(socket.io, createApiSessionSocketStub());

    const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const urlStr = String(url);
      const auth = config?.headers?.Authorization as string | undefined;
      if (urlStr.endsWith('/v1/account/profile')) {
        return { status: 200, data: { id: auth === `Bearer ${guestToken}` ? 'guest' : 'custodian' } };
      }
      if (urlStr.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      }
      if (urlStr.endsWith('/v1/account/encryption')) {
        return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      }
      if (urlStr.endsWith('/v2/account/settings')) {
        return { status: 200, data: { content: { t: 'plain', v: AccountSettingsSchema.parse({}) }, version: 1 } };
      }
      const match = /\/v1\/artifacts\/([^/?]+)$/u.exec(urlStr);
      if (match) {
        observedArtifactAuthHeaders.push(auth);
        if (auth !== `Bearer ${guestToken}`) return { status: 403, data: { error: 'forbidden' } };
        const id = decodeURIComponent(match[1]!);
        const stored = artifacts.get(id);
        return stored ? { status: 200, data: stored } : { status: 404, data: { error: 'not_found' } };
      }
      throw new Error(`Unexpected GET ${urlStr}`);
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      const urlStr = String(url);
      const auth = config?.headers?.Authorization as string | undefined;
      const record = body as Record<string, unknown>;
      if (urlStr.endsWith('/v1/artifacts')) {
        observedArtifactAuthHeaders.push(auth);
        if (auth !== `Bearer ${guestToken}`) return { status: 403, data: { error: 'forbidden' } };
        const id = String(record.id);
        const stored = {
          id,
          ownerAccountId: 'guest',
          access: 'owner' as const,
          encryptionMode: 'plain' as const,
          publicAudience: 'none' as const,
          header: String(record.header),
          headerVersion: 1,
          body: String(record.body ?? ''),
          bodyVersion: 1,
          dataEncryptionKey: String(record.dataEncryptionKey ?? ''),
          seq: 1,
          createdAt: 1,
          updatedAt: 1,
        };
        artifacts.set(id, stored);
        return { status: 200, data: stored };
      }
      const match = /\/v1\/artifacts\/([^/?]+)$/u.exec(urlStr);
      if (match) {
        observedArtifactAuthHeaders.push(auth);
        if (auth !== `Bearer ${guestToken}`) return { status: 403, data: { error: 'forbidden' } };
        const id = decodeURIComponent(match[1]!);
        const existing = artifacts.get(id);
        if (!existing) return { status: 404, data: { error: 'not_found' } };
        const updated = {
          ...existing,
          header: typeof record.header === 'string' ? record.header : existing.header,
          headerVersion: typeof record.header === 'string' ? existing.headerVersion + 1 : existing.headerVersion,
          body: typeof record.body === 'string' ? record.body : existing.body,
          bodyVersion: typeof record.body === 'string' ? existing.bodyVersion + 1 : existing.bodyVersion,
          seq: existing.seq + 1,
          updatedAt: existing.updatedAt + 1,
        };
        artifacts.set(id, updated);
        return { status: 200, data: { success: true, headerVersion: updated.headerVersion, bodyVersion: updated.bodyVersion } };
      }
      throw new Error(`Unexpected POST ${urlStr}`);
    });

    const guestCredentials = { token: guestToken, encryption: null };
    const guestExecutor = createCliActionExecutor({
      token: guestToken, credentials: guestCredentials,
      sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: serverApiUrl,
      pluginActionExecutionOwner: 'current_process',
      actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
    });
    const custodianExecutor = createCliActionExecutor({
      token: custodianToken, credentials: { token: custodianToken, encryption: null },
      sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: serverApiUrl,
      pluginActionExecutionOwner: 'current_process',
      actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
    });

    // Seed the guest's admitted Review record (as created by review.start for guest).
    const seededServices = await guestExecutor.resolveReviewServices!({ surface: 'cli', authority: 'present_user' });
    expect(seededServices.records).toBeDefined();
    const { reviewRound } = await seededServices.records!.start({
      reviewId, title: 'Guest review',
      sourceKind: 'workflow', subjectKind: 'repository',
      reviewerIds: ['codex'],
      startedAt: 1,
    });

    const transport = createWorkflowRunMachineTransport({
      runId, credentials: guestCredentials, requesterWorkAttributionV1: attribution,
      machineAdmission,
      isCurrent: async () => admissionCurrent,
      boundary: { serverId: 'home', serverHttpBaseUrl: serverApiUrl, happyHomeDir: homeDir, getObservedServerIdentityId: () => 'srv_home' },
      transport: { machineId: 'machine', invoke: async () => { throw new Error('Unexpected Machine RPC'); } },
      runActionOperation: async operation => operation.execute(operation.context),
    });
    onTestFinished(() => transport.dispose());
    const savedSecretOperationContext = await transport.resolveSavedSecretOperationContext();
    expect(savedSecretOperationContext).not.toBeNull();
    const unavailable = async (): Promise<never> => { throw new Error('Unexpected Workflow materialization transport'); };
    const resolveContext = createWorkflowActionContextResolver(
      createCredentialedWorkflowMaterializationHostV1({
        credentials: guestCredentials, accountId: 'guest', serverId: 'home', serverHttpBaseUrl: serverApiUrl,
        savedSecretOperationContext: savedSecretOperationContext!,
        callMachineAction: unavailable, readWorkflowDefinition: unavailable,
      }),
      attribution,
      transport.resolveActionRequesterContext,
    );
    const guestWorkflowContext = await resolveContext({
      runId,
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' },
      workspace: { machineId: 'machine', directory: homeDir },
      workDepth: 0,
    });

    observedArtifactAuthHeaders.length = 0;
    const prepareInput = {
      reviewRound,
      reviewInput: { instructions: 'Review the repository.', scope: 'repository',
        reviewers: [{ kind: 'engine', engineId: 'codex' }] },
      previousRoundContext: null,
    };
    const prepared = await guestExecutor.execute('review.prepare_round', prepareInput, guestWorkflowContext);
    expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true, result: { reviewRound } });
    expect(observedArtifactAuthHeaders.every(header => header === `Bearer ${guestToken}`)).toBe(true);

    observedArtifactAuthHeaders.length = 0;
    const settleInput = {
      reviewRound,
      reviewerResults: [{
        reviewRound,
        reviewedFingerprint: null,
        commentIds: [],
        perEngineOutcome: [{ key: 'codex', outcome: 'completed', materialization: { kind: 'complete' } }],
      }],
    };
    const settled = await guestExecutor.execute('review.settle_round', settleInput, guestWorkflowContext);
    expect(settled, JSON.stringify(settled)).toMatchObject({ ok: true, result: reviewRound });
    expect(observedArtifactAuthHeaders.length).toBeGreaterThan(0);
    expect(observedArtifactAuthHeaders.every(header => header === `Bearer ${guestToken}`)).toBe(true);

    // Cross-person and custodian-borrowing refusals must fail closed with zero Home HTTP calls.
    observedArtifactAuthHeaders.length = 0;
    get.mockClear();
    post.mockClear();
    await expect(custodianExecutor.execute('review.prepare_round', prepareInput, guestWorkflowContext))
      .resolves.toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
    await expect(guestExecutor.execute('review.prepare_round', prepareInput, {
      ...guestWorkflowContext,
      machineAdmission: { ...machineAdmission, actorAccountId: 'third-party' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
    await expect(guestExecutor.execute('review.settle_round', settleInput, {
      ...guestWorkflowContext,
      machineAdmission: { ...machineAdmission, actorAccountId: 'custodian' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
    admissionCurrent = false;
    await expect(guestExecutor.execute('review.prepare_round', prepareInput, guestWorkflowContext))
      .resolves.toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
    expect(observedArtifactAuthHeaders).toEqual([]);
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  }));

it('prepares a pinned guest-Session comparison in a Use-only guest Workflow on a shared Machine without borrowing custodian credentials', () =>
  withConfiguredDaemonTestHome({
    prefix: 'guest-workflow-prepare-diff-',
    machineId: 'machine',
    env: { HAPPIER_ACTIVE_SERVER_ID: 'home', HAPPIER_SERVER_URL: 'https://home.example.test' },
  }, async ({ homeDir }) => {
    const issueToken = (accountId: string) => `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const guestToken = issueToken('guest');
    const custodianToken = issueToken('custodian');
    const serverApiUrl = 'https://home.example.test';
    const runId = '00000000-0000-4000-8000-00000000a681';
    const reviewId = 'review-a68-guest-diff';
    const guestSessionId = 'c333333333333333333333333';
    const custodianSessionId = 'c444444444444444444444444';
    const attribution = { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' };
    let admissionCurrent = true;
    const machineAdmission = {
      actorAccountId: 'guest', custodianAccountId: 'custodian',
      machineId: 'machine', installationId: 'installation',
      role: 'use' as const, encryptionMode: 'plain' as const,
    };

    const workspace = createGitWorkspace();
    onTestFinished(() => rm(workspace, { recursive: true, force: true }));
    writeFileSync(join(workspace, 'age.js'), 'export const isAdult = age => age >= 18;\n');
    runGit(workspace, ['add', 'age.js']);
    runGit(workspace, ['commit', '-m', 'base']);
    writeFileSync(join(workspace, 'age.js'), 'export const isAdult = age => age >= 21;\n');
    runGit(workspace, ['add', 'age.js']);

    // Capture the pinned workingTree/included comparison under guest Account scope + guest Session.
    const captured = await runWithScmAccountScope('guest', () => captureScmComparison({
      cwd: workspace,
      sessionId: guestSessionId,
      source: { kind: 'workingTree', area: 'included' },
      registry: createTestGitScmBackendRegistry(),
    }));
    // Also capture a comparison under guest Account scope referencing custodian's Session to test cross-person refusal.
    const foreignScoped = await runWithScmAccountScope('guest', () => captureScmComparison({
      cwd: workspace,
      sessionId: custodianSessionId,
      source: { kind: 'workingTree', area: 'included' },
      registry: createTestGitScmBackendRegistry(),
    }));

    const artifacts = new Map<string, {
      id: string; ownerAccountId: string; access: 'owner'; encryptionMode: 'plain'; publicAudience: 'none';
      header: string; headerVersion: number; body: string; bodyVersion: number;
      dataEncryptionKey: string; seq: number; createdAt: number; updatedAt: number;
    }>();
    const observedSessionAuthHeaders: Array<{ sessionId: string; auth: string | undefined }> = [];
    bindApiSessionSocketMock(socket.io, createApiSessionSocketStub());

    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const urlStr = String(url);
      const auth = config?.headers?.Authorization as string | undefined;
      if (urlStr.endsWith('/v1/account/profile')) {
        return { status: 200, data: { id: auth === `Bearer ${guestToken}` ? 'guest' : 'custodian' } };
      }
      if (urlStr.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      }
      if (urlStr.endsWith('/v1/account/encryption')) {
        return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      }
      if (urlStr.endsWith('/v2/account/settings')) {
        return { status: 200, data: { content: { t: 'plain', v: AccountSettingsSchema.parse({}) }, version: 1 } };
      }
      // Enforce real Account isolation on Session reads:
      // guestSessionId is ONLY readable with guestToken; custodianSessionId is ONLY readable with custodianToken.
      const sessionMatch = /\/v2\/sessions\/([^/?]+)$/u.exec(urlStr);
      if (sessionMatch) {
        const sid = decodeURIComponent(sessionMatch[1]!);
        observedSessionAuthHeaders.push({ sessionId: sid, auth });
        if (sid === guestSessionId && auth === `Bearer ${guestToken}`) {
          return { status: 200, data: { session: createSessionRecordFixture({ id: guestSessionId, encryptionMode: 'plain', machineId: 'machine', metadata: JSON.stringify({ path: workspace }), share: null }) } };
        }
        if (sid === custodianSessionId && auth === `Bearer ${custodianToken}`) {
          return { status: 200, data: { session: createSessionRecordFixture({ id: custodianSessionId, encryptionMode: 'plain', machineId: 'machine', metadata: JSON.stringify({ path: workspace }), share: null }) } };
        }
        return { status: 404, data: { error: 'not_found' } };
      }
      const artifactMatch = /\/v1\/artifacts\/([^/?]+)$/u.exec(urlStr);
      if (artifactMatch) {
        if (auth !== `Bearer ${guestToken}`) return { status: 403, data: { error: 'forbidden' } };
        const id = decodeURIComponent(artifactMatch[1]!);
        const stored = artifacts.get(id);
        return stored ? { status: 200, data: stored } : { status: 404, data: { error: 'not_found' } };
      }
      throw new Error(`Unexpected GET ${urlStr}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      const urlStr = String(url);
      const auth = config?.headers?.Authorization as string | undefined;
      const record = body as Record<string, unknown>;
      if (urlStr.endsWith('/v1/artifacts')) {
        if (auth !== `Bearer ${guestToken}`) return { status: 403, data: { error: 'forbidden' } };
        const id = String(record.id);
        const stored = {
          id, ownerAccountId: 'guest', access: 'owner' as const, encryptionMode: 'plain' as const, publicAudience: 'none' as const,
          header: String(record.header), headerVersion: 1, body: String(record.body ?? ''), bodyVersion: 1,
          dataEncryptionKey: String(record.dataEncryptionKey ?? ''), seq: 1, createdAt: 1, updatedAt: 1,
        };
        artifacts.set(id, stored);
        return { status: 200, data: stored };
      }
      throw new Error(`Unexpected POST ${urlStr}`);
    });

    // Receiving daemon holds the CUSTODIAN's credentials (just like a shared Machine daemon).
    const daemonCustodianExecutor = createCliActionExecutor({
      token: custodianToken, credentials: { token: custodianToken, encryption: null },
      sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: serverApiUrl,
      pluginActionExecutionOwner: 'current_process',
      actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
    });
    const scmHandlers = new Map<string, RpcHandler>();
    registerScmHandlers(
      { registerHandler: (method, handler) => { scmHandlers.set(method, handler); } },
      workspace,
      { machineId: 'machine', accessPolicy: { kind: 'restrictedRoots', roots: [workspace] }, actionExecutor: daemonCustodianExecutor },
    );

    const guestCredentials = { token: guestToken, encryption: null };
    const transport = createWorkflowRunMachineTransport({
      runId, credentials: guestCredentials, requesterWorkAttributionV1: attribution,
      machineAdmission,
      isCurrent: async () => admissionCurrent,
      boundary: { serverId: 'home', serverHttpBaseUrl: serverApiUrl, happyHomeDir: homeDir, getObservedServerIdentityId: () => 'srv_home' },
      transport: {
        machineId: 'machine',
        invoke: async (method, request, options) => {
          const handler = scmHandlers.get(method);
          if (!handler) throw new Error(`Unexpected Machine RPC: ${method}`);
          const ingress: RpcHandlerContext = {
            signal: options?.signal ?? new AbortController().signal,
            ...(options?.localActionContext ? { localActionContext: options.localActionContext } : {}),
            ...(options?.rpcContext ?? {}),
          };
          return await handler(request, ingress);
        },
      },
      runActionOperation: async operation => operation.execute(operation.context),
    });
    onTestFinished(() => transport.dispose());

    const guestExecutor = createCliActionExecutor({
      token: guestToken, credentials: guestCredentials,
      sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: serverApiUrl,
      pluginActionExecutionOwner: 'current_process',
      machineActionDirectTargetTransport: transport.transport,
      actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
    });

    const seededServices = await guestExecutor.resolveReviewServices!({ surface: 'cli', authority: 'present_user' });
    const { reviewRound } = await seededServices.records!.start({
      reviewId, title: 'Guest pinned comparison review',
      sourceKind: 'workflow', subjectKind: 'comparison',
      comparisonId: captured.comparison.id,
      sourceSessionId: guestSessionId,
      reviewerIds: ['codex'],
      startedAt: 1,
    });

    const savedSecretOperationContext = await transport.resolveSavedSecretOperationContext();
    expect(savedSecretOperationContext).not.toBeNull();
    const unavailable = async (): Promise<never> => { throw new Error('Unexpected Workflow materialization transport'); };
    const resolveContext = createWorkflowActionContextResolver(
      createCredentialedWorkflowMaterializationHostV1({
        credentials: guestCredentials, accountId: 'guest', serverId: 'home', serverHttpBaseUrl: serverApiUrl,
        savedSecretOperationContext: savedSecretOperationContext!,
        callMachineAction: unavailable, readWorkflowDefinition: unavailable,
      }),
      attribution,
      transport.resolveActionRequesterContext,
    );
    const guestWorkflowContext = await resolveContext({
      runId,
      originSessionId: guestSessionId,
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' },
      workspace: { machineId: 'machine', directory: workspace },
      workDepth: 0,
    });

    // 1. Pinned guest-Session comparison MUST succeed using guest's own token (never custodian's).
    observedSessionAuthHeaders.length = 0;
    const prepared = await guestExecutor.execute('review.prepare_round', {
      reviewRound,
      reviewInput: {
        sessionId: guestSessionId,
        cwd: workspace,
        comparisonId: captured.comparison.id,
        source: { kind: 'workingTree', area: 'included' },
        instructions: 'Review staged age.js.',
        reviewers: [{ kind: 'engine', engineId: 'codex' }],
      },
      comparisonCapture: {
        cwd: workspace,
        source: { kind: 'workingTree', area: 'included' },
        comparisonId: captured.comparison.id,
        sessionId: guestSessionId,
      },
      previousRoundContext: null,
    }, guestWorkflowContext);
    expect(prepared, JSON.stringify(prepared)).toMatchObject({
      ok: true,
      result: {
        reviewRound,
        comparisonId: captured.comparison.id,
        comparison: {
          id: captured.comparison.id,
          inventory: { files: [{ path: 'age.js' }] },
        },
      },
    });
    expect(observedSessionAuthHeaders).not.toHaveLength(0);
    for (const read of observedSessionAuthHeaders) expect(read).toEqual({ sessionId: guestSessionId, auth: `Bearer ${guestToken}` });

    // 2. Cross-person refusal: guest Workflow referencing custodian's Session MUST fail closed with DIFF_UNAVAILABLE (never borrow custodianToken).
    observedSessionAuthHeaders.length = 0;
    const guestWorkflowContextWithoutOrigin = await resolveContext({
      runId,
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' },
      workspace: { machineId: 'machine', directory: workspace },
      workDepth: 0,
    });
    const crossPerson = await guestExecutor.execute('review.prepare_round', {
      reviewRound,
      reviewInput: {
        sessionId: custodianSessionId,
        cwd: workspace,
        comparisonId: foreignScoped.comparison.id,
        source: { kind: 'workingTree', area: 'included' },
        instructions: 'Review custodian session.',
        reviewers: [{ kind: 'engine', engineId: 'codex' }],
      },
      comparisonCapture: {
        cwd: workspace,
        source: { kind: 'workingTree', area: 'included' },
        comparisonId: foreignScoped.comparison.id,
        sessionId: custodianSessionId,
      },
      previousRoundContext: null,
    }, guestWorkflowContextWithoutOrigin);
    expect(crossPerson, JSON.stringify(crossPerson)).toMatchObject({ ok: false, errorCode: 'DIFF_UNAVAILABLE' });
    expect(observedSessionAuthHeaders).toEqual([{ sessionId: custodianSessionId, auth: `Bearer ${guestToken}` }]);

    // 3. Un-bootstrapped Use-only guest RPC MUST fail closed without ever sending custodianToken to Home.
    observedSessionAuthHeaders.length = 0;
    const unbootstrapped = await scmHandlers.get('scm.diffSummary.capture')!({
      cwd: workspace,
      source: { kind: 'workingTree', area: 'included' },
      comparisonId: foreignScoped.comparison.id,
      sessionId: custodianSessionId,
      projection: { kind: 'index' },
    }, {
      signal: new AbortController().signal,
      machineAdmission,
      verifyMachineAdmissionCurrent: async () => true,
    });
    expect(unbootstrapped, JSON.stringify(unbootstrapped)).toMatchObject({ success: false, errorCode: 'DIFF_UNAVAILABLE' });
    expect(observedSessionAuthHeaders).toEqual([]);

    // 4. Revoked Machine admission MUST fail closed.
    admissionCurrent = false;
    observedSessionAuthHeaders.length = 0;
    const revoked = await scmHandlers.get('scm.diffSummary.capture')!({
      cwd: workspace,
      source: { kind: 'workingTree', area: 'included' },
      comparisonId: captured.comparison.id,
      sessionId: guestSessionId,
      projection: { kind: 'index' },
    }, {
      signal: new AbortController().signal,
      machineAdmission,
      verifyMachineAdmissionCurrent: async () => false,
    });
    expect(revoked, JSON.stringify(revoked)).toMatchObject({ success: false, errorCode: 'DIFF_UNAVAILABLE' });
    expect(observedSessionAuthHeaders).toEqual([]);
  }));
