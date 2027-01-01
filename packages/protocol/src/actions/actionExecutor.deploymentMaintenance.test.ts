import { installationKeyPairFixture } from '../machines/identity/installationRecipientV1.testkit.js';
import { signExternalActionApprovalInputV1 } from './externalActionMachineSignature.js';
import { expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from './actionExecutor.js';
import { deriveActionChildRequestIdV1 } from '../workflows/workflowInvocationIdentityV1.js';
import type { ActionExecuteResult } from './actionExecutionResult.js';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import type { ActionId } from './actionIds.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { computeExternalActionRequestEnvelopeDigestV1 } from './externalActionExecutionAuthorization.js';
import { ExternalActionExecutionAuthorizationV1Schema } from './externalActionApi.js';
import { createDeploymentApprovalScopeResolverV1 } from '../deployments/deploymentApprovalScopeV1.js';
import { projectDeploymentNativeAdmissionV1 } from '../deployments/deploymentCandidatePublicationV1.js';
import { createEmptyActionAutomationPortV1 } from './executor/actionAutomationAdmission.testkit.js';

it('settles two native Domains independently and never retries a CAS refusal', async () => {
  const owner = 'requester';
  const environmentId = 'production';
  const serverId = 'home';
  const content = { contentArtifactId: 'environment-body', contentHeaderVersion: 1, contentBodyVersion: 1 };
  const environment = { v: 1 as const, id: environmentId, serverId, projectSourceId: 'app', revision: 7,
    owner: { kind: 'account' as const, accountId: owner }, protection: 'nonProduction' as const, purpose: 'standard' as const,
    deployerMode: 'managers' as const, dataEditorMode: 'off' as const, dataAgentAccess: 'read' as const,
    controllerMachineId: 'machine', runtimeTargetLinkId: 'target', ...content,
    createdByAccountId: owner, createdAtMs: 1, updatedAtMs: 1,
    capabilities: { editData: false, role: 'manager' as const, read: true, deploy: true, manage: true, manageBindings: true,
      manageTargets: true, delete: true } };
  const link = { v: 1 as const, id: 'target', environmentId, revision: 4, role: 'runtime' as const, state: 'deployed' as const,
    source: { kind: 'host' as const, id: 'own-server' }, targetKind: 'ownServer', machines: ['machine'],
    members: [{ machineId: 'machine', installationId: 'installation', state: 'active' as const }], ...content,
    createdByAccountId: owner, createdAtMs: 1, updatedAtMs: 1 };
  const domains = ['a', 'b', 'provider', 'removing'].map(id => ({ v: 1 as const, id, environmentId,
    targetLinkId: link.id, revision: 2, state: id === 'removing' ? 'removing' as const : 'active' as const,
    ...content, contentArtifactId: id + '-body',
    ...(id === 'provider' ? { provider: true as const } : {}), createdByAccountId: owner, createdAtMs: 1, updatedAtMs: 1 }));
  const writes: unknown[] = [];
  const childRequestIds: (string | undefined)[] = [];
  const storage: NonNullable<ActionExecutorDeps['deploymentAction']> = async actionId => {
    if (actionId === 'deployments.environments.get') return { ok: true, environment, targetLinks: [link] };
    if (actionId === 'deployments.domains.list') return { ok: true, environmentId, revision: 7, domains, nextCursor: null };
    throw new Error('Unexpected Home request: ' + actionId);
  };
  const executor = createActionExecutor({ deploymentAction: storage,
    resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(storage) });
  const result = await executor.execute('deployments.environments.maintenance.set', { serverId, environmentId, enabled: false }, {
    serverId, runtimeAccountId: owner, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    actionRequestId: 'turn-on-page', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
    async executeOrdinaryChildAction(actionId, input, options): Promise<ActionExecuteResult> {
      expect(actionId).toBe('deployments.domains.add');
      writes.push(input);
      childRequestIds.push(options?.actionRequestId);
      return writes.length === 1 ? { ok: true, result: { ok: true, environmentId, revision: 8, domain: domains[0]! } }
        : { ok: false, errorCode: 'deployment_conflict', error: 'Conflict' };
    },
  });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { ok: true, outcomes: [
    { domainId: 'a', ok: true }, { domainId: 'b', ok: false, errorCode: 'deployment_conflict' },
  ] } });
  const requestKeys = [0, 1].map(position => deriveActionChildRequestIdV1({ parentRequestId: 'turn-on-page',
    parentActionId: 'deployments.environments.maintenance.set', childActionId: 'deployments.domains.add', position }));
  expect(childRequestIds).toEqual(requestKeys);
  expect(writes).toEqual([
    expect.objectContaining({ domainId: 'a', requestKey: requestKeys[0], expectedRevision: 7, expectedDomainRevision: 2,
      expectedTargetLinkRevision: 4, contentArtifactId: 'a-body', maintenancePage: false }),
    expect.objectContaining({ domainId: 'b', requestKey: requestKeys[1], expectedRevision: 8, expectedDomainRevision: 2,
      expectedTargetLinkRevision: 4, contentArtifactId: 'b-body', maintenancePage: false }),
  ]);
});

