import * as React from 'react';
import { View, useWindowDimensions } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { Href } from 'expo-router';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { buildApprovalPreviewSummary } from '@happier-dev/protocol/actions/actionExecutor';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1, buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { createInboxApprovalArtifactFixture } from '@/dev/testkit/fixtures/inboxFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { AgentInputPermissionRequests } from '@/components/sessions/agentInput/components/AgentInputPermissionRequests';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { createReadOnlySessionTranscriptSource } from '@/components/sessions/transcript/source/readOnlySessionTranscriptSource';
import type { SessionTranscriptSource } from '@/components/sessions/transcript/source/types';
import type { OpenApprovalAttentionArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { readCurrentProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { useActiveServerAccountScope, storage } from '@/sync/domains/state/storage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { AgentStateSchema, type AgentState } from '@happier-dev/session-core/state';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import { SharePrincipalNamesContext } from '@/components/sharing/sharePrincipalNames';
import { sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { ApprovalPromptCard } from '@/components/tools/shell/approvals/ApprovalPromptCard';
import { CHANNEL_ANSWER_REQUESTS } from '@/components/dev/channelAnswers/channelAnswerRequests';

const SESSION_ID = 'dev-approval-card';
const NO_PERMISSIONS = Object.freeze([]);
const NO_LOCATIONS = new Map<string, null>();
const noop = () => {};

export const APPROVAL_CARD_SCENES = ['open', 'facts', 'failed', 'earlierFailures', 'several', 'names', 'choices', 'clear', 'technical', 'translated', 'projectCommand', 'inApp', 'inAppNotRun', 'channelAnswer', 'channelAnswerNotSent', 'designPictures', 'designPicturesCounted', 'designPicturesMany', 'delivery', 'leftBehind', 'leftBehindTray', 'leftBehindWaiting', 'deletedComputer', 'startingComputer', 'code', 'acquire', 'acquireWithoutSignIn', 'question', 'questionDeclined', 'questionAnswered', 'device',
  'workflowReason', 'workflowReasonUnnamed', 'workflowReasonStep', 'workflowReasonWorkflow', 'workflowReasonViewer',
  'profile', 'profileDetach', 'spawnHere', 'spawnNoAgent', 'delegate', 'projectProfileClear', 'projectProfileClearSettled',
  'projectDefaultsCleared', 'projectDefaultsClearedSettled', 'projectProfileLeftOut', 'projectProfileLeftOutSettled', 'projectRename', 'projectRenameReset',
  'homeDefaultsLeftOut', 'homeDefaultsCleared', 'teamDefaultsLeftOut', 'teamDefaultsCleared', 'groupDefaultsLeftOut',
  'homeDefaultsLeftOutSettled', 'teamDefaultsLeftOutSettled'] as const;
/** A device without a Home still shows the scenes. */
const SIGNED_OUT_SCOPE: ServerAccountScope = { serverId: 'dev-approval-card-home', accountId: 'dev-approval-card-account' };
export type ApprovalCardScene = (typeof APPROVAL_CARD_SCENES)[number];

const SCRIPT_MACHINE = createMachineFixture({ id: '67cffe92-bd4e-4b28-8512-706b1cc4ab77',
  metadata: createMachineMetadataFixture({ displayName: 'Studio runner' }) });

const RUN_COMPUTER = createMachineFixture({ id: 'dev-approval-run-computer', active: false,
  metadata: createMachineMetadataFixture({ displayName: 'Cloud runner' }) });

const PAGE = 'https://en.wikipedia.org/wiki/Price_point';

/** The Project whose approval profile the `projectProfileClear` scenes clear, named as the person labelled it. */
const PROFILE_PROJECT_KEY = 'dev-approval-card-field-guide';
const PROFILE_PROJECT_LABEL = 'Field guide site';
/** The Session defaults each Project scene's request sends; they replace what the Project had. */
const PROJECT_DEFAULTS_SCENES: Readonly<Partial<Record<ApprovalCardScene, Readonly<Record<string, unknown>> | null>>> = {
  projectProfileClear: { approvalProfileId: null }, projectProfileClearSettled: { approvalProfileId: null },
  projectDefaultsCleared: null, projectDefaultsClearedSettled: null,
  projectProfileLeftOut: { preferredLocalCheckout: 'own_worktree' }, projectProfileLeftOutSettled: { preferredLocalCheckout: 'own_worktree' },
};

/** The Team and Group the `team…` and `group…` scenes act on, named as an authorized read would name them. */
const POLICY_TEAM_ID = '3d703df7-5a51-4be7-91ec-dc877ae861ab';
const POLICY_GROUP_ID = 'f20c797b-449f-4aa6-8b89-01fcfcaed022';
const POLICY_PRINCIPAL_NAMES: ReadonlyMap<string, string> = new Map([
  [sharePrincipalKey({ kind: 'team', teamId: POLICY_TEAM_ID }), 'Field guide'],
  [sharePrincipalKey({ kind: 'group', teamId: POLICY_TEAM_ID, groupId: POLICY_GROUP_ID }), 'Design reviewers, Field guide'],
]);
/** Replaced Home, Team or Group defaults: one Machine choice that leaves the approval profile out, or all of them cleared. */
function readPolicyDefaultsScene(scene: ApprovalCardScene, serverId: string) {
  const machineOnly = { placement: { kind: 'machine', target: { serverId, machineId: SCRIPT_MACHINE.id } } };
  const team = { v: 1, teamId: POLICY_TEAM_ID };
  switch (scene) {
    case 'homeDefaultsLeftOut':
    case 'homeDefaultsLeftOutSettled': return { actionId: 'home.policy.set' as const, actionArgs: { expectedRevision: 4, sessionDefaults: machineOnly } };
    case 'homeDefaultsCleared': return { actionId: 'home.policy.set' as const, actionArgs: { expectedRevision: 4, sessionDefaults: null } };
    case 'teamDefaultsLeftOut':
    case 'teamDefaultsLeftOutSettled': return { actionId: 'teams.policy.set' as const, actionArgs: { ...team, managedDefaults: { team: machineOnly,
      groups: { [POLICY_GROUP_ID]: { approvalProfileId: READ_ONLY_APPROVAL_PROFILE_ID } } } } };
    case 'teamDefaultsCleared': return { actionId: 'teams.policy.set' as const, actionArgs: { ...team, managedDefaults: null } };
    case 'groupDefaultsLeftOut': return { actionId: 'teams.policy.set' as const, actionArgs: { ...team,
      managedGroupDefaults: { teamGroupId: POLICY_GROUP_ID, defaults: machineOnly } } };
    default: return null;
  }
}

/** Where a waiting request's approval profile came from; by default, from the trigger that started its Run. */
const REASON_SOURCES: Readonly<Partial<Record<ApprovalCardScene, string>>> = {
  workflowReason: 'trigger', workflowReasonUnnamed: 'trigger', workflowReasonViewer: 'trigger',
  workflowReasonStep: 'step', workflowReasonWorkflow: 'workflow',
};
const REASON_RUN_ID = '00000000-0000-4000-8000-0000000d3a50';

/** A blocking question in the tray (lab session-orchestration A1): the Session's turn waits on it. */
const QUESTION_ID = 'dev-approval-card-question';
const QUESTION_REQUEST = {
  tool: 'AskUserQuestion', kind: 'user_action', turnId: 'dev-turn', createdAt: 1,
  arguments: { questions: [{
    header: 'TestFlight group', question: 'Who gets 0.3.0-rc.2 (build 412) on TestFlight?', multiSelect: false,
    options: [
      { label: 'All 38 testers', description: 'The external group. It reaches everyone tonight.' },
      { label: 'Internal team only', description: '6 people. External testers wait for rc.3.' },
    ],
    freeform: { placeholder: 'Other: type your own answer' },
  }] },
} as const;
const QUESTION_AGENT_STATE = AgentStateSchema.parse({ requests: { [QUESTION_ID]: QUESTION_REQUEST } });
const QUESTION_REQUESTS: readonly PendingPermissionRequest[] = [{ id: QUESTION_ID, ...QUESTION_REQUEST }];

/** The waiting and failed Browser open an Agent asks for, and a request with a longer list of facts. */
function sceneApproval(scene: Exclude<ApprovalCardScene, 'earlierFailures' | 'delivery' | 'leftBehind' | 'leftBehindTray' | 'leftBehindWaiting' | 'question' | 'inApp' | 'inAppNotRun' | 'channelAnswer' | 'channelAnswerNotSent'>, scope: ServerAccountScope): ApprovalRequest {
  // A current request, as an Agent's ask is stored today: it carries the origin it replays from.
  const origin = (actionId: string) => ({
    v: 1 as const,
    authority: 'account_automation' as const,
    surface: 'agent' as const,
    caller: { kind: 'session' as const, sessionId: SESSION_ID, starterDepth: 0, turnDepth: 0 },
    accountId: scope.accountId,
    serverId: scope.serverId,
    sessionId: SESSION_ID,
    actionId,
    requestId: `dev-approval-card-${scene}`,
  });
  const base = {
    v: 2 as const,
    createdAtMs: 1,
    updatedAtMs: 1,
    requestedSurface: 'agent' as const,
    createdBy: { surface: 'agent' as const, sessionId: SESSION_ID },
  };
  if (scene === 'deletedComputer' || scene === 'startingComputer') {
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    return ApprovalRequestV2Schema.parse({ ...base, actionId, summary: 'Start a Run', actionArgs: {
      runId: '4a63b731-971a-48ba-8e42-4c33bb120a66',
      source: { kind: 'saved', definitionId: '7d07d743-e38f-4e8d-9b41-38ea846f02f1', revision: { headerVersion: 1, bodyVersion: 1 } },
    }, executionOriginV1: { ...origin(actionId), machineId: RUN_COMPUTER.id,
      target: { kind: 'machine', machineId: RUN_COMPUTER.id },
      serverIdentityId: getServerProfileById(scope.serverId)?.serverIdentityId },
    ...(scene === 'deletedComputer' ? { status: 'open' } : { status: 'approved', updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2 } }) });
  }
  // An Agent asks to clear its Project's approval profile (VC p73), waiting and then approved and done.
  // The same defaults replaced whole: all cleared (`projectDefaultsCleared`), or one checkout choice that leaves the profile out.
  const projectDefaults = PROJECT_DEFAULTS_SCENES[scene];
  if (projectDefaults !== undefined) {
    const actionId = 'projects.organization.update';
    const actionArgs = { projectRef: { serverId: scope.serverId, projectKey: PROFILE_PROJECT_KEY }, expectedRevision: 'absent',
      sessionDefaults: { expectedRevision: 2, defaults: projectDefaults } };
    const request = { ...base, actionId, actionArgs, summary: buildApprovalPreviewSummary(getActionSpec(actionId), actionArgs),
      executionOriginV1: origin(actionId) };
    return (!scene.endsWith('Settled') ? { ...request, status: 'open' } : { ...request, status: 'executed', updatedAtMs: 4,
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 3, ok: true, result: { ok: true, sessionDefaults: { revision: 3, defaults: projectDefaults } } },
    }) as ApprovalRequest;
  }
  const policyDefaults = readPolicyDefaultsScene(scene, scope.serverId);
  if (policyDefaults) {
    const request = { ...base, ...policyDefaults, executionOriginV1: origin(policyDefaults.actionId),
      summary: buildApprovalPreviewSummary(getActionSpec(policyDefaults.actionId), policyDefaults.actionArgs) };
    return (!scene.endsWith('Settled') ? { ...request, status: 'open' } : { ...request, status: 'executed', updatedAtMs: 4,
      decision: { kind: 'approve', decidedAtMs: 2 }, execution: { executedAtMs: 3, ok: true, result: { ok: true } } }) as ApprovalRequest;
  }
  // An Agent asks to rename the Project, or to give it back its default name.
  if (scene === 'projectRename' || scene === 'projectRenameReset') {
    const actionId = 'projects.organization.update';
    const actionArgs = { projectRef: { serverId: scope.serverId, projectKey: PROFILE_PROJECT_KEY }, expectedRevision: 1,
      label: scene === 'projectRename' ? 'Field guide docs' : null };
    return { ...base, actionId, actionArgs, summary: buildApprovalPreviewSummary(getActionSpec(actionId), actionArgs),
      executionOriginV1: origin(actionId), status: 'open' } as ApprovalRequest;
  }
  const reasonSource = REASON_SOURCES[scene];
  if (reasonSource !== undefined) {
    const actionArgs = { title: 'Nightly checks failed', message: 'Two tests failed on main. The log is attached.' };
    return { ...base, createdBy: { surface: 'system' }, actionId: 'notifications.notify_me', actionArgs, status: 'open',
      summary: buildApprovalPreviewSummary(getActionSpec('notifications.notify_me'), actionArgs),
      executionOriginV1: { ...origin('notifications.notify_me'), approvalProfileSource: reasonSource,
        approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
        caller: { kind: 'workflowRun', runId: REASON_RUN_ID,
          authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } } } as unknown as ApprovalRequest;
  }
  if (scene === 'projectCommand') {
    const actionArgs = { workspace: { serverId: scope.serverId, workspaceId: 'dev-script-checkout',
      machineId: SCRIPT_MACHINE.id, rootPath: '/workspace/project' },
      selection: { kind: 'named', name: 'build release' }, choice: { kind: 'primary' } };
    return { ...base, actionId: 'projects.script.run', actionArgs, status: 'open',
      summary: buildApprovalPreviewSummary(getActionSpec('projects.script.run'), actionArgs),
      executionOriginV1: origin('projects.script.run') } as ApprovalRequest;
  }
  // An assistant answers a waiting question for the person, or only declines it: the question itself is on the card.
  if (scene === 'questionDeclined' || scene === 'questionAnswered') {
    const actionArgs = { sessionId: SESSION_ID, requestId: 'dev-price-question', requestCreatedAt: 1,
      ...(scene === 'questionAnswered' ? { decision: 'approve', answers: [{ questionId: 'price', values: ['24'] }] } : { decision: 'reject' }) };
    const summary = buildApprovalPreviewSummary(getActionSpec('session.user_action.answer'), actionArgs);
    return { ...base, actionId: 'session.user_action.answer', actionArgs, status: 'open', summary,
      preview: { actionId: 'session.user_action.answer', actionArgs, summary, sessionQuestions: { questions: [
        { answerKey: 'price', question: 'What should the glazed mug cost in the spring sale?',
          choices: [{ value: '24', label: '24 euros' }, { value: '28', label: '28 euros' }] }] } },
      executionOriginV1: origin('session.user_action.answer') } as ApprovalRequest;
  }
  // An Agent's managed Create; `acquire` carries the reviewed sign-in effect, `acquireWithoutSignIn` is an older preview.
  if (scene === 'acquire' || scene === 'acquireWithoutSignIn') {
    const actionArgs = { selection: { kind: 'one-off', homeId: scope.serverId, launch: {
      provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1, name: 'Build box', choices: {} },
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }, enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' } };
    const summary = buildApprovalPreviewSummary(getActionSpec('machines.managed.acquire'), actionArgs);
    return { ...base, actionId: 'machines.managed.acquire', actionArgs, status: 'open', summary,
      preview: { actionId: 'machines.managed.acquire', actionArgs, summary,
        ...(scene === 'acquire' ? { accountSignIn: 'requester_confirms' } : {}) },
      executionOriginV1: origin('machines.managed.acquire') } as ApprovalRequest;
  }
  const fieldScenes = {
    names: { actionId: 'artifact.delete', actionArgs: {
      artifactId: 'pricing-page-copy-notes', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
    } },
    choices: { actionId: 'artifact.list', actionArgs: { sort: 'updated_desc' } },
    clear: { actionId: 'artifact.folder.set', actionArgs: {
      artifactId: 'pricing-page-copy-notes', folderId: null, expectedRevision: 1,
    } },
    technical: { actionId: 'browser.view.open', actionArgs: {
      commandId: 'open-pricing', browserSessionId: 'pricing', viewId: 'pricing-view', kind: 'openView',
      platform: 'web', focus: true, target: { targetId: 'pricing-page', kind: 'externalUrl', url: PAGE },
    } },
    translated: { actionId: 'artifact.public_link.create', actionArgs: { artifactId: 'pricing-page-copy-notes' } },
    // An Agent asks to sign a device out: the row names it from the signed-in person's own device list.
    device: { actionId: 'account.signIns.revoke', actionArgs: { signInId: 'dev-signed-in-device' } },
    // A setting key no declaration names: the exact key, in the code face.
    code: { actionId: 'settings.get', actionArgs: { anchor: 'experiments.transcriptDucking' } },
    // An Agent asks to run its Session under an approval profile, or to drop it (VC 64): the profile is the permission fact.
    profile: { actionId: 'session.approval_profile.set', actionArgs: {
      sessionId: SESSION_ID, serverId: scope.serverId, expectedMetadataRevision: 1, approvalProfileId: READ_ONLY_APPROVAL_PROFILE_ID,
    } },
    profileDetach: { actionId: 'session.approval_profile.set', actionArgs: {
      sessionId: SESSION_ID, serverId: scope.serverId, expectedMetadataRevision: 1, approvalProfileId: null,
    } },
    // A child Session on this Home: the placement Home waits in Technical details, the profile leads.
    spawnHere: { actionId: 'session.spawn_new', actionArgs: {
      executionTarget: { serverId: scope.serverId, machineId: SCRIPT_MACHINE.id },
      directory: { kind: 'path', path: '/workspace/project' }, title: 'Release notes check',
      // The Agent the real session.spawn_new producer always sends; without it Approve stays off.
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      approvalProfileId: READ_ONLY_APPROVAL_PROFILE_ID,
    } },
    // The same request missing its Agent: the card says why Approve is off without opening Details (VC p342).
    spawnNoAgent: { actionId: 'session.spawn_new', actionArgs: {
      executionTarget: { serverId: scope.serverId, machineId: SCRIPT_MACHINE.id },
      directory: { kind: 'path', path: '/workspace/project' }, title: 'Release notes check',
      approvalProfileId: READ_ONLY_APPROVAL_PROFILE_ID,
    } },
    // An Agent hands a task to another Agent: which Agent, under which rules, before Details is opened.
    delegate: { actionId: 'subagents.delegate.start', actionArgs: {
      sessionId: SESSION_ID, backendTargetKeys: ['agent:happier.agent.claude/claude'], permissionMode: 'read_only', runClass: 'bounded',
      ioMode: 'request_response', retentionPolicy: 'ephemeral', approvalProfileId: READ_ONLY_APPROVAL_PROFILE_ID,
      instructions: 'Read the release notes and list every claim the changelog does not support.',
    } },
  } as const;
  if (scene in fieldScenes) {
    const fields = fieldScenes[scene as keyof typeof fieldScenes];
    return { ...base, ...fields, summary: buildApprovalPreviewSummary(getActionSpec(fields.actionId), fields.actionArgs), status: 'open',
      // An agent Session's request carries the Machine it runs on, as the real producer records it.
      executionOriginV1: { ...origin(fields.actionId), ...(scene === 'spawnHere' || scene === 'spawnNoAgent' || scene === 'delegate' ? {
        machineId: SCRIPT_MACHINE.id,
        // A replayed request also names the Home by its portable identity, so this device can route the decision there.
        ...(getServerProfileById(scope.serverId)?.serverIdentityId ? { serverIdentityId: getServerProfileById(scope.serverId)!.serverIdentityId } : {}),
      } : {}) } } as ApprovalRequest;
  }
  const open = {
    ...base,
    executionOriginV1: origin('browser.workspace.open'),
    actionId: 'browser.workspace.open',
    summary: 'Open en.wikipedia.org in the Browser',
    actionArgs: {
      scopeId: SESSION_ID,
      commandId: 'open-price-point',
      target: { kind: 'externalUrl', targetId: 'price-point', url: PAGE },
    },
  };
  if (scene === 'open') return { ...open, status: 'open' } as ApprovalRequest;
  if (scene === 'failed')
    return {
      ...open,
      status: 'failed',
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: {
        executedAtMs: 3,
        ok: false,
        errorCode: 'runtime_action_disabled',
        error: 'runtime_action_disabled:browser:browser_view_unavailable',
      },
    } as ApprovalRequest;
  return {
    ...base,
    status: 'open',
    executionOriginV1: origin('artifact.public_link.create'),
    actionId: 'artifact.public_link.create',
    summary: 'Share Pricing page copy notes by public link',
    actionArgs: {
      artifactId: 'pricing-page-copy-notes',
      expiresAt: 1795400000000,
      maxUses: 50,
      isConsentRequired: true,
      networkOff: false,
      preserveExisting: true,
      audience: 'anonymous',
    },
  } as ApprovalRequest;
}

/**
 * An Agent's approved `machines.list` at its call, settled with each receipt the record can carry: the result held
 * for a person-stopped Session, not sent to a deleted one, of unknown outcome, and delivered (quiet).
 */
function deliveryRequests(scope: ServerAccountScope): readonly OpenApprovalAttentionArtifactForSession[] {
  const actionArgs = {};
  const settled = (id: string, delivery: unknown): OpenApprovalAttentionArtifactForSession => {
    const approval = {
      v: 2, createdAtMs: 1, updatedAtMs: 4, requestedSurface: 'agent', createdBy: { surface: 'agent', sessionId: SESSION_ID },
      origin: { kind: 'transcript_tool_call', sessionId: SESSION_ID, toolCallId: `dev-call-${id}` },
      actionId: 'machines.list', actionArgs, summary: buildApprovalPreviewSummary(getActionSpec('machines.list'), actionArgs),
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
        caller: { kind: 'session', sessionId: SESSION_ID, starterDepth: 0, turnDepth: 0 },
        accountId: scope.accountId, serverId: scope.serverId, sessionId: SESSION_ID,
        actionId: 'machines.list', requestId: `dev-approval-card-delivery-${id}` },
      status: 'executed', decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 3, ok: true, result: { machines: [] } },
      delivery,
    } as unknown as ApprovalRequest;
    return { artifact: { ...createInboxApprovalArtifactFixture({ id: `dev-approval-card-delivery-${id}`,
      serverId: scope.serverId, actionId: approval.actionId, title: approval.summary }),
      header: buildApprovalRequestArtifactHeaderV1(approval) }, approval };
  };
  return [
    settled('held', { status: 'held', localId: 'approval-result:dev-held', code: 'session_input_target_unavailable',
      failureCause: { phase: 'session.message.send', errorClass: 'Error', errorCode: 'held_by_person', httpStatus: null } }),
    settled('not-sent', { status: 'rejected', code: 'session_input_target_unavailable', effectAttempted: false,
      failureCause: { phase: 'approval.result.delivery', errorClass: 'Error', errorCode: 'session_input_target_unavailable', httpStatus: null } }),
    settled('unsure', { status: 'outcomeUnknown', localId: 'approval-result:dev-unsure', code: 'session_input_settlement_outcome_unknown' }),
    settled('delivered', { status: 'accepted', localId: 'approval-result:dev-delivered' }),
  ];
}

