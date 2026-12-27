import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { clearActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { AgentState } from '@/api/types';
import { ProviderEnforcedPermissionHandler } from './providerEnforced/handler';
import { ServerBoundPermissionRpcHandlerManager } from './testkit/serverBoundPermissionRpcHandlerManager';

function fixture() {
  let agentState: AgentState = { requests: {}, completedRequests: {} };
  let metadata: unknown = { work: { sessionRolesV1: { roleId: 'orchestrator', overrides: {}, sessionRoles: {}, notes: '' } } };
  const rpcHandlerManager = new ServerBoundPermissionRpcHandlerManager('hands-off-session');
  // This is the session transport/storage boundary; permission and role logic stay real.
  const session = {
    sessionId: 'hands-off-session',
    rpcHandlerManager,
    getAgentStateSnapshot: () => agentState,
    getMetadataSnapshot: () => metadata,
    updateAgentState: (update: (state: AgentState) => AgentState) => { agentState = update(agentState); return agentState; },
  } as unknown as ApiSessionClient;
  return { session, rpcHandlerManager, setMetadata: (value: unknown) => { metadata = value; }, readState: () => agentState };
}

const workspaceWriteDenied = { decision: 'denied', reasonCode: 'workspace_write_denied', rationale: 'workspace_write_denied' };

describe('BasePermissionHandler hands-off policy', () => {
  beforeEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
    setActiveAccountSettingsSnapshot({ scopeKey: 'permission-test', source: 'network', settingsVersion: 1, settings: accountSettingsParse({}),
      rawSettings: {}, settingsSecretsReadKeys: [], loadedAtMs: 1,
      promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] } });
  });
  afterEach(() => resetActiveAccountSettingsSnapshotForTests());
  it('reads current Account deny and refuses unavailable authority before YOLO', async () => {
    const { session, setMetadata } = fixture();
    setMetadata({ work: { sessionRolesV1: { roleId: 'builder', overrides: {}, sessionRoles: {}, notes: '' } } });
    const handler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[HandsOff]' });
    handler.setPermissionMode('yolo');
    setActiveAccountSettingsSnapshot({ scopeKey: 'permission-test', source: 'network', settingsVersion: 2, settings: accountSettingsParse({}),
      rawSettings: { rolesV1: { overrides: { builder: { roleId: 'builder', workspaceWrites: 'deny' } } } }, settingsSecretsReadKeys: [], loadedAtMs: 2 });
    expect(handler.getImmediateDecision('write', 'Write', { path: '/workspace/a' })).toEqual(workspaceWriteDenied);
    clearActiveAccountSettingsSnapshot();
    expect(handler.getImmediateDecision('unavailable', 'Write', { path: '/workspace/a' })).toEqual(workspaceWriteDenied);
    expect(handler.getImmediateDecision('read', 'Bash', { command: 'git status' })?.decision).not.toBe('denied');
    await handler.reset();
  });
  it('uses the current host-resolved role ceiling', async () => {
    const { session, setMetadata } = fixture();
    setMetadata(null);
    let workspaceWrites: 'allow' | 'deny' = 'deny';
    const getWorkspaceWrites = () => workspaceWrites;
    const handler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[HandsOff]', getWorkspaceWrites });
    handler.setPermissionMode('yolo');
    expect(handler.getImmediateDecision('write', 'Write', { path: '/workspace/a' })).toEqual(workspaceWriteDenied);
    expect(handler.getImmediateDecision('spawn', 'mcp__happier__session_spawn_new', {})).toEqual({ decision: 'approved' });
    workspaceWrites = 'allow';
    expect(['approved', 'approved_for_session']).toContain(
      handler.getImmediateDecision('write-allowed', 'Write', { path: '/workspace/a' })?.decision,
    );
    await handler.reset();
  });

  it('denies writes before YOLO and existing grants, preserving coordination', async () => {
    const { session, readState } = fixture();
    const handler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[HandsOff]' });
    handler.setPermissionMode('yolo');
    expect(handler.getImmediateDecision('write', 'Write', { path: '/workspace/a', content: 'changed' })).toEqual(workspaceWriteDenied);
    await expect(handler.handleToolCall('write', 'Write', { path: '/workspace/a', content: 'changed' })).resolves.toEqual(workspaceWriteDenied);
    expect(readState().requests?.write).toBeUndefined();
    expect(handler.getImmediateDecision('spawn', 'mcp__happier__session_spawn_new', {})).toEqual({ decision: 'approved' });
    expect(handler.getImmediateDecision('read', 'Bash', { command: 'git status' })?.decision).not.toBe('denied');
    expect(handler.getImmediateDecision('shell-write', 'Bash', { command: 'git status > changed.txt' })).toEqual(workspaceWriteDenied);
    expect(handler.getImmediateDecision('mixed', 'Bash', { command: 'git status && git reset --hard' })).toEqual(workspaceWriteDenied);
    await handler.reset();
  });

  it('admits Git review commands within the role ceiling and refuses unsafe variants', async () => {
    const { session } = fixture();
    const handler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[HandsOff]' });
    handler.setPermissionMode('yolo');
    for (const command of ['git log -n 5', 'git diff HEAD~1 -- total.js', 'git --no-pager show HEAD']) {
      expect(handler.getImmediateDecision(command, 'Bash', { command }), command).toEqual({ decision: 'approved' });
    }
    for (const command of ['git diff --outp=notes.txt', 'git show --textconv HEAD', 'git -C ../other diff', 'git diff | tee notes.txt']) {
      expect(handler.getImmediateDecision(command, 'Bash', { command }), command).toEqual(workspaceWriteDenied);
    }
    await handler.reset();
  });

  it('rechecks a pending user approval after the session becomes hands-off', async () => {
    const { session, setMetadata, rpcHandlerManager } = fixture();
    setMetadata(null);
    const handler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[HandsOff]' });
    const result = handler.handleToolCall('pending-write', 'Write', { path: '/workspace/a' });
    setMetadata({ work: { sessionRolesV1: { roleId: 'orchestrator', overrides: {}, sessionRoles: {}, notes: '' } } });
    await rpcHandlerManager.handlers.get('permission')?.({ id: 'pending-write', approved: true, decision: 'approved' });
    await expect(result).resolves.toEqual({ decision: 'denied' });
    await handler.reset();
  });
});