it('refuses maintenance without a parent request id before reading the Environment', async () => {
  const executor = createActionExecutor({
    deploymentAction: async () => { throw new Error('Unexpected Home read without a request id'); },
    resolveEnvironmentApprovalScope: async () => ({ scope: 'environment',
      subjects: [{ kind: 'environment', serverId: 'home', environmentId: 'production' }] }),
  });
  expect(await executor.execute('deployments.environments.maintenance.set',
    { serverId: 'home', environmentId: 'production', enabled: false },
    { serverId: 'home', runtimeAccountId: 'requester', surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' } })).toMatchObject({ ok: false, errorCode: 'invalid_action_input' });
});

const parentActionId = 'deployments.environments.maintenance.set' as const;
const childActionId = 'deployments.domains.add' as const;

/** One Environment with two own-server Domains and the Home's compare-and-swap; only Home, Artifacts and the approval store are replaced. */
function createAskedMaintenance() {
  const [owner, serverId, environmentId] = ['owner', 'stable-home', 'production'];
  const content = { contentArtifactId: 'environment-body', contentHeaderVersion: 1, contentBodyVersion: 1 };
  const row = { createdByAccountId: owner, createdAtMs: 1, updatedAtMs: 1 };
  const home = { revision: 7, refuse: null as string | null };
  const link = { v: 1 as const, id: 'target', environmentId, revision: 4, role: 'runtime' as const, state: 'deployed' as const,
    source: { kind: 'host' as const, id: 'own-server' }, targetKind: 'ownServer', machines: ['controller'],
    members: [{ machineId: 'controller', installationId: 'installation', state: 'active' as const }], ...content, ...row };
  const domains = ['shop', 'blog'].map(id => ({ v: 1 as const, id, environmentId, targetLinkId: link.id, revision: 2,
    state: 'active' as const, ...content, contentArtifactId: `${id}-body`, ...row }));
  const writes: { input: Record<string, unknown>; context: ActionExecutorContext }[] = [];
  const confirms: unknown[] = [];
  const approvals: ApprovalRequestV2[] = [];
  const deploymentAction: NonNullable<ActionExecutorDeps['deploymentAction']> = async (actionId, input, context) => {
    if (actionId === 'deployments.environments.get') return { ok: true, targetLinks: [link], environment: {
      v: 1, id: environmentId, serverId, projectSourceId: 'app', revision: home.revision, owner: { kind: 'account', accountId: owner },
      protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', dataEditorMode: 'off', dataAgentAccess: 'read',
      controllerMachineId: 'controller', runtimeTargetLinkId: link.id, ...content, ...row,
      capabilities: { editData: false, role: 'manager', read: true, deploy: true, manage: true, manageBindings: true, manageTargets: true, delete: true } } };
    if (actionId === 'deployments.domains.list') return { ok: true, environmentId, revision: home.revision, domains, nextCursor: null };
    if (actionId !== childActionId) throw new Error('Unexpected Home request: ' + actionId);
    const write = input as Record<string, unknown>;
    writes.push({ input: write, context });
    if (home.refuse === write.domainId) return { ok: false, error: 'forbidden' };
    if (write.expectedRevision !== home.revision) return { ok: false, error: 'deployment_conflict' };
    home.revision += 1;
    return { ok: true, environmentId, revision: home.revision, domain: domains.find(domain => domain.id === write.domainId)! };
  };
  const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1,
    actions: { [childActionId]: { approvalRequiredSurfaces: ['agent', 'ui'] } } });
  const executor = createActionExecutor({ deploymentAction, actionAutomations: createEmptyActionAutomationPortV1(),
    isApprovalExecutionOriginCurrent: async () => true,
    presentUserActionConfirmation: async ({ preview }) => { confirms.push(preview); return true; },
    sessionSendMessage: async () => ({ status: 'accepted' as const, localId: 'answer' }),
    resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deploymentAction),
    deploymentReadArtifactHeaders: async ids => ids.map(id => ({ status: 'fulfilled' as const, value: { artifactId: id,
      revision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'deployment-domain.v1', title: `${id.replace('-body', '')}.example.test` } } })),
    approvalsCreate: async ({ request }) => {
      approvals.push(ApprovalRequestV2Schema.parse(request));
      return { artifactId: `ask-${approvals.length}` };
    },
    approvalsGet: async ({ artifactId }) => approvals[Number(artifactId.slice(4)) - 1] ?? null,
    approvalsUpdate: async ({ artifactId, request, expectedStatus }) => {
      const index = Number(artifactId.slice(4)) - 1;
      const transition = decideApprovalRequestTransition(approvals[index]!, request, { expectedStatus });
      if (!transition.ok) return transition;
      approvals[index] = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    },
  });
  const input = { serverId, environmentId, enabled: true };
  const caller = { kind: 'session' as const, sessionId: 's1', starterDepth: 0, turnDepth: 0 };
  const causalPermissionAuthority = { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const };
  const actionRequestAttributionV1 = { requestRef: 'owner-input', requester: { serverId: 'server-1', accountId: owner },
    persona: { serverId: 'server-1', sessionId: 's1' }, origin: null };
  const key = installationKeyPairFixture(new Uint8Array(32).fill(39));
  // The Session's daemon signs every request of the agent by itself, an ordinary child included.
  const agent = (actionId: ActionId, body: unknown, requestId: string,
    target: NonNullable<ActionExecutorContext['externalActionTarget']> = { kind: 'session', sessionId: 's1' }): ActionExecutorContext => ({ surface: 'agent',
    authority: 'account_automation', runtimeAccountId: owner,
    defaultSessionId: 's1', serverId: 'server-1', serverIdentityId: serverId, actionRequestId: requestId, actionCaller: caller,
    callerPermissionMode: 'yolo', causalPermissionAuthority, actionRequestAttributionV1, actionsSettings,
    sessionInputSource: { sourceSessionId: 's1', sourceTurnId: 'turn-1', via: 'action' }, externalActionTarget: target,
    executeOrdinaryChildAction: (childId, childInput, options) =>
      executor.execute(childId, childInput, agent(childId, childInput, options!.actionRequestId!, options!.externalActionTarget)),
    externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted', binding: {
      serverIdentityId: serverId, accountId: owner, custodianAccountId: owner,
      machineId: target.kind === 'machine' ? target.machineId : 'session-machine', installationId: 'installation',
      actionId, requestId, target, authentication: { kind: 'account', tokenEpoch: 0 },
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: body } as never),
      sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn-1', callerPermissionMode: 'yolo', requestId,
        causalPermissionAuthority, actionRequestAttributionV1 },
      ...(actionId === childActionId ? { environmentId, deploymentChildRoot: true,
        deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(actionId, body) } : {}),
      sessionActionSource: { machineId: 'session-machine', installationId: 'installation' } } }),
    signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
      actionId: args.actionId, target: args.target, input: args.input, privateKey: key.secretKey,
      requesterConfirmation: args.requesterConfirmation, sessionTargetsV1: args.sessionTargetsV1 }) });
  const person: ActionExecutorContext = { surface: 'ui', authority: 'present_user', runtimeAccountId: owner, serverId: 'server-1',
    serverIdentityId: serverId, actionCaller: { kind: 'host' }, actionsSettings };
  return { home, writes, approvals, confirms, domains,
    press: () => executor.execute(parentActionId, input, { ...person, actionRequestId: 'press' }),
    ask: (target?: ActionExecutorContext['externalActionTarget']) =>
      executor.execute(parentActionId, input, agent(parentActionId, input, 'turn-on-page', target)),
    approve: () => executor.execute('approval.request.decide', { artifactId: 'ask-1', decision: 'approve' }, person) };
}

