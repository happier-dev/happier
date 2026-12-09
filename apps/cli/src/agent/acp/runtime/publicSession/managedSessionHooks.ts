import { RequestError } from '@agentclientprotocol/sdk/unstable';
import {
  classifyManagedSessionHookRpcFailure,
  type AgentAcpHistorySession,
  type AgentAcpRuntimeDefinition,
  type AgentSessionRuntime,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { JsonValue } from '@happier-dev/plugin-sdk';

type ManagedHooks = NonNullable<AgentSessionRuntime['managedSessionHooks']>;

const unavailable = { ok: false, diagnostic: { code: 'session_unavailable', retryable: true } } as const;

export function createAcpManagedSessionHooks(
  definition: NonNullable<AgentAcpRuntimeDefinition['managedHooks']>,
  session: AgentAcpHistorySession,
): ManagedHooks {
  async function apply<Input extends object, Result>(
    intent: 'list' | 'set_enabled',
    operation: Readonly<{
      methods: readonly [string, ...string[]];
      buildParams(input: Input & { providerSessionId: string }): JsonValue;
      readResult(response: JsonValue, input: Input & { providerSessionId: string }): Result;
    }>,
    input: Input,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<Result | typeof unavailable | ReturnType<typeof classifyManagedSessionHookRpcFailure>> {
    const providerSessionId = session.getProviderSessionId();
    if (providerSessionId === null) return unavailable;
    const nativeInput = { ...input, providerSessionId };
    try {
      const response = await session.requestExtension(operation.methods, operation.buildParams(nativeInput), options);
      return operation.readResult(response, nativeInput);
    } catch (error) {
      return classifyManagedSessionHookRpcFailure(
        intent, error instanceof RequestError ? error.code : undefined, options?.signal,
      );
    }
  }

  const toggle = definition.setEnabled;
  const setEnabled: ManagedHooks['setEnabled'] = toggle
    ? ({ hookId, enabled }, options) => apply('set_enabled', toggle, { hookId, enabled }, options)
    : undefined;
  return {
    list: (options) => apply('list', definition.list, {}, options),
    ...(setEnabled ? { setEnabled } : {}),
  };
}
