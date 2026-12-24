import { describe, expect, it } from 'vitest';

import { getActionSpec } from './actionSpecs.js';
import { isApprovalRequiredByActionsSettings, resolveActionApprovalRouting } from './actionApprovalPolicy.js';

const workspace = { serverId: 'home', workspaceId: 'checkout', machineId: 'machine', rootPath: '/repo' };

describe('project definition Actions', () => {
  it('offers stopped-worktree port replacement as a scoped dangerous Action on every entry', () => {
    const reassign = getActionSpec('projects.worktree.ports.reassign');
    expect(reassign.inputSchema.safeParse({ workspace }).success).toBe(true);
    expect(reassign.inputSchema.safeParse({ workspace, rootPath: '/another-root' }).success).toBe(false);
    expect(reassign.safety).toBe('danger');
    expect(reassign.sideEffectClass).toBe('write');
    expect(reassign.surfaces).toMatchObject({ ui: true, agent: true, cli: true, mcp: true, rpc: true });
    expect(reassign.cli?.commands[0]?.path).toEqual(['project', 'worktree', 'ports', 'reassign']);
    expect(isApprovalRequiredByActionsSettings(reassign.id, { v: 1, actions: {} }, { surface: 'agent' })).toBe(true);
    // The owner refuses while anything still runs, so the person's own press needs no second question.
    const press = resolveActionApprovalRouting({ actionId: reassign.id, spec: reassign, context: { surface: 'ui', authority: 'present_user' } });
    expect(press.required).toBe(false);
    expect(press.uiConfirmationRequired).toBeUndefined();
    expect(reassign.outputSchema.safeParse({ kind: 'unavailable', code: 'project_worktree_ports_active', reason: 'active' }).success).toBe(true);
    expect(reassign.outputSchema.safeParse({ kind: 'ready', assignment: { ports: [4100], listenerPorts: {} } }).success).toBe(true);
  });

  it('admits exact qualified inspection and a strict guarded write while retaining document bytes as data', () => {
    const inspect = getActionSpec('projects.inspect');
    expect(inspect).toBeDefined();
    expect(inspect.inputSchema.safeParse({ workspace }).success).toBe(true);
    expect(inspect.inputSchema.safeParse({ workspace: { ...workspace, accountId: 'forged' } }).success).toBe(false);
    const update = getActionSpec('projects.manifest.update');
    expect(update).toBeDefined();
    expect(update.inputSchema.safeParse({ workspace, expectedBasis: { kind: 'absent' }, bytes: '{"version":1,"future":true}' }).success).toBe(true);
    expect(update.inputSchema.safeParse({ workspace, bytes: '{"version":1}' }).success).toBe(false);
    expect(update.inputSchema.safeParse({ workspace, expectedBasis: { kind: 'absent' }, bytes: '{}', bypass: true }).success).toBe(false);
  });

  it('exposes inspection on every surface and saves the person’s own edit directly and asks for everybody else’s', () => {
    const inspect = getActionSpec('projects.inspect');
    const update = getActionSpec('projects.manifest.update');
    expect(inspect.surfaces).toMatchObject({ ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true });
    expect(inspect.cli?.commands[0]?.path).toEqual(['project', 'inspect']);
    expect(update.cli?.commands[0]?.path).toEqual(['project', 'manifest', 'update']);
    expect(update.safety).toBe('danger');
    expect(isApprovalRequiredByActionsSettings('projects.manifest.update', { v: 1, actions: {} }, { surface: 'agent' })).toBe(true);
    const ownPress = { actionId: update.id, spec: update, context: { surface: 'ui', authority: 'present_user' } } as const;
    const saved = resolveActionApprovalRouting({ ...ownPress, settings: { v: 1, actions: {} } });
    expect(saved.required).toBe(false);
    expect(saved.uiConfirmationRequired).toBeUndefined();
    expect(resolveActionApprovalRouting({ ...ownPress,
      settings: { v: 1, actions: { [update.id]: { approvalRequiredSurfaces: ['ui'] } } } }))
      .toMatchObject({ required: false, uiConfirmationRequired: true });
    expect(resolveActionApprovalRouting({ ...ownPress, settings: { v: 1, actions: {} },
      context: { ...ownPress.context, actionCaller: { kind: 'plugin', pluginId: 'acme.tools' } } }).required).toBe(true);
  });
});