it.each([
  ['its Session', undefined],
  ['a named Machine', { kind: 'machine', machineId: 'controller' }],
] as const)('asks an agent on %s once for the whole Environment, names every Domain and writes them all after that one yes', async (_place, target) => {
  const run = createAskedMaintenance();
  expect(await run.ask(target)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'ask-1' } });
  expect(run.writes).toEqual([]);
  expect(run.approvals.map(approval => approval.actionId)).toEqual([parentActionId]);
  expect(run.approvals[0]!.summary).toContain('shop.example.test');
  expect(run.approvals[0]!.summary).toContain('blog.example.test');

  const decided = await run.approve();
  expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true,
    result: { ok: true, revision: 9, outcomes: [{ domainId: 'shop', ok: true }, { domainId: 'blog', ok: true }] } } } });
  expect(run.approvals).toHaveLength(1);
  expect(run.writes.map(write => write.input)).toEqual([
    expect.objectContaining({ domainId: 'shop', expectedRevision: 7, expectedDomainRevision: 2, maintenancePage: true }),
    expect.objectContaining({ domainId: 'blog', expectedRevision: 8, expectedDomainRevision: 2, maintenancePage: true }),
  ]);
  // The write runs on the Environment's controller for the person who said yes.
  expect(run.writes[1]!.context).toMatchObject({ runtimeAccountId: 'owner', externalActionTarget: { kind: 'machine', machineId: 'controller' } });
  // Home admits a Domain write under its own signed root, never under the maintenance request's.
  expect(run.writes.map(write => write.context.externalActionExecutionAuthorization)).toEqual([undefined, undefined]);
});

it.each(['environment', 'domain'] as const)('refuses the yes without a write when the %s changed after the question', async changed => {
  const run = createAskedMaintenance();
  await run.ask();
  if (changed === 'environment') run.home.revision += 1;
  else run.domains[1]!.revision += 1;
  expect(await run.approve()).toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'approval_stale' } } });
  expect(run.writes).toEqual([]);
});

it('keeps the refusal of one Domain beside the others after the yes', async () => {
  const run = createAskedMaintenance();
  await run.ask();
  run.home.refuse = 'shop';
  expect(await run.approve()).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { revision: 8,
    outcomes: [{ domainId: 'shop', ok: false, errorCode: 'forbidden' }, { domainId: 'blog', ok: true }] } } } });
  expect(run.approvals).toHaveLength(1);
});

it('asks a person once in the App and writes every Domain after that confirm', async () => {
  const run = createAskedMaintenance();
  expect(await run.press()).toMatchObject({ ok: true, result: { revision: 9, outcomes: [{ domainId: 'shop', ok: true }, { domainId: 'blog', ok: true }] } });
  expect(run.confirms).toEqual([expect.objectContaining({ maintenanceDomains: ['shop.example.test', 'blog.example.test'] })]);
  expect(run.approvals).toEqual([]);
});
