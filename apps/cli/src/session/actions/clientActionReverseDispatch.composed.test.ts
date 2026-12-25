import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { NativePermissionChoicesV1Schema } from '@happier-dev/protocol/sessions/permissions/nativeChoicesV1';
import tweetnacl from 'tweetnacl';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { WORKFLOW_LIBRARY_VIEW_ACTION_IDS, WORKFLOW_RUN_VIEW_ACTION_IDS } from '@happier-dev/protocol/actions/scopeActionIdsV1';
import { SIDE_CHAT_ACTION_IDS } from '@happier-dev/protocol/actions/sideChatActionIds';
import { APP_ICON_LIST_ACTION_ID_V1, APP_ICON_SET_ACTION_ID_V1, BILLING_CHECKOUT_OPEN_ACTION_ID_V1, SUPPORTER_CODE_APPLY_ACTION_ID_V1, SUPPORTER_RING_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { SUPPORTER_RING_PATH_V1 } from '@happier-dev/protocol/plans/supporterV1';
import { TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { describe, expect, it } from 'vitest';
import { createActionExecutor, getActionSpec, RPC_METHODS, RPC_ERROR_CODES, UiActionDispatchRequestV1Schema, ActionIdSchema } from '@happier-dev/protocol';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createClientActionReverseDispatcher, type ClientActionMachineRpc } from './clientActionReverseDispatch';
import { createCliSettingsDeclarationAction } from './settingsDeclarationAction';
import { clientActionUnavailable, mountedWorkReadClientRpcMethod, sessionUiActionClientRpcMethod, SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD, voiceRunActionClientRpcMethod, VoiceRunActionDispatchRequestV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { ApprovalRequestV2Schema, StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { readApprovalExecutionFailure } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { projectSettledApprovalExecution } from '@happier-dev/protocol/actions/executor/approvalResults';
import { uiBrowserAutomationDispatchMethod, UiBrowserAutomationDispatchRequestV1Schema } from '@happier-dev/protocol/browser/automation/reverseDispatchV1';
import { BrowserDiagnosticsEvalResultV1Schema } from '@happier-dev/protocol/browser/diagnostics/v1';
import { WidgetInstanceActionInputSchemasV1 } from '@happier-dev/protocol/widgets/actionsV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { ExternalActionExecutionAuthorizationV1Schema, projectExternalActionExecutionResultV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { normalizeActionExecuteResult, projectCliActionFailure } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { createEmptyActionAutomationPortV1 } from '../../../../../packages/protocol/src/actions/executor/actionAutomationAdmission.testkit';

function executor(client: ClientActionMachineRpc | null, actionAutomations?: ReturnType<typeof createEmptyActionAutomationPortV1>) {
  return createActionExecutor({ ...createUnavailableActionTransportDeps(),
    ...(actionAutomations ? { actionAutomations } : {}),
    clientActionExecute: createClientActionReverseDispatcher(() => client),
    settingsDeclarationAction: createCliSettingsDeclarationAction({}) });
}

const disconnectedClient: ClientActionMachineRpc = {
  hasConnectedClientRpcHandler: () => false,
  callConnectedClientRpc: async () => ({ ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' }),
};

describe('client Action reverse delivery', () => {
  const iconSessionId = 'background-session';
  const iconRequester = (accountId: string) => ActionRequestAttributionV1Schema.parse({
    requestRef: 'admitted-icon-turn', requester: { serverId: 'home', accountId },
    persona: { serverId: 'home', sessionId: iconSessionId }, origin: null,
  });
  const iconSessionCaller = { kind: 'session', sessionId: iconSessionId, starterDepth: 0, turnDepth: 0 } as const;

  it.each(['cli', 'mcp', 'agent'] as const)('lists and sets the icon in the requesting Account app from %s', async surface => {
    let currentIconId = 'default';
    const actions = executor({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, raw, options) => {
        expect(method).toBe(RPC_METHODS.UI_ACTION_EXECUTE);
        expect(options.principalAccountId).toBe('alice');
        expect(options.answeringClient).toEqual({ requireSingle: true });
        const request = UiActionDispatchRequestV1Schema.parse(raw);
        expect(request.sessionId).toBeUndefined();
        options.onIssued();
        if (request.actionId === APP_ICON_SET_ACTION_ID_V1) {
          expect(request.input).toEqual({ iconId: 'night' });
          currentIconId = 'night';
          return { ok: true, result: { v: 1, execution: { ok: true, result: { iconId: currentIconId } } } };
        }
        expect(request.actionId).toBe(APP_ICON_LIST_ACTION_ID_V1);
        const result = { supported: true, currentIconId, icons: [
          { id: 'default', name: 'Default', locked: false }, { id: 'night', name: 'Night', locked: false },
        ] };
        return { ok: true, result: { v: 1, execution: { ok: true, result } } };
      },
    });
    const context: ActionExecutorContext = {
      surface, authority: 'account_automation', serverId: 'home', runtimeAccountId: 'alice',
      ...(surface === 'agent' ? {
        defaultSessionId: iconSessionId,
        actionCaller: iconSessionCaller,
        actionRequestAttributionV1: iconRequester('alice'),
      } : {}),
    };
    await expect(actions.execute(APP_ICON_LIST_ACTION_ID_V1, {}, context)).resolves.toMatchObject({
      ok: true, result: { currentIconId: 'default' },
    });
    await expect(actions.execute(APP_ICON_SET_ACTION_ID_V1, { iconId: 'night' }, context)).resolves.toMatchObject({
      ok: true, result: { iconId: 'night' },
    });
    await expect(actions.execute(APP_ICON_LIST_ACTION_ID_V1, {}, context)).resolves.toMatchObject({
      ok: true, result: { currentIconId: 'night' },
    });
  });

  it('refuses to set the installed Account’s icon for another Session requester without their own App binding', async () => {
    const calls: string[] = [];
    const actions = executor({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (method) => {
        calls.push(method);
        return { ok: true, result: { v: 1, execution: { ok: true, result: { iconId: 'night' } } } };
      },
    });
    const result = await actions.execute(APP_ICON_SET_ACTION_ID_V1, { iconId: 'night' }, {
      surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'alice',
      defaultSessionId: iconSessionId, actionCaller: iconSessionCaller, actionRequestAttributionV1: iconRequester('bob'),
    });
    expect({ result, calls }).toMatchObject({ result: { ok: false, errorCode: 'client_not_available' }, calls: [] });
  });

  it('sets the requester’s device icon when the admitted App binding belongs to them', async () => {
    const { computeExternalActionRequestEnvelopeDigestV1 } = await import('@happier-dev/protocol/actions/externalActionExecutionAuthorization');
    const actionId = APP_ICON_SET_ACTION_ID_V1;
    const input = { iconId: 'night', clientId: 'bob-phone' };
    const target = { kind: 'machine', machineId: 'shared-machine' } as const;
    const source = { machineId: target.machineId, installationId: 'alice-installation' };
    const requestId = 'icon-change';
    const attribution = iconRequester('bob');
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-source', binding: {
      serverIdentityId: 'stable-home', accountId: 'bob', custodianAccountId: 'alice', ...source, actionId, requestId, target,
      authentication: { kind: 'account', tokenEpoch: 0 },
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
      sessionActionOrigin: { v: 1, caller: iconSessionCaller, sourceTurnId: 'bob-turn', callerPermissionMode: 'yolo',
        requestId, causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
        actionRequestAttributionV1: attribution },
      sessionActionSource: source,
    } });
    const deliveries: Array<{ principalAccountId: string | undefined; clientId: string | undefined }> = [];
    const actions = executor({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, params, options) => {
        expect(method).toBe(RPC_METHODS.UI_ACTION_EXECUTE);
        const request = UiActionDispatchRequestV1Schema.parse(params);
        expect(request.actionId).toBe(actionId);
        deliveries.push({ principalAccountId: options.principalAccountId, clientId: options.answeringClient?.clientId });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: { iconId: 'night' } } } };
      },
    }, createEmptyActionAutomationPortV1('bob'));
    const result = await actions.execute(actionId, input, {
      surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'stable-home', runtimeAccountId: 'alice',
      defaultSessionId: iconSessionId, actionCaller: iconSessionCaller, actionRequestAttributionV1: attribution,
      externalActionExecutionAuthorization: authorization, externalActionTarget: target, actionRequestId: requestId,
    });
    expect(result).toEqual({ ok: true, result: { iconId: 'night' } });
    expect(deliveries).toEqual([{ principalAccountId: 'bob', clientId: 'bob-phone' }]);
  });

  it('refuses to open Supporter code entry on the installed Account’s app for a different Session requester', async () => {
    const calls: string[] = [];
    const actions = executor({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (method) => {
        calls.push(method);
        return { ok: true, result: { v: 1, execution: { ok: true, result: { opened: true } } } };
      },
    });
    const result = await actions.execute(SUPPORTER_CODE_APPLY_ACTION_ID_V1, {}, {
      surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'alice',
      defaultSessionId: iconSessionId, actionCaller: iconSessionCaller, actionRequestAttributionV1: iconRequester('bob'),
    });
    expect({ result, calls }).toMatchObject({ result: { ok: false, errorCode: 'client_not_available' }, calls: [] });
  });

  it.each([
    { actionId: BILLING_CHECKOUT_OPEN_ACTION_ID_V1, input: { offerId: 'pro', interval: 'month' },
      execution: { ok: true, result: { opened: true } } },
    { actionId: TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1, input: { v: 1, teamId: 'team-a' },
      execution: { ok: true, result: { opened: true } } },
    { actionId: 'billing.manage.open', input: {}, execution: { ok: true, result: { opened: true } } },
    { actionId: 'billing.restore', input: {},
      execution: { ok: false, errorCode: 'billing_restore_unavailable', error: 'billing_restore_unavailable' } },
    { actionId: 'billing.refresh', input: {}, execution: { ok: true, result: { ok: true } } },
    { actionId: 'session.retention.leaving.list', input: {},
      execution: { ok: true, result: { count: 1, sessions: [{ id: 'due-session', title: 'Private title', leavesAt: 1000 }] } } },
    { actionId: 'clipboard.write', input: { text: 'mounted clipboard' },
      execution: { ok: true, result: { status: 'copied' } } },
    { actionId: 'ui.command_palette.list', input: {},
      execution: { ok: true, result: { commands: [{ id: 'mounted-command', title: 'Mounted command' }] } } },
    { actionId: 'ui.command_palette.invoke', input: { commandId: 'mounted-command' },
      execution: { ok: true, result: { invoked: true } } },
    { actionId: 'session.list.view.get', input: { view: { kind: 'sessionsLibrary' } },
      execution: { ok: true, result: { view: { kind: 'sessionsLibrary' }, storage: 'active', tab: 'active',
        filters: { ...normalizeSessionListFilterV1(), searchQuery: '' }, selectedSpaceId: 'my-work', coverage: 'complete', includeInactive: false,
        queryEnabled: true, followingAvailable: false, sourceAvailable: false, homes: [] } } },
    { actionId: 'session.list.view.set', input: { filters: { searchQuery: 'mounted search' } },
      execution: { ok: true, result: { ok: true } } },
    { actionId: 'session.list.view.reset', input: {}, execution: { ok: true, result: { ok: true } } },
    { actionId: 'session.draft.open', input: { draftId: '996ddc7f-38ea-4fa2-bb0a-1cd030cbd938' },
      execution: { ok: true, result: { status: 'opened', draftId: '996ddc7f-38ea-4fa2-bb0a-1cd030cbd938' } } },
    { actionId: 'inbox.mark_all_read', input: { targets: [{ serverId: 'home', sessionId: 'inbox-session' }] },
      execution: { ok: true, result: { results: [{ serverId: 'home', sessionId: 'inbox-session', status: 'succeeded' }] } } },
  ] as const)('delivers $actionId to the same Account app from a standalone CLI and a background Session', async ({ actionId, input, execution }) => {
    const actions = executor({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, raw, options) => {
        // The Account's only eligible app is open to Plans, outside the calling Session.
        if (method !== RPC_METHODS.UI_ACTION_EXECUTE || options.principalAccountId !== 'alice'
          || options.answeringClient?.sessionId || options.answeringClient?.clientId) {
          return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        }
        const request = UiActionDispatchRequestV1Schema.parse(raw);
        expect(request).toMatchObject({ actionId, input });
        expect(request.sessionId).toBeUndefined();
        options.onIssued();
        return { ok: true, answeringClientId: 'plans-app', result: { v: 1, execution } };
      },
    });
    const context = { authority: 'account_automation', serverId: 'home', runtimeAccountId: 'alice', bypassApprovals: true } as const;
    await expect(actions.execute(actionId, input, { ...context, surface: 'cli' })).resolves.toEqual(execution);
    await expect(actions.execute(actionId, input, { ...context, surface: 'agent', defaultSessionId: 'background-session',
      actionCaller: { kind: 'session', sessionId: 'background-session', starterDepth: 0, turnDepth: 0 },
    })).resolves.toEqual(execution);
  });

  it('discards the Preset draft after the App leaves the requesting Session for Settings', async () => {
    const sessionId = 'starting-session';
    let mountedDraft: string | null = null;
    const actions = executor({
      hasConnectedClientRpcHandler: method => method === (mountedDraft ? RPC_METHODS.UI_ACTION_EXECUTE : sessionUiActionClientRpcMethod()),
      callConnectedClientRpc: async (method, raw, options) => {
        if (options.principalAccountId !== 'alice') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        const request = UiActionDispatchRequestV1Schema.parse(raw);
        if (request.actionId === 'launch_profiles.edit' && method === sessionUiActionClientRpcMethod()) {
          options.onIssued();
          mountedDraft = 'preset-draft-in-settings';
          return { ok: true, result: { v: 1, execution: { ok: true,
            result: { status: 'opened', id: 'release-prep', draftId: mountedDraft } } } };
        }
        if (request.actionId === 'launch_profiles.draft.discard' && method === RPC_METHODS.UI_ACTION_EXECUTE
            && mountedDraft && request.input && typeof request.input === 'object'
            && 'draftId' in request.input && request.input.draftId === mountedDraft) {
          options.onIssued();
          const draftId = mountedDraft;
          mountedDraft = null;
          return { ok: true, result: { v: 1, execution: { ok: true, result: { status: 'discarded', draftId } } } };
        }
        return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
      },
    });
    const context = {
      surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'alice',
      bypassApprovals: true, defaultSessionId: sessionId,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
    } as const;
    const opened = await actions.execute('launch_profiles.edit', { id: 'release-prep', expectedRevision: 4 }, context);
    expect(opened).toMatchObject({ ok: true, result: { status: 'opened', draftId: mountedDraft } });
    if (!opened.ok || !mountedDraft) throw new Error('Expected the App to open a Preset draft');
    const { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } = await import('@happier-dev/protocol/profiles/profileActionsV1');
    const result = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.edit'].parse(opened.result);
    if (result.status !== 'opened') throw new Error('Expected the Preset draft address');
    await expect(actions.execute('launch_profiles.draft.discard', { draftId: result.draftId }, context))
      .resolves.toEqual({ ok: true, result: { status: 'discarded', draftId: result.draftId } });
    expect(mountedDraft).toBeNull();
  });

  it('writes supporter.ring.set to the Account Home from a standalone CLI and a background Session', async () => {
    const actionId = SUPPORTER_RING_SET_ACTION_ID_V1;
    const homeWrites: unknown[] = [];
    const clientDeliveries: string[] = [];
    const actions = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => ActionsSettingsV1Schema.parse({
        v: 1, approvalWaivedSurfaces: { [actionId]: ['cli', 'agent'] },
      }),
      // Substitute the Home HTTP response at the existing transport port.
      homeDomainAction: async ({ actionId, input, context }) => {
        homeWrites.push({
          accountId: context.runtimeAccountId, serverId: context.serverId,
          request: bindHomeDomainActionHttpRequestV1(actionId, input),
        });
        return input;
      },
      clientActionExecute: async ({ actionId }) => {
        clientDeliveries.push(actionId);
        throw new Error('Unexpected answering App for the Supporter ring write');
      },
    });
    const context = { authority: 'account_automation', serverId: 'home', runtimeAccountId: 'alice' } as const;
    await expect(actions.execute(actionId, { visible: true }, { ...context, surface: 'cli' }))
      .resolves.toEqual({ ok: true, result: { visible: true } });
    await expect(actions.execute(actionId, { visible: false }, {
      ...context, surface: 'agent', actionCaller: iconSessionCaller, actionRequestAttributionV1: iconRequester('alice'),
    })).resolves.toEqual({ ok: true, result: { visible: false } });
    expect(homeWrites).toEqual([true, false].map(visible => ({
      accountId: 'alice', serverId: 'home',
      request: { method: 'PUT', path: SUPPORTER_RING_PATH_V1, body: { visible } },
    })));
    expect(clientDeliveries).toEqual([]);
  });

  it.each([{ all: true }, { sessionId: 'target-session', seqs: [2] }] as const)(
    'sends CLI session export to an Account app without a mounted Session (%j)', async selection => {
      const input = { ...selection, format: 'json' } as const;
      const saved = { saved: true };
      const actions = executor({
        hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
        callConnectedClientRpc: async (method, raw, options) => {
          expect(method).toBe(RPC_METHODS.UI_ACTION_EXECUTE);
          expect(options.principalAccountId).toBe('alice');
          expect(UiActionDispatchRequestV1Schema.parse(raw)).toMatchObject({ actionId: 'session.export', input });
          expect(UiActionDispatchRequestV1Schema.parse(raw).sessionId).toBeUndefined();
          options.onIssued();
          return { ok: true, answeringClientId: 'export-app', result: { v: 1, execution: { ok: true, result: saved } } };
        },
      });
      const context = { surface: 'cli', authority: 'present_user', serverId: 'home', runtimeAccountId: 'alice',
        defaultSessionId: 'sessionId' in selection ? selection.sessionId : null } as const;
      await expect(actions.execute('session.export', input, context)).resolves.toEqual({ ok: true, result: saved });
      await expect(executor(disconnectedClient).execute('session.export', input, context))
        .resolves.toMatchObject({ ok: false, errorCode: 'unavailable', error: 'noClient' });
    },
  );

  it.each([
    { turn: 'the owner’s own', accountId: 'alice', delivered: true },
    { turn: 'a contributor’s', accountId: 'bob', delivered: false },
    { turn: 'an unnamed', accountId: null, delivered: true },
  ] as const)('runs a client Action unless the turn names another person ($turn turn)', async ({ accountId, delivered }) => {
    const sessionId = 'shared-session';
    const deliveries: string[] = [];
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (_method, raw, options) => {
        deliveries.push(UiActionDispatchRequestV1Schema.parse(raw).actionId);
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: { results: [] } } } };
      },
    };
    const result = await executor(client).execute('inbox.mark_all_read', { targets: [] }, {
      surface: 'agent', authority: 'account_automation', serverId: 'home', defaultSessionId: sessionId,
      runtimeAccountId: 'alice', bypassApprovals: true,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      ...(accountId ? { actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({
        requestRef: 'admitted-turn', requester: { serverId: 'home', accountId },
        persona: { serverId: 'home', sessionId }, origin: null,
      }) } : {}),
    });
    expect(result).toMatchObject(delivered ? { ok: true } : { ok: false, errorCode: 'client_not_available' });
    expect(deliveries).toEqual(delivered ? ['inbox.mark_all_read'] : []);
  });

  it.each([
    { turn: 'the owner’s own', accountId: 'alice', read: true },
    { turn: 'a contributor’s', accountId: 'bob', read: false },
  ] as const)('reads the owner’s Inbox without an open App only on the Session owner’s own turn ($turn turn)', async ({ accountId, read }) => {
    const sessionId = 'shared-session';
    const headlessReads: string[] = [];
    const actions = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      clientActionExecute: createClientActionReverseDispatcher(() => disconnectedClient),
      appShellAction: async ({ actionId }) => { headlessReads.push(actionId); return { status: 'unavailable' }; },
      settingsDeclarationAction: createCliSettingsDeclarationAction({}) });
    const result = await actions.execute('inbox.get', {}, {
      surface: 'agent', authority: 'account_automation', serverId: 'home', defaultSessionId: sessionId,
      runtimeAccountId: 'alice', bypassApprovals: true,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({
        requestRef: 'admitted-turn', requester: { serverId: 'home', accountId },
        persona: { serverId: 'home', sessionId }, origin: null,
      }),
    });
    expect(headlessReads).toEqual(read ? ['inbox.get'] : []);
    if (!read) expect(result).toMatchObject({ ok: false, errorCode: 'client_not_available' });
  });

  it('routes Side Chat window Actions to the requester’s App and refuses another requester before delivery', async () => {
    const sessionId = 'shared-session';
    // Another person's request about any other Session is refused before the App rule is asked.
    const target = { serverId: 'home', sessionId };
    const record = { kind: 'workflow', id: 'workflow' };
    const cases = [
      { actionId: SIDE_CHAT_ACTION_IDS.open, input: { target, clientId: 'chosen-app' }, result: { status: 'applied' } },
      { actionId: SIDE_CHAT_ACTION_IDS.list, input: { serverId: target.serverId, record },
        result: { status: 'ready', sessions: [{ ...target, createdAt: 123 }], nextCursor: null } },
    ] as const;
    const deliveries: string[] = [];
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, raw, options) => {
        const { actionId, input, result } = cases[deliveries.length]!;
        deliveries.push(actionId);
        expect(method).toBe(RPC_METHODS.UI_ACTION_EXECUTE);
        expect(UiActionDispatchRequestV1Schema.parse(raw)).toMatchObject({ actionId, input });
        expect(options.answeringClient).toEqual({ requireSingle: true,
          ...('clientId' in input ? { clientId: input.clientId } : {}) });
        expect(options.principalAccountId).toBe('alice');
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result } } };
      },
    };
    const actions = executor(client);
    const base = { surface: 'agent', authority: 'account_automation', serverId: 'home',
      defaultSessionId: sessionId, runtimeAccountId: 'alice',
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } } as const;
    for (const accountId of ['bob', 'alice']) {
      const actionRequestAttributionV1 = ActionRequestAttributionV1Schema.parse({
        requestRef: 'admitted-turn', requester: { serverId: 'home', accountId },
        persona: { serverId: 'home', sessionId }, origin: null,
      });
      for (const { actionId, input, result } of cases) {
        await expect(actions.execute(actionId, input, {
          ...base, actionRequestAttributionV1,
          ...(actionId === SIDE_CHAT_ACTION_IDS.open ? { bypassApprovals: true } : {}),
        }))
          .resolves.toMatchObject(accountId === 'alice'
            ? { ok: true, result } : { ok: false, errorCode: 'client_not_available' });
      }
    }
    expect(deliveries).toEqual(cases.map(({ actionId }) => actionId));
  });

  it('reads the Runs view outside the invoking Session and addresses the next change to its answering client', async () => {
    const { get, set } = WORKFLOW_RUN_VIEW_ACTION_IDS;
    const view = { searchQuery: '', filters: {}, selectedSpaceId: 'all', coverage: 'complete', visibleKeys: ['run-a'] };
    const candidates = [{ id: 'viewer', deviceLabel: 'My phone' }];
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, payload, options) => {
        expect(method).toBe(RPC_METHODS.UI_ACTION_EXECUTE);
        const { actionId, input } = UiActionDispatchRequestV1Schema.parse(payload);
        options.onIssued();
        if (actionId === get) {
          expect(options.answeringClient).toEqual({ requireSingle: true, includeCandidates: true });
          return { ok: true, result: { v: 1, execution: { ok: true, result: view } },
            answeringClientId: 'viewer', answeringClientIds: ['viewer'], answeringClients: candidates };
        }
        expect(actionId).toBe(set);
        expect(input).toEqual({ clientId: 'viewer', searchQuery: 'release' });
        expect(options.answeringClient).toEqual({ clientId: 'viewer', requireSingle: true });
        return { ok: true, result: { v: 1, execution: { ok: true, result: { ok: true } } } };
      },
    };
    const action = executor(client);
    const context = { surface: 'agent' as const, authority: 'account_automation' as const, defaultSessionId: 'background-session' };
    expect(await action.execute(get, {}, context)).toEqual({ ok: true,
      result: { ...view, answeringClientId: 'viewer', answeringClientIds: ['viewer'], answeringClients: candidates } });
    expect(await action.execute(set, { clientId: 'viewer', searchQuery: 'release' }, context))
      .toEqual({ ok: true, result: { ok: true } });
  });

  it('discovers connected theme devices across Sessions through the Account-wide receiver', async () => {
    const devices = [{ id: 'viewer', deviceLabel: 'My phone' }, { id: 'desktop', deviceLabel: null }];
    const deliveries: { method: string; payload: unknown; selector: unknown }[] = [];
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (method, payload, options) => {
        deliveries.push({ method, payload, selector: options.answeringClient });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: { themes: [] } } },
          answeringClientId: 'viewer', answeringClientIds: devices.map(device => device.id),
          answeringClients: method === RPC_METHODS.UI_ACTION_EXECUTE ? devices : devices.slice(0, 1) };
      },
    };
    expect(await executor(client).execute('appearance.themes.list', { includeDevices: true },
      { surface: 'agent', authority: 'account_automation', defaultSessionId: 'theme-session' }))
      .toEqual({ ok: true, result: { themes: [], devices } });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].method).toBe(RPC_METHODS.UI_ACTION_EXECUTE);
    expect(deliveries[0].selector).toEqual({ requireSingle: true, includeCandidates: true });
    expect(UiActionDispatchRequestV1Schema.parse(deliveries[0].payload)).toMatchObject({
      actionId: 'appearance.themes.list', input: { includeDevices: false },
    });
  });

  it('addresses an explicit theme client outside the caller Session and preserves a disconnected-client code', async () => {
    const deliveries: { method: string; payload: unknown; selector: unknown }[] = [];
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (method, payload, options) => {
        deliveries.push({ method, payload, selector: options.answeringClient });
        return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
      },
    };
    expect(await executor(client).execute('appearance.themes.apply', {
      ref: { kind: 'artifact', id: 'shared-theme' }, mode: 'light', clientId: 'other-device',
    }, { surface: 'agent', authority: 'account_automation', defaultSessionId: 'theme-session' }))
      .toMatchObject({ ok: false, errorCode: 'client_not_connected' });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].method).toBe(RPC_METHODS.UI_ACTION_EXECUTE);
    expect(deliveries[0].selector).toEqual({ clientId: 'other-device', requireSingle: true });
    expect(UiActionDispatchRequestV1Schema.parse(deliveries[0].payload)).toMatchObject({
      actionId: 'appearance.themes.apply', input: { clientId: 'other-device' },
    });
  });

  it('keeps mounted diagnostics on the admitted Voice Run frontdoor', async () => {
    const voiceRun = { runId: 'voice-run', sessionId: 'source-session', occurrenceId: 'occurrence', turnId: 'turn', actionRequestId: 'effect' };
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (method, payload, options) => {
        if (method !== voiceRunActionClientRpcMethod(voiceRun.runId)) return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        expect(VoiceRunActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ voiceRun });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: false, errorCode: 'disabled', error: 'disabled' } } };
      },
    }), voiceRun);
    expect(await dispatch({ actionId: 'browser.diagnostics.eval', input: {
      v: 1, browserSessionId: 'browser', viewId: 'view', evalRequestId: 'eval', navigationGeneration: 0,
      tier: 'injectedPage', expression: '1 + 1', objectGroupId: 'group', diagnosticsInteractionEnabled: true, timeoutMs: 3000,
    }, context: { surface: 'agent', authority: 'account_automation', defaultSessionId: 'source-session' } }))
      .toEqual({ ok: false, errorCode: 'disabled', error: 'disabled' });
  });
  it.each([
    { actionId: 'session.target.primary.set', input: { serverId: 'home', sessionId: 'target-session' } },
    { actionId: 'session.target.tracked.set', input: { sessionAddresses: [{ serverId: 'home', sessionId: 'target-session' }] } },
    { actionId: 'session.organization.appearance.set', input: { sessionId: 'target-session', color: null } },
    { actionId: 'projects.organization.color.set', input: { workspaceKey: 'project-group', color: null } },
  ] as const)('routes explicit Account changes $actionId while the invoking Session is backgrounded', async ({ actionId, input }) => {
    const result = getActionSpec(actionId).outputSchema!.parse(actionId === 'session.target.tracked.set'
      ? { ok: true, status: 'ok', sessionIds: ['target-session'],
          sessionAddresses: [{ serverId: 'home', sessionId: 'target-session' }], sessions: [] }
      : { status: 'applied' });
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, _payload, options) => {
        if (method !== RPC_METHODS.UI_ACTION_EXECUTE) return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result } } };
      },
    }));
    expect(await dispatch({ actionId, input,
      context: { surface: 'agent', authority: 'account_automation', defaultSessionId: 'background-agent' } }))
      .toEqual({ ok: true, result });
  });
  it('routes Usage history to the Account client while the invoking Session is backgrounded', async () => {
    const input = { query: normalizeUsageQuery({ period: { relative: '90days' } }), operation: 'status' as const };
    const result = { status: 'idle', progress: { selected: 0, notRead: 0, completed: 0, failed: 0 } };
    const methods: string[] = [];
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, payload, options) => {
        methods.push(method);
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId: 'usage.history.read', input });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result } } };
      },
    }));
    expect(await dispatch({ actionId: 'usage.history.read', input,
      context: { surface: 'agent', authority: 'account_automation', defaultSessionId: 'background-agent' } }))
      .toEqual({ ok: true, result });
    expect(methods).toEqual([RPC_METHODS.UI_ACTION_EXECUTE]);
  });
  it('changes Space membership through the answering Account client while the invoking Session is backgrounded', async () => {
    const input = { sessionId: 'target-session', operation: 'add' as const, spaceId: 'space',
      spaceSettingsTarget: { serverId: 'catalog-home', accountId: 'catalog-account' } };
    const result = getActionSpec('session.space_membership.set').outputSchema!.parse({
      sessionId: input.sessionId, operation: input.operation, spaceId: input.spaceId,
      tagIds: ['membership-tag'], smartMatchMayRemain: false,
    });
    const methods: string[] = [];
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, payload, options) => {
        methods.push(method);
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId: 'session.space_membership.set', input });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result } } };
      },
    }));
    expect(await dispatch({ actionId: 'session.space_membership.set', input,
      context: { surface: 'agent', authority: 'account_automation', defaultSessionId: 'background-agent' } }))
      .toEqual({ ok: true, result });
    expect(methods).toEqual([RPC_METHODS.UI_ACTION_EXECUTE]);
  });
  it.each(['agent', 'mcp', 'cli'] as const)('opens a workspace tab from %s on the exact answering client with the caller Session backgrounded', async surface => {
    const input = { href: '/settings/notifications', mode: 'newTab', reuseExisting: false, clientId: 'usage-app' };
    const result = getActionSpec('workspace.tabs.open').outputSchema!.parse({ ok: true });
    const effects: string[] = [];
    const caller = executor({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, payload, options) => {
        if (method !== RPC_METHODS.UI_ACTION_EXECUTE) return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        expect(options.answeringClient).toEqual({ clientId: input.clientId, requireSingle: true });
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId: 'workspace.tabs.open', input,
          context: { defaultSessionId: 'background-agent' } });
        options.onIssued();
        effects.push(input.href);
        return { ok: true, result: { v: 1, execution: { ok: true, result } } };
      },
    });
    expect(await caller.execute('workspace.tabs.open', input,
      { surface, authority: 'account_automation', defaultSessionId: 'background-agent' })).toEqual({ ok: true, result });
    expect(effects).toEqual([input.href]);
  });

  it.each(['agent', 'mcp', 'cli'] as const)('routes a named dashboard from %s to the answering App while the caller Session is in the background', async surface => {
    const input = WidgetInstanceActionInputSchemasV1['widgets.area.layout.select'].parse({ surface: {
      serverId: 'home', accountId: 'viewer', owner: { kind: 'corePage', pageId: 'usage', area: 'main', layoutId: 'costs' },
    } });
    const result = getActionSpec('widgets.area.layout.select').outputSchema!.parse({
      ...input,
    });
    let selections = 0;
    const caller = executor({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, payload, options) => {
        if (method !== RPC_METHODS.UI_ACTION_EXECUTE) return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId: 'widgets.area.layout.select', input,
          context: { defaultSessionId: 'background-agent' } });
        options.onIssued();
        selections++;
        return { ok: true, result: { v: 1, execution: { ok: true, result } } };
      },
    });
    expect(await caller.execute('widgets.area.layout.select', input,
      { surface, authority: 'account_automation', defaultSessionId: 'background-agent' })).toEqual({ ok: true, result });
    expect(selections).toBe(1);
  });

  it.each(['sessionBoard', 'companion'] as const)('routes widget refresh to its explicit %s owner instead of the caller Session', async kind => {
    const input = WidgetInstanceActionInputSchemasV1['widgets.item.refresh'].parse({ ref: {
      surface: { serverId: 'home', accountId: 'viewer', owner: { kind, sessionId: 'widget-session' } }, instanceId: 'checks',
    } });
    const result = getActionSpec('widgets.item.refresh').outputSchema!.parse({ ...input, status: 'refreshed' });
    const calls: string[] = [];
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (method, _payload, options) => {
        calls.push(method);
        if (method !== sessionUiActionClientRpcMethod() || options.answeringClient?.sessionId !== 'widget-session') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result } } };
      },
    }));
    expect(await dispatch({ actionId: 'widgets.item.refresh', input,
      context: { surface: 'agent', authority: 'account_automation', defaultSessionId: 'background-agent' } })).toEqual({ ok: true, result });
    expect(calls).toEqual([sessionUiActionClientRpcMethod()]);
  });

  it.each([
    { actionId: 'session.messages.pins', input: { op: 'read', sessionId: 'target-session' }, result: { status: 'ready', sessionId: 'target-session', pins: [] } },
    { actionId: 'links.openExternal', input: { url: 'https://example.test/docs' }, result: { status: 'opened' } },
    { actionId: 'file.view.preference.set', input: { mutation: { kind: 'select',
      selector: { kind: 'extension', value: '.md' }, viewer: { kind: 'builtin' } } },
      result: { status: 'applied', settingsVersion: 2 } },
  ] as const)('routes $actionId from a background Agent through the Account answering client', async ({ actionId, input, result }) => {
    const methods: string[] = [];
    const caller = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"session.messages.pins": Object.keys(ActionSurfaceSchema.shape), "links.openExternal": Object.keys(ActionSurfaceSchema.shape), "file.view.preference.set": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(),

      clientActionExecute: createClientActionReverseDispatcher(() => ({
        hasConnectedClientRpcHandler: () => true,
        callConnectedClientRpc: async (method, payload, options) => {
          methods.push(method);
          expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId,
            input, context: { defaultSessionId: 'background-agent' } });
          options.onIssued();
          return { ok: true, result: { v: 1, execution: { ok: true, result } } };
        },
      })),
    });
    expect(await caller.execute(actionId, { ...input, clientId: 'links-client' },
      { surface: 'agent', authority: 'account_automation', defaultSessionId: 'background-agent' }))
      .toEqual({ ok: true, result });
    expect(methods).toEqual([RPC_METHODS.UI_ACTION_EXECUTE]);
  });

  it('routes projects.sources.moveToTeam to the Account answering client only after a person approves the background Agent request', async () => {
    const actionId = PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1;
    const input = { serverId: 'home', sourceId: 'source', expectedRevision: 1,
      teamId: 'team', requestKey: 'move-1', clientId: 'chosen-app' };
    const result = { kind: 'held', childOperations: [] } as const;
    const artifactId = 'source-move-approval';
    const methods: string[] = [];
    let stored: ReturnType<typeof ApprovalRequestV2Schema.parse> | null = null;
    const actions = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => ActionsSettingsV1Schema.parse({
        v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] },
      }),
      clientActionExecute: createClientActionReverseDispatcher(() => ({
        hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
        callConnectedClientRpc: async (method, payload, options) => {
          methods.push(method);
          expect(options.principalAccountId).toBe('alice');
          expect(options.answeringClient).toEqual({ clientId: 'chosen-app', requireSingle: true });
          expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({
            actionId, input: { serverId: 'home', sourceId: 'source', expectedRevision: 1,
              teamId: 'team', requestKey: 'move-1' }, context: { defaultSessionId: iconSessionId },
          });
          options.onIssued();
          return { ok: true, result: { v: 1, execution: { ok: true, result } } };
        },
      })),
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => {
        if (!stored) throw new Error('Missing Source move approval');
        const transition = decideApprovalRequestTransition(stored, request);
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
    });
    const account = { serverId: 'home', serverIdentityId: 'stable-home', runtimeAccountId: 'alice' } as const;
    await expect(actions.execute(actionId, input, {
      ...account, surface: 'agent', authority: 'account_automation', actionRequestId: 'source-move',
      actionCaller: iconSessionCaller, actionRequestAttributionV1: iconRequester('alice'),
      defaultSessionMachineId: 'alice-machine',
    })).resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId, actionId } });
    expect(stored).toMatchObject({ status: 'open', actionId, actionArgs: input,
      approval: { flow: 'deferred', result: 'required' }, deciderRequirement: 'person' });
    expect(methods).toEqual([]);

    await expect(actions.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
      ...account, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    })).resolves.toMatchObject({ ok: true });
    expect(stored).toMatchObject({ status: 'executed', execution: { ok: true, result } });
    expect(methods).toEqual([RPC_METHODS.UI_ACTION_EXECUTE]);
  });

  it.each([
    { clientId: 'app-b', clients: ['app-a', 'app-b'], expected: 'opened' },
    { clientId: undefined, clients: ['app-b'], expected: 'opened' },
    { clientId: undefined, clients: ['app-a', 'app-b'], expected: 'client_ambiguous' },
    { clientId: 'disconnected', clients: ['app-a', 'app-b'], expected: 'client_not_available' },
  ])('chooses a client for session.open: $expected ($clientId)', async ({ clientId, clients, expected }) => {
    const { selectRpcTarget } = await import('../../../../server/sources/app/api/socket/rpc/rpcTargetSelection');
    const effects: string[] = [];
    const sessionId = `c${'a'.repeat(24)}`;
    const targets = clients.map(id => ({ id, data: { rpcDeviceLabel: id === 'app-a' ? 'My phone' : null }, timeout: () => ({ emitWithAck: async () => {
      effects.push(id);
      return { v: 1, execution: { ok: true, result: { status: 'opened', sessionId, serverId: 'home' } } };
    } }) }));
    const caller = executor({ hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, payload, options) => {
        expect(UiActionDispatchRequestV1Schema.safeParse(payload).success).toBe(true);
        const selection = selectRpcTarget({ targets, answeringClient: options.answeringClient });
        if (selection.type === 'ambiguous') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_AMBIGUOUS,
          answeringClients: selection.clients };
        if (selection.type !== 'target') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        options.onIssued();
        return { ok: true, result: await selection.target.timeout(0).emitWithAck('rpc-request', {}) };
      } });
    const result = await caller.execute('session.open', { sessionId, ...(clientId ? { clientId } : {}) },
      { surface: 'cli', authority: 'account_automation' });
    if (expected === 'opened') {
      expect(result).toMatchObject({ ok: true, result: { status: 'opened', sessionId } });
      expect(effects).toEqual(['app-b']);
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: expected });
      expect(effects).toEqual([]);
      if (expected === 'client_ambiguous') expect(result).toMatchObject({ details: {
        clients: clients.map(id => ({ id, deviceLabel: id === 'app-a' ? 'My phone' : null })), recovery: { inputField: 'clientId' },
      } });
    }
  });
  it.each([undefined, 'mounted-app'])('delivers admitted diagnostics only to the exact mounted view (clientId=%s)', async clientId => {
    const { selectRpcTarget } = await import('../../../../server/sources/app/api/socket/rpc/rpcTargetSelection');
    const view = { browserSessionId: 'mounted-browser', viewId: 'mounted-view' };
    const result = BrowserDiagnosticsEvalResultV1Schema.parse({ v: 1, evalRequestId: 'eval', viewId: view.viewId, navigationGeneration: 0,
      tier: 'injectedPage', audited: true, status: 'completed', result: { type: 'number', value: 2 } });
    const effects: string[] = [];
    const receiver = (id: string) => ({ id, timeout: () => ({ emitWithAck: async () => {
      effects.push(id);
      return result;
    } }) });
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => false,
      callConnectedClientRpc: async (method, payload, options) => {
        expect(options.timeoutMs).toBe(3000);
        const targets = method === uiBrowserAutomationDispatchMethod(view)
          ? [receiver('mounted-app')] : [receiver('other-app'), receiver('mounted-app')];
        const selection = selectRpcTarget({ targets, answeringClient: options.answeringClient });
        if (selection.type === 'ambiguous') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_AMBIGUOUS };
        if (selection.type !== 'target') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        expect(UiBrowserAutomationDispatchRequestV1Schema.parse(payload)).toMatchObject({
          actionId: 'browser.diagnostics.eval', sessionId: 'source-session', authority: 'account_automation',
        });
        options.onIssued();
        return { ok: true, result: await selection.target.timeout(0).emitWithAck('rpc-request', {}) };
      },
    }));
    expect(await dispatch({ actionId: 'browser.diagnostics.eval', input: {
      v: 1, ...view, evalRequestId: 'eval', navigationGeneration: 0, tier: 'injectedPage',
      expression: '1 + 1', objectGroupId: 'group', diagnosticsInteractionEnabled: true, timeoutMs: 3000,
      ...(clientId ? { clientId } : {}),
    }, context: { surface: 'agent', authority: 'account_automation', defaultSessionId: 'source-session' } }))
      .toEqual({ ok: true, result });
    expect(effects).toEqual(['mounted-app']);
  });
  it.each([
    { actionId: 'notifications.sounds.preview', input: {}, defaultSessionId: undefined },
    { actionId: 'ui.voice_global.history.search', input: {}, defaultSessionId: 'background-agent-session' },
    { actionId: 'settings.invoke', input: { anchor: 'voiceConversations.provider.happier.agent.codex/realtime-codex.globalConnectedServices',
      input: { kind: 'voice_connected_services', expectedSettingsVersion: 1, value: null } }, defaultSessionId: 'background-agent-session' },
  ] as const)('refuses $actionId when two connected Apps can answer', async ({ actionId, input, defaultSessionId }) => {
    const { selectRpcTarget } = await import('../../../../server/sources/app/api/socket/rpc/rpcTargetSelection');
    let effects = 0;
    const receiver = (id: string) => ({ id, timeout: () => ({ emitWithAck: async () => {
      effects++;
      return { v: 1, execution: { ok: true, result: { notificationId: id } } };
    } }) });
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, _request, options) => {
        const selection = selectRpcTarget({ targets: [receiver('app-b'), receiver('app-a')],
          answeringClient: options.answeringClient });
        if (selection.type === 'ambiguous') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_AMBIGUOUS };
        if (selection.type !== 'target') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        options.onIssued();
        return { ok: true, result: await selection.target.timeout(0).emitWithAck('rpc-request', {}) };
      },
    }));
    expect(await dispatch({ actionId, input, context: { surface: 'mcp', ...(defaultSessionId ? { defaultSessionId } : {}) } }))
      .toMatchObject({ ok: false, errorCode: 'client_ambiguous' });
    expect(effects).toBe(0);
  });
  it.each([
    { actionId: 'ui.find', input: { op: 'set', query: 'needle' }, errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN },
    { actionId: 'ui.find', input: { op: 'set', query: 'needle' }, errorCode: 'MACHINE_RPC_TIMEOUT' },
  ] as const)('preserves issued $actionId $errorCode through approval settlement', async ({ actionId, input, errorCode }) => {
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, _request, options) => {
        options.onIssued();
        return { ok: false, errorCode };
      },
    }));
    const failure = await dispatch({ actionId, input,
      context: { surface: 'agent', defaultSessionId: 'invoking-session' } });
    expect(failure)
      .toMatchObject({ ok: false, errorCode: 'outcome_uncertain', details: {
        reason: 'client_rpc_transport_failure', errorCode,
      } });
    if (failure.ok) throw new Error('Expected the issued transport failure');
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'agent', sessionId: 'invoking-session' }, requestedSurface: 'agent', actionId,
      actionArgs: input, summary: 'Review client action', decision: { kind: 'approve', decidedAtMs: 2 }, executionOriginV1: {
        v: 1, authority: 'account_automation', surface: 'agent',
        caller: { kind: 'session', sessionId: 'invoking-session', starterDepth: 0, turnDepth: 0 },
        serverId: 'home', accountId: 'account', machineId: 'machine', actionId, requestId: 'request',
      } });
    const settled = projectSettledApprovalExecution({ request, actionId, exec: failure, dispatchEffectAttempted: true, executedAtMs: 3 });
    const stored = StoredApprovalRequestSchema.parse(settled.request);
    expect(stored.status).toBe('outcome_unknown');
    expect(stored.execution).not.toHaveProperty('effectAttempted');
    expect(readApprovalExecutionFailure(stored)).toEqual(failure);
  });
  it('reports a failed conversation-search read without claiming an uncertain effect', async () => {
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, _request, options) => {
        options.onIssued();
        return { ok: false, errorCode: 'RPC_REQUEST_TIMEOUT' };
      },
    }));
    expect(await dispatch({ actionId: 'search.conversations', input: {
      query: { v: 1, query: 'needle', scope: { type: 'global' }, mode: 'auto' },
    }, context: { surface: 'agent', defaultSessionId: 'invoking-session' } }))
      .toMatchObject({ ok: false, errorCode: 'RPC_REQUEST_TIMEOUT' });
  });

  it('recognizes an encrypted receiver refusal after its Session handler was withdrawn', async () => {
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, _request, options) => {
        options.onIssued();
        return { ok: true, result: { error: 'RPC method not found', errorCode: 'RPC_METHOD_NOT_FOUND' } };
      },
    }));
    expect(await dispatch({ actionId: 'session.pending.next', input: {},
      context: { surface: 'agent', defaultSessionId: 'previous-session' } }))
      .toEqual({ ok: true, result: { status: 'unavailable', reason: 'noClient' } });
  });

  it.each([
    { response: { errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }, errorCode: 'client_not_available' },
    { response: { v: 1, execution: clientActionUnavailable('settings.get') }, errorCode: 'unavailable' },
  ])('keeps an exact client refusal terminal instead of falling back to a headless Settings owner: $errorCode', async ({ response, errorCode }) => {
    const caller = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      clientActionExecute: createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async () => ({ ok: true, result: response }),
    })), settingsDeclarationAction: createCliSettingsDeclarationAction({}) });
    expect(await caller.execute('settings.get', { anchor: 'machines.administrationTarget', key: 'agents', clientId: 'retired-app' },
      { surface: 'agent', authority: 'account_automation' }))
      .toMatchObject({ ok: false, errorCode });
  });

  it.each([
    { actionId: 'notifications.sounds.preview', input: {}, sessionId: 'invoking-session' },
    { actionId: 'ui.find', input: { op: 'read' }, sessionId: 'invoking-session' },
    { actionId: 'ui.prompts.picker.open', input: {}, sessionId: 'invoking-session' },
    { actionId: 'ui.prompts.picker.select', input: { composerRef: { kind: 'session', sessionId: 'target-session' }, selection: { kind: 'doc', artifactId: 'doc' } }, sessionId: 'target-session' },
    { actionId: 'ui.prompts.picker.apply', input: { composerRef: { kind: 'session', sessionId: 'target-session' }, mode: 'send' }, sessionId: 'target-session' },
    { actionId: 'ui.prompts.history', input: { composerRef: { kind: 'session', sessionId: 'target-session' }, op: 'page' }, sessionId: 'target-session' },
    { actionId: 'ui.prompts.picker.open', input: { composerRef: { kind: 'session', sessionId: 'target-session' } }, sessionId: 'target-session' },
    { actionId: 'composer.transaction.apply', input: { scope: { serverId: 'home', accountId: 'account' },
      ref: { kind: 'session', sessionId: 'target-session' }, transaction: { expectedRevision: 1,
        operations: [{ kind: 'text.insert', position: { offset: 0 }, text: 'needle' }] } }, sessionId: 'target-session' },
  ] as const)('addresses $actionId to the client viewing its Session without generic fallback', async ({ actionId, input, sessionId }) => {
    const method = `${RPC_METHODS.UI_ACTION_EXECUTE}.session`;
    const delivered: string[] = [];
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (actual, request, options) => {
        delivered.push(actual);
        expect(request).toMatchObject({ sessionId });
        expect(actual).toBe(method);
        expect(options.answeringClient).toEqual({ requireSingle: true, sessionId });
        return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
      },
    };
    const dispatch = createClientActionReverseDispatcher(() => client);
    const result = await dispatch({ actionId, input, context: { surface: 'agent', defaultSessionId: 'invoking-session' } });
    expect(delivered).toEqual([method]);
    expect(result).not.toMatchObject({ errorCode: 'outcome_uncertain' });
  });
  it('lets the authenticated server select a connected client after a missed availability advertisement', async () => {
    const methods: string[] = [];
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => false,
      callConnectedClientRpc: async (method, _payload, options) => {
        methods.push(method);
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: { status: 'none' } } } };
      },
    }));
    expect(await dispatch({ actionId: 'session.pending.next', input: {},
      context: { surface: 'agent', defaultSessionId: 'invoking-session' } }))
      .toEqual({ ok: true, result: { status: 'none' } });
    expect(methods).toEqual([sessionUiActionClientRpcMethod()]);
  });
  it.each([
    { actionId: 'ui.voice_global.history.search', input: { refresh: true }, result: { sessionId: null, loadedRowCount: 0, hasMore: null, rows: [] } },
    { actionId: 'ui.voice_global.brief.close', input: {}, result: { status: 'closed', attemptId: null } },
    { actionId: 'settings.invoke', input: { anchor: 'voiceConversations.provider.happier.agent.codex/realtime-codex.globalConnectedServices',
      input: { kind: 'voice_connected_services', expectedSettingsVersion: 1, value: null } }, result: { anchor: 'voiceConversations.provider.happier.agent.codex/realtime-codex.globalConnectedServices', status: 'completed' } },
  ] as const)('delivers $actionId from a Session Agent while the connected client views Home or Settings', async ({ actionId, input, result }) => {
    const delivered: string[] = [];
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, _request, options) => {
        delivered.push(method);
        if (method !== RPC_METHODS.UI_ACTION_EXECUTE) return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
        expect(options.answeringClient).toEqual({ requireSingle: true });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result } } };
      },
    }));
    expect(await dispatch({ actionId, input, context: { surface: 'agent', defaultSessionId: 'invoking-session' } }))
      .toEqual({ ok: true, result });
    expect(delivered).toEqual([RPC_METHODS.UI_ACTION_EXECUTE]);
  });

  it('explains how to recover History when no signed-in client is connected', async () => {
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => false,
      callConnectedClientRpc: async () => ({ ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' }),
    }));
    expect(await dispatch({ actionId: 'ui.voice_global.history.search', input: {}, context: { surface: 'agent', defaultSessionId: 'invoking-session' } }))
      .toMatchObject({ ok: false, errorCode: 'unavailable', details: { reason: 'client_unavailable', recovery: { kind: 'connect_client' } } });
  });

  describe.each([
    { actionId: 'ui.current_context.read', input: {}, result: {
      navigation: { area: 'settings', screen: 'usage' }, commands: [],
    } },
    { actionId: 'ui.current_context.command.invoke', input: { commandId: 'current-ui:usage:period' },
      result: { value: null, commandTitle: 'Last 30 days' } },
  ] as const)('requester of $actionId', ({ actionId, input, result }) => {
    const sessionId = 'shared-session';
    const actionCaller = { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } as const;
    const context = { surface: 'agent', authority: 'account_automation', serverId: 'home',
      runtimeAccountId: 'alice', defaultSessionId: sessionId, actionCaller } as const;
    const attribution = (accountId: string | null) => ActionRequestAttributionV1Schema.parse({
      requestRef: 'admitted-turn', requester: accountId === null ? null : { serverId: 'home', accountId },
      persona: { serverId: 'home', sessionId }, origin: null,
    });
    const refusal = { ok: false, errorCode: 'client_not_available' };
    const screenMethod = `${RPC_METHODS.UI_ACTION_EXECUTE}.current-context.read`;
    const voiceRun = { runId: 'voice-run', sessionId, occurrenceId: 'occurrence', turnId: 'turn', actionRequestId: 'effect' };

    function answeringApp({ voice = false }: { voice?: boolean } = {}) {
      const deliveries: string[] = [];
      const method = voice ? voiceRunActionClientRpcMethod(voiceRun.runId) : screenMethod;
      const client: ClientActionMachineRpc = {
        hasConnectedClientRpcHandler: actual => actual === method,
        callConnectedClientRpc: async (actual, payload, options) => {
          deliveries.push(actual);
          expect(actual).toBe(method);
          expect(options.principalAccountId).toBe('alice');
          if (voice) expect(VoiceRunActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId, input, voiceRun });
          else {
            expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId, input });
            expect(options.answeringClient).toEqual({ requireSingle: true });
          }
          options.onIssued();
          return { ok: true, result: { v: 1, execution: { ok: true, result } } };
        },
      };
      return { deliveries, client };
    }

    it('reaches the principal’s App for her own turn', async () => {
      const app = answeringApp();
      await expect(executor(app.client).execute(actionId, input, { ...context,
        actionRequestAttributionV1: attribution('alice') })).resolves.toEqual({ ok: true, result });
      expect(app.deliveries).toEqual([screenMethod]);
    });

    it('sends a Side Chat turn only to its claimed renderer even when a sibling can answer', async () => {
      const sideChatUiRouteV1 = { rendererId: 'side-chat-renderer', recordPin: { kind: 'workflow', id: 'record-a' } };
      const exactMethod = SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD;
      const deliveries: string[] = [];
      let claimedRendererConnected = true;
      const client: ClientActionMachineRpc = {
        hasConnectedClientRpcHandler: method => method === screenMethod || (method === exactMethod && claimedRendererConnected),
        callConnectedClientRpc: async (method, payload, options) => {
          expect(method).toBe(exactMethod);
          expect(options.answeringClient).toEqual({ clientId: sideChatUiRouteV1.rendererId, requireSingle: true });
          expect(UiActionDispatchRequestV1Schema.parse(payload).context).toMatchObject({ sideChatUiRouteV1 });
          if (!claimedRendererConnected) return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
          deliveries.push(method);
          options.onIssued();
          return { ok: true, result: { v: 1, execution: { ok: true, result } } };
        },
      };
      const turn = { ...context, actionRequestAttributionV1: attribution('alice'), sideChatUiRouteV1 };
      const action = executor(client);
      await expect(action.execute(actionId, input, { ...turn, sideChatUiRouteV1: { ...sideChatUiRouteV1, rendererId: null } }))
        .resolves.toMatchObject(refusal);
      await expect(action.execute(actionId, input, turn)).resolves.toEqual({ ok: true, result });
      claimedRendererConnected = false;
      await expect(action.execute(actionId, input, turn)).resolves.toMatchObject(refusal);
      expect(deliveries).toEqual([exactMethod]);
    });

    it.each(['approve', 'reject'] as const)('settles a required Side Chat Action through its original waiter after %s', async decision => {
      const approval = createBlockingApprovalCoordinator();
      let joinedWaiter!: () => void;
      const waiterReady = new Promise<void>(resolve => { joinedWaiter = resolve; });
      const artifactId = 'side-chat-screen-approval';
      const deliveries: string[] = [];
      const sideChatUiRouteV1 = { rendererId: 'original-side-chat' };
      let stored: ReturnType<typeof ApprovalRequestV2Schema.parse> | null = null;
      const client: ClientActionMachineRpc = {
        hasConnectedClientRpcHandler: method => method === SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD,
        callConnectedClientRpc: async (method, payload, options) => {
          expect(method).toBe(SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD);
          expect(UiActionDispatchRequestV1Schema.parse(payload).context.sideChatUiRouteV1).toEqual(sideChatUiRouteV1);
          const clientId = options.answeringClient?.clientId ?? 'unspecified';
          deliveries.push(clientId);
          options.onIssued();
          return { ok: true, result: { v: 1, execution: { ok: true, result } } };
        },
      };
      const action = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        clientActionExecute: createClientActionReverseDispatcher(() => client),
        readActionsSettings: () => ActionsSettingsV1Schema.parse({
          v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
        }),
        approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId }; },
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request }) => {
          if (!stored) throw new Error('Missing Side Chat approval');
          const transition = decideApprovalRequestTransition(stored, request);
          if (!transition.ok) return transition;
          stored = ApprovalRequestV2Schema.parse(request);
          return { ok: true };
        },
        approvalsWaitForDecision: async args => {
          const pending = approval.waitForDecision(args);
          joinedWaiter();
          const observed = await pending;
          return { ...observed, request: ApprovalRequestV2Schema.parse(observed.request) };
        },
        approvalsResolveBlockingDecision: approval.resolveBlockingDecision,
        isApprovalExecutionOriginCurrent: async () => true,
      });
      const pending = action.execute(actionId, input, { ...context, actionRequestId: 'side-chat-screen',
        actionRequestAttributionV1: attribution('alice'), sideChatUiRouteV1, defaultSessionMachineId: 'alice-machine',
        serverIdentityId: 'stable-home',
      });
      try {
        await expect(Promise.race([waiterReady.then(() => 'waiting'), pending])).resolves.toBe('waiting');
        expect(stored).toMatchObject({ status: 'open', approval: { flow: 'blocking', result: 'required' } });
        expect(deliveries).toEqual([]);
        expect(await action.execute('approval.request.decide', { artifactId, decision }, {
          surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'alice',
          serverIdentityId: 'stable-home',
        })).toMatchObject({ ok: true });
        if (decision === 'approve') {
          await expect(pending).resolves.toEqual({ ok: true, result });
          expect(deliveries).toEqual(['original-side-chat']);
        } else {
          await expect(pending).resolves.toMatchObject({ ok: false, errorCode: 'approval_rejected' });
          expect(deliveries).toEqual([]);
        }
      } finally {
        approval.dispose();
        await pending.catch(() => {});
      }
    });

    it('refuses detached approval creation for the Side Chat renderer', async () => {
      const artifacts: string[] = [];
      const action = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        approvalsCreate: async ({ request }) => { artifacts.push(request.actionId); return { artifactId: 'detached' }; },
      });
      const proposal = await action.execute('approval.request.create', {
        actionId, actionArgs: input, summary: 'Review the screen', createdBy: { surface: 'agent' },
      }, { ...context, actionRequestAttributionV1: attribution('alice'),
        serverIdentityId: 'stable-home', defaultSessionMachineId: 'alice-machine', actionRequestId: 'side-chat-explicit-proposal',
        sideChatUiRouteV1: { rendererId: 'side-chat-renderer' },
      });
      expect(proposal, JSON.stringify(proposal)).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
      expect(artifacts).toEqual([]);
    });

    it.each([
      ['another Account', attribution('bob')],
      ['a null requester', attribution(null)],
      ['no attribution', undefined],
    ] as const)('refuses a Session turn with %s before App delivery', async (_label, actionRequestAttributionV1) => {
      const app = answeringApp();
      const execution = await executor(app.client).execute(actionId, input, { ...context, actionRequestAttributionV1 });
      expect({ execution, deliveries: app.deliveries }).toMatchObject({ execution: refusal, deliveries: [] });
    });

    it('refuses absent requester attribution even when there is no principal Account', async () => {
      const app = answeringApp();
      const dispatch = createClientActionReverseDispatcher(() => app.client);
      const execution = await dispatch({ actionId, input, context: { ...context, runtimeAccountId: undefined } });
      expect({ execution, deliveries: app.deliveries }).toMatchObject({ execution: refusal, deliveries: [] });
    });

    it('refuses the ordinary child of a turn requested by another Account', async () => {
      const app = answeringApp();
      const nativeChoices = NativePermissionChoicesV1Schema.parse({
        requirementId: 'permission', source: 'test-provider',
        choices: [{ id: 'answer', label: 'Answer', decision: 'approved', scope: 'once', response: { approved: true },
          followUp: { actionId, input } }],
      });
      const actionExecutor = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        clientActionExecute: createClientActionReverseDispatcher(() => app.client),
        sessionStatusGet: async () => ({
          pendingRequests: [{ requestId: 'permission', kind: 'permission', tool: 'test-tool', nativeChoices }],
        }),
        sessionPermissionRespond: async () => ({ ok: true }),
      });
      const execution = await actionExecutor.execute('session.permission.respond', {
        sessionId, requestId: 'permission', nativeChoice: { requirementId: 'permission', choiceId: 'answer' },
      }, { ...context, bypassApprovals: true, actionRequestAttributionV1: attribution('bob') });
      expect({ execution, deliveries: app.deliveries }).toMatchObject({
        execution: { ...refusal, details: { answered: true, followUp: { actionId, input } } }, deliveries: [],
      });
    });

    if (actionId === 'ui.current_context.read') {
      it('refuses another Account’s read after the requester approves its replay', async () => {
        const { computeExternalActionRequestEnvelopeDigestV1, signExternalActionApprovalInputV1 } =
          await import('@happier-dev/protocol/actions/externalActionExecutionAuthorization');
        const app = answeringApp();
        const dispatch = createClientActionReverseDispatcher(() => app.client);
        const replayContexts: ActionExecutorContext[] = [];
        const artifactId = 'approve-screen-read';
        const requestId = 'screen-read';
        const serverIdentityId = 'stable-home';
        const target = { kind: 'machine', machineId: 'alice-machine' } as const;
        const source = { machineId: target.machineId, installationId: 'installation' };
        const actionRequestAttributionV1 = attribution('bob');
        const causalPermissionAuthority = { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } as const;
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-source', binding: {
          serverIdentityId, accountId: 'alice', custodianAccountId: 'alice', ...source, actionId, requestId, target,
          authentication: { kind: 'account', tokenEpoch: 0 },
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
          sessionActionOrigin: { v: 1, caller: actionCaller, sourceTurnId: 'bob-turn', callerPermissionMode: 'yolo',
            requestId, causalPermissionAuthority, actionRequestAttributionV1 },
          sessionActionSource: source,
        } });
        const key = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(39));
        let stored: ReturnType<typeof ApprovalRequestV2Schema.parse> | null = null;
        const actionExecutor = createActionExecutor({
          ...createUnavailableActionTransportDeps(),
          clientActionExecute: request => {
            replayContexts.push(request.context);
            return dispatch(request);
          },
          readActionsSettings: () => ActionsSettingsV1Schema.parse({
            v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
          }),
          approvalsCreate: async ({ request }) => {
            stored = ApprovalRequestV2Schema.parse(request);
            return { artifactId };
          },
          approvalsGet: async () => stored,
          approvalsUpdate: async ({ request }) => {
            if (!stored) throw new Error('Missing approval');
            const transition = decideApprovalRequestTransition(stored, request);
            if (!transition.ok) return transition;
            stored = ApprovalRequestV2Schema.parse(request);
            return { ok: true };
          },
          isApprovalExecutionOriginCurrent: async () => true,
          prepareApprovalExecutionAuthorization: async ({ authorization }) => ({ authorization }),
        });
        const opened = await actionExecutor.execute(actionId, input, { ...context, serverIdentityId, actionRequestId: requestId,
          callerPermissionMode: 'yolo', causalPermissionAuthority,
          sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: 'bob-turn', via: 'action' },
          actionRequestAttributionV1, externalActionExecutionAuthorization: authorization, externalActionTarget: target,
          signExternalActionApprovalInput: ({ authorization, ...args }) => signExternalActionApprovalInputV1({
            ...args, authorizationToken: authorization.token, privateKey: key.secretKey,
          }),
        });
        expect(opened).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId } });
        expect(stored).toMatchObject({ approval: { flow: 'deferred' }, requesterConfirmation: { requesterAccountId: 'bob' },
          executionOriginV1: { caller: actionCaller, actionRequestAttributionV1 } });
        expect(app.deliveries).toEqual([]);

        const decision = await actionExecutor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
          surface: 'rpc', authority: 'present_user', actionCaller: { kind: 'host' },
          serverId: 'home', serverIdentityId, runtimeAccountId: 'alice',
          requesterApprovalDecision: { sessionId, actor: { kind: 'accountUser', accountId: 'bob', relationship: 'sharedApprover' },
            isCurrent: async () => true },
        });
        expect(replayContexts, JSON.stringify(decision)).toMatchObject([{
          actionCaller, actionRequestAttributionV1,
        }]);
        expect(stored).toMatchObject({ status: 'failed', decision: { kind: 'approve', decidingAccountId: 'bob' }, execution: refusal });
        expect(app.deliveries).toEqual([]);
      });
    }

    it('delivers an admitted Voice Run through its own App frontdoor', async () => {
      const app = answeringApp({ voice: true });
      const dispatch = createClientActionReverseDispatcher(() => app.client, voiceRun);
      await expect(dispatch({ actionId, input, context })).resolves.toEqual({ ok: true, result });
      expect(app.deliveries).toEqual([voiceRunActionClientRpcMethod(voiceRun.runId)]);
    });

    it('delivers a direct person request without turn attribution', async () => {
      const app = answeringApp();
      await expect(executor(app.client).execute(actionId, input, { ...context, surface: 'cli',
        authority: 'present_user', actionCaller: { kind: 'host' } })).resolves.toEqual({ ok: true, result });
      expect(app.deliveries).toEqual([screenMethod]);
    });
  });
  it.each([
    { actionId: 'ui.prompts.picker.open', input: {} },
    { actionId: 'ui.prompts.picker.select', input: { selection: { kind: 'builtIn', token: '/help' } } },
    { actionId: 'ui.prompts.picker.apply', input: { mode: 'insert' } },
    { actionId: 'ui.prompts.history', input: { op: 'read' } },
  ] as const)('does not replace the explicit new-session composer for $actionId with the invoking Session', async ({ actionId, input }) => {
    const methods: string[] = [];
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (method, _request, options) => {
        methods.push(method);
        expect(options.answeringClient).toEqual({ requireSingle: true });
        return { ok: false, errorCode: 'RPC_CLIENT_AMBIGUOUS' };
      },
    }));
    expect(await dispatch({ actionId, input: { ...input, composerRef: { kind: 'newSession', instanceId: 'new-composer' } },
      context: { surface: 'agent', defaultSessionId: 'invoking-session' } }))
      .toMatchObject({ ok: false, errorCode: 'client_ambiguous' });
    expect(methods).toEqual([RPC_METHODS.UI_ACTION_EXECUTE]);
  });
  it.each(['cli-global', 'plugin-global'])('does not treat Account host label %s as a viewed Session', async defaultSessionId => {
    const methods: string[] = [];
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async method => {
        methods.push(method);
        return { ok: true, result: { v: 1, execution: { ok: true, result: { status: 'idle' } } } };
      },
    }));
    expect(await dispatch({ actionId: 'ui.find', input: { op: 'read' }, context: { surface: 'mcp', defaultSessionId } }))
      .toEqual({ ok: true, result: { status: 'idle' } });
    expect(methods).toEqual([RPC_METHODS.UI_ACTION_EXECUTE]);
  });
  const answeringClients = [{ id: 'app-a', deviceLabel: 'My phone' }];
  const answeringClientFields = { answeringClientId: 'app-a', answeringClientIds: ['app-a'], answeringClients };
  const executionOriginList = 'plugins.execution_origin.list';
  const workflowLibraryGet = WORKFLOW_LIBRARY_VIEW_ACTION_IDS.get;
  const selection = { status: 'available', storedTarget: null, storedOrigin: null, selectedOrigin: null,
    selectionSource: null, candidates: [] };
  const contextualList = { status: 'available', contextualTargets: [{ commandId: 'mounted', serverIdentityId: 'home', machineId: 'machine' }] };
  const unavailableList = { status: 'unavailable',
    reason: { code: 'current_ui_context_unavailable', phase: 'selection', retryable: false } };
  const library = { view: 'all', filters: { view: 'all' }, searchQuery: '', offeredViews: ['all'],
    visibleKeys: [], coverage: 'complete', selectedSpaceId: 'all' };

  it.each([
    { label: 'origin selection', actionId: executionOriginList, input: { pluginId: 'acme.plugin' }, result: selection, enriched: true },
    { label: 'contextual origins', actionId: executionOriginList, input: { pluginId: 'acme.plugin', contextual: true }, result: contextualList, enriched: true },
    { label: 'unavailable origins', actionId: executionOriginList, input: { pluginId: 'acme.plugin', contextual: true }, result: unavailableList, enriched: false },
    { label: 'Workflow Library', actionId: workflowLibraryGet, input: {}, result: library, enriched: true },
  ] as const)('validates reverse-dispatched $label at the Action output boundary', async ({ actionId, input, result, enriched }) => {
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, _request, options) => {
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result } }, ...answeringClientFields };
      },
    };
    expect(await executor(client).execute(actionId, input, { surface: 'mcp', authority: 'account_automation' }))
      .toEqual({ ok: true, result: enriched ? { ...result, ...answeringClientFields } : result });
  });

  it.each([
    { actionId: executionOriginList, result: selection },
    { actionId: executionOriginList, result: contextualList },
    { actionId: workflowLibraryGet, result: library },
  ] as const)('rejects unknown keys and malformed answering clients in $actionId output', ({ actionId, result }) => {
    const schema = getActionSpec(actionId).outputSchema;
    const enriched = { ...result, ...answeringClientFields };
    expect(schema?.safeParse({ ...enriched, extra: true }).success).toBe(false);
    expect(schema?.safeParse({ ...enriched, answeringClients: [{ id: 'app-a' }] }).success).toBe(false);
  });

  it.each(['cli', 'mcp'] as const)('addresses Run-on mutations to an exact answering client from %s', async surface => {
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, raw, options) => {
        const request = UiActionDispatchRequestV1Schema.parse(raw);
        expect(options).toMatchObject({ answeringClient: { clientId: 'app-b', requireSingle: true } });
        expect(request.input).toEqual({ pluginId: 'acme.plugin', clientId: 'app-b' });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: { status: 'applied' } } } };
      },
    };
    expect(await executor(client).execute('plugins.execution_origin.clear', { pluginId: 'acme.plugin', clientId: 'app-b' },
      { surface, authority: 'account_automation' })).toEqual({ ok: true, result: { status: 'applied' } });
  });

  it('keeps a typed no-effect ambiguity even after the reverse transport was issued', async () => {
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, _raw, options) => {
        expect(options).toMatchObject({ answeringClient: { requireSingle: true } });
        options.onIssued();
        return { ok: false, errorCode: 'RPC_CLIENT_AMBIGUOUS' };
      },
    };
    expect(await executor(client).execute('plugins.execution_origin.clear', { pluginId: 'acme.plugin' },
      { surface: 'cli', authority: 'account_automation' })).toMatchObject({ ok: false, errorCode: 'client_ambiguous' });
  });
  it.each([
    { actionId: 'plugins.execution_origin.list', input: { pluginId: 'acme.plugin' }, phase: 'selection' },
    { actionId: WORKFLOW_LIBRARY_VIEW_ACTION_IDS.get, input: {}, phase: 'selection' },
    { actionId: WORKFLOW_LIBRARY_VIEW_ACTION_IDS.get, input: {}, phase: 'delivery' },
  ] as const)('keeps the transport refusal for $actionId at client $phase', async ({ actionId, input, phase }) => {
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, _request, options) => {
        if (phase === 'selection') options.onIssued();
        return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
      },
    };
    const execution = await executor(client).execute(actionId, input, { surface: 'cli', authority: 'account_automation' });
    const externalExecution = projectExternalActionExecutionResultV1(execution);
    if (!externalExecution) throw new Error('Expected a public Action failure');
    const failure = normalizeActionExecuteResult(externalExecution);
    if (failure.ok) throw new Error('Expected a CLI Action failure');
    expect(projectCliActionFailure(failure))
      .toMatchObject({ code: 'unavailable', failureCause: {
        phase: `action.client_${phase}`, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE,
      } });
  });

  it('keeps the Workflow Library mount refusal and the identity of the App that answered', async () => {
    const failure = { ok: false, errorCode: 'client_surface_unavailable', error: 'client_surface_unavailable' };
    const answeringClientId = 'app-a';
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, _request, options) => {
        options.onIssued();
        return { ok: true, result: { v: 1, execution: failure }, answeringClientId };
      },
    };
    expect(await executor(client).execute(WORKFLOW_LIBRARY_VIEW_ACTION_IDS.get, {}, { surface: 'cli', authority: 'account_automation' }))
      .toEqual({ ...failure, details: { answeringClientId } });
  });

  it('selects the sole Run-on reader and exposes its current address for the next mutation', async () => {
    const { selectRpcTarget } = await import('../../../../server/sources/app/api/socket/rpc/rpcTargetSelection');
    const result = { status: 'available', storedTarget: null, storedOrigin: null, selectedOrigin: null, selectionSource: null, candidates: [] };
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, _raw, options) => {
        const target = { id: 'app-a', data: { rpcDeviceLabel: 'My phone' }, timeout: () => ({ emitWithAck: async () => ({ v: 1, execution: { ok: true, result } }) }) };
        const selection = selectRpcTarget({ targets: [target], answeringClient: options.answeringClient });
        if (selection.type !== 'target') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        options.onIssued();
        return { ok: true, result: await selection.target.timeout(0).emitWithAck('rpc-request', {}),
          answeringClientId: selection.target.id, answeringClientIds: selection.clientIds, answeringClients: selection.clients };
      },
    };
    expect(await executor(client).execute('plugins.execution_origin.list', { pluginId: 'acme.plugin' },
      { surface: 'mcp', authority: 'account_automation' })).toEqual({ ok: true,
        result: { ...result, answeringClientId: 'app-a', answeringClientIds: ['app-a'], answeringClients: [{ id: 'app-a', deviceLabel: 'My phone' }] } });
  });
  it.each([
    { actionId: 'workspace.tabs.list', input: {}, result: { ok: true, tabs: [], groups: [], splits: [], rootNodeId: 'main', focusedGroupId: 'main', maximizedGroupId: null } },
  ] as const)('admits $actionId from CLI and preserves its surface through mounted-client delivery', async request => {
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      // Only the network hop is substituted; admission, carrier and output validation remain real.
      callConnectedClientRpc: async (_method, payload, options) => {
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({
          actionId: request.actionId, input: request.input, context: { surface: 'cli', authority: 'account_automation' },
        });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: request.result } } };
      },
    };
    const context = { surface: 'cli', authority: 'account_automation', serverId: 'home', bypassApprovals: true } as const;
    expect(await executor(client).execute(request.actionId, request.input, context)).toEqual({ ok: true, result: request.result });
    expect(await executor(disconnectedClient).execute(request.actionId, request.input, context)).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
  });
  it('discovers and delegates keyed device Storage preferences without admitting unsupported Account keys', async () => {
    const anchor = 'machines.storage.view';
    const key = 'home\u0000machine';
    const value = { shape: 'rings', sort: { by: 'size', direction: 'desc' } };
    const delivered: unknown[] = [];
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      // Only the Machine-to-App process hop is synthetic; declaration admission and routing stay real.
      callConnectedClientRpc: async (method, payload, options) => {
        expect(method).toBe(RPC_METHODS.UI_ACTION_EXECUTE);
        const request = UiActionDispatchRequestV1Schema.parse(payload);
        expect(request.input).toEqual({ anchor, key, ...(request.actionId === 'settings.set' ? { value } : {}) });
        delivered.push(request.input);
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: { anchor, value } } } };
      },
    };
    expect(await executor(null).execute('settings.list', { pageId: 'machines' }, { surface: 'agent' }))
      .toMatchObject({ ok: true, result: { items: expect.arrayContaining([expect.objectContaining({
        anchor, storageScope: 'local', readable: false, writable: false, unavailableReason: 'client_unavailable',
      })]) } });
    for (const surface of ['cli', 'agent', 'mcp'] as const) {
      const context = { surface, authority: 'account_automation', bypassApprovals: true } as const;
      expect(await executor(client).execute('settings.get', { anchor, key }, context)).toEqual({ ok: true, result: { anchor, value } });
      expect(await executor(client).execute('settings.set', { anchor, key, value }, context)).toEqual({ ok: true, result: { anchor, value } });
      expect(await executor(disconnectedClient).execute('settings.get', { anchor, key }, context))
        .toMatchObject({ ok: false, errorCode: 'unavailable', details: { reason: 'client_unavailable', recovery: { kind: 'connect_client' } } });
    }
    expect(delivered).toHaveLength(6);
    expect(await executor(client).execute('settings.get', { anchor: 'delegation.workDepthLimit', key: 'unsupported' }, { surface: 'agent' }))
      .toMatchObject({ ok: false, errorCode: 'setting_key_unsupported' });
    expect(delivered).toHaveLength(6);
  });
  it('finds a Project preference headlessly and delivers its read to the answering App', async () => {
    const anchor = 'appearance.projectAtmosphere';
    const input = { anchor, target: { kind: 'project', serverId: 'home', projectKey: 'work' } } as const;
    const result = { anchor, value: null };
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (_method, payload, options) => {
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId: 'settings.get', input });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result } } };
      },
    };
    const context = { surface: 'cli', authority: 'account_automation', serverId: 'home' } as const;
    expect(await executor(disconnectedClient).execute('settings.list', { query: 'project atmosphere' }, context))
      .toMatchObject({ ok: true, result: { items: expect.arrayContaining([expect.objectContaining({
        anchor, readable: false, writable: false, targetRequired: true, unavailableReason: 'client_unavailable',
      })]) } });
    expect(await executor(client).execute('settings.get', input, context)).toEqual({ ok: true, result });
  });
  it('lets the answering App select the platform-specific Account preference', async () => {
    const anchor = 'session.composer.enterToSend';
    const result = { anchor, value: true };
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (_method, payload, options) => {
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId: 'settings.get', input: { anchor } });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result } } };
      },
    };
    const context = { surface: 'cli', authority: 'account_automation', serverId: 'home' } as const;
    expect(await executor(disconnectedClient).execute('settings.get', { anchor }, context))
      .toMatchObject({ ok: false, errorCode: 'setting_value_unavailable', details: { prerequisite: 'ui_platform' } });
    expect(await executor(client).execute('settings.get', { anchor }, context)).toEqual({ ok: true, result });
  });
  it.each([
    { actionId: 'ui.current_context.read', input: {}, result: {
      navigation: { area: 'settings', screen: 'usage' }, commands: [{ id: 'current-ui:usage:period', title: 'Last 30 days' }],
    } },
    { actionId: 'ui.current_context.command.invoke', input: { commandId: 'current-ui:usage:period' }, result: { value: null, commandTitle: 'Last 30 days' } },
  ] as const)('delivers Usage mounted $actionId from CLI through its canonical answering client', async request => {
    const expectedMethod = `${RPC_METHODS.UI_ACTION_EXECUTE}.current-context.read`;
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === expectedMethod,
      callConnectedClientRpc: async (method, payload, options) => {
        expect(method).toBe(expectedMethod);
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({
          actionId: request.actionId, input: request.input, context: { surface: 'cli', authority: 'account_automation' },
        });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: request.result } } };
      },
    };
    const context = { surface: 'cli', authority: 'account_automation', serverId: 'home' } as const;
    expect(await executor(client).execute(request.actionId, request.input, context)).toEqual({ ok: true, result: request.result });
    expect(await executor(disconnectedClient).execute(request.actionId, request.input, context))
      .toMatchObject({ ok: false, errorCode: 'unavailable', error: 'noClient' });
    expect(await executor(null).execute(request.actionId, request.input, context)).toEqual({
      ok: false, errorCode: 'machine_transport_unavailable', error: 'machine_transport_unavailable',
    });
  });

  it.each([
    ['response', 'machine_socket_unavailable'],
    ['throw', 'machine_transport_unavailable'],
  ] as const)('does not report a pre-issue reverse transport %s as noClient', async (disposition, expectedErrorCode) => {
    let deliveries = 0;
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async () => {
        deliveries += 1;
        if (disposition === 'throw') throw new Error('machine transport unavailable');
        return { ok: false, errorCode: 'machine_socket_unavailable' };
      },
    };
    await expect(executor(client).execute('ui.current_context.read', {}, {
      surface: 'agent', authority: 'account_automation', serverId: 'home',
    })).resolves.toEqual({
      ok: false, errorCode: expectedErrorCode, error: expectedErrorCode,
    });
    expect(deliveries).toBe(1);
  });

  it('delivers a direct Home continuation to the App that owns its opaque current-context command', async () => {
    const input = { operation: 'refresh' as const, commandId: 'current-ui:home:refresh' };
    // The answering App's command owner decides whether the opaque id is current.
    const expectedMethod = `${RPC_METHODS.UI_ACTION_EXECUTE}.current-context.read`;
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === expectedMethod,
      callConnectedClientRpc: async (method, payload, options) => {
        expect(method).toBe(expectedMethod);
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({
          actionId: 'account.home_continuation.invoke', input,
          context: { surface: 'agent', authority: 'present_user' },
        });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: { status: 'completed' } } } };
      },
    };
    const context = { surface: 'agent', authority: 'present_user', bypassApprovals: true, serverId: 'home' } as const;
    await expect(executor(client).execute('account.home_continuation.invoke', input, context))
      .resolves.toEqual({ ok: true, result: { status: 'completed' } });
  });

  it.each([
    { actionId: 'projects.sources.moveToTeam', input: { serverId: 'home', sourceId: 'source',
      expectedRevision: 1, teamId: 'team', requestKey: 'move-1' },
      result: { kind: 'held', childOperations: [] },
      absent: expect.objectContaining({ ok: false, errorCode: 'unavailable', error: 'noClient',
        details: expect.objectContaining({ reason: 'client_unavailable', recovery: expect.objectContaining({ kind: 'connect_client' }) }) }) },
    { actionId: 'session.work.get', input: { sessionId: 'lead' }, result: {
      status: 'ready', sessionId: 'lead', summary: { outstanding: 1, needsYou: 0, stalled: 0, sessions: 1, runs: 0 },
      items: [], managedRuns: { phase: 'loaded', refreshFailed: false },
    }, absent: { ok: true, result: { status: 'unavailable' } } },
    { actionId: 'inbox.get', input: {}, result: {
      status: 'ready', groups: [], items: [], coverage: { discussions: 'complete' },
      approvalIds: ['approval'], usageNoticeIds: [], friendRequestIds: [],
      automationRunIds: [], readySessions: [], actionOperations: [], isLoading: false, refreshFailed: false,
    }, absent: { ok: true, result: { status: 'unavailable' } } },
    { actionId: 'inbox.mark_all_read', input: { targets: [{ serverId: 'home', sessionId: 'lead' }] },
      result: { results: [{ serverId: 'home', sessionId: 'lead', status: 'succeeded' }] },
      absent: { ok: false, errorCode: 'unavailable', error: 'noClient' } },
    { actionId: 'session.draft.append', input: { sessionId: 'lead', text: 'Follow-up', sourceSessionId: 'worker' },
      result: { status: 'appended', sessionId: 'lead', createdAtMs: 10 },
      absent: { ok: true, result: { status: 'unavailable' } } },
    { actionId: 'session.draft.delete', input: { draftId: '00000000-0000-4000-8000-000000000001' },
      result: { status: 'deleted' }, absent: expect.objectContaining({ ok: false, errorCode: 'unavailable', error: 'noClient',
        details: expect.objectContaining({ reason: 'client_unavailable', recovery: expect.objectContaining({ kind: 'connect_client' }) }) }) },
    { actionId: 'session.draft.directory.set', input: { ref: { kind: 'newSession', instanceId: 'new-composer' },
      directory: { kind: 'path', path: '/checkout' } }, result: { status: 'applied' },
      absent: { ok: true, result: { status: 'unavailable' } } },
  ] as const)('invokes $actionId from CLI through the answering client and reports typed absence', async request => {
    const expectedMethod = request.actionId === 'session.work.get'
      ? mountedWorkReadClientRpcMethod(request.actionId, request.input.sessionId)
      : request.actionId === 'inbox.get' ? mountedWorkReadClientRpcMethod(request.actionId) : RPC_METHODS.UI_ACTION_EXECUTE;
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === expectedMethod,
      // Replace only the process/network hop; admission and result validation stay real.
      callConnectedClientRpc: async (_method, payload, options) => {
        expect(_method).toBe(expectedMethod);
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({
          actionId: request.actionId, input: request.input, context: { surface: 'cli', authority: 'present_user' },
        });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: request.result } } };
      },
    };
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home', runtimeAccountId: 'owner',
      presentUserConfirmation: { actionId: request.actionId } } as const;
    expect(await executor(client).execute(request.actionId, request.input, context)).toEqual({ ok: true, result: request.result });
    expect(await executor(disconnectedClient).execute(request.actionId, request.input, context)).toEqual(request.absent);
  });

  it.each(['session.work.get', 'inbox.get'] as const)('preserves mounted-owner absence for %s when a client is connected', async actionId => {
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, _payload, options) => {
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: { status: 'unavailable' } } } };
      },
    };
    expect(await executor(client).execute(actionId, actionId === 'session.work.get' ? { sessionId: 'unmounted' } : {},
      { surface: 'cli', authority: 'present_user', serverId: 'home', runtimeAccountId: 'owner' })).toEqual({ ok: true, result: { status: 'unavailable' } });
  });

  it.each([
    { surface: 'cli', sessionCaller: false },
    { surface: 'agent', sessionCaller: false },
    { surface: 'cli', sessionCaller: true },
  ] as const)('opens the exact comparison through $surface (Session caller: $sessionCaller) without resuming headlessly', async ({ surface, sessionCaller }) => {
    const input = { sessionId: 'session', serverId: 'home', destination: { kind: 'scmReview',
      comparison: { kind: 'workingTree' }, view: 'walkthrough', explain: true, comparisonId: 'a'.repeat(64) } } as const;
    const expectedMethod = RPC_METHODS.UI_ACTION_EXECUTE;
    const deliveredMethods: string[] = [];
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === expectedMethod,
      callConnectedClientRpc: async (method, payload, options) => {
        deliveredMethods.push(method);
        // A Session caller is the Agent acting, never the present person (0990a83ed23).
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId: 'session.open', input,
          context: sessionCaller ? { surface: 'agent', authority: 'account_automation', defaultSessionId: input.sessionId }
            : { surface, authority: 'present_user', defaultSessionId: input.sessionId } });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: {
          status: 'opened', sessionId: input.sessionId, serverId: input.serverId,
        } } } };
      },
    };
    const context = { surface, authority: 'present_user', serverId: 'home', defaultSessionId: input.sessionId,
      ...(sessionCaller ? { actionCaller: { kind: 'session' as const, sessionId: input.sessionId, starterDepth: 0, turnDepth: 0 } } : {}) } as const;
    await expect(executor(client).execute('session.open', input, context)).resolves.toEqual({ ok: true,
      result: { status: 'opened', sessionId: 'session', serverId: 'home' } });
    expect(deliveredMethods).toEqual([expectedMethod]);
    await expect(executor(disconnectedClient).execute('session.open', input, context)).resolves.toMatchObject({
      ok: false, errorCode: 'unavailable', error: 'noClient',
    });
  });
  it.each(['cli', 'agent', 'mcp'] as const)('delivers the secret-free SSH lifecycle to the answering App for %s', async surface => {
    const operations = [
      { actionId: 'machines.add.ssh.start', input: { serverId: 'home', savedHostId: 'saved-box', expectedHostRevision: 4 }, result: { taskId: 'ssh-task' } },
      { actionId: 'machines.add.ssh.status', input: { taskId: 'ssh-task' }, result: { taskId: 'ssh-task', status: 'running', currentStepId: null,
        awaitingInput: true, prompt: { kind: 'ssh.password', message: 'Password needed', requiresPresentUser: false }, machineId: null, errorCode: null } },
      { actionId: 'machines.add.ssh.respond', input: { taskId: 'ssh-task', answer: { kind: 'ssh.password' } }, result: { taskId: 'ssh-task' } },
      { actionId: 'machines.add.ssh.cancel', input: { taskId: 'ssh-task' }, result: { taskId: 'ssh-task' } },
      { actionId: 'machines.add.ssh.cancel', input: {}, result: { pendingCanceled: true } },
    ] as const;
    let delivered = 0;
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      // The other process is the boundary; the UI owner lifecycle runs in its own suite.
      callConnectedClientRpc: async (method, payload, options) => {
        const expected = operations[delivered++];
        if (!expected) throw new Error('Unexpected SSH delivery');
        expect(method).toBe(RPC_METHODS.UI_ACTION_EXECUTE);
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId: expected.actionId, input: expected.input,
          context: { surface, authority: 'account_automation' } });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: expected.result } } };
      },
    };
    const context = { surface, authority: 'account_automation', bypassApprovals: true } as const;
    for (const operation of operations) {
      // 58d §D3 keeps answering-App setup out of the standalone CLI catalog;
      // CLI SSH enrollment uses the native machine-enroll command instead.
      if (surface === 'cli') {
        expect(await executor(client).execute(operation.actionId, operation.input, context))
          .toMatchObject({ ok: false, errorCode: 'action_disabled', details: { reason: 'unsupported_surface' } });
        continue;
      }
      expect(await executor(client).execute(operation.actionId, operation.input, context)).toEqual({ ok: true, result: operation.result });
      expect(await executor(disconnectedClient).execute(operation.actionId, operation.input, context)).toMatchObject({ ok: false, errorCode: 'unavailable', error: 'noClient' });
    }
    expect(delivered).toBe(surface === 'cli' ? 0 : operations.length);
  });

  it.each(['cli', 'agent', 'mcp'] as const)('delivers Machine metadata to the answering client for %s and refuses a disconnected client', async surface => {
    const input = { serverId: 'home', machineId: 'machine', expectedVersion: 4,
      patch: { displayName: 'New name', windowsRemoteSessionLaunchMode: 'windows_terminal' } };
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (_method, payload, options) => {
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId: 'machines.metadata.update', input });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: { version: 5 } } } };
      },
    };
    // Delivery is tested after host approval admission; approval policy has its own composed coverage.
    const context = { surface, authority: 'account_automation', serverId: 'home', bypassApprovals: true } as const;
    expect(await executor(client).execute('machines.metadata.update', input, context)).toEqual({ ok: true, result: { version: 5 } });
    expect(await executor(disconnectedClient).execute('machines.metadata.update', input, context)).toEqual({ ok: false, errorCode: 'unavailable', error: 'noClient' });
  });

  const reversal = { scope: { serverId: 'home', accountId: 'account' }, beforeVersion: 4, appliedVersion: 5,
    before: { value: 'dark' }, applied: { value: 'light' } };
  it.each([
    { actionId: 'settings.get', input: { anchor: 'appearance.themeMode', includeVersion: true },
      result: { anchor: 'appearance.themeMode', value: 'dark', settingsVersion: 4 } },
    { actionId: 'settings.set', input: { anchor: 'appearance.themeMode', value: 'light', expectedSettingsVersion: 4 },
      result: { anchor: 'appearance.themeMode', value: 'light', settingsVersion: 5 } },
    { actionId: 'settings.set', input: { anchor: 'appearance.themeMode', value: 'light', reversal: { kind: 'capture' } },
      result: { anchor: 'appearance.themeMode', value: 'light', reversal } },
    { actionId: 'settings.set', input: { anchor: 'appearance.themeMode', value: 'dark',
      reversal: { kind: 'restore', ...reversal } }, result: { anchor: 'appearance.themeMode', value: 'dark' } },
  ] as const)('conditional Settings $actionId reaches the answering client without losing its conditions', async request => {
    let deliveries = 0;
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      // Machine RPC is the boundary: this is the admitted answering App's typed result.
      callConnectedClientRpc: async (_method, payload, options) => {
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId: request.actionId, input: request.input });
        options.onIssued(); ++deliveries;
        return { ok: true, result: { v: 1, execution: { ok: true, result: request.result } } };
      },
    };
    const context = { surface: 'cli', authority: 'present_user', presentUserConfirmation: { actionId: request.actionId } } as const;
    expect(await executor(client).execute(request.actionId, request.input, context)).toEqual({ ok: true, result: request.result });
    expect(deliveries).toBe(1);
    expect(await executor(disconnectedClient).execute(request.actionId, request.input, context)).toMatchObject(
      { ok: false, errorCode: 'unavailable', details: { reason: 'client_unavailable', recovery: { kind: 'connect_client' } } });
    expect(await executor(client).execute('settings.get', { anchor: 'delegation.workDepthLimit' }, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'not_authenticated' });
    expect(deliveries).toBe(1);
  });

  it('conditional Settings refuses a malformed issued receipt without an ordinary headless fallback', async () => {
    let deliveries = 0;
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, _payload, options) => {
        options.onIssued(); ++deliveries;
        return { ok: true, result: { v: 1, execution: { ok: true, result: {
          anchor: 'appearance.themeMode', value: 'light', reversal: { ...reversal, appliedVersion: 4 },
        } } } };
      },
    };
    expect(await executor(client).execute('settings.set', { anchor: 'appearance.themeMode', value: 'light', reversal: { kind: 'capture' } },
      { surface: 'cli', authority: 'present_user', presentUserConfirmation: { actionId: 'settings.set' } }))
      .toMatchObject({ ok: false, errorCode: 'outcome_uncertain' });
    expect(deliveries).toBe(1);
  });
  it('projects live plugin caller provenance without sending process-local occurrence metadata', async () => {
    const sourceCustody = { kind: 'development', registeredRootId: 'settings-probe-root' } as const;
    const actionCaller = {
      kind: 'plugin', pluginId: 'example.settings-probe', contributionLocalId: 'inspect', sourceCustody,
      occurrenceId: 'live-occurrence', initiatingCaller: { kind: 'host' },
    } as const;
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, payload, options) => {
        expect(UiActionDispatchRequestV1Schema.parse(payload).context.actionCaller).toEqual({
          kind: 'plugin', pluginId: 'example.settings-probe', contributionLocalId: 'inspect', sourceCustody, startedBy: 'user',
        });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: { anchor: 'appearance.themeMode', value: 'dark' } } } };
      },
    }));
    expect(await dispatch({ actionId: 'settings.get', input: { anchor: 'appearance.themeMode' }, context: {
      surface: 'cli', authority: 'account_automation', actionCaller,
    } })).toEqual({ ok: true, result: { anchor: 'appearance.themeMode', value: 'dark' } });
  });
  it('reads a device setting through the answering client and gives actionable absence', async () => {
    const result = { anchor: 'appearance.themeMode', value: 'dark' };
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (_method, payload, options) => {
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId: 'settings.get', input: { anchor: 'appearance.themeMode' } });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result } } };
      },
    };
    expect(await executor(client).execute('settings.get', { anchor: 'appearance.themeMode' }, { surface: 'cli', authority: 'present_user' }))
      .toEqual({ ok: true, result });
    expect(await executor(disconnectedClient).execute('settings.get', { anchor: 'appearance.themeMode' }, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'unavailable', error: 'noClient', details: {
        reason: 'client_unavailable', recovery: { kind: 'connect_client', rpcMethod: RPC_METHODS.UI_ACTION_EXECUTE },
      } });
  });
  it('opens an editable authoring draft through the answering client and returns typed absence when it is disconnected', async () => {
    const actionId = ActionIdSchema.parse('session.authoring.open');
    const input = { seed: { prompt: 'Help me author this checkout.', placement: {
      kind: 'exactTarget', serverId: 'home', machineId: 'machine', directory: '/checkout',
    } } };
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (_method, payload, options) => {
        expect(UiActionDispatchRequestV1Schema.parse(payload)).toMatchObject({ actionId, input });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: {
          kind: 'opened', draftId: 'draft', destination: 'newSession',
        } } } };
      },
    };
    const context = { surface: 'cli', authority: 'present_user' } as const;
    await expect(executor(client).execute(actionId, input, context)).resolves.toEqual({ ok: true, result: {
      kind: 'opened', draftId: 'draft', destination: 'newSession',
    } });
    await expect(executor(disconnectedClient).execute(actionId, input, context)).resolves.toEqual({ ok: true, result: {
      kind: 'unavailable', reason: 'client_unavailable',
    } });
  });
  it('delivers configured Companion input reads through the admitted client transport and refuses headless delivery', async () => {
    const surface = { serverId: 'home', accountId: 'account', owner: { kind: 'companion', sessionId: 'session' } } as const;
    const ref = { surface, instanceId: 'checks' };
    const bindings = { count: { kind: 'value', value: 7 } } as const;
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (_method, payload, options) => {
        const request = UiActionDispatchRequestV1Schema.parse(payload);
        expect(request).toMatchObject({ actionId: 'widgets.item.inputs.get', input: { ref } });
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: { ref, bindings } } } };
      },
    };
    const context = { surface: 'agent', defaultSessionId: 'session', serverId: 'home' } as const;
    await expect(executor(client).execute('widgets.item.inputs.get', { ref }, context))
      .resolves.toEqual({ ok: true, result: { ref, bindings } });
    await expect(executor(disconnectedClient).execute('widgets.item.inputs.get', { ref }, context))
      .resolves.toEqual({ ok: false, errorCode: 'unavailable', error: 'noClient' });
    expect(UiActionDispatchRequestV1Schema.safeParse({ v: 1, actionId: 'widgets.item.inputs.get',
      input: { ref: { ...ref, surface: { ...surface, owner: { kind: 'home' } } } },
      context: { surface: 'agent', authority: 'account_automation' } }).success).toBe(false);
  });
  it.each([
    ['ui.find', { op: 'read' }, { ok: true, result: { status: 'unavailable', reason: 'noClient' } }],
    ['session.pending.next', {}, { ok: true, result: { status: 'unavailable', reason: 'noClient' } }],
    ['workspace.tabs.list', {}, { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:workspace.tabs.list' }],
  ] as const)('returns typed absence for %s with an older or disconnected app', async (actionId, input, result) => {
    await expect(executor({ hasConnectedClientRpcHandler: () => false,
      callConnectedClientRpc: async () => ({ ok: false, errorCode: 'RPC_METHOD_NOT_FOUND' }),
    }).execute(actionId, input, { surface: 'mcp', authority: 'account_automation' })).resolves.toEqual(result);
  });

  it.each(['lost', 'malformed'] as const)('never retries an issued %s result', async disposition => {
    let effects = 0;
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (_method, _request, options) => {
        expect(options.timeoutMs).toBe(null);
        options.onIssued(); effects++;
        if (disposition === 'lost') throw new Error('connection lost');
        return { ok: true, result: { v: 1, execution: { ok: true, result: { status: 'idle', privateText: 'secret' } } } };
      },
    };
    await expect(executor(client).execute('ui.find', { op: 'read' }, { surface: 'agent' }))
      .resolves.toEqual({ ok: false, errorCode: 'outcome_uncertain', error: 'outcome_uncertain', details: {
        reason: disposition === 'lost' ? 'client_rpc_transport_failure' : 'client_rpc_invalid_response',
        errorCode: null, ...(disposition === 'lost' ? { errorClass: 'Error', httpStatus: null } : {}),
      } });
    expect(effects).toBe(1);
  });

  it('accepts method disappearance before execution as absence, not a successful effect', async () => {
    const client: ClientActionMachineRpc = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, _params, options) => {
        options.onIssued();
        return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
      },
    };
    await expect(executor(client).execute('workspace.tabs.list', {}, { surface: 'agent' }))
      .resolves.toEqual({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:workspace.tabs.list' });
  });
});
