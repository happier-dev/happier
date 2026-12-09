import { describe, expect, it } from 'vitest';

import type { AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import type { CliRuntimeCore } from '@/agent/runtime/registry/engineRegistryTypes';

import type { ExecutionRunHostRuntimeMessageHandler } from '../executionRunHostRuntime';
import { createTestExecutionRunHostRuntime } from '../testkit';
import { withAgentEphemeralRunIsolation } from './isolation';

type RunOptions = Parameters<NonNullable<CliRuntimeCore['createExecutionRunBackend']>>[0];

/** The Agent runtime (plugin-authored) and the Agent's native run are the boundaries; the host wrapper is real. */
function compose(prepared: Awaited<ReturnType<NonNullable<NonNullable<AgentRuntime['sessions']>['ephemeralRunIsolation']>['prepare']>>) {
  const created: RunOptions[] = [];
  const discarded: (readonly string[])[] = [];
  const listeners = new Set<ExecutionRunHostRuntimeMessageHandler>();
  const runtimeCore = {
    createSessionRuntime: async () => { throw new Error('unused'); },
    createExecutionRunBackend(options: RunOptions) {
      created.push(options);
      return { ...createTestExecutionRunHostRuntime(), subscribeMessages(handler: ExecutionRunHostRuntimeMessageHandler) {
        listeners.add(handler);
        return () => listeners.delete(handler);
      } };
    },
  } as unknown as CliRuntimeCore;
  const agentRuntime = { sessions: {
    async open() { throw new Error('unused'); },
    ephemeralRunIsolation: { async prepare() {
      if (prepared.status !== 'admitted' || !prepared.discard) return prepared;
      return { ...prepared, async discard({ providerSessionIds }: { providerSessionIds: readonly string[] }) { discarded.push(providerSessionIds); } };
    } },
  } } as unknown as AgentRuntime;
  return { core: withAgentEphemeralRunIsolation(runtimeCore, agentRuntime), created, discarded, listeners };
}

const options = (retentionPolicy: string) => ({
  cwd: '/workspace', runId: 'run-1', backendId: 'agent', permissionMode: 'read_only',
  isolation: { env: { BASE: '1' } }, start: { retentionPolicy },
}) as unknown as RunOptions;

describe('withAgentEphemeralRunIsolation', () => {
  it('discards the native sessions an ephemeral Run opened once it is disposed, with the Agent environment added', async () => {
    const { core, created, discarded, listeners } = compose({ status: 'admitted', environment: { ADDED: '1' }, discard: async () => {} });
    const run = core.createExecutionRunBackend!(options('ephemeral'));
    await run.provisionRuntime();
    expect(created[0]?.isolation?.env).toEqual({ BASE: '1', ADDED: '1' });
    for (const listener of listeners) listener({ type: 'event', name: 'provider_session_id', payload: { sessionId: 'native-1' } });
    await run.dispose();
    expect(discarded).toEqual([['native-1']]);
  });

  it('fails an ephemeral Run the Agent refuses before it opens', async () => {
    const { core, created } = compose({ status: 'refused', diagnostic: { code: 'agent_user_automation_configured', severity: 'error', message: 'hooks configured' } });
    const run = core.createExecutionRunBackend!(options('ephemeral'));
    await expect(run.provisionRuntime()).rejects.toMatchObject({ executionRunErrorCode: 'agent_user_automation_configured', message: 'hooks configured' });
    expect(created).toEqual([]);
  });

  it('leaves a resumable Run to the Agent untouched', async () => {
    const { core, created, discarded } = compose({ status: 'refused', diagnostic: { code: 'refused', severity: 'error' } });
    const run = core.createExecutionRunBackend!(options('resumable'));
    await run.dispose();
    expect(created).toHaveLength(1);
    expect(discarded).toEqual([]);
  });
});
