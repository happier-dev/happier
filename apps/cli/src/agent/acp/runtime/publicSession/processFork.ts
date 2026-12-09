import { randomUUID } from 'node:crypto';

import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { isRecord, PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';

import { logger } from '@/ui/logger';
import { PluginExecClientError } from '@/plugins/runtime/exec/errors';
import { DEFAULT_JSON_STREAM_MAX_FRAME_BYTES } from '@/plugins/runtime/exec/jsonStream';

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
  if (command.kind === 'jsonStream') {
    const requestId = randomUUID();
    const request = command.buildRequest(requestId);
    const peer = await exec.clients.spawn({
      kind: 'jsonStream', launch, maxFrameBytes: DEFAULT_JSON_STREAM_MAX_FRAME_BYTES,
    }, options);
    const exited = async (): Promise<never> => {
      const { termination, stderr, stderrTruncated } = await peer.wait();
      if (termination.requestedBy.kind === 'none' && termination.observed.kind === 'exit'
        && termination.observed.exitCode !== 0 && !stderrTruncated
        && command.isSourceUnavailable?.(new TextDecoder().decode(stderr), sourceProviderSessionId)) {
        throw sourceUnavailable();
      }
      throw new Error('The native fork process exited without a child session response');
    };
    let subscription: ReturnType<typeof peer.client.subscribe> | undefined;
    try {
      const response = new Promise<JsonValue>(resolve => {
        subscription = peer.client.subscribe(frame => {
          if (isRecord(frame) && frame.type === 'response' && frame.id === requestId) resolve(frame);
        });
      });
      const written = peer.client.write(request).catch(async (error: unknown) => {
        if (error instanceof PluginExecClientError && error.code === 'PLUGIN_EXEC_CLIENT_DISPOSED') return await exited();
        throw error;
      });
      const responseAfterWrite = written.then(() => response);
      return await Promise.race([responseAfterWrite, peer.client.closed?.then(exited) ?? exited()]);
    } finally {
      await subscription?.dispose();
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
