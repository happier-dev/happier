import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';

import { logger } from '@/ui/logger';

type ForkCommand = NonNullable<NonNullable<AgentAcpRuntimeDefinition['history']>['forkCommand']>;

function sourceUnavailable(): PluginError {
  return new PluginError({
    code: 'agent_session_fork_unavailable',
    message: 'The Agent could not find the retained native source session.',
    retryable: false,
  });
}

export async function requestAcpProcessFork(params: Readonly<{
  command: ForkCommand;
  sourceProviderSessionId: string;
  exec: ExecService;
  launch: Omit<Parameters<ExecService['spawn']>[0], 'args'>;
  options: Parameters<ExecService['spawn']>[1];
}>): Promise<JsonValue> {
  const { command, sourceProviderSessionId, exec, options } = params;
  const launch = { ...params.launch, args: command.buildArgs(sourceProviderSessionId) };
  if (command.kind === 'contentLengthJsonRpc') {
    const peer = await exec.clients.spawn({ kind: 'jsonRpc', framing: 'contentLength', launch }, options);
    try {
      return await peer.client.request(command.method, command.buildParams(sourceProviderSessionId), {
        signal: options?.signal,
      });
    } catch (error) {
      if (command.isSourceUnavailable?.(error, sourceProviderSessionId)) throw sourceUnavailable();
      throw error;
    } finally {
      await peer.dispose().catch(() => logger.warn('[ACP] Failed to release the native fork process'));
    }
  }
  const result = await exec.run(launch, options);
  if (result.termination.requestedBy.kind !== 'none' || result.termination.observed.kind !== 'exit' || result.stdoutTruncated) {
    throw new Error('The native fork command did not return a complete result');
  }
  const response = AgentRuntimeJsonValueV1Schema.parse(JSON.parse(new TextDecoder().decode(result.stdout)));
  if (result.termination.observed.exitCode !== 0) {
    if (command.isSourceUnavailable?.(response)) throw sourceUnavailable();
    throw new Error('The native fork command failed');
  }
  return response;
}
