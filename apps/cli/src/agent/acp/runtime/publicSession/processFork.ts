import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { createJsonStreamCommandClient } from '@happier-dev/plugin-sdk/exec/protocol-clients';

import { logger } from '@/ui/logger';
import { DEFAULT_JSON_STREAM_MAX_FRAME_BYTES } from '@/plugins/runtime/exec/jsonStream';

type ForkCommand = NonNullable<NonNullable<AgentAcpRuntimeDefinition['history']>['forkCommand']>;
type ContentLengthForkCommand = Extract<ForkCommand, { kind: 'contentLengthJsonRpc' }>;
type SelectedCommand = NonNullable<ContentLengthForkCommand['selectedTarget']>;
type SelectedCommandTarget = NonNullable<Awaited<ReturnType<SelectedCommand['prepare']>>>;

function sourceUnavailable(): PluginError {
  return new PluginError({
    code: 'agent_session_fork_unavailable',
    message: 'The Agent could not find the retained native source session.',
    retryable: false,
    effectAttempted: false,
  });
}

export async function requestAcpProcessFork(params: Readonly<{
  command: ForkCommand;
  sourceProviderSessionId: string;
  selectedTarget?: SelectedCommandTarget;
  exec: ExecService;
  launch: Omit<Parameters<ExecService['spawn']>[0], 'args'>;
  options: Parameters<ExecService['spawn']>[1];
}>): Promise<JsonValue> {
  const { command, sourceProviderSessionId, exec, options } = params;
  const launch = { ...params.launch, args: command.buildArgs(sourceProviderSessionId) };
  if (command.kind === 'contentLengthJsonRpc') {
    const peer = await exec.clients.spawn({ kind: 'jsonRpc', framing: 'contentLength', launch }, options);
    try {
      const requestParams = params.selectedTarget ? params.selectedTarget.params : command.buildParams(sourceProviderSessionId);
      return await peer.client.request(command.method, requestParams, {
        signal: options?.signal,
      });
    } catch (error) {
      if (command.isSourceUnavailable?.(error, sourceProviderSessionId)) throw sourceUnavailable();
      if (params.selectedTarget?.isUnavailable?.(error)) {
        throw new PluginError({
          code: 'agent_session_fork_unavailable',
          message: 'The selected native turn is unavailable.',
          retryable: false,
          effectAttempted: false,
        });
      }
      throw error;
    } finally {
      await peer.dispose().catch(() => logger.warn('[ACP] Failed to release the native fork process'));
    }
  }
  if (command.kind === 'jsonStream') {
    const peer = await exec.clients.spawn({
      kind: 'jsonStream', launch, maxFrameBytes: DEFAULT_JSON_STREAM_MAX_FRAME_BYTES,
    }, options);
    const channel = createJsonStreamCommandClient({
      handle: peer,
      readExitError({ termination, stderr, stderrTruncated }) {
        if (termination.requestedBy.kind === 'none' && termination.observed.kind === 'exit'
          && termination.observed.exitCode !== 0 && !stderrTruncated
          && command.isSourceUnavailable?.(new TextDecoder().decode(stderr), sourceProviderSessionId)) {
          return sourceUnavailable();
        }
        return new Error('The native fork process exited without a child session response');
      },
    });
    try {
      return await channel.request(command.request);
    } finally {
      await Promise.resolve().then(() => channel.dispose())
        .catch(() => logger.warn('[ACP] Failed to release the native fork command channel'));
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