/**
 * What the App that answered leaves undone when it is closed right after the press: approved and never started, still
 * running there, and finished or declined without a word on whether the Session was told. `atCall` false: no tool call asked.
 */
function leftBehindRequests(scope: ServerAccountScope, atCall: boolean): readonly OpenApprovalAttentionArtifactForSession[] {
  const serverIdentityId = getServerProfileById(scope.serverId)?.serverIdentityId;
  const left = (id: string, state: Readonly<Record<string, unknown>>): OpenApprovalAttentionArtifactForSession => {
    const actionId = 'artifact.folder.set';
    const actionArgs = { artifactId: 'pricing-page-copy-notes', folderId: null, expectedRevision: 1 };
    const approval = {
      v: 2, createdAtMs: 1, updatedAtMs: 4, requestedSurface: 'agent', createdBy: { surface: 'agent', sessionId: SESSION_ID },
      ...(atCall ? { origin: { kind: 'transcript_tool_call', sessionId: SESSION_ID, toolCallId: `dev-call-${id}` } } : {}),
      approval: { flow: 'deferred', result: 'optional' },
      actionId, actionArgs, summary: buildApprovalPreviewSummary(getActionSpec(actionId), actionArgs),
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
        caller: { kind: 'session', sessionId: SESSION_ID, starterDepth: 0, turnDepth: 0 },
        accountId: scope.accountId, serverId: scope.serverId, ...(serverIdentityId ? { serverIdentityId } : {}), sessionId: SESSION_ID,
        actionId, requestId: `dev-approval-card-left-${id}` },
      decision: { kind: 'approve', decidedAtMs: 2 }, ...state,
    } as unknown as ApprovalRequest;
    return { artifact: { ...createInboxApprovalArtifactFixture({ id: `dev-approval-card-left-${id}`,
      serverId: scope.serverId, actionId: approval.actionId, title: approval.summary }),
      header: buildApprovalRequestArtifactHeaderV1(approval) }, approval };
  };
  return [
    left('not-started', { status: 'approved' }),
    ...(atCall ? [left('running', { status: 'executing' })] : []),
    left('finished', { status: 'executed', execution: { executedAtMs: 3, ok: true, result: {} } }),
    left('declined', { status: 'rejected', decision: { kind: 'reject', decidedAtMs: 2 } }),
  ];
}

