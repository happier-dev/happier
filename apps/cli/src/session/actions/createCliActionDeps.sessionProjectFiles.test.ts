import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { prepareHostReviewedChildrenV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleApproval';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import {
  buildSessionProjectFilesSourceOpenInputV1,
  SESSION_PROJECT_FILES_OPEN_CHILDREN_V1,
} from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { createCliActionDeps } from './createCliActionDeps';

const managedWorkspace = {
  v: 2 as const,
  kind: 'managed' as const,
  serverId: 'home-1',
  workspaceId: 'ws-ssh-1',
  managedId: 'ssh-managed-1',
  controller: { machineId: 'controller-1', installationId: 'controller-installation-1' },
  rootPath: '/home/qa-remote/qa-rws-repo',
};

const sshWorkspacePlacement = {
  kind: 'machine' as const,
  target: { serverId: 'home-1', machineId: 'controller-1' },
  projectFilesSource: { kind: 'managed' as const, workspace: managedWorkspace },
  projectFiles: { kind: 'copy_once' as const },
};

const baseSpawnInput = SessionSpawnNewInputV2Schema.parse({
  executionTarget: { serverId: 'home-1', machineId: 'controller-1' },
  directory: { kind: 'managed' as const },
  agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
  sessionPlacement: sshWorkspacePlacement,
});

function createTestDeps(sessionSpawnBirthContext?: Parameters<typeof createCliActionDeps>[0]['sessionSpawnBirthContext'],
  sessionSpawnDirectTargetTransport?: Parameters<typeof createCliActionDeps>[0]['sessionSpawnDirectTargetTransport']) {
  return createCliActionDeps({
    token: 'session-bearer',
    sessionId: 'session-1',
    mode: 'plain',
    ctx: null,
    serverId: 'home-1',
    serverHttpBaseUrl: 'https://home-1.test',
    runtimeActionMachineId: 'controller-1',
    ...(sessionSpawnBirthContext ? { sessionSpawnBirthContext } : {}),
    ...(sessionSpawnDirectTargetTransport ? { sessionSpawnDirectTargetTransport } : {}),
  });
}

it('admits each Project Open child once for copy-work session.spawn_new', async () => {
  const deps = createTestDeps();
  const spec = getActionSpec('session.spawn_new');
  const declaredChildren = typeof spec.hostReviewedChildren === 'function'
    ? spec.hostReviewedChildren(baseSpawnInput)
    : spec.hostReviewedChildren;
  const context = { surface: 'ui' as const, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }) };

  const review = await prepareHostReviewedChildrenV1({
    actionId: 'session.spawn_new',
    input: baseSpawnInput,
    context,
    deps,
    declaredChildren,
    executeChild: async () => { throw new Error('Unexpected child effect during review'); },
    admitCredentialScope: async () => null,
    approvalReplay: false,
    isSameHome: () => true,
  });
  expect(review, JSON.stringify(review)).not.toHaveProperty('ok', false);
  if ('ok' in review) throw new Error('Spawn review unavailable');

  expect(review.plan?.children).toHaveLength(2);
  expect(review.plan?.children.map(child => child.role)).toEqual([
    SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source.role,
    SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.target.role,
  ]);

  const executed: unknown[] = [];
  const port = createHostReviewedChildPortV1({
    actionId: 'session.spawn_new',
    input: baseSpawnInput,
    context,
    plan: review.plan,
    policies: review.policies,
    reviewAdmitted: true,
    execute: async input => {
      executed.push(input);
      return { ok: true, result: { ok: true } };
    },
  });
  const sourceOpenInput = buildSessionProjectFilesSourceOpenInputV1(sshWorkspacePlacement);
  expect(sourceOpenInput).not.toBeNull();
  const childResult = await port.invoke({
    action: SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source.action,
    role: SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source.role,
    input: StrictJsonValueSchema.parse(sourceOpenInput),
  });
  expect(childResult).toEqual({ ok: true, result: { ok: true } });
  expect(executed).toHaveLength(1);
});

it('uses the trusted birth placement for Project Open children with or without authored placement', async () => {
  const context = { surface: 'agent' as const, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }) };
  const spec = getActionSpec('session.spawn_new');

  const inputWithoutPlacement = SessionSpawnNewInputV2Schema.parse({
    executionTarget: baseSpawnInput.executionTarget,
    directory: baseSpawnInput.directory,
    agentTarget: baseSpawnInput.agentTarget,
  });
  const depsWithBirth = createTestDeps({
    sessionPlacement: sshWorkspacePlacement,
    projectFiles: { kind: 'copy_once' },
  });
  const birthDeclared = typeof spec.hostReviewedChildren === 'function'
    ? spec.hostReviewedChildren(inputWithoutPlacement)
    : spec.hostReviewedChildren;
  const birthReview = await prepareHostReviewedChildrenV1({
    actionId: 'session.spawn_new',
    input: inputWithoutPlacement,
    context,
    deps: depsWithBirth,
    declaredChildren: birthDeclared,
    executeChild: async () => { throw new Error('Unexpected child effect during review'); },
    admitCredentialScope: async () => null,
    approvalReplay: false,
    isSameHome: () => true,
  });
  expect(birthReview, JSON.stringify(birthReview)).not.toHaveProperty('ok', false);
  if ('ok' in birthReview) throw new Error('Birth spawn review unavailable');
  expect(birthReview.plan?.children).toHaveLength(2);
  expect(birthReview.plan?.children.map(child => child.role)).toEqual([
    SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source.role,
    SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.target.role,
  ]);

  const overlapDeclared = typeof spec.hostReviewedChildren === 'function'
    ? spec.hostReviewedChildren(baseSpawnInput)
    : spec.hostReviewedChildren;
  const overlapReview = await prepareHostReviewedChildrenV1({
    actionId: 'session.spawn_new',
    input: baseSpawnInput,
    context,
    deps: depsWithBirth,
    declaredChildren: overlapDeclared,
    executeChild: async () => { throw new Error('Unexpected child effect during review'); },
    admitCredentialScope: async () => null,
    approvalReplay: false,
    isSameHome: () => true,
  });
  expect(overlapReview, JSON.stringify(overlapReview)).not.toHaveProperty('ok', false);
  if ('ok' in overlapReview) throw new Error('Overlap spawn review unavailable');
  expect(overlapReview.plan?.children).toHaveLength(2);
});

