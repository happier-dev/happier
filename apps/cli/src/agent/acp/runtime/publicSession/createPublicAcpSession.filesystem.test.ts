import { expect, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { projectNativePendingPresentOwner } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { TestInteractions } from '@/agent/acp/testkit/interactionsFixture';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createStablePluginExecService, issueAgentNativeLaunchQualifierForHost } from '@/plugins/runtime/invocation/services/exec';
import { withTempDir } from '@/testkit/fs/tempDir';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';

import { writeProviderTurnAgent } from '../../testkit/providerTurnAgent';
import { createPublicAcpSession } from './createPublicAcpSession';

const hostUid = process.getuid?.();
it.each([
  'local', 'local with provider turns', 'delegated owner claim', 'restricted', 'unattributed native work', 'session-scoped native work',
  ...(hostUid !== undefined ? ['separate identity' as const] : []),
] as const)('requires the verified Session owner for ACP reads outside the project (%s)', async scope => {
  const restricted = scope === 'restricted';
  const separateIdentity = scope === 'separate identity';
  const unattributed = scope === 'unattributed native work';
  const providerTurns = scope === 'local with provider turns' || unattributed;
  await withTempDir('acp-session-file-access-', async directory => {
    const cwd = join(directory, 'project');
    const outside = join(directory, 'owner-note.txt');
    const inside = join(cwd, 'inside.txt');
    await mkdir(cwd);
    await writeFile(inside, 'project note');
    const readStarted = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<void>();
    let holdProjectRead = false;
    const source = {
      ...localWorkspaceSource,
      async readFile(path: string) {
        if (holdProjectRead && path === inside) {
          readStarted.resolve();
          await releaseRead.promise;
        }
        return localWorkspaceSource.readFile(path);
      },
    };
    await writeFile(outside, 'owner note');
    const signal = new AbortController().signal;
    let nativeLaunch: ReturnType<typeof issueAgentNativeLaunchQualifierForHost> | undefined;
    if (separateIdentity && hostUid !== undefined) {
      const separateUid = hostUid === 0 ? 1 : 0;
      const exec = createStablePluginExecService({
        signal, isOccurrenceCurrent: () => true, inheritedEnvironment: {},
        resolveExecutable: async () => { throw new Error('Unexpected executable resolution'); },
        resolvePath: async () => cwd,
      });
      nativeLaunch = issueAgentNativeLaunchQualifierForHost(exec, undefined, () => ({
        runtimeHome: directory, environment: {}, selectedMaterials: [],
        nativeIdentity: { agentUid: separateUid, agentGid: separateUid, home: directory },
      }));
    }
    await runInHostedSessionScope({ environment: restricted ? { HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: cwd } : {} }, () => runWithWorkspaceSource(source, async () => {
      const runtime = await createPublicAcpSession({ kind: 'create', sessionId: 'public', cwd }, {
        transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture' } },
        ...(providerTurns ? { providerTurnSource: async () => ({
          catchUp: async () => {}, dispose() {}, hasUnattributedWork: () => unattributed,
        }) } : {}),
        ...(scope === 'session-scoped native work' ? {
          definition: { mcp: { policy: 'pass_through' }, permissions: { scope: 'session' } },
        } : {}),
      }, {
        pluginId: 'fixture', agentId: 'fixture', signal, isCurrent: () => true,
        nativeLaunch,
        systemTools: { resolve: async () => ({ toolId: 'fixture', launch: {
          kind: 'binary', executablePath: process.execPath, args: [writeProviderTurnAgent(directory)],
        } }) },
        interactions: new TestInteractions(async () => { throw new Error('Unexpected interaction'); }),
        media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
        models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
      });
      const native = createNativeAgentSessionOperations(runtime, 'public', undefined, undefined, undefined, undefined, undefined, {
        context: { signal } as AgentSessionRuntimeContext, cwd, connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
      });
      const events: AgentSessionRuntimeEvent[] = [];
      const unsubscribe = native.subscribeRuntimeEvents(event => { events.push(event as AgentSessionRuntimeEvent); });
      const readDuringTurn = async (accountId: 'owner' | 'guest', seq: number): Promise<unknown> => {
        const turnId = `read-${seq}`;
        const actionRequestAttribution = { requestRef: turnId, requester: { serverId: 'home', accountId },
          persona: { serverId: 'home', sessionId: 'public' }, origin: null };
        await native.sendTurnPrompt('HOLD_TURN', {
          localId: turnId, turnId, userMessageSeq: seq, userMessageSeqs: [seq],
          ...projectNativePendingPresentOwner(scope === 'delegated owner claim' ? {
            v: 1, issuer: 'authenticatedMachine', admittedTarget: {
              homeId: 'home', accountId: 'owner', sessionId: 'public', installationId: 'installation', machineId: 'machine',
            },
          } : {
            v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, verifiedPresentUser: true,
            sessionRelationship: accountId === 'owner' ? 'owner' : 'sharedEditor',
          }),
          actionRequestAttributionV1: actionRequestAttribution,
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        });
        const result = await runtime.requestExtension('test/read', { path: outside });
        const settleTurn = async () => {
          await runtime.requestExtension('test/end-turn', {});
          await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === turnId)).toBe(true);
        };
        holdProjectRead = scope === 'local' && accountId === 'owner';
        const projectRead = runtime.requestExtension('test/read', { path: inside });
        if (holdProjectRead) {
          try {
            await readStarted.promise;
            await settleTurn();
          } finally {
            holdProjectRead = false;
            releaseRead.resolve();
          }
        }
        await expect(projectRead).resolves.toEqual({ content: 'project note' });
        if (scope !== 'local' || accountId !== 'owner') await settleTurn();
        return result;
      };
      try {
        const owner = await readDuringTurn('owner', 1);
        expect(await readDuringTurn('guest', 2)).toHaveProperty('error');
        if (scope === 'local' || scope === 'local with provider turns') expect(owner).toEqual({ content: 'owner note' });
        else expect(owner).toHaveProperty('error');
      } finally { unsubscribe(); await native.resetOrDisposeRuntime('session_closed'); }
    }));
  });
});
