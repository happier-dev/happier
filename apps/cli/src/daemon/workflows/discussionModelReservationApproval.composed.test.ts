import { describe, expect, it } from 'vitest';
import { createActionExecutor, buildActionExecuteResultFromRecordedApprovalExecution } from '@happier-dev/protocol/actions/actionExecutor';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { AIBackendProfileSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { resolveWorkflowAcceptedStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import type { SessionSpawnNewSelectionV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewSelectionV2';
import { resolveWorkflowSessionLaunch } from './sessionStepLaunch';
import { WorkflowProgressEnvelopeV1Schema, WorkflowRunInvocationIndexV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createDaemonApprovalExecutionOriginCurrentness } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createWorkflowRunStorageTestkit, createPlainWorkflowRunKeyCensusFixture } from './workflowRunStorage.testkit';
import type { WorkflowRunStorageOperation } from './workflowRunStorageClient';

describe('Workflow model reservation approval custody', () => {
  it.each(['missing-run', 'wrong-discussion', 'wrong-slot', 'wrong-invocation', 'wrong-request', 'wrong-launch',
    'wrong-authorization', 'cancelled', 'terminal', 'cancel-requested', 'reclaim',
    'cancel-after-admission',
    'cancelled-root', 'terminal-root', 'missing-starter', 'substituted-starter', 'causal', 'generated-workspace', 'read-only-workspace', 'wrong-generated-launch', 'profile'] as const)(
    'replays only the exact live accepted invitation (%s)', async variant => {
      const runId = 'accepted-run';
      const slot = `workflow:${runId}:invocation-1`;
      const profile = variant === 'profile' ? AIBackendProfileSchema.parse({
        id: 'review-preset', name: 'Review Preset', defaultPermissionMode: 'read-only', createdAt: 1, updatedAt: 1,
      }) : undefined;
      const launch = { executionTarget: { serverId: 'home', machineId: 'machine' },
        directory: { kind: 'path' as const, path: '/repo' },
        agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        ...(profile ? { profileId: profile.id } : {}) };
      const generatedWorkspace = variant === 'generated-workspace' || variant === 'read-only-workspace' || variant === 'wrong-generated-launch';
      let inviteLaunch: SessionSpawnNewSelectionV2 = generatedWorkspace ? { ...launch, directory: { kind: 'path' as const,
        path: variant === 'wrong-generated-launch' ? '/other' : '/worktrees/candidate' },
        ...(variant === 'read-only-workspace' ? { permissionMode: 'read-only' as const } : {}) } : launch;
      const origin = { kind: 'direct' as const, authenticatedStarterV1: {
        requestRef: 'authenticated-start', requester: { serverId: 'srv_home', accountId: 'account' },
      }, ...(variant === 'causal' ? { actionRequestAttributionV1: { requestRef: 'original-cause',
        requester: { serverId: 'srv_home', accountId: 'account' },
        persona: { serverId: 'srv_home', sessionId: 'existing-session' }, origin: null,
      } } : {}), discussion: {
        discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'question', throughSeq: 1 } };
      const materialized = await materializeWorkflowAcceptedSnapshotV1({
        definition: { version: 1, defaults: {}, inputs: [{ name: 'reviewer', valueType: 'json', required: true,
          inputType: { hostType: 'agentParticipant' } }], blocks: [{ kind: 'step', id: 'review', input: [],
          result: { kind: 'text' }, document: { text: 'Review', references: [], attachments: [] },
          execution: { participant: { kind: 'input', name: 'reviewer' },
            ...(generatedWorkspace ? { workspace: { kind: 'new_worktree', source: { kind: 'original' } } } : {}),
            ...(variant === 'read-only-workspace' ? { permissionMode: 'read-only' } : {}) } }] },
        context: { source: { kind: 'inline' }, inputs: { reviewer: { kind: 'model', launch } }, machineId: 'machine',
          executionTarget: { kind: 'session' }, workspaceTarget: { project: {
            machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' },
            ...(generatedWorkspace ? { originalCommittedRevision: 'a'.repeat(40) } : {}) }, origin,
          authorization: { principal: { kind: 'host' } } },
        admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
          ...(profile ? { readLaunchProfile: async () => profile } : {}) },
      });
      if (!materialized.ok) throw new Error(materialized.error.code);
      const accepted = materialized.snapshot;
      if (profile) {
        const step = resolveWorkflowAcceptedStepSelectionV1(accepted.materializedLeaves[0]!, undefined, accepted.inputs);
        if (step.participant?.kind !== 'model') throw new Error('Expected the accepted model participant');
        inviteLaunch = resolveWorkflowSessionLaunch({ launch: step.participant.launch, selection: step.selection,
          workspace: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' } });
      }
      const input = { discussionId: 'discussion', participant: { kind: 'model', participantSlotId: slot, launch: projectNativeJsonValueForTransport(inviteLaunch) } };
      let request = ApprovalRequestV2Schema.parse({ v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2,
        createdBy: { surface: 'agent' }, requestedSurface: 'agent', summary: 'Review invitation',
        actionId: 'discussion.invite', actionArgs: input, approval: { flow: 'deferred', result: 'none' },
        decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 },
        // Stored before nested Profile admission. The reservation does not own the following Workflow start.
        ...(profile ? { launchProfile: { profileId: profile.id, revision: { updatedAt: profile.updatedAt } } } : {}),
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
          ...(origin.actionRequestAttributionV1 ? { actionRequestAttributionV1: origin.actionRequestAttributionV1 } : {}),
          caller: { kind: 'workflowRun', runId, authorization: accepted.authorization,
            ...(variant === 'causal' ? {} : { authenticatedStarterV1: origin.authenticatedStarterV1 }),
            discussionModelReservation: { discussionId: 'discussion', participantSlotId: slot } },
          serverId: 'home', serverIdentityId: 'srv_home', accountId: 'account', machineId: 'machine',
          target: { kind: 'machine', machineId: 'machine' }, actionId: 'discussion.invite', requestId: `${slot}:discussion.invite` },
      });
      const census = createPlainWorkflowRunKeyCensusFixture({ runId, accountId: 'account' });
      const storage = createWorkflowRunStorageTestkit({ runId, machineId: 'machine', accountId: 'account',
        origin: { kind: 'direct', discussion: origin.discussion },
        state: variant === 'cancelled' ? 'cancelled' : variant === 'terminal' ? 'succeeded' : 'interrupted',
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account', runId }, acceptedSnapshot: accepted })),
      });
      const row = (id: string) => {
        const root = id === 'root';
        const index = WorkflowRunInvocationIndexV1Schema.parse({ id, runId, sequence: root ? '0' : '1',
          parentRecordId: root ? null : 'root', memberOrdinal: '0', attempt: '0', contentRevision: '0',
          lifecycle: root ? variant === 'cancelled-root' ? 'cancelled' : variant === 'terminal-root' ? 'completed' : 'running'
            : variant === 'cancel-requested' ? 'cancel_requested' : 'waiting_for_approval',
          createdAt: '2026-10-23T00:00:00Z', updatedAt: '2026-10-23T00:00:00Z' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
          invocationPath: { blockId: root ? '$root' : 'review', scope: [] }, blockKind: root ? 'root' : 'step',
          attempt: '0', logicalInvocationRecordId: id,
          ...(!root && generatedWorkspace ? { workspace: { descriptor: {
            machineId: 'machine', directory: '/worktrees/candidate', checkoutRootPath: '/worktrees/candidate',
          } } } : {}),
          ...(!root ? { execution: { kind: 'action', actionId: 'discussion.invite',
            actionRequestId: `${slot}:discussion.invite`, localInputId: slot, input,
            output: { kind: 'approval_request_created', artifactId: 'approval', actionId: 'discussion.invite' } } } : {}),
        });
        return { index, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account', runId,
            recordId: id, sequence: index.sequence, parentRecordId: index.parentRecordId,
            memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress })) };
      };
      // Only the persistent Home boundary is substituted. All envelope opening,
      // accepted selection, principal checks, approval CAS and replay run for real.
      let postClaimReads = 0;
      const custodyStorage = { execute: async (operation: WorkflowRunStorageOperation) => {
        if (request.status === 'executing') postClaimReads++;
        if (operation.runId !== runId) return null;
        if (operation.operation === 'run-key.census') return census;
        if (operation.operation === 'get') {
          return storage.execute({ operation: 'get', runId });
        }
        if (operation.operation === 'invocations.get') {
          const captured = operation.invocationId === 'root' || operation.invocationId === 'invocation-1'
            ? row(String(operation.invocationId)) : null;
          return { invocation: captured };
        }
        throw new Error(`Unexpected storage operation: ${operation.operation}`);
      } };
      const unavailable = async (): Promise<never> => { throw new Error('Unexpected principal lookup'); };
      const currentness = createDaemonApprovalExecutionOriginCurrentness({ accountId: 'account', machineId: 'machine', serverId: 'home',
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: 'srv_home' }),
        resolveTarget: async args => args.target, isAccountCurrent: async () => true, listAccountApiTokens: unavailable,
        workflowDiscussionModelReservationCustody: { storage: custodyStorage,
          resolveAccountEncryption: async () => ({ kind: 'available', witness: {
            mode: 'plain', version: 1, contentKeyFingerprint: null } }) } });
      const forged = structuredClone(request);
      const caller = forged.executionOriginV1.caller;
      if (caller.kind !== 'workflowRun' || !caller.discussionModelReservation) throw new Error('Missing marker');
      if (variant === 'missing-run' || variant === 'wrong-invocation') {
        if (variant === 'missing-run') caller.runId = 'NO_SUCH_ACCEPTED_RUN';
        const forgedSlot = `workflow:${caller.runId}:no-such-invocation`;
        caller.discussionModelReservation.participantSlotId = forgedSlot;
        forged.executionOriginV1.requestId = `${forgedSlot}:discussion.invite`;
        forged.actionArgs = { ...input, participant: { ...input.participant, participantSlotId: forgedSlot } };
      }
      if (variant === 'wrong-discussion') {
        caller.discussionModelReservation.discussionId = 'other-discussion';
        forged.actionArgs = { ...input, discussionId: 'other-discussion' };
      }
      if (variant === 'wrong-slot') {
        caller.discussionModelReservation.participantSlotId = 'outside-any-workflow';
        forged.actionArgs = { ...input, participant: { ...input.participant, participantSlotId: 'outside-any-workflow' } };
      }
      if (variant === 'wrong-request') forged.executionOriginV1.requestId = 'not-a-workflow-request';
      if (variant === 'wrong-launch') forged.actionArgs = { ...input, participant: { ...input.participant,
        launch: { ...inviteLaunch, directory: { kind: 'path', path: '/other' } } } };
      if (variant === 'wrong-authorization') caller.authorization = { principal: { kind: 'session', sessionId: 'forged' },
        admittedPermissionCeiling: 'default' };
      if (variant === 'missing-starter') delete caller.authenticatedStarterV1;
      if (variant === 'substituted-starter') caller.authenticatedStarterV1 = {
        ...origin.authenticatedStarterV1, requestRef: 'substituted-start',
      };
      request = ApprovalRequestV2Schema.parse(forged);
      const approvedRequest = structuredClone(request);
      let reservations = 0;
      let starts = 0;
      let writes = 0;
      const executor = createActionExecutor({ isApprovalExecutionOriginCurrent: currentness,
        approvalsGet: async () => request,
        approvalsUpdate: async ({ request: next }) => {
          writes++;
          const transition = decideApprovalRequestTransition(request, next);
          if (transition.ok) {
            request = ApprovalRequestV2Schema.parse(next);
            if (request.status === 'executing' && variant === 'cancel-after-admission') storage.requestControl('cancelled');
          }
          return transition;
        },
        discussionAction: async () => { reservations++; return { discussionId: 'discussion', ownerAccountId: 'account',
          access: 'owner', grants: [], changed: true, modelParticipant: { participant: { kind: 'model', participantSlotId: slot },
            launch: inviteLaunch, sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 } }; },
        sessionSpawnNew: async () => { starts++; throw new Error('Workflow alone starts Sessions'); },
      });
      const result = await executor.replayApprovedApprovalRequest({ artifactId: 'approval', callerAuthority: 'present_user',
        currentAccount: { accountId: 'account', serverId: 'home', serverIdentityId: 'srv_home' } });
      expect(starts).toBe(0);
      if (variant === 'missing-starter') {
        expect(result).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
        expect(reservations).toBe(0);
        expect(request.status).toBe('approved');
        return;
      }
      if (variant === 'reclaim' || variant === 'cancel-after-admission' || variant === 'causal'
        || variant === 'generated-workspace' || variant === 'read-only-workspace' || variant === 'profile') {
        // Admission-only ruling: no DB/currentness recheck follows the execution
        // claim. A later DB control change is not the executor's local Stop signal.
        // A removable orphan reservation may remain, never a native Session start.
        if (variant === 'cancel-after-admission') expect(storage.run().state).toBe('cancelled');
        expect(result).toMatchObject({ ok: true });
        expect(reservations, JSON.stringify({ result, execution: request.execution })).toBe(1);
        expect(request.status).toBe('executed');
        expect(postClaimReads).toBe(0);
        await executor.replayApprovedApprovalRequest({ artifactId: 'approval', callerAuthority: 'present_user',
          currentAccount: { accountId: 'account', serverId: 'home', serverIdentityId: 'srv_home' } });
        expect(reservations).toBe(1);
        expect(starts).toBe(0);
      } else {
        expect(reservations).toBe(0);
        // The approval owner refuses before claiming this execution; it must not
        // terminalize another executor's still-approved consent or fake an effect.
        expect(result).toMatchObject({ ok: false, errorCode: 'approval_stale', effectAttempted: false });
        expect(request).toEqual(approvedRequest);
        expect(writes).toBe(0);
        expect(buildActionExecuteResultFromRecordedApprovalExecution(request)).toBeNull();
      }
    });
});