const sandboxPolicy = {
  configuredSandboxes: { local: { provisioner: { pluginId: 'example.sandbox', localId: 'local' }, presetId: 'local' } },
  workKinds: { sessions: { kind: 'sandbox', configuredSandboxId: 'local', lifecycle: 'fresh' },
    botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } },
};

it.each([
  { scenario: 'own-Machine folder reuse', review: false },
  { scenario: 'Machine policy sandbox copy', sandbox: true, review: false },
  { scenario: 'cross-Machine folder copy', crossMachine: true, review: false },
  { scenario: 'real Git source', git: true, review: false },
  { scenario: 'Account Ask on opening Projects', crossMachine: true, askOpen: true, review: true },
  { scenario: 'Account Ask on own-Machine folder reuse', ask: true, review: true },
])('routes New Session Start review for $scenario', async ({ sandbox, crossMachine, git, ask, askOpen, review }) => {
  const executionTarget = baseSpawnInput.executionTarget;
  const { machineId, serverId } = executionTarget;
  const directory = { kind: 'path', path: '/workspace/project' } as const;
  const requestId = 'new-session-start';
  const target = { kind: 'machine', machineId } as const;
  const accountId = 'account-1';
  const readMachineMetadataSnapshot = vi.fn(() => ({ status: 'ready' as const, metadataVersion: 1,
    metadata: sandbox ? { isolationPolicyV1: sandboxPolicy } : {} }));
  const machine = createTestDeps(undefined, { machineId, readMachineMetadataSnapshot,
    prepare: async () => ({ ok: true, directory: directory.path, directoryKind: 'path',
      directoryCreationRequired: false, checkout: null }),
    spawnedSession: { spawn: async () => { throw new Error('Unexpected native spawn'); },
      resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) },
  });
  // The receiving Action executor owns review. Stub only the downstream launch and Automation index storage.
  const sessionSpawnNew = vi.fn<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>(async () => ({
    type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
  }));
  const executor = createActionExecutor({ sessionSpawnNew, prepareHostReviewedChildren: machine.prepareHostReviewedChildren,
    prepareSessionSpawnProjectFilesReview: machine.prepareSessionSpawnProjectFilesReview,
    actionAutomations: createActionAutomationPortV1({ accountId, seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
  });
  const result = await executor.execute('session.spawn_new', {
    executionTarget, directory, creationKey: requestId, agentTarget: baseSpawnInput.agentTarget,
    sessionPlacement: { kind: 'machine', target: executionTarget,
      projectFilesSource: { target: crossMachine ? { serverId, machineId: 'source-machine' } : executionTarget,
        directory: directory.path },
      ...(git ? { projectFiles: { kind: 'git_clone', branch: 'main', source: {
        provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'owner/project', cloneUrl: 'https://github.com/owner/project.git' }, protocol: 'https',
      } } } : {}),
    },
  }, {
    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    serverId, runtimeAccountId: accountId, actionRequestId: requestId, externalActionTarget: target,
    externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'home-verified', binding: {
        accountId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'stable-home-1', machineId, installationId: 'installation',
        actionId: 'session.spawn_new', requestId, target, accountEncryptionMode: 'plain',
        admittedMachineRole: 'manage', requestEnvelopeDigest: 'A'.repeat(43),
      },
    }),
    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
      actions: ask ? { 'session.spawn_new': { approvalRequiredSurfaces: ['ui'] } }
        : askOpen ? { 'projects.open': { approvalRequiredSurfaces: ['ui'] } } : {},
    }),
  });
  expect(result, JSON.stringify(result)).toMatchObject(review
    ? { ok: false, errorCode: 'action_interactive_review_required', details: { reviewDigest: expect.any(String) } }
    : { ok: true, result: { type: 'pending', outcome: 'accepted' } });
  if (ask) expect(result).not.toHaveProperty('details.review.preview.hostReviewedChildren');
  else if (review) expect(result).toHaveProperty('details.review.preview.hostReviewedChildren.children',
    expect.arrayContaining([expect.objectContaining(SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.target)]));
  expect(sessionSpawnNew).toHaveBeenCalledTimes(review ? 0 : 1);
  expect(readMachineMetadataSnapshot).toHaveBeenCalledTimes(crossMachine || git ? 0 : 1);
});
