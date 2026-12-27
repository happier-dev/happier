import { describe, expect, it } from 'vitest';

import { prepareCanvasDiscussionMutationV1 } from '../artifacts/artifactCollaborationActionsV1.js';
import { getActionSpec } from './actionSpecs.js';
import { SCM_PULL_REQUEST_OPEN_OR_REUSE_ACTION_ID_V1 } from './actionIds.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { MachineSetupApplyInputV1Schema } from '../machines/managed/actionsV1.js';
import { DeploymentDeployIntentInputV1Schema } from '../deployments/deploymentDeployIntentV1.js';
import { WorkflowApprovedOperationV1Schema, matchesApprovedOperationStepV1 } from './approvedOperationV1.js';
import { bindWorkflowApprovedOperationSteps } from './executor/workflowRunActions.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { API_TOKEN_FULL_GRANT_V1, readApiTokenDeployChoiceV1, type ApiTokenGrantV1 } from '../auth/apiTokenGrant.js';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from './approvalProfileIdV1.js';

describe('Workflow exact-input standing approval', () => {
  const actionId = 'machines.setup.apply';
  const input = MachineSetupApplyInputV1Schema.parse({ homeId: 'home', machineId: 'target', targets: [{
    homeId: 'home', machineId: 'target', desiredRevision: 0, recipePlans: [], sources: [
    { kind: 'accountPresetOpaque', presetId: 'preset', presetRevision: 1, contentEncryptionMode: 'e2ee' },
    { kind: 'direct', setup: {} },
  ] }] });
  const approvedOperation = {
    parent: { actionId: 'machines.setup.apply', input: { targets: ['target', 'other'] } },
    approvedBy: { accountId: 'person' },
    steps: [{ actionId, input }],
  };
  const context = { surface: 'agent', authority: 'account_automation' } as const;
  const resolve = (options: Partial<Parameters<typeof resolveActionApprovalRouting>[0]> = {}) =>
    resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), input, context,
      settings: normalizeActionsSettingsV1({ v: 1, actions: {} }), approvedOperation, ...options });

  it('uses the stored approval only for the exact materialized Action and input', () => {
    expect(resolve().required).toBe(false);
    expect(resolve({ input: { ...input, targets: input.targets.map(target => ({ ...target,
      sources: target.sources.map(source => source.kind === 'accountPresetOpaque'
        ? { ...source, presetRevision: 2 } : source) })) } }).required).toBe(true);
    expect(resolve({ approvedOperation: { ...approvedOperation,
      steps: [{ actionId: 'machines.setup.resolve', input }] } }).required).toBe(true);
    expect(resolve({ approvedOperation: null }).required).toBe(true);
  });

  it('retains stricter live Settings and independent host policy', () => {
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {
      [actionId]: { approvalRequiredSurfaces: ['agent'] },
    } });
    expect(resolve({ settings }).required).toBe(true);
    expect(resolve({ requiredByPolicy: true }).required).toBe(true);
  });

  it('does not treat an unmaterialized SHA binding as exact consent at execution', () => {
    const deploymentActionId = 'deployments.deploy';
    const authoredInput = { serverId: 'home', environmentId: 'staging', targetLinkId: 'link' };
    const operation = { ...approvedOperation, steps: [{ actionId: deploymentActionId, input: authoredInput,
      binding: { kind: 'deployment_sha' } as const }] };
    expect(resolveActionApprovalRouting({ actionId: deploymentActionId, spec: getActionSpec(deploymentActionId),
      input: authoredInput, context, settings: normalizeActionsSettingsV1({ v: 1, actions: {} }),
      defaultConfirmation: true, approvedOperation: operation }).required).toBe(true);
    const materializedInput = DeploymentDeployIntentInputV1Schema.parse({ ...authoredInput,
      sha: 'a'.repeat(40), requestKey: 'push-occurrence' });
    const resolveMaterialized = (input: unknown) => resolveActionApprovalRouting({ actionId: deploymentActionId,
      spec: getActionSpec(deploymentActionId), input, context,
      settings: normalizeActionsSettingsV1({ v: 1, actions: {} }), defaultConfirmation: true,
      approvedOperation: { ...operation, steps: [{ actionId: deploymentActionId, input: materializedInput }] } });
    expect(resolveMaterialized(materializedInput).required).toBe(false);
    expect(resolveMaterialized({ ...materializedInput, sha: 'b'.repeat(40) }).required).toBe(true);
  });
});