/** With the Team and the guest these are the twenty readers Home names at most. */
const MANY_READERS = ['Ada Lind', 'Ben Okafor', 'Clara Voss', 'Daniel Reyes', 'Emma Sato', 'Felix Braun', 'Greta Holm', 'Hugo Martin', 'Ida Berg',
  'Jonas Weber', 'Kira Novak', 'Leo Rossi', 'Mara Silva', 'Noah Klein', 'Olga Petrova', 'Paul Dubois', 'Rosa Marin', 'Sam Taylor'];

/** The tray's requests: one per scene, for `earlierFailures` two settled failures above a waiting one, for `several` four waiting. */
function sceneRequests(scene: ApprovalCardScene, scope: ServerAccountScope): readonly OpenApprovalAttentionArtifactForSession[] {
  const entry = (id: string, approval: ApprovalRequest): OpenApprovalAttentionArtifactForSession => ({
    artifact: { ...createInboxApprovalArtifactFixture({ id: `dev-approval-card-${id}`,
      serverId: scope.serverId, actionId: approval.actionId, title: approval.summary }),
      header: buildApprovalRequestArtifactHeaderV1(approval) },
    approval,
  });
  if (scene === 'question') return [];
  if (scene === 'inApp' || scene === 'inAppNotRun') {
    // A plugin Action that runs in one of the person's open Apps: the card names that App before they decide.
    const approval = TargetActionApprovalRequestV1Schema.parse({
      v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'agent', sessionId: SESSION_ID }, requestedSurface: 'agent',
      qualifiedActionId: 'happier.database/actions/ui/navigate', summary: 'Navigate database workbench', secretInputPaths: [],
      input: { address: { mountId: 'orders-workbench' }, mode: 'data', relation: { schema: 'public', name: 'orders' } },
      approvalInputCustody: 'live_only', answeringApp: { id: 'dev-app', deviceLabel: 'Chrome on Studio Mac' },
      sourceCustody: { kind: 'development', registeredRootId: 'dev-root' },
      policyFingerprint: 'b'.repeat(64), subjectFingerprint: 'a'.repeat(64),
      ...(scene === 'inApp' ? {} : { status: 'failed', updatedAtMs: 3, decision: { kind: 'approve', decidedAtMs: 2 },
        execution: { executedAtMs: 3, ok: false, effectAttempted: false, errorCode: 'client_not_available', error: 'client_not_available' } }),
    });
    return [{ artifact: { ...createInboxApprovalArtifactFixture({ id: `dev-approval-card-${scene}`, serverId: scope.serverId,
      actionId: 'action.invoke', title: approval.summary }), header: buildTargetActionApprovalArtifactHeaderV1(approval) },
      approval }];
  }
  if (scene === 'designPictures' || scene === 'designPicturesCounted' || scene === 'designPicturesMany') {
    // Pictures of what was built, about to be kept with a design that more people can open than the Session.
    const many = scene === 'designPicturesMany';
    const approval: TargetActionApprovalRequestV1 = { ...TargetActionApprovalRequestV1Schema.parse({
      v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'agent', sessionId: SESSION_ID }, requestedSurface: 'agent',
      qualifiedActionId: 'happier.design/actions/built/save', summary: 'Save what was built', secretInputPaths: [], input: {}, inputFields: [],
      sourceCustody: { kind: 'development', registeredRootId: 'dev-root' },
      policyFingerprint: 'b'.repeat(64), subjectFingerprint: 'a'.repeat(64),
    }), designBuildReview: {
      designTitle: 'Breakfast mug', buildNumber: 1, pictureCount: 2, sizeNames: ['Desktop', 'Mobile'], readerCount: many ? 150 : scene === 'designPicturesCounted' ? 4 : 2,
      // Some readers the person who asks may not see by name: they are only counted.
      readers: scene === 'designPicturesCounted' ? [{ kind: 'person', name: 'Ada Lind' }, { kind: 'team', name: 'Little Kiln', memberCount: 6 },
        { kind: 'person', name: null, memberCount: 1 }, { kind: 'team', name: null, memberCount: 4 }]
        : [{ kind: 'team', name: 'Little Kiln', memberCount: 6 }, { kind: 'guest', name: 'Mia Berger' },
          ...(many ? MANY_READERS.map(name => ({ kind: 'person' as const, name })) : [])],
    } };
    return [{ artifact: { ...createInboxApprovalArtifactFixture({ id: `dev-approval-card-${scene}`, serverId: scope.serverId,
      actionId: 'action.invoke', title: approval.summary }), header: buildTargetActionApprovalArtifactHeaderV1(approval) }, approval }];
  }
  if (scene === 'channelAnswer' || scene === 'channelAnswerNotSent') {
    const [approval] = scene === 'channelAnswer' ? CHANNEL_ANSWER_REQUESTS.waiting : CHANNEL_ANSWER_REQUESTS.notSent;
    return [{ artifact: { ...createInboxApprovalArtifactFixture({ id: `dev-approval-card-${scene}`, serverId: scope.serverId,
      actionId: 'action.invoke', title: approval.summary }), header: buildTargetActionApprovalArtifactHeaderV1(approval) },
      approval }];
  }
  if (scene === 'delivery') return deliveryRequests(scope);
  if (scene === 'leftBehind') return leftBehindRequests(scope, true);
  if (scene === 'leftBehindTray') return leftBehindRequests(scope, false);
  if (scene === 'leftBehindWaiting') return [...leftBehindRequests(scope, false), entry('open', sceneApproval('open', scope))];
  if (scene === 'several') return (['projectCommand', 'open', 'choices', 'profile'] as const).map(name => entry(name, sceneApproval(name, scope)));
  if (scene !== 'earlierFailures') return [entry(scene, sceneApproval(scene, scope))];
  const notRun = {
    ...sceneApproval('facts', scope),
    status: 'failed',
    decision: { kind: 'approve', decidedAtMs: 2 },
    execution: { executedAtMs: 3, ok: false, errorCode: 'approval_stale', error: 'approval_stale' },
  } as ApprovalRequest;
  return [entry('failed', sceneApproval('failed', scope)), entry('not-run', notRun), entry('open', sceneApproval('open', scope))];
}

