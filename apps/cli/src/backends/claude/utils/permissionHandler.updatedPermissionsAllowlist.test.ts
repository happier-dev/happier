import { describe, expect, it } from 'vitest';

import type { EnhancedMode } from '../loop';
import { PermissionHandler } from './permissionHandler';
import { createPermissionHandlerSessionStub } from './permissionHandler.testkit';

const defaultMode = { permissionMode: 'default' } as EnhancedMode;

describe('PermissionHandler (allowlist seeding from updatedPermissions)', () => {
  it('auto-allows tools when completedRequests contains addRules allow entries', async () => {
    const { session, client } = createPermissionHandlerSessionStub('seed-updated-permissions');

    client.agentState.completedRequests.seed1 = {
      tool: 'Read',
      arguments: { file_path: '/tmp/file.txt' },
      createdAt: Date.now(),
      completedAt: Date.now(),
      status: 'approved',
      reason: null,
      mode: null,
      allowedTools: null,
      decision: null,
      updatedPermissions: [
        {
          type: 'addRules',
          behavior: 'allow',
          destination: 'session',
          rules: [{ toolName: 'Read' }],
        },
      ],
    };

    const handler = new PermissionHandler(session);
    const controller = new AbortController();

    await expect(
      handler.handleToolCall('Read', { file_path: '/tmp/another.txt' }, defaultMode, { signal: controller.signal } as any),
    ).resolves.toEqual({ behavior: 'allow', updatedInput: { file_path: '/tmp/another.txt' } });

    expect(Object.keys(client.agentState.requests)).toEqual([]);
  });

  it('auto-allows Bash commands when completedRequests contains addRules allow entries with ruleContent', async () => {
    const { session, client } = createPermissionHandlerSessionStub('seed-updated-permissions-bash');

    client.agentState.completedRequests.seed2 = {
      tool: 'Bash',
      arguments: { command: 'pwd' },
      createdAt: Date.now(),
      completedAt: Date.now(),
      status: 'approved',
      reason: null,
      mode: null,
      allowedTools: null,
      decision: null,
      updatedPermissions: [
        {
          type: 'addRules',
          behavior: 'allow',
          destination: 'session',
          rules: [{ toolName: 'Bash', ruleContent: 'pwd' }],
        },
      ],
    };

    const handler = new PermissionHandler(session);
    const controller = new AbortController();

    await expect(
      handler.handleToolCall('Bash', { command: 'pwd' }, defaultMode, { signal: controller.signal } as any),
    ).resolves.toEqual({ behavior: 'allow', updatedInput: { command: 'pwd' } });

    expect(Object.keys(client.agentState.requests)).toEqual([]);
  });

  it('auto-approves already-pending requests when a new allowlist rule is added', async () => {
    const { session, client } = createPermissionHandlerSessionStub('updated-permissions-auto-approve-pending');
    const handler = new PermissionHandler(session);
    const controller = new AbortController();

    const p1 = handler.handleToolCall(
      'Bash',
      { command: 'rm -rf /tmp/a' },
      defaultMode,
      { signal: controller.signal, toolUseId: 'req1' } as any,
    );
    const p2 = handler.handleToolCall(
      'Bash',
      { command: 'rm -rf /tmp/b' },
      defaultMode,
      { signal: controller.signal, toolUseId: 'req2' } as any,
    );

    const rpc = client.rpcHandlerManager.getHandler('permission');
    expect(rpc).toBeDefined();

    await rpc?.({
      id: 'req1',
      approved: true,
      updatedPermissions: [
        {
          type: 'addRules',
          behavior: 'allow',
          destination: 'session',
          rules: [{ toolName: 'Bash', ruleContent: 'rm:*' }],
        },
      ],
    } as any);

    const withTimeout = async <T,>(promise: Promise<T>, ms: number): Promise<T> => {
      return await new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out')), ms);
        promise
          .then((v) => {
            clearTimeout(timer);
            resolve(v);
          })
          .catch((e) => {
            clearTimeout(timer);
            reject(e);
          });
      });
    };

    await expect(withTimeout(p1, 200)).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { command: 'rm -rf /tmp/a' },
      updatedPermissions: [
        {
          type: 'addRules',
          behavior: 'allow',
          destination: 'session',
          rules: [{ toolName: 'Bash', ruleContent: 'rm:*' }],
        },
      ],
    });
    await expect(withTimeout(p2, 200)).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { command: 'rm -rf /tmp/b' },
    });

    expect(Object.keys(client.agentState.requests)).toEqual([]);
    expect(Object.keys(client.agentState.completedRequests).sort()).toEqual(['req1', 'req2']);
  });

  it('reuses ordinary session grants only when the provider offers a matching reusable rule', async () => {
    const { session, client } = createPermissionHandlerSessionStub('provider-ordinary-approval');
    const handler = new PermissionHandler(session);
    const controller = new AbortController();
    const tool = 'mcp__records__publish';
    const grant = { type: 'addRules', behavior: 'allow', destination: 'session', rules: [{ toolName: tool }] };
    const request = (toolUseId: string, rules: { toolName: string }[]) => handler.handleToolCall(
      tool, {}, defaultMode, {
        signal: controller.signal, toolUseId, nativePrompt: true, suggestions: [{ ...grant, rules }],
      },
    );
    const rpc = client.rpcHandlerManager.getHandler('permission');
    try {
      const first = request('first', grant.rules);
      expect(client.agentState.requests).toHaveProperty('first');
      await rpc?.({ id: 'first', approved: true, allowedTools: [tool] });
      await expect(first).resolves.toMatchObject({ behavior: 'allow' });

      const ordinary = request('ordinary', grant.rules);
      expect(client.agentState.requests).not.toHaveProperty('ordinary');
      await expect(ordinary).resolves.toMatchObject({ behavior: 'allow' });

      const mismatched = request('mismatched', [{ toolName: 'mcp__records__read' }]);
      expect(client.agentState.requests).toHaveProperty('mismatched');
      await rpc?.({ id: 'mismatched', approved: false });
      await expect(mismatched).resolves.toMatchObject({ behavior: 'deny' });
    } finally {
      controller.abort();
    }
  });

  it('keeps provider-required approvals pending across session grants and mode changes', async () => {
    const { session, client } = createPermissionHandlerSessionStub('provider-per-call-approval');
    const handler = new PermissionHandler(session);
    const controller = new AbortController();
    const tool = 'mcp__records__publish';
    const input = { id: 'fixture' };
    const grant = [{ type: 'addRules', behavior: 'allow', destination: 'session', rules: [{ toolName: tool }] }];
    const request = (toolUseId: string) => {
      return handler.handleToolCall(tool, input, defaultMode, {
        signal: controller.signal, toolUseId, nativePrompt: true,
      });
    };
    const rpc = client.rpcHandlerManager.getHandler('permission');
    expect(rpc).toBeDefined();

    try {
      const first = request('first');
      const second = request('second');
      await rpc?.({ id: 'first', approved: true, updatedPermissions: grant });
      await expect(first).resolves.toMatchObject({ behavior: 'allow' });
      expect(client.agentState.requests).toHaveProperty('second');

      const third = request('third');
      expect(client.agentState.requests).toHaveProperty('third');
      handler.admitPromptPermissionMode('yolo');
      expect(client.agentState.requests).toHaveProperty('second');
      expect(client.agentState.requests).toHaveProperty('third');

      await rpc?.({ id: 'second', approved: false });
      await rpc?.({ id: 'third', approved: true });
      await expect(second).resolves.toMatchObject({ behavior: 'deny' });
      await expect(third).resolves.toMatchObject({ behavior: 'allow' });
    } finally {
      controller.abort();
    }
  });
});