describe('Workflow steps under the default question', () => {
  const run = { kind: 'workflowRun', runId: 'run', stepSavedByOwner: true, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } as const;
  const cause = { kind: 'trigger', triggerId: 'hourly', triggerKind: 'schedule', occurredAt: 1, evidence: {} } as never;
  const triggered = { ...run, automation: { automationId: 'automation', cause } };
  const started = { ...run, authenticatedStarterPolicySurface: 'ui' } as const;
  // An Agent asked to start it and the owner said yes.
  const approved = { ...run, startApprovedByOwner: true } as const;
  // The owner pressed Run now on their trigger. Without the mark nobody knows who pressed it.
  const byHand = { ...run, automation: { automationId: 'automation', cause: { kind: 'manual', invokedAt: 1 } } } as const;
  const pressed = { ...byHand, invokedByOwner: true } as const;
  const none = { v: 1, actions: {} } as const;
  const asks = (actionId: 'machines.command.run' | 'webhooks.call' | 'usage.recap.deliver' | 'usage.recap.private.deliver' | 'deployments.deploy' | 'billing.plan.change' | 'billing.plan.cancel' | 'billing.restore',
    actionCaller: NonNullable<Parameters<typeof resolveActionApprovalRouting>[0]['context']>['actionCaller'],
    settings: Parameters<typeof normalizeActionsSettingsV1>[0] = none, extra: object = {}) =>
    resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), input: {}, settings: normalizeActionsSettingsV1(settings),
      context: { surface: 'agent', authority: 'account_automation', actionCaller, ...extra } }).required;

  it.each(['machines.command.run', 'webhooks.call', 'usage.recap.deliver', 'usage.recap.private.deliver'] as const)('runs %s without a question when a person started or approved the Run or a trigger did', actionId => {
    for (const caller of [started, approved, triggered, pressed]) expect(asks(actionId, caller)).toBe(false);
    // An Agent's own call and a Run an Agent started itself keep the question.
    expect(asks(actionId, { kind: 'host' })).toBe(true);
    expect(asks(actionId, run)).toBe(true);
    expect(asks(actionId, byHand)).toBe(true);
    expect(asks(actionId, { ...run, invokedByOwner: true })).toBe(true);
  });

  it('answers for what a plugin Action does inside such a step, and asks where the step itself would', () => {
    const inside = (initiatingCaller: NonNullable<Parameters<typeof asks>[1]>) => ({ kind: 'plugin' as const, pluginId: 'acme.posts', initiatingCaller });
    expect(asks('webhooks.call', inside(triggered))).toBe(false);
    expect(asks('webhooks.call', inside(pressed))).toBe(false);
    expect(asks('webhooks.call', inside({ ...triggered, stepSavedByOwner: undefined }))).toBe(true);
    expect(asks('webhooks.call', inside({ kind: 'host' }))).toBe(true);
    expect(asks('deployments.deploy', inside(triggered))).toBe(true);
  });

  it.each(['billing.plan.change', 'billing.plan.cancel', 'billing.restore'] as const)('asks before %s, in the step itself and in what a plugin does inside it', actionId => {
    for (const caller of [started, triggered, pressed]) {
      expect(asks(actionId, caller)).toBe(true);
      expect(asks(actionId, { kind: 'plugin', pluginId: 'acme.posts', initiatingCaller: caller }, none, { surface: 'plugin' })).toBe(true);
    }
  });

  it('puts a comment on the person\'s own canvas without a question, and asks once it brings in a person or a Session', () => {
    const spec = getActionSpec('discussion.create');
    const creation = prepareCanvasDiscussionMutationV1({ localId: 'comment',
      target: { v: 1, ref: { serverId: 'home', artifactId: 'design' }, baseRevision: { headerVersion: 1, bodyVersion: 1 }, frameId: 'frame', frameRevision: 1, nodeId: 'button' },
      content: { v: 1, parts: [{ t: 'text', text: 'The button is hard to read.' }] } }, 'home');
    if (creation.actionId !== 'discussion.create') throw new Error('Expected a new canvas Discussion');
    const comment = creation.input;
    const authored = comment.firstMessage.content;
    if (!('kind' in authored) || authored.kind !== 'canvas_node_comment') throw new Error('Expected a canvas comment');
    const mentioning = (participant: object) => ({ ...comment, firstMessage: { ...comment.firstMessage,
      content: { ...authored, content: { ...authored.content, parts: [...authored.content.parts, { t: 'mention', participant }] } } } });
    const asksFor = (input: unknown, actionCaller: Parameters<typeof asks>[1], settings: Parameters<typeof normalizeActionsSettingsV1>[0] = none) => resolveActionApprovalRouting({ actionId: 'discussion.create', spec, input,
      settings: normalizeActionsSettingsV1(settings), context: { surface: 'agent', authority: 'account_automation', actionCaller } }).required;
    for (const caller of [started, approved, triggered]) {
      expect(asksFor(comment, caller)).toBe(false);
      expect(asksFor({ ...comment, participants: [{ kind: 'account', accountId: 'carol' }] }, caller)).toBe(true);
      expect(asksFor({ ...comment, firstMessage: { ...comment.firstMessage, mentionedSessionIds: ['other'] } }, caller)).toBe(true);
      expect(asksFor(mentioning({ kind: 'account', accountId: 'carol' }), caller)).toBe(true);
      expect(asksFor(mentioning({ kind: 'session', sessionId: 'other' }), caller)).toBe(true);
      expect(asksFor({ ...comment, anchor: undefined }, caller)).toBe(true);
      expect(asksFor(comment, caller, { v: 1, actions: { 'discussion.create': { approvalRequiredSurfaces: ['agent'] } } })).toBe(true);
      expect(asksFor(comment, { ...caller, stepSavedByOwner: undefined })).toBe(true);
    }
    expect(asksFor(comment, run)).toBe(true);
    expect(asksFor(comment, { kind: 'host' })).toBe(true);
  });

  it('asks for a step in a version another person saved', () => {
    for (const caller of [started, approved, triggered, pressed]) expect(asks('machines.command.run', { ...caller, stepSavedByOwner: undefined })).toBe(true);
  });

  it('keeps an Ask the person set for the Action and a restricted profile', () => {
    const actionId = 'machines.command.run' as const;
    const ask = { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent' as const] } } } as const;
    for (const caller of [started, triggered, pressed]) {
      expect(asks(actionId, caller, ask)).toBe(true);
      expect(asks(actionId, caller, none, { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID })).toBe(true);
    }
  });

  describe('opening a pull request', () => {
    const actionId = SCM_PULL_REQUEST_OPEN_OR_REUSE_ACTION_ID_V1;
    const asksToOpen = (actionCaller: typeof run, settings: Parameters<typeof normalizeActionsSettingsV1>[0] = none) =>
      resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), input: { cwd: '/repo', base: 'main', head: 'feature', title: 'Review update' },
        settings: normalizeActionsSettingsV1(settings), context: { surface: 'agent', authority: 'account_automation', actionCaller } }).required;

    it('does not ask by default when the person started or approved the Run', () => {
      expect(asksToOpen(started)).toBe(false);
      expect(asksToOpen(approved)).toBe(false);
    });

    it('keeps an explicit Ask even when the person started the Run', () => {
      const ask = { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } } as const;
      expect(asksToOpen(started, ask)).toBe(true);
    });

    it('asks before the PR effect on an Agent-started Run without a separate PR approval', () => {
      expect(asksToOpen(run)).toBe(true);
    });
  });

  it('deploys without a question in a Run a person started or approved, and leaves it to the choice on the trigger otherwise', () => {
    expect(asks('deployments.deploy', started)).toBe(false);
    expect(asks('deployments.deploy', approved)).toBe(false);
    expect(asks('deployments.deploy', triggered)).toBe(true);
    expect(asks('deployments.deploy', pressed)).toBe(true);
  });

  describe('a plugin Action that asks by default', () => {
    const profileActionId = 'acme.posts/actions/publish' as const;
    const asksPlugin = (actionCaller: Parameters<typeof asks>[1], input: unknown = {}, settings: Parameters<typeof normalizeActionsSettingsV1>[0] = none,
      extra: object = {}) => resolveActionApprovalRouting({ actionId: 'action.invoke', spec: getActionSpec('action.invoke'), input, profileActionId,
      defaultConfirmation: true, defaultUiConfirmation: true, settings: normalizeActionsSettingsV1(settings),
      context: { surface: 'agent', authority: 'account_automation', actionCaller, ...extra } }).required;

    it('runs in the person\'s own Workflow without its question, and asks everywhere else', () => {
      for (const caller of [started, approved, triggered]) {
        expect(asksPlugin(caller)).toBe(false);
        expect(asksPlugin({ ...caller, stepSavedByOwner: undefined })).toBe(true);
      }
      expect(asksPlugin(run)).toBe(true);
      expect(asksPlugin({ kind: 'host' })).toBe(true);
    });

    it('asks when the person chose Ask for it or a restricted profile applies', () => {
      const ask = { v: 1, actions: { [profileActionId]: { approvalRequiredSurfaces: ['agent' as const] } } } as const;
      for (const caller of [started, approved, triggered]) {
        expect(asksPlugin(caller, {}, ask)).toBe(true);
        expect(asksPlugin(caller, {}, none, { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID })).toBe(true);
      }
    });

    it.each([
      { name: 'publishes a review as a comment', input: { publicationPlan: { verdict: { kind: 'comment', body: 'Fine' } } }, required: false },
      { name: 'approves a pull request', input: { publicationPlan: { verdict: { kind: 'approve', body: 'Fine' } } }, required: true },
      { name: 'asks for changes with a pending review', input: { reviewId: '7', verdict: 'requestChanges' }, required: true },
    ])('$name: question $required', ({ input, required }) => {
      for (const caller of [started, approved, triggered]) expect(asksPlugin(caller, input)).toBe(required);
    });
  });
});

