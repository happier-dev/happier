import { randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { isAbsolute, join } from 'node:path';

import { createSecureTempDirectorySync, writeAtomicTextFile } from '@happier-dev/plugin-sdk/fs';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginJsonStreamClient } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import { PluginError } from '@happier-dev/plugin-sdk';

import { createPiJsonStreamRpcClient } from '../rpc/client.js';
import { buildPiTerminalBridgeSource, createPiTerminalFrameReader, PI_TERMINAL_COMPACTION_STATE } from './bridgeSource.js';
import { readPiTerminalNotices } from './notices.js';

export const PI_TERMINAL_OBSERVATION_LOST = 'happier_pi_terminal_observation_lost';

export class PiTerminalWriterOpenError extends PluginError {
  constructor(message = readPiTerminalNotices('en').writerOpen, readonly starting = false) {
    super({ code: 'provider_temporarily_unavailable', message, retryable: true });
  }
}

export async function createPiTerminalBridge(params: Readonly<{
  lifetime: AbortSignal;
  expandPromptTemplates: boolean;
  onHello(identity: Readonly<{ sessionId: string; sessionFile: string | null }>): boolean;
  onRecord(record: Readonly<Record<string, unknown>>): void;
}>) {
  const directory = createSecureTempDirectorySync({ prefix: 'happier-pi-terminal-' });
  const extensionPath = join(directory.path, 'bridge.mjs');
  const token = randomUUID();
  let resolveStartup!: () => void;
  const startup = new Promise<void>(resolve => { resolveStartup = resolve; });
  let resolveRetirement!: () => void;
  const retirement = new Promise<void>(resolve => { resolveRetirement = resolve; });
  let compaction: { done: Promise<void>; finish: () => void } | null = null;
  function finishCompaction() {
    compaction?.finish();
    compaction = null;
  }
  function onRetirement() {
    finishCompaction();
    resolveStartup();
    resolveRetirement();
  }
  params.lifetime.addEventListener('abort', onRetirement, { once: true });
  if (params.lifetime.aborted) onRetirement();
  const sockets = new Set<Socket>();
  let writer: { readonly pid: number; readonly socket: Socket; openNoticeClaimed: boolean } | null = null;
  let rpc: ReturnType<typeof createPiJsonStreamRpcClient> | null = null;
  let disposing = false;
  const server = createServer(socket => {
    sockets.add(socket);
    const closed = new Promise<void>(resolve => socket.once('close', () => {
      sockets.delete(socket);
      if (writer?.socket === socket) {
        finishCompaction();
        if (rpc && !disposing) params.onRecord({ type: PI_TERMINAL_OBSERVATION_LOST });
        rpc = null;
      }
      resolve();
    }));
    const listeners = new Set<(value: JsonValue) => void | Promise<void>>();
    const client: PluginJsonStreamClient = {
      closed,
      dispose() { socket.destroy(); },
      subscribe(listener) {
        listeners.add(listener);
        return { dispose() { listeners.delete(listener); } };
      },
      write(value) {
        return new Promise<void>((resolve, reject) => {
          socket.write(JSON.stringify(value) + '\n', error => error ? reject(error) : resolve());
        });
      },
    };
    socket.on('error', () => socket.destroy());
    socket.setEncoding('utf8');
    let admitted = false;
    socket.on('data', createPiTerminalFrameReader(record => {
      if (admitted) {
        for (const listener of listeners) void listener(record as JsonValue);
        return true;
      }
      const { type, token: receivedToken, pid, sessionId, sessionFile } = record;
      if (writer !== null || type !== 'hello' || receivedToken !== token || typeof pid !== 'number'
        || !Number.isInteger(pid) || pid <= 1 || pid > 0x7fff_ffff
        || typeof sessionId !== 'string' || !sessionId
        || (sessionFile !== null && (typeof sessionFile !== 'string' || !isAbsolute(sessionFile)))) {
        socket.destroy();
        return false;
      }
      // Keep the witness beyond the lifetime of the connection, even if the session changed.
      writer = { pid, socket, openNoticeClaimed: false };
      admitted = params.onHello({ sessionId, sessionFile });
      if (!admitted) {
        socket.destroy();
        return false;
      }
      rpc = createPiJsonStreamRpcClient({
        handle: { client, dispose: async () => { socket.destroy(); await closed; } },
        onEvent(record) {
          if (record.type === PI_TERMINAL_COMPACTION_STATE) {
            if (record.active === false) finishCompaction();
            if (record.active === true && !compaction && !params.lifetime.aborted) {
              let finish!: () => void;
              const done = new Promise<void>(resolve => { finish = resolve; });
              compaction = { done, finish };
            }
            return;
          }
          params.onRecord(record);
        },
      });
      resolveStartup();
      return true;
    }, () => socket.destroy()));
  });
  const dispose = () => {
    disposing = true;
    params.lifetime.removeEventListener('abort', onRetirement);
    onRetirement();
    for (const socket of sockets) socket.destroy();
    server.close();
    directory.cleanup();
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Pi terminal bridge did not bind.');
    await writeAtomicTextFile({ path: extensionPath, mode: 0o600, contents: buildPiTerminalBridgeSource({ port: address.port, token, expandPromptTemplates: params.expandPromptTemplates }) });
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    extensionPath,
    readRpc: () => writer?.socket.destroyed === false ? rpc : null,
    startup,
    retirement,
    waitForCompaction: () => compaction?.done,
    hasLostWriterConnection: () => writer?.socket.destroyed === true,
    claimWriterOpenNotice() {
      if (writer === null) return true;
      if (writer.openNoticeClaimed) return false;
      writer.openNoticeClaimed = true;
      return true;
    },
    assertWriterRetired(notice?: string) {
      if (writer === null) {
        if (!params.lifetime.aborted) throw new PiTerminalWriterOpenError(notice, true);
        return;
      }
      // A reused PID can keep this conversation waiting until it is reopened.
      try {
        process.kill(writer.pid, 0);
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH') return;
      }
      throw new PiTerminalWriterOpenError(notice);
    },
    dispose,
  };
}
