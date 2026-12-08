import { describe, expect, it } from 'vitest';
import { runWithWorkspaceSourceDemand } from '@/workspaces/source/workspaceSource';

import { readManagedTargetWorkspaceUse, registerManagedWorkspaceTarget, registerSessionTargetWorkspace, resolveSessionTargetWorkspace } from './sessionTargetWorkspaces';

describe('managed target workspace use', () => {
  it('retains the exact checkout but ignores a live sibling on the same managed Machine', async () => {
    const managedId = 'managed-exact-archive-use';
    const controller = { machineId: 'controller-exact', installationId: 'install-exact' };
    const session = new AbortController();
    const project = new AbortController();
    registerSessionTargetWorkspace({ sessionId: 'sibling-session', lifetime: session.signal,
      primarySocketPath: '/socket/sibling', target: { id: `managed:${managedId}`, lifetime: session.signal,
        holderPath: '/holder', helperPath: '/helper', socketDirectory: '/socket',
        exec: async () => ({ status: 0, stdout: '', stderr: '' }), openChannel: () => { throw new Error('unused'); } },
      workspace: { hostRoot: '/host', targetRoot: '/guest/sibling' } });
    expect(await readManagedTargetWorkspaceUse({ managedId, checkoutPath: '/guest/retiring' })).toBe(false);
    expect(await readManagedTargetWorkspaceUse({ managedId, checkoutPath: '/guest/sibling' })).toBe(true);
    const workspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'sibling',
      managedId, controller, rootPath: '/guest/sibling' };
    registerManagedWorkspaceTarget({ workspace, requesterAccountId: 'requester', target: {
      lifetime: project.signal, holderPath: '/holder', helperPath: '/helper',
      openChannel: () => { throw new Error('unused'); },
    } });
    expect(await readManagedTargetWorkspaceUse({ managedId, checkoutPath: '/guest/retiring' })).toBe(false);
    expect(await readManagedTargetWorkspaceUse({ managedId, checkoutPath: '/guest/sibling' })).toBe(true);
    project.abort();
    session.abort();
  });
  it('retains a live checkout reached through a different path spelling', async () => {
    const managedId = 'managed-alias-archive-use';
    const lifetime = new AbortController();
    registerSessionTargetWorkspace({ sessionId: 'alias-session', lifetime: lifetime.signal,
      primarySocketPath: '/socket/alias', target: { id: `managed:${managedId}`, lifetime: lifetime.signal,
        holderPath: '/holder', helperPath: '/helper', socketDirectory: '/socket',
        exec: async () => ({ status: 0, stdout: '', stderr: '' }), openChannel: () => { throw new Error('unused'); } },
      workspace: { hostRoot: '/host', targetRoot: '/guest/alias' } });
    try {
      const realpath = async (path: string) => path === '/guest/alias' ? '/guest/retiring' : path;
      expect(await readManagedTargetWorkspaceUse({ managedId, checkoutPath: '/guest/retiring',
        resolveRealPath: realpath })).toBe(true);
    } finally { lifetime.abort(); }
  });
  it('counts other live Sessions and registered Project workspaces, then releases both on exit', async () => {
    const managedId = 'managed-archive-use';
    const controller = { machineId: 'controller-archive-use', installationId: 'install-archive-use' };
    const session = new AbortController();
    const project = new AbortController();
    registerSessionTargetWorkspace({ sessionId: 'other', lifetime: session.signal, primarySocketPath: '/socket/other',
      target: { id: `managed:${managedId}`, lifetime: session.signal, holderPath: '/holder', helperPath: '/helper',
        socketDirectory: '/socket', exec: async () => ({ status: 0, stdout: '', stderr: '' }), openChannel: () => { throw new Error('unused'); } },
      workspace: { hostRoot: '/host', targetRoot: '/guest/checkout' } });
    expect(await readManagedTargetWorkspaceUse({ managedId, exceptSessionId: 'other' })).toBe(false);
    expect(await readManagedTargetWorkspaceUse({ managedId, exceptSessionId: 'archived' })).toBe(true);
    session.abort();
    expect(await readManagedTargetWorkspaceUse({ managedId })).toBe(false);
    const workspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'project',
      managedId, controller, rootPath: '/guest' };
    registerManagedWorkspaceTarget({ workspace, requesterAccountId: 'requester', target: {
      lifetime: project.signal, holderPath: '/holder', helperPath: '/helper', openChannel: () => { throw new Error('unused'); },
    } });
    expect(await readManagedTargetWorkspaceUse({ managedId })).toBe(true);
    const source = resolveSessionTargetWorkspace({ workspace, requesterAccountId: 'requester' });
    expect(source).not.toBeNull();
    await runWithWorkspaceSourceDemand(source!, async () => {
      expect(await readManagedTargetWorkspaceUse({ managedId })).toBe(true);
    });
    expect(await readManagedTargetWorkspaceUse({ managedId })).toBe(true);
    project.abort();
    expect(await readManagedTargetWorkspaceUse({ managedId })).toBe(false);
  });
});
