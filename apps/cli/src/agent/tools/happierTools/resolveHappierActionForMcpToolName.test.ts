import { describe, expect, it } from 'vitest';

import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { isWorkspaceWriteDeniedByRole } from '@/agent/permissions/workspaceWritePolicy';
import {
  resolveHappierActionForMcpToolName,
  resolveProviderPermissionForHappierAction,
} from './resolveHappierActionForMcpToolName';
import { buildHappierToolsShellBridgeCommand } from './runtime/buildHappierToolsShellBridgeCommand';

describe('resolveHappierActionForMcpToolName', () => {
  it('maps first-party provider-prefixed MCP tool aliases to Happier action ids', () => {
    expect(resolveHappierActionForMcpToolName({
      toolName: 'mcp__happier__session_list',
      input: {},
    })).toBe('session.list');
    expect(resolveHappierActionForMcpToolName({
      toolName: 'happier_action_execute',
      input: { actionId: 'session.status.get' },
    })).toBe('session.status.get');
    expect(resolveHappierActionForMcpToolName({
      toolName: 'happier__session_list',
      input: {},
    })).toBe('session.list');
    expect(resolveHappierActionForMcpToolName({
      toolName: 'happier__action_execute',
      input: { actionId: 'session.status.get' },
    })).toBe('session.status.get');
    expect(resolveHappierActionForMcpToolName({
      toolName: 'mcp__custom__session_list',
      input: {},
    })).toBeNull();
  });

});

