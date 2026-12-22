import { describe, expect, it } from 'vitest';

import { resolveApprovalRequesterConfirmationV1 } from '../approvals/approvalRequestV1.js';
import { projectExternalActionRequesterInvocationV1 } from '../sessions/creation/sessionRequesterBootstrapV1.js';
import { createSessionMembershipReadFixture } from '../sessions/read/sessionReadBatchV1.testkit.js';
import { WorkflowRunSummaryV1Schema } from '../workflows/workflowProgressV1.js';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '../workflows/workflowStoredContentV1.js';
import type { ActionDefinitionV1 } from './actionDefinitionV1.js';
import { createActionExecutorWithEmptyAutomationPort as createActionExecutor } from './executor/actionAutomationAdmission.testkit.js';
import { createWorkflowAccountRunActionOwner } from './executor/workflowRunActions.js';
import type { ExternalActionExecutionAuthorizationV1 } from './externalActionApi.js';

describe('contributed Action Workflow requester', () => {
  it.each([
    { surface: 'plugin', mounted: false, pluginCaller: true, authentication: 'account', sessionAccess: 'visible', outcome: 'ask' },
    { surface: 'ui', mounted: false, pluginCaller: false, authentication: 'account', sessionAccess: 'visible', outcome: 'ask' },
    { surface: 'ui', mounted: true, pluginCaller: true, authentication: 'account', sessionAccess: 'visible', outcome: 'ask' },
    { surface: 'ui', mounted: false, pluginCaller: true, authentication: 'account', sessionAccess: 'visible', outcome: 'requester unavailable' },
    { surface: 'ui', mounted: true, pluginCaller: true, authentication: 'terminal', sessionAccess: 'visible', outcome: 'requester unavailable' },
    { surface: 'ui', mounted: true, pluginCaller: true, authentication: 'account', sessionAccess: 'foreign', outcome: 'session unavailable' },
    { surface: 'plugin', mounted: false, pluginCaller: true, authentication: 'terminal', sessionAccess: 'visible', outcome: 'requester unavailable' },
    { surface: 'plugin', mounted: false, pluginCaller: true, authentication: 'account', sessionAccess: 'foreign', outcome: 'session unavailable' },
  ] as const)('$surface / mounted=$mounted / plugin=$pluginCaller / $authentication / $sessionAccess Session gives $outcome for a later Workflow Ask',
    async ({ surface, mounted, pluginCaller, authentication, sessionAccess, outcome }) => {
      const accountId = 'account-requester';
      const sessionId = 'reviewed-session';
      const serverId = 'home';
      const machineId = 'machine';
      const runId = '4b9e46c9-7796-474f-865e-5920000e2486';
      const requestId = 'reviewed-panel-retry';
      const pluginId = 'com.acme.panel';
      const invocation = { action: { pluginId, localId: 'start' }, input: { sessionId } };
      const contribution: ActionDefinitionV1 = {
        kindVersion: 1, id: 'com.acme.panel/actions/start', title: 'Start a panel', description: 'Start in the selected Session',
        safety: 'safe', sideEffectClass: 'write', placements: [], slash: null, bindings: null, examples: null,
        surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false, api: false, plugin: true },
        sessionTarget: { field: 'sessionId', cardinality: 'one' },
        inputSchema: { type: 'object', properties: { sessionId: { type: 'string' } }, required: ['sessionId'], additionalProperties: false },
      };
      const caller = { kind: 'plugin', pluginId, contributionLocalId: 'board',
        sourceCustody: { kind: 'development', registeredRootId: 'panel' } } as const;
      const target = { kind: 'machine', machineId } as const;
      // Home verification and storage are the boundaries. The root is already
      // authenticated here, but the executor still admits the Session operand.
      const authorization: ExternalActionExecutionAuthorizationV1 = {
        v: 1, token: 'verified-home-receipt',
        binding: { actionId: 'action.invoke', requestId, accountId, custodianAccountId: 'machine-custodian',
          authentication: { kind: authentication, tokenEpoch: 1 }, serverIdentityId: serverId,
          machineId, installationId: 'installed', accountEncryptionMode: 'plain',
          admittedMachineRole: 'manage', requestEnvelopeDigest: 'a'.repeat(43), target },
      };
      let acceptedEnvelope: string | undefined;
      const run = WorkflowRunSummaryV1Schema.parse({ id: runId, sourceArtifactId: null,
        attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
        ownerAccountId: accountId, visibleTeamId: null, origin: { kind: 'direct' }, state: 'queued', revision: 0,
        machineId, workflowCustodyState: 'pending', originDeliveryAckRevision: null,
        availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
      const owner = createWorkflowAccountRunActionOwner({
        resolveAccountId: async () => accountId,
        storage: { execute: async operation => {
          if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
          if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
          acceptedEnvelope = String(operation.acceptedEnvelope);
          return { kind: 'created', run };
        } },
        definitions: { get: async () => { throw new Error('inline_definition_only'); } },
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
        randomBytes: () => { throw new Error('plain_account_does_not_need_keys'); },
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
        isAcceptedAuthorizationCurrent: async () => true,
      });
      const executor = createActionExecutor({
        listContributedActionDefinitions: () => [contribution],
        resolveSessionReference: async ({ sessionId: operand }) => sessionAccess === 'visible' && operand === sessionId
          ? { kind: 'unique', address: { serverId, sessionId } } : { kind: 'none' },
        sessionRead: async ({ sessionIds }) => createSessionMembershipReadFixture(sessionIds, [sessionId]),
        invokeContributedAction: async ({ context }) => {
          const [session] = context.sessionTargetsV1?.targets ?? [];
          if (!session) throw new Error('Start must first admit its declared Session');
          const result = await owner.execute({
            actionId: 'workflow.run.start',
            input: { runId, source: { kind: 'inline', definition: {
              version: 1, blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }],
            } } },
            context: { ...context, surface: 'plugin', authority: 'account_automation',
              callerPermissionMode: 'default', actionCaller: caller,
              defaultSessionId: session.sessionId, externalActionTarget: { ...target, project: { machineId, directory: '/repo' } } },
          });
          return { ok: true, result };
        },
      });
      const projected = projectExternalActionRequesterInvocationV1({
        actionId: 'action.invoke', account: { accountId, serverId }, target, authentication: { kind: authentication },
        context: { surface, authority: 'account_automation', actionCaller: pluginCaller ? caller : { kind: 'host' },
          ...(mounted ? { mountedHostedUiAction: true } : {}) },
      });
      if (surface === 'ui' && !projected) throw new Error('Missing private requester invocation');
      const started = await executor.execute('action.invoke', invocation, {
        surface, authority: 'account_automation', actionCaller: surface === 'ui' ? projected?.caller : caller,
        mountedHostedUiAction: projected?.mountedHostedUiAction,
        serverId, serverIdentityId: serverId,
        runtimeAccountId: accountId, actionRequestId: requestId, externalActionExecutionAuthorization: authorization,
      });
      if (outcome === 'session unavailable') {
        expect(started).toMatchObject({ ok: false, errorCode: 'session_target_unavailable' });
        expect(acceptedEnvelope).toBeUndefined();
        return;
      }
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
      });
      if (opened.kind !== 'available') throw new Error('Missing accepted Workflow');
      const { authorization: acceptedAuthorization, origin } = opened.content;
      const confirmation = resolveApprovalRequesterConfirmationV1({
        context: { serverId, serverIdentityId: serverId, defaultSessionId: sessionId, runtimeAccountId: accountId,
          executionRunWorkflowRunId: runId, actionCaller: { kind: 'workflowRun', runId, authorization: acceptedAuthorization },
          actionRequestAttributionV1: origin?.actionRequestAttributionV1 },
        actionId: 'action.invoke', required: false, input: { action: { pluginId, localId: 'save' }, input: {} },
      });
      expect(acceptedAuthorization.principal).toMatchObject({ kind: 'plugin', pluginId });
      if (outcome === 'ask') {
        expect(confirmation).toEqual({ ok: true, requesterConfirmation: null });
        expect(origin?.actionRequestAttributionV1).toEqual({ requestRef: requestId, origin: null,
          requester: { serverId, accountId }, persona: { serverId, sessionId } });
      } else {
        expect(confirmation).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
        expect(origin?.actionRequestAttributionV1).toBeUndefined();
      }
    });
});
