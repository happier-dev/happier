import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { AUTH_TOKEN_KIND_AUTHORITIES } from '@happier-dev/protocol/auth/authToken';
import fastify from 'fastify';
import { expect, it, onTestFinished, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { createHostApprovalOriginCurrentness } from '@/session/actions/approvals/hostOriginCurrentness';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createExternalMcpServer } from './createExternalMcpServer';

it('delivers a deferred Stdio permission answer for the original requester on a Machine with a different installed Account', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-stdio-permission-'));
  const home = fastify();
  onTestFinished(async () => {
    await home.close();
    resetActiveAccountSettingsSnapshotForTests();
    vi.unstubAllEnvs();
    reloadConfiguration();
    await rm(root, { recursive: true, force: true });
  });
  const requesterId = 'stdio-permission-requester';
  const installedAccountId = 'stdio-machine-custodian';
  const serverIdentityId = 'srv_stdio_permission';
  const machineId = 'stdio-permission-machine';
  const input = { sessionId: 'target-session', requestId: 'native-permission', turnId: 'native-turn', decision: 'deny' };
  const credentials = (accountId: string) => {
    const claims = { sub: accountId, provenance: { v: 1, kind: 'terminal', authority: AUTH_TOKEN_KIND_AUTHORITIES.terminal } };
    return { token: `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
  };
  const requester = credentials(requesterId);
  const installed = credentials(installedAccountId);
  const outsider = credentials('separate-outsider');
  const features = registerAccountHomeHttp(home, { accountId: requesterId, serverId: serverIdentityId });
  const snapshot = { status: 'ready', provenance: 'authenticated', features } as const;
  home.get('/v1/features', async () => features);
  home.get('/v1/features/authenticated', async () => features);
  // These routes model the Home boundary for an admitted requester on a
  // shared Machine and the requester's private Session and Approval Artifact.
  home.addHook('preHandler', async (request, reply) => {
    if ((request.url.startsWith('/v1/artifacts') || request.url.startsWith('/v2/sessions/')
      || request.url.startsWith('/v1/machines') || request.url.startsWith('/v1/account/profile'))
      && request.headers.authorization !== `Bearer ${requester.token}`) {
      return reply.code(404).send({ error: 'not_found' });
    }
  });
  const machine = {
    id: machineId, kind: 'persistent', active: true, installationId: 'stdio-test-installation',
    installationPublicKey: Buffer.alloc(32, 19).toString('base64'), revokedAt: null, replacedByMachineId: null,
    access: { custodian: { accountId: installedAccountId, displayName: 'Installation custodian' },
      role: 'use', resourceMode: 'plain', accessState: 'ready' },
  };
  home.get('/v1/machines', async () => [machine]);
  home.get(`/v1/machines/${machineId}`, async () => ({ machine }));
  registerPlainArtifactRoutes(home, requesterId);
  home.get(`/v2/sessions/${input.sessionId}`, async () => ({ session: createSessionRecordFixture({
    id: input.sessionId, encryptionMode: 'plain', share: null, active: true,
    metadata: JSON.stringify({ machineId, path: '/owned/stdio-session' }),
  }) }));
  const endpoint = await home.listen({ port: 0, host: '127.0.0.1' });
  vi.stubEnv('HAPPIER_HOME_DIR', root);
  vi.stubEnv('HAPPIER_SERVER_URL', endpoint);
  vi.stubEnv('HAPPIER_WEBAPP_URL', endpoint);
  vi.stubEnv('HAPPIER_TOKEN', undefined);
  vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', undefined);
  reloadConfiguration();
  const serverId = configuration.activeServerId;
  await writeStoredCredentialsForServerId(serverId, installed);
  await bootstrapAccountSettingsContext({ credentials: requester, mode: 'blocking',
    refresh: 'force', honorAccountSettingsModeEnv: false });
  const { mcp } = createExternalMcpServer({ credentials: requester, machineId, defaultSessionId: input.sessionId,
    daemonControlTarget: { pid: process.pid, httpPort: 1, controlToken: 'unused-fixture-control', machineId, accountId: installedAccountId },
    serverFeaturesSnapshot: snapshot });
  const client = new Client({ name: 'stdio-permission-test', version: '1' });
  onTestFinished(async () => {
    await client.close();
    await mcp.close();
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  const proposed = await client.callTool({ name: 'action_execute', arguments: { actionId: 'session.permission.respond', input } });
  const proposal = CallToolResultSchema.parse(proposed);
  const payload = proposal.content.find(item => item.type === 'text');
  if (!payload || payload.type !== 'text') throw new Error('Expected the Stdio approval receipt');
  const receipt = JSON.parse(payload.text);
  expect(proposal.isError ?? false, `Stdio proposal: ${receipt.errorCode ?? receipt.kind ?? 'missing result kind'}`).toBe(false);
  expect(receipt).toMatchObject({ kind: 'approval_request_created', artifactId: expect.any(String) });
  const artifactId = String(receipt.artifactId);
  // The native Session RPC is the effect boundary. Everything through
  // dispatch, Artifact settlement, and origin currentness uses product code.
  const nativeReply = vi.fn<NonNullable<ActionExecutorDeps['sessionPermissionRespond']>>(async ({ context }) => (
    context?.runtimeAccountId === requesterId && context.authority === 'present_user'
      ? { ok: true } : { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'RPC_FORBIDDEN' }
  ));
  const resolveServerFeaturesSnapshot = async () => snapshot;
  const decideAs = (actor: ReturnType<typeof credentials>) => {
    // The host and daemon read the same active Home and Machine. The native
    // RPC still expects the original requester and the person's exact answer.
    const checkDaemonOrigin = createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
      credentials: actor, machineId, serverId, serverApiUrl: endpoint, resolveServerFeaturesSnapshot,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId }),
    });
    expect(checkDaemonOrigin).toBeDefined();
    return createCliActionExecutorHarness({
      credentials: actor, token: actor.token, sessionId: '', mode: 'plain', ctx: null,
      serverId, serverIdentityId, serverHttpBaseUrl: endpoint, runtimeActionMachineId: machineId,
      resolveServerFeaturesSnapshot,
    }, {
      isApprovalExecutionOriginCurrent: createHostApprovalOriginCurrentness({ credentials: actor, serverId,
        serverApiUrl: endpoint, resolveServerFeaturesSnapshot, checkDaemonOrigin }),
      sessionPermissionRespond: nativeReply,
    }).executor;
  };
  const decider = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
  const requesterExecutor = decideAs(requester);
  const proposalRead = await requesterExecutor.execute('approval.request.get', { artifactId }, decider);
  expect(proposalRead).toMatchObject({ ok: true, result: { request: { status: 'open', actionArgs: input, executionOriginV1: {
    surface: 'mcp', authority: 'account_automation', accountId: requesterId, target: { kind: 'machine', machineId },
  } } } });
  const decision = { artifactId, decision: 'approve' };
  expect(await decideAs(outsider).execute('approval.request.decide', decision, decider))
    .toMatchObject({ ok: false, errorCode: 'approval_not_found' });
  expect(nativeReply).not.toHaveBeenCalled();
  const decided = await requesterExecutor.execute('approval.request.decide', decision, decider);
  expect(decided).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
  expect(nativeReply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    ...input, context: expect.objectContaining({ runtimeAccountId: requesterId, authority: 'present_user' }),
  }));
});