describe('saved deployment SHA approval schema', () => {
  const operation = {
    parent: { actionId: 'workflow.trigger.add', input: { triggerId: 'push' } },
    approvedBy: { accountId: 'owner' },
    steps: [{ actionId: 'deployments.deploy', input: { serverId: 'home', environmentId: 'staging',
      targetLinkId: 'link', sourceMethod: 'gitIntegration', whenBusy: 'supersede' },
      binding: { kind: 'deployment_sha' } }],
  };

  it('retains the declared SHA variable alongside exact authored deployment operands', () => {
    const parsed = WorkflowApprovedOperationV1Schema.safeParse(operation);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual(operation);
  });

  it('refuses unknown bindings and bindings on a different Action', () => {
    expect(WorkflowApprovedOperationV1Schema.safeParse({ ...operation,
      steps: [{ ...operation.steps[0], binding: { kind: 'unknown' } }] }).success).toBe(false);
    expect(WorkflowApprovedOperationV1Schema.safeParse({ ...operation,
      steps: [{ ...operation.steps[0], actionId: 'machines.setup.apply' }] }).success).toBe(false);
  });

  it('never erases an unknown consent restriction when opening a stored operation', () => {
    expect(createStoredReadSchema(WorkflowApprovedOperationV1Schema).safeParse({ ...operation,
      steps: [{ ...operation.steps[0], binding: { kind: 'unknown' } }] }).success).toBe(false);
  });
});

