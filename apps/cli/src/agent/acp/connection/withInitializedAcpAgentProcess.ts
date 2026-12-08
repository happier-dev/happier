import { spawn, type ChildProcess } from 'node:child_process';
import type { InitializeResponse } from '@agentclientprotocol/sdk';
import { resolveWindowsCommandInvocation } from '@happier-dev/cli-common/process';

import { logger } from '@/ui/logger';
import type { TransportHandler } from '@/agent/transport';
import { nodeToWebStreams } from '@/agent/acp/nodeToWebStreams';
import { killProcessTree } from '@/agent/runtime/process/killProcessTree';
import { loadAcpSdk } from './acpSdk';
import { createAcpClientConnection, type AcpClientConnection } from './createAcpClientConnection';

export type InitializedAcpAgentProcess = Readonly<{
  connection: AcpClientConnection;
  initialized: InitializeResponse;
}>;

/** Filters provider stdout noise line by line before it reaches the ACP ndjson decoder. */
function filterStdoutLines(readable: ReadableStream<Uint8Array>, transport: TransportHandler, logPrefix: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = readable.getReader();
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      let buffer = '';
      let filteredCount = 0;
      const forward = (line: string, newline: string) => {
        const filtered = transport.filterStdoutLine?.(line);
        if (filtered === undefined) controller.enqueue(encoder.encode(`${line}${newline}`));
        else if (filtered !== null) controller.enqueue(encoder.encode(`${filtered}${newline}`));
        else filteredCount++;
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            if (buffer.trim()) forward(buffer, '');
            if (filteredCount > 0) logger.debug(`${logPrefix} filtered ${filteredCount} lines from ${transport.agentName} stdout`);
            controller.close();
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (line.trim()) forward(line, '\n');
          }
        }
      } catch (error) {
        controller.error(error);
      } finally {
        reader.releaseLock();
      }
    },
  });
}

/**
 * Spawns an ACP agent as a short-lived client process, initializes it, runs `use`, and always
 * closes the connection and kills the process tree. Shared by capability probes and one-shot
 * agent requests (such as `logout`) that need no session.
 */
export async function withInitializedAcpAgentProcess<T>(params: Readonly<{
  command: string;
  args: ReadonlyArray<string>;
  cwd: string;
  /** The complete child environment. */
  env: NodeJS.ProcessEnv;
  transport: TransportHandler;
  clientName: string;
  initializeTimeoutMs: number;
}>, use: (process: InitializedAcpAgentProcess) => Promise<T>): Promise<T> {
  const logPrefix = `[${params.clientName}]`;
  let child: ChildProcess | null = null;
  let connection: AcpClientConnection | null = null;
  try {
    // Load before spawning: an I/O-sized await between the spawn-error promise
    // below and the initialize race would leave an early spawn error unhandled.
    const { ndJsonStream, PROTOCOL_VERSION } = await loadAcpSdk();
    const invocation = resolveWindowsCommandInvocation({
      command: params.command,
      args: [...params.args],
      env: params.env,
      resolveCommandOnPath: true,
    });

    child = spawn(invocation.command, invocation.args, {
      cwd: params.cwd,
      env: params.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(process.platform === 'win32'
        ? { windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments }
        : null),
    });

    // Missing ACP binaries surface as async spawn errors; if not consumed they bubble up
    // as uncaught exceptions and can crash the daemon process. Use a resolving promise and
    // convert it into a rejecting one only once we know we will not return early.
    const spawnError = new Promise<Error>((resolve) => {
      child?.once('error', (error) => {
        const normalized = error instanceof Error ? error : new Error(String(error));
        logger.debug(`${logPrefix} spawn error (${params.transport.agentName}): ${normalized.message}`);
        resolve(normalized);
      });
    });

    if (!child.stdin || !child.stdout || !child.stderr) {
      throw new Error('Failed to create stdio pipes');
    }
    const spawnErrorPromise = spawnError.then((error): never => {
      throw error;
    });

    child.stderr.on('data', (data: Buffer) => {
      const text = data.toString();
      if (text.trim()) logger.debug(`${logPrefix} stderr(${params.transport.agentName}): ${text.trim()}`);
    });

    const { writable, readable } = nodeToWebStreams(child.stdin, child.stdout);
    connection = await createAcpClientConnection({
      name: params.clientName,
      transport: ndJsonStream(writable, filterStdoutLines(readable, params.transport, logPrefix)),
      handlers: {
        sessionUpdate: async () => {},
        // A one-shot client never asks for permissions; fail closed if the agent does.
        requestPermission: async () => ({ outcome: { outcome: 'selected', optionId: 'cancel' } }),
      },
    });

    const initialized = await Promise.race([
      connection.peer.initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
        clientInfo: { name: params.clientName, version: '0' },
      }),
      new Promise<never>((_, reject) => setTimeout(
        () => reject(new Error(`ACP initialize timeout after ${params.initializeTimeoutMs}ms`)),
        params.initializeTimeoutMs,
      )),
      spawnErrorPromise,
    ]);
    return await use({ connection, initialized });
  } finally {
    connection?.close();
    await connection?.closed.catch(() => {});
    if (child) await killProcessTree(child, { graceMs: 250 }).catch(() => undefined);
  }
}
