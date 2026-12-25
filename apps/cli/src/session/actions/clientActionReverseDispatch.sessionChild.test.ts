import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { describe, expect, it } from 'vitest';
import {
  createActionExecutor,
  type ActionExecutorContext,
} from '@happier-dev/protocol';
import { ACTION_INVOKE_ACTION_ID_V1, CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD, UiActionDispatchRequestV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { workflowDraftClientRpcMethod } from '@happier-dev/protocol/actions/workflowAuthoringAction';
import type { UiActionDispatchResultV1 } from '@happier-dev/protocol/actions/clientDispatchV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createClientActionReverseDispatcher } from './clientActionReverseDispatch';
import { executeAdmittedClientActionChild } from './admittedClientActionChildren';

const address = {
  scope: { serverId: 'home', accountId: 'account-a' },
  draftId: 'draft-1',
};
const leaf = {
  kind: 'session' as const,
  sessionId: 'leaf-session',
  starterDepth: 2,
  turnDepth: 3,
};
const attribution = {
  requester: { serverId: 'home', accountId: 'account-a' },
  persona: { serverId: 'home', sessionId: 'origin-session' },
  origin: null,
};
// The Home-verified Session-leaf caller this daemon admitted for the parent save.
const parent = {
  surface: 'agent',
  authority: 'account_automation',
  serverId: 'home',
  runtimeAccountId: 'account-a',
  actionCaller: leaf,
  defaultSessionId: leaf.sessionId,
  actionRequestId: 'parent-save',
  executionRunWorkflowRunId: 'run-1',
  actionRequestAttributionV1: attribution,
  bypassApprovals: true,
} as unknown as ActionExecutorContext;
// The server stamps the calling App's Account on every Machine RPC.
const admittedBy = (accountId: string) => ({
  machineAdmission: {
    actorAccountId: accountId,
    custodianAccountId: 'account-a',
    machineId: 'machine-a',
    installationId: 'installation-a',
    role: 'manage',
    encryptionMode: 'e2ee',
  },
});
const child = (overrides: Record<string, unknown> = {}) => ({
  v: 1,
  parentRequestId: 'parent-save',
  sessionId: leaf.sessionId,
  actionId: 'workflow.definition.delete',
  input: { definitionId: 'review-daily' },
  ...overrides,
});

describe('admitted client Action Session children', () => {
  it('settles a mounted Team Usage read under the Session requester and refuses a different Team member', async () => {
    const query = { resourceId: 'resource-1', startMs: 1, endMs: 2, granularity: 'day', costMode: 'auto' };
    const view = { ...parent, runtimeAccountId: 'account-b', expectedAccountId: 'account-b',
      actionRequestId: 'usage-command',
      actionRequestAttributionV1: { ...attribution, requestRef: 'team-turn',
        requester: { serverId: 'home', accountId: 'account-b' } } };
    const leafCalls: ActionExecutorContext[] = [];
    let foreign: UiActionDispatchResultV1 | undefined;
    let teamRead: UiActionDispatchResultV1 | undefined;
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      homeDomainAction: async ({ context }) => {
        if (context) leafCalls.push(context);
        // The Home HTTP boundary refuses account-b for this resource. The
        // installed Machine's custodian account-a has access.
        return { ok: false, errorCode: context?.runtimeAccountId === 'account-b'
          ? 'not_found_or_not_visible' : 'unexpected_custodian', error: 'team_usage_refused' };
      },
      clientActionExecute: createClientActionReverseDispatcher(() => ({
        hasConnectedClientRpcHandler: () => true,
        callConnectedClientRpc: async (_method, _payload, options) => {
          options.onIssued();
          const request = child({ parentRequestId: 'usage-command', actionId: 'teams.credentials.usage.query', input: query });
          foreign = await executeAdmittedClientActionChild(request, admittedBy('account-c'));
          teamRead = await executeAdmittedClientActionChild(request, admittedBy('account-b'));
          return { ok: true, result: teamRead };
        },
      })),
    });

    const result = await executor.execute('ui.current_context.command.invoke', { commandId: 'period-choice' }, view);
    expect(foreign?.execution).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
    expect(result).toMatchObject({ ok: false, errorCode: 'not_found_or_not_visible' });
    expect(leafCalls).toHaveLength(1);
    expect(leafCalls[0]).toMatchObject({ runtimeAccountId: 'account-b', actionCaller: leaf, defaultSessionId: leaf.sessionId });
  });

  it('returns a pinned contributed edit to the pending Session for its own Machine approval', async () => {
    const requestId = 'pinned-edit-command';
    const command = {
      ...parent, runtimeAccountId: 'account-b', expectedAccountId: 'account-b', actionRequestId: requestId,
      actionRequestAttributionV1: { ...attribution, requestRef: 'pinned-turn', requester: { serverId: 'home', accountId: 'account-b' } },
      sideChatUiRouteV1: { rendererId: 'renderer-b', recordPin: { kind: 'social-post', id: 'post-a' } },
    };
    const edit = {
      action: { pluginId: 'happier.social', localId: 'scheduled-update' },
      input: { postId: 'post-a', revision: 3, text: 'Updated scheduled post' },
      expectedContributorOccurrenceId: 'contributor-2',
    };
    const pending = { kind: 'approval_request_created', artifactId: 'approval-social-edit', actionId: ACTION_INVOKE_ACTION_ID_V1 };
    const issued: Array<{ actionId: string; input: unknown; options: unknown }> = [];
    const refusals: UiActionDispatchResultV1[] = [];
    let mounted: unknown;
    const request = child({ parentRequestId: requestId, actionId: ACTION_INVOKE_ACTION_ID_V1, input: edit, targetMachineId: 'machine-b' });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      clientActionExecute: createClientActionReverseDispatcher(() => ({
        hasConnectedClientRpcHandler: method => method === SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD,
        callConnectedClientRpc: async (method, payload, options) => {
          mounted = { method, context: UiActionDispatchRequestV1Schema.parse(payload).context };
          options.onIssued();
          refusals.push(await executeAdmittedClientActionChild(request, admittedBy('account-a')));
          refusals.push(await executeAdmittedClientActionChild({ ...request, sessionId: 'other-session' }, admittedBy('account-b')));
          refusals.push(await executeAdmittedClientActionChild({ ...request, input: { action: edit.action, input: edit.input } }, admittedBy('account-b')));
          return { ok: true, result: await executeAdmittedClientActionChild(request, admittedBy('account-b')) };
        },
      })),
    });

    const result = await executor.execute(CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, { commandId: 'edit-post' }, {
      ...command,
      executeOrdinaryChildAction: async (actionId, input, options) => {
        issued.push({ actionId, input, options });
        return { ok: true, result: pending };
      },
    });
    expect(mounted).toMatchObject({ method: SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD, context: {
      actionCaller: leaf, actionRequestId: requestId, sideChatUiRouteV1: command.sideChatUiRouteV1,
    } });
    expect(result).toEqual({ ok: true, result: pending });
    expect(refusals.map(result => result.execution)).toEqual([
      { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' },
      { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' },
      { ok: false, errorCode: 'invalid_action_input', error: 'invalid_action_input' },
    ]);
    expect(issued).toEqual([{ actionId: ACTION_INVOKE_ACTION_ID_V1, input: edit, options: {
      actionRequestId: expect.any(String), signal: undefined, externalActionTarget: { kind: 'machine', machineId: 'machine-b' },
    } }]);
    expect(issued[0]!.options).not.toMatchObject({ actionRequestId: requestId });
    expect(await executeAdmittedClientActionChild(request, admittedBy('account-b'))).toMatchObject({
      execution: { ok: false, errorCode: 'admission_unavailable' },
    });
  });

  it('admits a Session-leaf Workflow child with Session and requester attribution only while its parent is pending', async () => {
    const children: ActionExecutorContext[] = [];
    const refusals: UiActionDispatchResultV1[] = [];
    const socketFailures: string[] = [];
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"workflow.definition.delete": Object.keys(ActionSurfaceSchema.shape), "workflow.authoring.draft.save": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }),
      ...createUnavailableActionTransportDeps(),
      // The child's own policy is evaluated (cli-green-4.log: approvals_not_supported
      // without this, so the parent's bypass is not inherited); here it admits.

      workflowAction: async ({ actionId, input, context }) => {
        if (actionId !== 'workflow.definition.delete')
          throw new Error(`unexpected ${actionId}`);
        children.push(context);
        return {
          deleted: true,
          definitionId: (input as { definitionId: string }).definitionId,
        };
      },
      clientActionExecute: createClientActionReverseDispatcher(() => ({
        hasConnectedClientRpcHandler: (method) =>
          method === workflowDraftClientRpcMethod(address),
        callConnectedClientRpc: async (method, payload, options) => {
          try {
          expect(method).toBe(workflowDraftClientRpcMethod(address));
          expect(
            UiActionDispatchRequestV1Schema.parse(payload).context,
          ).toMatchObject({
            actionRequestId: 'parent-save',
            actionCaller: leaf,
          });
          options.onIssued();
          // The App's Save returns its Workflow child to this pending parent.
          refusals.push(
            await executeAdmittedClientActionChild(
              child({ sessionId: 'other-session' }),
              admittedBy('account-a'),
            ),
          );
          refusals.push(
            await executeAdmittedClientActionChild(
              child(),
              admittedBy('account-b'),
            ),
          );
          refusals.push(
            await executeAdmittedClientActionChild(
              child({ parentRequestId: 'unadmitted-save' }),
              admittedBy('account-a'),
            ),
          );
          refusals.push(
            await executeAdmittedClientActionChild(child(), undefined),
          );
          const admitted = await executeAdmittedClientActionChild(
            child(),
            admittedBy('account-a'),
          );
          if (!admitted.execution.ok) socketFailures.push(JSON.stringify(admitted.execution));
          expect(admitted).toEqual({
            v: 1,
            execution: {
              ok: true,
              result: { deleted: true, definitionId: 'review-daily' },
            },
          });
          return {
            ok: true,
            result: {
              v: 1,
              execution: { ok: true, result: { status: 'applied' } },
            },
          };
          } catch (error) {
            // Surface the in-delivery assertion rather than the dispatcher's transport mapping.
            socketFailures.push(error instanceof Error ? error.message : String(error));
            throw error;
          }
        },
      })),
    });

    const saved = await executor.execute('workflow.authoring.draft.save', address, parent);
    expect(socketFailures).toEqual([]);
    expect(saved).toEqual({ ok: true, result: { status: 'applied' } });
    const refused = {
      v: 1,
      execution: {
        ok: false,
        errorCode: 'admission_unavailable',
        error: 'admission_unavailable',
      },
    };
    expect(refusals).toEqual([refused, refused, refused, refused]);
    expect(children).toHaveLength(1);
    expect(children[0]).toMatchObject({
      surface: 'agent',
      authority: 'account_automation',
      actionCaller: leaf,
      defaultSessionId: leaf.sessionId,
      executionRunWorkflowRunId: 'run-1',
      actionRequestAttributionV1: attribution,
    });
    expect(children[0]!.actionRequestId).toEqual(expect.any(String));
    expect(children[0]!.actionRequestId).not.toBe('parent-save');
    expect(children[0]!.bypassApprovals).not.toBe(true);
    // Settlement withdraws the parent at the next natural boundary.
    expect(
      await executeAdmittedClientActionChild(child(), admittedBy('account-a')),
    ).toEqual(refused);
    expect(children).toHaveLength(1);
  });

  it('refuses a child outside the Machine-admitted Workflow family before any parent lookup', async () => {
    expect(
      await executeAdmittedClientActionChild(
        child({ actionId: 'workflow.run.start', input: {} }),
        admittedBy('account-a'),
      ),
    ).toEqual({
      v: 1,
      execution: {
        ok: false,
        errorCode: 'invalid_action_input',
        error: 'invalid_action_input',
      },
    });
  });
});