describe('resolveProviderPermissionForHappierAction', () => {
  it('keeps a read-only Agent from running a script on another computer, whatever the person allowed', () => {
    const input = { workspace: { serverId: 'home', machineId: 'source', workspaceId: 'checkout', rootPath: '/checkout' },
      selection: { kind: 'named', name: 'test' }, choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker' } } };
    for (const call of [{ toolName: 'mcp__happier__projects_script_run', input },
      { toolName: 'mcp__happier__action_execute', input: { actionId: 'projects.script.run', input } }]) {
      expect(resolveProviderPermissionForHappierAction({ ...call, permissionMode: 'read-only' }))
        .toMatchObject({ decision: 'denied', actionId: 'projects.script.run' });
    }
  });

  it('lets a Read only Session, not a Run, reach the Action that posts its own update', () => {
    const call = { toolName: 'mcp__happier__action_execute', permissionMode: 'read-only' as const,
      input: { actionId: 'session.update.post', input: { summary: 'Done' } },
      readCallerSession: () => ({ sessionId: 'worker', serverId: 'home' }) };
    expect(resolveProviderPermissionForHappierAction({ ...call, callerIsSession: true })).toMatchObject({ decision: 'approved' });
    expect(resolveProviderPermissionForHappierAction(call)).toMatchObject({ decision: 'denied' });
  });

  it('delegates confirmation for every recognized Happier Action to the shared Action executor', () => {
    expect(resolveProviderPermissionForHappierAction({
      toolName: 'mcp__happier__session_list',
      input: {},
      permissionMode: 'default',
    })).toEqual({ decision: 'approved', actionId: 'session.list' });

    expect(resolveProviderPermissionForHappierAction({
      toolName: 'mcp__happier__session_status_get',
      input: {},
      permissionMode: 'safe-yolo',
    })).toEqual({ decision: 'approved', actionId: 'session.status.get' });

    expect(resolveProviderPermissionForHappierAction({
      toolName: 'happier_action_execute',
      input: { actionId: 'session.board.item.remove' },
      permissionMode: 'default',
    })).toEqual({ decision: 'approved', actionId: 'session.board.item.remove' });

    expect(resolveProviderPermissionForHappierAction({
      toolName: 'mcp__happier__approval_request_create',
      input: {},
      permissionMode: 'acceptEdits',
    })).toEqual({ decision: 'approved', actionId: 'approval.request.create' });

    expect(resolveProviderPermissionForHappierAction({
      toolName: 'Bash',
      input: {
        command: buildHappierToolsShellBridgeCommand([
          'call',
          '--source',
          'happier',
          '--tool',
          'action_execute',
          '--args-json',
          '{"actionId":"session.board.item.remove"}',
          '--json',
        ]),
      },
      permissionMode: 'default',
    })).toEqual({ decision: 'approved', actionId: 'session.board.item.remove' });
  });

  it.each(['read-only', 'plan'] as const)(
    'keeps the %s permission ceiling authoritative before Action confirmation',
    (permissionMode) => {
      expect(resolveProviderPermissionForHappierAction({
        toolName: 'happier_action_execute',
        input: { actionId: 'session.board.item.remove' },
        permissionMode,
      })).toMatchObject({ decision: 'denied', actionId: 'session.board.item.remove',
        reasonCode: 'permission_exceeds_ceiling', rationale: expect.stringContaining(permissionMode) });

      expect(resolveProviderPermissionForHappierAction({
        toolName: 'mcp__happier__session_board_get',
        input: {},
        permissionMode,
      })).toEqual({ decision: 'approved', actionId: 'session.board.get' });

      expect(resolveProviderPermissionForHappierAction({
        toolName: 'Bash',
        input: {
          command: buildHappierToolsShellBridgeCommand([
            'call',
            '--source',
            'happier',
            '--tool',
            'action_execute',
            '--args-json',
            '{"actionId":"session.board.item.remove"}',
            '--json',
          ]),
        },
        permissionMode,
      })).toMatchObject({ decision: 'denied', actionId: 'session.board.item.remove', reasonCode: 'permission_exceeds_ceiling' });
    },
  );

  it('reads a tester’s call the same whether the Agent sends its input as an object or as JSON text', () => {
    const view = { browserSessionId: 'tester-session', viewId: 'admitted-view' };
    const ask = (input: Readonly<Record<string, unknown>>, reviewVerification = { reviewId: 'review', verify: true as const,
      tryIt: { browserSessionId: view.browserSessionId, viewIds: [view.viewId], origin: 'http://localhost:39430' } }) => [input, JSON.stringify(input)]
      .map(sent => resolveProviderPermissionForHappierAction({ toolName: 'mcp__happier__action_execute', permissionMode: 'read-only',
        input: { actionId: 'browser.automation.navigate', input: sent }, reviewVerification }).decision);
    expect(ask({ ...view, url: 'http://localhost:39430/' })).toEqual(['approved', 'approved']);
    expect(ask({ ...view, viewId: 'another-view', url: 'http://localhost:39430/' })).toEqual(['denied', 'denied']);
  });

  it('refuses a workspace write sent as JSON text like the same write sent as an object', () => {
    const contentPolicy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const input = { sessionId: 'mine', targetMachineId: 'other', workspaceAction: { kind: 'copy_once',
      contentPolicy: { ...contentPolicy, policyDigest: computeWorkspaceSyncPolicyDigest(contentPolicy) } } };
    const denied = (sent: unknown) => isWorkspaceWriteDeniedByRole({ workspaceWrites: 'deny', toolName: 'mcp__happier__action_execute',
      toolInput: { actionId: 'session.handoff', input: sent } });
    expect([input, JSON.stringify(input)].map(denied)).toEqual([true, true]);
  });

  it('keeps plan mode reversible through its own session mode and goal controls', () => {
    const callerSession = { sessionId: 'caller-session', serverId: 'home' };
    for (const actionId of ['session.mode.set', 'session.goal.set', 'session.goal.clear'] as const) {
      expect(resolveProviderPermissionForHappierAction({
        toolName: 'happier_action_execute',
        input: { actionId, input: { sessionId: callerSession.sessionId } },
        permissionMode: 'plan',
        callerSession,
      })).toEqual({ decision: 'approved', actionId });

      const otherSession = { toolName: 'happier_action_execute',
        input: { actionId, input: { sessionId: 'other-session' } }, callerSession };
      expect.soft(resolveProviderPermissionForHappierAction({ ...otherSession, permissionMode: 'plan' }))
        .toMatchObject({ decision: 'denied', actionId, reasonCode: 'permission_exceeds_ceiling' });
      expect(resolveProviderPermissionForHappierAction({ ...otherSession, permissionMode: 'default' }))
        .toEqual({ decision: 'approved', actionId });

      expect(resolveProviderPermissionForHappierAction({
        toolName: 'happier_action_execute',
        input: { actionId },
        permissionMode: 'read-only', callerSession,
      })).toMatchObject({ decision: 'denied', actionId, reasonCode: 'permission_exceeds_ceiling' });
    }
  });

  it('preserves contextual self targeting and checks alternate Plan tool operands', () => {
    const callerSession = { sessionId: 'caller-session', serverId: 'home' };
    const decide = (toolName: string, input: unknown) =>
      resolveProviderPermissionForHappierAction({ toolName, input, callerSession, permissionMode: 'plan' });

    expect(decide('mcp__happier__session_mode_set', { modeId: 'default' })).toMatchObject({ decision: 'approved' });
    expect(decide('mcp__happier__session_mode_set', { sessionId: 'self', modeId: 'default' })).toMatchObject({ decision: 'approved' });
    const explicit = { selector: 'sessions', addresses: [callerSession] };
    expect(decide('happier_action_execute', {
      actionId: 'session.mode.set', input: { sessionId: explicit, modeId: 'default' },
    })).toMatchObject({ decision: 'approved' });
    expect(decide('happier_action_execute', {
      actionId: 'session.mode.set', input: JSON.stringify({ sessionId: { ...explicit,
        addresses: [{ ...callerSession, serverId: 'other-home' }] }, modeId: 'default' }),
    })).toMatchObject({ decision: 'denied', reasonCode: 'permission_exceeds_ceiling' });

    expect(decide('Bash', { command: buildHappierToolsShellBridgeCommand([
      'call', '--source', 'happier', '--tool', 'session_mode_set',
      '--args-json', '{"sessionId":"other-session","modeId":"default"}', '--json',
    ]) })).toMatchObject({ decision: 'denied', reasonCode: 'permission_exceeds_ceiling' });
    expect(resolveProviderPermissionForHappierAction({
      toolName: 'mcp__happier__session_mode_set', input: { sessionId: callerSession.sessionId, modeId: 'default' },
      permissionMode: 'plan',
    })).toMatchObject({ decision: 'denied', reasonCode: 'permission_exceeds_ceiling' });
  });

  it('distinguishes an unknown Action from a non-Happier provider tool', () => {
    expect(resolveProviderPermissionForHappierAction({
      toolName: 'happier_action_execute',
      input: { actionId: 'unknown.action' },
      permissionMode: 'default',
    })).toMatchObject({
      decision: null,
      actionId: null,
      unavailable: { reason: 'unknown_action', actionId: 'unknown.action', surface: 'agent' },
    });

    expect(resolveProviderPermissionForHappierAction({
      toolName: 'mcp__custom__session_list',
      input: {},
      permissionMode: 'default',
    })).toEqual({ decision: null, actionId: null });
  });
});
