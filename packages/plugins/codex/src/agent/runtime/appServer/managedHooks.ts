import type { AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { readJsonRpcApplicationRejection } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import type { CodexAppServerClient } from './client.js';
import { isJsonObject, parseHooksListResponse, type CodexListedHook } from './hookWire.js';

type ManagedHooks = NonNullable<AgentSessionRuntime['managedSessionHooks']>;
type HookFailure = Extract<Awaited<ReturnType<ManagedHooks['list']>>, { ok: false }>;

function failure(code: HookFailure['diagnostic']['code'], retryable = false): HookFailure {
  return { ok: false, diagnostic: { code, retryable } };
}

function readScope(hook: CodexListedHook) {
  if (hook.isManaged) return 'managed';
  switch (hook.source) {
    case 'sessionFlags': return 'session';
    case 'project': return 'workspace';
    case 'user': return 'user';
    case 'plugin': return 'plugin';
    default: return 'unknown';
  }
}

export function createCodexManagedHooks(readLiveThread: () => Readonly<{
  client: CodexAppServerClient;
  threadId: string;
}> | null): ManagedHooks {
  async function readHooks(thread: NonNullable<ReturnType<typeof readLiveThread>>, signal?: AbortSignal) {
    try {
      const result = await thread.client.request('hooks/list', { threadId: thread.threadId }, { signal });
      const hooks = parseHooksListResponse(result);
      return hooks ? { ok: true as const, hooks } : failure('operation_failed');
    } catch (error) {
      if (signal?.aborted) return failure('canceled');
      const refusal = readJsonRpcApplicationRejection(error);
      return failure(refusal?.code === -32601 ? 'unsupported' : 'operation_failed');
    }
  }

  return {
    async list(options) {
      const thread = readLiveThread();
      if (!thread) return failure('session_unavailable', true);
      const result = await readHooks(thread, options?.signal);
      if (!result.ok) return result;
      return { ok: true, hooks: result.hooks.map(hook => ({
        id: hook.key,
        name: hook.eventName,
        event: hook.eventName,
        source: hook.sourcePath,
        scope: readScope(hook),
        enabled: hook.enabled,
        policyReadOnly: hook.isManaged,
        restartRequired: false,
      })) };
    },
    async setEnabled({ hookId, enabled }, options) {
      const thread = readLiveThread();
      if (!thread) return failure('session_unavailable', true);
      const result = await readHooks(thread, options?.signal);
      if (!result.ok) return result;
      const hook = result.hooks.find(row => row.key === hookId);
      if (!hook) return failure('hook_not_found');
      if (hook.isManaged) return failure('permission_denied');
      if (options?.signal?.aborted) return failure('canceled');
      try {
        const receipt = await thread.client.request('config/batchWrite', {
          edits: [{ keyPath: 'hooks.state', value: { [hook.key]: { enabled } }, mergeStrategy: 'upsert' }],
          reloadUserConfig: true,
        }, { signal: options?.signal });
        if (isJsonObject(receipt) && receipt.status === 'ok') {
          return { ok: true, enabled, restartRequired: false };
        }
        if (isJsonObject(receipt) && receipt.status === 'okOverridden') return failure('permission_denied');
        return failure('outcome_unknown');
      } catch (error) {
        const refusal = readJsonRpcApplicationRejection(error);
        if (refusal?.code === -32601) return failure('unsupported');
        return failure('outcome_unknown');
      }
    },
  };
}
