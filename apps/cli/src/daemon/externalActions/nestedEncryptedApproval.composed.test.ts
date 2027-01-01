import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import nacl from 'tweetnacl';
import axios from 'axios';
import { expect, it, vi } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { projectApprovalRequestForPublicRead } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { createCommittedContributedActionInvoker, listRuntimeContributedActionDefinitions } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { prepareAccountSettingsV2Content } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createRequesterHopAccount } from '@/testkit/auth/requesterHop';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';

import { createDaemonApprovalExecutionAuthorizationPreparer } from './approvalExecutionAuthorization';
import { createDaemonApprovalExecutionOriginCurrentness } from './daemonExternalActionTargetResolver';
import { executeExternalAction } from './executeExternalAction';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';
import { createInstalledAccountActionCustody, projectInstalledAccountEncryption } from './installedAccountEncryption';

const currentAccount = { accountId: 'owner', serverId: 'home', serverIdentityId: 'srv_home' } as const;
const { accountId, serverId, serverIdentityId } = currentAccount;
const machineId = 'machine';
const sessionAddress = { serverId, sessionId: 'receiving-session' };
const target = { kind: 'machine', machineId } as const;
const action = { pluginId: 'acme.design', localId: 'build' };
const handoffText = 'Design handoff from the plugin';
const serverBaseUrl = 'https://home.test';
const settings = ActionsSettingsV1Schema.parse({
  v: 1, actions: { 'session.input.handoff': { approvalRequiredSurfaces: ['plugin'] } },
});

async function withHandoff(test: (flow: Awaited<ReturnType<typeof createHandoff>>) => Promise<void>) {
  await withConfiguredDaemonTestHome({ prefix: 'nested-encrypted-ask-', machineId }, async () => {
    const currentness = await createRequesterCurrentnessSocketHarness();
    try {
      const flow = await createHandoff();
      try { await test(flow); } finally { await flow.dispose(); }
    } finally {
      await currentness.close();
      vi.restoreAllMocks();
    }
  });
}