describe('deployment token standing approval', () => {
  const actionId = 'deployments.deploy';
  const input = { serverId: 'home', environmentId: 'staging', targetLinkId: 'link',
    sha: 'a'.repeat(40), requestKey: 'ci' };
  const grant = { ...API_TOKEN_FULL_GRANT_V1, approve: false, create: null,
    actions: { ids: ['deployments.deploy', 'action.operations.get'], families: [] },
    targets: { sessions: [], machines: [], environments: ['staging'] },
    deployApproval: 'automatic' as const };
  const context = { surface: 'api', authority: 'account_automation',
    externalActionCredential: { accountId: 'person', principalId: 'person', credentialId: 'deployment-token', grant } } as const;
  const resolve = (options: Partial<Parameters<typeof resolveActionApprovalRouting>[0]> = {}) =>
    resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), input, context,
      settings: normalizeActionsSettingsV1({ v: 1, actions: {} }), defaultConfirmation: true, ...options });

  it('applies Automatic only to the authenticated token’s one admitted Environment', () => {
    expect(resolve().required).toBe(false);
    expect(resolve({ input: { ...input, environmentId: 'other-environment' } }).required).toBe(true);
    const { deployApproval: _automatic, ...askGrant } = grant;
    expect(resolve({ context: { ...context,
      externalActionCredential: { ...context.externalActionCredential, grant: askGrant } } }).required).toBe(true);
    expect(resolve({ context: { surface: 'api', authority: 'account_automation' } }).required).toBe(true);
  });

  it('follows the visible Automatic or Ask on a token that may do more', () => {
    const wide = { ...grant, approve: true, actions: { ids: ['session.list'], families: ['deployments' as const] },
      targets: { sessions: [], machines: ['machine'], environments: ['production', 'staging'] } };
    const { deployApproval: _automatic, ...ask } = wide;
    const required = (value: ApiTokenGrantV1, environmentId = 'staging') => resolve({ input: { ...input, environmentId },
      context: { ...context, externalActionCredential: { ...context.externalActionCredential, grant: value } } }).required;
    expect([required(wide), required(wide, 'production'), required({ ...wide, targets: null })]).toEqual([false, false, false]);
    expect(required(wide, 'other-environment')).toBe(true);
    expect([required(ask), required({ ...ask, targets: null })]).toEqual([true, true]);
    const asksFirst = { ...wide, actionPolicy: { [actionId]: { approvalRequiredSurfaces: ['api' as const] } } };
    const profiled = { ...asksFirst, approvalProfile: { profileId: 'mine', profileRevision: { headerVersion: 1, bodyVersion: 1 } } };
    // The form reads the same answer: it never shows Automatic for a deploy that asks.
    for (const value of [asksFirst, profiled]) expect([required(value), readApiTokenDeployChoiceV1(value)]).toEqual([true, 'ask']);
  });

  it('retains the token’s saved choice without a settings document or an Environment-content basis', () => {
    expect(resolve({ settings: null }).required).toBe(false);
    expect(resolve({ settings: null, input: { ...input, sha: 'b'.repeat(40), requestKey: 'next-ci' } }).required).toBe(false);
    expect(resolve({ settings: null, context: { ...context, externalActionCredential: {
      ...context.externalActionCredential, grant: { ...grant, deployApproval: undefined },
    } } }).required).toBe(true);
  });

  it('keeps independent policy above the token’s saved choice, which answers the Account’s own Require', () => {
    expect(resolve({ settings: normalizeActionsSettingsV1({ v: 1,
      actions: { [actionId]: { approvalRequiredSurfaces: ['api'] } } }) }).required).toBe(false);
    expect(resolve({ requiredByPolicy: true }).required).toBe(true);
  });
});