function useSpecimenTranscriptSource(agentState: AgentState | null): SessionTranscriptSource {
  const router = useRouter();
  return React.useMemo(
    () => ({
      ...createReadOnlySessionTranscriptSource({
        sessionId: SESSION_ID,
        messages: [],
        agentState,
        metadata: null,
        reducerState: null,
        interaction: { canSendMessages: true, canApprovePermissions: true },
        // Decisions go nowhere: the specimen shows the card, it never answers a real request.
        actions: {
          respondToPermission: async () => {},
          answerUserAction: async () => {},
          abort: async () => {},
          submitMessage: async () => {},
        },
      }),
      navigate: (route: string) => router.push(route as Href),
    }),
    [agentState, router],
  );
}

/**
 * Dev-only: the composer's approval tray at the foot of the page, as a phone shows it, drawn by the real tray and the
 * real approval card. `scene=open` a waiting Browser open, `facts` a request with a longer list of facts, `failed` an
 * approved Browser open whose effect was refused, `earlierFailures` two settled failures folded above a waiting request, `several` four waiting requests,
 * `leftBehind…` answered requests whose App was closed right after the press: at their call, in the tray, and beside a waiting one,
 * `deletedComputer` an open Run request with a deleted computer, `startingComputer` an approved Run while its computer starts,
 * `workflowReason…` a Workflow's request and where its approval profile came from (`Viewer` is not the Run's owner). `room` is the height the composer leaves the tray.
 */
