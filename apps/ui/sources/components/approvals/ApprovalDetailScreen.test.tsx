import { createApprovedSecondOpinionFixture } from '@/dev/testkit/fixtures/approvedSecondOpinionFixture';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { parseToken } from '@/utils/auth/parseToken';
import { createOtherComputerSignInTokenForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import { RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { resolveManagedMachineRuntimeV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import {
  approvalArtifactBodyMatchesHeaderV1,
  buildApprovalRequestArtifactHeaderV1,
  buildTargetActionApprovalArtifactHeaderV1} from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import {
  TargetActionApprovalRequestV1Schema} from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import {
  ApprovalRequestV2Schema,
  HistoricalPublishApprovalRequestV2Schema,
  type ApprovalRequestV1,
  type ApprovalRequestV2} from '@happier-dev/protocol/approvals/approvalRequestV1';
import {
  computeWorkspaceSyncPolicyDigest,
  WorkspaceSyncConflictResolutionResultV1Schema,
} from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import {
  type HandoffTargetApprovalConsequenceV1} from '@happier-dev/protocol/sessions/control/handoff/handoffTargetReplacementApprovalV1';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import { ACCOUNT_SETTINGS } from '@/components/settings/account/accountSettings';
import { createWorkflowPublicationApprovalArtifact } from '@/dev/testkit/fixtures/workflowPublicationApprovalFixture';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { normalizePlainMachineRow } from '@/sync/domains/machines/normalizePlainMachineRow';
import { createLockedEncryptedSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { renderScreen as renderUiScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup, createRootLayoutFeaturesResponse, createDeferred } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createAgentApprovalRequest } from '@/dev/testkit/harness/approvalInbox';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { encodePlainArtifactStoredContent, decodePlainArtifactStoredContent, ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ACTION_OPERATION_RPC_METHODS_V2, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { Artifact, DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { buildApprovalRequesterConfirmationV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SavedSecretCatalogEntryV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import type { ComputerTargetPickerModal } from '@/components/computer/showComputerTargetPicker';
import type { SavedSecretPickerModal } from '@/components/ui/forms/valueRefs/SavedSecretPickerModal';
import { projectTargetActionApprovalInvocationV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';
import { SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { createTriageSelectedPrStartApprovalInput } from '../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support';

/** The value beside a facts row's key (the shared approval fields draw label then value). */
type FactNode = { props: { children?: unknown } };
function factValue(host: { findAll: (predicate: (node: FactNode) => boolean) => FactNode[] } | null | undefined): unknown {
    return host?.findAll((node) => typeof node.props.children === 'string').at(-1)?.props.children;
}


vi.mock('socket.io-client', async importOriginal =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const loadActivitySpinner = async () =>
  (await import('@/components/ui/feedback/ActivitySpinner')).ActivitySpinner;

/** Text actually rendered by the real rows and their structured-value children. */
function readRenderedText(
  screen: Awaited<ReturnType<typeof renderScreen>>,
): string {
  return screen.getTextContent();
}

/**
 * The real Item owns rendering element-valued subtitles inside this screen.
 */
async function readRenderedTextWithRowContent(
  screen: Awaited<ReturnType<typeof renderScreen>>,
): Promise<string> {
  return readRenderedText(screen);
}

describe('approval field semantics shared by card and page', () => {
  it.each(['card', 'page'] as const)(
    'preserves principal kinds, ids and arbitrary JSON in the %s',
    async (anatomy) => {
      const { describeApprovalActionFields } =
        await import('./approvalFieldValues');
      const { ActionApprovalFieldsCard, ApprovalTechnicalDetails } =
        await import('./ActionApprovalFieldsCard');
      for (const kind of ['account', 'team', 'group']) {
        const principal = {
          kind,
          ...(kind === 'group' ? { teamId: 'team-1' } : {}),
          [`${kind}Id`]: 'session-1',
        };
        const screen = await renderScreen(
          <ActionApprovalFieldsCard
            anatomy={anatomy}
            serverId="ui-A"
            presentation={describeApprovalActionFields({
              actionId: 'machines.access.grant.set',
              actionArgs: {
                serverId: 'ui-A',
                machineId: 'machine',
                principal,
                level: 'view',
              },
            })}
          />,
        );
        // An unresolved principal is unavailable in the readable summary. Its exact
        // submitted identity remains in Technical details alongside the other IDs.
        await waitForHomeGovernance(() => expect(readRenderedText(screen)).not.toContain(t('common.loading')));
        const text = await readRenderedTextWithRowContent(screen);
        const literal = JSON.stringify(principal);
        expect(screen.findByType(ApprovalTechnicalDetails).props.lines).toContainEqual(
          expect.objectContaining({ key: 'principal', value: literal }),
        );
        expect(text).toContain('—');
        expect(text).not.toContain(literal);
        expect(text).not.toContain('Kind');
        await screen.unmount();
      }
      const value = {
        kind: 'session',
        sessionId: 'session-1',
        empty: '',
        absent: null,
      };
      const screen = await renderScreen(
        <ActionApprovalFieldsCard
          anatomy={anatomy}
          serverId="ui-A"
          presentation={describeApprovalActionFields({
            actionId: 'settings.set',
            actionArgs: { anchor: 'example', value },
          })}
        />,
      );
      const text = await readRenderedTextWithRowContent(screen);
      for (const entry of [
        'Kind Session',
        'Session id session-1',
        'Empty ""',
      ])
        expect(text).toContain(entry);
      // An unset (`null`) member reads under Technical details, like an empty list or object.
      expect(text).not.toContain('Absent null');
      expect(text).not.toContain(JSON.stringify(value));
    },
  );
  it.each(['card', 'page'] as const)(
    'names only the typed Voice target on its own Home in the %s',
    async (anatomy) => {
      const { describeApprovalActionFields } =
        await import('./approvalFieldValues');
      const { ActionApprovalFieldsCard } =
        await import('./ActionApprovalFieldsCard');
      const previous = sessionFixturesByServerId;
      sessionFixturesByServerId = {
        ...previous,
        'other-home': {
          'voice-session': createSessionFixture({
            id: 'voice-session',
            encryptionMode: 'plain',
            encryptedContentAvailability: 'ready',
            metadata: {
              name: 'Voice target elsewhere',
              path: '/repo',
              host: 'example.test',
            },
          }),
        },
      };
      try {
        await prepareApprovalFixture();
        const targetHomeId = homeIds['other-home'];
        if (!targetHomeId) throw new Error('Expected the typed Voice target Home fixture');
        const screen = await renderScreen(
          <ActionApprovalFieldsCard
            anatomy={anatomy}
            serverId="ui-A"
            presentation={describeApprovalActionFields({
              actionId: 'ui.voice_global.start',
              actionArgs: {
                target: {
                  kind: 'session',
                  sessionAddress: {
                    serverId: targetHomeId,
                    sessionId: 'voice-session',
                  },
                },
                expectedAttempt: null,
              },
            })}
          />,
        );
        expect(readRenderedText(screen)).toContain('Voice target elsewhere');
        expect(readRenderedText(screen)).not.toContain('voice-session');
      } finally {
        sessionFixturesByServerId = previous;
      }
    },
  );
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const backSpy = vi.fn();
const pushSpy = vi.fn();
const dismissToSpy = vi.fn();
let approvalHomeFixture: {
  kind: 'resolved' | 'missing';
  serverIdentityId: string;
  profile?: { id: string; serverIdentityId: string; name: string; serverUrl?: string };
} = {
  kind: 'resolved',
  serverIdentityId: 'srv_approval_home_a',
  profile: { id: 'ui-A', serverIdentityId: 'srv_approval_home_a', name: '' },
};
let modalConfirmResult = true;
const defaultApprovalArtifactBody = {
  v: 1 as const,
  status: 'open' as const,
  createdAtMs: 1,
  updatedAtMs: 1,
  createdBy: {
    surface: 'agent' as const,
    agentId: 'codex',
    sessionId: 'session-1',
  },
  actionId: SESSION_USER_ACTION_ANSWER_ACTION_ID_V1,
  actionArgs: {
    sessionId: 'session-1',
    requestId: 'ask-1',
    answers: [{ question: 'Continue?', values: ['Yes'] }],
  },
  summary: 'Approve answering the user',
  preview: {
    kind: 'user_action',
    summary: 'Agent wants to answer the pending question',
  },
};

function createApprovalArtifact(serverId?: string) {
  return {
    id: 'artifact-1',
    header: {
      v: 1,
      kind: 'approval_request.v1',
      title: 'Approve answering the user',
      approvalStatus: 'open',
      actionId: 'session.user_action.answer',
      sessionId: 'session-1',
      sessions: ['session-1'],
    },
    body: JSON.stringify({
      ...defaultApprovalArtifactBody,
      ...(serverId ? { serverId } : {}),
    }),
  };
}

async function prepareComputerAgentFixture() {
  await prepareApprovalFixture();
  const session = storage.getState().sessions['session-1'];
  if (!session?.metadata) throw new Error('Expected the Computer caller Session');
  installSessionActionFixture({ homes, storage, serverId: account.serverId,
    session: { ...session, metadata: { ...session.metadata, machineId: 'machine-2' } } });
  await answerExternalActionAccountForHome(homes, account.serverId, {
    actionId: 'computer.target.get', machineId: 'machine-2', installationId: 'computer-installation', tokenEpoch: 0,
    execute: (_input, context) => {
      expect(context.invocation).toMatchObject({ surface: 'agent', authority: 'account_automation',
        caller: { kind: 'host' }, defaultSessionId: 'session-1' });
      return { consentGranted: false, sourceId: 'computer:1',
        selectedTarget: { kind: 'window', displayId: ':77', pid: 123, windowId: 456 },
        approvalDisplay: { machineDisplayName: 'Workstation one', requiresTargetSelection: false,
          target: { kind: 'window', title: 'Sign in to Lumen' } } };
    },
  });
}

/** A durable rendering fixture has completed the empty automatic-check selection before its effect. */
function approvedFixtureLifecycle(body: string, decidedAtMs: number) {
  const request = ApprovalRequestV2Schema.parse(JSON.parse(body));
  expect(request.automaticChecks?.selected ?? []).toEqual([]);
  const decision = { kind: 'approve' as const, decidedAtMs, authority: 'present_user' as const, decidingAccountId: 'account-1' };
  return { decision, ...(request.automaticChecks ? { automaticChecks: {
    ...request.automaticChecks, phase: 'passed' as const, humanDecision: decision,
  } } : {}) };
}

function settleApprovalAtDaemon(artifact: Readonly<{ id: string; body: string }>) {
  const request = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
  const settledAtMs = request.updatedAtMs + 1;
  const settled = ApprovalRequestV2Schema.parse({ ...request, status: 'approved', updatedAtMs: settledAtMs,
    ...approvedFixtureLifecycle(artifact.body, settledAtMs) });
  remoteArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) };
  daemonReply = { ok: true, result: { status: 'approved' } };
}

async function createBuiltInApprovalArtifact(
  input: Readonly<{
    actionId: ApprovalRequestV2['actionId'];
    actionArgs: ApprovalRequestV2['actionArgs'];
    summary: string;
    preview?: unknown;
    serverId?: string;
    executedResult?: unknown;
    sourceSessionId?: string;
    externalActionTarget?: ActionExecutorContext['externalActionTarget'];
  }>,
) {
  await prepareApprovalFixture();
  if (input.actionId === 'deployments.bindings.set' || input.actionId === 'deployments.deploy') {
    const environmentId = typeof (input.actionArgs as { environmentId?: unknown })?.environmentId === 'string'
      ? (input.actionArgs as { environmentId: string }).environmentId : null;
    if (environmentId) {
      const { DeploymentEnvironmentGetResultV1Schema } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
      const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
      // Approval creation reads the Environment header to resolve its approval scope.
      homes.answer(account.serverId, `GET /v1/deployments/environments/${environmentId}`, {
        body: DeploymentEnvironmentGetResultV1Schema.parse({ ok: true, targetLinks: [],
          environment: createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: account.serverId,
            owner: { kind: 'account', accountId: 'account-1' } }) }),
      });
    }
  }
  if (input.actionId === 'machines.presets.archive') {
    const { MachinePresetActionInputSchemasV1, machinePresetActionEndpointPathV1 } = await import('@happier-dev/protocol/machines/managed/machinePresetActionsV1');
    const { ManagedMachinePresetGetResultV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
    const target = MachinePresetActionInputSchemasV1['machines.presets.archive'].parse(input.actionArgs);
    // Archive preparation reads the actual preset before selecting its execution target.
    homes.answer(account.serverId, `POST ${machinePresetActionEndpointPathV1('machines.presets.get')}`, {
      body: ManagedMachinePresetGetResultV1Schema.parse({ kind: 'found', preset: {
        id: target.id, homeId: target.homeId, revision: target.expectedRevision,
        owner: { kind: 'account', accountId: 'account-1' }, contentEncryptionMode: 'plain', recipients: [],
        content: { t: 'plain', v: { v: 1, name: 'Preset', launch: {
          provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1, name: 'Guest', choices: {},
        } } },
      } }),
    });
  }
  if (input.actionId === 'computer.input' || input.actionId === 'computer.capture'
    || input.actionId === 'computer.target.select') await prepareComputerAgentFixture();
  let sourceContext: Pick<Parameters<typeof createAgentApprovalRequest>[0], 'defaultSessionId' | 'defaultSessionMachineId'> = {};
  if (input.sourceSessionId) {
    const { readDisplayMachineIdForSession } = await import('@/sync/ops/sessionMachineTarget');
    const sourceSession = storage.getState().sessions[input.sourceSessionId];
    if (!sourceSession) throw new Error('The source Session must be published before requesting approval');
    const machineId = readDisplayMachineIdForSession({ serverId: account.serverId,
      sessionId: sourceSession.id, metadata: sourceSession.metadata });
    sourceContext = { defaultSessionId: sourceSession.id,
      ...(machineId ? { defaultSessionMachineId: machineId } : {}) };
  }
  const producedId = await createAgentApprovalRequest({ serverId: account.serverId,
    actionId: input.actionId, actionInput: input.actionArgs, actionRequestId: 'request-built-in-1',
    ...sourceContext,
    ...(input.externalActionTarget ? { externalActionTarget: input.externalActionTarget } : {}) });
  const producedBody = homes.artifacts(account.serverId).readPlainBody(producedId);
  if (!producedBody) throw new Error('Expected the agent approval producer to store its request');
  const produced = ApprovalRequestV2Schema.parse(JSON.parse(producedBody));
  const request = ApprovalRequestV2Schema.parse({
    ...produced,
    status: input.executedResult === undefined ? 'open' : 'executed',
    updatedAtMs: input.executedResult === undefined ? produced.updatedAtMs : produced.createdAtMs + 2,
    summary: input.summary,
    ...(input.preview === undefined ? {} : { preview: input.preview }),
    ...(input.executedResult === undefined
      ? {}
      : {
          ...approvedFixtureLifecycle(producedBody, produced.createdAtMs + 1),
          execution: {
            executedAtMs: produced.createdAtMs + 2,
            ok: true as const,
            result: input.executedResult,
          },
        }),
  });
  prepared = false;
  return {
    id: 'artifact-1',
    fixtureHomeKey: input.serverId ?? 'server-cache',
    header: buildApprovalRequestArtifactHeaderV1(request),
    body: JSON.stringify(request),
  };
}

async function createCurrentApprovalArtifact(serverId = 'server-approval', options: Readonly<{ placedOnMachine?: true }> = {}) {
  await prepareApprovalFixture();
  const { actionId, actionArgs, summary } = defaultApprovalArtifactBody;
  const { sessionId, requestId, answers: [answer] } = actionArgs;
  const session = storage.getState().sessions[sessionId];
  if (!session) throw new Error('Expected the question Session on the approval Home');
  await publishApprovalSessionFixture({ ...session, agentState: { ...session.agentState, requests: {
    ...session.agentState?.requests,
    [requestId]: { kind: 'user_action', tool: 'AskUserQuestion', createdAt: 1,
      arguments: { questions: [{ question: answer.question }] } },
  } } }, resolveServerProfileScopeIdForIdentifier(account.serverId));
  return await createBuiltInApprovalArtifact({ actionId, actionArgs, summary,
    preview: defaultApprovalArtifactBody.preview, serverId,
    ...(options.placedOnMachine ? { sourceSessionId: 'session-1' } : {}) });
}

async function createSignedRequesterApprovalOrigin(
  actionId: ApprovalRequestV2['actionId'],
  input: unknown,
  requesterAccountId = 'account-1',
  creatorLocalServerId?: string,
) {
  await prepareApprovalFixture();
  // The source is another Account at the same Home. Capture its actual installed
  // credential before returning to the recipient's ordinary Account below.
  await account.restore({ accountId: 'bot-owner', currentAccount: true, serverIdentityId: 'srv_approval_home_a',
    machines: [exactApprovalMachine('bot-owner')] });
  const sourceSession = createSessionFixtures()['session-1'];
  const sourceMetadata = sourceSession.metadata;
  if (!sourceMetadata) throw new Error('Expected readable source Session metadata');
  installSessionActionFixture({ homes, storage, serverId: account.serverId,
    session: { ...sourceSession, serverId: account.serverId,
      metadata: { ...sourceMetadata, machineId: 'machine-exact', permissionMode: 'yolo' } } });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const { resolveInvocationAuthority } = await import('@happier-dev/protocol/actions/invocationAuthority');
  const source = await captureLazyActionAccountContext(account.serverId);
  const installationId = storage.getState().machines['machine-exact']?.installationId;
  if (!installationId) throw new Error('Expected the Home-published source installation');
  const caller = { kind: 'session' as const, sessionId: 'session-1', starterDepth: 0, turnDepth: 0 };
  const target = { kind: 'session' as const, sessionId: 'session-1' };
  const requestId = 'received-question';
  const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target, input });
  const installation = installationKeyPairFixture(new Uint8Array(32).fill(29));
  const actionRequestAttributionV1 = { requestRef: requestId,
    requester: { serverId: creatorLocalServerId ?? source.serverId, accountId: requesterAccountId },
    persona: { serverId: creatorLocalServerId ?? source.serverId, sessionId: 'session-1' }, origin: null };
  const context: ActionExecutorContext = {
    surface: 'agent', authority: resolveInvocationAuthority({ credential: source.credentialAuthorityKind, surface: 'agent' }),
    serverId: creatorLocalServerId ?? source.serverId, serverIdentityId: source.serverIdentityId,
    runtimeAccountId: source.accountId, actionRequestId: requestId, actionCaller: caller, defaultSessionId: 'session-1',
    callerPermissionMode: 'yolo', sessionInputSource: { sourceSessionId: 'session-1', sourceTurnId: 'turn-1', via: 'action' },
    actionRequestAttributionV1,
    externalActionTarget: target,
    externalActionExecutionAuthorization: { v: 1, token: 'signed-bot-source', binding: {
      serverIdentityId: source.serverIdentityId!, accountId: source.accountId, custodianAccountId: source.accountId,
      machineId: 'machine-exact', installationId, actionId, requestId, target,
      authentication: { kind: 'account', tokenEpoch: 0 },
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn-1', callerPermissionMode: 'yolo', requestId, actionRequestAttributionV1 },
      sessionActionSource: { machineId: 'machine-exact', installationId },
    } },
    signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
      actionId: args.actionId, target: args.target, input: args.input, privateKey: installation.secretKey,
      requesterConfirmation: args.requesterConfirmation, sessionTargetsV1: args.sessionTargetsV1 }),
  };
  const requesterConfirmation = buildApprovalRequesterConfirmationV1({ context, actionId, input });
  if (!requesterConfirmation) throw new Error('Expected the admitted requester confirmation');
  const executionOriginV1 = buildApprovalExecutionOriginV1({ actionId, input, context, targetSessionId: 'session-1', requesterConfirmation });
  if (!executionOriginV1) throw new Error('Expected the signed original Bot execution origin');
  source.assertCurrent();
  source.dispose();
  prepared = false;
  return { executionOriginV1, requesterConfirmation };
}

async function createRequesterTargetApprovalArtifact(requesterAccountId = 'account-1') {
  const base = TargetActionApprovalRequestV1Schema.parse(JSON.parse(createTargetActionApprovalArtifact().body));
  const invocation = projectTargetActionApprovalInvocationV1(base);
  if (!invocation) throw new Error('Expected the canonical contributed Action invocation');
  const signed = await createSignedRequesterApprovalOrigin(invocation.actionId, invocation.actionArgs, requesterAccountId);
  const request = await produceTargetApprovalRequest(base, signed);
  return { id: 'requester-target', ownerAccountId: 'bot-owner',
    header: buildTargetActionApprovalArtifactHeaderV1(request), body: JSON.stringify(request) };
}

async function captureApiApprovalProducer(actionId: ApprovalRequestV2['actionId'], input: unknown, grantedActionId: string = actionId) {
  await prepareApprovalFixture();
  await homes.requireActionApproval(account.serverId, actionId, 'api');
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const { ExternalActionApiTokenServerPrincipalV1Schema, ExternalActionExecutionAuthorizationV1Schema } =
    await import('@happier-dev/protocol/actions/externalActionApi');
  const source = await captureLazyActionAccountContext(account.serverId);
  const installationId = storage.getState().machines['machine-exact']?.installationId;
  if (!installationId) throw new Error('Expected the Home-published API installation');
  const target = { kind: 'session' as const, sessionId: 'session-1' };
  const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'request-1', target, input });
  const installation = installationKeyPairFixture(new Uint8Array(32).fill(29));
  // Home issuer and installed-key signing are external boundaries. Their admitted
  // principal is confined to this captured Account, Action and exact target;
  // the actual executor, origin producer, Artifact writer and readers stay real.
  const principal = ExternalActionApiTokenServerPrincipalV1Schema.parse({
    accountId: source.accountId, principalId: 'principal-1', credentialId: 'credential-1',
    authority: 'account_automation', grant: { v: 1,
      actions: { families: [], ids: [grantedActionId] },
      targets: { sessions: ['session-1'], machines: ['machine-exact'] },
      approve: false, origins: [], models: null, permissionModes: null, create: null,
      // These rows are about the request on screen, so the token follows the settings that ask.
      followsApprovalSettings: true },
  });
  const { authority, ...credential } = principal;
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1,
    token: 'approval-api-issuer-boundary', binding: {
      ...credential, serverIdentityId: source.serverIdentityId,
      machineId: 'machine-exact', custodianAccountId: source.accountId, installationId,
      actionId, requestId: 'request-1', target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } });
  const context: ActionExecutorContext = {
      surface: 'api', authority, serverId: source.serverId, serverIdentityId: source.serverIdentityId,
      runtimeAccountId: source.accountId, actionRequestId: 'request-1', actionCaller: { kind: 'host' },
      defaultSessionId: 'session-1', defaultSessionMachineId: 'machine-exact',
      externalActionCredential: credential, externalActionExecutionAuthorization: authorization, externalActionTarget: target,
      signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
        actionId: args.actionId, target: args.target, input: args.input, privateKey: installation.secretKey,
        requesterConfirmation: args.requesterConfirmation, sessionTargetsV1: args.sessionTargetsV1 }),
  };
  source.assertCurrent();
  return { source, context };
}

async function createDaemonRoutedApprovalArtifact(actionId: 'session.title.set' | 'session.stop' = 'session.title.set') {
  const input = actionId === 'session.title.set'
    ? { sessionId: 'session-1', title: 'Current title' }
    : { sessionId: 'session-1' };
  const { source, context } = await captureApiApprovalProducer(actionId, input);
  // The source host knows its Session. Receiver-side projections below may
  // intentionally omit it; source production must not depend on their cache.
  installSessionActionFixture({ homes, storage, serverId: source.serverId,
    session: { ...createSessionFixtures()['session-1'], serverId: source.serverId } });
  const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
  let outcome;
  try { outcome = await createDefaultActionExecutor().execute(actionId, input, context); }
  finally { source.dispose(); }
  const { ActionApprovalRequestCreatedResultSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
  if (!outcome.ok) throw new Error(`API approval request failed: ${outcome.errorCode}`);
  const created = ActionApprovalRequestCreatedResultSchema.parse(outcome.result);
  const body = homes.artifacts(account.serverId).readPlainBody(created.artifactId);
  if (!body) throw new Error('Expected a current API approval request');
  const request = ApprovalRequestV2Schema.parse(JSON.parse(body));
  prepared = false;
  return {
    id: 'daemon-approval-1',
    fixtureHomeKey: 'local-A',
    header: buildApprovalRequestArtifactHeaderV1(request),
    body: JSON.stringify(request),
  };
}

async function produceSettledAgentApproval(status: 'held' | 'rejected' | 'outcomeUnknown' | 'accepted'): Promise<ApprovalRequestV2> {
  await prepareApprovalFixture();
  const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
  const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
  const { materializeActionRequestAttributionV1 } = await import('@happier-dev/protocol/actions/actionRequestAttributionV1');
  const { isApprovalExecutionOriginCurrentForAccountContext } = await import('@/sync/ops/actions/defaultActionExecutor');
  let stored: ApprovalRequestV2 | null = null;
  // Persistence and Session IO are boundaries. The real executor creates,
  // decides, executes and persists the delivery; no terminal record is fabricated.
  const executor = createActionExecutor({
    approvalsCreate: async ({ request }) => {
      stored = ApprovalRequestV2Schema.parse(request);
      return { artifactId: 'artifact-1' };
    },
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request }) => {
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    },
    isApprovalExecutionOriginCurrent: async ({ origin, reportStale }) => isApprovalExecutionOriginCurrentForAccountContext({
      origin, accountServerId: account.serverId, accountId: 'account-1', reportStale }),
    sessionStateFieldSet: async () => ({ ok: true }),
    sessionSendMessage: async ({ localId }) => status === 'held'
      ? { status, localId: localId!, code: 'session_input_target_unavailable', failureCause: {
        phase: 'session.input.admission', errorClass: 'Error', errorCode: 'held_by_person', httpStatus: null } }
      : status === 'rejected' ? { status, code: 'session_input_target_unavailable', effectAttempted: false }
        : status === 'outcomeUnknown' ? { status, localId: localId!, code: 'session_input_settlement_outcome_unknown' }
          : { status, localId: localId! },
  });
  const homeIdentityId = approvalHomeFixture.serverIdentityId;
  const context = { serverId: account.serverId, serverIdentityId: homeIdentityId, runtimeAccountId: 'account-1' };
  expect(await executor.execute('session.title.set', { title: 'Review the API' }, {
    ...context, surface: 'agent', authority: 'account_automation', actionRequestId: 'persisted-delivery',
    defaultSessionId: 'session-1', defaultSessionMachineId: 'machine-exact',
    actionCaller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
    actionRequestAttributionV1: materializeActionRequestAttributionV1({ requestRef: 'person-input',
      requester: { serverId: homeIdentityId, accountId: 'account-1' },
      persona: { serverId: homeIdentityId, sessionId: 'session-1' }, origin: null }),
    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'session.title.set': { approvalRequiredSurfaces: ['agent'] } } }),
  })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  expect(await executor.execute('approval.request.decide', { artifactId: 'artifact-1', decision: 'approve' }, {
    ...context, surface: 'ui', authority: 'present_user',
  })).toMatchObject({ ok: true, result: { status: 'executed', delivery: { status } } });
  const request = ApprovalRequestV2Schema.parse(stored);
  expect(request.delivery?.status).toBe(status);
  return request;
}

function createTargetActionApprovalArtifact() {
  return {
    id: 'target-artifact-1',
    header: {
      v: 1,
      kind: 'target_action_approval.v1',
      title: 'Publish the release notes',
      approvalStatus: 'open',
      qualifiedActionId: 'acme.publisher/actions/releases/publish',
      subjectFingerprint: 'b'.repeat(64),
      sessionId: 'session-1',
      sessions: ['session-1'],
    },
    body: JSON.stringify({
      v: 1,
      kind: 'plugin_target_action',
      status: 'open',
      createdAtMs: 1,
      updatedAtMs: 1,
      createdBy: { surface: 'agent', agentId: 'codex', sessionId: 'session-1' },
      requestedSurface: 'agent',
      qualifiedActionId: 'acme.publisher/actions/releases/publish',
      input: { releaseTag: 'v1.2.3-public-release' },
      secretInputPaths: [],
      // A local Account proposal retains its invocation; durable replay would
      // require the real exact-daemon provenance produced by the helpers below.
      approvalInputCustody: 'live_only',
      accountId: 'account-secret',
      resourceId: 'resource-secret',
      sourceCustody: {
        kind: 'bundled_first_party',
        packagedRuntime: {
          kind: 'cli_version_root',
          versionRootId: 'cli-root-7',
        },
      },
      policyFingerprint: 'a'.repeat(64),
      subjectFingerprint: 'b'.repeat(64),
      summary: 'Publish the release notes',
      detail:
        'This publishes the approved release notes to the configured remote.',
    }),
  };
}

type TargetApprovalRequest = ReturnType<typeof TargetActionApprovalRequestV1Schema.parse>;

async function produceTargetApprovalRequest(base: TargetApprovalRequest,
  provenance: Pick<TargetApprovalRequest, 'executionOriginV1' | 'requesterConfirmation'>) {
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const { createPluginActionPresentUserGate } = await import('@happier-dev/protocol/plugins/actions/invocation');
  // These test-only CLI owners have portable runtime dependencies (Protocol and
  // relative pure modules). Nonliteral loading keeps their CLI-only type imports
  // out of the UI compiler program; it does not replace their runtime behavior.
  const producerPath = '../../../../cli/src/session/actions/approvals/targetActionCurrentIntent';
  const policyPath = '../../../../cli/src/plugins/runtime/invocation/actionExecutor';
  const [producer, policy] = await Promise.all([
    vi.importActual<{ createTargetActionCurrentIntentAdapter(deps: Readonly<{
      create(request: TargetApprovalRequest): Promise<{ artifactId: string }>;
      read(artifactId: string): Promise<TargetApprovalRequest | null>;
    }>): (request: unknown) => Promise<import('@happier-dev/protocol/plugins/actions/invocation').PluginActionCurrentIntentResult> }>(producerPath),
    vi.importActual<{
      fingerprintTargetActionPolicy(action: unknown): string;
      resolvePresentUserGatePolicy(action: unknown, authorization: unknown): import('@happier-dev/protocol/plugins/actions/invocation').PluginActionPresentUserGatePolicy;
    }>(policyPath),
  ]);
  const source = await captureLazyActionAccountContext(account.serverId);
  const generation = 'publisher-fixture-generation';
  // A registered foreign plugin declaration is an external host boundary.
  // Its policy and subject fingerprints are calculated by the real owners.
  const declaration = {
    qualifiedId: base.qualifiedActionId, pluginId: 'acme.publisher', localId: 'releases/publish',
    occurrenceId: generation, dangerLevel: 'safe' as const, scopes: ['session'], surfaces: ['agent', 'api'],
    hostAccess: [], input: base.input, accountId: base.accountId, resourceId: base.resourceId,
    secretInputPaths: [], sourceCustody: base.sourceCustody,
    confirmation: { title: base.summary, body: base.detail },
  };
  const action = { ...declaration, policyFingerprint: policy.fingerprintTargetActionPolicy(declaration) };
  const admittedPolicy = policy.resolvePresentUserGatePolicy(action, {
    generation: { targetGeneration: generation, desiredGeneration: generation, appliedGeneration: generation },
    resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [],
  });
  const adapter = producer.createTargetActionCurrentIntentAdapter({
    create: async request => ({ artifactId: await source.createArtifact(
      buildTargetActionApprovalArtifactHeaderV1(request), JSON.stringify(request),
    ) }),
    read: async artifactId => {
      const artifact = await source.fetchArtifact(artifactId);
      if (typeof artifact?.body !== 'string') return null;
      return TargetActionApprovalRequestV1Schema.parse(JSON.parse(artifact.body));
    },
  });
  const origin = provenance.executionOriginV1;
  if (!origin?.machineId) throw new Error('The target producer requires its admitted exact daemon');
  try {
    const gate = createPluginActionPresentUserGate({
      resolve: async () => ({ status: 'resolved' as const, action, policy: admittedPolicy, isCurrent: () => true }),
      requestCurrentIntent: request => adapter({ ...request, action, ...provenance,
        replayPlacement: { serverId: origin.serverId, machineId: origin.machineId, defaultSessionId: 'session-1' } }),
    });
    const result = await gate.admit({ input: base.input, surface: origin.surface,
      invocationSurface: origin.surface, invocationAuthority: origin.authority, sessionId: 'session-1' });
    if (result.status !== 'deferred') throw new Error(`Expected the canonical target proposal: ${result.status}`);
    const body = homes.artifacts(account.serverId).readPlainBody(result.artifactId);
    if (!body) throw new Error('Expected the target producer to persist its current proposal');
    return TargetActionApprovalRequestV1Schema.parse(JSON.parse(body));
  } finally { source.dispose(); prepared = false; }
}

async function createApiTargetActionApprovalArtifact() {
  const base = TargetActionApprovalRequestV1Schema.parse(JSON.parse(createTargetActionApprovalArtifact().body));
  const invocation = projectTargetActionApprovalInvocationV1(base);
  if (!invocation) throw new Error('Expected the contributed Action invocation');
  const { source, context } = await captureApiApprovalProducer(invocation.actionId, invocation.actionArgs, base.qualifiedActionId);
  let request: TargetApprovalRequest;
  try {
    const executionOriginV1 = buildApprovalExecutionOriginV1({ ...invocation, input: invocation.actionArgs,
      context, targetSessionId: 'session-1' });
    if (!executionOriginV1) throw new Error('Expected admitted API target provenance');
    request = await produceTargetApprovalRequest(base, { executionOriginV1 });
  } finally { source.dispose(); }
  return { id: 'target-api-artifact-1', header: buildTargetActionApprovalArtifactHeaderV1(request), body: JSON.stringify(request) };
}


function createSessionTitleApprovalArtifact(serverId?: string) {
  return {
    id: 'artifact-1',
    header: {
      v: 1,
      kind: 'approval_request.v1',
      title: 'Set session title',
      approvalStatus: 'open',
      actionId: 'session.title.set',
      sessionId: 'session-1',
      sessions: ['session-1'],
    },
    body: JSON.stringify({
      v: 1,
      status: 'open',
      createdAtMs: 1,
      updatedAtMs: 1,
      createdBy: {
        surface: 'mcp',
        sessionId: 'session-1',
      },
      requestedSurface: 'mcp',
      actionId: 'session.title.set',
      actionArgs: {
        sessionId: 'session-1',
        title: 'New title from MCP',
      },
      summary: 'Set session title',
      preview: {
        kind: 'session_title_set',
        summary: 'Set a new title for the session',
      },
      ...(serverId ? { serverId } : {}),
    }),
  };
}

function createHandoffApprovalArtifact(
  input: Readonly<{
    mode: 'keep_synced' | 'mirror_exactly' | 'keep_both_in_sync' | 'copy_once';
    consequences: readonly HandoffTargetApprovalConsequenceV1[];
  }>,
) {
  const contentPolicyFields = {
    v: 1 as const,
    selection: 'all_files' as const,
    extraIgnorePatterns: [],
    extraIncludePatterns: [],
  };
  const contentPolicy = {
    ...contentPolicyFields,
    policyDigest: computeWorkspaceSyncPolicyDigest(contentPolicyFields),
  };
  const request = {
    ...defaultApprovalArtifactBody,
    actionId: 'session.handoff',
    actionArgs: {
      sessionId: 'session-1',
      targetMachineId: 'machine-2',
      targetPath: '/workspace/target',
      workspaceAction:
        input.mode === 'copy_once'
          ? { kind: 'copy_once', contentPolicy }
          : {
              kind: 'create_relationship',
              mode: input.mode,
              contentPolicy,
              flushBeforeCommit: true,
            },
    },
    summary: 'Move session and mirror workspace',
    handoffTargetReplacementApproval: {
      v: 1,
      consequences: [...input.consequences],
      serverId: 'srv_approval_home_a',
      machineId: 'machine-2',
      canonicalRoot: '/workspace/target',
      rootFingerprint: 'a'.repeat(64),
      operationId: 'handoff-action-1',
    },
  } satisfies ApprovalRequestV1;
  return {
    id: 'artifact-1',
    header: buildApprovalRequestArtifactHeaderV1(request),
    body: JSON.stringify(request),
  };
}

function createSessionFixtures() {
  return {
    'session-1': createSessionFixture({
      id: 'session-1',
      metadata: {
        name: 'Repo session',
        host: 'tester.local',
        path: '/Users/leeroy/repo',
        homeDir: '/Users/leeroy',
        machineId: 'machine-target',
      },
    }),
  } satisfies Record<string, Session>;
}

function createMachineFixtures() {
  return {
    'machine-target': createMachineFixture({
      id: 'machine-target',
      metadata: {
        displayName: 'Rebound workstation',
        host: 'workstation.local',
        platform: 'darwin',
        happyCliVersion: '0.0.0-test',
        happyHomeDir: '/Users/tester/.happy-dev',
        homeDir: '/Users/tester',
      },
    }),
    'machine-2': createMachineFixture({
      id: 'machine-2',
      metadata: {
        displayName: 'Studio laptop',
        host: 'studio.local',
        platform: 'darwin',
        happyCliVersion: '0.0.0-test',
        happyHomeDir: '/Users/tester/.happy-dev',
        homeDir: '/Users/tester',
      },
    }),
  } satisfies Record<string, Machine>;
}

// This boundary corpus deliberately includes malformed and retained locked rows; the real
// Artifact reader and approval schemas, rather than a fixture cast, decide their admission.
let currentArtifact: any = createApprovalArtifact();
let sessionFixtures: Record<string, Session> = createSessionFixtures();
let machineFixtures: Record<string, Machine> = createMachineFixtures();
let sessionFixturesByServerId: Record<string, Record<string, Session>> = {
  'server-cache': sessionFixtures,
};
let machineFixturesByServerId: Record<string, Record<string, Machine>> = {
  'server-cache': machineFixtures,
};
installApprovalCommonModuleMocks({
  reactNative: async () => {
    const { createReactNativeWebMock } =
      await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
      View: 'View',
      Text: 'Text',
      ScrollView: 'ScrollView',
      ActivityIndicator: 'ActivityIndicator',
    });
  },
  unistyles: async () => {
    const { createUnistylesMock } =
      await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
  },
  router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
      router: { back: backSpy, push: pushSpy, dismissTo: dismissToSpy },
    }).module;
  },
  text: () => vi.importActual<typeof import('@/text')>('@/text'),
  modal: async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
      renderCustomModals: true,
      spies: {
        confirm: vi.fn(async () => modalConfirmResult),
        alert: vi.fn(),
      },
    }).module;
  },
});

const account = createProviderSettingsAccountHarness();
const { t } = await vi.importActual<typeof import('@/text')>('@/text');
const homes = account.home;
const rpcDestinations: Array<{ method: string; serverUrl: string | undefined }> = [];
let retainedOptionsRegistry: unknown;
const rpcRequests = installSessionActionRpcBoundary((request, context) => {
  if (request.method === `machine-2:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}` && retainedOptionsRegistry) {
    return retainedOptionsRegistry;
  }
  rpcDestinations.push({ method: request.method, serverUrl: context.serverUrl });
  if (request.method.endsWith(`:${ACTION_OPERATION_RPC_METHODS_V2.get}`) && retainedSetupOperation) {
    return { kind: 'found', operation: retainedSetupOperation };
  }
  if (request.method.endsWith(`:${RPC_METHODS.DAEMON_COMPUTER_ACTION_EXECUTE}`)) {
    throw new Error('Agent proposal target reads must not use the present-user Computer RPC');
  }
  if (request.method.endsWith(`:${RPC_METHODS.APPROVAL_REQUEST_DECIDE}`)) {
    if (remoteArtifact) commitRemoteArtifact(remoteArtifact);
    if (daemonError) throw daemonError;
    return daemonReply;
  }
  if (resultReplayReply && request.method.endsWith(`:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`)) return resultReplayReply;
  if (request.method.endsWith(`:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`)) return { ok: true };
  return { error: 'RPC method not found', errorCode: 'METHOD_NOT_FOUND' };
});
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const initialApprovalStorageState = storage.getState();
const { sync } = await import('@/sync/sync');
const { Item } = await import('@/components/ui/lists/Item');
const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
const { installSessionActionFixture } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>>;
let prepared = false;
let cachedArtifact: unknown;
let homeIds: Record<string, string> = {};
let daemonReply: unknown = { ok: true, result: {} };
/** The asking computer's answer to a finished request's repeated result; unset, it takes none. */
let resultReplayReply: unknown = null;
let daemonError: Error | null = null;
let remoteArtifact: typeof currentArtifact = null;
let beforeArtifactUpdate: (() => Promise<void>) | null = null;
let includeExactApprovalMachine = true;
let retainedSetupOperation: ActionOperationSnapshotV1 | null = null;

function storedArtifact(artifact: NonNullable<typeof currentArtifact>, revision = 1): Artifact {
  return { id: artifact.id, ownerAccountId: artifact.ownerAccountId ?? 'account-1', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
    header: encodePlainArtifactStoredContent(artifact.header), headerVersion: revision,
    ...(typeof artifact.body === 'string' ? { body: encodePlainArtifactStoredContent({ body: artifact.body }), bodyVersion: revision } : {}),
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: revision, createdAt: 1, updatedAt: revision };
}

function commitRemoteArtifact(artifact: NonNullable<typeof currentArtifact>) {
  const store = homes.artifacts(account.serverId);
  const prior = store.read(artifact.id);
  store.replaceStoredRow(storedArtifact(artifact, Math.max(prior?.headerVersion ?? 0, prior?.bodyVersion ?? 0) + 1));
  if (artifact.ownerAccountId && artifact.ownerAccountId !== 'account-1') store.seedAccountGrant(artifact.id, 'account-1', 'view');
}

function artifactReads(artifactId: string) {
  return homes.requestsFor(`/v1/artifacts/${artifactId}`).filter(request => request.input === null);
}

function approvalItem(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) {
  return screen.findAllByType(Item).find(node => node.props.testID === testID);
}

/** A request's status: its header fact when nothing else is said about the request, else the Request section's row. */
function approvalStatus(screen: Awaited<ReturnType<typeof renderScreen>>) {
  const header = screen.tree.root.findAll(node => node.props?.testID === 'approvals.header' && node.props?.title !== undefined)[0];
  const fact = (header?.props.meta as readonly { key: string; text: string }[] | undefined)?.find(item => item.key === 'status');
  return fact?.text ?? approvalItem(screen, 'approvals.status')?.props.detail;
}

async function observeApprovalFailureAlerts() {
  const { Modal } = await import('@/modal');
  return vi.mocked(Modal.alert);
}

function decisionButton(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) {
  return screen.findAllByType(RoundButton).find(node => node.props.testID === testID);
}

function artifactWrites(artifactId = currentArtifact?.id) {
  return homes.requestsFor(`/v1/artifacts/${artifactId}`).filter(request => request.input !== null);
}

function decodedArtifactWrite(index = 0) {
  const write = artifactWrites()[index];
  if (!write || !write.input || typeof write.input !== 'object') throw new Error('Expected an Artifact HTTP write');
  const input = write.input as Record<string, unknown>;
  const header = typeof input.header === 'string' ? decodePlainArtifactStoredContent(input.header) : null;
  const envelope = typeof input.body === 'string' ? decodePlainArtifactStoredContent(input.body) : null;
  if (!envelope || typeof envelope !== 'object' || !('body' in envelope) || typeof envelope.body !== 'string') throw new Error('Expected a Plain Artifact body');
  return { artifactId: currentArtifact.id, header, body: JSON.parse(envelope.body) };
}

function daemonDecisions() {
  return rpcRequests.filter(request => request.method.endsWith(`:${RPC_METHODS.APPROVAL_REQUEST_DECIDE}`));
}

function expectSignedTargetDecision(artifactId: string, decision: 'approve' | 'reject', originServerId: string) {
  expect(homes.requestsFor('/v1/actions/approval.request.decide')).toEqual([
    expect.objectContaining({ serverId: account.serverId, input: expect.objectContaining({
      target: { kind: 'machine', machineId: 'machine-exact' },
      input: { artifactId, decision, serverIdentityId: 'srv_approval_home_a', originServerId },
    }) }),
  ]);
  expect(daemonDecisions()).toEqual([]);
}

function expectDaemonDecision(artifactId: string, decision: 'approve' | 'reject', originServerId: string) {
  expect(daemonDecisions()).toEqual([expect.objectContaining({ method: `machine-exact:${RPC_METHODS.APPROVAL_REQUEST_DECIDE}`,
    params: { artifactId, decision, serverIdentityId: 'srv_approval_home_a', originServerId } })]);
  expect(rpcDestinations.filter(request => request.method.endsWith(`:${RPC_METHODS.APPROVAL_REQUEST_DECIDE}`)))
    .toEqual([{ method: `machine-exact:${RPC_METHODS.APPROVAL_REQUEST_DECIDE}`, serverUrl: 'https://provider-settings-account.test' }]);
}

function clientExecutionEffects() {
  return rpcRequests.filter(request => !request.method.endsWith(`:${RPC_METHODS.APPROVAL_REQUEST_DECIDE}`));
}

function exactApprovalMachine(accountId = 'account-1') {
  const publishedRow = createPlainMachineRowFixture({ id: 'machine-exact', accountId });
  const published = { ...publishedRow,
    installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(29)).publicKey, 'base64url') };
  return normalizePlainMachineRow(published);
}

async function prepareApprovalFixture(features?: NonNullable<Parameters<typeof account.restore>[0]>['features']) {
  if (prepared) return;
  // A freshly restored receiver has only its declared Home projections, never
  // the source host's Session cache or another test's duplicate-id records.
  storage.setState({ sessions: {}, sessionListRowsByServerId: {} });
  const selectedKey = approvalHomeFixture.profile?.id ?? 'ui-A';
  const identity = approvalHomeFixture.profile?.serverIdentityId ?? 'srv_approval_home_b';
  let originKey: string | undefined;
  try {
    const request = JSON.parse(currentArtifact?.body ?? '{}');
    originKey = request.executionOriginV1?.serverId ?? request.serverId;
  } catch { /* Malformed approvals remain malformed input to the real reader. */ }
  // These are fixture source labels, not invented profile ids. A creator-local origin
  // and this device's selected route may describe the same published Home identity.
  const fixtureKey = Object.hasOwn(sessionFixturesByServerId, selectedKey) ? selectedKey
    : typeof currentArtifact?.fixtureHomeKey === 'string' && Object.hasOwn(sessionFixturesByServerId, currentArtifact.fixtureHomeKey)
      ? currentArtifact.fixtureHomeKey
    : originKey && Object.hasOwn(sessionFixturesByServerId, originKey) ? originKey
      : Object.hasOwn(sessionFixturesByServerId, 'server-cache') ? 'server-cache' : selectedKey;
  await homes.addHome({ name: approvalHomeFixture.profile?.name ?? '', serverUrl: 'https://provider-settings-account.test',
    serverIdentityId: identity, accountId: 'account-1', currentAccount: true });
  await account.restore({ accountId: 'account-1', currentAccount: true, serverIdentityId: identity,
    features: features ?? createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: identity } } }),
    machines: [...Object.values(machineFixtures), ...(includeExactApprovalMachine ? [exactApprovalMachine()] : [])] });
  homeIds = { [selectedKey]: account.serverId, [fixtureKey]: account.serverId };
  const keys = new Set([...Object.keys(sessionFixturesByServerId), ...Object.keys(machineFixturesByServerId)]);
  for (const key of keys) {
    if (homeIds[key]) continue;
    homeIds[key] = await account.addHome({ name: key, serverUrl: `https://${key.toLowerCase()}.approval.test`,
      serverIdentityId: key, accountId: 'account-1', currentAccount: true, active: false });
  }
  for (const [key, homeId] of Object.entries(homeIds)) {
    if (homeId === account.serverId && key !== fixtureKey) continue;
    const sessions = sessionFixturesByServerId[key] ?? (homeId === account.serverId ? sessionFixtures : {});
    const machines = machineFixturesByServerId[key] ?? (homeId === account.serverId ? machineFixtures : {});
    for (const session of Object.values(sessions)) await publishApprovalSessionFixture(session,
      resolveServerProfileScopeIdForIdentifier(homeId));
    await account.publishMachines(homeId, [...Object.values(machines), ...(homeId === account.serverId
      && includeExactApprovalMachine ? [exactApprovalMachine()] : [])]);
  }
  // Scoped reading and a process's focused Session projection have separate producers.
  // Publish the focused Home last so its records cannot be replaced by another Home's duplicate ids.
  const selectedSessions = sessionFixturesByServerId[fixtureKey] ?? sessionFixtures;
  const focusedHomeId = resolveServerProfileScopeIdForIdentifier(account.serverId);
  storage.setState({ sessions: Object.fromEntries(await Promise.all(Object.values(selectedSessions).map(async session => {
    const published = await publishApprovalSessionFixture(session, focusedHomeId);
    return [published.id, published];
  }))) });
  await account.publishMachines(account.serverId, [
    ...Object.values(machineFixturesByServerId[fixtureKey] ?? machineFixtures),
    ...(includeExactApprovalMachine ? [exactApprovalMachine()] : []),
  ]);
  homes.answer(account.serverId, '/v1/actions/approval.request.decide', { select: body => {
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
    if (remoteArtifact) commitRemoteArtifact(remoteArtifact);
    if (daemonError) return { status: 503, body: { error: 'machine_unavailable' } };
    return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide', requestId: envelope.requestId, execution: daemonReply }) };
  } });
  prepared = true;
}

async function publishApprovalSessionFixture(session: Session, serverId: string): Promise<Session> {
  const published = installSessionActionFixture({ homes, storage, serverId, session: { ...session, serverId } });
  if (published.encryptionMode === 'e2ee') {
    const response = await createLockedEncryptedSessionByIdResponseFixture(published);
    homes.answer(serverId, `/v2/sessions/${published.id}`, { body: response });
    homes.answer(serverId, `/v2/sessions/${published.id}?accessProjectionVersion=1`, { body: response });
    homes.answer(serverId, `/v1/sessions/${published.id}/turns`, { body: { v: 1, sessionId: published.id,
      updatedAt: published.updatedAt, turns: [] } });
  }
  return published;
}

async function renderScreen(
  element: React.ReactElement,
  wrap: (element: React.ReactElement) => React.ReactElement = element => element,
) {
  await prepareApprovalFixture();
  if (currentArtifact && cachedArtifact !== currentArtifact) {
    cachedArtifact = currentArtifact;
    // Source-host production is complete. These assertions observe only the
    // receiving surface's reads, decisions and effects, not fixture creation.
    homes.requests.length = 0;
    rpcRequests.length = 0;
    rpcDestinations.length = 0;
    if (currentArtifact.isDecrypted === false) storage.getState().updateArtifact(currentArtifact);
    else {
      commitRemoteArtifact(currentArtifact);
      // Publish through the real Artifact reader/codec, not an independent UI-hook fixture.
      if (typeof currentArtifact.body === 'string') {
        const opened = await sync.fetchArtifactWithBody(currentArtifact.id);
        if (!opened) throw new Error('The Home did not open its Plain Artifact fixture');
        storage.getState().updateArtifact(opened);
      }
      else storage.getState().updateArtifact({ ...currentArtifact, isDecrypted: true, title: currentArtifact.header?.title ?? null,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } satisfies DecryptedArtifact);
    }
  }
  if (beforeArtifactUpdate) {
    homes.artifacts(account.serverId).beforeNextUpdate(beforeArtifactUpdate);
    beforeArtifactUpdate = null;
  }
  const props = element.props as { serverId?: string; artifactId?: string };
  const { ModalProvider } = await import('@/modal');
  const resolvedElement = React.isValidElement<{ serverId?: string }>(element) && props.serverId && homeIds[props.serverId]
    ? React.cloneElement(element, { serverId: homeIds[props.serverId] }) : element;
  const screen = await renderUiScreen(<ModalProvider>{wrap(resolvedElement)}</ModalProvider>);
  if (props.artifactId) await vi.waitFor(() => expect(screen.getTextContent().length).toBeGreaterThan(0));
  return screen;
}

beforeEach(async () => {
  browser = await installBrowserRuntimeForTests({ url: 'https://approval-detail.test/' });
  await account.reset();
  storage.setState(initialApprovalStorageState, true);
  prepared = false;
  cachedArtifact = undefined;
  homeIds = {};
  rpcRequests.length = 0;
  rpcDestinations.length = 0;
  daemonReply = { ok: true, result: {} };
  resultReplayReply = null;
  daemonError = null;
  remoteArtifact = null;
  beforeArtifactUpdate = null;
  includeExactApprovalMachine = true;
  retainedSetupOperation = null;
  retainedOptionsRegistry = undefined;
  const { Modal } = await import('@/modal');
  vi.mocked(Modal.alert).mockClear();
  // The transport graph can load the Modal manager before this suite installs its host.
  // Both entry paths use the rendered test host for review, confirmation and failure feedback.
  const { Modal: manager } = await import('@/modal/ModalManager');
  const hostBindings = [
    vi.spyOn(manager, 'alert').mockImplementation(Modal.alert),
    vi.spyOn(manager, 'confirm').mockImplementation(Modal.confirm),
    vi.spyOn(manager, 'show').mockImplementation(Modal.show),
    vi.spyOn(manager, 'hide').mockImplementation(Modal.hide),
  ];
  onTestFinished(() => { hostBindings.forEach(binding => binding.mockRestore()); });
});

afterEach(async () => {
  await standardCleanup();
  try { await account.reset(); } finally { browser?.restore(); }
});

// Load the real screen graph after boundary fixtures are initialized. Cold
// transforms belong to collection, not the individual interaction's budget.
const approvalDetailScreenModule = await import('./ApprovalDetailScreen');
await import('@/components/ui/forms/valueRefs/presentSavedSecretReferencePicker');

describe('ApprovalDetailScreen', () => {
  it.each([
    { actionId: 'machines.access.grant.set', method: 'PUT', code: 'principal_ineligible', reasonKey: 'session.access.subjectIneligible' },
    { actionId: 'machines.access.grant.remove', method: 'DELETE', code: 'principal_not_found', reasonKey: 'session.access.subjectNotFound' },
    { actionId: 'machines.access.leave', method: 'DELETE', code: 'custodian_protected', reasonKey: 'machines.sharing.custodianProtected' },
  ] as const)('shows a Home refusal after App approval of a CLI $actionId request', async ({ actionId, method, code, reasonKey }) => {
    const { default: axios } = await import('axios');
    const { createCliActionExecutorFromCredentials } = await import('../../../../cli/src/session/actions/createCliActionExecutorFromCredentials');
    const { createCliActionExecutorHarness } = await import('../../../../cli/src/session/actions/createCliActionExecutorHarness');
    const { createAccountServerActionDeps } = await import('../../../../cli/src/api/accountServerActionDeps');
    const { formatCliActionFailureText } = await import('../../../../cli/src/cli/commands/session/shared/normalizeActionExecuteResult');
    const { ActionApprovalRequestCreatedResultSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const { buildActionExecuteResultFromRecordedApprovalExecution } = await import('@happier-dev/protocol/actions/actionExecutor');
    currentArtifact = null;
    await prepareApprovalFixture();
    const serverApiUrl = 'https://provider-settings-account.test';
    const home = homes.findByServerUrl(serverApiUrl);
    if (!home?.token) throw new Error('Expected the signed-in test Home');
    const { token } = home;
    await homes.requireActionApproval(account.serverId, actionId, 'cli');
    const serverIdentityId = approvalHomeFixture.profile?.serverIdentityId ?? 'srv_approval_home_b';
    const adapter = axios.defaults.adapter;
    onTestFinished(() => { axios.defaults.adapter = adapter; });
    // The App and terminal use the same Home and its stateful Artifact API.
    axios.defaults.adapter = async config => {
      const response = await homes.request(String(config.url), { method: config.method,
        headers: Object.fromEntries(Object.entries(config.headers.toJSON()).map(([key, value]) => [key, String(value)])),
        ...(config.data === undefined ? {} : { body: typeof config.data === 'string' ? config.data : JSON.stringify(config.data) }) });
      return { config, status: response.status, statusText: response.statusText,
        headers: Object.fromEntries(response.headers), data: await response.json() };
    };
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const cli = createCliActionExecutorFromCredentials({ credentials, serverApiUrl, serverId: account.serverId, serverIdentityId });
    const appHome = { credentials: { token, encryption: null }, token, serverId: account.serverId,
      serverIdentityId, serverHttpBaseUrl: serverApiUrl };
    const appAccountPort = createAccountServerActionDeps(appHome);
    const { executor: appExecutor } = createCliActionExecutorHarness({ ...appHome,
      sessionId: 'cli-global', mode: 'plain', ctx: null }, {
      machineAccessAction: appAccountPort.machineAccessAction,
      isApprovalExecutionOriginCurrent: async ({ origin }) => origin.accountId === 'account-1' && origin.serverIdentityId === serverIdentityId,
    });
    homes.answer(account.serverId, '/v1/actions/approval.request.decide', { select: async input => {
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(input);
      const execution = await appExecutor.execute('approval.request.decide', envelope.input, {
        surface: 'ui', authority: 'present_user', serverId: account.serverId, serverIdentityId,
        runtimeAccountId: 'account-1', actionRequestId: envelope.requestId,
      });
      return { body: ExternalActionResponseEnvelopeV1Schema.parse({
        v: 1, actionId: 'approval.request.decide', requestId: envelope.requestId, execution,
      }) };
    } });
    const path = '/v1/machines/machine-exact/access';
    const target = { serverId: serverIdentityId, machineId: 'machine-exact' };
    const principal = actionId === 'machines.access.grant.remove'
      ? { kind: 'group', teamId: 'team-1', groupId: 'recipient-private-id' }
      : { kind: 'account', accountId: 'recipient-private-id' };
    const input = actionId === 'machines.access.leave' ? target : { ...target, principal,
      ...(actionId === 'machines.access.grant.set' ? { level: 'view', accessClass: 'full' } : {}) };
    homes.answer(account.serverId, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [] } });
    homes.answer(account.serverId, `${method} ${path}`, { body: { kind: 'refused', code } });
    const cliContext = { surface: 'cli', authority: 'account_automation', actionRequestId: '190de380-d35e-4695-b832-838aa5953d66' } as const;
    const created = await cli.execute(actionId, input, cliContext);
    if (!created.ok) throw new Error(JSON.stringify(created));
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(created.result);
    expect(homes.requestsFor(path).filter(request => request.method === method)).toHaveLength(0);

    const { ApprovalDetailScreen } = approvalDetailScreenModule;
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifactId} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('approvals.approve')).not.toBeNull());
    await screen.pressByTestIdAsync('approvals.approve');
    await waitForHomeGovernance(() => {
      const stored = JSON.parse(homes.artifacts(account.serverId).readPlainBody(artifactId)!);
      expect(stored).toMatchObject({ status: 'failed', execution: { ok: false, errorCode: code } });
      expect(homes.requestsFor(path).filter(request => request.method === method)).toHaveLength(1);
    });
    const receipt = ApprovalRequestV2Schema.parse(JSON.parse(homes.artifacts(account.serverId).readPlainBody(artifactId)!));
    expect(receipt.execution).toMatchObject({ ok: false, errorCode: code, error: code });
    const { ApprovalRequestGetResultV1Schema } = await import('@happier-dev/protocol/approvals/approvalRequestPublicRead');
    const read = await cli.execute('approval.request.get', { artifactId }, cliContext);
    if (!read.ok) throw new Error(read.error);
    const { request } = ApprovalRequestGetResultV1Schema.parse(read.result);
    const terminal = buildActionExecuteResultFromRecordedApprovalExecution(request);
    if (!terminal || terminal.ok) throw new Error('Expected the CLI receipt to be a failure');
    expect(formatCliActionFailureText(undefined, terminal)).toBe(code);
    await vi.waitFor(() => expect(approvalStatus(screen)).toBe(t('approvals.status.failed')));
    expect(approvalItem(screen, 'approvals.status')?.props.subtitle).toBe(t(reasonKey));
  });

  it.each(['session', 'project', 'managed-project', 'retained-project', 'machine-only', 'wrong-machine'] as const)('opens a file write only with its workspace scope (%s)', async (scope) => {
    const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
    const { registerMountedWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
    const { createWorkspaceActionAdapter } = await import('@/components/appShell/workspace/workspaceActions');
    const { createWorkspaceState, reduceWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
    const { createWorkspaceNavigationAdapter } = await import('@/components/appShell/workspace/workspaceNavigationAdapter');
    const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
    const { ApprovalDetailScreen } = approvalDetailScreenModule;
    const rootPath = '/Users/leeroy/repo/docs';
    const path = ' write #notes .md ';
    const previousSessions = sessionFixturesByServerId;
    const previousMachines = machineFixturesByServerId;
    sessionFixturesByServerId = { ...previousSessions, 'srv_file_home': { 'session-1': createSessionFixture({
      id: 'session-1', metadata: { path: '/Users/leeroy/repo', host: 'mac', machineId: scope === 'wrong-machine' ? 'machine-2' : 'machine-target' },
    }) } };
    machineFixturesByServerId = { ...previousMachines, 'srv_file_home': createMachineFixtures() };
    onTestFinished(() => { sessionFixturesByServerId = previousSessions; machineFixturesByServerId = previousMachines; });
    currentArtifact = null;
    await prepareApprovalFixture();
    const serverId = homeIds['srv_file_home'];
    expect(serverId).not.toBe(account.serverId);
    const artifactId = await createAgentApprovalRequest({
      serverId, actionId: 'daemon.filesystem.writeFile',
      actionInput: { rootPath, path: `${rootPath}/${path}`, content: 'Proposed contents',
        ...(scope === 'managed-project' ? { workspace: { v: 2, kind: 'managed', workspaceId: 'checkout',
          managedId: 'guest', serverId, rootPath, controller: { machineId: 'machine-target', installationId: 'installation' } } } : {}) },
      actionRequestId: 'request-file-write',
      ...(scope === 'session' || scope === 'wrong-machine'
        ? { defaultSessionId: 'session-1', defaultSessionMachineId: 'machine-target',
          externalActionTarget: { kind: 'session', sessionId: 'session-1' } as const }
        : { externalActionTarget: { kind: 'machine', machineId: 'machine-target',
          ...(scope === 'project' ? { project: { machineId: 'machine-target', directory: '/Users/leeroy/repo', workspaceRefId: 'checkout' } } : {}) } as const }),
    });
    const produced = ApprovalRequestV2Schema.parse(JSON.parse(homes.artifacts(serverId).readPlainBody(artifactId)!));
    expect(produced.executionOriginV1.serverIdentityId).toBe('srv_file_home');
    if (scope === 'retained-project' || scope === 'machine-only') {
      const activeWorkspace = { id: 'wrong-home-checkout', serverId: account.serverId,
        machineId: 'machine-target', rootPath, label: null, createdAtMs: 1, lastOpenedAtMs: null };
      applyProjectAccountRowsFixture(storage, { workspaceRefs: [activeWorkspace] });
      homes.answer(serverId, 'POST /v1/account/project-rows/list', { body: createPlainProjectAccountRowListFixture({
        workspaceRefs: scope === 'retained-project' ? [{ ...activeWorkspace, id: 'checkout', serverId }] : [],
      }) });
      expect(produced.executionOriginV1.target).toEqual({ kind: 'machine', machineId: 'machine-target' });
    }
    let state = createWorkspaceState({ id: 'inbox', target: { kind: 'inbox', params: {} }, pinned: true, preview: false });
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
    const commit = vi.fn<(href: string) => void>();
    const navigation = createWorkspaceNavigationAdapter({
      getState: () => state, getCatalog: () => catalog, dispatch: action => { state = reduceWorkspaceState(state, action); },
      createId: () => 'file-tab', onChange() {}, transport: { commit },
    });
    const execute = createWorkspaceActionAdapter({ getState: () => state, navigation, readCanvas: () => null, createId: () => 'file-tab' });
    onTestFinished(registerMountedWorkspaceAction(async request => execute(request.actionId, request.input, request.context)));
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifactId} serverId={serverId} />, element =>
      <WorkspaceNavigationProvider value={{ active: true, state, canGoBack: false, canGoForward: false,
        openHref: navigation.openHref, activateTab() {}, closeTab() {}, closeTabs() {}, dispatch() {},
        navigationForTab: () => ({ push() {}, replace() {}, back() {} }), registerBackStep: () => () => {}, back() {}, forward() {} }}>
        {element}
      </WorkspaceNavigationProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('approvals.header')).not.toBeNull());
    if (scope === 'machine-only') {
      await vi.waitFor(() => expect(homes.requestsFor('/v1/account/project-rows/list')
        .some(request => request.serverUrl === 'https://srv_file_home.approval.test')).toBe(true));
    }
    if (scope === 'machine-only' || scope === 'wrong-machine') {
      expect(screen.findByTestId('approvals.open-file')).toBeNull();
      return;
    }
    await vi.waitFor(() => expect(screen.findByTestId('approvals.open-file')).not.toBeNull());
    await screen.pressByTestIdAsync('approvals.open-file');
    await vi.waitFor(() => expect(commit).toHaveBeenCalled());
    const opened = new URL(commit.mock.lastCall![0], 'https://approval-detail.test');
    if (scope === 'session') {
      expect(opened.pathname).toBe('/session/session-1');
      expect(opened.searchParams.get('path')).toBe(path);
    } else {
      expect(opened.pathname).toContain('/projects/checkout');
      expect(opened.searchParams.get('initialFile')).toBe(path);
    }
    expect(opened.searchParams.get('serverId')).toBe(serverId);
    expect(opened.searchParams.get('rootPath')).toBe(rootPath);
    expect(opened.searchParams.get('fileView')).toBe('view');
    expect(JSON.parse(homes.artifacts(serverId).readPlainBody(artifactId)!)).toMatchObject({ status: 'open' });
  });

  it('p291 puts Approve before Decline in the phone approval footer', async () => {
    const { Dimensions } = await import('react-native');
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 2, fontScale: 1 });
    onTestFinished(() => { dimensions.mockRestore(); });
    currentArtifact = createTargetActionApprovalArtifact();

    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId={currentArtifact.id} />);

    expect(screen.findByTestId('approvals.pinned-decision')).not.toBeNull();
    const order = collectRenderedTestIds(screen.tree.toJSON());
    const approve = order.indexOf('approvals.approve');
    const decline = order.indexOf('approvals.reject');
    expect(approve).toBeGreaterThanOrEqual(0);
    expect(decline).toBeGreaterThan(approve);
  });

  it('opens the shared Saved Secret picker before consenting to a pending Environment binding', async () => {
    await prepareApprovalFixture();
    const selected = { ref: formatSharedSavedSecretRefV1('credential'), resourceRevision: 3 };
    const selectedName = 'Application API credential';
    const actionArgs = { serverId: account.serverId, environmentId: 'environment', expectedRevision: 7,
      set: [{ purpose: 'variable', name: 'API_TOKEN', phase: 'runtime',
        source: { kind: 'secret', ref: 'person_selects' } }], remove: [] };
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'deployments.bindings.set', actionArgs,
      summary: 'Choose the application credential' });
    // The approval producer retires its source fixture. Install the receiver's Saved Secret catalog afterwards.
    await prepareApprovalFixture();
    const { applySavedSecretCatalogPage } = await import('@/sync/store/settings/savedSecretCatalogSnapshot');
    const savedSecretEntry = SavedSecretCatalogEntryV1Schema.parse({ ref: selected.ref, name: selectedName,
      source: 'shared_resource', relationship: 'recipient', kind: 'apiKey', revision: selected.resourceRevision,
      materialStatus: 'ready', capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } });
    applySavedSecretCatalogPage({
      scope: { serverId: resolveServerProfileScopeIdForIdentifier(account.serverId), accountId: 'account-1' },
      observedAt: 1,
      entries: [savedSecretEntry],
    });
    homes.answer(account.serverId, 'GET /v1/account/saved-secrets/resources', { body: { resources: [savedSecretEntry] } });
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.show).mockClear();
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    await vi.waitFor(() => expect(screen.findByTestId('approvals.approve')).not.toBeNull());
    let choosing: Promise<void> | undefined;
    await act(async () => { choosing = screen.pressByTestIdAsync('approvals.approve'); });
    await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledTimes(1));
    const modal = vi.mocked(Modal.show<typeof SavedSecretPickerModal>).mock.calls[0]![0];
    expect(modal).toMatchObject({ props: { referenceSelection: { onSelect: expect.any(Function) } } });
    const pickerProps = modal.props;
    if (!pickerProps || !('referenceSelection' in pickerProps)) throw new Error('Expected Saved Secret reference selection');
    await act(async () => { pickerProps.referenceSelection.onSelect(selected); await choosing; });
    await vi.waitFor(() => expect(readRenderedText(screen)).toContain(selectedName));
    expect(readRenderedText(screen)).not.toContain(selected.ref);
    expect(artifactWrites()).toEqual([]);
    expect(clientExecutionEffects()).toEqual([]);
    expect(homes.requestsFor('/v1/deployments/environments/environment/bindings')).toEqual([]);
  });

  it('reviews a document suggestion as its before and after instead of raw operands', async () => {
    await prepareApprovalFixture();
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const { captureDocPassageV1, docPassageEditTargetV1 } = await import('@happier-dev/protocol/artifacts/artifactPassageV1');
    const { deriveDocCommentDiscussionCreationLocalIdV1 } = await import('@happier-dev/protocol/artifacts/artifactCollaborationActionsV1');
    const { answerDiscussionThreadForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
    const before = 'Alex has agreed to join the early shift, which ends by two.';
    const { createAccountArtifactStoredEnvelope } = await import('@/sync/domains/artifacts/accountArtifactEnvelope');
    const envelope = await createAccountArtifactStoredEnvelope({ mode: 'plain', header: { kind: 'artifact.legacy', title: 'Opening hours' }, body: { body: before } });
    if (!envelope) throw new Error('Expected the Plain Artifact codec');
    const quote = 'join the early shift';
    const start = before.indexOf(quote);
    const docRef = { kind: 'doc' as const, artifactId: 'doc-private', serverId: account.serverId };
    const passage = captureDocPassageV1({ ref: docRef, revision,
      source: before, range: { start, end: start + quote.length } });
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'doc.edit.propose', summary: 'Propose a document edit',
      actionArgs: {
        target: docPassageEditTargetV1(passage),
        baseRevision: revision, before, after: 'Alex has agreed to help with the morning shift, which ends by three.', reason: 'Clarify the opening hours',
        discussionRef: { serverId: account.serverId, discussionId: 'committed-thread' }, localId: 'suggestion-private',
      } });
    // The approval producer retires its source fixture. Install the receiver's Doc and thread afterwards.
    await prepareApprovalFixture();
    homes.artifacts(account.serverId).replaceStoredRow({ ...envelope, id: 'doc-private', encryptionMode: 'plain', ownerAccountId: 'account-1',
      access: 'owner', publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
    const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'sharing.session', true);
    tryWriteServerEnabledBitInPlace(features, 'sessions.conversations', true);
    homes.answer(account.serverId, '/v1/features', { body: features });
    homes.answer(account.serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId: account.serverId, snapshot: { status: 'ready', features } });
    const network = answerDiscussionThreadForTests(homes, account.serverId, { accountId: 'account-1', loseCreate: false, loseFirstRejoin: false });
    const client = createDiscussionClient({ scope: { serverId: account.serverId, accountId: 'account-1' }, availability: 'available' });
    const created = await client.create({ title: 'Opening hours',
      creationLocalId: deriveDocCommentDiscussionCreationLocalIdV1({ ref: docRef, localId: 'opening-root' }), messageLocalId: 'opening-root',
      anchor: { kind: 'doc', doc: { ref: docRef, revision } }, replyTarget: { kind: 'doc_passage', doc: { ref: docRef, revision } },
      content: { kind: 'doc_passage_comment', passage, content: { v: 1, parts: [{ t: 'text', text: 'Make this warmer.' }] } } });
    expect(created, JSON.stringify(created)).toMatchObject({ kind: 'succeeded' });
    const thread = network.stored()!;
    // The ordinary tail omits the original selection; the approval must request its thread's first page.
    const tail = { ...thread.firstMessage, id: 'tail-message', seq: 101,
      replyTarget: { kind: 'message' as const, messageId: thread.firstMessage.id } };
    let firstPageReads = 0;
    homes.answer(account.serverId, 'GET /v1/discussions/committed-thread/messages', { select: (_input, request) => {
      const first = new URL(request.url).searchParams.get('afterSeq') === '0';
      if (first) firstPageReads += 1;
      return { body: { messages: first ? [thread.firstMessage] : [tail], hasMoreOlder: !first, messageSeq: 101 } };
    } });
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    await vi.waitFor(() => expect(screen.findByTestId('approvals.doc-edit-proposal.diff')).not.toBeNull());
    expect(readRenderedText(screen)).toContain('Clarify the opening hours');
    expect(readRenderedText(screen)).toContain('morning shift');
    await vi.waitFor(() => expect(screen.findByTestId('approvals.doc-edit-proposal.note')).not.toBeNull());
    expect(firstPageReads).toBe(1);
    expect(homes.requests.filter(request => request.method === 'GET'
      && new URL(request.path, 'https://fixture.test').pathname === '/v1/discussions')).toHaveLength(0);
    expect(readRenderedText(screen)).not.toContain('suggestion-private');
    expect(screen.findByTestId('approvals.approve')).not.toBeNull();
  });

  it('names the owning Machine and Clear consequences on the shared Require approval page', async () => {
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'scm.diffSummary.result.clear',
      summary: 'Clear selected saved change explanations.',
      actionArgs: { results: [{ cwd: '/repo', resultId: 'saved', expectedRevision: 1, comparisonId: 'comparison' }] },
      externalActionTarget: { kind: 'machine', machineId: 'machine-target' } });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    expect(readRenderedText(screen)).toContain(t('walkthroughSettings.clearDescription', { machine: 'Rebound workstation' }));
    expect(decisionButton(screen, 'approvals.approve')?.props.title).toBe(t('walkthroughSettings.clear'));
    expect(screen.findByTestId('approvals.reject')).not.toBeNull();
  });
  beforeEach(async () => {
    backSpy.mockReset();
    pushSpy.mockReset();
    dismissToSpy.mockReset();
    approvalHomeFixture = {
      kind: 'resolved',
      serverIdentityId: 'srv_approval_home_a',
      profile: { id: 'ui-A', serverIdentityId: 'srv_approval_home_a', name: '' },
    };
    modalConfirmResult = true;
    sessionFixtures = createSessionFixtures();
    machineFixtures = createMachineFixtures();
    sessionFixturesByServerId = { 'server-cache': sessionFixtures };
    machineFixturesByServerId = { 'server-cache': machineFixtures };
    currentArtifact = createApprovalArtifact();
  });

  it('names the Workflow that asked under Requested by and opens its Run', async () => {
    await prepareApprovalFixture();
    const runId = '00000000-0000-4000-8000-000000000001';
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'system' }, actionId: 'machines.command.run', summary: getActionSpec('machines.command.run').title,
      actionArgs: { command: 'npm run release -- --dry-run\necho done' },
      executionOriginV1: { v: 1, authority: 'account_automation', caller: { kind: 'workflowRun', runId,
          authorization: { principal: { kind: 'api', accountId: 'account-1', principalId: 'account-1', credentialId: 'workflow-pat' }, admittedPermissionCeiling: 'default' } },
        requestId: 'step-1', surface: 'cli', serverId: 'ui-A', serverIdentityId: 'srv_approval_home_a', accountId: 'account-1', machineId: 'machine-daemon', actionId: 'machines.command.run' } });
    currentArtifact = { id: 'artifact-1', fixtureHomeKey: 'ui-A',
      header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    storage.getState().applyWorkflowRunListPage({ windowId: 'all', mode: 'replace', nextCursor: null,
      metadataByRunId: { [runId]: { kind: 'available', value: { title: 'Nightly release' } } },
      runs: [createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'account-1' })] });
    pushSpy.mockClear();
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    await vi.waitFor(() => expect(screen.findByTestId('approvals.requester-title')?.props.children).toBe('Nightly release'));
    expect(screen.findByTestId('approvals.requester-origin')?.props.children).toContain(t('detailPages.approval.origin.workflowRun'));
    await screen.pressByTestIdAsync('approvals.open-workflow-run');
    expect(String(pushSpy.mock.lastCall?.[0])).toContain(`/workflows/runs/${runId}`);
  });

  it('says in the review opened in place why a Workflow asks, and closes it before opening that trigger', async () => {
    await prepareApprovalFixture();
    const runId = '00000000-0000-4000-8000-000000000001';
    const artifact = createWorkflowPublicationApprovalArtifact({ id: 'workflow-asks', runId, requestKind: 'invitation',
      scope: { serverId: 'srv_approval_home_a', accountId: 'account-1' },
      approvalProfileSource: 'trigger', approvalProfileId: 'builtin:external_restricted' });
    currentArtifact = { id: artifact.id, header: artifact.header, body: artifact.body };
    // The Run row as the Run list answers it: a pull request trigger is recorded as a conversation with its trigger.
    storage.getState().applyWorkflowRunListPage({ windowId: 'all', mode: 'replace', nextCursor: null, metadataByRunId: {},
      runs: [createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'account-1', origin: { kind: 'automation',
        automationId: 'automation-1', cause: { kind: 'conversation', triggerId: AutomationTriggerIdSchema.parse('trigger-1'),
          occurrenceKey: AutomationOccurrenceKeyV1Schema.parse('0IOh28L_w40UwLLSnTFvsxJ3cCYhzcMw5wtLlTiupfs'), occurredAt: 1_800_000_000_000 } } })] });
    const { ApprovalReviewModal } = await import('./ApprovalReviewModal');
    const order: string[] = [];
    pushSpy.mockClear();
    const screen = await renderScreen(<ApprovalReviewModal artifactId={artifact.id} serverId={account.serverId}
      onDismissed={() => {}} onClose={() => { order.push(`closed after ${pushSpy.mock.calls.length} openings`); }} />);
    await vi.waitFor(() => expect(screen.findHostByTestId('approvals.reason')).not.toBeNull(), { timeout: 10_000 });
    expect(screen.getTextContent()).toContain(t('workflows.triggers.guided.profile.stranger.asking'));
    await screen.pressByTestIdAsync('approvals.reason-change');
    expect(order).toEqual(['closed after 0 openings']);
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(pushSpy.mock.lastCall)).toContain('trigger-1');
  });

  it('hands a private Post to the daemon after the review page unmounts during its fresh Artifact read', async () => {
    const requestLocalId = 'discussion-follow-v1:private-question';
    const acceptedTurnId = 'native-turn-private-question';
    const localId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: 'session-1', localId: requestLocalId, acceptedTurnId });
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent', discussionDraftReview: true,
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
        serverId: 'creator-daemon-profile', serverIdentityId: 'srv_approval_home_a', accountId: 'account-1',
        sessionId: 'session-1', machineId: 'machine-exact', actionId: 'discussion.reply', requestId: localId,
        sessionInputSource: { sourceSessionId: 'session-1', sourceInputId: requestLocalId, sourceTurnId: acceptedTurnId, via: 'action',
          discussionAddressing: { discussionId: 'private-discussion', messageId: 'question', throughSeq: 2, participantSessionId: 'session-1' } },
        discussionReplyReturn: { serverId: 'srv_approval_home_a', requestLocalId, acceptedTurnId },
        actionRequestAttributionV1: { requestRef: requestLocalId,
          requester: { serverId: 'srv_approval_home_a', accountId: 'account-1' },
          persona: { serverId: 'srv_approval_home_a', sessionId: 'session-1' },
          origin: { kind: 'discussion', discussion: { serverId: 'srv_approval_home_a', discussionId: 'private-discussion' }, messageId: 'question' } } },
      approval: { flow: 'deferred', result: 'required' },
      actionId: 'discussion.reply', actionArgs: { discussionId: 'private-discussion', localId,
        content: { v: 1, parts: [{ t: 'text', text: 'Private answer' }] },
        replyTarget: { kind: 'message', messageId: 'question' } }, summary: 'Post the answer' });
    currentArtifact = { id: 'private-post-approval', header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="private-post-approval" />);
    await vi.waitFor(() => expect(screen.findByTestId('approvals.approve')).not.toBeNull());
    const reading = createDeferred<void>();
    const releaseRead = createDeferred<void>();
    let decisionSignal: AbortSignal | null | undefined;
    homes.answer(account.serverId, 'GET /v1/artifacts/private-post-approval', { select: async (_input, incoming) => {
      reading.resolve();
      await releaseRead.promise;
      const response = await homes.artifacts(account.serverId).handle('/v1/artifacts/private-post-approval', incoming.init);
      if (!response) throw new Error('Expected the original private approval');
      return { status: response.status, body: await response.json() };
    } });
    homes.answer(account.serverId, '/v1/actions/approval.request.decide', { select: (input, incoming) => {
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(input);
      expect(envelope.input).toMatchObject({ artifactId: 'private-post-approval', decision: 'approve' });
      decisionSignal = incoming.signal;
      return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide',
        requestId: envelope.requestId, execution: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' } }) };
    } });
    try {
      await act(async () => { screen.pressByTestId('approvals.approve'); await reading.promise; });
      await act(async () => { await screen.unmount(); });
    } finally { releaseRead.resolve(); }
    await waitForHomeGovernance(() => {
      expect(homes.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1);
      expect(decisionSignal).toBeInstanceOf(AbortSignal);
    });
    expect(decisionSignal?.aborted).toBe(false);
    // The genuine daemon refusal proves no publication happened. The page
    // lifetime must not cancel the decision before it reaches that boundary.
    expect(artifactWrites('private-post-approval')).toEqual([]);
  });

  it('names the origin Machine of a sessionless daemon approval in its existing requester context', async () => {
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'system', pluginId: 'example.observer', contributionLocalId: 'observer' },
      actionId: 'automation.event.sources.list', actionArgs: { transport: { kind: 'checkpointedPull' } }, summary: 'Read sources',
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'plugin', serverId: 'ui-A',
        serverIdentityId: 'srv_approval_home_a', machineId: 'machine-daemon', actionId: 'automation.event.sources.list', requestId: 'request',
        caller: { kind: 'plugin', pluginId: 'example.observer', contributionLocalId: 'observer',
          sourceCustody: { kind: 'development', registeredRootId: 'observer-root' } } } });
    currentArtifact = { id: 'artifact-1', fixtureHomeKey: 'ui-A',
      header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    sessionFixturesByServerId = { 'ui-A': {} };
    machineFixturesByServerId = { 'ui-A': { 'machine-daemon': createMachineFixture({ id: 'machine-daemon',
      metadata: { ...createMachineFixture().metadata!, displayName: 'Build Mac', host: 'build.test' } }) } };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    expect(await readRenderedTextWithRowContent(screen)).toContain('Build Mac');
  });

  it('keeps a CLI delete target readable when the target is also the requesting Session', async () => {
    const artifact = await createBuiltInApprovalArtifact({
      actionId: 'session.delete',
      actionArgs: { sessionId: 'session-1' },
      summary: 'Delete session',
      serverId: 'server-cache',
      executedResult: { success: true },
    });
    const request = ApprovalRequestV2Schema.parse({
      ...JSON.parse(artifact.body),
      createdBy: { surface: 'cli', sessionId: 'session-1' },
      requestedSurface: 'cli',
      executionOriginV1: {
        ...JSON.parse(artifact.body).executionOriginV1,
        surface: 'cli',
      },
    });
    currentArtifact = {
      ...artifact,
      header: buildApprovalRequestArtifactHeaderV1(request),
      body: JSON.stringify(request),
    };
    sessionFixturesByServerId = {
      'ui-A': {
        'session-1': createSessionFixture({
          id: 'session-1',
          metadata: {
            name: 'Release cleanup',
            host: 'build.test',
            path: '/workspace/release',
            machineId: 'machine-delete',
          },
        }),
      },
    };
    machineFixturesByServerId = {
      'ui-A': {
        'machine-delete': createMachineFixture({
          id: 'machine-delete',
          metadata: {
            displayName: 'Build Mac',
            host: 'build.test',
            platform: 'darwin',
            happyCliVersion: '0.0.0-test',
            happyHomeDir: '/Users/tester/.happier',
            homeDir: '/Users/tester',
          },
        }),
      },
    };

    const screen = await renderScreen(
      <approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />,
    );
    const text = await readRenderedTextWithRowContent(screen);

    expect(text).toContain('Release cleanup');
    expect(text).toContain(`${t('contextBar.machine')} Build Mac`);
    expect(text).toContain('…ession-1');
  });

  it('names the Session that asked, not the Session it asks to delete, and each included step once', async () => {
    const artifact = await createBuiltInApprovalArtifact({
      actionId: 'session.delete', actionArgs: { sessionId: 'session-1' }, summary: 'Delete session', serverId: 'server-cache',
    });
    const body = JSON.parse(artifact.body);
    const request = ApprovalRequestV2Schema.parse({
      ...body,
      createdBy: { surface: 'agent', sessionId: 'session-2' }, requestedSurface: 'agent',
      executionOriginV1: { ...body.executionOriginV1, surface: 'agent', sessionId: 'session-1',
        caller: { kind: 'session', sessionId: 'session-2', starterDepth: 0, turnDepth: 0 } },
      preview: { actionId: 'session.delete', actionArgs: { sessionId: 'session-1' }, summary: 'Delete session',
        hostReviewedChildren: { children: [
          { action: 'session.stop', role: 'stop', input: { sessionId: 'session-1' } },
          { action: 'session.stop', role: 'stop', input: { sessionId: 'session-1', stopIntent: 'lifecycle_control' } },
        ] } },
    });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const named = (id: string, name: string) => createSessionFixture({ id,
      metadata: { name, host: 'build.test', path: `/workspace/${id}`, machineId: 'machine-delete' } });
    sessionFixturesByServerId = { 'ui-A': { 'session-1': named('session-1', 'Release cleanup'), 'session-2': named('session-2', 'Weekly tidy') } };

    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    await waitForHomeGovernance(() => expect(readRenderedText(screen)).toContain('Weekly tidy'));
    const text = readRenderedText(screen);
    expect(text).toContain('Release cleanup');
    expect(text.split(t('approvals.includedStepsTitle'))[1]!.split('Stop Session')).toHaveLength(2);
  });

  it('keeps an executed preset refusal visible as failure without completion navigation', async () => {
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'machines.presets.archive',
      actionArgs: { homeId: approvalHomeFixture.serverIdentityId, id: 'preset-1', expectedRevision: 0 },
      summary: 'Archive preset',
      executedResult: { kind: 'refused', code: 'provider_unavailable' },
    });
    const { ApprovalDetailScreen } = approvalDetailScreenModule;
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" completionHref="/" />,
    );
    // The readable reason leads; its typed code waits in the technical disclosure.
    const reason = approvalItem(screen, 'approvals.status')?.props.subtitle;
    expect(reason).toBe(t('session.startFailure.cause.provider_unavailable'));
    const { ApprovalTechnicalDetails } = await import('./ActionApprovalFieldsCard');
    // One disclosure: the Home's original operand, the concurrency revision and the failure code.
    expect(screen.findAllByType(ApprovalTechnicalDetails as never).map((node) => node.props.lines)).toEqual([
      expect.arrayContaining([
        { key: 'expectedRevision', label: 'Expected revision', value: '0' },
        { key: 'failure-code', label: t('common.error'), value: 'provider_unavailable' },
      ]),
    ]);
    expect(readRenderedText(screen)).toContain(t('approvals.status.failed'));
    expect(readRenderedText(screen)).not.toContain(t('approvals.status.executed'));
    expect(dismissToSpy).not.toHaveBeenCalled();
  });

  it('shows an uncertain reset-bound withdrawal on the approval detail without completion navigation', async () => {
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'session.pending.resetStart.cancel',
      actionArgs: { sessionId: 'session-1', localId: 'pending-1' },
      sourceSessionId: 'session-1',
      summary: 'Cancel reset-bound queued work',
      executedResult: { outcome: 'delivery_unknown' },
    });
    const { ApprovalDetailScreen } = approvalDetailScreenModule;
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" completionHref="/" />);

    expect(readRenderedText(screen)).toContain(t('automations.detail.runMeta.dispatchState.outcomeUnknown'));
    expect(readRenderedText(screen)).not.toContain(t('approvals.status.executed'));
    expect(dismissToSpy).not.toHaveBeenCalled();
  });

  it.each([
    { spent: false, diagnostics: { diagnosticCode: 'codex_reset_credit_not_used' } },
    { spent: true, diagnostics: undefined },
  ])('says an executed reset-credit approval spent nothing only when the provider said so (spent: $spent)', async ({ spent, diagnostics }) => {
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'session.usageLimit.consumeResetCredit',
      actionArgs: { sessionId: 'session-1', issueFingerprint: 'usage-limit:codex:turn-1' },
      sourceSessionId: 'session-1',
      summary: 'Apply reset credit',
      executedResult: { ok: true, status: 'waiting', sessionId: 'session-1', ...(diagnostics ? { diagnostics } : {}) },
    });
    const { ApprovalDetailScreen } = approvalDetailScreenModule;
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" completionHref="/" />);
    const statement = t('session.usageLimitRecovery.resetCreditNotUsed');
    if (spent) expect(readRenderedText(screen)).not.toContain(statement);
    else expect(approvalItem(screen, 'approvals.status')?.props.subtitle).toBe(statement);
  });

  it('shows the bound Browser open operation beside an executed receipt that only accepted it', async () => {
    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    const { ActionOperationSnapshotV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
    const base = await createBuiltInApprovalArtifact({
      actionId: 'browser.view.open',
      sourceSessionId: 'session-1',
      actionArgs: { kind: 'openView', commandId: 'c1', browserSessionId: 'bs', viewId: 'v1', platform: 'web',
        target: { kind: 'externalUrl', targetId: 't', url: 'http://localhost:5173/login' } },
      summary: 'Open browser view',
      executedResult: { v: 1, status: 'in_progress', phase: 'browser_runtime_provisioning', commandId: 'c1',
        browserSessionId: 'bs', viewId: 'v1', operationId: 'open-1' },
    });
    const request = ApprovalRequestV2Schema.parse(JSON.parse(base.body));
    const machineId = request.executionOriginV1.machineId;
    const accountId = request.executionOriginV1.accountId;
    if (!machineId || !accountId) throw new Error('Expected the real source Session approval to bind its operation owner');
    currentArtifact = base;
    await prepareApprovalFixture(createRootLayoutFeaturesResponse({
      features: { browser: { enabled: true, automation: { enabled: true } } },
      capabilities: { serverIdentity: { serverIdentityId: approvalHomeFixture.profile!.serverIdentityId } },
    }));
    const sandboxPath = '/v1/actions/browser.sandbox.install';
    const sandboxFailure = { ok: false, errorCode: 'action_forbidden', error: 'Private sandbox install trace',
      effectAttempted: false, failureCause: { phase: 'action.owner', errorClass: 'HttpStatusError', errorCode: 'forbidden', httpStatus: 403 },
    } as const;
    homes.answer(account.serverId, sandboxPath, { select: body => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(body);
      return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'browser.sandbox.install',
        requestId: request.requestId, execution: sandboxFailure }) };
    } });
    const operationServerId = resolveServerProfileScopeIdForIdentifier(account.serverId);
    const operation = (overrides: Record<string, unknown>) => ActionOperationSnapshotV1Schema.parse({
      version: 1, operationId: 'open-1', revision: 1, actionId: 'browser.view.open', state: 'running',
      title: 'Open browser view', createdAt: 1, startedAt: 2, cancellation: 'unsupported',
      scope: { accountId, machineId, sessionId: 'session-1' }, ...overrides });
    const { ApprovalDetailScreen } = approvalDetailScreenModule;
    try {
      actionOperationStore.mergeSnapshots({ serverId: operationServerId, snapshots: [operation({
        progress: { kind: 'phase', phase: 'browser_runtime_provisioning', label: 'Preparing' } })] });
      const preparing = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
      expect(approvalItem(preparing, 'approvals.browser-open')?.props.subtitle).toBe(t('browserPresence.stream.preparingTitle'));
      // Accepted is not opened: the receipt still reads Executed while the operation is live.
      expect(readRenderedText(preparing)).toContain(t('approvals.status.executed'));

      await act(async () => {
        actionOperationStore.mergeSnapshots({ serverId: operationServerId, snapshots: [operation({ revision: 2 })] });
      });
      expect(approvalItem(preparing, 'approvals.browser-open')?.props.subtitle).toBe(t('browserPresence.stream.openingPage'));

      await act(async () => {
        actionOperationStore.mergeSnapshots({ serverId: operationServerId, snapshots: [operation({ revision: 3, state: 'succeeded', settledAt: 4,
          result: { v: 1, commandId: 'c1', status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] } })] });
      });
      expect(approvalItem(preparing, 'approvals.browser-open')?.props.subtitle).toBe(t('browserPresence.stream.pageOpened'));
      // No sandbox is allowed to open a page that is open; a blocked sandbox has its one Allow control.
      expect(preparing.findAllByTestId('approvals.browser-open-allow-sandbox')).toHaveLength(0);

      await act(async () => {
        actionOperationStore.reset();
        actionOperationStore.mergeSnapshots({ serverId: operationServerId, snapshots: [operation({ revision: 4, state: 'failed', settledAt: 5,
          error: { errorCode: 'browser_root_unsupported', error: 'Producer copy' } })] });
      });
      expect(approvalItem(preparing, 'approvals.browser-open')?.props.subtitle)
        .toBe('Happier runs as root on this computer. Run it as an ordinary user, then try again.');
      expect(approvalItem(preparing, 'approvals.browser-open')?.props.title).toBe("The Browser can't start");
      expect(preparing.findAllByTestId('approvals.browser-open-allow-sandbox')).toHaveLength(0);

      await act(async () => {
        actionOperationStore.reset();
        actionOperationStore.mergeSnapshots({ serverId: operationServerId, snapshots: [operation({ revision: 4, state: 'failed', settledAt: 5,
          error: { errorCode: 'browser_future_start_refusal', error: 'Untrusted producer copy' } })] });
      });
      expect(approvalItem(preparing, 'approvals.browser-open')?.props.subtitle).toBe(t('browserLaunchpad.status.unavailableGeneric'));

      await act(async () => {
        actionOperationStore.reset();
        actionOperationStore.mergeSnapshots({ serverId: operationServerId, snapshots: [operation({ revision: 4, state: 'succeeded', settledAt: 5,
          result: { v: 1, commandId: 'c1', status: 'failed', adapterKind: 'chromiumSidecar',
            error: { code: 'sandbox_unavailable', message: 'Managed Chromium sandbox is unavailable.' } } })] });
      });
      expect(approvalItem(preparing, 'approvals.browser-open-allow-sandbox')?.props.title).toBe(t('browserPresence.stream.sandboxAllow'));
      const { TechnicalDetailsDisclosure } = await import('@/components/ui/lists/TechnicalDetailsDisclosure');

      const refusal = {
        errorCode: 'browser_runtime_provisioning_failed', error: 'Private Browser install trace',
        requestId: 'browser-open-approval-refusal', effectAttempted: false,
        failureCause: { phase: 'action.owner', errorClass: 'HttpStatusError', errorCode: 'forbidden', httpStatus: 403 },
      };
      await act(async () => {
        actionOperationStore.reset();
        actionOperationStore.mergeSnapshots({ serverId: operationServerId, snapshots: [operation({
          revision: 5, state: 'failed', settledAt: 6, error: refusal,
        })] });
      });
      const { BrowserOpenApprovalProgress } = await import('./BrowserOpenOperationStatus');
      const prompt = await renderScreen(
        <BrowserOpenApprovalProgress request={request} serverId={account.serverId} title="Open browser" chrome="card" decisionsAvailable />,
      );
      try {
        for (const [surface, testID] of [
          [preparing, 'approvals.browser-open-technical-details'],
          [prompt, 'approval-prompt-browser-open-technical-details'],
        ] as const) {
          expect.soft(surface.findAllByType(TechnicalDetailsDisclosure as never)
            .find(node => node.props.testID === testID)?.props.lines).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'requestId', value: refusal.requestId }),
            expect.objectContaining({ key: 'effectAttempted', value: 'false' }),
            expect.objectContaining({ key: 'causeCode', value: refusal.failureCause.errorCode }),
          ]));
          expect(surface.getTextContent()).not.toContain(refusal.error);
        }
      } finally {
        await prompt.unmount();
      }

      await act(async () => {
        actionOperationStore.reset();
        actionOperationStore.mergeSnapshots({ serverId: operationServerId, snapshots: [operation({ revision: 6, state: 'succeeded', settledAt: 7,
          result: { v: 1, commandId: 'c1', status: 'failed', adapterKind: 'chromiumSidecar',
            error: { code: 'sandbox_unavailable', message: 'Managed Chromium sandbox is unavailable.' } } })] });
      });
      await preparing.pressByTestIdAsync('approvals.browser-open-allow-sandbox');
      await vi.waitFor(() => expect(homes.requestsFor(sandboxPath)).toHaveLength(1));
      await vi.waitFor(() => expect(approvalItem(preparing, 'approvals.browser-open-allow-sandbox')?.props.subtitle)
        .toBe(t('errors.permissionDenied')));
      expect.soft(preparing.findAllByType(TechnicalDetailsDisclosure as never)
        .find(node => node.props.testID === 'approvals.browser-open-allow-sandbox-technical-details')?.props.lines)
        .toEqual(expect.arrayContaining([expect.objectContaining({ key: 'code', value: sandboxFailure.errorCode })]));
      expect(preparing.getTextContent()).not.toContain(sandboxFailure.error);
    } finally {
      actionOperationStore.reset();
    }
  });

  it('follows the detached operation an executed receipt accepted until it settles (CLOUD-ACQ)', async () => {
    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    const { ActionOperationSnapshotV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
    const { ManagedDeleteInputV1Schema, ManagedDeleteOutputV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
    const homeId = approvalHomeFixture.serverIdentityId;
    const actionId = 'machines.managed.delete';
    const request = ApprovalRequestV2Schema.parse({
      v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 3,
      actionId, requestedSurface: 'cli', createdBy: { surface: 'cli' },
      actionArgs: ManagedDeleteInputV1Schema.parse({ homeId, managedId: 'managed-1', when: 'now',
        expectedRevision: 1, intent: 'delete', reviewedDependencies: true }),
      summary: 'Delete machine',
      executionOriginV1: { v: 1, actionId, surface: 'cli', authority: 'present_user', serverId: homeId,
        accountId: 'account-1', requestId: 'delete-request', caller: { kind: 'host' } },
      decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user', decidingAccountId: 'account-1' },
      execution: { executedAtMs: 3, ok: true, result: ManagedDeleteOutputV1Schema.parse({
        kind: 'accepted', managedId: 'managed-1', intentRevision: 2,
        operation: { operationId: 'delete-1' },
        machineReferences: { homeId, machineId: 'guest-1', coverage: 'complete', references: [], unavailable: [] },
      }) },
    });
    currentArtifact = { id: 'artifact-1', fixtureHomeKey: 'server-cache',
      header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    await prepareApprovalFixture();
    const operationServerId = resolveServerProfileScopeIdForIdentifier(account.serverId);
    const operation = (overrides: Record<string, unknown>) => ActionOperationSnapshotV1Schema.parse({
      version: 1, operationId: 'delete-1', revision: 1, actionId, state: 'running',
      title: 'Delete machine', createdAt: 1, startedAt: 2, cancellation: 'unsupported',
      scope: { accountId: 'account-1', machineId: 'controller-1' }, ...overrides });
    const { ApprovalDetailScreen } = approvalDetailScreenModule;
    try {
      actionOperationStore.mergeSnapshots({ serverId: operationServerId, snapshots: [operation({})] });
      const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
      // Executed only accepted the Delete: the operation row says it is still running.
      expect(approvalItem(screen, 'approvals.operation')?.props.subtitle).toBe(t('inbox.actionOperations.status.running'));

      await act(async () => {
        actionOperationStore.mergeSnapshots({ serverId: operationServerId, snapshots: [operation({ revision: 2, state: 'failed', settledAt: 3,
          error: { errorCode: 'provider_unavailable', error: 'Hetzner refused the request.' } })] });
      });
      const failed = String(approvalItem(screen, 'approvals.operation')?.props.subtitle);
      expect(failed).toContain(t('inbox.actionOperations.status.failed'));
      expect(failed).not.toContain(t('inbox.actionOperations.status.running'));
    } finally {
      actionOperationStore.reset();
    }
  });

  it('names an agent draft for a Discussion as Post and Decline', async () => {
    const artifact = await createCurrentApprovalArtifact('server-cache');
    const produced = JSON.parse(artifact.body);
    const post = { discussionId: 'discussion-1', localId: 'draft-local-1', mentionedSessionIds: [],
      content: { v: 1, parts: [{ type: 'text', text: 'Start backoff at 800 ms.' }] } };
    const request = ApprovalRequestV2Schema.parse({ ...produced, actionId: 'discussion.post', actionArgs: post,
      requestedSurface: 'agent', createdBy: { surface: 'agent', sessionId: 'session-1' },
      executionOriginV1: { ...produced.executionOriginV1, actionId: 'discussion.post', surface: 'agent',
        caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 } } });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    await vi.waitFor(() => expect(screen.findByTestId('approvals.approve')).not.toBeNull());
    expect(decisionButton(screen, 'approvals.approve')?.props.title).toBe(t('session.collaboration.discussion.draftReview.post'));
    expect(decisionButton(screen, 'approvals.reject')?.props.title).toBe(t('session.collaboration.discussion.draftReview.decline'));
  });

  it.each([['admitted on a Machine', { kind: 'machine', machineId: 'machine-target' }], ['with no admitted scope', undefined]] as const)(
    'offers "Next time in this Session" for an agent ask %s from the viewer\'s own Session', async (_label, approvalScope) => {
      const artifact = await createCurrentApprovalArtifact('server-cache');
      const produced = JSON.parse(artifact.body);
      const post = { discussionId: 'discussion-1', localId: 'draft-local-1', mentionedSessionIds: [],
        content: { v: 1, parts: [{ type: 'text', text: 'Start backoff at 800 ms.' }] } };
      const request = ApprovalRequestV2Schema.parse({ ...produced, actionId: 'discussion.post', actionArgs: post,
        requestedSurface: 'agent', createdBy: { surface: 'agent', sessionId: 'session-1' },
        ...(approvalScope ? { approvalScope } : {}),
        executionOriginV1: { ...produced.executionOriginV1, actionId: 'discussion.post', surface: 'agent',
          caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 } } });
      currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
      const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
      await vi.waitFor(() => expect(screen.findByTestId('approvals.session-consent:always')).not.toBeNull());
      // The Machine rung exists exactly when admission scoped the request, and reads the Machine by name.
      if (approvalScope) {
        expect(screen.findByTestId('approvals.session-consent:scoped')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('machine-target');
      } else {
        expect(screen.findByTestId('approvals.session-consent:scoped')).toBeNull();
      }
    });

  it('uses the capability controller in the in-place review footer', async () => {
    const artifact = await createBuiltInApprovalArtifact({
      actionId: 'session.capabilities.set',
      actionArgs: { sessionId: 'session-1', kind: 'skill', id: 'skill-reviewed', state: 'on' },
      sourceSessionId: 'session-1',
      summary: 'Turn on a skill',
    });
    currentArtifact = artifact;
    await prepareApprovalFixture();
    const { emptyPromptLibraryRecordV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryCatalogV1');
    const { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryCatalogKeyV1Schema } =
      await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
    homes.answer(account.serverId, PROMPT_LIBRARY_ROWS_ROUTE_V1, {
      body: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
        key, revision: 1, content: key === 'skill-rules' ? { t: 'plain', v: emptyPromptLibraryRecordV1(key) } : null,
      })) },
    });
    const { ApprovalReviewModal } = await import('./ApprovalReviewModal');
    const setChrome = vi.fn();
    await renderScreen(<ApprovalReviewModal artifactId={artifact.id} serverId={account.serverId}
      onClose={() => {}} onDismissed={() => {}} setChrome={setChrome} />);
    await vi.waitFor(() => expect(setChrome.mock.lastCall?.[0].footer).toBeTruthy());
    const footer = await renderScreen(setChrome.mock.lastCall?.[0].footer);
    expect(decisionButton(footer, 'approvals.approve')?.props.title).toBe(t('capabilities.session.ask.allowSession'));
    await vi.waitFor(() => expect(footer.findByTestId('approvals.always')).not.toBeNull());
  });

  it('keeps settled capability review fields readable without offering another approval', async () => {
    const { getActionSpec } = await import('@happier-dev/protocol/actions');
    const { settleApprovalRequestActionArgs } = await import('@happier-dev/protocol/approvals/approvalRequestTransition');
    const spec = getActionSpec('skills.rules.set');
    const input = spec.inputSchema.parse({ items: [{ skillId: 'skill-reviewed' }],
      change: { kind: 'write', write: { place: { t: 'machine', machineId: 'machine-1' }, state: 'on' } } });
    const artifact = await createBuiltInApprovalArtifact({ actionId: spec.id, actionArgs: input, summary: spec.title,
      preview: { actionId: spec.id, actionArgs: spec.projectObservationInput?.(input) } });
    const open = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
    const settled = ApprovalRequestV2Schema.parse({ ...open, status: 'executed', updatedAtMs: 3,
      actionArgs: settleApprovalRequestActionArgs(open), decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 3, ok: true } });
    currentArtifact = { ...artifact, body: JSON.stringify(settled), header: buildApprovalRequestArtifactHeaderV1(settled) };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    const text = await readRenderedTextWithRowContent(screen);
    expect(text).toContain('Turn on');
    expect(text).toContain('Where');
    expect(text).not.toContain(t('approvals.unsafeDetailsBody'));
    expect(screen.findAllByTestId('approvals.approve')).toHaveLength(0);
    // History already consumed by an older development writer cannot reconstruct the change.
    // It reports unavailable history without claiming another decision can be made.
    const reduced = ApprovalRequestV2Schema.parse({ ...settled, actionArgs: spec.projectObservationInput?.(input) });
    currentArtifact = { ...artifact, body: JSON.stringify(reduced), header: buildApprovalRequestArtifactHeaderV1(reduced) };
    const history = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    expect(await readRenderedTextWithRowContent(history)).toContain(t('common.unavailable'));
    expect(await readRenderedTextWithRowContent(history)).not.toContain(t('approvals.unsafeDetailsBody'));
    expect(history.findAllByTestId('approvals.approve')).toHaveLength(0);
  });

  it('uses the typed stale outcome even when execution carries another diagnostic message', async () => {
    const artifact = await createDaemonRoutedApprovalArtifact();
    const request = ApprovalRequestV2Schema.parse({
      ...JSON.parse(artifact.body),
      status: 'failed',
      updatedAtMs: 2,
      ...approvedFixtureLifecycle(artifact.body, 2),
      execution: { executedAtMs: 2, ok: false, errorCode: 'approval_stale', error: 'Reviewed policy no longer matches' },
    });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);

    expect(approvalItem(screen, 'approvals.status')?.props.subtitle).toBe(t('approvals.staleFailure'));
  });

  it('names an unattempted effect in Status and an attempted failure by its action', async () => {
    const artifact = await createDaemonRoutedApprovalArtifact();
    const failedWith = (execution: Record<string, unknown>) => ApprovalRequestV2Schema.parse({
      ...JSON.parse(artifact.body), status: 'failed', updatedAtMs: 2,
      ...approvedFixtureLifecycle(artifact.body, 2),
      execution: { executedAtMs: 2, ok: false, ...execution },
    });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const outcomeOf = async (request: ApprovalRequestV2) => {
      currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
      const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
      // One failure statement: the Status row carries the reason; no second "Couldn't finish" row repeats the title.
      return { status: approvalStatus(screen), reason: approvalItem(screen, 'approvals.status')?.props.subtitle,
        failureRow: screen.findByTestId('approvals.execution-failure') !== null };
    };

    expect(await outcomeOf(failedWith({
      errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable', effectAttempted: false,
    }))).toEqual({ status: t('approvals.status.notRun'), reason: t('approvals.failureNoReason'), failureRow: false });
    expect(await outcomeOf(failedWith({
      errorCode: 'executor_failed', error: 'Executor failed', effectAttempted: true,
    // An attempted failure whose cause has no words still says, truthfully, that it stopped; its code waits in Technical details.
    }))).toMatchObject({ reason: t('approvals.failureUnworded'), failureRow: false });
  });

  it('says what failed when a recorded failure carries only a machine code, never that the decision could not be saved', async () => {
    const artifact = await createDaemonRoutedApprovalArtifact();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const reasonOf = async (errorCode: string) => {
      const request = ApprovalRequestV2Schema.parse({
        ...JSON.parse(artifact.body), status: 'failed', updatedAtMs: 2,
        automaticChecks: undefined,
        decision: { kind: 'approve', decidedAtMs: 2 },
        execution: { executedAtMs: 2, ok: false, errorCode, error: errorCode, effectAttempted: true },
      });
      currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
      const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
      return approvalItem(screen, 'approvals.status')?.props.subtitle;
    };

    expect(await reasonOf('plugin_change_daemon_unavailable')).toBe(t('approvals.pluginChangeDaemonUnavailable'));
    expect(await reasonOf('terminal_busy')).toBe(t('terminalEmbedded.errors.busy'));
    expect(await reasonOf('executor_failed')).toBe(t('approvals.failureNoReason'));
  });

  it('says a cross-Machine request its target refused at dispatch, and keeps the delivered result apart from the failed run', async () => {
    // The corridor's record (W33 G04, approval f33cf232): the effect failed at dispatch, and the asking Session got the result.
    const artifact = await createDaemonRoutedApprovalArtifact();
    const request = ApprovalRequestV2Schema.parse({
      ...JSON.parse(artifact.body), status: 'failed', updatedAtMs: 2, automaticChecks: undefined,
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 2, ok: false, errorCode: 'machine_target_not_current',
        error: 'Machine 3d46d1fe-4eed-4dc2-a72c-716fde062060 RPC target refused: requester_unavailable',
        failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: 'machine_target_not_current', httpStatus: null } },
      delivery: { status: 'accepted', localId: `approval-result:${artifact.id}` },
    });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
    expect(approvalStatus(screen)).toBe(t('approvals.status.failed'));
    expect(approvalItem(screen, 'approvals.status')?.props.subtitle).toBe(t('approvals.failureDispatchRefused'));
    expect(approvalItem(screen, 'approvals.result-delivery')?.props.detail).toBe(t('session.askRecord.sent'));
    expect(screen.getTextContent()).not.toContain(t('approvals.failureNoReason'));
    await screen.unmount();
  });

  it('says a refused request did not run, with its cause, and keeps the executor diagnostic in Technical details', async () => {
    const artifact = await createDaemonRoutedApprovalArtifact();
    // The Home's header refusal (`externalActionHeaderRefusalFailure`): nothing ran, and its prose is a diagnostic.
    // A request without automatic checks: the refusal settles on the person's approval alone.
    const open = { ...JSON.parse(artifact.body), automaticChecks: undefined };
    const { projectApprovalExecutionFailureV2 } = await import('@happier-dev/protocol/approvals/approvalExecutionFailure');
    const execution = projectApprovalExecutionFailureV2({ request: ApprovalRequestV2Schema.parse(open), executedAtMs: 2, failure: {
      ok: false, errorCode: 'action_failed', error: 'External Action authorization unavailable: not_authenticated',
      effectAttempted: false, details: { authorizationRefusalReason: 'not_authenticated' },
      failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null },
    } });
    const request = ApprovalRequestV2Schema.parse({ ...open, status: 'failed', updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2 }, execution });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
    // Refused before any effect: a neutral "Not run" under the title, as Canceled and Declined read (NF-24),
    // and the Status row says why, once, without repeating the status.
    const header = screen.tree.root.findAll(node => node.props?.testID === 'approvals.header' && node.props?.title !== undefined)[0];
    expect((header?.props.meta as readonly { key: string; text: string }[] | undefined)?.find(item => item.key === 'status')?.text)
      .toBe(t('approvals.status.notRun'));
    expect(approvalItem(screen, 'approvals.status')?.props.detail).toBeUndefined();
    expect(approvalItem(screen, 'approvals.status')?.props.subtitle).toBe(t('approvals.failureNotAuthorized'));
    expect(screen.findByTestId('approvals.execution-failure') === null).toBe(true);
  });

  it('says why the Action failed right after its status, before where its result went', async () => {
    const artifact = await createDaemonRoutedApprovalArtifact();
    const open = { ...JSON.parse(artifact.body), automaticChecks: undefined };
    const { projectApprovalExecutionFailureV2 } = await import('@happier-dev/protocol/approvals/approvalExecutionFailure');
    const execution = projectApprovalExecutionFailureV2({ request: ApprovalRequestV2Schema.parse(open), executedAtMs: 2, failure: {
      ok: false, errorCode: 'action_failed', error: 'action_failed', effectAttempted: true,
      failureCause: { phase: 'execution', errorClass: 'Error', errorCode: null, httpStatus: null },
    } });
    const request = ApprovalRequestV2Schema.parse({ ...open, status: 'failed', updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2 }, execution,
      delivery: { status: 'held', localId: 'approval-result:held', code: 'session_input_target_unavailable',
        failureCause: { phase: 'session.input.admission', errorClass: 'Error', errorCode: 'held_by_person', httpStatus: null } } });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
    const order = screen.findAllByType(Item).map(node => node.props.testID)
      .filter(id => id === 'approvals.status' || id === 'approvals.execution-failure' || id === 'approvals.result-delivery');
    // The reason is the Status row's own line, so Delivery follows it directly.
    expect(order).toEqual(['approvals.status', 'approvals.result-delivery']);
    expect(approvalItem(screen, 'approvals.status')?.props.subtitle).toBeTruthy();
    await screen.unmount();
  });

  it('names an unknown outcome once: the status says it, the failure row says what to do', async () => {
    const artifact = await createDaemonRoutedApprovalArtifact();
    const open = { ...JSON.parse(artifact.body), automaticChecks: undefined };
    const request = ApprovalRequestV2Schema.parse({ ...open, status: 'outcome_unknown', updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 2, ok: false, effectAttempted: true,
        errorCode: 'approval_execution_outcome_unknown', error: 'approval_execution_outcome_unknown' } });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
    expect(approvalStatus(screen)).toBeTruthy();
    expect(approvalItem(screen, 'approvals.status')?.props.subtitle).toBe(t('errors.scmOutcomeUnknown'));
    expect(screen.findByTestId('approvals.execution-failure') === null).toBe(true);
  });

  it('answers a shared check’s consent on the page as the transcript card does: the check leads, Allow · Skip answer it', async () => {
    const artifact = await createDaemonRoutedApprovalArtifact();
    const selected = { phase: 'before', actionIds: ['session.title.set'], mode: 'wait', onFailure: 'ask',
      automationId: 'automation-freeze', triggerId: 'trigger-freeze', triggerRevision: 1,
      workflowId: 'artifact-release-freeze', workflowRevision: 3, ownerAccountId: 'account-mara' };
    const request = ApprovalRequestV2Schema.parse({ ...JSON.parse(artifact.body), automaticChecks: {
      phase: 'consent', humanApprovalRequired: false, subjects: [], selectionStatus: 'ready',
      notices: [{ code: 'action_automation_skipped', reason: 'machineRequired', automationId: 'automation-lint',
        triggerId: 'trigger-lint', workflowId: 'artifact-lint' }],
      selected: [selected], consents: [{ automationId: selected.automationId, triggerId: selected.triggerId, decision: 'pending' }],
      runs: [], results: [] } });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);

    // The check and its typed Skip are told on the page, not only in the transcript.
    expect(screen.findByTestId('approvals.automatic-checks:consent')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain(t('workflows.triggers.checks.consentOnlyYou'));
    expect(screen.getTextContent()).toContain(t('workflows.triggers.checks.consentOnlyYouForPerson'));
    expect(screen.findByTestId('approvals.automatic-checks:skipped:0')).not.toBeNull();
    // This Account may author the consent, so Allow stands beside Skip; approving the Action is not offered.
    expect(decisionButton(screen, 'approvals.approve')?.props.title).toBe(t('workflows.triggers.checks.allow'));
    expect(decisionButton(screen, 'approvals.reject')?.props.title).toBe(t('workflows.triggers.checks.skip'));

    // Skip answers the check through the one decision owner; it neither rejects nor dismisses the Action.
    await screen.pressByTestIdAsync('approvals.reject');
    await vi.waitFor(() => expect(JSON.parse(homes.artifacts(account.serverId).readPlainBody(currentArtifact.id) ?? 'null')).toMatchObject({
      automaticChecks: { consents: [{ automationId: 'automation-freeze', decision: 'skip' }],
        notices: expect.arrayContaining([expect.objectContaining({ code: 'action_automation_skipped', reason: 'consentSkipped' })]) },
    }));
    expect(JSON.parse(homes.artifacts(account.serverId).readPlainBody(currentArtifact.id) ?? 'null').decision?.kind).not.toBe('reject');
  });

  it.each([
    { name: 'the viewer asked', asker: 'person', requesterAccountId: 'account-1', usesCancel: true },
    { name: 'an Agent asked on the viewer Account', asker: 'agent', requesterAccountId: 'account-1', usesCancel: false },
    { name: 'another person asked', asker: 'person', requesterAccountId: 'other-account', usesCancel: false },
  ] as const)('p284 presents exactly one outlined negative answer when $name',
    async ({ asker, requesterAccountId, usesCancel }) => {
      await prepareApprovalFixture();
      const { createApprovalChecksSceneFixture } = await import('@/dev/testkit/fixtures/approvalAutomaticChecksFixtures');
      const { approval } = createApprovalChecksSceneFixture('aoverride', {
        serverId: approvalHomeFixture.serverIdentityId, accountId: requesterAccountId, nowMs: Date.now(), asker,
      });
      const request = ApprovalRequestV2Schema.parse({
        ...approval,
        executionOriginV1: { ...approval.executionOriginV1, serverId: account.serverId },
      });
      currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
      const { ApprovalReviewModal } = await import('./ApprovalReviewModal');
      const setChrome = vi.fn();
      const screen = await renderScreen(<ApprovalReviewModal artifactId={currentArtifact.id} serverId={account.serverId}
        onClose={() => {}} onDismissed={() => {}} setChrome={setChrome} />);
      await vi.waitFor(() => expect(screen.findByTestId('approvals.automatic-checks:override')).not.toBeNull());
      await vi.waitFor(async () => {
        const footer = await renderScreen(setChrome.mock.lastCall?.[0].footer);
        expect(footer.findByTestId(usesCancel ? 'approvals.cancel' : 'approvals.reject')).not.toBeNull();
      });
      const chrome = setChrome.mock.lastCall?.[0];
      const footer = await renderScreen(chrome.footer);
      expect(decisionButton(footer, 'approvals.approve')?.props.title).toBe(t('workflows.triggers.checks.approveAnyway'));
      expect(decisionButton(footer, usesCancel ? 'approvals.cancel' : 'approvals.reject')?.props).toMatchObject({
        title: t(usesCancel ? 'approvals.cancelRequest' : 'common.decline'), display: 'secondary',
      });
      expect(footer.findByTestId(usesCancel ? 'approvals.reject' : 'approvals.cancel')).toBeNull();
      expect(chrome.subtitle).toContain(t('inbox.work.rows.approvalNeeded'));
    });

  it('asks again on the page that approved when the check that ran next failed', async () => {
    const artifact = await createDaemonRoutedApprovalArtifact('session.stop');
    const request = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
    const run = { automationId: 'automation-freeze', triggerId: 'trigger-freeze', runId: 'run-freeze' };
    const failedCheck = ApprovalRequestV2Schema.parse({ ...request, updatedAtMs: 3, automaticChecks: {
      phase: 'override', humanApprovalRequired: true, humanDecision: { kind: 'approve', decidedAtMs: 2 },
      subjects: [], selectionStatus: 'ready', notices: [], consents: [], runs: [run],
      selected: [{ automationId: run.automationId, triggerId: run.triggerId, phase: 'before', actionIds: [request.actionId], mode: 'wait',
        onFailure: 'ask', triggerRevision: 1, workflowId: 'artifact-release-freeze', workflowRevision: 3, ownerAccountId: 'account-1' }],
      results: [{ ...run, outcome: 'failed', reason: 'command_failed' }],
    } });
    currentArtifact = artifact;
    daemonReply = { ok: true, result: { status: 'open' } };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />);
    await screen.pressByTestIdAsync('approvals.approve');
    await vi.waitFor(() => expect(homes.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1));
    await vi.waitFor(() => expect(screen.findByTestId('approvals.approve')).toBeNull());
    await act(async () => {
      commitRemoteArtifact({ ...artifact, header: buildApprovalRequestArtifactHeaderV1(failedCheck), body: JSON.stringify(failedCheck) });
      const refreshed = await sync.fetchArtifactWithBody(artifact.id);
      if (!refreshed) throw new Error('Expected the request with its failed check');
      storage.getState().updateArtifact(refreshed);
    });
    await vi.waitFor(() => expect(screen.findByTestId('approvals.automatic-checks:override')).not.toBeNull());
    expect(screen.findByTestId('approvals.approve')).not.toBeNull();
    await screen.pressByTestIdAsync('approvals.approve');
    await vi.waitFor(() => expect(homes.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(2));
    await vi.waitFor(() => expect(screen.findByTestId('approvals.approve')).toBeNull());
  });

  it('retains the failed check reason after Decline without offering an override on reopen', async () => {
    const artifact = await createDaemonRoutedApprovalArtifact();
    const selected = { phase: 'before', actionIds: ['session.title.set'], mode: 'wait', onFailure: 'ask',
      automationId: 'automation-freeze', triggerId: 'trigger-freeze', triggerRevision: 1,
      workflowId: 'artifact-release-freeze', workflowRevision: 3, ownerAccountId: 'account-mara' };
    const run = { automationId: selected.automationId, triggerId: selected.triggerId, runId: 'run-freeze' };
    const request = ApprovalRequestV2Schema.parse({ ...JSON.parse(artifact.body), automaticChecks: {
        phase: 'override', humanApprovalRequired: false, subjects: [], selectionStatus: 'ready', notices: [],
        selected: [selected], consents: [{ automationId: run.automationId, triggerId: run.triggerId, decision: 'allow' }],
        runs: [run], results: [{ ...run, outcome: 'failed', reason: 'content_unavailable' }],
      } });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />);

    const execution = { executedAtMs: 3, ok: false, errorCode: 'action_interception_rejected',
      error: 'action_interception_rejected', effectAttempted: false, details: { message: 'content_unavailable' } } as const;
    const settled = ApprovalRequestV2Schema.parse({ ...request, status: 'rejected', updatedAtMs: 3,
      decision: { kind: 'reject', decidedAtMs: 3 } });
    remoteArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    daemonReply = { ok: true, result: { status: 'rejected', execution } };
    const { Modal } = await import('@/modal');

    expect(screen.findByTestId('approvals.automatic-checks:reason')?.props.children).toBe(t('workflows.contentUnavailable'));
    expect(screen.findByTestId('approvals.cancel')).toBeNull();
    expect(screen.findByTestId('approvals.session-consent')).toBeNull();
    await screen.pressByTestIdAsync('approvals.reject');
    await vi.waitFor(() => expect(approvalStatus(screen)).toBe(t('approvals.status.rejected')));
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(approvalStatus(screen)).toBe(t('approvals.status.rejected'));
    expect(screen.findByTestId('approvals.automatic-checks:override')).toBeNull();
    expect(screen.findByTestId('approvals.automatic-checks:refused')).not.toBeNull();
    expect(screen.findByTestId('approvals.automatic-checks:reason')?.props.children).toBe(t('workflows.contentUnavailable'));
  });

  it.each(['decision refusal', 'unconfirmed execution receipt', 'stale refusal'] as const)(
    'alerts a shared-check Allow %s while the Artifact still shows pending consent', async failureKind => {
      const artifact = await createApiTargetActionApprovalArtifact();
      const pending = TargetActionApprovalRequestV1Schema.parse(JSON.parse(artifact.body));
      const invocation = projectTargetActionApprovalInvocationV1(pending);
      if (!invocation) throw new Error('Expected the contributed Action invocation');
      const selected = { phase: 'before', actionIds: [invocation.actionId], mode: 'wait',
        automationId: 'automation-freeze', triggerId: 'trigger-freeze', triggerRevision: 1,
        workflowId: 'artifact-release-freeze', workflowRevision: 3, ownerAccountId: 'account-mara' };
      const request = TargetActionApprovalRequestV1Schema.parse({ ...pending, automaticChecks: {
        phase: 'consent', humanApprovalRequired: false, subjects: [], selectionStatus: 'ready', notices: [],
        selected: [selected], consents: [{ automationId: selected.automationId, triggerId: selected.triggerId, decision: 'pending' }],
        runs: [], results: [],
      } });
      currentArtifact = { ...artifact, header: buildTargetActionApprovalArtifactHeaderV1(request), body: JSON.stringify(request) };
      const failure = { ok: false, effectAttempted: false, errorCode: 'content_unavailable', error: 'content_unavailable' } as const;
      daemonReply = {
        'decision refusal': { ...failure, errorCode: 'workflow_check_project_required', error: 'This check needs a Project to run.' },
        'unconfirmed execution receipt': { ok: true, result: { status: 'failed', execution: { ...failure, executedAtMs: 3 } } },
        'stale refusal': { ...failure, errorCode: 'approval_stale', error: 'approval_stale' },
      }[failureKind];
      const alert = await observeApprovalFailureAlerts();
      const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
      const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />);

      expect(decisionButton(screen, 'approvals.approve')?.props.title).toBe(t('workflows.triggers.checks.allow'));
      const readsBeforeAnswer = artifactReads(artifact.id).length;
      await screen.pressByTestIdAsync('approvals.approve');
      await waitForHomeGovernance(() => expect(homes.requestsFor('/v1/actions/approval.request.decide')).toEqual([
        expect.objectContaining({ input: expect.objectContaining({ input: expect.objectContaining({
          artifactId: artifact.id, decision: 'approve',
          triggerConsent: { automationId: selected.automationId, triggerId: selected.triggerId, decision: 'allow' },
        }) }) }),
      ]));
      await waitForHomeGovernance(() => {
        if (failureKind === 'stale refusal') expect(artifactReads(artifact.id).length).toBeGreaterThan(readsBeforeAnswer);
        expect(decisionButton(screen, 'approvals.approve')?.props.disabled).toBe(false);
      });
      const reason = {
        'decision refusal': t('workflows.triggers.checks.projectRequired'),
        'unconfirmed execution receipt': t('workflows.contentUnavailable'),
        'stale refusal': t('approvals.staleFailure'),
      }[failureKind];
      expect(alert).toHaveBeenCalledTimes(1);
      expect(alert.mock.calls[0]?.slice(0, 2)).toEqual([t('common.error'), reason]);
      expect(JSON.parse(homes.artifacts(account.serverId).readPlainBody(artifact.id) ?? 'null')).toMatchObject({
        status: 'open', automaticChecks: { consents: [{ decision: 'pending' }] },
      });
    });

  it('shows a failed action inline after the person skips its shared check', async () => {
    const alert = await observeApprovalFailureAlerts();
    const artifact = await createDaemonRoutedApprovalArtifact();
    const selected = { phase: 'before', actionIds: ['session.title.set'], mode: 'wait', onFailure: 'ask',
      automationId: 'automation-freeze', triggerId: 'trigger-freeze', triggerRevision: 1,
      workflowId: 'artifact-release-freeze', workflowRevision: 3, ownerAccountId: 'account-mara' };
    const consent = { automationId: selected.automationId, triggerId: selected.triggerId, decision: 'pending' } as const;
    const request = ApprovalRequestV2Schema.parse({ ...JSON.parse(artifact.body), automaticChecks: {
      phase: 'consent', humanApprovalRequired: false, subjects: [], selectionStatus: 'ready', notices: [],
      selected: [selected], consents: [consent], runs: [], results: [],
    } });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />);

    const execution = { executedAtMs: 3, ok: false, errorCode: 'action_failed', error: 'action_failed',
      effectAttempted: true } as const;
    const settled = ApprovalRequestV2Schema.parse({ ...request, status: 'failed', updatedAtMs: 3, execution,
      automaticChecks: { ...request.automaticChecks, phase: 'passed', consents: [{ ...consent, decision: 'skip' }] },
    });
    remoteArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    daemonReply = { ok: true, result: { status: 'failed', execution } };

    await screen.pressByTestIdAsync('approvals.reject');
    await vi.waitFor(() => expect(approvalStatus(screen)).toBe(t('approvals.status.failed')));
    expect(alert).not.toHaveBeenCalled();
    expect(screen.findByTestId('approvals.automatic-checks:consent')).toBeNull();
    expect(screen.findByTestId('approvals.automatic-checks:skipped:0')).not.toBeNull();
  });

  it.each(['executed', 'failed'] as const)('keeps an approved request open beside the Inbox list with its result (%s)', async status => {
    const alert = await observeApprovalFailureAlerts();
    const artifact = await createCurrentApprovalArtifact('server-approval', { placedOnMachine: true });
    currentArtifact = artifact;
    approvalHomeFixture = { kind: 'resolved', serverIdentityId: 'srv_approval_home_a',
      profile: { id: 'server-approval', serverIdentityId: 'srv_approval_home_a', name: '' } };
    const request = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
    const executedAtMs = request.updatedAtMs + 1;
    const execution = status === 'executed' ? { executedAtMs, ok: true, result: { ok: true } }
      : { executedAtMs, ok: false, errorCode: 'machine_manage_required', error: 'machine_manage_required', effectAttempted: false };
    const settled = ApprovalRequestV2Schema.parse({ ...request, status, updatedAtMs: executedAtMs,
      ...approvedFixtureLifecycle(artifact.body, executedAtMs), execution });
    const { InboxItemDetail } = await import('@/components/inbox/detail/InboxItemDetail');
    const { registerPendingNavigationRuntime } = await import('@/activity/source/pendingNavigationRuntime');
    const next = vi.fn(async () => ({ status: 'none' as const }));
    onTestFinished(registerPendingNavigationRuntime(next));
    const screen = await renderScreen(<InboxItemDetail needsYou onClose={() => {}}
      focus={{ kind: 'approval', id: artifact.id, serverId: '' }} />);
    remoteArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    daemonReply = { ok: true, result: { status, execution } };

    await waitForHomeGovernance(() => expect(screen.findByTestId('approvals.approve')).not.toBeNull());
    await screen.pressByTestIdAsync('approvals.approve');
    await vi.waitFor(() => expect(approvalStatus(screen)).toBe(t(status === 'executed' ? 'approvals.status.executed' : 'approvals.status.notRun')));
    expect(next).not.toHaveBeenCalled();
    if (status === 'failed') expect(readRenderedText(screen)).toContain(t('toolView.actionOutcome.cause.machineManageRequired'));
    expect(alert).not.toHaveBeenCalled();
  });

  it.each([true, false])('reconciles a failed shared-check Skip reply with the exact approval (committed: %s)', async committed => {
    const artifact = await createDaemonRoutedApprovalArtifact();
    const selected = { phase: 'before', actionIds: ['session.title.set'], mode: 'wait', onFailure: 'ask',
      automationId: 'automation-freeze', triggerId: 'trigger-freeze', triggerRevision: 1,
      workflowId: 'artifact-release-freeze', workflowRevision: 3, ownerAccountId: 'account-mara' };
    const { automationId, triggerId } = selected;
    const request = ApprovalRequestV2Schema.parse({ ...JSON.parse(artifact.body), automaticChecks: {
      phase: 'consent', humanApprovalRequired: true, selectionStatus: 'ready', subjects: [], notices: [],
      selected: [selected], consents: [{ automationId, triggerId, decision: 'pending' }], runs: [], results: [],
    } });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { Modal } = await import('@/modal');
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />);
    const path = `/v1/artifacts/${artifact.id}`;
    let pushed = false;
    homes.answer(account.serverId, `POST ${path}`, { select: async (_input, incoming) => {
      if (committed) {
        const response = await homes.artifacts(account.serverId).handle(path, incoming.init);
        expect(await response?.json()).toMatchObject({ success: true });
        homes.answer(account.serverId, `GET ${path}`, { select: async (_input, incoming) => {
          if (!pushed) {
            pushed = true;
            publishHomeAccountChange(account.serverId, [artifact.id], { changeKinds: ['artifact'] });
          }
          const settled = await homes.artifacts(account.serverId).handle(path, incoming.init);
          if (!settled) throw new Error('Expected the approval receipt');
          return { status: settled.status, body: await settled.json() };
        } });
      }
      return { status: 400, body: { error: 'action_failed' } };
    } });

    expect(decisionButton(screen, 'approvals.reject')?.props.title).toBe(t('workflows.triggers.checks.skip'));
    await screen.pressByTestIdAsync('approvals.reject');
    const readRecorded = () => JSON.parse(homes.artifacts(account.serverId).readPlainBody(artifact.id) ?? 'null');
    await vi.waitFor(() => expect(readRecorded()).toMatchObject({ status: 'open', automaticChecks: {
      consents: [{ automationId, triggerId, decision: committed ? 'skip' : 'pending' }], runs: [],
    } }));
    expect(readRecorded().decision).toBeUndefined();
    if (committed) {
      await vi.waitFor(() => {
        expect(pushed).toBe(true);
        expect(screen.findByTestId('approvals.automatic-checks:skipped:0')).not.toBeNull();
        expect(decisionButton(screen, 'approvals.approve')?.props.disabled).toBe(false);
      });
      expect(Modal.alert).not.toHaveBeenCalled();
      expect(decisionButton(screen, 'approvals.reject')?.props.title).not.toBe(t('workflows.triggers.checks.skip'));
    } else {
      await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledTimes(1));
      expect(decisionButton(screen, 'approvals.reject')?.props.title).toBe(t('workflows.triggers.checks.skip'));
    }
  });

  it('cancels the running check while the original approval is still awaiting settlement', async () => {
    const artifact = await createApiTargetActionApprovalArtifact();
    const request = TargetActionApprovalRequestV1Schema.parse(JSON.parse(artifact.body));
    const invocation = projectTargetActionApprovalInvocationV1(request);
    if (!invocation) throw new Error('Expected the contributed Action invocation');
    const selected = { phase: 'before', actionIds: [invocation.actionId], mode: 'wait', onFailure: 'ask',
      automationId: 'automation-freeze', triggerId: 'trigger-freeze', triggerRevision: 1,
      workflowId: 'artifact-release-freeze', workflowRevision: 3, ownerAccountId: 'account-mara' } as const;
    const { automationId, triggerId } = selected;
    const pending = TargetActionApprovalRequestV1Schema.parse({ ...request, automaticChecks: {
      phase: 'consent', humanApprovalRequired: true, selectionStatus: 'ready', subjects: [], notices: [],
      selected: [selected], consents: [{ automationId, triggerId, decision: 'allow' }], runs: [], results: [],
    } });
    const checking = TargetActionApprovalRequestV1Schema.parse({ ...pending, updatedAtMs: pending.updatedAtMs + 1,
      automaticChecks: { ...pending.automaticChecks, phase: 'checking',
        humanDecision: { kind: 'approve', decidedAtMs: pending.updatedAtMs + 1 },
        runs: [{ automationId, triggerId, runId: 'run-freeze' }] } });
    const canceled = TargetActionApprovalRequestV1Schema.parse({ ...checking, status: 'canceled',
      updatedAtMs: checking.updatedAtMs + 1 });
    const withRequest = (next: typeof request) => ({ ...artifact,
      header: buildTargetActionApprovalArtifactHeaderV1(next), body: JSON.stringify(next) });
    currentArtifact = withRequest(pending);
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const { Modal } = await import('@/modal');
    const { ApprovalRequestDecideInputSchema } = await import('@happier-dev/protocol/actions/specs/approvals');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />);
    const approveReply = createDeferred<void>();
    const cancelReply = createDeferred<void>();
    const decisions: string[] = [];
    const path = '/v1/actions/approval.request.decide';
    homes.answer(account.serverId, path, { select: async body => {
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
      const { artifactId, decision } = ApprovalRequestDecideInputSchema.parse(envelope.input);
      if (artifactId !== artifact.id) throw new Error('Decision reached the wrong approval');
      decisions.push(decision);
      if (decision === 'approve') {
        commitRemoteArtifact(withRequest(checking));
        publishHomeAccountChange(account.serverId, [artifact.id], { changeKinds: ['artifact'] });
        await approveReply.promise;
      } else {
        await cancelReply.promise;
        commitRemoteArtifact(withRequest(canceled));
        publishHomeAccountChange(account.serverId, [artifact.id], { changeKinds: ['artifact'] });
      }
      return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide',
        requestId: envelope.requestId, execution: decision === 'cancel' ? { ok: true, result: { status: 'canceled' } }
          : { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled', effectAttempted: false } }) };
    } });

    let approve: Promise<void> | undefined;
    try {
      await act(async () => { approve = screen.pressByTestIdAsync('approvals.approve'); });
      await vi.waitFor(() => expect(screen.findByTestId('approvals.automatic-checks:checking')).not.toBeNull());
      expect(decisionButton(screen, 'approvals.cancel')?.props.disabled).toBe(false);
      await screen.pressByTestIdAsync('approvals.cancel');
      await vi.waitFor(() => expect(decisions).toEqual(['approve', 'cancel']));
      expect(decisionButton(screen, 'approvals.cancel')?.props.disabled).toBe(true);
      cancelReply.resolve();
      await vi.waitFor(() => expect(approvalStatus(screen)).toBe(t('approvals.status.canceled')));
    } finally {
      cancelReply.resolve();
      approveReply.resolve();
      await act(async () => { await approve; });
    }
    expect(decisions).toEqual(['approve', 'cancel']);
    expect(screen.findByTestId('approvals.cancel')).toBeNull();
    expect(Modal.alert).not.toHaveBeenCalled();
  });

  it('uses the executed receipt when the deciding Home loses its reply', async () => {
    const artifact = await createApiTargetActionApprovalArtifact();
    const request = TargetActionApprovalRequestV1Schema.parse(JSON.parse(artifact.body));
    const execution = { executedAtMs: 3, ok: true, result: {} } as const;
    const settled = TargetActionApprovalRequestV1Schema.parse({ ...request, status: 'executed',
      updatedAtMs: 3, decision: { kind: 'approve', decidedAtMs: 2 }, execution });
    currentArtifact = artifact;
    remoteArtifact = { ...artifact, header: buildTargetActionApprovalArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    daemonReply = { ok: false, errorCode: 'database_transaction_timeout', error: 'The reply was lost after commit' };
    const { Modal } = await import('@/modal');
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />);
    await screen.pressByTestIdAsync('approvals.approve');

    await vi.waitFor(() => expect(approvalStatus(screen)).toBe(t('approvals.status.executed')));
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(screen.findByTestId('approvals.home-unavailable')).toBeNull();
    expect(homes.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1);
  });

  it.each([
    ['read_only', 'agentInput.permissionMode.readOnly', 'agentInput.permissionMode.readOnlyDescription'],
    ['auto', 'agentInput.permissionMode.safeYolo', 'agentInput.permissionMode.safeYoloDescription'],
  ] as const)('says the limit of the %s permission an agent asked a Run for', async (permissionMode, label, note) => {
    await prepareApprovalFixture();
    const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
    const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
    let stored: ApprovalRequestV2 | null = null;
    // The real executor parses the Agent's call and builds the request; only storage is a boundary.
    const executor = createActionExecutor({
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'artifact-1' }; },
      // What the calling Machine reads about its own Session before any start it asks for.
      resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-target', directory: '/repo', configuration: { permissionMode: 'yolo',
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } },
        ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'yolo' }),
    });
    expect(await executor.execute('subagents.delegate.start', { backendTargetKeys: ['agent:claude'], instructions: 'Summarise', permissionMode }, {
      serverId: account.serverId, runtimeAccountId: 'account-1', surface: 'agent', authority: 'account_automation',
      actionRequestId: 'run-start-permission', defaultSessionId: 'session-1', defaultSessionMachineId: 'machine-target', callerPermissionMode: 'yolo',
      actionCaller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'subagents.delegate.start': { approvalRequiredSurfaces: ['agent'] } } }),
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const request = ApprovalRequestV2Schema.parse(stored);
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    const text = screen.getTextContent();
    expect(text).toContain(t(label));
    expect(text).toContain(t(note));
    await screen.unmount();
  });

  it.each([
    ['held', t('session.askRecord.waitsForResume'), t('errors.sessionHeldByPerson')],
    ['rejected', t('session.askRecord.notSent'), undefined],
    ['outcomeUnknown', t('approvals.answerUnsure'), t('approvals.answerUnsureHint')],
    ['accepted', undefined, undefined],
  ] as const)('reads persisted %s delivery on a fresh review without a button response', async (status, detail, subtitle) => {
    const request = await produceSettledAgentApproval(status);
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    expect(approvalStatus(screen)).toBe(t('approvals.status.executed'));
    const row = approvalItem(screen, 'approvals.result-delivery');
    if (detail === undefined) expect(row).toBeUndefined();
    else {
      expect(row?.props.detail).toBe(detail);
      if (subtitle) expect(row?.props.subtitle).toBe(subtitle);
    }
    // Only an answer not known to have arrived can be sent again.
    expect(screen.findByTestId('approvals.result-send-again') !== null).toBe(status === 'rejected' || status === 'outcomeUnknown');
    await screen.unmount();
  });

  it.each(['plain', 'encrypted'] as const)('clears a held receipt only after the %s answer reaches the Agent', async mode => {
    const request = await produceSettledAgentApproval('held');
    const artifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    currentArtifact = artifact;
    if (request.delivery?.status !== 'held') throw new Error('Expected the held receipt');
    const { localId } = request.delivery;
    const { buildSessionMessageByLocalIdPath } = await import('@/sync/api/session/readSessionMessageByLocalId');
    const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const { ApprovalPromptCard } = await import('@/components/tools/shell/approvals/ApprovalPromptCard');
    const { createTestSessionTranscriptSource, wrapWithSessionTranscriptSource } = await import('@/dev/testkit');
    const content = mode === 'encrypted' ? { t: 'encrypted', c: 'opaque' }
      : { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Approved' } } };
    const acceptedContent = mode === 'encrypted' ? { t: 'encrypted', c: 'opaque' }
      : { t: 'plain', v: { v: 1, acceptedAtMs: 3, delivery: { kind: 'newTurn', turnId: 'answer-turn' } } };
    const row = { id: 'answer-message', seq: 33, localId, messageRole: 'user', content, createdAt: 2, updatedAt: 3 };
    let answer: unknown = { ...row, turnStartWitnessId: 'earlier-turn' };
    let reads = 0;
    const publish = () => act(async () => {
      publishHomeAccountChangeWake(account.serverId,
        { t: 'account-change', changeKinds: ['session'], entityIds: ['session-1'] }, 'socket');
    });
    const path = buildSessionMessageByLocalIdPath('session-1', localId);
    homes.answer(account.serverId, path, {
      select: () => {
        reads++;
        return { body: { message: answer } };
      },
    });

    const transcript = createTestSessionTranscriptSource({ sessionId: 'session-1', serverId: account.serverId });
    const renderReceiptViews = () => renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />, page => <>
      {page}
      {wrapWithSessionTranscriptSource(<ApprovalPromptCard artifact={{ ...artifact, sourceServerId: account.serverId }}
        approval={request} sessionId="session-1" />, transcript)}
    </>);
    const screen = await renderReceiptViews();
    try {
      await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
      expect(approvalItem(screen, 'approvals.result-delivery')?.props.detail).toBe(t('session.askRecord.waitsForResume'));
      expect(screen.findByTestId('approval-prompt-delivery')?.props.accessibilityLabel).toBe(t('session.askRecord.waitsForResume'));
      const readBeforeRefusal = reads;
      answer = { ...row, notDelivered: { reason: 'resume_failed' }, turnStartWitnessId: 'earlier-turn' };
      await publish();
      await vi.waitFor(() => expect(reads).toBeGreaterThan(readBeforeRefusal));
      expect(approvalItem(screen, 'approvals.result-delivery')?.props.detail).toBe(t('session.askRecord.waitsForResume'));
      expect(screen.findByTestId('approval-prompt-delivery')?.props.accessibilityLabel).toBe(t('session.askRecord.waitsForResume'));
      answer = { ...row, deliveryResolution: { v: 1, kind: 'provider_accepted', content: acceptedContent } };
      await publish();
      await vi.waitFor(() => {
        expect(approvalItem(screen, 'approvals.result-delivery')).toBeUndefined();
        expect(screen.findByTestId('approval-prompt-delivery')).toBeNull();
      });
      expect(artifactWrites()).toHaveLength(0);
      expect(clientExecutionEffects()).toHaveLength(0);
    } finally { await screen.unmount(); }

    // Reopening gets the same held Artifact and discovers the committed answer at its exact ID.
    const reloaded = await renderReceiptViews();
    try {
      await vi.waitFor(() => {
        expect(approvalStatus(reloaded)).toBe(t('approvals.status.executed'));
        expect(approvalItem(reloaded, 'approvals.result-delivery')).toBeUndefined();
        expect(reloaded.findByTestId('approval-prompt-delivery')).toBeNull();
      });
    } finally { await reloaded.unmount(); }
  });

  it.each(['rejected', 'outcomeUnknown'] as const)('sends a finished request\'s answer again after %s and then says Sent, without a new run', async status => {
    const settled = await produceSettledAgentApproval(status);
    const artifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    currentArtifact = artifact;
    resultReplayReply = { ok: true, result: { ok: true, status: 'executed', execution: settled.execution,
      delivery: { status: 'accepted', localId: `approval-result:${artifact.id}` } } };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />);
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    await screen.pressByTestIdAsync('approvals.result-send-again');
    await vi.waitFor(() => expect(rpcRequests.filter(request => request.method.endsWith(`:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`)))
      .toEqual([expect.objectContaining({ method: `machine-exact:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`,
        params: expect.objectContaining({ artifactId: artifact.id }) })]));
    expect(daemonDecisions()).toEqual([]);
    await vi.waitFor(() => expect(approvalItem(screen, 'approvals.result-delivery')?.props.detail).toBe(t('session.askRecord.sent')));
    expect(screen.findByTestId('approvals.result-send-again')).toBeNull();
    expect(approvalStatus(screen)).toBe(t('approvals.status.executed'));
    await screen.unmount();
  });

  it.each(['executed', 'rejected'] as const)('offers Send again for a request that ended as %s when nothing says its answer was sent', async status => {
    const { delivery: _delivery, execution, ...request } = await produceSettledAgentApproval('accepted');
    const settled = ApprovalRequestV2Schema.parse({ ...request, status,
      ...(status === 'executed' ? { execution } : { decision: { kind: 'reject', decidedAtMs: 2 } }) });
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    resultReplayReply = { ok: true, result: { ok: true, status, ...(status === 'executed' ? { execution } : {}),
      delivery: { status: 'accepted', localId: 'approval-result:artifact-1' } } };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    expect(approvalItem(screen, 'approvals.result-delivery')?.props).toMatchObject({
      detail: t('approvals.answerUnsure'), subtitle: t('approvals.answerUnsureHint') });
    await screen.pressByTestIdAsync('approvals.result-send-again');
    await vi.waitFor(() => expect(approvalItem(screen, 'approvals.result-delivery')?.props.detail).toBe(t('session.askRecord.sent')));
    expect(rpcRequests.filter(entry => entry.method.endsWith(`:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`))).toHaveLength(1);
    expect(daemonDecisions()).toEqual([]);
    await screen.unmount();
  });

  it('sends a saved Decline to the asking Session when its person reopens the request', async () => {
    const { delivery: _delivery, execution: _execution, ...request } = await produceSettledAgentApproval('accepted');
    const declined = ApprovalRequestV2Schema.parse({ ...request, status: 'rejected', decision: { kind: 'reject', decidedAtMs: 2 } });
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(declined), body: JSON.stringify(declined) };
    resultReplayReply = { ok: true, result: { ok: true, status: 'rejected',
      delivery: { status: 'accepted', localId: 'approval-result:artifact-1' } } };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    try {
      await vi.waitFor(() => expect(approvalItem(screen, 'approvals.result-delivery')?.props.detail)
        .toBe(t('session.askRecord.sent')));
      expect(rpcRequests.filter(entry => entry.method.endsWith(`:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`))).toHaveLength(1);
      expect(daemonDecisions()).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it.each(['rejected', 'outcomeUnknown'] as const)('sends nothing on opening a Decline whose delivery is recorded as %s', async status => {
    const { execution: _execution, ...request } = await produceSettledAgentApproval(status);
    const declined = ApprovalRequestV2Schema.parse({ ...request, status: 'rejected', decision: { kind: 'reject', decidedAtMs: 2 } });
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(declined), body: JSON.stringify(declined) };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('approvals.result-send-again')).not.toBeNull());
      // Opening must have had the time an unasked send would need to reach the computer.
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
      expect(rpcRequests.filter(entry => entry.method.endsWith(`:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`))).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('offers Retry for a built-in request that was approved and never started, and none while its App runs it', async () => {
    const { delivery: _delivery, execution: _execution, ...request } = await produceSettledAgentApproval('accepted');
    const show = async (fields: Record<string, unknown>) => {
      const approval = ApprovalRequestV2Schema.parse({ ...request, ...fields });
      currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(approval), body: JSON.stringify(approval) };
      const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
      return await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    };
    const waiting = await show({ status: 'approved', actionId: 'session.stop', actionArgs: { sessionId: 'session-1' },
      executionOriginV1: { ...request.executionOriginV1, actionId: 'session.stop' } });
    expect(waiting.getTextContent()).toContain(t('approvals.approvedNotStarted'));
    await waiting.pressByTestIdAsync('approvals.retry');
    await vi.waitFor(() => expect(homes.requestsFor('/v1/actions/approval.request.decide').map(({ input }) => input)).toEqual([
      expect.objectContaining({ input: expect.objectContaining({ artifactId: 'artifact-1', decision: 'approve' }) })]));
    await waiting.unmount();

    const running = await show({ status: 'executing', actionId: 'account.name.set', actionArgs: { name: 'Captain' },
      executionOriginV1: { ...request.executionOriginV1, actionId: 'account.name.set', target: undefined } });
    expect(running.getTextContent()).toContain(t('approvals.runsInApprovingApp'));
    expect(running.findByTestId('approvals.retry')).toBeNull();
    await running.unmount();
  });

  it('withdraws a second opinion that may have got partway without saying nothing ran', async () => {
    const { executionOriginV1 } = await produceSettledAgentApproval('accepted');
    const opinion = createApprovedSecondOpinionFixture();
    const saved = ApprovalRequestV2Schema.parse({ ...opinion, executionOriginV1: { ...opinion.executionOriginV1,
      accountId: executionOriginV1.accountId, serverId: executionOriginV1.serverId, serverIdentityId: executionOriginV1.serverIdentityId } });
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(saved), body: JSON.stringify(saved) };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    try {
      expect(screen.getTextContent()).not.toContain(t('approvals.approvedNotStarted'));
      expect(screen.getTextContent()).toContain(t('errors.scmOutcomeUnknown'));
      await screen.pressByTestIdAsync('approvals.reject');
      const readSaved = () => JSON.parse(homes.artifacts(account.serverId).readPlainBody('artifact-1') ?? 'null');
      await vi.waitFor(() => expect(readSaved()).toMatchObject({ status: 'failed', execution: { errorCode: 'approval_canceled' } }));
      expect(readSaved().execution).not.toHaveProperty('effectAttempted');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('voiceSurface.actionCanceled')));
      expect(screen.getTextContent()).not.toContain(t('approvals.status.notRun'));
    } finally {
      await screen.unmount();
    }
  });

  it.each(['approve', 'cancel'] as const)('leaves an approved App request open for the person to %s', async decision => {
    const { delivery: _delivery, execution: _execution, ...request } = await produceSettledAgentApproval('accepted');
    const saved = ApprovalRequestV2Schema.parse({ ...request, status: 'approved', actionId: 'account.name.set',
      actionArgs: { name: 'Captain' }, executionOriginV1: { ...request.executionOriginV1, actionId: 'account.name.set',
        target: undefined, externalActionExecutionAuthorization: undefined } });
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(saved), body: JSON.stringify(saved) };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    try {
      expect(screen.getTextContent()).toContain(t('approvals.approvedNotStarted'));
      expect(screen.findByTestId('approvals.approve')).not.toBeNull();
      expect(screen.findByTestId('approvals.reject')).not.toBeNull();
      const { readInboxArtifactEntry } = await import('@/sync/domains/artifacts/inboxArtifacts');
      const artifact = storage.getState().artifacts['artifact-1'];
      if (!artifact?.isDecrypted) throw new Error('Expected the opened approval');
      expect(readInboxArtifactEntry(artifact)?.openApproval?.artifact.id).toBe('artifact-1');
      expect(readInboxArtifactEntry({ ...artifact, body: undefined })?.indexedOpenApproval).toBe(true);
      const readSaved = () => JSON.parse(homes.artifacts(account.serverId).readPlainBody('artifact-1') ?? 'null');
      if (decision === 'approve') {
        const profile = createDeferred<void>();
        homes.answer(account.serverId, 'POST /v1/account/profile', {
          body: { name: 'Captain', firstName: 'Captain', lastName: null, timestamp: 10 },
          respondAfter: profile.promise,
        });
        let pressed: Promise<void> | undefined;
        try {
          await act(async () => { pressed = screen.pressByTestIdAsync('approvals.approve'); });
          await vi.waitFor(() => expect(readSaved()).toMatchObject({ status: 'executing' }));
          await act(async () => {
            const refreshed = await sync.fetchArtifactWithBody('artifact-1');
            if (!refreshed) throw new Error('Expected the claimed request');
            storage.getState().updateArtifact(refreshed);
          });
          await vi.waitFor(() => expect(approvalStatus(screen)).toBe(t('approvals.status.executing')));
          expect(screen.findByTestId('approvals.approve')).toBeNull();
        } finally {
          profile.resolve();
          await pressed;
        }
      } else {
        await screen.pressByTestIdAsync('approvals.reject');
      }
      await vi.waitFor(() => expect(readSaved()).toMatchObject(decision === 'approve'
        ? { status: 'executed', execution: { ok: true } }
        : { status: 'failed', decision: { kind: 'approve' }, execution: { ok: false, errorCode: 'approval_canceled' } }));
      expect(homes.requestsFor('/v1/account/profile').filter(request => request.input !== undefined)).toHaveLength(decision === 'approve' ? 1 : 0);
    } finally {
      await screen.unmount();
    }
  });

  it('lets the person decline when the placed computer was deleted', async () => {
    currentArtifact = await createDaemonRoutedApprovalArtifact('session.stop');
    await prepareApprovalFixture();
    await account.publishMachines(account.serverId, [{ ...exactApprovalMachine(), revokedAt: 2 }]);
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(screen.findByTestId('approvals.reject')).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('approvals.executorComputerDeleted'));
    await screen.unmount();
  });

  it('updates an open approval when the placed cloud computer is confirmed absent', async () => {
    currentArtifact = await createDaemonRoutedApprovalArtifact('session.stop');
    await prepareApprovalFixture();
    const enrolled = exactApprovalMachine();
    await account.publishMachines(account.serverId, [{ ...enrolled, active: false, revokedAt: null }]);
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
    try {
      expect(screen.findByTestId('approvals.approve')).not.toBeNull();

      // The cloud provider confirmed Delete. The enrolled row remains for Session history.
      const resource = ManagedMachineFullV1Schema.parse({
        id: 'managed-guest', homeId: approvalHomeFixture.serverIdentityId, custodianAccountId: 'account-1',
        launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Cloud guest', choices: {} },
        enrolledMachineId: enrolled.id, allocation: 'confirmed-absent', creationState: 'active',
        desired: 'delete', desiredWhen: 'now', intentRevision: 2,
        observation: { observedAt: 2, availability: 'absent' },
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
      });
      const { ready, state, wakeState } = resolveManagedMachineRuntimeV1(resource, enrolled.id, true);
      await act(async () => {
        await account.publishMachines(account.serverId, [{ ...enrolled, active: false, revokedAt: null,
          managedInputRuntime: { nativeReady: ready, state, wakeState } }]);
      });

      expect(screen.findByTestId('approvals.approve')).toBeNull();
      expect(screen.findByTestId('approvals.reject')).not.toBeNull();
      expect(screen.getTextContent()).toContain(t('approvals.executorComputerDeleted'));
    } finally { await screen.unmount(); }
  });

  it('does not offer to resend a historical Publish approval result', async () => {
    const settled = await produceSettledAgentApproval('rejected');
    const request = HistoricalPublishApprovalRequestV2Schema.parse({
      ...settled,
      actionId: RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1,
      executionOriginV1: { ...settled.executionOriginV1, actionId: RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1 },
    });
    const { useApprovalResultResend } = await import('./useApprovalResultResend');
    const hook = await renderHook(() => useApprovalResultResend({
      artifactId: 'artifact-1',
      serverId: account.serverId,
      request,
      delivery: request.delivery,
      allowed: true,
      decide: vi.fn(),
    }));
    try {
      expect(hook.getCurrent().delivery?.status).toBe('rejected');
      expect(hook.getCurrent().sendAgain).toBeNull();
    } finally {
      await hook.unmount();
    }
  });

  it.each([
    ['removed', { revokedAt: 2 }, 'machine.removedMachine'],
    ['replaced', { replacedByMachineId: 'machine-next', replacedAt: 2 }, 'machine.replacedMachine'],
  ] as const)('explains a %s asking computer instead of offering to send the answer again', async (_state, change, reason) => {
    const settled = await produceSettledAgentApproval('rejected');
    await account.publishMachines(account.serverId, [{ ...exactApprovalMachine(), ...change }]);
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    const row = approvalItem(screen, 'approvals.result-delivery');
    expect(row?.props.detail).toBe(t('session.askRecord.notSent'));
    expect(row?.props.subtitle).toBe(t(reason));
    expect(screen.findByTestId('approvals.result-send-again')).toBeNull();
    await screen.unmount();
  });

  it.each([
    ['own request after removal', 'account-1', { revokedAt: 2 }, null],
    ['colleague request after removal', 'account-colleague', { revokedAt: 2 }, 'machine.removedMachine'],
    ['colleague request after replacement', 'account-colleague', { replacedByMachineId: 'machine-next', replacedAt: 2 }, 'machine.replacedMachine'],
  ] as const)('shows the signed approval result for %s', async (_case, requesterAccountId, change, reason) => {
    const settled = await produceSettledAgentApproval('rejected');
    const { buildSettledSignedSessionApprovalOrigin } = await import('@/dev/testkit/fixtures/signedSessionApprovalOrigin');
    const signed = ApprovalRequestV2Schema.parse({ ...settled, executionOriginV1: buildSettledSignedSessionApprovalOrigin({
      serverId: account.serverId, serverIdentityId: approvalHomeFixture.serverIdentityId, accountId: 'account-1',
      requesterAccountId, sessionId: 'session-1', machineId: 'machine-exact', installationId: 'installation-1',
      reason: 'Record the reviewed title',
      ask: { actionId: 'session.title.set', input: { title: 'Review the API' } },
    }) });
    await account.publishMachines(account.serverId, [{ ...exactApprovalMachine(), ...change }]);
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(signed), body: JSON.stringify(signed) };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    try {
      const row = approvalItem(screen, 'approvals.result-delivery');
      expect(row?.props.detail).toBe(t('session.askRecord.notSent'));
      if (reason) {
        expect(row?.props.subtitle).toBe(t(reason));
        expect(screen.findByTestId('approvals.result-send-again')).toBeNull();
      } else {
        expect(screen.findByTestId('approvals.result-send-again')).not.toBeNull();
      }
    } finally {
      await screen.unmount();
    }
  });

  it.each([
    ['rejected', 'session.message.target_lookup', 'session_input_target_unavailable', t('approvals.deliveryAskingSessionUnavailable')],
    ['rejected', 'approval.result.delivery', 'requester_account_material_unavailable', t('approvals.deliveryRequesterAccountUnavailable')],
    ['accepted', null, null, null],
  ] as const)('retains the original %s result delivery (%s) beside successful execution', async (deliveryStatus, phase, errorCode, subtitle) => {
    const artifact = await createDaemonRoutedApprovalArtifact('session.stop');
    const request = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
    const execution = { executedAtMs: 3, ok: true, result: {} } as const;
    const settled = ApprovalRequestV2Schema.parse({ ...request, automaticChecks: undefined, status: 'executed', updatedAtMs: 3,
      decision: { kind: 'approve', decidedAtMs: 2 }, execution,
      delivery: { status: 'accepted', localId: 'approval-result:later-delivery' } });
    const delivery = deliveryStatus === 'rejected'
      ? { status: 'rejected', code: 'session_input_target_unavailable', effectAttempted: false, failureCause: {
        phase, errorClass: 'Error', errorCode, httpStatus: null,
      } }
      : { status: 'accepted', localId: 'approval-result:original' };
    currentArtifact = artifact;
    remoteArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    daemonReply = { ok: true, result: { status: 'executed', execution, delivery } };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />);
    await screen.pressByTestIdAsync('approvals.approve');
    await vi.waitFor(() => expect(approvalStatus(screen)).toBe(t('approvals.status.executed')));
    if (deliveryStatus === 'rejected') {
      expect(approvalItem(screen, 'approvals.result-delivery')?.props.detail).toBe(t('session.askRecord.notSent'));
      expect(approvalItem(screen, 'approvals.result-delivery')?.props.subtitle).toBe(subtitle);
      await screen.pressByTestIdAsync('approvals.technical-details.header');
      expect(screen.getTextContent()).toContain(phase);
      expect(screen.getTextContent()).toContain(errorCode);
      expect(screen.getTextContent()).toContain(t('approvals.failureTechnicalLabels.effectAttempted'));
      expect(screen.getTextContent()).toContain('false');
      // Delivery retries leave the executed Artifact unchanged. A fresh read of that
      // success must not replace the original result-delivery receipt on this view.
      await act(async () => {
        commitRemoteArtifact(remoteArtifact);
        const refreshed = await sync.fetchArtifactWithBody(artifact.id);
        if (!refreshed) throw new Error('Expected the original Artifact projection');
        storage.getState().updateArtifact(refreshed);
      });
      expect(approvalItem(screen, 'approvals.result-delivery')?.props.detail).toBe(t('session.askRecord.notSent'));
      expect(screen.getTextContent()).toContain(phase);
    } else expect(approvalItem(screen, 'approvals.result-delivery')).toBeUndefined();
    await screen.unmount();
  });

  it.each([
    ['held for a person-stopped Session', { status: 'held', localId: 'approval-result:original', code: 'session_input_target_unavailable',
      failureCause: { phase: 'session.input.admission', errorClass: 'Error', errorCode: 'held_by_person', httpStatus: null } },
    t('session.askRecord.waitsForResume'), t('errors.sessionHeldByPerson')],
    ['held for a manager-stopped Session', { status: 'held', localId: 'approval-result:original', code: 'session_input_target_unavailable',
      failureCause: { phase: 'session.input.admission', errorClass: 'Error', errorCode: 'held_by_manager', httpStatus: null } },
    t('session.askRecord.waitsForResume'), t('errors.sessionHeldByManager')],
    ['of unknown outcome', { status: 'outcomeUnknown', localId: 'approval-result:original', code: 'session_input_outcome_unknown' },
      t('approvals.answerUnsure'), t('approvals.answerUnsureHint')],
  ] as const)('says a result delivery %s beside the executed Action, from its receipt', async (_name, delivery, detail, subtitle) => {
    const artifact = await createDaemonRoutedApprovalArtifact('session.stop');
    const request = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
    const execution = { executedAtMs: 3, ok: true, result: {} } as const;
    const settled = ApprovalRequestV2Schema.parse({ ...request, automaticChecks: undefined, status: 'executed', updatedAtMs: 3,
      decision: { kind: 'approve', decidedAtMs: 2 }, execution });
    currentArtifact = artifact;
    remoteArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    daemonReply = { ok: true, result: { status: 'executed', execution, delivery } };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />);
    await screen.pressByTestIdAsync('approvals.approve');
    await vi.waitFor(() => expect(approvalStatus(screen)).toBe(t('approvals.status.executed')));
    // Two facts from two owners: the Action executed; its result's delivery is what the receipt says.
    expect(approvalItem(screen, 'approvals.result-delivery')?.props.detail).toBe(detail);
    expect(approvalItem(screen, 'approvals.result-delivery')?.props.subtitle).toBe(subtitle);
    await screen.pressByTestIdAsync('approvals.technical-details.header');
    expect(screen.getTextContent()).toContain(delivery.code);
    if (delivery.status === 'held') {
      expect(screen.getTextContent()).toContain(delivery.failureCause.phase);
      expect(screen.getTextContent()).toContain(delivery.failureCause.errorCode);
    }
    await screen.unmount();
  });

  it.each(['executed', 'outcome_unknown'] as const)('waits for the observed %s receipt after an early non-terminal decision readback', async status => {
    const artifact = await createDaemonRoutedApprovalArtifact('session.stop');
    const request = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
    currentArtifact = artifact;
    const executing = ApprovalRequestV2Schema.parse({ ...request, status: 'executing', updatedAtMs: 2,
      ...approvedFixtureLifecycle(artifact.body, 2) });
    remoteArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(executing), body: JSON.stringify(executing) };
    daemonReply = { ok: false, errorCode: 'approval_execution_outcome_unknown', error: 'approval_execution_outcome_unknown' };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const { Modal } = await import('@/modal');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />);
    const readsBefore = artifactReads(artifact.id).length;
    vi.mocked(Modal.alert).mockClear();
    const pressed = screen.pressByTestIdAsync('approvals.approve');
    try {
      await vi.waitFor(() => expect(artifactReads(artifact.id).length).toBeGreaterThan(readsBefore));
      expect(Modal.alert).not.toHaveBeenCalled();
      const execution = status === 'executed' ? { executedAtMs: 3, ok: true, result: {} }
        : { executedAtMs: 3, ok: false, errorCode: 'approval_execution_outcome_unknown', error: 'approval_execution_outcome_unknown' };
      const settled = ApprovalRequestV2Schema.parse({ ...request, status, updatedAtMs: 3,
        ...approvedFixtureLifecycle(artifact.body, 2), execution });
      await act(async () => {
        commitRemoteArtifact({ ...artifact, header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) });
        publishHomeAccountChange(account.serverId, [artifact.id], { changeKinds: ['artifact'] });
      });
      await pressed;
      if (status === 'executed') {
        await vi.waitFor(() => expect(approvalStatus(screen)).toBe(t('approvals.status.executed')));
        expect(Modal.alert).not.toHaveBeenCalled();
      } else {
        await waitForHomeGovernance(() => {
          expect(vi.mocked(Modal.alert).mock.calls[0]?.[1]).toBe(t('toolView.pending.unknownDescription'));
        });
      }
    } finally { await screen.unmount(); }
  });

  it('preserves and presents the typed Workflow refusal from a settled Setup approval', async () => {
    await prepareApprovalFixture();
    const request = ApprovalRequestV2Schema.parse({
      v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent' }, requestedSurface: 'agent',
      actionId: 'machines.setup.apply', summary: 'Set up Machine',
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
        serverId: account.serverId, accountId: 'account-1', machineId: 'machine-target',
        actionId: 'machines.setup.apply', requestId: 'setup-review' },
      actionArgs: { homeId: account.serverId, machineId: 'machine-target', targets: [{
        homeId: account.serverId, machineId: 'machine-target', desiredRevision: 0,
        sources: [{ kind: 'direct', setup: {} }], recipePlans: [], exclusions: [],
      }] },
    });
    const { projectApprovalExecutionFailureV2, readApprovalExecutionFailure } =
      await import('@happier-dev/protocol/approvals/approvalExecutionFailure');
    const failure = { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
      details: { code: 'target_unavailable', reason: 'target_binding_mismatch' },
      failureCause: { phase: 'workflow.run.start', errorClass: 'Error', errorCode: 'target_unavailable', httpStatus: null },
    } as const;
    const execution = projectApprovalExecutionFailureV2({ request, failure, executedAtMs: 3 });
    const settled = ApprovalRequestV2Schema.parse({ ...request, status: 'failed', updatedAtMs: 3,
      decision: { kind: 'approve', decidedAtMs: 2 }, execution });
    expect(readApprovalExecutionFailure(settled)).toMatchObject(failure);
    currentArtifact = { id: 'setup-refusal', fixtureHomeKey: 'local-A',
      header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
    const { formatWorkflowProblemMessage } = await import('@/components/workflows/presentation/workflowProblemPresentation');
    const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
    const reason = formatWorkflowProblemMessage(new WorkflowActionError({ rawCode: failure.errorCode,
      message: failure.error, failure }));
    expect(approvalItem(screen, 'approvals.status')?.props.subtitle).toBe(reason);
    const { assertApprovalExecutionSucceeded, presentApprovalFailure } =
      await import('@/components/tools/shell/approvals/useApprovalDecisionHandler');
    let caught: unknown;
    try { assertApprovalExecutionSucceeded(execution); } catch (error) { caught = error; }
    expect(presentApprovalFailure(caught)).toEqual({ reason, code: 'target_unavailable' });
  });

  it('presents a recorded template deploy refusal from its typed execution failure without a decision reason', async () => {
    await prepareApprovalFixture();
    // The Home Artifact read is the boundary: this is the CLI-origin record the page receives.
    const request = ApprovalRequestV2Schema.parse({
      v: 2, status: 'failed', createdAtMs: 1, updatedAtMs: 3, createdBy: { surface: 'cli' }, requestedSurface: 'cli',
      actionId: 'deployments.templates.instantiate', summary: 'Publish database',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: account.serverId, accountId: 'account-1', machineId: 'machine-target',
        actionId: 'deployments.templates.instantiate', requestId: 'publish-database' },
      actionArgs: { mode: 'apply', deploy: { requestKey: 'database-deploy' }, serverId: account.serverId, machineId: 'machine-target', projectSourceId: 'project',
        templateRef: { sourceId: 'apps', itemId: 'database', version: '1',
          ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
        environment: { kind: 'create', name: 'Database', requestKey: 'database', protection: 'nonProduction',
          purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'machine-target' },
        target: { kind: 'new', installationId: 'installation' }, destination: { kind: 'stored' }, bindings: [] },
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 3, ok: false, errorCode: 'action_forbidden', error: 'action_forbidden',
        effectAttempted: true, details: { kind: 'partial', phase: 'deploy', environmentId: 'created-environment', revision: 2,
          targetLinkId: 'created-target', savedSecrets: [], errorCode: 'action_forbidden' } },
    });
    const { readApprovalExecutionFailure } = await import('@happier-dev/protocol/approvals/approvalExecutionFailure');
    expect(readApprovalExecutionFailure(request)).toMatchObject({ errorCode: 'action_forbidden',
      details: { phase: 'deploy', environmentId: 'created-environment', targetLinkId: 'created-target' } });
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);

    const { readDeploymentRefusalRecoveryV1 } = await import('@happier-dev/protocol/deployments/deploymentFailureRecoveryV1');
    const recovery = readDeploymentRefusalRecoveryV1('action_forbidden');
    expect(recovery).not.toBeNull();
    expect(readRenderedText(screen)).toContain(recovery!.remedy);
  });

  it('shows the shared projected recovery in the failed Domain Remove summary', async () => {
    await prepareApprovalFixture();
    const remedy = 'Inspect the selected Cloudflare tunnel and its owned hostname routes, then review the Domain operation again.';
    const request = ApprovalRequestV2Schema.parse({
      v: 2, status: 'failed', createdAtMs: 1, updatedAtMs: 3, createdBy: { surface: 'cli' }, requestedSurface: 'cli',
      actionId: 'deployments.domains.remove', summary: 'Remove deployment domain',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: account.serverId, accountId: 'account-1', machineId: 'machine-target',
        actionId: 'deployments.domains.remove', requestId: 'remove-domain' },
      actionArgs: { serverId: account.serverId, environmentId: 'environment', domainId: 'domain',
        expectedRevision: 1, expectedDomainRevision: 1, requestKey: 'remove-domain' },
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 3, ok: false, errorCode: 'invalid_provider_output', error: 'invalid_provider_output',
        effectAttempted: false,
        details: { environmentId: 'environment', domainId: 'domain', step: 'native_execution',
          requiredFact: 'cloudflarePreparation', remedy } },
    });
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);

    expect(readRenderedText(screen)).toContain(remedy);
  });

  it('presents a durable Provider refusal through the shared Provider error copy', async () => {
    const artifact = await createDaemonRoutedApprovalArtifact();
    const request = ApprovalRequestV2Schema.parse({
      ...JSON.parse(artifact.body), status: 'failed', updatedAtMs: 2,
      ...approvedFixtureLifecycle(artifact.body, 2),
      execution: { executedAtMs: 2, ok: false, errorCode: 'provider_connection_invalid', error: 'provider_connection_invalid' },
    });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const { presentProviderError } = await import('@/providers/connection/errorPresentation');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
    expect(approvalItem(screen, 'approvals.status')?.props.subtitle)
      .toBe(t(presentProviderError('provider_connection_invalid').descriptionKey));
    expect(readRenderedText(screen)).not.toContain('provider_connection_invalid');
  });

  it('renders an executing approval truthfully without decision controls', async () => {
    const artifact = await createDaemonRoutedApprovalArtifact();
    const request = ApprovalRequestV2Schema.parse({
      ...JSON.parse(artifact.body),
      status: 'executing',
      updatedAtMs: 2,
      ...approvedFixtureLifecycle(artifact.body, 2),
    });
    currentArtifact = {
      ...artifact,
      header: buildApprovalRequestArtifactHeaderV1(request),
      body: JSON.stringify(request),
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId={currentArtifact.id} />,
    );

    expect(readRenderedText(screen)).toContain(t('approvals.status.executing'));
    expect(screen.findByTestId('approvals.actions')).toBeNull();
    expect(screen.findByTestId('approvals.approve')).toBeNull();
  });

  it.each([
    ['deployment-railway', 'postgresql-provision', { v: 1, expectedRevision: 1, workspaceId: 'workspace-opaque',
      providerAccountId: 'project-opaque', railwayEnvironmentId: 'environment-opaque' }],
    ['deploy-railway', 'project-delete', { scope: { name: 'Harbor Billing' } }],
  ] as const)('reads the retained Railway %s %s approval from first-paint declarations', async (asset, localId, input) => {
    const { readIndexedBundledDeclarationManifest } = await import('../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs');
    const { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } = await import('../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const { createPluginAccountAvailabilityReader } = await import('@/sync/domains/plugins/availability/reader');
    const { createAppShellPluginUiProjectionPublication } = await import('@/components/appShell/plugins/appShellPluginUiProjectionPublication');
    const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const manifest = PluginPortableReleaseManifestV1Schema.parse(readIndexedBundledDeclarationManifest(new URL(
      `../../../../cli/assets/bundled-plugin-manifests/${asset}.json`, import.meta.url)));
    const full = await projectBundledPluginUiDeclaration({ packageName: asset, packageVersion: manifest.version, manifest, artifactGraphs: [] });
    const declaration = manifest.contributes.actions?.find(action => action.id === localId);
    if (!declaration?.confirmation) throw new Error('Expected a confirmable Railway Action');
    const cold = await projectBundledPluginUiFirstPaintDeclaration(full);
    const loadDeclaration = vi.fn(async () => full);
    if ('workspaceId' in input) {
      const machine = machineFixtures['machine-2'];
      machineFixtures['machine-2'] = { ...machine, activeAt: Date.now(),
        access: createPlainMachineRowFixture({ id: machine.id, accountId: 'account-1' }).access };
      const { DaemonContributionRegistryProjectionDescribeResponseSchema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
      const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');
      const key = (localId: string) => buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId });
      retainedOptionsRegistry = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
        protocolVersion: 1, projectionDigest: 'd'.repeat(64),
        projection: { v: 2, generation: 1, installedPackagesById: {}, agentsById: {}, actionsById: {}, settingsById: {}, diagnostics: [],
          familiesById: { inputTypes: { family: 'inputTypes', entriesById: Object.fromEntries(
            (manifest.contributes.inputTypes ?? []).map(definition => [key(definition.id), {
              id: key(definition.id), pluginId: manifest.id, pluginVersion: manifest.version,
              occurrenceId: `${manifest.id}:1`, definition,
            }])) } },
          resourcesById: Object.fromEntries((manifest.contributes.resources ?? []).filter(resource => 'scope' in resource)
            .map(resource => [key(resource.id), { id: resource.id, pluginId: manifest.id, resourceKind: resource.kind,
              scope: 'global', execution: resource.execution, accountRuntimeDeclared: true }])),
        },
      });
    }
    await prepareApprovalFixture();
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(account.serverId)!, accountId: 'account-1' };
    const reader = createPluginAccountAvailabilityReader({ scope, snapshot: {
      availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    }, hostBundledUi: [{ ...cold, loadDeclaration }] });
    const shell = createAppShellPluginUiProjectionPublication();
    const artifact = createTargetActionApprovalArtifact();
    const request = TargetActionApprovalRequestV1Schema.parse({
      ...JSON.parse(artifact.body), qualifiedActionId: `${manifest.id}/actions/${localId}`, input,
      summary: typeof declaration.confirmation.title === 'string' ? declaration.confirmation.title : declaration.confirmation.title.fallback,
      ...(declaration.confirmation.inputFields ? { inputFields: declaration.confirmation.inputFields } : {}),
    });
    currentArtifact = { ...artifact, header: buildTargetActionApprovalArtifactHeaderV1(request), body: JSON.stringify(request) };
    if ('workspaceId' in input) {
      const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
      await answerExternalActionAccountForHome(homes, account.serverId, {
        actionId: 'action.options.resolve', machineId: 'machine-2', installationId: 'options-installation', tokenEpoch: 0,
        execute: (raw) => {
          const query = getActionSpec('action.options.resolve').inputSchema.parse(raw);
          const choices = {
            workspaceId: { value: input.workspaceId, label: 'Harbor Workspace' },
            providerAccountId: { value: input.providerAccountId, label: 'Harbor Billing' },
            railwayEnvironmentId: { value: input.railwayEnvironmentId, label: 'Production' },
          };
          const fieldPath = Object.keys(choices).find(key => key === query.fieldPath) as keyof typeof choices | undefined;
          return { actionId: request.qualifiedActionId, fieldPath: query.fieldPath ?? 'scope',
            optionsSourceId: query.optionsSourceId ?? null, options: fieldPath ? [choices[fieldPath]] : [] };
        },
      });
    }
    try {
      shell.publishSources({ accountLifetime: null, availabilityInputs: reader.readUiProjectionInputs(),
        hostBundledUiEnabled: true, activeServerId: scope.serverId, serverProfilesGeneration: 0,
        activeInventoryLoaded: true, onlineMachineIds: [], selectableMachineIds: [] });
      const projection = shell.getSnapshot().pluginUiProjection;
      expect(projection?.installedPackagesById[manifest.id]).toBeDefined();
      // Model a receiving shell that has published declarations before its Action catalog.
      const coldProjection = projection && { ...projection, actionsById: {} };
      const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={{
        pluginUiProjection: coldProjection, pluginBrowserProjection: null, phase: 'establishing',
        interactionEnabled: false, machineId: null, serverId: scope.serverId, platform: 'web',
        accountLifetime: null, clientExecutableActivation: { status: 'establishing' },
        reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {},
      }}><approvalDetailScreenModule.ApprovalDetailScreen artifactId={artifact.id} /></AppShellPluginUiProjectionValueProvider>);
      await vi.waitFor(() => expect(screen.findByTestId('approvals.approve')).not.toBeNull());
      if ('workspaceId' in input) {
        expect(readRenderedText(screen)).not.toContain(input.providerAccountId);
        await vi.waitFor(() => {
          expect(readRenderedText(screen)).toContain('Harbor Billing');
          expect(readRenderedText(screen)).toContain('Production');
        });
        expect(readRenderedText(screen)).not.toContain(input.railwayEnvironmentId);
        expect(readRenderedText(screen)).not.toContain('Expected revision');
        await screen.pressByTestIdAsync('approvals.technical-details.header');
        expect(readRenderedText(screen)).toContain(input.providerAccountId);
        expect(readRenderedText(screen)).toContain(input.railwayEnvironmentId);
        expect(readRenderedText(screen)).toContain('Expected revision');
      } else {
        await vi.waitFor(() => expect(decisionButton(screen, 'approvals.approve')?.props.title).toBe(typeof declaration.title === 'string' ? declaration.title : declaration.title.fallback));
        expect(decisionButton(screen, 'approvals.approve')?.props.display).toBe('destructive');
      }
      expect(loadDeclaration).not.toHaveBeenCalled();
    } finally {
      shell.dispose();
    }
  });

  it('renders an executing target Action approval without decision controls', async () => {
    const artifact = createTargetActionApprovalArtifact();
    const request = TargetActionApprovalRequestV1Schema.parse({
      ...JSON.parse(artifact.body),
      status: 'executing',
      updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2 },
    });
    currentArtifact = {
      ...artifact,
      header: buildTargetActionApprovalArtifactHeaderV1(request),
      body: JSON.stringify(request),
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId={currentArtifact.id} />,
    );

    expect(readRenderedText(screen)).toContain(t('approvals.status.executing'));
    expect(screen.findByTestId('approvals.actions')).toBeNull();
    expect(screen.findByTestId('approvals.approve')).toBeNull();
  });

  it('offers "Next time in this Session" for a contributed target-Action ask from the viewer\'s own Session', async () => {
    currentArtifact = createTargetActionApprovalArtifact();
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="target-artifact-1" />);
    await vi.waitFor(() => expect(screen.findByTestId('approvals.approve')).not.toBeNull());
    await vi.waitFor(() => expect(screen.findByTestId('approvals.session-consent:always')).not.toBeNull());
    expect(screen.findByTestId('approvals.session-consent:scoped')).toBeNull();
  });

  it('saves a contributed Action consent on its inherited Environment and honors Ask every time', async () => {
    await prepareApprovalFixture();
    const artifact = createTargetActionApprovalArtifact();
    const request = TargetActionApprovalRequestV1Schema.parse({
      ...JSON.parse(artifact.body),
      environmentApprovalScope: { kind: 'environment', environmentId: 'environment-fork', inheritedEnvironmentId: 'environment-template' },
    });
    const { ApprovalSessionConsentRow, saveConsentWithAnswer, useApprovalRequestSessionConsentChoice } =
      await import('./ApprovalSessionConsentChoice');
    let answer: () => Promise<void> | null = () => null;
    const Consent = ({ request }: { request: TargetApprovalRequest }) => {
      const choice = useApprovalRequestSessionConsentChoice({
        artifactId: artifact.id, request, serverId: account.serverId, askingSessionId: 'session-1', viewerOwnsSession: true,
      });
      answer = () => saveConsentWithAnswer(choice, 'approve', { ok: true });
      return <ApprovalSessionConsentRow choice={choice} open agentLabel={null} actionTitle={request.summary} />;
    };
    const screen = await renderScreen(<Consent request={request} />);
    await vi.waitFor(() => expect(screen.findByTestId('approvals.session-consent:scoped')).not.toBeNull());
    await screen.pressByTestIdAsync('approvals.session-consent:scoped');
    await act(async () => { await answer(); });
    const stored = homes.artifacts(account.serverId).list()
      .filter(row => row.kindHint === SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1);
    expect(stored).toHaveLength(1);
    const { rows } = JSON.parse(homes.artifacts(account.serverId).readPlainBody(stored[0]!.id)!);
    expect(rows).toEqual([expect.objectContaining({
      actionId: request.qualifiedActionId, audience: 'agent', mode: 'allowed',
      scope: { kind: 'environment', environmentId: 'environment-template' },
    })]);
    const askEveryTime = TargetActionApprovalRequestV1Schema.parse({ ...request, targetAsksEveryTime: true });
    const askScreen = await renderScreen(<Consent request={askEveryTime} />);
    expect(askScreen.findByTestId('approvals.session-consent:scoped')).toBeNull();
    expect(askScreen.findByTestId('approvals.session-consent:always')).toBeNull();
    expect(answer()).toBeNull();
  });

  it('saves no "Always" Session row when the approved Action does not run', async () => {
    currentArtifact = createTargetActionApprovalArtifact();
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="target-artifact-1" />);
    await vi.waitFor(() => expect(screen.findByTestId('approvals.session-consent:always')).not.toBeNull());
    await screen.pressByTestIdAsync('approvals.session-consent:always');
    await screen.pressByTestIdAsync('approvals.approve');
    // This retained live-only request has no surviving invocation, so nothing runs and the approval settles as "Not run".
    await vi.waitFor(() => expect(readRenderedText(screen)).toContain(t('approvals.status.notRun')));
    const consentRows = homes.artifacts(account.serverId).list()
      .filter(row => row.kindHint === SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1);
    expect(consentRows).toEqual([]);
  });

  it('holds Approve on the page of a public-link request until what it loads is known or turned off', async () => {
    const actionId = 'session.public_link.create';
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: defaultApprovalArtifactBody.createdBy, actionId, summary: 'Create a public link',
      actionArgs: { sessionId: 'session-1', isConsentRequired: true, networkOff: false },
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'ui-A', serverIdentityId: 'srv_approval_home_a',
        caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 }, accountId: 'account-1',
        sessionId: 'session-1', machineId: 'machine-daemon', actionId, requestId: 'public-link-1' } });
    currentArtifact = { id: 'artifact-1', fixtureHomeKey: 'ui-A',
      header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const recorded = vi.fn();
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" onDecisionRecorded={recorded} />);
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.show).mockClear();
    vi.mocked(Modal.alert).mockClear();
    await vi.waitFor(() => expect(screen.findByTestId('approvals.session-consent:always')).not.toBeNull());
    await screen.pressByTestIdAsync('approvals.session-consent:always');
    const approveDisabled = () => screen.findHostByTestId('approvals.approve')?.props.accessibilityState?.disabled === true;
    await vi.waitFor(() => expect(readRenderedText(screen)).toContain(t('session.collaboration.pane.linkNetworkUnknown')));
    expect(approveDisabled()).toBe(true);
    await screen.pressByTestIdAsync('approvals.approve');
    await act(async () => { screen.findByTestId('session-public-link-network-off')!.props.onValueChange(true); });
    expect(approveDisabled()).toBe(false);
    // The switch alone says it; the request's own "no" beside it would contradict the choice.
    expect(readRenderedText(screen)).not.toMatch(/Network off/iu);
    expect(Modal.show).not.toHaveBeenCalled();
    expect(recorded).not.toHaveBeenCalled();
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(homes.artifacts(account.serverId).list()
      .filter(row => row.kindHint === SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1)).toEqual([]);
  });


  it('shows that a detached native Channels confirmation can no longer run and withholds Approve', async () => {
    const artifact = createTargetActionApprovalArtifact();
    const request = TargetActionApprovalRequestV1Schema.parse({
      ...JSON.parse(artifact.body),
      createdBy: { surface: 'system' },
      requestedSurface: 'ui',
      qualifiedActionId: 'happier.channels/actions/binding/set-enabled-v1',
      input: { bindingId: 'binding-1', expectedRevision: 1, enabled: false },
      replayPlacement: { serverId: 'channels-home', machineId: 'channels-machine' },
      executionOriginV1: {
        v: 1, surface: 'ui', authority: 'present_user', caller: { kind: 'host' },
        actionId: 'action.invoke', requestId: 'rpc_d39897c1-6c5a-4cb1-9235-f9d6abca32fc',
        accountId: 'account-secret', serverId: 'channels-home', serverIdentityId: 'srv_channels-home', machineId: 'channels-machine',
        target: { kind: 'machine', machineId: 'channels-machine' },
      },
    });
    currentArtifact = { ...artifact, header: buildTargetActionApprovalArtifactHeaderV1(request), body: JSON.stringify(request) };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="target-artifact-1" />);
    expect(readRenderedText(screen)).toContain(t('approvals.cannotRun'));
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(artifactWrites()).toHaveLength(0);
  });

  it('shows a Workflow step’s permission mode and tools beside the Agent it names', async () => {
    const artifact = createApprovalArtifact();
    const { preview: _preview, ...request } = defaultApprovalArtifactBody;
    currentArtifact = { ...artifact, header: { ...artifact.header, title: 'Save a Workflow', actionId: 'workflow.definition.create' },
      body: JSON.stringify({ ...request, summary: 'Save a Workflow', actionId: 'workflow.definition.create',
        actionArgs: { definitionId: 'nightly-definition', metadata: { title: 'Nightly' }, definition: { steps: [{ id: 'nightly', execution: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
          permissionMode: 'yolo', allowedTools: ['Bash'] } }] } } }) };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    const text = await readRenderedTextWithRowContent(screen);
    expect(text).toContain('Permission mode YOLO');
    expect(text).toContain('Allowed tools Bash');
  });

  it('names a plain engine alone, and lists everything a named design or engine carries besides', async () => {
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const review = async (input: Record<string, unknown>) => {
      const base = createTargetActionApprovalArtifact();
      const request = TargetActionApprovalRequestV1Schema.parse({ ...JSON.parse(base.body), input,
        inputFields: Object.keys(input).map(path => ({ path, title: path })) });
      currentArtifact = { ...base, header: buildTargetActionApprovalArtifactHeaderV1(request), body: JSON.stringify(request) };
      const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="target-artifact-1" />);
      const text = await readRenderedTextWithRowContent(screen);
      await screen.unmount();
      return text;
    };
    expect(await review({ engine: { agentTarget } })).not.toContain('Plugin id');
    expect(await review({ engine: { agentTarget, permissionMode: 'yolo' } })).toContain('yolo');
    const design = await review({ design: { ref: { serverId: 'home', artifactId: 'work' }, revision: { headerVersion: 1, bodyVersion: 7 }, frameId: 'checkout-frame' } });
    expect(design).toContain('Body version');
    expect(design).toContain('checkout-frame');
  });

  it('renders the exact plugin target input and updates only that artifact', async () => {
    currentArtifact = createTargetActionApprovalArtifact();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="target-artifact-1" />,
    );

    const text = readRenderedText(screen);
    expect(text).toContain('Publish the release notes');
    expect(text).toContain(
      'This publishes the approved release notes to the configured remote.',
    );
    expect(text).not.toContain('acme.publisher');
    expect(text).not.toContain('releases/publish');
    expect(text).toContain('v1.2.3-public-release');
    expect(text).not.toContain('bundled_first_party');
    expect(text).not.toContain('must-not-render');
    expect(text).not.toContain('account-secret');
    expect(text).not.toContain('resource-secret');
    expect(text).not.toContain('a'.repeat(64));

    await screen.pressByTestIdAsync('approvals.approve');
    expect(clientExecutionEffects()).toHaveLength(0);
    expect(artifactWrites()).toHaveLength(2);
    const { artifactId, header, body } = decodedArtifactWrite();
    expect(artifactId).toBe('target-artifact-1');
    expect(header).toMatchObject({
      kind: 'target_action_approval.v1',
      approvalStatus: 'approved',
    });
    expect(body).toMatchObject({
      kind: 'plugin_target_action',
      status: 'approved',
      qualifiedActionId: 'acme.publisher/actions/releases/publish',
      subjectFingerprint: 'b'.repeat(64),
      decision: { kind: 'approve' },
    });
    // This retained live-only proposal has no surviving invocation to publish it.
    expect(decodedArtifactWrite(1).body).toMatchObject({ status: 'failed', execution: {
      ok: false, effectAttempted: false, errorCode: 'approval_origin_unavailable',
      details: { reason: 'live_invocation_unavailable' },
    } });
    expect(readRenderedText(screen)).toContain(t('approvals.status.notRun'));
    expect(screen.findByTestId('approvals.approve')).toBeNull();
  });

  it('shows the real Triage credential identity and approves its complete admitted input', async () => {
    const input = createTriageSelectedPrStartApprovalInput();
    const base = createTargetActionApprovalArtifact();
    const request = TargetActionApprovalRequestV1Schema.parse({ ...JSON.parse(base.body),
      qualifiedActionId: 'happier.triage/actions/sessions/start-entry-v1', input,
    });
    currentArtifact = { ...base, header: buildTargetActionApprovalArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="target-artifact-1" />);
    await screen.pressByTestIdAsync('approvals.technical-details.header');
    expect(readRenderedText(screen)).toContain(JSON.stringify(input.prepareReviewWorkspaceSelection));
    expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(false);
    await screen.pressByTestIdAsync('approvals.approve');
    expect(decodedArtifactWrite().body).toMatchObject({ status: 'approved', input });
  });

  // FIN 11-25: the Channels session pull request binding (API origin) acts on the Session that asked. Its operand
  // moves to Technical details, so Requested by is where the person reads that Session, by its title.
  it('names the asking Session in Requested by when a contributed Action\'s Session operand is that Session', async () => {
    const base = TargetActionApprovalRequestV1Schema.parse({ ...JSON.parse(createTargetActionApprovalArtifact().body),
      qualifiedActionId: 'happier.channels/actions/session-pull-request-binding-v1',
      summary: 'Manage session pull request binding?', input: { kind: 'attach', sessionId: 'session-1',
        pullRequest: { repository: 'leeroybrun/happier-qa-pr-sandbox', number: 4 } } });
    const invocation = projectTargetActionApprovalInvocationV1(base);
    if (!invocation) throw new Error('Expected the contributed Action invocation');
    const { source, context } = await captureApiApprovalProducer(invocation.actionId, invocation.actionArgs, base.qualifiedActionId);
    let request: TargetApprovalRequest;
    try {
      const executionOriginV1 = buildApprovalExecutionOriginV1({ ...invocation, input: invocation.actionArgs,
        context, targetSessionId: 'session-1' });
      if (!executionOriginV1) throw new Error('Expected admitted API target provenance');
      request = await produceTargetApprovalRequest(base, { executionOriginV1 });
    } finally { source.dispose(); }
    currentArtifact = { id: 'target-api-artifact-1', header: buildTargetActionApprovalArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('approvals.requester-title')).not.toBeNull());
    expect(readRenderedText(screen)).toContain('Repo session');
  });

  it.each([
    { actionId: 'session.transcript.get', reply: undefined, line: 'What it reads goes to' },
    { actionId: 'session.message.send', reply: 'wait', line: 'The answer goes to' },
    { actionId: 'session.message.send', reply: 'return', line: 'The answer goes to' },
    { actionId: 'session.message.send', reply: undefined, line: null },
    { actionId: 'session.wait.idle', reply: undefined, line: 'The answer goes to' },
    // A Session on another person's computer doesn't say in its own details which computer that is; its request does.
    { actionId: 'session.transcript.get', reply: undefined, line: 'What it reads goes to', computerFrom: 'request' },
    { actionId: 'session.message.send', reply: undefined, line: null, computerFrom: 'request' },
  ])('shows the computer and the result destination for $actionId with reply $reply (computer from $computerFrom)', async ({ actionId, reply, line, computerFrom }) => {
    if (computerFrom === 'request') {
      const asking = sessionFixtures['session-1']!;
      const { machineId: _machineId, ...metadata } = asking.metadata!;
      sessionFixtures['session-1'] = { ...asking, metadata };
    }
    const request = ApprovalRequestV2Schema.parse({
      ...defaultApprovalArtifactBody,
      v: 2,
      requestedSurface: 'agent',
      actionId,
      summary: 'Session access',
      actionArgs: { sessionId: 'session-target', ...(reply ? { reply } : {}),
        ...(actionId === 'session.message.send' ? { message: 'Please check the status.' } : {}) },
      approval: { flow: 'deferred', result: 'required' },
      deciderRequirement: 'person',
      preview: { requesterAppSessionAccess: true },
      executionOriginV1: {
        v: 1, authority: 'account_automation', surface: 'agent', serverId: 'ui-A',
        serverIdentityId: 'srv_approval_home_a', accountId: 'account-1', actionId, requestId: 'access-1',
        caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
        sessionId: 'session-target', requesterSessionMachineId: 'machine-target',
        target: { kind: 'session', sessionId: 'session-target' },
      },
    });
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
    await waitForHomeGovernance(() => {
      const text = readRenderedText(screen);
      expect(text).toContain('Repo session');
      expect(text).toContain('Rebound workstation');
      const sentences = text.match(/(?:What it reads|The answer) goes to[^.]+\./g) ?? [];
      expect(sentences).toEqual(line ? [`${line} Repo session on Rebound workstation.`] : []);
    });
  });

  // DESIGN-ACCEPT-7 NF-24: Declined replaces Needs your approval in the same header slot.
  it('keeps a settled request\'s status in the same header slot', async () => {
    const artifact = await createApiTargetActionApprovalArtifact();
    const request = TargetActionApprovalRequestV1Schema.parse(JSON.parse(artifact.body));
    const settled = TargetActionApprovalRequestV1Schema.parse({ ...request, status: 'rejected',
      updatedAtMs: 3, decision: { kind: 'reject', decidedAtMs: 2 } });
    currentArtifact = { ...artifact, header: buildTargetActionApprovalArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />);
    await vi.waitFor(() => expect(approvalStatus(screen)).toBe(t('approvals.status.rejected')));
    expect(approvalItem(screen, 'approvals.status')).toBeUndefined();
    expect(screen.findAllByType(ItemGroup).some(group => group.props.title === t('detailPages.approval.requestTitle'))).toBe(false);
  });

  it('shows who declined a request when the decision came from an Agent', async () => {
    const artifact = await createBuiltInApprovalArtifact({ actionId: 'account.name.set',
      actionArgs: { name: 'A new name' }, summary: 'Set Account name' });
    const request = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
    const settled = ApprovalRequestV2Schema.parse({ ...request, status: 'rejected', updatedAtMs: 3,
      decision: { kind: 'reject', decidedAtMs: 2, decidedVia: 'agent' } });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId={artifact.id} />);
    await vi.waitFor(() => expect(approvalStatus(screen)).toContain(t('projects.scripts.byAgent')));
  });

  it('says a waiting request\'s status in the header, with no Request section holding only that one fact', async () => {
    currentArtifact = createTargetActionApprovalArtifact();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="target-artifact-1" />);
    const header = screen.tree.root.findAll(node => node.props?.testID === 'approvals.header' && node.props?.title !== undefined);
    expect(header[0]!.props.meta).toEqual([expect.objectContaining({ key: 'status', text: t('inbox.work.rows.approvalNeeded') })]);
    expect(approvalItem(screen, 'approvals.status')).toBeUndefined();
    expect(screen.findAllByType(ItemGroup).some(group => group.props.title === t('detailPages.approval.requestTitle'))).toBe(false);
  });

  it('withholds legacy plugin approval when a secret operand hides the effect despite unrelated readable input', async () => {
    const artifact = createTargetActionApprovalArtifact();
    const { approvalInputCustody: _liveCustody, ...legacy } = TargetActionApprovalRequestV1Schema.parse(JSON.parse(artifact.body));
    currentArtifact = { ...artifact, body: JSON.stringify({
      ...legacy,
      input: { releaseTag: 'must-not-render', benign: null }, secretInputPaths: ['releaseTag'],
    }) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="target-artifact-1" />);
    expect(readRenderedText(screen)).not.toContain('must-not-render');
    expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(true);
    expect(screen.findByTestId('approvals.reject')?.props.disabled).toBe(false);
    await screen.pressByTestIdAsync('approvals.approve');
    expect(artifactWrites()).toHaveLength(0);
    expect(daemonDecisions()).toHaveLength(0);
  });

  // A Bot asked, so its requester answers it: Deny is the one way to say no (R19-D6).
  it.each(['approve', 'reject'] as const)('routes the target requester %s through the Bot Session with only View and no Machine grant', async decision => {
    currentArtifact = await createRequesterTargetApprovalArtifact();
    includeExactApprovalMachine = false;
    machineFixtures = {};
    machineFixturesByServerId = {};
    daemonReply = { ok: true, result: { status: decision === 'approve' ? 'executed' : decision === 'reject' ? 'rejected' : 'canceled' } };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="requester-target" serverId="ui-A" />);
    const received = homes.artifacts(account.serverId).readPlainBody('requester-target');
    const { resolveApprovalReplayRoute } = await import('@/sync/ops/actions/defaultActionExecutor');
    const origin = JSON.parse(currentArtifact.body).executionOriginV1;
    const route = resolveApprovalReplayRoute(JSON.parse(currentArtifact.body));
    const routeEvidence = JSON.stringify({ route, accountServerId: account.serverId,
      signedOrigin: { serverId: origin.serverId, serverIdentityId: origin.serverIdentityId } });
    expect(route, routeEvidence).toMatchObject({
      serverIdentityId: origin.serverIdentityId, originServerId: origin.serverId,
    });
    expect(resolveServerProfileScopeIdForIdentifier(route?.serverId), routeEvidence)
      .toBe(resolveServerProfileScopeIdForIdentifier(account.serverId));
    expect(storage.getState().artifacts['requester-target']?.access).toBe('view');
    expect(storage.getState().machines['machine-exact']).toBeUndefined();

    await waitForHomeGovernance(() => {
      expect(screen.findByTestId(`approvals.${decision}`)).not.toBeNull();
    });
    await screen.pressByTestIdAsync(`approvals.${decision}`);

    // The decision goes out through the demand-loaded executor, so it reaches the Bot Session after the press returns.
    await waitForHomeGovernance(() => expect(daemonDecisions()).toEqual([expect.objectContaining({
      method: `session-1:${RPC_METHODS.APPROVAL_REQUEST_DECIDE}`,
      params: { artifactId: 'requester-target', sessionId: 'session-1', decision } })]));
    const { Modal } = await import('@/modal');
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(homes.artifacts(account.serverId).readPlainBody('requester-target')).toBe(received);
    expect(artifactWrites()).toHaveLength(0);
    expect(screen.findByTestId('approvals.actions')).toBeNull();
  });

  it('shows another Account who can confirm a requester-bound request instead of a decision it cannot make', async () => {
    currentArtifact = await createRequesterTargetApprovalArtifact('another-requester');
    includeExactApprovalMachine = false;
    machineFixtures = {};
    machineFixturesByServerId = {};
    await prepareApprovalFixture();
    homes.answer(account.serverId, '/v1/artifacts/requester-target/access/grants', { body: {
      artifactId: 'requester-target', ownerAccountId: 'bot-owner', access: 'view',
      grants: [{
        principal: { kind: 'account', accountId: 'another-requester' }, accessLevel: 'view',
        createdByAccountId: 'bot-owner', createdAt: 1,
        display: { name: 'QA N3 Bob', username: 'qa-n3b' },
      }],
    } });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="requester-target" serverId="ui-A" />);
    const received = homes.artifacts(account.serverId).readPlainBody('requester-target');
    expect(storage.getState().artifacts['requester-target']?.access).toBe('view');

    expect(screen.findByTestId('approvals.requester-confirmation.waiting')).not.toBeNull();
    await vi.waitFor(() => {
      expect(approvalItem(screen, 'approvals.requester-confirmation.asked-by')?.props.detail).toBe('QA N3 Bob');
      expect(approvalItem(screen, 'approvals.requester-confirmation.waiting')?.props.title)
        .toBe(t('detailPages.approval.requester.waitingFor', { name: 'QA N3 Bob' }));
    });
    expect(screen.findByTestId('approvals.actions')).toBeNull();
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(daemonDecisions()).toHaveLength(0);
    expect(artifactWrites()).toHaveLength(0);
    expect(homes.artifacts(account.serverId).readPlainBody('requester-target')).toBe(received);
  });

  it('loads the Account roster for a cached settled requester-bound detail hosted outside the native navigator', async () => {
    const openArtifact = await createRequesterTargetApprovalArtifact('another-requester');
    const open = TargetActionApprovalRequestV1Schema.parse(JSON.parse(openArtifact.body!));
    const settled = TargetActionApprovalRequestV1Schema.parse({
      ...open,
      status: 'executed',
      updatedAtMs: 3,
      decision: {
        kind: 'approve',
        decidedAtMs: 2,
        authority: 'present_user',
        decidingAccountId: 'another-requester',
      },
      execution: { executedAtMs: 3, ok: true, result: {} },
    });
    currentArtifact = {
      ...openArtifact,
      header: buildTargetActionApprovalArtifactHeaderV1(settled),
      body: JSON.stringify(settled),
    };
    includeExactApprovalMachine = false;
    machineFixtures = {};
    machineFixturesByServerId = {};
    await prepareApprovalFixture();
    const rosterPath = '/v1/artifacts/requester-target/access/grants';
    homes.answer(account.serverId, rosterPath, { body: {
      artifactId: 'requester-target', ownerAccountId: 'bot-owner', access: 'view',
      grants: [{
        principal: { kind: 'account', accountId: 'another-requester' }, accessLevel: 'view',
        createdByAccountId: 'bot-owner', createdAt: 1,
        display: { name: 'QA N3 Bob', username: 'qa-n3b' },
      }],
    } });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const navigation = await import('expo-router/build/react-navigation/native/index');
    const nativeFocus = vi.spyOn(navigation, 'useIsFocused').mockReturnValue(false);
    try {
      const screen = await renderScreen(<ApprovalDetailScreen artifactId="requester-target" serverId="ui-A" />);

      await waitForHomeGovernance(() => {
        expect(homes.requestsFor(rosterPath)).toHaveLength(1);
        expect(approvalItem(screen, 'approvals.requester-confirmation.asked-by')?.props.detail).toBe('QA N3 Bob');
        expect(approvalItem(screen, 'approvals.requester-confirmation.decided-by')?.props.detail).toBe('QA N3 Bob');
      });
      expect(screen.findByTestId('approvals.actions')).toBeNull();
    } finally {
      nativeFocus.mockRestore();
    }
  });

  it('offers the requester-bound decision only to the Account that asked', async () => {
    currentArtifact = await createRequesterTargetApprovalArtifact();
    includeExactApprovalMachine = false;
    machineFixtures = {};
    machineFixturesByServerId = {};
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="requester-target" serverId="ui-A" />);

    await waitForHomeGovernance(() => {
      expect(screen.findByTestId('approvals.requester-confirmation')).not.toBeNull();
      expect(screen.findByTestId('approvals.requester-confirmation.waiting')).toBeNull();
      expect(screen.findByTestId('approvals.approve')).not.toBeNull();
    });
  });

  it.each(['approve', 'reject'] as const)('sends a guest %s decision as the approving Account to another Account’s Machine', async decision => {
    const artifact = await createApiTargetActionApprovalArtifact();
    currentArtifact = artifact;
    await prepareApprovalFixture();
    // The Home HTTP boundary mints the guest's decision root and the remote
    // boundary opens its real requester carrier; neither substitutes owner credentials.
    let delivered = false;
    const boundary = await answerExternalActionAccountForHome(homes, account.serverId, {
      machineId: 'machine-exact', custodian: { accountId: 'machine-owner-account', displayName: 'Owner' }, accessClass: 'full',
      actionId: 'approval.request.decide', tokenEpoch: 0, requesterInvocation: 'credentials',
      execute: (input, context) => {
        expect(input).toEqual({ artifactId: currentArtifact.id, decision,
          serverIdentityId: 'srv_approval_home_a', originServerId: 'srv_approval_home_a' });
        const token = homes.findByServerUrl('https://provider-settings-account.test')?.token;
        if (!token) throw new Error('Expected the approving Account to be signed in');
        const approver = parseToken(token);
        expect(context.requesterAccountContext.token === createOtherComputerSignInTokenForTests(approver, 'machine-exact')).toBe(true);
        delivered = true;
        commitRemoteArtifact(remoteArtifact);
        return { status: decision === 'approve' ? 'executed' : 'rejected' };
      },
    });
    await account.publishMachines(account.serverId, [normalizePlainMachineRow(boundary.machine)]);
    const request = TargetActionApprovalRequestV1Schema.parse(JSON.parse(artifact.body));
    const settled = TargetActionApprovalRequestV1Schema.parse({ ...request,
      status: decision === 'approve' ? 'executed' : 'rejected', updatedAtMs: 3,
      decision: { kind: decision, decidedAtMs: 2 },
      ...(decision === 'approve' ? { execution: { executedAtMs: 3, ok: true, result: {} } } : {}),
    });
    remoteArtifact = { ...currentArtifact, header: buildTargetActionApprovalArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);

    await waitForHomeGovernance(() => {
      expect(screen.findByTestId(`approvals.${decision}`)).not.toBeNull();
      expect(screen.findByTestId(`approvals.${decision}`)?.props.disabled).toBe(false);
    });

    await screen.pressByTestIdAsync(`approvals.${decision}`);

    expect(delivered).toBe(true);
    expect(homes.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1);
    expect(daemonDecisions()).toEqual([]);
    expect(JSON.parse(homes.artifacts(account.serverId).readPlainBody(currentArtifact.id)!)).toMatchObject({
      status: settled.status, decision: { kind: decision },
    });
    expect(screen.findByTestId('approvals.actions')).toBeNull();
    expect(artifactWrites()).toHaveLength(0);
  });

  it('attributes the stored API-token plugin request to its API token', async () => {
    currentArtifact = await createApiTargetActionApprovalArtifact();
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId={currentArtifact.id} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('approvals.requester-title')).not.toBeNull());
    expect(readRenderedText(screen)).toContain(t('detailPages.approval.origin.api'));
    expect(readRenderedText(screen)).not.toContain(t('detailPages.approval.origin.system'));
    expect(screen.findByTestId('approvals.reject')).not.toBeNull();
  });

  it.each(['full', 'restricted'] as const)('lets a person whose Sessions run without their sign-in approve their own Ask on another Account\u2019s %s Machine only where Home lets it travel', async accessClass => {
    currentArtifact = await createApiTargetActionApprovalArtifact();
    await prepareApprovalFixture();
    const delivered: unknown[] = [];
    // Home answers `sessionStart: 'scoped'` for a post-quantum person on another person's Machine, Full included.
    const boundary = await answerExternalActionAccountForHome(homes, account.serverId, {
      machineId: 'machine-exact', custodian: { accountId: 'machine-owner-account', displayName: 'Owner' }, accessClass,
      sessionStart: 'scoped', actionId: 'approval.request.decide', tokenEpoch: 0, requesterInvocation: 'credentials',
      execute: input => {
        delivered.push(input);
        commitRemoteArtifact(remoteArtifact);
        return { status: 'executed' };
      },
    });
    await account.publishMachines(account.serverId, [normalizePlainMachineRow(boundary.machine)]);
    const request = TargetActionApprovalRequestV1Schema.parse(JSON.parse(currentArtifact.body));
    const settled = TargetActionApprovalRequestV1Schema.parse({ ...request, status: 'executed', updatedAtMs: 3,
      decision: { kind: 'approve', decidedAtMs: 2 }, execution: { executedAtMs: 3, ok: true, result: {} } });
    remoteArtifact = { ...currentArtifact, header: buildTargetActionApprovalArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(false));

    await screen.pressByTestIdAsync('approvals.approve');

    if (accessClass === 'full') {
      // Allow runs once, on the Machine that asked.
      expect(delivered).toHaveLength(1);
      expect(homes.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1);
      expect(JSON.parse(homes.artifacts(account.serverId).readPlainBody(currentArtifact.id)!)).toMatchObject({ status: 'executed' });
    } else {
      // Restricted keeps the person's sign-in off that Machine: nothing is sent and the Ask stays undecided.
      expect(delivered).toEqual([]);
      expect(homes.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(0);
      expect(JSON.parse(homes.artifacts(account.serverId).readPlainBody(currentArtifact.id)!)).toMatchObject({ status: 'open' });
    }
    expect(daemonDecisions()).toEqual([]);
    expect(artifactWrites()).toHaveLength(0);
  });

  it('routes an API target-action approval to its stamped daemon instead of mutating the Artifact locally', async () => {
    currentArtifact = await createApiTargetActionApprovalArtifact();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="target-api-artifact-1" />,
    );

    await screen.pressByTestIdAsync('approvals.approve');

    expectSignedTargetDecision('target-api-artifact-1', 'approve', TargetActionApprovalRequestV1Schema.parse(JSON.parse(currentArtifact.body)).executionOriginV1!.serverId);
    expect(artifactWrites()).toHaveLength(0);
    expect(clientExecutionEffects()).toHaveLength(0);
  });

  it('routes an API target-action rejection to its stamped daemon without executing client-side', async () => {
    currentArtifact = await createApiTargetActionApprovalArtifact();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="target-api-artifact-1" />,
    );

    await screen.pressByTestIdAsync('approvals.reject');

    expectSignedTargetDecision('target-api-artifact-1', 'reject', TargetActionApprovalRequestV1Schema.parse(JSON.parse(currentArtifact.body)).executionOriginV1!.serverId);
    expect(artifactWrites()).toHaveLength(0);
    expect(clientExecutionEffects()).toHaveLength(0);
  });

  it.each(['approval_stale', 'action_failed'] as const)('shows a recorded %s target refusal on the page instead of in an alert', async (errorCode) => {
    const alert = await observeApprovalFailureAlerts();
    currentArtifact = await createApiTargetActionApprovalArtifact();
    const request = TargetActionApprovalRequestV1Schema.parse({
      ...JSON.parse(currentArtifact.body), status: 'failed', updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 2, ok: false, errorCode, error: 'Current policy differs' },
    });
    const failedArtifact = { ...currentArtifact, header: buildTargetActionApprovalArtifactHeaderV1(request), body: JSON.stringify(request) };
    daemonReply = { ok: false, errorCode, error: 'Current policy differs' };
    remoteArtifact = failedArtifact;
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="target-api-artifact-1" />);
    await screen.pressByTestIdAsync('approvals.approve');

    await vi.waitFor(() => expect(approvalStatus(screen)).toBe(t('approvals.status.failed')));
    if (errorCode === 'approval_stale') expect(approvalItem(screen, 'approvals.status')?.props.subtitle).toBe(t('approvals.staleFailure'));
    expect(screen.findByTestId('approvals.execution-failure') === null).toBe(true);
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(screen.findByTestId('approvals.reject')).toBeNull();
    if (errorCode === 'action_failed') expect(screen.getTextContent()).toContain('Current policy differs');
    expect(alert).not.toHaveBeenCalled();
    expect(clientExecutionEffects()).toHaveLength(0);
    expect(artifactWrites()).toHaveLength(0);
  });

  it('discloses the settled contributed Action refusal from its stored receipt', async () => {
    const artifact = await createApiTargetActionApprovalArtifact();
    const request = TargetActionApprovalRequestV1Schema.parse({
      ...JSON.parse(artifact.body), status: 'failed', updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 2, ok: false, errorCode: 'approval_origin_unavailable', error: 'approval_origin_unavailable',
        requestId: 'contributed-effect-receipt', effectAttempted: false,
        failureCause: { phase: 'approval.origin.decide', errorClass: 'RpcError',
          errorCode: 'machine_offline', httpStatus: null } },
    });
    currentArtifact = { ...artifact, header: buildTargetActionApprovalArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifact.id} />);
    expect(approvalStatus(screen)).toBe(t('approvals.status.notRun'));
    await screen.pressByTestIdAsync('approvals.technical-details.header');
    expect(screen.getTextContent()).toContain('contributed-effect-receipt');
    expect(screen.getTextContent()).toContain('approval.origin.decide');
    expect(screen.getTextContent()).toContain('machine_offline');
    expect(screen.getTextContent()).toContain(t('approvals.failureTechnicalLabels.effectAttempted'));
    expect(screen.getTextContent()).toContain('false');
    await screen.unmount();
  });

  it('refreshes the target approval after exact-daemon replay so the decision UI reflects the durable result', async () => {
    currentArtifact = await createApiTargetActionApprovalArtifact();
    const refreshedRequest = TargetActionApprovalRequestV1Schema.parse({
      ...JSON.parse(currentArtifact.body),
      status: 'approved',
      updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2 },
    });
    remoteArtifact = {
      ...currentArtifact,
      header: buildTargetActionApprovalArtifactHeaderV1(refreshedRequest),
      body: JSON.stringify(refreshedRequest),
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="target-api-artifact-1" />,
    );

    await screen.pressByTestIdAsync('approvals.approve');

    expectSignedTargetDecision('target-api-artifact-1', 'approve', TargetActionApprovalRequestV1Schema.parse(JSON.parse(currentArtifact.body)).executionOriginV1!.serverId);
    expect(artifactReads('target-api-artifact-1').length).toBeGreaterThan(1);
    expect(approvalStatus(screen)).toBe(t('approvals.status.approved'));
    // The step is approved but has not run: the decision is spent, and the person can retry the step.
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(screen.findByTestId('approvals.reject')).toBeNull();
    expect(screen.findByTestId('approvals.retry')).not.toBeNull();
  });

  it('executes a signed API-host Account title approval in the approving app while preserving its immutable origin', async () => {
    currentArtifact = await createDaemonRoutedApprovalArtifact();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="daemon-approval-1" />,
    );
    const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
    const metadata = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
    for (const path of ['/v2/sessions/session-1', '/v2/sessions/session-1?accessProjectionVersion=1']) {
      homes.answer(account.serverId, path, { select: async (_input, request) => {
        const response = metadata.handle(request.url, request.init);
        if (!response) throw new Error('Expected Session metadata HTTP boundary');
        return { status: response.status, body: await response.json() };
      } });
    }

    expect(artifactWrites()).toHaveLength(0);
    await screen.pressByTestIdAsync('approvals.approve');

    await vi.waitFor(() => expect(JSON.parse(homes.artifacts(account.serverId).readPlainBody('daemon-approval-1')!).status)
      .toBe('executed'), { timeout: 5_000 });
    const settled = JSON.parse(homes.artifacts(account.serverId).readPlainBody('daemon-approval-1')!);
    expect(settled, JSON.stringify(settled.execution)).toMatchObject({
      status: 'executed', execution: { ok: true, result: { sessionId: 'session-1', title: 'Current title' } },
      executionOriginV1: JSON.parse(currentArtifact.body).executionOriginV1,
    });
    const persisted = await metadata.handle('https://home.test/v2/sessions/session-1')!.json();
    expect(persisted.session.displayProjectionV1.shared).toMatchObject({
      t: 'plain', v: { display: { summaryText: 'Current title' } },
    });
    const writes = artifactWrites();
    const transitions = writes.map((_, index) => {
      const written = decodedArtifactWrite(index).body;
      return { status: written.status, decision: written.decision?.kind, executed: written.execution?.ok };
    });
    // The approval and its claim are one write, so no other host can take an approved request in between.
    expect(transitions).toEqual([
      { status: 'executing', decision: 'approve', executed: undefined },
      { status: 'executed', decision: 'approve', executed: true },
    ]);
    expect(homes.requestsFor('/v1/actions/approval.request.decide')).toEqual([]);
    expect(rpcRequests).toEqual([]);
  });

  it('refuses a signed API-host Account title approval whose reviewed input was changed', async () => {
    const artifact = await createDaemonRoutedApprovalArtifact();
    const original = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
    const changed = ApprovalRequestV2Schema.parse({ ...original,
      actionArgs: { sessionId: 'session-1', title: 'Unreviewed title' } });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(changed), body: JSON.stringify(changed) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="daemon-approval-1" />);

    await screen.pressByTestIdAsync('approvals.approve');

    const stored = ApprovalRequestV2Schema.parse(JSON.parse(homes.artifacts(account.serverId).readPlainBody('daemon-approval-1')!));
    expect(stored).toMatchObject({
      status: 'failed', executionOriginV1: original.executionOriginV1,
      execution: { ok: false, errorCode: 'approval_stale', effectAttempted: false, details: { reason: 'credential_changed' } },
    });
    expect(artifactWrites()).toHaveLength(2);
    expect(approvalStatus(screen)).toBe(t('approvals.status.notRun'));
    expect(homes.requestsFor('/v2/sessions/session-1').filter(request => request.input !== null)).toEqual([]);
    expect(clientExecutionEffects()).toEqual([]);
    const { Modal } = await import('@/modal');
    expect(Modal.alert).not.toHaveBeenCalled();
  });

  it('routes a signed Session stop approval through this device profile to its exact daemon', async () => {
    currentArtifact = await createDaemonRoutedApprovalArtifact('session.stop');
    const origin = ApprovalRequestV2Schema.parse(JSON.parse(currentArtifact.body)).executionOriginV1;
    settleApprovalAtDaemon(currentArtifact);
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="daemon-approval-1" />);

    await screen.pressByTestIdAsync('approvals.approve');

    const decisions = homes.requestsFor('/v1/actions/approval.request.decide');
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ serverId: account.serverId, input: {
      target: { kind: 'machine', machineId: 'machine-exact' },
      input: { artifactId: 'daemon-approval-1', decision: 'approve', serverIdentityId: 'srv_approval_home_a',
        originServerId: origin.serverId },
    } });
    expect(JSON.parse(homes.artifacts(account.serverId).readPlainBody('daemon-approval-1')!)).toMatchObject({
      status: 'approved', executionOriginV1: origin,
    });
    expect(artifactWrites()).toEqual([]);
    expect(rpcRequests).toEqual([]);
  });

  it('shows the original execution surface and exact Home without exposing principal credentials', async () => {
    currentArtifact = await createDaemonRoutedApprovalArtifact();
    // The producing host had its Session; this receiver knows only its Home.
    sessionFixturesByServerId = { ...sessionFixturesByServerId, 'ui-A': {} };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="daemon-approval-1" />,
    );

    expect(readRenderedText(screen)).toContain(t('detailPages.approval.origin.api'));
    // The Home has no name of its own, but this device is signed in to it: the sentence names it.
    await vi.waitFor(() => expect(readRenderedText(screen)).toContain(
      t('detailPages.approval.sessionOnHome', { home: 'Provider settings' }),
    ), { timeout: 5_000 });
    expect(readRenderedText(screen)).not.toContain('principal-1');
    expect(readRenderedText(screen)).not.toContain('credential-1');
  });

  it('names the asking Home and the Action as a person knows them, not by raw ids', async () => {
    approvalHomeFixture = {
      kind: 'resolved',
      serverIdentityId: 'srv_approval_home_a',
      profile: {
        id: 'ui-A',
        serverIdentityId: 'srv_approval_home_a',
        name: 'Studio Mac',
      },
    };
    currentArtifact = await createDaemonRoutedApprovalArtifact();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="daemon-approval-1" />,
    );

    const requestedBy = screen.findAll(
      (node: any) => node.props?.homeName !== undefined,
    )[0];
    expect(requestedBy?.props.homeName).toBe('Studio Mac');
    // The built-in Action reads by its title; its raw id is not copy.
    expect(
      String(approvalItem(screen, 'approvals.action')?.props.subtitle ?? ''),
    ).not.toContain('session.title.set');
  });

  it('titles an older request without its raw session id and names the sessions its details point at', async () => {
    sessionFixturesByServerId = {
      ...sessionFixturesByServerId,
      'ui-A': {
        'session-1': createSessionFixture({
          id: 'session-1',
          metadata: {
            name: 'Child A',
            path: '/Users/leeroy/repo',
            host: 'tester.local',
          },
        }),
        'session-lead': createSessionFixture({
          id: 'session-lead',
          metadata: {
            name: 'Lead session',
            path: '/Users/leeroy/repo',
            host: 'tester.local',
          },
        }),
      },
    };
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'session.manager.set',
      actionArgs: {
        sessionId: 'session-1',
        managerSessionId: 'session-lead',
        expectedManagerSessionId: null,
      },
      summary: 'Set Session manager — session-1',
    });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    // One title rule with the Inbox row: no raw id, and the Action row does not repeat it.
    const details = readRenderedText(screen);
    expect(details).toContain('Set Session manager');
    expect(details).not.toContain('— session-1');
    expect(screen.findByTestId('approvals.action')).toBeNull();
    expect(details, details).not.toContain('session-lead');
    expect(details).toContain('Lead session');
    expect(details).toContain('Child A');
    expect(details).not.toContain('null to detach');
  });

  it('says who asked in words: a session this device does not have reads by where it lives, the origin is never a raw enum, and the Home is never its address', async () => {
    approvalHomeFixture = {
      kind: 'resolved',
      serverIdentityId: 'srv_approval_home_a',
      profile: {
        id: 'ui-A',
        serverIdentityId: 'srv_approval_home_a',
        name: 'happier-agent-qa-orc.localhost:3021',
        serverUrl: 'http://happier-agent-qa-orc.localhost:3021',
      },
    };
    // No session fixture for ui-A: the asking session is not on this device.
    sessionFixturesByServerId = { ...sessionFixturesByServerId, 'ui-A': {} };
    currentArtifact = await createDaemonRoutedApprovalArtifact();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="daemon-approval-1" />,
    );

    // The requester line holds a placeholder until the asking Session has been looked up.
    await vi.waitFor(() => expect(screen.findByTestId('approvals.requester-title')).not.toBeNull(), { timeout: 5_000 });
    const text = readRenderedText(screen);
    // The Home has no name of its own but is this device's Home: the session is on "this Home", never "on <address>"
    // and never "not on this device".
    expect(text).toContain(t('detailPages.approval.sessionOnHome', { home: t('settingsAccount.thisHome') }));
    expect(text).not.toContain(t('detailPages.approval.sessionElsewhere'));
    expect(text).not.toContain('localhost:3021');
    expect(text).toContain(t('detailPages.approval.origin.api'));
    expect(
      String(screen.findByTestId('approvals.requester-origin')?.props.children),
    ).not.toBe('api');
    // The Details row names the unknown session the same way, never by its id.
    expect(text).not.toContain('session-1');
  });

  it('fails closed when the original Home is removed and a different Home is available', async () => {
    currentArtifact = await createDaemonRoutedApprovalArtifact();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="daemon-approval-1" />,
    );
    const { getServerProfileById, removeServerProfile, resolveServerProfileForPortableIdentity } =
      await import('@/sync/domains/server/serverProfiles');
    const source = getServerProfileById(account.serverId);
    if (!source) throw new Error('Expected the original approval Home');
    await homes.addHome({ name: 'Another Home', serverUrl: 'https://other-approval-home.test',
      serverIdentityId: 'srv_approval_home_b', accountId: 'account-1', currentAccount: true, active: false });
    await act(async () => { await removeServerProfile(source.id); });
    expect(resolveServerProfileForPortableIdentity('srv_approval_home_a').kind).toBe('missing');
    expect(resolveServerProfileForPortableIdentity('srv_approval_home_b').kind).toBe('resolved');

    expect(daemonDecisions()).toHaveLength(0);
    expect(clientExecutionEffects()).toHaveLength(0);
    expect(artifactWrites()).toHaveLength(0);
    // Losing the Artifact's Home retires its reader as well as its decision route.
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(screen.findByTestId('approvals.reject')).toBeNull();
    expect(screen.findByTestId('approvals.retry')).not.toBeNull();
    expect(readRenderedText(screen)).toContain(t('actionConfirmations.homeUnavailable'));
  });

  it('explains how to recover when the deep-linked Home is unavailable before the Artifact can load', async () => {
    currentArtifact = await createDaemonRoutedApprovalArtifact();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen
        artifactId="daemon-approval-1"
        serverId="srv_missing_approval_home"
      />,
    );

    expect(readRenderedText(screen)).toContain(
      t('actionConfirmations.homeUnavailable'),
    );
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(screen.findByTestId('approvals.reject')).toBeNull();
  });

  it('refreshes the durable result without local fallback when exact-daemon replay records approval_stale', async () => {
    currentArtifact = await createDaemonRoutedApprovalArtifact('session.stop');
    const request = ApprovalRequestV2Schema.parse(JSON.parse(currentArtifact.body));
    const settledAtMs = request.updatedAtMs + 1;
    const failed = ApprovalRequestV2Schema.parse({ ...request, status: 'failed', updatedAtMs: settledAtMs,
      ...approvedFixtureLifecycle(currentArtifact.body, settledAtMs),
      execution: { executedAtMs: settledAtMs, ok: false, errorCode: 'approval_stale' } });
    remoteArtifact = { ...currentArtifact, header: buildApprovalRequestArtifactHeaderV1(failed), body: JSON.stringify(failed) };
    daemonReply = {
      ok: true,
      result: {
        status: 'failed',
        execution: failed.execution,
      },
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="daemon-approval-1" />,
    );

    await screen.pressByTestIdAsync('approvals.approve');

    expect(homes.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1);
    expect(artifactWrites()).toEqual([]);
    expect(rpcRequests).toEqual([]);
    expect(artifactReads('daemon-approval-1').length).toBeGreaterThan(1);
    expect(approvalStatus(screen)).toBe(t('approvals.status.failed'));
    expect(screen.findByTestId('approvals.approve')).toBeNull();
  });

  it('does not fall back to the UI executor when the exact approval daemon is unavailable', async () => {
    currentArtifact = await createDaemonRoutedApprovalArtifact('session.stop');
    daemonError = Object.assign(new Error('Machine RPC target unavailable'), {
        code: 'MACHINE_RPC_TARGET_UNAVAILABLE',
      });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="daemon-approval-1" />,
    );

    await screen.pressByTestIdAsync('approvals.approve');

    expect(homes.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1);
    expect(artifactWrites()).toEqual([]);
    const request = ApprovalRequestV2Schema.parse(JSON.parse(homes.artifacts(account.serverId).readPlainBody('daemon-approval-1')!));
    expect(request.status).toBe('open');
    expect(request.decision).toBeUndefined();
    expect(request.execution).toBeUndefined();
    expect(rpcRequests).toEqual([]);
  });

  it('shows the authoritative execution failure reason for a terminal target action approval', async () => {
    const targetApproval = createTargetActionApprovalArtifact();
    currentArtifact = {
      ...targetApproval,
      header: {
        ...targetApproval.header,
        approvalStatus: 'failed',
      },
      body: JSON.stringify({
        ...JSON.parse(targetApproval.body),
        status: 'failed',
        updatedAtMs: 2,
        decision: { kind: 'approve', decidedAtMs: 2 },
        execution: {
          executedAtMs: 3,
          ok: false,
          errorCode: 'machine_offline',
          error: 'The selected machine is offline.',
        },
      }),
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="target-artifact-1" />,
    );

    expect(readRenderedText(screen)).toContain(
      'The selected machine is offline.',
    );
    expect(screen.findByTestId('approvals.execution-failure') === null).toBe(true);
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(screen.findByTestId('approvals.reject')).toBeNull();
  });

  it('fails closed when a target header is paired with a built-in body', async () => {
    currentArtifact = {
      ...createApprovalArtifact(),
      id: 'target-artifact-1',
      header: createTargetActionApprovalArtifact().header,
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="target-artifact-1" />,
    );

    expect(readRenderedText(screen)).toContain(t('approvals.loadError'));
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(clientExecutionEffects()).toHaveLength(0);
    expect(artifactWrites()).toHaveLength(0);
  });

  it('reloads the authoritative artifact after a decision version conflict', async () => {
    currentArtifact = createTargetActionApprovalArtifact();
    const authoritative = {
      ...createTargetActionApprovalArtifact(),
      header: {
        ...createTargetActionApprovalArtifact().header,
        approvalStatus: 'approved',
      },
      body: JSON.stringify({
        ...JSON.parse(createTargetActionApprovalArtifact().body),
        status: 'approved',
        updatedAtMs: 2,
        decision: { kind: 'approve', decidedAtMs: 2 },
      }),
    };
    beforeArtifactUpdate = async () => { commitRemoteArtifact(authoritative); };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="target-artifact-1" />,
    );

    await screen.pressByTestIdAsync('approvals.approve');

    expect(artifactReads('target-artifact-1').length).toBeGreaterThan(1);
    const receiptBody = storage.getState().artifacts['target-artifact-1']?.body;
    if (typeof receiptBody !== 'string') throw new Error('Expected the inline receipt body');
    const { settleTargetActionApprovalReplayInputs } = await import('@happier-dev/protocol/approvals/targetActionApprovalRequestTransition');
    const settled = settleTargetActionApprovalReplayInputs(TargetActionApprovalRequestV1Schema.parse(JSON.parse(authoritative.body)), 'failed');
    expect(JSON.parse(receiptBody)).toMatchObject({ ...settled, status: 'failed', updatedAtMs: expect.any(Number),
      execution: { ok: false, effectAttempted: false, errorCode: 'approval_origin_unavailable',
        details: { reason: 'live_invocation_unavailable' } } });
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(clientExecutionEffects()).toHaveLength(0);
  });

  it('writes exact reject and cancel transitions without executing client-side', async () => {
    currentArtifact = createTargetActionApprovalArtifact();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const rejectScreen = await renderScreen(
      <ApprovalDetailScreen artifactId="target-artifact-1" />,
    );
    await rejectScreen.pressByTestIdAsync('approvals.reject');
    expect(
      decodedArtifactWrite().body,
    ).toMatchObject({
      status: 'rejected',
      decision: { kind: 'reject' },
    });

    // An Agent asked, so the person answers it: Deny is the one way to say no, with no Cancel request beside it.
    currentArtifact = { ...createTargetActionApprovalArtifact(), id: 'target-cancel-artifact-1' };
    const cancelScreen = await renderScreen(
      <ApprovalDetailScreen artifactId="target-cancel-artifact-1" />,
    );
    expect(cancelScreen.findByTestId('approvals.reject')).not.toBeNull();
    expect(cancelScreen.findByTestId('approvals.cancel')).toBeNull();
    expect(clientExecutionEffects()).toHaveLength(0);
  });

  it.each([
    { role: 'the person asked in the app', surface: 'ui', authority: 'present_user',
      offered: 'approvals.cancel', absent: 'approvals.reject', label: 'approvals.cancelRequest' },
    { role: 'an Agent asked the person', surface: 'agent', authority: 'account_automation',
      offered: 'approvals.reject', absent: 'approvals.cancel', label: 'common.decline' },
  ] as const)('shows Needs your approval and an outlined secondary when $role', async ({ surface, authority, offered, absent, label }) => {
    await prepareApprovalFixture();
    const request = ApprovalRequestV2Schema.parse({
      v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: surface === 'ui' ? { surface: 'system' } : { surface: 'agent', agentId: 'claude' }, requestedSurface: surface,
      actionId: 'deployments.domains.remove', summary: 'Remove deployment domain',
      executionOriginV1: { v: 1, authority, surface, caller: { kind: 'host' },
        serverId: account.serverId, accountId: 'account-1', machineId: 'machine-target',
        actionId: 'deployments.domains.remove', requestId: 'remove-domain' },
      actionArgs: { serverId: account.serverId, environmentId: 'environment', domainId: 'domain',
        expectedRevision: 1, expectedDomainRevision: 1, requestKey: 'remove-domain' },
    });
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} />);
    await vi.waitFor(() => expect(screen.findByTestId(offered)).not.toBeNull());
    expect(approvalStatus(screen)).toBe(t('inbox.work.rows.approvalNeeded'));
    expect(screen.findByTestId('approvals.approve')).not.toBeNull();
    expect(decisionButton(screen, offered)?.props).toMatchObject({ title: t(label), display: 'secondary' });
    expect(screen.findByTestId(absent)).toBeNull();
  });

  it('guards same-frame duplicate decisions and removes controls for terminal artifacts', async () => {
    currentArtifact = createTargetActionApprovalArtifact();
    let release!: () => void;
    beforeArtifactUpdate = async () =>
        await new Promise<void>((resolve) => {
          release = resolve;
        });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="target-artifact-1" />,
    );
    const approve = screen.findByTestId('approvals.approve');
    expect(approve).not.toBeNull();
    await act(async () => {
      approve!.props.onPress();
      approve!.props.onPress();
      await vi.waitFor(() => expect(artifactWrites()).toHaveLength(1));
    });
    expect(artifactWrites()).toHaveLength(1);
    await act(async () => release());

    currentArtifact = {
      ...createTargetActionApprovalArtifact(),
      header: {
        ...createTargetActionApprovalArtifact().header,
        approvalStatus: 'approved',
      },
      body: JSON.stringify({
        ...JSON.parse(createTargetActionApprovalArtifact().body),
        status: 'approved',
        updatedAtMs: 2,
        decision: { kind: 'approve', decidedAtMs: 2 },
      }),
    };
    const terminal = await renderScreen(
      <ApprovalDetailScreen artifactId="target-artifact-1" />,
    );
    expect(terminal.findByTestId('approvals.approve')).toBeNull();
    expect(terminal.findByTestId('approvals.reject')).toBeNull();
    expect(terminal.findByTestId('approvals.cancel')).toBeNull();
  });

  it('provides explicit accessible labels for all target decision controls', async () => {
    currentArtifact = createTargetActionApprovalArtifact();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="target-artifact-1" />,
    );

    expect(
      screen.findByTestId('approvals.approve')?.props.accessibilityLabel,
    ).toBe(t('approvals.approve'));
    expect(
      screen.findByTestId('approvals.reject')?.props.accessibilityLabel,
    ).toBe(t('common.decline'));
  });

  it('shows both target replacement and exact-mirror deletion in one handoff approval that names both endpoints', async () => {
    currentArtifact = createHandoffApprovalArtifact({
      mode: 'mirror_exactly',
      consequences: [
        'replace_nonempty_workspace_target',
        'delete_target_only_files_during_exact_mirror',
      ],
    });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );
    // The requester line holds a placeholder until its exact-Home reading settles.
    await waitForHomeGovernance(() => expect(screen.findByTestId('approvals.requester-title')).not.toBeNull());
    expect(
      screen.findByTestId('approvals.handoff-target-consequences'),
    ).not.toBeNull();
    const text = readRenderedText(screen);
    const destination = { machine: 'Studio laptop', path: '/workspace/target' };
    expect(text).toContain(t('sessionHandoff.targetApproval.replaceTarget', destination));
    expect(text).toContain(t('sessionHandoff.targetApproval.exactMirror', destination));
    // The confirmation must name where the workspace comes from and where it lands.
    expect(text).toContain(t('sessionHandoff.targetApproval.sourceLabel'));
    expect(text).toContain(t('sessionHandoff.targetApproval.destinationLabel'));
    expect(text).toContain('Rebound workstation');
    expect(text).toContain('~/repo');
    expect(text).toContain('Studio laptop');
    expect(text).toContain('/workspace/target');
    // The chosen sync mode is read from the persisted action arguments.
    expect(text).toContain(t('sessionHandoff.targetApproval.modeLabel'));
    expect(text).toContain(t('workspaceSync.mode.mirrorExactly'));
    // Read the real button's public props, not a nested platform host node.
    // The exact-mirror consequence replaces the generic decision label.
    const approve = decisionButton(screen, 'approvals.approve');
    expect(approve?.props.title).toBe(
      t('sessionHandoff.targetApproval.decision.mirrorAndAllowRemovals'),
    );
    expect(approve?.props.accessibilityLabel).toBe(
      t('sessionHandoff.targetApproval.decision.mirrorAndAllowRemovals'),
    );
    expect(
      screen.findAllByTestId('approvals.handoff-target-consequences'),
    ).toHaveLength(1);
  });

  it('resolves an agent Computer target through Account Actions with automation authority and Session context intact', async () => {
    await prepareComputerAgentFixture();
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const result = await createDefaultActionExecutor().execute('computer.target.get', { machineId: 'machine-2' }, {
      serverId: account.serverId, surface: 'agent', authority: 'account_automation',
      actionCaller: { kind: 'host' },
      defaultSessionId: 'session-1', defaultSessionMachineId: 'machine-2', actionRequestId: 'computer-agent-target',
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { sourceId: 'computer:1',
      selectedTarget: { kind: 'window', displayId: ':77', pid: 123, windowId: 456 } } });
  });

  it('says what a computer input sends, and where, from the computer owner’s display facts', async () => {
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'computer.input',
      sourceSessionId: 'session-1',
      actionArgs: {
        machineId: 'machine-2',
        captureId: 'capture_1',
        operation: { kind: 'type', text: 'ana@lumen.dev' },
      },
      summary: 'Type the QA user email',
      // Host-resolved by the computer owner (W7); the agent's arguments carry no target.
      preview: {
        computerApprovalDisplay: {
          machineDisplayName: 'Workstation one',
          requiresTargetSelection: false,
          target: { kind: 'window', title: 'Sign in to Lumen' },
        },
      },
    });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );
    expect(screen.findByTestId('approvals.computer-action')).not.toBeNull();
    expect(ApprovalRequestV2Schema.parse(JSON.parse(currentArtifact.body)).executionOriginV1).toMatchObject({
      actionId: 'computer.input', authority: 'account_automation', surface: 'agent',
      caller: { kind: 'host' }, target: { kind: 'machine', machineId: 'machine-2' },
    });
    const text = readRenderedText(screen);
    expect(text).toContain('ana@lumen.dev');
    // This suite's `t` drops params, so read what the page handed the card.
    const card = screen.tree.root.findAll(
      (node) => node.props?.presentation?.machineName === 'Workstation one',
    );
    expect(card.length).toBeGreaterThan(0);
    expect(card[0]!.props.presentation.act).toBe('type');
    expect(card[0]!.props.presentation.target).toEqual({
      kind: 'window',
      title: 'Sign in to Lumen',
    });
  });

  it.each(['see', 'use'] as const)('lets an agent’s window request for %s be approved with see access from the picker', async access => {
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'computer.target.select', sourceSessionId: 'session-1',
      actionArgs: { machineId: 'machine-2', requestedTarget: 'Lumen', access }, summary: 'Share a window',
      preview: { computerApprovalDisplay: { machineDisplayName: 'Workstation one', requiresTargetSelection: true } },
    });
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.show).mockClear();
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    await vi.waitFor(() => expect(screen.findByTestId('approvals.approve')).not.toBeNull());
    // The page binds its Account a moment after its first render.
    await vi.waitFor(async () => {
      await screen.pressByTestIdAsync('approvals.approve');
      expect(Modal.show).toHaveBeenCalledTimes(1);
    });
    // The open picker, closed without a Share, has answered nothing.
    expect(homes.requestsFor('/v1/actions/approval.request.decide')).toEqual([]);
    const picker = vi.mocked(Modal.show<typeof ComputerTargetPickerModal>).mock.calls[0]![0].props;
    if (!picker || !('onChosen' in picker) || !picker.onChosen) throw new Error('Expected the window picker of a request');
    expect(picker.maxAccess).toBe(access);
    const { onChosen } = picker;
    const target = { kind: 'window', displayId: ':77', pid: 123, windowId: 456 } as const;
    await act(async () => { onChosen({ target, title: 'Sign in to Lumen' }, 'see'); });
    await vi.waitFor(() => expect(homes.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1));
    expect(homes.requestsFor('/v1/actions/approval.request.decide')[0]).toMatchObject({ input: { input: { artifactId: 'artifact-1',
      decision: 'approve', narrowedInput: { machineId: 'machine-2', requestedTarget: 'Lumen', target, access: 'see' } } } });
    expect(Modal.show).toHaveBeenCalledTimes(1);
  });

  it('opens the picker from Approve for an unselected Computer click without answering the click', async () => {
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'computer.input', sourceSessionId: 'session-1',
      actionArgs: { machineId: 'machine-2', captureId: 'capture_1', operation: { kind: 'click', x: 412, y: 318 } },
      summary: 'Click Sign in',
      preview: { computerApprovalDisplay: { machineDisplayName: 'Workstation one', requiresTargetSelection: true } },
    });
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.show).mockClear();
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    await vi.waitFor(async () => {
      await screen.pressByTestIdAsync('approvals.approve');
      expect(Modal.show).toHaveBeenCalledTimes(1);
    });
    await act(async () => { Modal.hide(vi.mocked(Modal.show).mock.results[0]!.value); });
    expect(homes.requestsFor('/v1/actions/approval.request.decide')).toEqual([]);
    expect(screen.findByTestId('approvals.approve')).not.toBeNull();
    vi.mocked(Modal.show).mockClear();
    await screen.pressByTestIdAsync('approvals.approve');
    const picker = vi.mocked(Modal.show<typeof ComputerTargetPickerModal>).mock.calls[0]![0].props;
    if (!picker) throw new Error('Expected the Computer picker');
    await act(async () => { picker.onSelected({ consentGranted: true, approvalDisplay: { machineDisplayName: 'Workstation one',
      requiresTargetSelection: false, target: { kind: 'window', title: 'Sign in to Lumen' } } }); });
    expect(homes.requestsFor('/v1/actions/approval.request.decide')).toEqual([]);
  });

  it('asks a first Computer click as the act itself, with the card as its only facts (lab computer CSp)', async () => {
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'computer.input',
      sourceSessionId: 'session-1',
      actionArgs: { machineId: 'machine-2', captureId: 'capture_1', operation: { kind: 'click', x: 412, y: 318 } },
      summary: 'Click Sign in',
      preview: { computerApprovalDisplay: {
        machineDisplayName: 'Workstation one', requiresTargetSelection: false, appName: 'Safari',
        target: { kind: 'window', title: 'Sign in to Lumen' },
      } },
    });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    expect(screen.findByTestId('approvals.computer-action')).not.toBeNull();
    const header = screen.tree.root.findAll((node) => node.props?.testID === 'approvals.header' && node.props?.title !== undefined);
    // One act line: the page asks "Click in {target}?" and the card does not repeat it.
    const actLine = t('computerUse.approval.actIn', {
      act: t('computerUse.approval.act.click'), target: 'Sign in to Lumen',
    });
    expect(header[0]!.props.title).toBe(actLine);
    expect(readRenderedText(screen).split(actLine)).toHaveLength(2);
    // The card already says what, where and the consequence; the raw operands are not a second list.
    expect(screen.findByTestId('approvals.fields-table')).toBeNull();
    // Nor does the Action's agent-facing description lead the request.
    expect(screen.findByTestId('approvals.preview')).toBeNull();
  });

  it('shows the picture an executed capture produced, on the page that says it ran', async () => {
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'computer.capture',
      sourceSessionId: 'session-1',
      actionArgs: { machineId: 'machine-2' },
      summary: 'Capture computer target',
      preview: { computerApprovalDisplay: {
        machineDisplayName: 'Workstation one', requiresTargetSelection: false, target: { kind: 'display', title: 'primary' },
      } },
      executedResult: {
        target: { kind: 'display', displayId: ':0' }, sourceId: 'computer:1', provider: 'agent-desktop', status: 'captured',
        captureId: 'capture_1',
        geometry: { captureWidth: 1280, captureHeight: 1024, nativeWidth: 1280, nativeHeight: 1024, originX: 0, originY: 0, scaleX: 1, scaleY: 1,
          crop: { x: 0, y: 0, width: 1280, height: 1024 } },
        media: { mediaId: 'media_1', mediaKind: 'image', width: 1280, height: 1024, sizeBytes: 21353,
          file: { sessionId: 'session-1', storage: 'session', path: '.happier/media/capture.png', sha256: 'a'.repeat(64), mimeType: 'image/png' } },
      },
    });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    expect(screen.findByTestId('approvals.computer-action')).not.toBeNull();
    expect(screen.tree.root.findAll((node) => typeof node.props?.testID === 'string'
      && node.props.testID.startsWith('approvals.computer-action-crop')).length).toBeGreaterThan(0);
  });

  it('shows why an executed Settings restore did not change the current settings', async () => {
    const anchor = ACCOUNT_SETTINGS.settings.settingsHistory.anchor;
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'settings.invoke',
      actionArgs: {
        anchor,
        input: { kind: 'account_settings_history_restore', historyVersion: 2, expectedSettingsVersion: 3 },
      },
      summary: 'Restore Account Settings',
      executedResult: { anchor, status: 'completed', value: { status: 'conflict', currentSettingsVersion: 4 } },
    });
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    expect(readRenderedText(screen)).toContain(t('settingsAccount.history.conflictBody', { currentVersion: '4' }));
  });

  it('keeps a settled Computer ask to its card, without a second facts list of raw operands', async () => {
    // Keep the actual Computer producer's origin bound to this settled request.
    const artifact = await createBuiltInApprovalArtifact({ actionId: 'computer.input', sourceSessionId: 'session-1',
      actionArgs: { machineId: 'machine-2', captureId: 'capture_1', operation: { kind: 'click', x: 640, y: 400 } }, summary: 'Click' });
    const open = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
    const settled = ApprovalRequestV2Schema.parse({ ...open,
      // The stored summary is the Action's agent-facing description (the executor's fallback).
      preview: { summary: 'Send click input against a current capture. Delivery alone does not prove the effect.', computerApprovalDisplay: {
        machineDisplayName: 'Workstation one', requiresTargetSelection: false,
        target: { kind: 'display', title: 'primary' },
      } },
      status: 'rejected', updatedAtMs: 3, decision: { kind: 'reject', decidedAtMs: 2 } });
    currentArtifact = { ...artifact, body: JSON.stringify(settled), header: buildApprovalRequestArtifactHeaderV1(settled) };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    expect(screen.findByTestId('approvals.computer-action')).not.toBeNull();
    expect(screen.findByTestId('approvals.fields-table')).toBeNull();
    expect(screen.findByTestId('approvals.preview')).toBeNull();
    const text = readRenderedText(screen);
    expect(text).not.toContain('capture_1');
    expect(text).not.toContain('640');
    // A display reads as the screen, never its display id.
    expect(text).not.toContain('primary');
    const header = screen.tree.root.findAll((node) => node.props?.testID === 'approvals.header' && node.props?.title !== undefined);
    expect(header[0]!.props.title).toBe(t('computerUse.approval.actOnScreen', { act: t('computerUse.approval.act.click') }));
  });

  it('names both endpoints and uses a consequence-specific decision for an ordinary non-empty replacement', async () => {
    currentArtifact = createHandoffApprovalArtifact({
      mode: 'keep_synced',
      consequences: ['replace_nonempty_workspace_target'],
    });
    delete machineFixtures['machine-target'];
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );
    // The requester line holds a placeholder until its exact-Home reading settles.
    await waitForHomeGovernance(() => expect(screen.findByTestId('approvals.requester-title')).not.toBeNull());

    const text = readRenderedText(screen);
    const destination = { machine: 'Studio laptop', path: '/workspace/target' };
    expect(text).toContain(t('sessionHandoff.targetApproval.replaceSameNames', destination));
    expect(text).not.toContain(t('sessionHandoff.targetApproval.exactMirror', destination));
    expect(text).toContain('machine-target');
    expect(text).toContain('~/repo');
    expect(text).toContain('Studio laptop');
    expect(text).toContain('/workspace/target');
    expect(text).toContain(t('workspaceSync.mode.keepSynced'));
    expect(decisionButton(screen, 'approvals.approve')?.props.title).toBe(
      t('sessionHandoff.targetApproval.decision.replaceDestination'),
    );
  });

  it('says for a two-way link that files of the destination are also copied to the source', async () => {
    currentArtifact = createHandoffApprovalArtifact({
      mode: 'keep_both_in_sync',
      consequences: ['replace_nonempty_workspace_target'],
    });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    // The source machine is named once the requester's exact-Home reading settles.
    await waitForHomeGovernance(() => expect(screen.findByTestId('approvals.requester-title')).not.toBeNull());

    const text = readRenderedText(screen);
    expect(text).toContain(t('sessionHandoff.targetApproval.replaceSameNames', { machine: 'Studio laptop', path: '/workspace/target' }));
    expect(text).toContain(t('sessionHandoff.targetApproval.copyBack', { machine: 'Rebound workstation' }));
  });

  it('names the copy-once mode from the persisted action arguments without implying mirror deletions', async () => {
    currentArtifact = createHandoffApprovalArtifact({
      mode: 'copy_once',
      consequences: ['replace_nonempty_workspace_target'],
    });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    const text = readRenderedText(screen);
    expect(text).toContain(t('sessionHandoff.targetApproval.modeLabel'));
    expect(text).toContain(t('workspaceSync.mode.copyOnce'));
    expect(text).not.toContain(t('workspaceSync.mode.mirrorExactly'));
    const destination = { machine: 'Studio laptop', path: '/workspace/target' };
    expect(text).toContain(t('sessionHandoff.targetApproval.replaceSameNames', destination));
    expect(text).not.toContain(t('sessionHandoff.targetApproval.exactMirror', destination));
    expect(decisionButton(screen, 'approvals.approve')?.props.title).toBe(
      t('sessionHandoff.targetApproval.decision.replaceDestination'),
    );
    // A consequence-bearing label is never truncated: it wraps to whatever the
    // narrow width, large text size or translation needs.
    expect(
      decisionButton(screen, 'approvals.approve')?.props.titleNumberOfLines,
    ).toBe('complete');
    expect(
      decisionButton(screen, 'approvals.reject')?.props.titleNumberOfLines,
    ).toBe('complete');
  });

  it('renders requester, session context, and structured action details', async () => {
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );
    // The requester line holds a placeholder until its exact-Home reading settles.
    await waitForHomeGovernance(() => expect(screen.findByTestId('approvals.requester-title')).not.toBeNull());

    const text = readRenderedText(screen);
    expect(text).toContain('Approve answering the user');
    expect(text).toContain('Answer the question');
    expect(text).toContain('Repo session');
    expect(text).toContain('Rebound workstation');
    expect(text).toContain('~/repo');
    // Requester chrome uses the Agent's product name, not its routing id.
    expect(text).toContain('Codex');
    expect(text).toContain('Agent wants to answer the pending question');
    expect(text).toContain('Continue?');
    expect(text).toContain('Yes');
  });

  it('shortens the requester folder using its Machine home when the Session has no home directory', async () => {
    sessionFixtures['session-1'] = createSessionFixture({ id: 'session-1', metadata: {
      name: 'Repo session', host: 'tester.local', machineId: 'machine-target', path: '/Users/tester/repo',
    } });
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    await waitForHomeGovernance(() => expect(readRenderedText(screen)).toContain('~/repo'));
    expect(readRenderedText(screen)).not.toContain('/Users/tester/repo');
  });

  it.each(['file', 'missing'] as const)('shows the consequence when the reviewed Sync source is %s', async (kind) => {
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'workspace.sync.conflict.resolve',
      summary: 'Resolve src/tool',
      actionArgs: {
        strategy: 'use_source',
        controllerMachineId: 'machine-exact',
        hubWorkspaceRefId: 'workspace-a',
        path: 'src/tool',
        source: {
          workspaceRefId: 'workspace-c',
          expected: kind === 'missing' ? { kind } : {
            kind,
            digest: 'a'.repeat(40),
            executable: true,
            size: 12,
          },
        },
        targets: [
          {
            workspaceRefId: 'workspace-b',
            expected: {
              kind: 'file',
              digest: 'b'.repeat(40),
              executable: false,
              size: 12,
            },
          },
        ],
        relationshipIds: ['a-b', 'a-c'],
      },
    });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );
    expect(
      screen.findByTestId('workspace-sync-approved-review'),
    ).not.toBeNull();
    // Neither folder is known on this device: the question says so in words, and the exact versions wait in Technical details.
    const text = readRenderedText(screen);
    expect(text).toContain('src/tool');
    expect(text).toContain(kind === 'missing'
      ? 'The file will be removed from the selected destination folders.'
      : t('workspaceSync.resolve.approvalConsequence', { source: null, targets: null }));
    for (const raw of ['workspace-a', 'workspace-b', 'workspace-c', 'a-b', 'a'.repeat(40), 'b'.repeat(40)]) expect(text).not.toContain(raw);
    expect(screen.findByTestId('approvals.approve')).not.toBeNull();
    expect(
      screen.findAll(
        (node) => node.props?.title === t('workspaceSync.review.useNamedVersion', { name: 'workspace-c' }),
      ),
    ).toHaveLength(0);
  });

  it.each(['open', 'executed'] as const)('shows both reviewed versions and the alternative for a %s Keep Both conflict', async (status) => {
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'workspace.sync.conflict.resolve',
      summary: 'Resolve src/tool',
      externalActionTarget: { kind: 'machine', machineId: 'machine-target' },
      actionArgs: {
        strategy: 'keep_both',
        controllerMachineId: 'machine-target',
        hubWorkspaceRefId: 'workspace-a',
        path: 'src/tool',
        source: {
          workspaceRefId: 'workspace-a',
          expected: {
            kind: 'file',
            digest: 'a'.repeat(40),
            executable: false,
            size: 12,
          },
        },
        targets: [
          {
            workspaceRefId: 'workspace-b',
            expected: {
              kind: 'file',
              digest: 'b'.repeat(40),
              executable: false,
              size: 29,
            },
          },
        ],
        relationshipIds: ['a-b'],
        alternatives: [
          {
            source: {
              workspaceRefId: 'workspace-b',
              expected: {
                kind: 'file',
                digest: 'b'.repeat(40),
                executable: false,
                size: 29,
              },
            },
            destination: {
              workspaceRefId: 'workspace-a',
              path: 'src/tool.happier-conflict.b',
              expected: { kind: 'missing' },
            },
            consequence: { propagatingToWorkspaceRefIds: ['workspace-b'] },
          },
        ],
      },
      executedResult: status === 'open' ? undefined : {
        endpoints: [
          { workspaceRefId: 'workspace-a', status: 'applied_paused' },
          {
            workspaceRefId: 'workspace-b',
            status: 'recovery_needed',
            recoveryPath: '/work/recovery-b',
          },
        ],
        preserved: [
          {
            alternativeIndex: 0,
            sourceWorkspaceRefId: 'workspace-b',
            destinationWorkspaceRefId: 'workspace-a',
            path: 'src/tool.happier-conflict.b',
            propagatingToWorkspaceRefIds: [],
            unverifiedPropagationToWorkspaceRefIds: ['workspace-b'],
            outcome: { status: 'not_started' },
          },
        ],
      },
    });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );
    if (status === 'open') {
      const review = screen.findByTestId('workspace-sync-approved-review');
      if (!review) throw new Error('expected the approved review');
      const comparison = screen.getTextContent(review);
      expect(comparison).toContain('12 B');
      expect(comparison).toContain('29 B');
      expect(comparison).toContain(t('workspaceSync.review.preserveAt', { path: 'src/tool.happier-conflict.b' }));
      expect(screen.findAllByType(RoundButton).filter(node => node.props.testID === 'approvals.approve')).toHaveLength(1);
      expect(decisionButton(screen, 'approvals.approve')?.props.disabled).toBeFalsy();
      return;
    }
    expect(
      WorkspaceSyncConflictResolutionResultV1Schema.safeParse(
        JSON.parse(currentArtifact.body).execution.result,
      ).success,
    ).toBe(true);
    const matched = approvalArtifactBodyMatchesHeaderV1(
      currentArtifact.header,
      currentArtifact.body,
    );
    expect(matched?.request.status).toBe('executed');
    expect(
      matched?.family === 'built_in' && matched.request.execution,
    ).toMatchObject({ ok: true, result: { endpoints: expect.any(Array) } });
    expect(
      screen.find((node) => node.props?.reportedOutcome !== undefined).props
        .reportedOutcome.endpoints,
    ).toHaveLength(2);
    expect(
      screen.find(
        (node) =>
          node.props?.title === t('common.unavailable') &&
          node.props?.subtitle?.includes(t('workspaceSync.review.appliedPaused')),
      ),
    ).not.toBeNull();
    expect(
      screen.find(
        (node) =>
          node.props?.title === t('workspaceSync.review.recoveryNeeded') &&
          node.props?.copy === '/work/recovery-b',
      ),
    ).not.toBeNull();
    expect(
      screen.find(
        (node) =>
          node.props?.title === t('workspaceSync.review.preserveAt', { path: 'src/tool.happier-conflict.b' }) &&
          node.props?.subtitle?.includes(t('workspaceSync.review.notStarted')) &&
          node.props?.subtitle?.includes(t('workspaceSync.review.propagationUnverified', { names: t('common.unavailable') })) &&
          node.props?.copy === 'src/tool.happier-conflict.b',
      ),
    ).not.toBeNull();
    expect(
      screen.find(
        (node) =>
          node.props?.title === t('workspaceSync.review.inspectCurrentVersions'),
      ),
    ).not.toBeNull();
    await screen.unmount();
  });

  it.each([true, false])('shows the reviewed Profile values or withholds Approve when complete=%s', async (complete) => {
    const profile = { v: SESSION_PRESET_BODY_VERSION, id: 'profile-a', name: 'Payments release workspace', createdAt: 1, updatedAt: 2 };
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'launch_profiles.save',
      actionArgs: { id: profile.id, expectedRevision: 'absent', profile },
      summary: 'Save launch profile', preview: { actionId: 'launch_profiles.save', actionArgs: { id: profile.id } },
    });
    if (!complete) currentArtifact = { ...currentArtifact, body: JSON.stringify({
      ...JSON.parse(currentArtifact.body), actionArgs: { id: profile.id, expectedRevision: 'absent' },
    }) };
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(!complete);
    if (complete) expect(await readRenderedTextWithRowContent(screen)).toContain(profile.name);
    else expect(readRenderedText(screen)).toContain(t('approvals.unsafeDetailsTitle'));
  });

  it.each(['providers.connections.secrets.bind', 'session.spawn_new'] as const)(
    'shows who prompted the Agent’s %s approval and what it asks to do', async (actionId) => {
    await prepareApprovalFixture();
    const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
    const { createActionAutomationPortV1 } = await import('@happier-dev/protocol/actions/executor/actionAutomationAdmission');
    const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
    const requestId = 'guest-triggered-approval';
    const sessionId = 'session-1';
    const guest = 'account-guest';
    const home = approvalHomeFixture.serverIdentityId;
    const target = { kind: 'machine' as const, machineId: 'machine-exact' };
    const caller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
    const attribution = { requestRef: 'guest-message', requester: { serverId: home, accountId: guest },
      persona: { serverId: home, sessionId }, origin: null };
    const message = Array.from({ length: 200 }, (_, index) => `Reviewed line ${index + 1}`).join('\n');
    const input = actionId === 'session.spawn_new' ? {
      executionTarget: { serverId: account.serverId, machineId: target.machineId },
      directory: { kind: 'managed' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      initialInput: { text: message },
    } : {
      action: 'bindSecret', connectionId: 'pc_secret', credentialSlotId: 'apiKey', savedSecretId: 'ss_saved_key', scope: 'account',
    };
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target, input });
    const key = installationKeyPairFixture(new Uint8Array(32).fill(9));
    const executor = createActionExecutor({
      actionAutomations: createActionAutomationPortV1({ accountId: 'account-1', seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
      sessionSpawnNew: async () => { throw new Error('Review must happen before starting'); },
      providerActionExecute: async () => ({
        ok: true, result: { status: 'success', connections: [], available: [], discoveryCandidates: [], localInstallations: [],
          diagnostics: [], diagnosticsTruncated: false, availableTruncated: false, discoveryCandidatesTruncated: false },
      }),
      approvalsCreate: async ({ request }) => {
        currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
        return { artifactId: 'artifact-1' };
      },
    });
    const outcome = await executor.execute(actionId, input, {
      serverId: account.serverId, serverIdentityId: home, runtimeAccountId: 'account-1',
      surface: 'agent', authority: 'account_automation', actionRequestId: requestId, actionCaller: caller,
      defaultSessionId: sessionId, defaultSessionMachineId: target.machineId, callerPermissionMode: null,
      sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: 'turn', via: 'action' },
      actionRequestAttributionV1: attribution,
      requesterReviewRequired: actionId === 'session.spawn_new' ? true : undefined,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {},
        approvalWaivedSurfaces: actionId === 'session.spawn_new' ? {} : { [actionId]: ['agent'] } }),
      externalActionTarget: target,
      externalActionExecutionAuthorization: { v: 1, token: 'bind-provider-proof', binding: {
        actionId, accountId: 'account-1', custodianAccountId: 'account-1',
        authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
        serverIdentityId: home, requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        machineId: target.machineId, installationId: 'installation', target,
        sessionActionSource: { machineId: target.machineId, installationId: 'installation' },
        sessionActionOrigin: { v: 1, caller, requestId, sourceTurnId: 'turn', callerPermissionMode: null,
          actionRequestAttributionV1: attribution,
          ...(actionId === 'session.spawn_new' ? { agentStartAdmission: { workDepth: 1 } } : {}) },
      } },
      signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
        actionId: args.actionId, target: args.target, input: args.input, privateKey: key.secretKey, sessionTargetsV1: args.sessionTargetsV1 }),
    });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const path = '/v1/user/profiles';
    homes.answer(account.serverId, `POST ${path}`, { body: { users: [{
      id: guest, name: 'Ana Rivera', firstName: 'Ana', lastName: 'Rivera',
      username: 'ana', bio: null, avatar: null, badges: [], status: 'none', publicKey: null,
    }] } });
    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    try {
      const expectedOrigin = actionId === 'session.spawn_new' ? 'After a message from Ana Rivera' : 'Ana Rivera';
      await vi.waitFor(() => expect(screen.findByTestId('approvals.requester-origin')?.props.children).toContain(expectedOrigin));
      expect(homes.requestsFor(path).map(request => request.input)).toEqual([{ ids: [guest] }]);
      if (actionId === 'session.spawn_new') {
        expect(readRenderedText(screen)).toContain(message);
        const request = ApprovalRequestV2Schema.parse(JSON.parse(currentArtifact.body));
        const { readActionApprovalReview } = await import('./actionApprovalReview');
        expect(readActionApprovalReview(request).simple).toBe(false);
        // The person's own Agent asking on its own account is still decided where it is shown.
        const { actionRequestAttributionV1: _cause, ...ownOrigin } = request.executionOriginV1;
        expect(readActionApprovalReview({ ...request, executionOriginV1: ownOrigin }).simple).toBe(true);
        const { describeTerminalApprovalReadText, projectApprovalRequestForPublicRead } =
          await import('@happier-dev/protocol/actions/actionApprovalPresentation');
        const terminal = describeTerminalApprovalReadText({
          artifactId: 'artifact-1', request: projectApprovalRequestForPublicRead(request),
          canAllow: false,
          queryPlan: { kind: 'approval_artifact_id_lookup', backingStore: 'ArtifactStore', boundedBy: 'artifactId', hydratedTranscripts: false },
        });
        expect(terminal).toContain('Asked by an agent, after a message from another person.');
        expect(terminal).toContain(message);
      }
    } finally {
      await screen.unmount();
    }
  });

  it('reads the Home Account once for the approval title and facts', async () => {
    const { accountDisplayProfileFixture, homeAccountDetailFixture } = await import('@/dev/testkit/fixtures/homeGovernanceFixtures');
    const accountId = 'f20c797b-449f-4aa6-8b89-01fcfcaed022';
    const name = 'Ada Lovelace';
    const path = '/v1/home/accounts/get';
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'home.accounts.role.set',
      actionArgs: { accountId, homeRole: 'admin' },
      summary: 'Set Home role',
    });
    await prepareApprovalFixture();
    homes.answer(account.serverId, `POST ${path}`, {
      body: homeAccountDetailFixture(accountId, { profile: accountDisplayProfileFixture(name) }),
    });

    const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
    try {
      await vi.waitFor(() => expect(readRenderedText(screen)).toContain(name));
      expect(homes.requestsFor(path).map(request => request.input)).toEqual([{ accountId }]);
    } finally {
      await screen.unmount();
    }
  });

  it('shows the exact Team and member targets before approving deferred governance', async () => {
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'teams.members.remove',
      actionArgs: {
        v: 1,
        teamId: 'team-acme',
        membershipId: 'membership-alice',
      },
      summary: 'Remove Team member',
    });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );
    await screen.pressByTestIdAsync('approvals.technical-details.header');
    const text = readRenderedText(screen);

    expect(text).toContain('Team ID');
    expect(text).toContain('Membership ID');
    const { ApprovalTechnicalDetails } = await import('./ActionApprovalFieldsCard');
    expect(screen.findAllByType(ApprovalTechnicalDetails as never).flatMap(node => node.props.lines)).toEqual(expect.arrayContaining([
      { key: 'teamId', label: 'Team ID', value: 'team-acme' },
      { key: 'membershipId', label: 'Membership ID', value: 'membership-alice' },
    ]));
    expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(
      false,
    );
  });

  it('shows canonical invitation context and permits approval without revealing the bearer', async () => {
    const bearer = 'a'.repeat(43);
    approvalHomeFixture = { kind: 'resolved', serverIdentityId: 'srv-home-acme',
      profile: { id: 'ui-A', serverIdentityId: 'srv-home-acme', name: '' } };
    await prepareApprovalFixture();
    const { bindHomeDomainActionHttpRequestV1 } = await import('@happier-dev/protocol/actions/homeDomainActionFamily');
    const { TeamInvitationAcceptApprovalPrepareResultV1Schema } = await import('@happier-dev/protocol/teams/invitation');
    const preparation = bindHomeDomainActionHttpRequestV1('teams.invitations.accept.prepareApproval', { v: 1, token: bearer });
    homes.answer(account.serverId, `${preparation.method} ${preparation.path}`, { body:
      TeamInvitationAcceptApprovalPrepareResultV1Schema.parse({ outcome: 'ok',
        continuation: { v: 1, kind: 'post_auth_invitation', reference: 'invitation-continuation-1', teamId: 'team-acme' },
        preview: { home: { serverId: 'srv-home-acme', displayName: 'Acme Home', storageMode: 'plain' },
          team: { teamId: 'team-acme', name: 'Acme Platform', logo: null, accentSeed: 'team-acme' },
          role: 'member', historyAccess: 'from_membership', state: 'active', expiresAt: Date.now() + 60_000,
          recipientEmailMask: null },
      }) });
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'teams.invitations.accept',
      actionArgs: { v: 1, token: bearer },
      summary: 'Accept Team invitation',
    });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    const text = readRenderedText(screen);
    expect(text).not.toContain(bearer);
    expect(text).toContain('Acme Home');
    expect(text).not.toContain('srv-home-acme');
    const { ApprovalTechnicalDetails } = await import('./ActionApprovalFieldsCard');
    expect(screen.findAllByType(ApprovalTechnicalDetails as never).flatMap(node => node.props.lines)).toEqual(expect.arrayContaining([
      { key: 'continuation.teamId', label: 'Team ID', value: 'team-acme' },
      expect.objectContaining({ value: 'srv-home-acme' }),
    ]));
    expect(text).toContain('Acme Platform');
    expect(text).toContain(t('teams.role.member'));
    expect(text).toContain(t('teams.settings.option.fromJoining'));
    expect(text).not.toContain('from_membership');
    expect(screen.findByTestId('approvals.unrepresentable-details')).toBeNull();
    expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(
      false,
    );
    expect(screen.findByTestId('approvals.reject')?.props.disabled).toBe(false);
  });

  it('renders the released scalar structured-answer shape while withholding legacy approval', async () => {
    currentArtifact = {
      ...createApprovalArtifact(),
      body: JSON.stringify({
        ...defaultApprovalArtifactBody,
        actionArgs: {
          sessionId: 'session-1',
          requestId: 'ask-legacy',
          answers: [
            {
              question: '  Use the compatibility path?  ',
              answer: '  Yes, once  ',
            },
          ],
        },
      }),
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );
    const text = readRenderedText(screen);

    // The rendered-text testkit normalizes layout whitespace. Exact value
    // preservation is asserted at the structured-answer projection owner.
    expect(text).toContain('Use the compatibility path?');
    expect(text).toContain('Yes, once');
    expect(screen.findByTestId('approvals.unrepresentable-details')).toBeNull();
    expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(true);
    expect(screen.findByTestId('approvals.reject')?.props.disabled).toBe(false);
  });

  it('withholds approval and shows a bounded safety error when one structured answer is malformed', async () => {
    currentArtifact = {
      ...createApprovalArtifact(),
      body: JSON.stringify({
        ...defaultApprovalArtifactBody,
        actionArgs: {
          sessionId: 'session-1',
          requestId: 'ask-malformed',
          answers: [
            {
              question: '  Use the compatibility path?  ',
              answer: '  Yes, once  ',
            },
            { question: 'Malformed', values: [{ secret: 'must-not-render' }] },
          ],
        },
      }),
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );
    const text = readRenderedText(screen);

    expect(
      screen.findByTestId('approvals.unrepresentable-details'),
    ).not.toBeNull();
    expect(text).toContain(t('approvals.unsafeDetailsTitle'));
    expect(text).not.toContain('must-not-render');
    // Partial content would imply the reader saw the whole question set.
    expect(text).not.toContain('Use the compatibility path?');

    const approve = screen.findByTestId('approvals.approve');
    expect(approve?.props.disabled).toBe(true);
    expect(approve?.props.accessibilityHint).toBe(
      t('approvals.approveUnavailableHint'),
    );
    // Rejecting an unshowable request stays available.
    expect(screen.findByTestId('approvals.reject')?.props.disabled).toBe(false);

    await screen.pressByTestIdAsync('approvals.approve');
    expect(clientExecutionEffects()).toHaveLength(0);
    expect(artifactWrites()).toHaveLength(0);
  });

  it('withholds approval for a duplicated structured question', async () => {
    currentArtifact = {
      ...createApprovalArtifact(),
      body: JSON.stringify({
        ...defaultApprovalArtifactBody,
        actionArgs: {
          sessionId: 'session-1',
          requestId: 'ask-duplicate',
          answers: [
            { question: 'Deploy to production?', values: ['No'] },
            { question: 'Deploy to production?', values: ['Yes'] },
          ],
        },
      }),
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    expect(
      screen.findByTestId('approvals.unrepresentable-details'),
    ).not.toBeNull();
    expect(readRenderedText(screen)).not.toContain('Deploy to production?');
    expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(true);

    await screen.pressByTestIdAsync('approvals.approve');
    expect(clientExecutionEffects()).toHaveLength(0);
  });

  it('withholds approval instead of only hiding a structured answer payload above the canonical total-size bound', async () => {
    currentArtifact = {
      ...createApprovalArtifact(),
      body: JSON.stringify({
        ...defaultApprovalArtifactBody,
        actionArgs: {
          sessionId: 'session-1',
          requestId: 'ask-oversized',
          answers: Array.from({ length: 16 }, (_, index) => ({
            question: `Question ${index}`,
            values: [`oversized-answer-${index}-${'x'.repeat(16_360)}`],
          })),
        },
      }),
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    expect(readRenderedText(screen)).not.toContain('oversized-answer-0');
    expect(
      screen.findByTestId('approvals.unrepresentable-details'),
    ).not.toBeNull();
    expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(true);

    await screen.pressByTestIdAsync('approvals.approve');
    expect(clientExecutionEffects()).toHaveLength(0);
  });

  it('uses the approval Home for duplicate session ids and opens the scoped session route', async () => {
    currentArtifact = await createCurrentApprovalArtifact('server-approval');
    expect(JSON.parse(currentArtifact.body).executionOriginV1).toMatchObject({ sessionId: 'session-1' });
    approvalHomeFixture = {
      kind: 'resolved',
      serverIdentityId: 'srv_approval_home_a',
      profile: {
        id: 'server-approval',
        serverIdentityId: 'srv_approval_home_a',
        name: '',
      },
    };
    sessionFixtures = {
      'session-1': createSessionFixture({
        id: 'session-1',
        metadata: {
          name: 'Active Home session',
          host: 'tester.local',
          path: '/active',
          machineId: 'machine-active',
        },
      }),
    };
    sessionFixturesByServerId = {
      'server-active': sessionFixtures,
      'server-approval': {
        'session-1': createSessionFixture({
          id: 'session-1',
          metadata: {
            name: 'Approval Home session',
            host: 'tester.local',
            path: '/approval',
            machineId: 'machine-approval',
          },
        }),
      },
    };
    machineFixturesByServerId = {
      'server-approval': {
        'machine-approval': createMachineFixture({
          id: 'machine-approval',
          metadata: {
            displayName: 'Approval Home workstation',
            host: 'approval.local',
            platform: 'darwin',
            happyCliVersion: '0.0.0-test',
            happyHomeDir: '/Users/tester/.happy-dev',
            homeDir: '/Users/tester',
          },
        }),
      },
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    await waitForHomeGovernance(() => expect(readRenderedText(screen)).toContain('Approval Home workstation'));
    expect(readRenderedText(screen)).toContain('Approval Home session');
    expect(readRenderedText(screen)).toContain('/approval');
    expect(readRenderedText(screen)).not.toContain('Active Home session');

    await act(async () => {
      await screen.pressByTestIdAsync('approvals.open-session');
    });

    expect(pushSpy).toHaveBeenCalledWith(
      `/session/session-1?serverId=${encodeURIComponent(account.serverId)}`,
    );
  });

  it('keeps approval actions available for an authorized locked Session without exposing cached title or path', async () => {
    currentArtifact = await createCurrentApprovalArtifact('server-approval', { placedOnMachine: true });
    expect(JSON.parse(currentArtifact.body).executionOriginV1).toMatchObject({ sessionId: 'session-1' });
    sessionFixturesByServerId = {
      'server-approval': {
        'session-1': createSessionFixture({
          id: 'session-1',
          encryptionMode: 'e2ee',
          encryptedContentAvailability: 'encrypted_access_pending',
          metadata: {
            name: 'Private cached title',
            host: 'tester.local',
            path: '/Users/private/secret-project',
            homeDir: '/Users/private',
            machineId: 'machine-approval',
          },
        }),
      },
    };
    machineFixturesByServerId = {
      'server-approval': {
        'machine-approval': createMachineFixture({ id: 'machine-approval' }),
      },
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    await waitForHomeGovernance(() => expect(screen.findByTestId('approvals.approve')).not.toBeNull());
    expect(readRenderedText(screen)).not.toContain('Private cached title');
    expect(readRenderedText(screen)).not.toContain('secret-project');
    // The agent's proposal remains decidable when the Session's encrypted content is locked.
    expect(JSON.parse(currentArtifact.body).executionOriginV1.surface).toBe('agent');
    expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(
      false,
    );
    expect(screen.findByTestId('approvals.reject')?.props.disabled).toBe(false);
    expect(screen.findByTestId('approvals.cannot-run')).toBeFalsy();
  });

  it('withholds Approve and says why when no Machine is recorded to run the request, keeping Reject', async () => {
    const artifact = await createCurrentApprovalArtifact('server-approval');
    const produced = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
    // A retained unplaced proposal predates the current producer's Machine placement.
    // Model that stored-read boundary with the canonical origin builder, never by breaking a signed origin.
    const request = ApprovalRequestV2Schema.parse({ ...produced, executionOriginV1: buildApprovalExecutionOriginV1({
      actionId: produced.actionId, input: produced.actionArgs, targetSessionId: 'session-1',
      context: { surface: 'agent', authority: 'account_automation', serverId: account.serverId,
        actionRequestId: 'retained-unplaced-request' },
    }) });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    expect(JSON.parse(currentArtifact.body).executionOriginV1.machineId).toBeUndefined();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);

    await waitForHomeGovernance(() => expect(screen.findByTestId('approvals.cannot-run')).toBeTruthy());
    expect(readRenderedText(screen)).toContain(t('approvals.cannotRunNoMachine'));
    expect(screen.findByTestId('approvals.approve')?.props).toMatchObject({
      disabled: true, accessibilityHint: t('approvals.cannotRunNoMachine') });
    expect(screen.findByTestId('approvals.reject')?.props.disabled).toBe(false);
  });

  it('does not read the active Home session when a bare approval session id is ambiguous', async () => {
    sessionFixtures = {
      'session-1': createSessionFixture({
        id: 'session-1',
        metadata: {
          name: 'Wrong active Home session',
          host: 'tester.local',
          path: '/active',
          machineId: 'machine-target',
        },
      }),
    };
    sessionFixturesByServerId = {
      'server-active': sessionFixtures,
      'server-other': {
        'session-1': createSessionFixture({
          id: 'session-1',
          metadata: {
            name: 'Other Home session',
            host: 'tester.local',
            path: '/other',
            machineId: 'machine-target',
          },
        }),
      },
    };
    await prepareApprovalFixture();
    // Only the two Home-owned list projections are loaded; there is no opened
    // Session record establishing authority for this unscoped legacy request.
    storage.setState({ sessions: {} });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    expect(readRenderedText(screen)).not.toContain('Wrong active Home session');
    expect(readRenderedText(screen)).not.toContain('Other Home session');
    expect(screen.findByTestId('approvals.open-session')).toBeNull();
  });

  it('asks for a Project setup by machine name and the setup review facts, never by ids or three decisions', async () => {
    await prepareApprovalFixture();
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'projects.prepare', summary: 'Set up a project',
      actionArgs: { workspace: { serverId: account.serverId, machineId: 'machine-target', workspaceId: 'ws-8e7638ae', rootPath: '/home/happier/tidewater' }, phase: 'setup' } });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);

    const text = readRenderedText(screen);
    expect(text).toContain(t('projects.authoring.sessionAsk', { machine: 'Rebound workstation' }));
    expect(text).toContain('Rebound workstation');
    expect(screen.findByTestId('approvals.project-command')).not.toBeNull();
    expect(screen.findByTestId('approvals.project-command.rows.row:checkout')).not.toBeNull();
    expect(text).toContain('/home/happier/tidewater');
    for (const raw of ['ws-8e7638ae', 'machine-target', 'Qualified checkout', 'Preparation phase']) expect(text).not.toContain(raw);
    expect(screen.findByTestId('approvals.approve')).not.toBeNull();
    expect(screen.findByTestId('approvals.reject')).not.toBeNull();
    expect(screen.findByTestId('approvals.cancel')).toBeNull();
  });

  it('withholds remembered setup approval when the retained operation loses its review, without probing again', async () => {
    await prepareApprovalFixture();
    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    const { ActionOperationSnapshotV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
    const workspace = { serverId: account.serverId, machineId: 'machine-target', workspaceId: 'checkout', rootPath: '/home/happier/tidewater' };
    const digest = 'a'.repeat(64);
    const setupReview = { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: digest,
      reviewedEffect: { v: 1, purpose: 'setup', commands: [] } };
    const operation = ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: 'held-setup', revision: 1,
      actionId: 'projects.prepare', state: 'accepted', title: 'Setup', createdAt: 1, cancellation: 'supported',
      scope: { accountId: 'account-1', machineId: workspace.machineId }, setupReview,
      domainRef: { kind: 'projectCommand', purpose: 'setup', serverId: workspace.serverId, machineId: workspace.machineId,
        workspaceRefId: workspace.workspaceId, cwd: workspace.rootPath, sourceWorkspace: workspace } });
    retainedSetupOperation = operation;
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'projects.prepare', summary: 'Allow this setup until it changes',
      actionArgs: { workspace, phase: 'setup', consentScope: 'untilChanged', expectedEffectDigest: digest, heldOperationId: 'held-setup' },
      preview: { setupReview } });
    const serverId = resolveServerProfileScopeIdForIdentifier(account.serverId);
    try {
      actionOperationStore.mergeSnapshots({ serverId, snapshots: [operation] });
      const screen = await renderScreen(<approvalDetailScreenModule.ApprovalDetailScreen artifactId="artifact-1" />);
      await vi.waitFor(() => expect(decisionButton(screen, 'approvals.approve')?.props.disabled).toBe(false));
      const reads = rpcRequests.length;
      await act(async () => {
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [{ ...operation, revision: 2, setupReview: undefined }] });
      });
      expect(decisionButton(screen, 'approvals.approve')?.props.disabled).toBe(true);
      expect(screen.findByTestId('approvals.cannot-run')).not.toBeNull();
      // The pushed retained-operation fact is already canonical; presentation needs no new RPC.
      expect(rpcRequests).toHaveLength(reads);
      await act(async () => {
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [{ ...operation, revision: 3 }] });
      });
      expect(decisionButton(screen, 'approvals.approve')?.props.disabled).toBe(false);
      const failed = ActionOperationSnapshotV1Schema.parse({
        ...operation, revision: 4, state: 'failed', startedAt: 1, settledAt: 2, setupReview: undefined,
        error: { errorCode: 'project_setup_effect_changed', error: 'project_setup_effect_changed' },
      });
      await act(async () => {
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [failed] });
      });
      expect(decisionButton(screen, 'approvals.approve')?.props.disabled).toBe(true);
      expect(readRenderedText(screen)).toContain(t('projects.authoring.effectChanged'));
      await act(async () => { actionOperationStore.reset(); });
      expect(decisionButton(screen, 'approvals.approve')?.props.disabled).toBe(true);
      expect(rpcRequests).toHaveLength(reads);
    } finally {
      actionOperationStore.reset();
    }
  });

  // An Agent asked, so the person answers it: Deny is the one way to say no (R19-D6).
  it.each(['reject'] as const)('reads a deploy review and routes %s through its existing decision owner', async decision => {
    await prepareApprovalFixture();
    const actionArgs = { serverId: account.serverId, environmentId: 'env-api', expectedRevision: 3, requestKey: 'deploy-key-1',
      targetLinkId: 'link-api', expectedTargetLinkRevision: 2, contentArtifactId: 'content-api', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const machineReview = {
      environment: { id: 'env-api', name: 'Production API' },
      revision: { kind: 'repository' as const, sha: '7f3e2b1a90c4d5e6f708192a3b4c5d6e7f801234' },
      replaces: { deploymentId: 'deployment-38', revision: { kind: 'repository' as const, sha: 'b81e0d4c2f9a1b3c4d5e6f708192a3b4c5d6e7f8' } },
      secretBindingNames: ['DATABASE_URL', 'STRIPE_SECRET_KEY'],
      inspection: 'complete' as const,
      services: [
        { name: 'web', replicas: 1, resources: { cpus: null, memory: null }, restartPolicy: 'unless-stopped', healthcheck: 'configured' as const,
          ports: [{ target: 3000, published: 3000, bindAddress: '0.0.0.0', protocol: 'tcp' }], mounts: [] },
        { name: 'worker', replicas: 2, resources: { cpus: null, memory: null }, restartPolicy: null, healthcheck: 'absent' as const, ports: [],
          mounts: [{ type: 'bind', source: '/var/run/docker.sock', target: '/var/run/docker.sock', readOnly: false }] },
      ],
      risks: [{ kind: 'non_loopback_publish' as const, service: 'web' }, { kind: 'docker_socket' as const, service: 'worker' }],
      storage: { warnings: [{ kind: 'concurrent_writers' as const, service: 'worker', target: '/data', replicas: 2 }] },
      ownServer: { rollout: 'recreate' as const, autoRestorePreviousRelease: true },
      target: { engine: 'native' as const, requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' as const },
    };
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'deployments.deploy', summary: 'Deploy Production API', actionArgs,
      preview: { actionId: 'deployments.deploy', actionArgs, summary: 'Deploy Production API',
        deploymentReview: { ...machineReview, runtimeMachines: [{ machineId: 'machine-target', review: machineReview }] } } });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);

    const text = readRenderedText(screen);
    // One review section on the shared approval fields, then the one risk callout.
    expect(screen.findByTestId('approvals.deployment-review.fields')).not.toBeNull();
    // The Machine is named, never its id; every service the Compose project starts is a row.
    expect(text).toContain('Rebound workstation');
    expect(text).not.toContain('machine-target');
    // The review replaces the opaque protocol operands (environment and target ids) in the page body.
    expect(text).not.toContain('env-api');
    for (const service of ['web', 'worker']) expect(text).toContain(service);
    // Version, what it replaces and secret names (never values) come from the host's review.
    for (const fact of ['7f3e2b1', t('projects.deployments.review.replacesNote', { revision: 'b81e0d4' }), 'DATABASE_URL', 'STRIPE_SECRET_KEY']) expect(text).toContain(fact);
    // The decision and its consequence lead the page (lab d3); while it waits, the status follows what deploys.
    expect(text.indexOf(t('projects.deployments.review.decisionDeploy', { version: '7f3e2b1', environment: 'Production API' }))).toBe(0);
    expect(text.indexOf(t('projects.deployments.review.consequenceOn', { machine: 'Rebound workstation' }))).toBeLessThan(text.indexOf(t('projects.deployments.review.whatTitle')));
    expect(text.indexOf(t('projects.deployments.review.whatTitle'))).toBeLessThan(text.indexOf(t('approvals.fieldStatus')));
    expect(decisionButton(screen, 'approvals.approve')?.props.title).toBe(t('projects.deployments.review.approveDeploy', { version: '7f3e2b1' }));
    expect(screen.findByTestId('approvals.deployment-review.risks')).not.toBeNull();
    expect(text).toContain(t('projects.deployments.review.rollouts.recreate'));
    // A reviewed deploy is decided on this page, never from a one-tap row.
    expect(screen.findByTestId('approvals.approve')).not.toBeNull();
    expect(clientExecutionEffects()).toHaveLength(0);
    expect(artifactWrites()).toHaveLength(0);
    expect(screen.findByTestId(`approvals.${decision}`)?.props.disabled).toBe(false);
    await screen.pressByTestIdAsync(`approvals.${decision}`);
    const { Modal } = await import('@/modal');
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(decodedArtifactWrite().body).toMatchObject({ status: decision === 'reject' ? 'rejected' : 'canceled' });
    expect(clientExecutionEffects()).toHaveLength(0);
    expect(homes.requestsFor('/v1/actions/deployments.deploy')).toHaveLength(0);
  });

  it('names managed Create native steps when their private Actions are absent from the UI catalog', async () => {
    await prepareApprovalFixture();
    const actionArgs = { selection: { kind: 'preset', homeId: approvalHomeFixture.serverIdentityId, id: 'preset', revision: 1 },
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true };
    const hostReviewedChildren = { children: ['acquire', 'bootstrap', 'inspect', 'destroy', 'exec', 'putFile', 'reconcile', 'cleanup'].map(role => ({
      action: { pluginId: 'happier.machine.lima', localId: role === 'putFile' ? 'put-file' : role }, role,
    })) };
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'machines.managed.acquire',
      summary: 'Create managed machine', actionArgs, preview: { actionId: 'machines.managed.acquire', actionArgs, hostReviewedChildren } });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    const text = readRenderedText(screen);
    for (const title of ['Create machine', 'Prepare Happier installation', 'Inspect machine', 'Delete machine',
      'Run setup command', 'Write setup file', 'Recover machine creation', 'Clean up machine creation']) expect(text).toContain(title);
    expect(text).not.toContain('includedStepUnnamed');
    expect(text).not.toContain('includedStepFromPlugin');
  });

  it.each(['preauthorized', 'none'] as const)('names the administrator access an Agent\'s managed Create gives (%s)', async adminAccessAtCreation => {
    await prepareApprovalFixture();
    const actionArgs = { selection: { kind: 'one-off', homeId: approvalHomeFixture.serverIdentityId, launch: {
      provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1, name: 'Build box', choices: {} },
    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
    enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server', adminAccessAtCreation } };
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'machines.managed.acquire',
      summary: 'Create managed machine', actionArgs, preview: { actionId: 'machines.managed.acquire', actionArgs } });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const text = readRenderedText(await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />));
    // Visible before any Details press: the person's approval also answers the step that sets it.
    expect(text).toContain('Administrator access');
    expect(text).toContain(t(`managedMachines.identity.${adminAccessAtCreation}`));
  });

  it('says once where the included steps run when every step runs in the same place', async () => {
    await prepareApprovalFixture();
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const actionArgs = { selection: { kind: 'preset', homeId: approvalHomeFixture.serverIdentityId, id: 'preset', revision: 1 },
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true };
    const hostReviewedChildren = { children: ['acquire', 'bootstrap', 'inspect'].map(role => ({
      action: { pluginId: 'happier.machine.lima', localId: role }, role })) };
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'machines.managed.acquire',
      summary: 'Create managed machine', actionArgs, preview: { actionId: 'machines.managed.acquire', actionArgs, hostReviewedChildren } });
    const created = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    const createdText = readRenderedText(created);
    // The place every step shares is said once, above the steps, not repeated beside each one.
    expect(createdText).toContain(t('approvals.includedStepsDescriptionRequestMachine'));
    expect(createdText).not.toContain(t('approvals.includedStepMachineFromRequest'));
    expect(factValue(created.findHostByTestId('approvals.included-steps.rows.row:step.0'))).toBe('Create machine');

    const deployArgs = { serverId: account.serverId, environmentId: 'env-api', expectedRevision: 3, requestKey: 'deploy-key-5',
      targetLinkId: 'link-api', expectedTargetLinkRevision: 2, contentArtifactId: 'content-api', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const sameMachine = { children: [
      { action: { pluginId: 'acme.compose', localId: 'deploy' }, role: 'deploy', input: { machineId: 'machine-2' } },
      { action: { pluginId: 'acme.compose', localId: 'observe' }, role: 'observe', input: { machineId: 'machine-2' } },
    ] };
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'deployments.deploy', summary: 'Deploy Production API',
      actionArgs: deployArgs, preview: { actionId: 'deployments.deploy', actionArgs: deployArgs, summary: 'Deploy Production API', hostReviewedChildren: sameMachine } });
    const deployed = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    const deployedText = readRenderedText(deployed);
    expect(deployedText).toContain(t('approvals.includedStepsDescriptionOnMachine', { machine: 'Studio laptop' }));
    // Each row is the step alone; its Machine is not repeated beside it.
    expect(factValue(deployed.findHostByTestId('approvals.included-steps.rows.row:step.1'))).not.toBe('Studio laptop');
  });

  it('lists each step a deploy approval also approves by its name and Machine, and nothing when it folds none', async () => {
    await prepareApprovalFixture();
    const actionArgs = { serverId: account.serverId, environmentId: 'env-api', expectedRevision: 3, requestKey: 'deploy-key-3',
      targetLinkId: 'link-api', expectedTargetLinkRevision: 2, contentArtifactId: 'content-api', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const hostReviewedChildren = { children: [
      // Each step's own normalized input owns its Machine routing (no separate target tuple).
      { action: 'projects.inspect', role: 'service.inspect.source', input: { read: { kind: 'setup' },
        workspace: { serverId: account.serverId, machineId: 'machine-target', workspaceId: 'ws-source', rootPath: '/home/happier/tidewater' } } },
      { action: { pluginId: 'acme.compose', localId: 'deploy' }, role: 'deploy', input: { machineId: 'machine-2' } },
      { action: { pluginId: 'acme.compose', localId: 'observe' }, role: 'observe', input: { v: 1 } },
    ] };
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'deployments.deploy', summary: 'Deploy Production API', actionArgs,
      preview: { actionId: 'deployments.deploy', actionArgs, summary: 'Deploy Production API', hostReviewedChildren } });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);

    expect(screen.findHostByTestId('approvals.included-steps')).not.toBeNull();
    const text = readRenderedText(screen);
    // Each step reads by the name a person knows (never its Action id or role) on the Machine it runs on.
    expect(text).toContain(t('actionPresentation.title', { actionId: 'projects.inspect', source: 'Inspect project definitions' }));
    expect(text).toContain(t('approvals.includedStepUnnamed'));
    expect(factValue(screen.findHostByTestId('approvals.included-steps.rows.row:step.0'))).toBe('Rebound workstation');
    expect(factValue(screen.findHostByTestId('approvals.included-steps.rows.row:step.1'))).toBe('Studio laptop');
    // A step whose input names no Machine runs where the request decides, said the same way as a step whose input comes later.
    expect(factValue(screen.findHostByTestId('approvals.included-steps.rows.row:step.2'))).toBe(t('approvals.includedStepMachineFromRequest'));
    for (const raw of ['service.inspect.source', 'acme.compose', 'ws-source', 'machine-target']) expect(text).not.toContain(raw);
    // What else is approved sits with the facts, before the decision.
    const order = collectRenderedTestIds(screen.tree.toJSON());
    expect(order.indexOf('approvals.included-steps')).toBeGreaterThan(-1);
    expect(order.indexOf('approvals.included-steps')).toBeLessThan(order.indexOf('approvals.approve'));

    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'deployments.deploy', summary: 'Deploy Production API', actionArgs,
      preview: { actionId: 'deployments.deploy', actionArgs, summary: 'Deploy Production API' } });
    const none = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    expect(none.findHostByTestId('approvals.included-steps')).toBeNull();
  });

  it('lists a deploy step whose input comes later on the reviewed Machine or as decided by the request, and never a raw Machine id', async () => {
    await prepareApprovalFixture();
    const actionArgs = { serverId: account.serverId, environmentId: 'env-api', expectedRevision: 3, requestKey: 'deploy-key-4',
      targetLinkId: 'link-api', expectedTargetLinkRevision: 2, contentArtifactId: 'content-api', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const machineReview = {
      environment: { id: 'env-api', name: 'Production API' },
      revision: { kind: 'repository' as const, sha: '7f3e2b1a90c4d5e6f708192a3b4c5d6e7f801234' },
      replaces: null, secretBindingNames: [], inspection: 'complete' as const, services: [], risks: [], storage: { warnings: [] },
      ownServer: { rollout: 'recreate' as const, autoRestorePreviousRelease: true },
      target: { engine: 'native' as const, requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' as const },
    };
    // The deployment common plan folds its role steps before any input exists; the domain owner supplies it later.
    const hostReviewedChildren = { children: [
      { action: { pluginId: 'acme.compose', localId: 'deploy' }, role: 'deploy' },
      { action: { pluginId: 'acme.compose', localId: 'observe' }, role: 'observe', scopeInput: { machineId: 'machine-2' } },
      { action: { pluginId: 'acme.compose', localId: 'observe' }, role: 'probe', scopeInput: { machineId: 'machine-this-home-lacks' } },
    ] };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'deployments.deploy', summary: 'Deploy Production API', actionArgs,
      preview: { actionId: 'deployments.deploy', actionArgs, summary: 'Deploy Production API', hostReviewedChildren,
        deploymentReview: { ...machineReview, runtimeMachines: [{ machineId: 'machine-target', review: machineReview }] } } });
    const reviewed = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    // Both steps are listed; the one without input runs on the Machine the deploy itself was reviewed for.
    expect(factValue(reviewed.findHostByTestId('approvals.included-steps.rows.row:step.0'))).toBe('Rebound workstation');
    expect(factValue(reviewed.findHostByTestId('approvals.included-steps.rows.row:step.1'))).toBe('Studio laptop');
    expect(readRenderedText(reviewed)).not.toContain('acme.compose');
    // A Machine this Home has no record of reads in words; its id never reaches the page.
    expect(factValue(reviewed.findHostByTestId('approvals.included-steps.rows.row:step.2'))).toBe(t('approvals.machineNotKnown'));
    expect(readRenderedText(reviewed)).not.toContain('machine-this-home-lacks');

    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'deployments.deploy', summary: 'Deploy Production API', actionArgs,
      preview: { actionId: 'deployments.deploy', actionArgs, summary: 'Deploy Production API', hostReviewedChildren } });
    const unreviewed = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    // With no reviewed Machine either, the page says the request decides it instead of hiding the step.
    expect(factValue(unreviewed.findHostByTestId('approvals.included-steps.rows.row:step.0'))).toBe(t('approvals.includedStepMachineFromRequest'));
    expect(factValue(unreviewed.findHostByTestId('approvals.included-steps.rows.row:step.1'))).toBe('Studio laptop');
  });

  it('renders a deploy approval without a structured review exactly as before', async () => {
    await prepareApprovalFixture();
    const actionArgs = { serverId: account.serverId, environmentId: 'env-api', expectedRevision: 3, requestKey: 'deploy-key-2',
      targetLinkId: 'link-api', expectedTargetLinkRevision: 2, contentArtifactId: 'content-api', contentHeaderVersion: 1, contentBodyVersion: 1 };
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'deployments.deploy', summary: 'Deploy Production API', actionArgs,
      preview: { actionId: 'deployments.deploy', actionArgs, summary: 'Deploy Production API' } });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);

    expect(screen.findByTestId('approvals.preview')).not.toBeNull();
    expect(screen.findByTestId('approvals.deployment-review.fields')).toBeNull();
    expect(screen.findByTestId('approvals.approve')).not.toBeNull();
  });

  it('shows the requested source checkout in a Script approval sent to a worker', async () => {
    await prepareApprovalFixture();
    currentArtifact = await createBuiltInApprovalArtifact({
      actionId: 'projects.script.run',
      summary: 'Run the tests',
      actionArgs: {
        workspace: { serverId: account.serverId, machineId: 'machine-target', workspaceId: 'tidewater-checkout', rootPath: '/home/happier/tidewater' },
        selection: { kind: 'named', name: 'test' },
        choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'machine-2' } },
      },
    });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);

    const text = readRenderedText(screen);
    expect(screen.findByTestId('approvals.project-command.rows.row:checkout')).not.toBeNull();
    expect(text).toContain('/home/happier/tidewater');
    expect(text).toContain('Studio laptop');
    expect(text).not.toContain('tidewater-checkout');
    expect(screen.findByTestId('approvals.approve')).not.toBeNull();
  });

  it('places the primary approve action after the decline, at the footer’s end', async () => {
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    const testIdOrder = collectRenderedTestIds(screen.tree.toJSON());

    expect(testIdOrder.indexOf('approvals.approve')).toBeGreaterThanOrEqual(0);
    expect(testIdOrder.indexOf('approvals.reject')).toBeGreaterThanOrEqual(0);
    expect(testIdOrder.indexOf('approvals.approve')).toBeGreaterThan(
      testIdOrder.indexOf('approvals.reject'),
    );
  });

  it('shows who requested the approval before its decision buttons', async () => {
    await prepareApprovalFixture();
    const { createApprovalChecksSceneFixture } = await import('@/dev/testkit/fixtures/approvalAutomaticChecksFixtures');
    const { approval } = createApprovalChecksSceneFixture('aoverride', {
      serverId: approvalHomeFixture.serverIdentityId, accountId: 'account-1', nowMs: Date.now(), asker: 'person',
    });
    currentArtifact = { id: 'artifact-1', header: buildApprovalRequestArtifactHeaderV1(approval), body: JSON.stringify(approval) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={currentArtifact.id} serverId={account.serverId} />);

    const order = collectRenderedTestIds(screen.tree.toJSON());
    const requester = order.indexOf('approvals.requester-title');
    const approve = order.indexOf('approvals.approve');
    expect(requester).toBeGreaterThanOrEqual(0);
    expect(approve).toBeGreaterThanOrEqual(0);
    expect(requester).toBeLessThan(approve);
  });

  it('fetches the artifact body when the route opens without a cached artifact', async () => {
    currentArtifact = null;
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    await vi.waitFor(() => expect(artifactReads('artifact-1').length).toBeGreaterThan(0));
    expect(screen).toBeTruthy();
  });

  it('fetches the artifact body when only a header-only artifact with a null body is cached', async () => {
    currentArtifact = {
      ...createApprovalArtifact(),
      body: null,
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    await vi.waitFor(() => expect(artifactReads('artifact-1').length).toBeGreaterThan(0));
    expect(screen).toBeTruthy();
  });

  it('shows an error state when loading a missing approval artifact fails', async () => {
    currentArtifact = null;
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    await vi.waitFor(() => expect(artifactReads('artifact-1').length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(readRenderedText(screen)).toContain(t('approvals.loadError')));
    expect(screen.findAllByType(await loadActivitySpinner())).toHaveLength(0);
    expect(screen.findByTestId('approvals.retry')).not.toBeNull();

    const readsBeforeRetry = artifactReads('artifact-1').length;
    await screen.pressByTestIdAsync('approvals.retry');
    await waitForHomeGovernance(() => expect(artifactReads('artifact-1').length).toBeGreaterThan(readsBeforeRetry));
  });

  it.each([
    { level: 'owner', ownerName: null, ownerOnly: null },
    { level: 'edit', ownerName: 'Mara Voss', ownerOnly: 'Only Mara Voss can see and answer this request.' },
    { level: 'edit', ownerName: null, ownerOnly: 'Only the owner can see and answer this request.' },
  ] as const)('explains an unreadable transcript approval for $level ($ownerName)', async ({ level, ownerName, ownerOnly }) => {
    currentArtifact = null;
    sessionFixtures['session-1'] = createSessionFixture({
      id: 'session-1',
      accessLevel: level === 'owner' ? undefined : level,
      canApprovePermissions: true,
      ownerAccountId: level === 'owner' ? 'account-1' : 'owner',
    });
    const { TranscriptToolResultCard } = await import('@/components/sessions/transcript/references/TranscriptToolResultCard');
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const { makeToolCall } = await import('@/dev/testkit');
    const tool = makeToolCall({ name: 'mcp__happier__action_execute', state: 'completed',
      input: { actionId: 'approval.request.create', input: {} },
      result: { content: [{ type: 'text', text: JSON.stringify({ artifactId: 'artifact-1' }) }] } });
    await prepareApprovalFixture();
    const profilesPath = '/v1/user/profiles';
    homes.answer(account.serverId, `POST ${profilesPath}`, { body: { users: ownerName ? [{
      id: 'owner', name: ownerName, firstName: '', lastName: null, username: '', avatar: null,
      bio: null, status: 'none', publicKey: null,
    }] : [] } });
    const card = await renderScreen(<TranscriptToolResultCard tool={tool} mediaPreviewEnabled={false}
      sessionId="session-1" serverId={account.serverId} />);
    if (ownerOnly) await vi.waitFor(() => expect(readRenderedText(card)).toContain(ownerOnly));
    else expect.soft(readRenderedText(card)).not.toContain('can see and answer this request');
    expect(artifactReads('artifact-1')).toHaveLength(0);

    const page = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1"
      serverId={account.serverId} sessionId="session-1" />);
    await vi.waitFor(() => {
      expect(artifactReads('artifact-1').length).toBeGreaterThan(0);
      expect(page.findByTestId('approvals.loadError')).not.toBeNull();
      expect(readRenderedText(page)).toContain(ownerOnly ?? t('approvals.loadError'));
      expect(Boolean(page.findByTestId('approvals.retry'))).toBe(!ownerOnly);
    });
    if (level === 'edit') {
      expect(homes.requestsFor(profilesPath).at(0)?.input).toEqual({ ids: ['owner'] });
    } else {
      expect(homes.requestsFor(profilesPath)).toHaveLength(0);
    }
    if (ownerName) expect(homes.requestsFor(profilesPath)).toHaveLength(1);
  });

  it('shows retained encrypted approvals as locked without refetching them as missing bodies', async () => {
    currentArtifact = {
      id: 'artifact-1',
      title: null,
      header: null,
      body: undefined,
      headerVersion: 3,
      bodyVersion: 4,
      seq: 5,
      createdAt: 1,
      updatedAt: 2,
      isDecrypted: false,
      storageMode: 'e2ee',
      availability: {
        kind: 'locked',
        reason: 'encryption_material_unavailable',
      },
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    expect(storage.getState().artifacts['artifact-1']).toMatchObject({
      isDecrypted: false,
      availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
    });
    expect(artifactReads('artifact-1')).toHaveLength(0);
    expect(readRenderedText(screen)).toContain(
      t('settingsAccount.secretKeyMissing'),
    );
    expect(screen.findAllByType(await loadActivitySpinner())).toHaveLength(0);
  });

  it('routes approval decisions to the approval Home without mutating another Home’s duplicate Session', async () => {
    currentArtifact = await createCurrentApprovalArtifact('server-approval', { placedOnMachine: true });
    settleApprovalAtDaemon(currentArtifact);
    approvalHomeFixture = {
      kind: 'resolved',
      serverIdentityId: 'srv_approval_home_a',
      profile: {
        id: 'server-approval',
        serverIdentityId: 'srv_approval_home_a',
        name: '',
      },
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    await act(async () => {
      await screen.pressByTestIdAsync('approvals.approve');
    });

    expect(JSON.parse(homes.artifacts(account.serverId).readPlainBody('artifact-1')!)).toMatchObject({
      decision: { kind: 'approve' }, executionOriginV1: JSON.parse(currentArtifact.body).executionOriginV1,
    });
    expect(homes.requestsFor('/v1/actions/approval.request.decide')).toEqual([
      expect.objectContaining({ serverId: account.serverId, input: expect.objectContaining({
        input: expect.objectContaining({ artifactId: 'artifact-1', decision: 'approve' }),
      }) }),
    ]);
    expect(artifactWrites()).toEqual([]);
    for (const homeId of Object.values(homeIds).filter(id => id !== account.serverId)) {
      expect(homes.artifacts(homeId).list()).toEqual([]);
    }
  });

  it('shows the visual being approved through the same renderer as the reply', async () => {
    const { createSessionSurfaceNoteDocumentV1 } = await import('@happier-dev/protocol/sessions/board');
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'session.board.item.upsert', summary: 'Show a visual',
      actionArgs: { sessionId: 'session-1', itemId: 'release-plan', expectedItemRevision: null, destination: 'transcript',
        item: { v: 1, title: 'Release plan', frame: 'card', height: { mode: 'auto', fallback: 'regular' }, source: { kind: 'declarative',
          document: createSessionSurfaceNoteDocumentV1('Ship the payment retries on Thursday.') } } } });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);

    const visual = screen.findByTestId('approvals.visual');
    expect(visual).not.toBeNull();
    expect(screen.getTextContent()).toContain('Ship the payment retries on Thursday.');
  });

  it('names the asking Session once, in Requested by, when the visual is for that same Session', async () => {
    currentArtifact = await createBuiltInApprovalArtifact({ actionId: 'session.board.item.upsert', summary: 'Show a visual',
      actionArgs: { sessionId: 'session-1', itemId: 'release-plan', expectedItemRevision: null, destination: 'transcript',
        item: { v: 1, title: 'Release plan', frame: 'card', height: { mode: 'auto', fallback: 'regular' }, source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: 'Plan' } } } } } });
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    const card = screen.tree.root.findAll(node => node.props?.anatomy === 'page' && Array.isArray(node.props?.presentation?.rows))[0];
    const rows = (card?.props.presentation.rows ?? []) as readonly Record<string, unknown>[];
    expect(rows.length).toBeGreaterThan(0);
    // The exact identity stays one disclosure away; the readable rows do not repeat the requester.
    expect(rows.find(row => row.path === 'sessionId')).toMatchObject({ technical: true });
  });

  it('says the recorded answer while the request still reads open, and offers no second answer', async () => {
    const base = JSON.parse((await createCurrentApprovalArtifact('server-approval')).body);
    const request = ApprovalRequestV2Schema.parse({ ...base, requestedSurface: 'agent',
      ...(await createSignedRequesterApprovalOrigin(base.actionId, base.actionArgs, 'account-1', 'creator-local-home-profile')) });
    currentArtifact = { id: 'artifact-1', ownerAccountId: 'bot-owner', header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    daemonReply = { ok: true, result: { status: 'rejected' } };
    approvalHomeFixture = {
      kind: 'resolved',
      serverIdentityId: 'srv_approval_home_a',
      profile: {
        id: 'server-approval',
        serverIdentityId: 'srv_approval_home_a',
        name: '',
      },
    };
    // The exact remote host accepts the decision before its Artifact projection catches up.
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );
    const { resolveApprovalReplayRoute } = await import('@/sync/ops/actions/defaultActionExecutor');
    const route = resolveApprovalReplayRoute(request);
    const origin = request.executionOriginV1;
    const routeEvidence = JSON.stringify({ route, accountServerId: account.serverId,
      signedOrigin: { serverId: origin.serverId, serverIdentityId: origin.serverIdentityId } });
    expect(route, routeEvidence).toMatchObject({
      serverIdentityId: origin.serverIdentityId, originServerId: origin.serverId,
    });
    expect(resolveServerProfileScopeIdForIdentifier(route?.serverId), routeEvidence)
      .toBe(resolveServerProfileScopeIdForIdentifier(account.serverId));

    await waitForHomeGovernance(() => {
      expect(screen.findByTestId('approvals.reject')).not.toBeNull();
    });
    await act(async () => {
      await screen.pressByTestIdAsync('approvals.reject');
    });

    // The decision owner accepted the answer; the stored request has not caught up yet.
    // The decision goes out through the demand-loaded executor, so it reaches the daemon after the press returns.
    await waitForHomeGovernance(() => expect(daemonDecisions()).toEqual([expect.objectContaining({
      params: expect.objectContaining({ artifactId: 'artifact-1', decision: 'reject' }) })]));
    const { Modal } = await import('@/modal');
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(JSON.parse(homes.artifacts(account.serverId).readPlainBody('artifact-1')!).status).toBe('open');
    expect(approvalStatus(screen)).toBe(
      t('approvals.status.rejected'),
    );
    expect(screen.findByTestId('approvals.actions')).toBeNull();
  });

  it('decides a requester-bound request in place from its Discussion card through the same decision Action', async () => {
    const actionArgs = { sessionId: 'session-1', title: 'Release 0.3' };
    const base = JSON.parse((await createBuiltInApprovalArtifact({ actionId: 'session.title.set', actionArgs,
      summary: 'Rename the session to Release 0.3', serverId: 'server-approval' })).body);
    const request = ApprovalRequestV2Schema.parse({ ...base, requestedSurface: 'agent',
      ...(await createSignedRequesterApprovalOrigin(base.actionId, base.actionArgs)) });
    currentArtifact = { id: 'artifact-1', ownerAccountId: 'bot-owner', header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    daemonReply = { ok: true, result: { status: 'executed' } };
    approvalHomeFixture = { kind: 'resolved', serverIdentityId: 'srv_approval_home_a',
      profile: { id: 'server-approval', serverIdentityId: 'srv_approval_home_a', name: '' } };
    const { ApprovalRequesterThreadCard } = await import('./ApprovalRequesterThreadCard');
    const screen = await renderScreen(<ApprovalRequesterThreadCard serverId="server-approval" approval={{
      kind: 'requester_confirmation',
      artifact: { ...currentArtifact, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true } as DecryptedArtifact,
      parsed: { family: 'built_in', request }, subject: request.requesterConfirmation!, requestRef: 'received-question', originMessageId: 'message-1',
    }} />);

    // The card opens the shared review in place; the standalone page is only a link away.
    await waitForHomeGovernance(() => {
      expect(screen.findByTestId('approval-requester-thread-review')).not.toBeNull();
      expect(screen.findByTestId('approval-requester-thread-open')).not.toBeNull();
      // The refusal reads the bar's one word, not a per-surface variant.
      expect(decisionButton(screen, 'approval-requester-thread-decline')?.props.title).toBe(t('common.decline'));
    });
    await act(async () => {
      await screen.pressByTestIdAsync('approval-requester-thread-review');
    });
    await waitForHomeGovernance(() => expect(screen.findByTestId('approvals.approve')).not.toBeNull());
    await screen.pressByTestIdAsync('approvals.approve');

    // The decision goes out through the demand-loaded executor, so it reaches the daemon after the press returns.
    await waitForHomeGovernance(() => expect(daemonDecisions()).toEqual([expect.objectContaining({ method: `session-1:${RPC_METHODS.APPROVAL_REQUEST_DECIDE}`,
      params: { artifactId: 'artifact-1', sessionId: 'session-1', decision: 'approve' } })]));
    const { Modal } = await import('@/modal');
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(pushSpy).not.toHaveBeenCalled();
    // The accepted answer settles the card in place as its receipt.
    await waitForHomeGovernance(() => expect(screen.findByTestId('approval-requester-thread-receipt-confirmed_pending')).not.toBeNull());
    expect(screen.findByTestId('approval-requester-thread-approve')).toBeNull();
  });

  it('retires a Discussion decision immediately when the recorded approved effect fails', async () => {
    const actionArgs = { sessionId: 'session-1', title: 'Release 0.3' };
    const base = JSON.parse((await createBuiltInApprovalArtifact({ actionId: 'session.title.set', actionArgs,
      summary: 'Rename the session to Release 0.3', serverId: 'server-approval' })).body);
    const request = ApprovalRequestV2Schema.parse({ ...base, requestedSurface: 'agent',
      ...(await createSignedRequesterApprovalOrigin(base.actionId, base.actionArgs)) });
    currentArtifact = { id: 'artifact-1', ownerAccountId: 'bot-owner', header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    daemonReply = { ok: true, result: { status: 'failed', execution: {
      executedAtMs: 2, ok: false, effectAttempted: true,
      errorCode: 'artifact_read_unavailable', error: 'artifact_read_unavailable',
    } } };
    approvalHomeFixture = { kind: 'resolved', serverIdentityId: 'srv_approval_home_a',
      profile: { id: 'server-approval', serverIdentityId: 'srv_approval_home_a', name: '' } };
    const { ApprovalRequesterThreadCard } = await import('./ApprovalRequesterThreadCard');
    const screen = await renderScreen(<ApprovalRequesterThreadCard serverId="server-approval" approval={{
      kind: 'requester_confirmation',
      artifact: { ...currentArtifact, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true } as DecryptedArtifact,
      parsed: { family: 'built_in', request }, subject: request.requesterConfirmation!, requestRef: 'received-question', originMessageId: 'message-1',
    }} />);

    await waitForHomeGovernance(() => expect(screen.findByTestId('approval-requester-thread-review')).not.toBeNull());
    await screen.pressByTestIdAsync('approval-requester-thread-review');
    await waitForHomeGovernance(() => expect(screen.findByTestId('approvals.approve')).not.toBeNull());
    await screen.pressByTestIdAsync('approvals.approve');

    // The decision goes out through the demand-loaded executor, so it reaches the daemon after the press returns.
    await waitForHomeGovernance(() => expect(screen.findByTestId('approval-requester-thread-receipt-confirmed_pending')).not.toBeNull());
    expect(daemonDecisions()).toHaveLength(1);
    expect(screen.findByTestId('approval-requester-thread-approve')).toBeNull();
    expect(screen.findByTestId('approval-requester-thread-decline')).toBeNull();
  });

  it('executes an approval decision without requiring a second web confirmation', async () => {
    modalConfirmResult = false;
    currentArtifact = await createCurrentApprovalArtifact('server-approval', { placedOnMachine: true });
    settleApprovalAtDaemon(currentArtifact);
    approvalHomeFixture = {
      kind: 'resolved',
      serverIdentityId: 'srv_approval_home_a',
      profile: {
        id: 'server-approval',
        serverIdentityId: 'srv_approval_home_a',
        name: '',
      },
    };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    await act(async () => {
      await screen.pressByTestIdAsync('approvals.approve');
    });

    expect(JSON.parse(homes.artifacts(account.serverId).readPlainBody('artifact-1')!)).toMatchObject({ decision: { kind: 'approve' } });
  });

  it('offers No and withholds Yes for a file draft unavailable on this App', async () => {
    const artifact = await createCurrentApprovalArtifact('server-approval');
    const base = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
    const actionId = 'file.editor.save';
    const actionArgs = { tabId: 'file:src/main.ts' };
    const request = ApprovalRequestV2Schema.parse({
      ...base, actionId, actionArgs, summary: 'Save draft',
      executionOriginV1: { ...base.executionOriginV1, actionId },
      preview: { fileEditorReview: { path: 'src/main.ts', baseHash: 'disk', draftDigest: 'a'.repeat(64) } },
    });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(screen.findByTestId('approvals.reject')?.props.disabled).toBe(false);
    expect(readRenderedText(screen)).toContain(t('files.editing.approval.notOpenHere'));
    expect(readRenderedText(screen)).toContain('src/main.ts');
  });

  // The review itself (draft and diff) is dropped once a request settles, so this reads the record the App then holds.
  it.each([
    { name: 'a save', actionId: 'file.editor.save', resolution: undefined, result: { status: 'saved', hash: 'written' },
      said: () => [t('files.editing.approval.saveTitle', { file: 'main.ts' }), t('files.editing.approval.savedSummary')] },
    { name: 'a save that met a newer version', actionId: 'file.editor.save', resolution: undefined, result: { status: 'conflict' },
      said: () => [t('files.editing.approval.saveTitle', { file: 'main.ts' }), t('files.editing.conflictOnDisk'), t('files.editing.editsKept')] },
    { name: 'Use mine', actionId: 'file.editor.resolve', resolution: 'useMine', result: { status: 'resolved', hash: 'written' },
      said: () => [t('files.editing.approval.useMineTitle', { file: 'main.ts' }), t('files.editing.approval.savedSummary')] },
    { name: 'Use theirs', actionId: 'file.editor.resolve', resolution: 'useTheirs', result: { status: 'resolved' },
      said: () => [t('files.editing.approval.useTheirsTitle', { file: 'main.ts' }), t('files.editing.editsSetAside')] },
    { name: 'Discard', actionId: 'file.editor.resolve', resolution: 'discardDraft', result: { status: 'resolved' },
      said: () => [t('files.editing.approval.discardTitle', { file: 'main.ts' }), t('files.editing.approval.discardedSummary')] },
    { name: 'a declined Use mine', actionId: 'file.editor.resolve', resolution: 'useMine', result: null,
      said: () => [t('files.editing.approval.useMineTitle', { file: 'main.ts' })] },
  ] as const)('names the file and what happened after $name, on the page and in the dialog', async ({ actionId, resolution, result, said }) => {
    const { settleApprovalRequestReplayInputs } = await import('@happier-dev/protocol/approvals/approvalRequestTransition');
    const artifact = await createCurrentApprovalArtifact('server-approval');
    const base = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
    const execution = result ? { executedAtMs: 3, ok: true as const, result } : undefined;
    const asked = ApprovalRequestV2Schema.parse({
      ...base, actionId, actionArgs: { tabId: 'file:src/main.ts', ...(resolution ? { resolution } : {}) }, summary: getActionSpec(actionId).title,
      executionOriginV1: { ...base.executionOriginV1, actionId },
      preview: { fileEditorReview: { path: 'src/main.ts', baseHash: 'disk', draftDigest: 'a'.repeat(64), ...(resolution ? { resolution } : {}) } },
    });
    const settled = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs({ ...asked,
      decision: { kind: result ? 'approve' : 'reject', decidedAtMs: 2 } }, execution),
      status: result ? 'executed' : 'rejected', updatedAtMs: 3, ...(execution ? { execution } : {}) });
    expect(settled.preview).toBeUndefined();
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) };
    const words = [...said(), result ? t('approvals.status.executed') : t('approvals.status.rejected')];

    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const page = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    await vi.waitFor(() => { for (const word of [...words, 'src/main.ts']) expect(readRenderedText(page)).toContain(word); });
    // The question's present tense would read as if the change were still to come.
    expect(readRenderedText(page)).not.toContain(t('files.editing.approval.saveSummary'));
    expect(readRenderedText(page)).not.toContain(t('files.editing.approval.useMineSummary'));

    const { ApprovalReviewModal } = await import('./ApprovalReviewModal');
    const setChrome = vi.fn();
    const dialog = await renderScreen(<ApprovalReviewModal artifactId="artifact-1" serverId={account.serverId}
      onClose={() => {}} onDismissed={() => {}} setChrome={setChrome} />);
    await vi.waitFor(() => {
      const chrome = setChrome.mock.lastCall?.[0];
      for (const word of words) expect(`${chrome?.title} ${chrome?.subtitle}`).toContain(word);
    });
    expect(readRenderedText(dialog)).toContain('src/main.ts');
  });

  it.each([
    { actionId: 'file.editor.save', resolution: undefined, before: 'disk text', after: 'draft text' },
    { actionId: 'file.editor.resolve', resolution: 'useMine', before: 'disk text', after: 'draft text' },
    { actionId: 'file.editor.resolve', resolution: 'useTheirs', before: 'draft text', after: 'disk text' },
    { actionId: 'file.editor.resolve', resolution: 'discardDraft', before: 'draft text', after: 'disk text' },
  ] as const)('shows what $actionId $resolution replaces until the draft changes', async ({ actionId, resolution, before, after }) => {
    const artifact = await createCurrentApprovalArtifact('server-approval');
    const base = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
    const tabId = 'file:src/main.ts';
    const actionArgs = { tabId, ...(resolution ? { resolution } : {}) };
    const { hashBinaryContent } = await import('@/sync/encryption/binaryContent');
    const { registerFileEditorActionOwner } = await import('@/sync/ops/actions/scopeActionFamily');
    const { DiffViewer } = await import('@/components/ui/code/diff/DiffViewer');
    let draft = 'draft text';
    const listeners = new Set<() => void>();
    onTestFinished(registerFileEditorActionOwner(() => ({
      tabId, serverId: account.serverId, accountId: 'account-1', editing: true,
      save: async () => { throw new Error('The page never saves by itself'); },
      resolve: async () => { throw new Error('The page never resolves by itself'); },
      review: {
        read: () => ({ path: 'src/main.ts', draft, base: { text: 'disk text', hash: 'disk' }, conflict: null }),
        subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        execute: async () => { throw new Error('Nothing is approved here'); },
        refuseStale: () => {},
      },
    })));
    const request = ApprovalRequestV2Schema.parse({
      ...base, actionId, actionArgs, summary: 'Change draft',
      executionOriginV1: { ...base.executionOriginV1, actionId },
      preview: { fileEditorReview: { path: 'src/main.ts', baseHash: 'disk',
        draftDigest: hashBinaryContent(new TextEncoder().encode(draft)), ...(resolution ? { resolution } : {}) } },
    });
    currentArtifact = { ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
    const screen = await renderScreen(<ApprovalDetailScreen artifactId="artifact-1" />);
    await vi.waitFor(() => expect(screen.findAllByType(DiffViewer).map(viewer => viewer.props)).toEqual([
      expect.objectContaining({ oldText: before, newText: after, filePath: 'src/main.ts' })]));
    expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(false);

    await act(async () => { draft = 'typed after the request'; listeners.forEach(listener => listener()); });
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(screen.findAllByType(DiffViewer)).toHaveLength(0);
    expect(screen.findByTestId('approvals.reject')?.props.disabled).toBe(false);
    expect(readRenderedText(screen)).toContain(t('files.editing.approval.changedSince'));
  });

  it('renders legacy external session.title.set requests without offering an unsafe approval replay', async () => {
    currentArtifact = createSessionTitleApprovalArtifact('server-approval');
    const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');

    const screen = await renderScreen(
      <ApprovalDetailScreen artifactId="artifact-1" />,
    );

    const text = readRenderedText(screen);
    expect(text).toContain(getActionSpec('session.title.set').title);
    expect(text).toContain('New title from MCP');
    // The Session reference row is titled by what it names, never by its id.
    expect(text).not.toContain('Session id');
    expect(text).toContain('Title');

    expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(true);
    expect(screen.findByTestId('approvals.reject')?.props.disabled).toBe(false);
    await screen.pressByTestIdAsync('approvals.approve');
    expect(clientExecutionEffects()).toHaveLength(0);
  });
});
