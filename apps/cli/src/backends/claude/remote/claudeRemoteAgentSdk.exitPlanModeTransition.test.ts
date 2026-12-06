import type { CanUseTool, Options, Query, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it, vi } from 'vitest';

import { claudeRemoteAgentSdk } from './claudeRemoteAgentSdk';
import { makeMode } from './claudeRemoteAgentSdk.testkit';
import { PermissionHandler } from '../utils/permissionHandler';
import { createPermissionHandlerSessionStubWithMetadata } from '../utils/permissionHandler.testkit';

type RemoteSdkParams = Parameters<typeof claudeRemoteAgentSdk>[0];

function createQueryWithPermissionCallback(
  run: (canUseTool: CanUseTool) => Promise<void>,
  setPermissionMode: Query['setPermissionMode'],
): NonNullable<RemoteSdkParams['createQuery']> {
  return ({ options }) => {
    const { canUseTool } = (options ?? {}) as Pick<Options, 'canUseTool'>;
    if (!canUseTool) throw new Error('SDK permission callback is missing');

    const query: Pick<Query, typeof Symbol.asyncIterator | 'close' | 'setPermissionMode' | 'setModel' | 'setMaxThinkingTokens' | 'supportedCommands' | 'supportedModels'> = {
      async *[Symbol.asyncIterator]() {
        await run(canUseTool);
        yield { type: 'result', subtype: 'success' } as SDKMessage;
      },
      close() {},
      setPermissionMode,
      async setModel() {},
      async setMaxThinkingTokens() {},
      supportedCommands: async () => [],
      supportedModels: async () => [],
    };
    return query as Query;
  };
}

async function expectResolvesWithin<T>(promise: Promise<T>, ms = 250): Promise<T> {
  return await new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

describe('claudeRemoteAgentSdk (ExitPlanMode transition)', () => {
  it('switches permission mode and clears agentModeId after ExitPlanMode approval within the same assistant turn', async () => {
    const setPermissionMode = vi.fn(async () => {});

    const createQuery = createQueryWithPermissionCallback(async (canUseTool) => {
      const { signal } = new AbortController();
      await canUseTool('ExitPlanMode', { plan: 'p1' }, { toolUseID: 'toolu_exit_1', signal });
      await canUseTool('Bash', { command: 'pwd' }, { toolUseID: 'toolu_bash_1', signal });
    }, setPermissionMode);

    const seenModes: Array<{ toolName: string; agentModeId: string | null; permissionMode: string | null }> = [];
    const canCallTool: RemoteSdkParams['canCallTool'] = async (toolName, _input, mode) => {
      seenModes.push({
        toolName,
        agentModeId: mode.agentModeId ?? null,
        permissionMode: mode.permissionMode,
      });
      return { behavior: 'allow', updatedInput: {} };
    };

    let didSendFirst = false;
    const nextMessage = vi.fn(async () => {
      if (didSendFirst) return null;
      didSendFirst = true;
      return {
        message: 'hello',
        mode: makeMode({
          claudeRemoteAgentSdkEnabled: true,
          permissionMode: 'yolo',
          agentModeId: 'plan',
        }),
      };
    });

    await claudeRemoteAgentSdk({
      sessionId: null,
      transcriptPath: null,
      path: '/tmp',
      claudeArgs: [],
      claudeExecutablePath: '/tmp/claude',
      canCallTool,
      isAborted: () => false,
      nextMessage,
      onReady: () => {},
      onSessionFound: () => {},
      onMessage: () => {},
      createQuery,
    });

    expect(seenModes).toEqual([
      { toolName: 'ExitPlanMode', agentModeId: 'plan', permissionMode: 'yolo' },
      { toolName: 'Bash', agentModeId: null, permissionMode: 'yolo' },
    ]);
    expect(setPermissionMode).toHaveBeenCalledWith('bypassPermissions');
  });

  it('resolves duplicate ExitPlanMode native permission callbacks with one approval', async () => {
    const { session, client } = createPermissionHandlerSessionStubWithMetadata({
      sessionId: 's1',
      metadata: { acpSessionModeOverrideV1: { v: 1, updatedAt: 1, modeId: 'plan' } },
    });
    const permissionHandler = new PermissionHandler(session);

    const setPermissionMode = vi.fn(async () => {});

    const createQuery = createQueryWithPermissionCallback(async (canUseTool) => {
      const toolUseID = 'toolu_exit_duplicate_1';
      const input = { plan: 'p1' };
      const directPromise = canUseTool('ExitPlanMode', input, { toolUseID, signal: new AbortController().signal });
      const duplicatePromise = canUseTool('ExitPlanMode', input, { toolUseID, signal: new AbortController().signal });

      expect(Object.keys(client.agentState.requests)).toEqual([toolUseID]);

      const permissionRpc = client.rpcHandlerManager.getHandler('permission');
      if (!permissionRpc) throw new Error('Permission RPC is missing');
      await permissionRpc({ id: toolUseID, approved: true });

      const [directResult, duplicateResult] = await expectResolvesWithin(Promise.all([directPromise, duplicatePromise]));
      expect(directResult).toMatchObject({ behavior: 'allow', updatedInput: input });
      expect(duplicateResult).toEqual(directResult);
    }, setPermissionMode);

    let didSendFirst = false;
    const nextMessage = vi.fn(async () => {
      if (didSendFirst) return null;
      didSendFirst = true;
      return {
        message: 'hello',
        mode: makeMode({
          claudeRemoteAgentSdkEnabled: true,
          permissionMode: 'yolo',
          agentModeId: 'plan',
          localId: 'm1',
        }),
      };
    });

    await claudeRemoteAgentSdk({
      sessionId: null,
      transcriptPath: null,
      path: '/tmp',
      claudeArgs: [],
      claudeExecutablePath: '/tmp/claude',
      canCallTool: (toolName, input, mode, options) =>
        permissionHandler.handleToolCall(toolName, input, mode, options),
      isAborted: () => false,
      nextMessage,
      onReady: () => {},
      onSessionFound: () => {},
      onMessage: () => {},
      createQuery,
    });

    expect(client.agentState.requests.toolu_exit_duplicate_1).toBeUndefined();
    expect(client.agentState.completedRequests.toolu_exit_duplicate_1).toEqual(expect.objectContaining({ status: 'approved' }));
    expect(setPermissionMode).toHaveBeenCalledWith('bypassPermissions');
    expect(client.metadata.acpSessionModeOverrideV1).toMatchObject({ modeId: null });
  });
});