async function createHandoff() {
  const installation = await readOrCreateInstallationIdentity();
  const credentials = createRequesterHopAccount({ accountId,
    encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) } }).credentials;
  const encryption = projectInstalledAccountEncryption(credentials);
  if (!encryption) throw new Error('Expected installed Account material');
  const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
    if (path === '/v1/account/encryption/currentness') return readCurrentness();
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
    if (path === '/v2/account/settings') return { status: 200, data: {
      version: 1, content: prepareAccountSettingsV2Content({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        credentials, raw: { actionsSettingsV1: settings }, envelopeKind: 'encrypted',
      }),
    } };
    throw new Error(`Unexpected Home read ${path}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async url => {
    if (String(url).endsWith('/execution-authorization/verify')) return { status: 200, data: { ok: true } };
    throw new Error(`Unexpected Home write ${url}`);
  });
  const receivingCustody = createInstalledAccountActionCustody(credentials, accountId);
  const resolveEncryption = async () => ({ ...encryption, serverIdentityId });
  const resolveCurrentMachineExecutionOriginContext = async () => ({ machineId, serverIdentityId });
  const resolveTarget = async () => target;
  const messages: string[] = [];
  let stored: string | undefined;
  const read = () => ApprovalRequestV2Schema.parse(JSON.parse(stored ?? 'null'));
  const save = (request: unknown) => { stored = JSON.stringify(ApprovalRequestV2Schema.parse(request)); };
  const approvals: Pick<ActionExecutorDeps, 'approvalsCreate' | 'approvalsGet' | 'approvalsUpdate'> = {
    approvalsCreate: async ({ request }) => { save(request); return { artifactId: 'nested-ask' }; },
    approvalsGet: async () => stored ? read() : null,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      const transition = decideApprovalRequestTransition(read(), request, { expectedStatus });
      if (!transition.ok) return { ...transition, writeCommitted: false };
      save(request);
      return { ok: true };
    },
  };
  const services = createProductionPluginInvocationServiceOwners({
    invokeContributedAction: async () => { throw new Error('Unexpected nested plugin dispatch'); },
    actionExecutor: { execute: (...args) => computer.execute(...args),
      readApprovalScope: (...args) => computer.readApprovalScope(...args) },
  });
  const runtime = createExternalActionRuntime('global', action.pluginId, undefined,
    undefined, undefined, undefined, services, 'safe', undefined, {
      localId: action.localId, surfaces: ['ui'], placementBindings: [],
      run: async (_input, context) => context.services.actions.execute('session.input.handoff', {
        v: 1, sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [sessionAddress] } },
        delivery: 'send', input: { text: handoffText }, idempotencyKey: 'design-handoff-1',
      }),
    });
  const acquireRuntimeRegistryLease = async (): Promise<PluginRuntimeRegistryLease> => ({
    registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {},
  });
  const prepareRequesterAccountContext: NonNullable<Parameters<typeof executeExternalAction>[0]['prepareRequesterAccountContext']> =
    ({ authorization, signal, approvedAskReplay }) => prepareInstalledRequesterAccountActionContext({
      authorization, signal, approvedAskReplay, purpose: { kind: 'external_action' },
      machineId, serverId, serverHttpBaseUrl: serverBaseUrl, ownCredentials: credentials,
      resolveCurrentMachineExecutionOriginContext, resolveAuthenticatedOwnAccountId: async () => accountId,
      createExecutor: () => computer,
    });
  const computer = createActionExecutor({
    ...createUnavailableActionTransportDeps(), ...approvals,
    actionAutomations: createEmptyActionAutomationPort(accountId),
    readActionsSettings: () => settings,
    resolveSessionReference: async () => ({ kind: 'unique', address: sessionAddress }),
    sessionSendMessage: async ({ message, localId }) => {
      messages.push(message);
      return { status: 'accepted', localId: localId ?? 'handoff-message' };
    },
    invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease }),
    listContributedActionDefinitions: selection => listRuntimeContributedActionDefinitions(runtime, selection),
    prepareApprovalExecutionAuthorization: createDaemonApprovalExecutionAuthorizationPreparer({
      machineId, serverId, serverBaseUrl, installedAccountId: accountId, receivingCustody,
      resolveCurrentMachineExecutionOriginContext, prepareRequesterAccountContext, resolveEncryption,
      daemonWorkSignal: new AbortController().signal,
    }),
    isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({
      accountId, machineId, serverId, resolveCurrentMachineExecutionOriginContext, resolveTarget,
      externalActionMachinePublicKey: readInstallationMlDsa65PublicKey(installation),
      verifyExternalExecutionAuthorization: async () => true, // Home network boundary
      isAccountCurrent: async () => true, listAccountApiTokens: async () => ({ tokens: [] }),
      isPluginInstalled: pluginId => pluginId === action.pluginId,
    }),
  });
  const replay = async ({ artifactId, decision, context, onReplayDispatched }: Parameters<NonNullable<ActionExecutorDeps['approvalRequestApprovedReplay']>>[0]) => {
    onReplayDispatched?.();
    if (decision) return computer.execute('approval.request.decide', { artifactId, decision }, context);
    return computer.replayApprovedApprovalRequest({ artifactId, currentAccount: { ...currentAccount, actionsSettings: settings },
      callerAuthority: 'present_user' });
  };
  const app = createActionExecutor({
    ...approvals,
    approvalRequestApprovedReplay: replay,
  });
  const decide = (surface: 'ui' | 'cli' = 'ui') => app.execute('approval.request.decide', { artifactId: 'nested-ask', decision: 'approve' },
    { surface, authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: accountId, serverId, serverIdentityId });

  async function ask(requestId = 'design-build') {
    const authentication = { kind: 'account', tokenEpoch: 1 } as const;
    const frame = { accountId, serverIdentityId, actionId: 'action.invoke', requestId, target, authentication } as const;
    const envelope = sealExternalActionRequestV2({ binding: frame, material: encryption!.material,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes,
      input: { action, input: { frame: 'picture'.repeat(4096) } },
    });
    const result = await executeExternalAction({
      actionId: frame.actionId, envelope, receivingCustody, resolveEncryption, resolveTarget,
      // Supply the installed Account's Settings at the same host boundary as the CLI executor.
      executor: { execute: (id, value, context) => computer.execute(id, value, { ...context, actionsSettings: settings }) },
      surface: 'ui', currentMachineId: machineId, currentAccountId: accountId,
      currentInstallationId: installation.installationId, currentServerId: serverId,
      externalActionMachineRequestPrivateKey: decodeBase64(installation.privateKey, 'base64url'),
      verifyExecutionAuthorization: async () => true, // Home network boundary
      principal: { accountId, authentication, authority: 'present_user' },
      executionAuthorization: { v: 1, token: `home-${requestId}`, binding: {
        ...frame, contributedActionId: formatQualifiedPluginActionId(action),
        machineId, installationId: installation.installationId, custodianAccountId: accountId, accountEncryptionMode: 'e2ee',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        ...(envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
      } },
    });
    const execution = result.kind === 'response'
      ? openExternalActionResponseV2({ envelope: result.response, request: envelope, binding: frame, material: encryption!.material })
      : result;
    expect(execution, JSON.stringify(execution)).toMatchObject({ ok: true });
    expect(stored, JSON.stringify({ execution, messages })).toBeDefined();
    expect(read()).toMatchObject({ status: 'open', actionId: 'session.input.handoff',
      executionOriginV1: { caller: { kind: 'plugin' } } });
    return envelope;
  }
  return { ask, read, save, decide, messages, dispose: async () => { await runtime.dispose(); await services.dispose(); } };
}

it('opens an encrypted plugin handoff from its stored Ask and sends it once', async () => {
  await withHandoff(async flow => {
    const envelope = await flow.ask();
    const proof = flow.read().executionOriginV1.proposalKeyEvidence;
    expect(projectApprovalRequestForPublicRead(flow.read())).not.toHaveProperty('executionOriginV1.proposalKeyEvidence');
    expect(flow.messages).toEqual([]);
    const result = await flow.decide();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(proof?.payload.c.length).toBeLessThan(envelope.payload.c.length);
    expect(flow.read()).toMatchObject({ status: 'executed', execution: { ok: true } });
    expect(flow.read().executionOriginV1.proposalKeyEvidence).toBeUndefined();
    await flow.decide();
    expect(flow.messages).toEqual([handoffText]);
  });
});

it('preserves the daemon refusal when the CLI approves an Ask without root evidence', async () => {
  await withHandoff(async flow => {
    await flow.ask();
    const ask = flow.read();
    const { proposalKeyEvidence: _evidence, ...origin } = ask.executionOriginV1;
    flow.save({ ...ask, executionOriginV1: origin });
    expect(await flow.decide('cli')).toMatchObject({
      ok: false, errorCode: 'account_key_proof_required', effectAttempted: false,
      failureCause: { phase: 'requester.own_machine_keys' },
    });
    expect(flow.read()).toMatchObject({ status: 'open' });
    expect(flow.messages).toEqual([]);
  });
});

it.each(['input', 'action', 'root'] as const)('refuses a change to the stored %s', async field => {
  await withHandoff(async flow => {
    await flow.ask();
    const ask = flow.read();
    if (field === 'input') {
      flow.save({ ...ask, actionArgs: { ...(ask.actionArgs as Record<string, unknown>), input: { text: 'Different handoff' } } });
    } else if (field === 'action') {
      const actionId = 'session.message.send';
      flow.save({ ...ask, actionId, actionArgs: { sessionId: sessionAddress.sessionId, message: handoffText },
        executionOriginV1: { ...ask.executionOriginV1, actionId } });
    } else {
      await flow.ask('another-design-build');
      const proof = flow.read().executionOriginV1.proposalKeyEvidence;
      expect(proof).toBeDefined();
      flow.save({ ...ask, executionOriginV1: { ...ask.executionOriginV1, proposalKeyEvidence: proof } });
    }
    const result = await flow.decide();
    const reason = field === 'root' ? 'proposal_key_evidence_unavailable' : 'credential_changed';
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'approval_stale', details: { reason } });
    expect(flow.messages).toEqual([]);
  });
});
