import { randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { isAbsolute, join } from 'node:path';

import { createSecureTempDirectorySync, writeAtomicTextFile } from '@happier-dev/plugin-sdk/fs';
import { PluginError } from '@happier-dev/plugin-sdk';

import { buildPiTerminalBridgeSource } from './bridgeSource.js';
import { readPiTerminalNotices } from './notices.js';

export class PiTerminalWriterOpenError extends PluginError {
  constructor(message = readPiTerminalNotices('en').writerOpen) {
    super({ code: 'provider_temporarily_unavailable', message, retryable: true });
  }
}

export async function createPiTerminalBridge(params: Readonly<{
  onHello(identity: Readonly<{ sessionId: string; sessionFile: string | null }>): boolean;
  onRecord(record: Readonly<Record<string, unknown>>): void;
}>) {
  const directory = createSecureTempDirectorySync({ prefix: 'happier-pi-terminal-' });
  const extensionPath = join(directory.path, 'bridge.mjs');
  const token = randomUUID();
  const sockets = new Set<Socket>();
  let writer: { readonly pid: number; readonly socket: Socket; openNoticeClaimed: boolean } | null = null;
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setEncoding('utf8');
    let pending = '';
    let admitted = false;
    socket.on('data', (data: string) => {
      const lines = (pending + data).split('\n');
      pending = lines.pop() ?? '';
      if (pending.length > 16 * 1024 * 1024) return socket.destroy();
      for (const line of lines) {
        let value: unknown;
        try { value = JSON.parse(line); }
        catch { return socket.destroy(); }
        if (!value || typeof value !== 'object' || Array.isArray(value)) return socket.destroy();
        const record = value as Readonly<Record<string, unknown>>;
        if (admitted) {
          params.onRecord(record);
          continue;
        }
        const { type, token: receivedToken, pid, sessionId, sessionFile } = record;
        if (writer !== null || type !== 'hello' || receivedToken !== token || typeof pid !== 'number'
          || !Number.isInteger(pid) || pid <= 1 || pid > 0x7fff_ffff
          || typeof sessionId !== 'string' || !sessionId
          || (sessionFile !== null && (typeof sessionFile !== 'string' || !isAbsolute(sessionFile)))) {
          return socket.destroy();
        }
        // Keep the witness beyond the lifetime of the connection, even if the session changed.
        writer = { pid, socket, openNoticeClaimed: false };
        admitted = params.onHello({ sessionId, sessionFile });
        if (!admitted) return socket.destroy();
      }
    });
  });
  const dispose = () => {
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
    await writeAtomicTextFile({ path: extensionPath, mode: 0o600, contents: buildPiTerminalBridgeSource({ port: address.port, token }) });
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    extensionPath,
    hasLostWriterConnection: () => writer?.socket.destroyed === true,
    claimWriterOpenNotice() {
      if (writer === null) return true;
      if (writer.openNoticeClaimed) return false;
      writer.openNoticeClaimed = true;
      return true;
    },
    assertWriterRetired(notice?: string) {
      // A reused PID can keep this conversation waiting until it is reopened.
      if (writer !== null) {
        try {
          process.kill(writer.pid, 0);
        } catch (error) {
          if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH') return;
        }
      }
      throw new PiTerminalWriterOpenError(notice);
    },
    dispose,
  };
}
