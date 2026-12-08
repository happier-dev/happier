import { describe, expect, it } from 'vitest';
import { runWithWorkspaceSourceDemand } from '@/workspaces/source/workspaceSource';

import { readManagedTargetWorkspaceUse, registerManagedWorkspaceTarget, registerSessionTargetWorkspace, resolveSessionTargetWorkspace } from './sessionTargetWorkspaces';

describe('managed target workspace use', () => {
  it('counts other live Sessions and registered Project workspaces, then releases both on exit', async () => {
    const managedId = 'managed-archive-use';
    const controller = { machineId: 'controller-archive-use', installationId: 'install-archive-use' };
    const session = new AbortController();
    const project = new AbortController();
    registerSessionTargetWorkspace({ sessionId: 'other', lifetime: session.signal, primarySocketPath: '/socket/other',
      target: { id: `managed:${managedId}`, lifetime: session.signal, holderPath: '/holder', helperPath: '/helper',
        socketDirectory: '/socket', exec: async () => ({ status: 0, stdout: '', stderr: '' }), openChannel: () => { throw new Error('unused'); } },
      workspace: { hostRoot: '/host', targetRoot: '/guest/checkout' } });
    expect(readManagedTargetWorkspaceUse({ managedId, exceptSessionId: 'other' })).toBe(false);
    expect(readManagedTargetWorkspaceUse({ managedId, exceptSessionId: 'archived' })).toBe(true);
    session.abort();
    expect(readManagedTargetWorkspaceUse({ managedId })).toBe(false);
    const workspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'project',
      managedId, controller, rootPath: '/guest' };
    registerManagedWorkspaceTarget({ workspace, requesterAccountId: 'requester', target: {
      lifetime: project.signal, holderPath: '/holder', helperPath: '/helper', openChannel: () => { throw new Error('unused'); },
    } });
    expect(readManagedTargetWorkspaceUse({ managedId })).toBe(true);
    const source = resolveSessionTargetWorkspace({ workspace, requesterAccountId: 'requester' });
    expect(source).not.toBeNull();
    await runWithWorkspaceSourceDemand(source!, async () => {
      expect(readManagedTargetWorkspaceUse({ managedId })).toBe(true);
    });
    expect(readManagedTargetWorkspaceUse({ managedId })).toBe(true);
    project.abort();
    expect(readManagedTargetWorkspaceUse({ managedId })).toBe(false);
  });
});