describe('computer setup with a token that names it', () => {
  const actionId = 'machines.setup.apply';
  const target = { homeId: 'home', machineId: 'machine', desiredRevision: 0, recipePlans: [], sources: [] };
  const required = (grant: Partial<ApiTokenGrantV1>, input: unknown = { homeId: 'home', machineId: 'machine', targets: [target] },
    settings: Parameters<typeof normalizeActionsSettingsV1>[0] = { v: 1, actions: {} }) => resolveActionApprovalRouting({
    actionId, spec: getActionSpec(actionId), input, settings: normalizeActionsSettingsV1(settings), defaultConfirmation: true,
    context: { surface: 'api', authority: 'account_automation', externalActionCredential: { accountId: 'person', principalId: 'person',
      credentialId: 'token', grant: { ...API_TOKEN_FULL_GRANT_V1, approve: false, ...grant } } } }).required;
  const named = { actions: { ids: [actionId], families: [] }, targets: { sessions: [], machines: ['machine'] } } satisfies Partial<ApiTokenGrantV1>;

  it('asks only for apps in the setup, which are Actions of their own, and leaves a full token to the settings', () => {
    expect(required(named)).toBe(false);
    expect(required(named, { homeId: 'home', machineId: 'machine',
      targets: [{ ...target, appChildren: [{ actionId: 'deployments.deploy', input: {} }] }] })).toBe(true);
    expect(required(named, { homeId: 'home', machineId: 'machine', targets: [{ ...target, appChildren: [] }] })).toBe(false);
    expect(required({})).toBe(true);
    expect(required({}, undefined, { v: 1, actions: {}, approvalWaivedSurfaces: { [actionId]: ['api'] } })).toBe(false);
  });
});

