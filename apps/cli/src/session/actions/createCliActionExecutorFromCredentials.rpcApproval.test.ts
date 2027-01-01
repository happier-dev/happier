import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationRecipientAnswerFixture, machineRowKeysFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, buildApprovalRequestArtifactHeaderV1, encodePlainArtifactStoredContent,
  FeaturesResponseSchema } from '@happier-dev/protocol';
import { ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { z } from 'zod';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { ApprovalRequestV2Schema, buildApprovalRequesterConfirmationV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalExecutionOriginV1, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { findCompiledActionCliCommand } from '@/cli/actions/compiledCommands';
import { runCompiledActionCliCommand } from '@/cli/actions/executeCommand';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { formatCliActionFailureText, normalizeActionExecuteResult } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { projectSocketRpcTargetAcknowledgementV1 } from '@happier-dev/protocol/rpc/socket';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createCliApprovalsArtifactStore } from './approvals/artifactStore';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';

afterEach(() => vi.restoreAllMocks());

type ApprovalHome = Readonly<{ home: string; serverId: string; serverIdentityId: string;
  alice: ReturnType<typeof credentialsFor>; bob: ReturnType<typeof credentialsFor>; artifactId: string;
  features: ReturnType<typeof FeaturesResponseSchema.parse>; writePaths: string[];
  store: ReturnType<typeof createCliApprovalsArtifactStore> }>;
const credentialsFor = (accountId: string, kind: 'account' | 'terminal' = 'account') => ({ token: `header.${Buffer.from(JSON.stringify({ sub: accountId,
  tokenEpoch: 0, provenance: { v: 1, kind, authority: kind === 'account' ? 'present_user' : 'account_automation' } })).toString('base64url')}.signature`,
  encryption: null, credentialProvenance: 'stored_session' as const });

/** Alice's open plugin approval on a Home whose HTTP persistence is the only substituted boundary. */
async function withApprovalHome(prefix: string, run: (approvalHome: ApprovalHome) => Promise<void>) {
  await withConfiguredDaemonTestHome({ prefix }, async () => {
    const home = 'https://rpc-approval.test';
    const serverIdentityId = 'srv_rpc-approval';
    const serverId = configuration.activeServerId;
    const alice = credentialsFor('alice');
    const bob = credentialsFor('bob');
    const rows = new Map<string, { id: string } & Record<string, unknown>>();
    const writePaths: string[] = [];
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
    // Home HTTP persistence is the only substituted boundary. The real CLI
    // executor, Artifact codec and approval transition run. As on Home, an
    // Account without a grant cannot read another Account's Artifact.
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const path = new URL(String(url)).pathname;
      const token = String(config?.headers?.Authorization ?? '');
      const accountId = token.includes(bob.token) ? 'bob' : 'alice';
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (path.startsWith('/v1/artifacts/')) {
        const row = rows.get(path.split('/').at(-1)!);
        return row?.ownerAccountId === accountId
          ? { status: 200, data: row } : { status: 404, data: { error: 'Artifact not found' } };
      }
      throw new Error(`Unexpected approval HTTP read ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown, config) => {
      const path = new URL(String(url)).pathname;
      const accountId = String(config?.headers?.Authorization ?? '').includes(bob.token) ? 'bob' : 'alice';
      writePaths.push(path);
      if (path === '/v1/artifacts/read') return artifactReadResponse(body, id => {
        const row = rows.get(id);
        return row?.ownerAccountId === accountId ? row : null;
      });
      if (!body || typeof body !== 'object') throw new Error('Expected Artifact body');
      const request = body as Record<string, unknown>;
      if (path === '/v1/artifacts' && typeof request.id === 'string') {
        rows.set(request.id, { ...request, id: request.id, ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain',
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return { status: 200, data: { id: request.id, headerVersion: 1, bodyVersion: 1 } };
      }
      const id = path.split('/').at(-1)!;
      const row = rows.get(id);
      if (!row) throw new Error('Missing Artifact');
      if (request.expectedHeaderVersion !== undefined && request.expectedHeaderVersion !== row.headerVersion
        || request.expectedBodyVersion !== undefined && request.expectedBodyVersion !== row.bodyVersion) {
        return { status: 200, data: { success: false, error: 'version-mismatch' } };
      }
      const headerVersion = Number(row.headerVersion) + (request.header === undefined ? 0 : 1);
      const bodyVersion = Number(row.bodyVersion) + (request.body === undefined ? 0 : 1);
      rows.set(id, { ...row, ...(request.header === undefined ? {} : { header: request.header }),
        ...(request.body === undefined ? {} : { body: request.body }), headerVersion, bodyVersion });
      return { status: 200, data: { success: true, headerVersion, bodyVersion } };
    });
    await runWithServerHttpBaseUrl(home, async () => {
      const store = createCliApprovalsArtifactStore({ credentials: alice, serverId, serverHttpBaseUrl: home,
        getAccountEncryptionMode: async () => 'plain' });
      const created = await store.targetActionApprovalsCreate({ request: TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent', sessionId: 'requester-session' }, requestedSurface: 'agent', qualifiedActionId: 'acme.approval/actions/write',
        input: {}, secretInputPaths: [], approvalInputCustody: 'live_only',
        sourceCustody: { kind: 'development', registeredRootId: 'approval-root' },
        policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Review Account write',
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
          caller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 },
          accountId: 'alice', serverId, serverIdentityId, actionId: 'action.invoke', requestId: 'proposal' },
      }) });
      await run({ home, serverId, serverIdentityId, alice, bob, artifactId: created.artifactId, features, writePaths, store });
    });
  });
}

it('lets the authenticated RPC Account reject its plugin approval while refusing a different Account', async () => {
  await withApprovalHome('workflow-rpc-approval-', async ({ home, serverId, serverIdentityId, alice, bob, artifactId, features, writePaths, store }) => {
    const created = { artifactId };
    const executor = (credentials: typeof alice) => createCliActionExecutorFromCredentials({ credentials, serverId,
      serverApiUrl: home, serverIdentityId, readCredentials: async () => credentials,
      admittedAccountEncryptionMode: 'plain',
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }) });
    const context = { surface: 'rpc' as const, authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const } };
    const denied = await executor(bob).execute('approval.request.decide', { artifactId: created.artifactId, decision: 'reject' }, context);
    expect.soft(denied).toMatchObject({ ok: false, errorCode: 'approval_not_found' });
    expect(await store.targetActionApprovalsGet({ artifactId: created.artifactId })).toMatchObject({ status: 'open' });
    const decided = await executor(alice).execute('approval.request.decide', { artifactId: created.artifactId, decision: 'reject' }, context);
    expect(decided, JSON.stringify({ decided, writePaths })).toMatchObject({ ok: true, result: { status: 'rejected' } });
    expect(await store.targetActionApprovalsGet({ artifactId: created.artifactId })).toMatchObject({ status: 'rejected' });
  });
});

it('reads an Account approval through an external CLI client without a daemon, as decide does', async () => {
  await withApprovalHome('cli-approval-read-no-daemon-', async ({ home, serverId, serverIdentityId, alice, bob, artifactId, features }) => {
    const executor = (credentials: typeof alice) => createCliActionExecutorFromCredentials({ credentials, serverId,
      serverApiUrl: home, serverIdentityId, readCredentials: async () => credentials, externalActionClient: true,
      admittedAccountEncryptionMode: 'plain',
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }) });
    const context = { surface: 'cli' as const, authority: 'present_user' as const, actionRequestId: 'read-approval' };
    // This configured Home has no daemon for either Account.
    expect(await executor(alice).execute('approval.request.get', { artifactId }, context))
      .toMatchObject({ ok: true, result: { artifactId, request: { status: 'open' } } });
    expect(await executor(bob).execute('approval.request.get', { artifactId }, context))
      .toMatchObject({ ok: false, errorCode: 'approval_not_found' });
  });
});

it.each([
  { ok: true, status: 'executed', execution: { executedAtMs: 2, ok: true, result: { runId: 'run' } } },
  { ok: true, status: 'failed', execution: { executedAtMs: 2, ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' } },
  { ok: false, errorCode: 'session_not_running', error: 'If the Session has stopped, resume it and answer the Ask again.', effectAttempted: false },
] as const)('reports the other computer’s decision response ($ok, $status)', async answer => {
  await withApprovalHome('cli-requester-approval-', async ({ home, serverId, serverIdentityId, alice, features, store }) => {
    const sessionId = 'cmwiqxdcs00r2mcnz01awx7f5';
    const actionId = 'execution.run.stop', requestId = 'stop', actionArgs = { sessionId, runId: 'run' };
    const caller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
    const target = { kind: 'session' as const, sessionId };
    const causalPermissionAuthority = { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const };
    const actionRequestAttributionV1 = { requestRef: 'guest-request', requester: { serverId, accountId: 'alice' },
      persona: { serverId, sessionId }, origin: null };
    const keys = installationKeyPairFixture();
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', serverId, serverIdentityId,
      runtimeAccountId: 'owner', actionRequestId: requestId, actionCaller: caller, defaultSessionId: sessionId,
      callerPermissionMode: 'default', causalPermissionAuthority, actionRequestAttributionV1, externalActionTarget: target,
      sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: 'turn', via: 'action' },
      externalActionExecutionAuthorization: { v: 1, token: 'owner-root', binding: { serverIdentityId, accountId: 'owner',
        custodianAccountId: 'owner', machineId: 'owner-machine', installationId: 'installation', actionId, requestId, target,
        authentication: { kind: 'account', tokenEpoch: 0 },
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: actionArgs }),
        sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn', callerPermissionMode: 'default', causalPermissionAuthority,
          requestId, actionRequestAttributionV1 },
        sessionActionSource: { machineId: 'owner-machine', installationId: 'installation' } } },
      signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ ...args,
        authorizationToken: args.authorization.token, privateKey: keys.secretKey }) };
    const requesterConfirmation = buildApprovalRequesterConfirmationV1({ context, actionId, input: actionArgs });
    if (!requesterConfirmation) throw new Error('Expected the guest to be asked');
    const artifactId = 'guest-request';
    const request = ApprovalRequestV2Schema.parse({
      v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent', sessionId }, requestedSurface: 'agent',
      actionId, actionArgs, summary: 'Stop the Run', approval: { flow: 'deferred', result: 'required' }, requesterConfirmation,
      executionOriginV1: buildApprovalExecutionOriginV1({ actionId, input: actionArgs, targetSessionId: sessionId, requesterConfirmation, context }),
    });
    // The owner's computer stored it; the guest reads his copy.
    await axios.post(`${home}/v1/artifacts`, { id: artifactId, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }) });
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => new URL(String(url)).pathname === `/v2/sessions/${sessionId}`
      ? { status: 200, data: { session: { ...createSessionNotificationContextFixture(sessionId), active: true, encryptionMode: 'plain' } } }
      : await get(url, config));
    const socket = await createRequesterCurrentnessSocketHarness();
    try {
      const methods: string[] = [];
      socket.server.on('connection', connection => {
        connection.on(SOCKET_RPC_EVENTS.CALL, (payload: SocketRpcRequestPayload, acknowledge) => {
          methods.push(payload.method);
          acknowledge(projectSocketRpcTargetAcknowledgementV1(answer));
        });
      });
      const executor = createCliActionExecutorFromCredentials({ credentials: alice, serverId, serverApiUrl: home, serverIdentityId,
        readCredentials: async () => alice, externalActionClient: true, admittedAccountEncryptionMode: 'plain',
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }) });
      const decided = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
        { surface: 'cli', authority: 'present_user', actionRequestId: 'decide' });
      expect(methods).toEqual([`${sessionId}:approval.request.decide`]);
      if (answer.ok) {
        expect(decided).toEqual({ ok: true, result: answer });
      } else {
        expect(decided).toMatchObject(answer);
        const failure = normalizeActionExecuteResult(decided);
        if (failure.ok) throw new Error('Expected the decision refusal');
        expect(formatCliActionFailureText(undefined, failure)).toMatch(/if the Session has stopped, resume it and answer/i);
        expect(await store.approvalsGet({ artifactId, serverId })).toMatchObject({ status: 'open' });
      }
    } finally { await socket.close(); }
  });
});

it('reads Browser bridge status on the explicit remote Machine through the friendly CLI', async () => {
  await withApprovalHome('cli-browser-bridge-status-', async ({ home, serverId, serverIdentityId, alice, features }) => {
    const actionId = 'browser.bridge.status';
    const machineId = 'browser-machine';
    const installationId = 'browser-installation';
    const target = { kind: 'machine', machineId } as const;
    const { default: nacl } = await import('tweetnacl');
    const machine = { id: machineId, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
      installationId, ...machineRowKeysFixture(installationKeyPairFixture(), installationId), storageMode: 'plain', dataEncryptionKey: null, runnerContentKeyBinding: null,
      access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const path = new URL(String(url)).pathname;
      if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine } };
      if (path === '/v1/features' || path === '/v1/features/authenticated') return { status: 200, data: features };
      return await get(url, config);
    });
    const post = vi.mocked(axios.post).getMockImplementation()!;
    const calls: string[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      const path = new URL(String(url)).pathname;
      if (path !== `/v1/actions/${actionId}`) return await post(url, body, config);
      calls.push(path);
      expect(config?.headers?.authorization ?? config?.headers?.Authorization).toBe(`Bearer ${alice.token}`);
      const envelope = ExternalActionRequestEnvelopeSchema.parse(body);
      expect(envelope.target).toEqual(target);
      return { status: 200, data: { v: 1, actionId, requestId: envelope.requestId,
        execution: { ok: true, result: { status: 'not_installed', attachedTabCount: 0 } } } };
    });
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const path = ['browser', 'bridge', 'status'];
    const command = findCompiledActionCliCommand(path);
    if (!command) throw new Error('Missing Browser bridge status command');
    try {
      await runCompiledActionCliCommand({ command, argv: [...path, '--machine-id', machineId, '--server-id', serverId, '--json'], deps: {
        readCredentialsForServerIdFn: async () => alice,
        getServerProfileFn: async () => ({ id: serverId, name: serverId, serverUrl: home, webappUrl: home,
          createdAt: 1, updatedAt: 1, lastUsedAt: 1, verifiedHomeIdentityId: serverIdentityId,
          homeConnectionDescriptorAuthority: 'exact', homeConnectionDescriptor: { v: 1, homeServerIdentityId: serverIdentityId,
            canonicalServerUrl: home, revision: 1, endpoints: [{ kind: 'https', url: home }] } }),
        createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params, serverId, serverApiUrl: home,
          serverIdentityId, resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }) }),
      } });
      expect(JSON.parse(output), JSON.stringify({ output, calls }))
        .toMatchObject({ ok: true, data: { status: 'not_installed', attachedTabCount: 0 } });
      expect(calls).toEqual([`/v1/actions/${actionId}`]);
    } finally {
      process.exitCode = undefined;
    }
  });
});

it('returns a signed-in terminal its approved Provider refresh while keeping the public receipt projected', async () => {
  const { createRequesterCurrentnessSocketHarness } = await import('@/testkit/backends/requesterCurrentnessSocketHarness');
  const { ExternalActionRequestEnvelopeSchema, bindExternalActionExecutionAuthorizationHttpPathV1 }
    = await import('@happier-dev/protocol/actions/externalActionApi');
  const { computeExternalActionRequestEnvelopeDigestV1 } = await import('@happier-dev/protocol/actions/externalActionExecutionAuthorization');
  const { default: nacl } = await import('tweetnacl');
  const socket = await createRequesterCurrentnessSocketHarness();
  try {
    await withApprovalHome('cli-terminal-provider-approval-', async ({ home, serverId, serverIdentityId, features, store }) => {
      const actionId = 'providers.models.refresh';
      const machineId = 'provider-machine';
      const installationId = 'provider-installation';
      const accountId = 'alice';
      const requestId = 'provider-refresh-request';
      const credentials = credentialsFor(accountId, 'terminal');
      const target = { kind: 'machine', machineId } as const;
      const input = { machineId, connectionId: 'gateway', forceRefresh: true };
      const result = { status: 'success', connectionId: 'gateway', connectionRevision: 1,
        manualModelPolicy: 'allowed', modelLoadAction: 'descriptor_absent', models: [
          { id: 'refreshed-model', source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible' },
        ] };
      // This settles on Home before the owning terminal reads its approval.
      const receipt = await store.approvalsCreate({ serverId, request: ApprovalRequestV2Schema.parse({
        v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'cli' }, requestedSurface: 'cli',
        actionId, actionArgs: input, summary: 'Refresh Provider models', approval: { flow: 'deferred', result: 'required' },
        decision: { kind: 'approve', decidedAtMs: 2 }, execution: { ok: true, executedAtMs: 2, result },
        executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
          accountId, serverId, serverIdentityId, target, machineId, actionId, requestId },
      }) });
      const installationKeys = installationKeyPairFixture();
      const machine = { id: machineId, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
        installationId, ...machineRowKeysFixture(installationKeys, installationId), storageMode: 'plain',
        access: { custodian: { accountId, displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
      const get = vi.mocked(axios.get).getMockImplementation()!;
      vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const path = new URL(url).pathname;
        if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine } };
        if (path === '/v1/features' || path === '/v1/features/authenticated') return { status: 200, data: features };
        return await get(url, config);
      });
      const post = vi.mocked(axios.post).getMockImplementation()!;
      let dispatched = 0;
      vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        const path = new URL(url).pathname;
        if (path === bindExternalActionExecutionAuthorizationHttpPathV1(actionId)) {
          const envelope = ExternalActionRequestEnvelopeSchema.parse(z.looseObject({ envelope: z.unknown() }).parse(body).envelope);
          return { status: 200, data: { v: 1, token: 'provider-refresh-proof',
            installationRecipient: installationRecipientAnswerFixture(installationKeys, installationId), binding: {
            accountId, custodianAccountId: accountId, authentication: { kind: 'terminal', tokenEpoch: 0 },
            serverIdentityId, machineId, installationId, accountEncryptionMode: 'plain', actionId,
            requestId: envelope.requestId, target: envelope.target,
            ...(envelope.idempotencyKey ? { idempotencyKey: envelope.idempotencyKey } : {}),
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          } } };
        }
        if (path === `/v1/actions/${actionId}`) {
          dispatched++;
          return { status: 200, data: { v: 1, actionId, requestId, execution: { ok: true,
            result: { kind: 'approval_request_created', artifactId: receipt.artifactId, actionId } } } };
        }
        return await post(url, body, config);
      });
      const executor = createCliActionExecutorFromCredentials({
        credentials, serverId, serverApiUrl: home, serverIdentityId, externalActionClient: true,
        readCredentials: async () => credentials,
        admittedAccountEncryptionMode: 'plain',
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
        onApprovalRequested: (_artifactId, signal) => new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })),
      });
      const context = { surface: 'cli' as const, authority: 'present_user' as const };
      const observed = await executor.execute('approval.request.get', { artifactId: receipt.artifactId },
        { ...context, actionRequestId: 'read-provider-refresh' });
      expect(observed, JSON.stringify(observed)).toMatchObject({ ok: true, result: { request: { status: 'executed' } } });
      expect(JSON.stringify(observed)).not.toContain('refreshed-model');
      const refreshed = await executor.execute(actionId, input, { surface: 'cli', actionRequestId: requestId, externalActionTarget: target });
      expect(dispatched).toBe(1);
      expect(refreshed, JSON.stringify(refreshed)).toEqual({ ok: true, result });
    });
  } finally {
    await socket.close();
  }
});

it('shares descriptive Account mode from preparation to execution and re-reads it for each prepared invocation', async () => {
  await withApprovalHome('cli-prepared-mode-scope-', async ({ home, serverId, serverIdentityId, alice, artifactId, features }) => {
    const { readAccountEncryptionModeOnce } = await import('@/api/client/accountEncryptionMode');
    const get = vi.mocked(axios.get).getMockImplementation()!;
    let modeReads = 0;
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      if (new URL(String(url)).pathname === '/v1/account/encryption') modeReads++;
      return await get(url, config);
    });
    const executor = createCliActionExecutorFromCredentials({
      credentials: alice, serverId, serverApiUrl: home, serverIdentityId, externalActionClient: true,
      // Model an admission credential provider that consumes descriptive Account mode.
      readCredentials: async () => {
        const mode = await readAccountEncryptionModeOnce({
          credentials: alice,
          usage: 'identity',
          scope: { token: alice.token, serverBaseUrl: home },
          request: () => axios.get(`${home}/v1/account/encryption`, { headers: { Authorization: `Bearer ${alice.token}` } }),
        });
        return mode.kind === 'resolved' ? alice : null;
      },
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
    });
    for (const expectedModeReads of [1, 2]) {
      const prepared = await executor.prepare('approval.request.get', { artifactId },
        { surface: 'cli', authority: 'present_user', actionRequestId: `prepared-${expectedModeReads}` });
      expect(prepared.kind).toBe('ready');
      if (prepared.kind !== 'ready') throw new Error(JSON.stringify(prepared));
      expect(modeReads).toBe(expectedModeReads);
      expect(await prepared.invocation.run()).toMatchObject({ ok: true, result: { artifactId } });
      expect(modeReads).toBe(expectedModeReads);
    }
  });
});

it('skips approval probes on ordinary read-only actions, keeps live_only reads on live approval, and scopes encryption mode cache per invocation', async () => {
  const { createRequesterCurrentnessSocketHarness } = await import('@/testkit/backends/requesterCurrentnessSocketHarness');
  const { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema, ExternalActionResponseEnvelopeV1Schema,
    bindExternalActionExecutionAuthorizationHttpPathV1, deriveWorkspaceSyncRelationshipId } = await import('@happier-dev/protocol/actions/externalActionApi');
  const { computeExternalActionRequestEnvelopeDigestV1 } = await import('@happier-dev/protocol/actions/externalActionExecutionAuthorization');
  const nacl = (await import('tweetnacl')).default;
  const socket = await createRequesterCurrentnessSocketHarness();
  try {
    await withApprovalHome('cli-cost-contract-', async ({ home, serverId, serverIdentityId, alice, artifactId, features }) => {
      let accountMode: 'plain' | 'e2ee' = 'plain';
      let encryptionModeGets = 0;
      let currentnessGets = 0;
      let artifact404Probes = 0;
      let socketConnections = 0;
      let notifyLiveOnlyProbe: (() => void) | undefined;
      socket.server.on('connection', () => {
        socketConnections += 1;
        notifyLiveOnlyProbe?.();
      });

      const installation = installationKeyPairFixture();
      const machine = { id: 'worker-1', kind: 'persistent', active: true, activeAt: Date.now(), metadata: null, metadataVersion: 1,
        daemonState: null, daemonStateVersion: 0, seq: 1, createdAt: 1, updatedAt: 1, revokedAt: null, replacedByMachineId: null,
        installationId: 'inst-1', ...machineRowKeysFixture(installation, 'inst-1'), storageMode: 'plain',
        access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };

      const prevGet = vi.mocked(axios.get).getMockImplementation()!;
      vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption') {
          encryptionModeGets += 1;
          return { status: 200, data: { mode: accountMode, updatedAt: encryptionModeGets } };
        }
        if (path === '/v1/account/encryption/currentness') {
          currentnessGets += 1;
          return { status: 200, data: { mode: accountMode, version: currentnessGets,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: currentnessGets } };
        }
        if (path === '/v1/features' || path === '/v1/features/authenticated') return { status: 200, data: features };
        if (path === `/v1/machines/${machine.id}`) return { status: 200, data: { machine } };
        if (path === '/v1/machines') return { status: 200, data: [machine] };
        const res = await prevGet(url, config);
        if (path.startsWith('/v1/artifacts/') && typeof res === 'object' && res !== null && 'status' in res && res.status === 404) {
          artifact404Probes += 1;
          notifyLiveOnlyProbe?.();
        }
        return res;
      });
      const prevPost = vi.mocked(axios.post).getMockImplementation()!;
      vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        const path = new URL(String(url)).pathname;
        for (const actionId of ['projects.worker.status', 'usage.sources.get', 'projects.compute.exec'] as const) {
          if (path === bindExternalActionExecutionAuthorizationHttpPathV1(actionId)) {
            const req = body as { envelope: unknown; machineId: string };
            const env = ExternalActionRequestEnvelopeSchema.parse(req.envelope);
            if (!env.requestId) throw new Error('Expected the admitted request id');
            return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({
              v: 1, token: 'auth-tok', installationRecipient: installationRecipientAnswerFixture(installation, 'inst-1'), binding: {
                accountId: 'alice', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 0 },
                serverIdentityId, machineId: machine.id, installationId: machine.installationId,
                accountEncryptionMode: accountMode, actionId, requestId: env.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(env),
                target: env.target,
                ...(env.idempotencyKey ? { idempotencyKey: env.idempotencyKey } : {}),
                ...(actionId === 'projects.compute.exec' ? {
                  workspaceSyncAdmission: {
                    relationshipId: deriveWorkspaceSyncRelationshipId(env.requestId),
                    sourceWorkspaceRefId: 'ws-1',
                    source: {
                      actorAccountId: 'alice',
                      custodianAccountId: 'alice',
                      machineId: machine.id,
                      installationId: machine.installationId,
                      role: 'manage' as const,
                      encryptionMode: accountMode,
                    },
                  },
                } : {}),
              },
            }) };
          }
        }
        if (path === '/v1/actions/projects.worker.status') {
          const req = body as { envelope: { requestId: string } };
          return { status: 200, data: ExternalActionResponseEnvelopeV1Schema.parse({
            v: 1, actionId: 'projects.worker.status', requestId: req.envelope.requestId,
            execution: { ok: true, result: {
              eligible: true, candidate: { serverId: serverIdentityId, machineId: machine.id },
              load: { kind: 'unknown' }, explanation: 'load_unknown',
            } },
          }) };
        }
        if (path === '/v1/actions/usage.sources.get') {
          // Hold the HTTP action open briefly so executeOriginalAccountCliApprovalRequest can start its live approval observer.
          await new Promise<void>(resolve => {
            if (artifact404Probes > 0 || socketConnections > 0) { resolve(); return; }
            const timer = setTimeout(resolve, 1_500);
            notifyLiveOnlyProbe = () => { clearTimeout(timer); resolve(); };
          });
          notifyLiveOnlyProbe = undefined;
          const req = body as { envelope: { requestId: string } };
          return { status: 200, data: ExternalActionResponseEnvelopeV1Schema.parse({
            v: 1, actionId: 'usage.sources.get', requestId: req.envelope.requestId,
            execution: { ok: true, result: { sources: [] } },
          }) };
        }
        if (path === '/v1/actions/projects.compute.exec') {
          const req = body as { envelope: { requestId: string } };
          return { status: 200, data: ExternalActionResponseEnvelopeV1Schema.parse({
            v: 1, actionId: 'projects.compute.exec', requestId: req.envelope.requestId,
            execution: { ok: true, result: { kind: 'approval_request_created', artifactId, actionId: 'projects.compute.exec' } },
          }) };
        }
        return await prevPost(url, body, config);
      });

      const executor = createCliActionExecutorFromCredentials({
        credentials: alice, serverId, serverApiUrl: home, serverIdentityId,
        readCredentials: async () => alice, externalActionClient: true,
        onApprovalRequested: () => undefined,
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
      });
      const ctx = { surface: 'cli' as const, authority: 'present_user' as const };

      // 1. Ordinary read-only machine action executes with 0 approval socket connects and 0 404 artifact probes.
      const statusRead = await executor.execute('projects.worker.status', {
        workspace: { serverId: serverIdentityId, refId: 'ws-1' },
        destination: { kind: 'machine', machineId: machine.id },
        purpose: 'finite',
      }, { ...ctx, actionRequestId: 'req-status-read-1' });
      expect(statusRead, JSON.stringify(statusRead)).toMatchObject({ ok: true, result: { eligible: true } });
      expect(socketConnections).toBe(0);
      expect(artifact404Probes).toBe(0);

      // 2. A read-only action with approvalResultCustody: 'live_only' (usage.sources.get) STILL enters
      //    executeOriginalAccountCliApprovalRequest while the HTTP action is open.
      const liveOnlyRead = await executor.execute('usage.sources.get', {
        serverId: serverIdentityId,
        machineId: machine.id,
      }, { ...ctx, actionRequestId: 'req-live-only-read-1' });
      expect(liveOnlyRead, JSON.stringify(liveOnlyRead)).toMatchObject({ ok: true, result: { sources: [] } });
      expect(artifact404Probes + socketConnections).toBeGreaterThan(0);

      // 3. Deferred-approval actions (e.g. projects.compute.exec) do NOT open a wasted WS #1 or 404 probe
      //    during the initial POST before consumeDeferredCliApprovalResult runs.
      socketConnections = 0;
      artifact404Probes = 0;
      const computeDeferred = await executor.execute('projects.compute.exec', {
        workspace: { serverId: serverIdentityId, workspaceId: 'ws-1', machineId: machine.id, rootPath: '/repo' },
        executable: '/bin/echo',
        argv: ['ok'],
        cwd: '/repo',
        choice: { kind: 'primary' },
      }, { ...ctx, actionRequestId: 'req-compute-deferred-1' });
      expect(computeDeferred, JSON.stringify(computeDeferred)).toMatchObject({
        ok: true,
        result: { kind: 'approval_request_created', artifactId, actionId: 'projects.compute.exec' },
      });
      // No wasted WS #1 or 404 artifact probe during deferred-approval POST handoff.
      expect(socketConnections).toBe(0);
      expect(artifact404Probes).toBe(0);

      // 4. Default executor (shareAccountEncryptionModeCache omitted/false) does NOT share encryption mode across separate execute() calls
      //    (protecting long-lived MCP servers and agent runners against stale 'plain').
      encryptionModeGets = 0;
      expect(await executor.execute('approval.request.get', { artifactId }, { ...ctx, actionRequestId: 'req-get-default-1' }))
        .toMatchObject({ ok: true, result: { artifactId } });
      expect(await executor.execute('approval.request.get', { artifactId }, { ...ctx, actionRequestId: 'req-get-default-2' }))
        .toMatchObject({ ok: true, result: { artifactId } });
      expect(encryptionModeGets).toBe(2);

      // 5. Explicit shareAccountEncryptionModeCache: true (one-shot CLI commands) shares scoped mode cache across calls (1 GET across 2 calls).
      const oneShotCliExecutor = createCliActionExecutorFromCredentials({
        credentials: alice, serverId, serverApiUrl: home, serverIdentityId,
        readCredentials: async () => alice, externalActionClient: true,
        shareAccountEncryptionModeCache: true,
        onApprovalRequested: () => undefined,
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
      });
      encryptionModeGets = 0;
      expect(await oneShotCliExecutor.execute('approval.request.get', { artifactId }, { ...ctx, actionRequestId: 'req-get-1' }))
        .toMatchObject({ ok: true, result: { artifactId } });
      expect(await oneShotCliExecutor.execute('approval.request.get', { artifactId }, { ...ctx, actionRequestId: 'req-get-2' }))
        .toMatchObject({ ok: true, result: { artifactId } });
      expect(encryptionModeGets).toBe(1);

      // 6. Fresh-authority sealing paths STILL hit the network even on shareAccountEncryptionModeCache: true
      //    and immediately observe a plain -> e2ee upgrade (failing closed without E2EE keys).
      accountMode = 'e2ee';
      const freshReadsBeforeUpgrade = encryptionModeGets + currentnessGets;
      const afterUpgrade = await oneShotCliExecutor.execute('projects.worker.status', {
        workspace: { serverId: serverIdentityId, refId: 'ws-1' },
        destination: { kind: 'machine', machineId: machine.id },
        purpose: 'finite',
      }, { ...ctx, actionRequestId: 'req-status-read-after-e2ee-upgrade' });
      expect(encryptionModeGets + currentnessGets).toBeGreaterThan(freshReadsBeforeUpgrade);
      expect(afterUpgrade).toMatchObject({ ok: false });
    });
  } finally {
    await socket.close();
  }
});
