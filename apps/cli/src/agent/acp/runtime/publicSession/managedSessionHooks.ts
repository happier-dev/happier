import { RequestError } from '@agentclientprotocol/sdk';
import type {
  AgentAcpHistorySession,
  AgentAcpRuntimeDefinition,
  AgentSessionRuntime,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { JsonValue } from '@happier-dev/plugin-sdk';

type ManagedHooks = NonNullable<AgentSessionRuntime['managedSessionHooks']>;

const unavailable = { ok: false, diagnostic: { code: 'session_unavailable', retryable: true } } as const;
const unsupported = { ok: false, diagnostic: { code: 'unsupported', retryable: false } } as const;

export function createAcpManagedSessionHooks(
  definition: NonNullable<AgentAcpRuntimeDefinition['managedHooks']>,
  session: AgentAcpHistorySession,
): ManagedHooks {
  async function apply<Input extends object, Result>(
    operation: Readonly<{
      methods: readonly [string, ...string[]];
      buildParams(input: Input & { providerSessionId: string }): JsonValue;
      readResult(response: JsonValue, input: Input & { providerSessionId: string }): Result;
    }>,
    input: Input,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<Result | typeof unavailable | typeof unsupported> {
    const providerSessionId = session.getProviderSessionId();
    if (providerSessionId === null) return unavailable;
    const nativeInput = { ...input, providerSessionId };
    try {
      const response = await session.requestExtension(operation.methods, operation.buildParams(nativeInput), options);
      return operation.readResult(response, nativeInput);
    } catch (error) {
      if (error instanceof RequestError && error.code === -32601) return unsupported;
      throw error;
    }
  }

  const toggle = definition.setEnabled;
  const setEnabled: ManagedHooks['setEnabled'] = toggle
    ? ({ hookId, enabled }, options) => apply(toggle, { hookId, enabled }, options)
    : undefined;
  return {
    list: (options) => apply(definition.list, {}, options),
    ...(setEnabled ? { setEnabled } : {}),
  };
}
