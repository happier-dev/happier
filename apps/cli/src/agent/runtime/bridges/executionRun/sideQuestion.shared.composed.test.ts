import tweetnacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));
vi.mock('node:fs', async (importOriginal) => (
  createBundledPluginPublicationFsFixture(await importOriginal<typeof import('node:fs')>())
));

// The daemon's control route is another process; it answers with a prepared home.
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: async (input: { activationId?: string; connectedServices?: unknown }) => ({
    ok: true, result: { activationId: input.activationId ?? 'activation', env: {}, connectedServicesBindings: input.connectedServices } }),
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema, type SessionMessageV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { AgentExecutionRunConversationEventV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { createCapabilitiesService } from '@/capabilities/service';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { acquireExecutionRunRuntimeSnapshot } from '@/rpc/handlers/executionRuns/acquireExecutionRunRuntimeSnapshot';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';

const askerId = 'guest-account';
const otherId = 'somebody-else';
const askerToken = `header.${Buffer.from(JSON.stringify({ sub: askerId })).toString('base64url')}.signature`;

const capabilities = createCapabilitiesService({ capabilities: [executionRunsCapability],
  checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
  buildContext: async () => { throw new Error('A side question reads only passive Run capabilities'); } });

/** A shared Session's row carries `share` and no owner metadata; the asker reads it with their own sign-in. */
it.each([
  { computer: 'their own computer', custodian: 'asker', summarize: false },
  { computer: 'their own computer, encrypted', custodian: 'asker', summarize: false, encrypted: true },
  { computer: 'their own computer, encrypted Account and plain Session', custodian: 'asker', summarize: false, encryptedAsker: true },
  { computer: 'their own computer, through a Team', custodian: 'asker', summarize: false, encrypted: true, throughTeam: true },
  { computer: 'a computer they may use', custodian: 'other', summarize: false },
  { computer: 'a computer they may use', custodian: 'other', summarize: true },
] satisfies ReadonlyArray<{ computer: string; custodian: 'asker' | 'other'; summarize: boolean; encrypted?: true; encryptedAsker?: true; throughTeam?: true }>)('answers a question about another person’s Session on $computer, outside that Session (summary $summarize)', async ({ custodian, summarize, encrypted, encryptedAsker, throughTeam }) => {
  // The Session's key is sealed to the asker's Account; only a computer that holds their keys opens it.
  const accountKey = new Uint8Array(32).fill(8);
  const sessionKey = new Uint8Array(32).fill(3);
  const seal = (value: unknown) => encodeBase64(encryptWithDataKey(value, sessionKey), 'base64');
  const askerUsesE2ee = encrypted || encryptedAsker;
  const askerCredentials = { token: askerToken, encryption: askerUsesE2ee
    ? { type: 'dataKey' as const, publicKey: tweetnacl.box.keyPair.fromSecretKey(accountKey).publicKey, machineKey: accountKey } : null };
  const accountEncryptionMode = askerUsesE2ee ? 'e2ee' as const : 'plain' as const;
  const reads: Array<{ path: string; authorization: string | undefined }> = [];
  const observations: unknown[] = [];
  const rows: SessionMessageV1[] = [2, 1].map(seq => {
    const message = { role: 'user', content: { type: 'text', text: `Shared row ${seq}` } };
    return { id: `source-${seq}`, seq, createdAt: seq, sidechainId: null,
      content: encrypted ? { t: 'encrypted', c: seal(message) } : { t: 'plain', v: message } };
  });
  await withAdmittedSessionRun({ directOwner: true, machineRunOwner: true,
    machineRunAgentIsolation: requester => ({
      requesterIdentity: { kind: 'isolated', requester, separationRequired: custodian === 'other' },
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) }),
    ...(summarize ? { accountSettings: { sessionReplaySummaryRunnerV1: {
      v: 1, modelSelection: { agentTargetKey: 'agent:test.c42.attribution/agent', providerConnectionId: null, modelId: 'summary-model' },
      permissionMode: 'read_only',
    } } } : {}),
    replayTranscript: { guestToken: askerToken, rows, observeRead: (path, authorization) => reads.push({ path, authorization }),
      ...(throughTeam ? { throughTeam } : {}),
      ...(askerUsesE2ee ? { guestEncrypted: { settings: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'account_settings', material: { type: 'dataKey', machineKey: accountKey }, payload: {}, randomBytes: tweetnacl.randomBytes }),
        ...(encrypted ? { row: { metadata: seal({ path: '/their/repo', host: 'their.test' }),
          dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: sessionKey,
            recipientPublicKey: askerCredentials.encryption!.publicKey, randomBytes: tweetnacl.randomBytes }), 'base64') } } : {}),
      } } : {}) },
    observeTranscriptObservation: payload => observations.push(payload),
    run: async fixture => {
      const installed = fixture.requesterWorkAttributionV1;
      const { sessionId } = fixture.session;
      const custodianAccountId = custodian === 'asker' ? askerId : installed.accountId;
      const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
        fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity)!;
      const prompts: string[] = [];
      const answers = summarize ? ['A short summary.', 'It fixes the login.'] : ['It fixes the login.'];
      fixture.nativeDetachedOpen.mockImplementation(async () => {
        let emit: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
        return {
          watch(listener) { emit = listener; return { dispose() {} }; },
          async send(input) {
            const { turnId } = input.delivery;
            prompts.push(JSON.stringify(input));
            emit?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
            emit?.({ kind: 'turn-start', turnId, startedBy: 'host' });
            emit?.({ kind: 'message-delta', turnId, channel: 'assistant', text: answers[prompts.length - 1] ?? '' });
            emit?.({ kind: 'turn-complete', turnId });
            return { status: 'admitted' as const };
          },
          async dispose() {},
        };
      });
      const bridge = new ExecutionRunHostBridge({ parentProvider: agentId, cwd: fixture.directory, machineId: installed.machineId,
        sendAcp: async () => {}, runtimeAccountId: custodianAccountId,
        resolveExecutionRunProfileCatalog: () => acquireExecutionRunRuntimeSnapshot({ sessionId: null, machineId: installed.machineId }) });
      const sign = (actionId: 'execution.run.start' | 'execution.run.stop') =>
        ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-question', binding: {
        accountId: askerId, custodianAccountId, admittedMachineRole: custodian === 'asker' ? 'manage' : 'use',
        authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode, serverIdentityId: 'fixture-home',
        machineId: installed.machineId, installationId: installed.installationId, actionId,
        requestId: 'shared-question', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: installed.machineId }
      } });
      const custodies: Array<{ dispose(): unknown }> = [];
      const admit = async (authorization: ReturnType<typeof sign>) => {
        const admitted = await admitRequesterAccountActionContext({ authorization, credentials: askerCredentials,
          serverId: installed.serverId, serverIdentityId: 'fixture-home', serverHttpBaseUrl: fixture.serverHttpBaseUrl,
          isCurrent: async () => true });
        if (!admitted) throw new Error('The requester was not admitted');
        custodies.push(admitted);
        return admitted.authorization;
      };
      const actions = createExecutionRunRpcActionExecutor({ manager: bridge, isExecutionRunsEnabled: () => true, policy: resolveExecutionRunPolicy(),
        context: { cwd: fixture.directory, sessionId: null, machineId: installed.machineId, serverId: installed.serverId,
          serverUrl: fixture.serverHttpBaseUrl, runtimeAccountId: custodianAccountId, readPromptCredentials: () => fixture.credentials,
          // As the Machine host does: the launch keeps the signed asker.
          resolveProjectLaunchContext: async context => context.signal && (context.callerInputAuthorization
            || readRequesterAccountActionContext(context.externalActionExecutionAuthorization)) ? {
            ingress: { ...context, signal: context.signal, localActionContext: { ...context } }, isCurrent: () => !context.signal!.aborted,
            resolveRuntime: async () => { throw new Error('A side question prepares no Project'); } } : null } });
      // The App's signed request, as the daemon carries it: its own executor, then the Machine's Run handlers.
      const rpc = new RpcHandlerManager({ scopePrefix: installed.machineId, localMachineId: installed.machineId, encryptionMode: 'plain' });
      registerExecutionRunActionRpcHandlers(rpc, { defaultSessionId: null, machineId: installed.machineId, serverId: installed.serverId,
        runtimeAccountId: custodianAccountId, executor: actions });
      const machineKey = tweetnacl.sign.keyPair().secretKey;
      const daemon = createCliActionExecutor({ sessionId: 'cli-global', mode: 'plain', ctx: null, token: askerToken,
        credentials: askerCredentials, serverId: installed.serverId, serverIdentityId: 'fixture-home',
        serverHttpBaseUrl: fixture.serverHttpBaseUrl, externalActionMachineInstallationId: installed.installationId,
        externalActionMachineRequestPrivateKey: machineKey,
        machineActionDirectTargetTransport: { machineId: installed.machineId, invoke: (method, input, options) =>
          method === RPC_METHODS.CAPABILITIES_DESCRIBE ? capabilities.describe() : rpc.invokeLocal(method, input, options) } });
      const request = async (actionId: 'execution.run.start' | 'execution.run.stop', input: unknown) => {
        const admitted = await admit(sign(actionId));
        const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: admitted, serverId: installed.serverId,
          serverIdentityId: 'fixture-home', serverHttpBaseUrl: fixture.serverHttpBaseUrl, target: admitted.binding.target,
          installationId: installed.installationId, privateKey: machineKey, rootAdmitted: true, resolvedTargetAdmitted: true, isCurrent: async () => true });
        if (!authorization) throw new Error('The signed request was not admitted');
        return daemon.execute(actionId, input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
          externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target, externalActionContinuation: true,
          defaultSessionMachineId: installed.machineId, executionRunTargetMachineId: installed.machineId, serverId: installed.serverId, serverIdentityId: 'fixture-home',
          runtimeAccountId: authorization.binding.accountId, actionRequestId: authorization.binding.requestId,
          signal: new AbortController().signal });
      };
      const asPerson = (accountId: string) => ({ ...buildActionExecutorContextForRpc({ actionId: 'execution.run.get', serverId: installed.serverId,
        callerAuthority: 'present_user', localActionContext: { surface: 'rpc' } }),
        machineAdmission: { actorAccountId: accountId, custodianAccountId, machineId: installed.machineId,
          installationId: installed.installationId, role: 'use' as const, encryptionMode: 'plain' as const } });
      const question = {
        sessionId: null, intent: 'side_question', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
        instructions: 'What is this about?', permissionMode: 'no_tools', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming',
        replay: { kind: 'side_question.v1', sessionId, strategy: summarize ? 'summary_plus_recent' : 'recent_messages', maxSeedChars: 4000, transcriptAccess: true },
      };
      try {
        // Only the person names a Session here: whatever works for them has its own limits on what it may read.
        const agent = { kind: 'session' as const, sessionId: 'asker-agent-session', starterDepth: 0, turnDepth: 0 };
        const startFacts = { baseline: { machineId: installed.machineId, directory: fixture.directory }, roles: {},
          ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' as const };
        for (const context of [
          { surface: 'agent', authority: 'account_automation', actionCaller: agent, callerPermissionMode: 'default',
            agentStartContext: { caller: agent, ...startFacts } },
          { surface: 'agent', authority: 'account_automation', callerPermissionMode: 'read-only', actionCaller: { kind: 'workflowRun', runId: 'asker-workflow-run',
            authorization: { admittedPermissionCeiling: 'read-only', principal: { kind: 'host' } } }, agentStartContext: { caller: agent, ...startFacts } },
          { surface: 'api', authority: 'account_automation' },
        ] as const) {
          const asked = await admit(sign('execution.run.start'));
          // The daemon has already decided its caller's approvals when the Machine's Run handlers see this.
          const refused = await actions.execute('execution.run.start', question, { ...context, bypassApprovals: true, callerInputAuthorization: asked,
            externalActionExecutionAuthorization: asked, externalActionContinuation: true, serverId: installed.serverId,
            signal: new AbortController().signal });
          expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
        }
        expect(reads).toEqual([]);
        expect(prompts).toEqual([]);

        const result = await request('execution.run.start', question);
        if (!result.ok) throw new Error(JSON.stringify(result));
        const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
        await bridge.waitForTerminal(runId);
        expect(bridge.getPublic(runId), JSON.stringify(bridge.getPublic(runId)?.error)).toMatchObject({ status: 'succeeded' });
        expect(bridge.get(runId)?.sessionId).toBeNull();

        expect(prompts).toHaveLength(answers.length);
        expect(prompts.at(-1)).toContain('What is this about?');
        expect(prompts.at(-1)).toContain('Shared row 2');
        if (summarize) expect(prompts.at(-1)).toContain('A short summary.');
        // The Agent isn't told to read a Session it can't reach from here.
        expect(prompts.at(-1)).not.toContain('session_transcript_get');
        expect(reads.length).toBeGreaterThan(0);
        expect(reads.filter(read => read.authorization !== `Bearer ${askerToken}`)).toEqual([]);

        // Nothing reaches the Session it asks about, and only the asker reads the answer.
        expect(observations).toEqual([]);
        expect(await fixture.bridge?.listPublic?.() ?? []).toEqual([]);
        const own = await actions.execute('execution.run.get', { sessionId: null, runId }, asPerson(askerId));
        if (!own.ok) throw new Error(JSON.stringify(own));
        expect(ExecutionRunGetResponseSchema.parse(own.result).latestToolResult).toBe('It fixes the login.');
        expect(await actions.execute('execution.run.get', { sessionId: null, runId }, asPerson(otherId)))
          .toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
        // The computer's owner doesn't find it among its Runs either.
        const listed = async (accountId: string) => JSON.stringify(await actions.execute('execution.run.list', { sessionId: null }, asPerson(accountId)));
        expect(await listed(askerId)).toContain(runId);
        expect(await listed(custodian === 'other' ? custodianAccountId : otherId)).not.toContain(runId);
        // The signed Stop reaches the Run for the asker, and for nobody else.
        const stop = { sessionId: null, runId, sideQuestion: true };
        expect(await actions.execute('execution.run.stop', stop, asPerson(otherId))).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
        const stopped = await request('execution.run.stop', stop);
        expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, result: { outcome: 'already_finished' } });
      } finally {
        await bridge.dispose();
        for (const custody of custodies) await custody.dispose();
      }
    } });
}, 75_000);