export function ApprovalCardSpecimen(
  props: Readonly<{ scene: ApprovalCardScene; roomPx: number }>,
) {
  const scope = useActiveServerAccountScope() ?? SIGNED_OUT_SCOPE;
  const { height: windowHeight } = useWindowDimensions();
  const source = useSpecimenTranscriptSource(props.scene === 'question' ? QUESTION_AGENT_STATE : null);
  React.useEffect(() => {
    if (!['projectCommand', 'spawnHere', 'spawnNoAgent', 'delegate'].includes(props.scene) && !readPolicyDefaultsScene(props.scene, scope.serverId)) return;
    const machines = Object.values(storage.getState().machines);
    void publishMachineInventoryForTest(scope, [...machines.filter(machine => machine.id !== SCRIPT_MACHINE.id), SCRIPT_MACHINE]);
  }, [props.scene, scope]);
  // The Home's own list replaces this one when it arrives; the scene's computer then comes back.
  const hasRunComputer = storage(state => {
    const computer = state.machines[RUN_COMPUTER.id];
    return computer !== undefined && (computer.revokedAt === 2) === (props.scene === 'deletedComputer');
  });
  React.useEffect(() => {
    if (hasRunComputer || props.scene !== 'deletedComputer' && props.scene !== 'startingComputer') return;
    const machines = Object.values(storage.getState().machines).filter(machine => machine.id !== RUN_COMPUTER.id);
    const computer = props.scene === 'deletedComputer' ? { ...RUN_COMPUTER, revokedAt: 2 }
      : { ...RUN_COMPUTER, managedInputRuntime: { state: 'starting', nativeReady: false, wakeState: 'starting' } } as const;
    void publishMachineInventoryForTest(scope, [...machines, computer]);
  }, [props.scene, scope, hasRunComputer]);
  React.useEffect(() => {
    // The Project reads by the label the person gave it, beside the Account's own Projects.
    if (!props.scene.startsWith('project') || props.scene === 'projectCommand') return;
    const current = readCurrentProjectAccountRows(storage.getState());
    const organization = { key: { kind: 'project-organization' as const, serverId: scope.serverId, projectKey: PROFILE_PROJECT_KEY },
      revision: 1, value: { label: PROFILE_PROJECT_LABEL } };
    if (!current) {
      applyProjectAccountRowsFixture(storage, { organizations: [organization] });
      return;
    }
    storage.getState().applyProjectAccountRowsForScope(scope, { ...current, organizations: [
      ...current.organizations.filter(row => row.key.projectKey !== PROFILE_PROJECT_KEY), organization] });
  }, [props.scene, scope]);
  React.useEffect(() => {
    // `workflowReasonUnnamed` leaves its Run unread, as on a device that can't open it.
    if (REASON_SOURCES[props.scene] === undefined || props.scene === 'workflowReasonUnnamed') return;
    storage.getState().applyWorkflowRunListPage({ windowId: 'account:dev-approval-card', mode: 'replace', nextCursor: null, metadataByRunId: {},
      runs: [createWorkflowRunSummaryFixture({ id: REASON_RUN_ID, state: 'running',
        ownerAccountId: props.scene === 'workflowReasonViewer' ? 'dev-other-account' : scope.accountId,
        origin: { kind: 'automation', automationId: 'dev-automation', cause: { kind: 'conversation',
          triggerId: AutomationTriggerIdSchema.parse('dev-trigger'),
          occurrenceKey: AutomationOccurrenceKeyV1Schema.parse('0IOh28L_w40UwLLSnTFvsxJ3cCYhzcMw5wtLlTiupfs'), occurredAt: 1_800_000_000_000 } } })] });
  }, [props.scene, scope]);
  const requests = React.useMemo<
    readonly OpenApprovalAttentionArtifactForSession[]
  >(
    () =>
      sceneRequests(props.scene, scope),
    [props.scene, scope],
  );
  const principalNames = React.useMemo(() => ({ serverId: scope.serverId, names: POLICY_PRINCIPAL_NAMES }), [scope]);
  return (
    <View style={styles.page} testID="dev-approval-card">
      <View style={styles.tray}>
        <SharePrincipalNamesContext.Provider value={principalNames}>
        <SessionTranscriptSourceProvider source={source}>
          {props.scene === 'delivery' || props.scene === 'leftBehind' || props.scene === 'startingComputer' || props.scene === 'inAppNotRun' || props.scene.endsWith('Settled') ? (
            // Settled requests live at their call in the transcript, not in the tray: the row's own inline card.
            <View style={styles.transcriptCards}>
              {requests.map((request) => (
                <ApprovalPromptCard key={request.artifact.id} chrome="inline" artifact={request.artifact}
                  approval={request.approval} sessionId={SESSION_ID} canApprovePermissions />
              ))}
            </View>
          ) : <AgentInputPermissionRequests
            sessionId={SESSION_ID}
            permissionRequests={NO_PERMISSIONS}
            questionRequests={props.scene === 'question' ? QUESTION_REQUESTS : undefined}
            approvalRequests={requests}
            permissionLocationsById={NO_LOCATIONS}
            approvalLocationsByArtifactId={NO_LOCATIONS}
            metadata={null}
            canApprovePermissions
            maxHeightPx={props.roomPx}
            // As the composer passes it: what the page leaves the tray to grow into so a decision stays whole. The
            // specimen has no input row beneath the tray, so that is the window's height.
            maxHeightCeilingPx={windowHeight}
            onContentSizeChange={noop}
            onLayout={noop}
            onScroll={noop}
          />}
        </SessionTranscriptSourceProvider>
        </SharePrincipalNamesContext.Provider>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: theme.colors.background.canvas,
    padding: theme.space.s16,
  },
  transcriptCards: {
    gap: theme.space.s16,
  },
  tray: {
    width: '100%',
    maxWidth: PAGE_LIST_METRICS.columnMaxWidthPx.reading,
    alignSelf: 'center',
    paddingHorizontal: theme.space.s8,
  },
}));