describe('saved deployment SHA matching', () => {
  const actionId = 'deployments.deploy';
  const sha = 'a'.repeat(40);
  const semantic = { serverId: 'home', environmentId: 'staging', targetLinkId: 'link',
    sourceMethod: 'gitIntegration', whenBusy: 'supersede' } as const;
  const operation = (input: Record<string, unknown> = semantic) => WorkflowApprovedOperationV1Schema.parse({
    parent: { actionId: 'workflow.trigger.add', input: { triggerId: 'push' } },
    approvedBy: { accountId: 'owner' }, steps: [{ actionId, input, binding: { kind: 'deployment_sha' } }],
  });

  it('varies only the admitted commit and invocation identity', () => {
    const step = operation().steps[0]!;
    const current = { ...semantic, sha, requestKey: 'push' };
    expect(matchesApprovedOperationStepV1(step, actionId, current)).toBe(true);
    expect(matchesApprovedOperationStepV1(step, actionId,
      { ...current, sha: 'b'.repeat(40), requestKey: 'next-push' })).toBe(true);
    expect(matchesApprovedOperationStepV1({ actionId, input: current }, actionId,
      { ...current, sha: 'b'.repeat(40) })).toBe(false);
    expect(matchesApprovedOperationStepV1(step, 'deployments.rollback', current)).toBe(false);
    for (const changed of [
      { ...current, serverId: 'other-home' }, { ...current, environmentId: 'other-environment' },
      { ...current, targetLinkId: 'other-link' }, { ...current, sourceMethod: 'upload' },
      { ...current, whenBusy: 'refuse' }, { ...current, expectedRevision: 2 },
      { ...current, sha: 'not-a-commit' },
    ]) expect(matchesApprovedOperationStepV1(step, actionId, changed)).toBe(false);
  });

  it('preserves the domain default for omitted whenBusy', () => {
    const savedInput = { serverId: 'home', environmentId: 'staging', targetLinkId: 'link' };
    const step = operation(savedInput).steps[0]!;
    const input = { ...savedInput, sha, requestKey: 'ci', whenBusy: 'refuse' };
    expect(matchesApprovedOperationStepV1(step, actionId, input)).toBe(true);
    expect(matchesApprovedOperationStepV1(step, actionId, { ...input, whenBusy: 'supersede' })).toBe(false);
  });

  it('retains the repository and Compose operands while varying its repository commit', () => {
    const sourceIntent = { kind: 'repository', projectSourceId: 'source', sourceRevision: 7, sha,
      compose: { path: 'compose.yaml', profiles: ['web'], services: ['app'], primaryService: 'app' } };
    const savedInput = { ...semantic, sourceIntent };
    const step = operation(savedInput).steps[0]!;
    const current = { ...savedInput, sourceIntent: { ...sourceIntent, sha: 'b'.repeat(40) }, requestKey: 'push' };
    expect(matchesApprovedOperationStepV1(step, actionId, current)).toBe(true);
    for (const changedSource of [
      { ...current.sourceIntent, projectSourceId: 'other-source' },
      { ...current.sourceIntent, sourceRevision: 8 },
      { ...current.sourceIntent, compose: { ...sourceIntent.compose, path: 'other.yaml' } },
      { ...current.sourceIntent, compose: { ...sourceIntent.compose, profiles: ['worker'] } },
      { ...current.sourceIntent, compose: { ...sourceIntent.compose, services: ['worker'] } },
      { ...current.sourceIntent, compose: { ...sourceIntent.compose, primaryService: 'worker' } },
      { ...current.sourceIntent, pullRequestHead: { number: 12 } },
    ]) expect(matchesApprovedOperationStepV1(step, actionId, { ...current, sourceIntent: changedSource })).toBe(false);
  });

  it('returns exact prepared consent to policy without leaving an unresolved variable', () => {
    const saved = operation();
    const prepared = { serverId: 'home', environmentId: 'staging', expectedRevision: 42,
      targetLinkId: 'link', expectedTargetLinkRevision: 12, requestKey: 'push',
      contentArtifactId: 'receipt-content', contentHeaderVersion: 1, contentBodyVersion: 1, whenBusy: 'supersede' };
    const bound = bindWorkflowApprovedOperationSteps({ operation: { ...saved, parent: { actionId, input: prepared } },
      steps: [{ actionId, input: prepared }] });
    expect(bound.steps[0]!.binding).toBeUndefined();
    const resolve = (input: unknown) => resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), input,
      context: { surface: 'agent', authority: 'account_automation' }, defaultConfirmation: true,
      settings: normalizeActionsSettingsV1({ v: 1, actions: {} }), approvedOperation: bound });
    expect(resolve(prepared).required).toBe(false);
    expect(resolve({ ...prepared, contentArtifactId: 'different-content' }).required).toBe(true);
    expect(resolve({ ...prepared, environmentId: 'other-environment' }).required).toBe(true);
  });
});
