import { describe, expect, it } from 'vitest';

import type { Disposable, PtyExitEvent, PtyProcess, PtyProvider, PtySpawnParams } from './provider';
import { createTerminalPtySessionManager, type TerminalPtySessionManagerConfig } from './sessions';

class InstrumentedFakePty implements PtyProcess {
  public readonly pid: number;
  public readonly ownedProcessGroupId: number;
  private readonly onDataListeners = new Set<(data: string) => void>();
  private readonly onDataBytesListeners = new Set<(data: string | Buffer) => void>();
  private readonly onExitListeners = new Set<(e: PtyExitEvent) => void>();

  constructor(pid: number) {
    this.pid = pid;
    this.ownedProcessGroupId = pid;
  }

  write(_data: string): void {}
  resize(_cols: number, _rows: number): void {}
  kill(): void {}

  onData(listener: (data: string) => void): Disposable {
    this.onDataListeners.add(listener);
    return { dispose: () => { this.onDataListeners.delete(listener); } };
  }

  onDataBytes(listener: (data: string | Buffer) => void): Disposable {
    this.onDataBytesListeners.add(listener);
    return { dispose: () => { this.onDataBytesListeners.delete(listener); } };
  }

  onExit(listener: (e: PtyExitEvent) => void): Disposable {
    this.onExitListeners.add(listener);
    return { dispose: () => { this.onExitListeners.delete(listener); } };
  }

  emitBytes(chunk: Buffer): void {
    for (const listener of [...this.onDataBytesListeners]) listener(chunk);
  }

  emitExit(e: PtyExitEvent): void {
    for (const listener of [...this.onExitListeners]) listener(e);
  }
}

class InstrumentedFakeProvider implements PtyProvider {
  public readonly spawned: Array<{ params: PtySpawnParams; pty: InstrumentedFakePty }> = [];
  private nextPid = 50_000;

  spawn(params: PtySpawnParams): PtyProcess {
    const pty = new InstrumentedFakePty(this.nextPid++);
    this.spawned.push({ params, pty });
    return pty;
  }
}

function defaultConfig(overrides: Partial<TerminalPtySessionManagerConfig> = {}): TerminalPtySessionManagerConfig {
  return {
    bufferMaxBytes: 64 * 1024,
    bufferMaxEvents: 1000,
    urlParseBufferLimit: 32_768,
    maxWriteChunkBytes: 16_384,
    defaultCols: 80,
    defaultRows: 24,
    ...overrides,
  };
}

const BASH_ENV = { SHELL: '/bin/bash' } as NodeJS.ProcessEnv;

describe('M3-res: bounded byteRing retention across unique ended PTY sessions', () => {
  it('bounds aggregate retained byteRing memory across unique-key exited PTYs to bufferMaxBytes while preserving recent replay and observable ring_overflow gaps + exit metadata', async () => {
    const bufferMaxBytes = 64 * 1024;
    const chunkSize = 32 * 1024;
    const sessionCount = 20; // 20 x 32 KB = 640 KB raw (10x bufferMaxBytes)
    const provider = new InstrumentedFakeProvider();
    const manager = createTerminalPtySessionManager({
      ptyProvider: provider,
      config: defaultConfig({ bufferMaxBytes }),
      env: BASH_ENV,
      platform: 'linux',
    });

    try {
      const terminalIds: string[] = [];
      for (let i = 0; i < sessionCount; i += 1) {
        const opened = await manager.ensure({ terminalKey: `unique-ended-${i}`, cwd: '/project' });
        expect(opened.ok).toBe(true);
        if (!opened.ok) throw new Error(opened.errorCode);
        terminalIds.push(opened.terminalId);

        const pty = provider.spawned[i]!.pty;
        pty.emitBytes(Buffer.alloc(chunkSize, 0x41 + (i % 26)));
        pty.emitExit({ exitCode: i });
      }

      let totalRetainedBytes = 0;
      for (const terminalId of terminalIds) {
        const read = manager.readBytes({ terminalId, byteOffset: 0, maxBytes: bufferMaxBytes, maxChunks: 1000 });
        expect(read.ok).toBe(true);
        if (!read.ok || read.mode !== 'bytes') throw new Error('expected bytes read');
        for (const chunk of read.chunks) totalRetainedBytes += chunk.byteLength;
      }

      // Aggregate retained bytes across all ended sessions must stay within bufferMaxBytes.
      expect(totalRetainedBytes).toBeLessThanOrEqual(bufferMaxBytes);
      expect(manager.metrics().chunksDropped).toBeGreaterThan(0);

      // The two most recently ended sessions (2 x 32 KB = 64 KB) retain full exact replay with no gap.
      for (const recentIndex of [sessionCount - 2, sessionCount - 1]) {
        const recentRead = manager.readBytes({
          terminalId: terminalIds[recentIndex]!,
          byteOffset: 0,
          maxBytes: bufferMaxBytes,
          maxChunks: 1000,
        });
        expect(recentRead.ok).toBe(true);
        if (!recentRead.ok || recentRead.mode !== 'bytes') throw new Error('expected bytes read');
        expect(recentRead.gap).toBeUndefined();
        expect(recentRead.done).toBe(true);
        expect(recentRead.exit).toEqual({ exitCode: recentIndex, signal: null });
        expect(Buffer.concat(recentRead.chunks.map((c) => c.bytes))).toEqual(
          Buffer.alloc(chunkSize, 0x41 + (recentIndex % 26)),
        );
      }

      // Oldest evicted ended session surfaces an explicit ring_overflow gap + preserved exit metadata.
      const oldestId = terminalIds[0]!;
      const oldestRead = manager.readBytes({ terminalId: oldestId, byteOffset: 0, maxBytes: bufferMaxBytes, maxChunks: 1000 });
      expect(oldestRead).toMatchObject({
        ok: true,
        mode: 'bytes',
        chunks: [],
        done: true,
        exit: { exitCode: 0, signal: null },
        gap: {
          droppedBeforeByteOffset: chunkSize,
          nextAvailableByteOffset: chunkSize,
          reason: 'ring_overflow',
        },
      });
      const oldestStream = manager.readByteStream({ terminalId: oldestId, byteOffset: 0, maxBytes: 4096, maxFrames: 10 });
      expect(oldestStream).toMatchObject({ ok: true, done: true });
      if (oldestStream.ok) {
        expect(oldestStream.frames[0]).toMatchObject({ t: 'gap', reason: 'ring_overflow' });
        expect(oldestStream.frames.at(-1)).toMatchObject({ t: 'exit', exitCode: 0, signal: null });
      }
      expect(manager.get(oldestId)).toMatchObject({ ended: true, exit: { exitCode: 0, signal: null } });
    } finally {
      manager.dispose();
    }
  });

  it('preserves active PTY replay, full replay for within-budget ended PTYs, and frees budget on explicit close', async () => {
    const bufferMaxBytes = 64 * 1024;
    const provider = new InstrumentedFakeProvider();
    const manager = createTerminalPtySessionManager({
      ptyProvider: provider,
      config: defaultConfig({ bufferMaxBytes }),
      env: BASH_ENV,
      platform: 'linux',
    });

    try {
      // Active session fills its entire buffer and stays open.
      const active = await manager.ensure({ terminalKey: 'active-live', cwd: '/project' });
      expect(active.ok).toBe(true);
      if (!active.ok) throw new Error(active.errorCode);
      const activePayload = Buffer.alloc(bufferMaxBytes, 0x7a);
      provider.spawned[0]!.pty.emitBytes(activePayload);

      // Ten small unique ended sessions (10 x 1 KB = 10 KB <= 64 KB) all retain full replay.
      const smallIds: string[] = [];
      for (let i = 0; i < 10; i += 1) {
        const opened = await manager.ensure({ terminalKey: `small-ended-${i}`, cwd: '/project' });
        expect(opened.ok).toBe(true);
        if (!opened.ok) throw new Error(opened.errorCode);
        smallIds.push(opened.terminalId);
        provider.spawned[i + 1]!.pty.emitBytes(Buffer.alloc(1024, 0x30 + i));
        provider.spawned[i + 1]!.pty.emitExit({ exitCode: 0 });
      }

      for (let i = 0; i < smallIds.length; i += 1) {
        const read = manager.readBytes({ terminalId: smallIds[i]!, byteOffset: 0, maxBytes: bufferMaxBytes, maxChunks: 100 });
        expect(read.ok).toBe(true);
        if (!read.ok || read.mode !== 'bytes') throw new Error('expected bytes read');
        expect(read.gap).toBeUndefined();
        expect(Buffer.concat(read.chunks.map((c) => c.bytes))).toEqual(Buffer.alloc(1024, 0x30 + i));
      }

      // Closing ended sessions frees their budget; active session's replay remains untouched.
      for (const id of smallIds) {
        expect(manager.close({ terminalId: id })).toEqual({ ok: true });
      }
      const activeRead = manager.readBytes({ terminalId: active.terminalId, byteOffset: 0, maxBytes: bufferMaxBytes, maxChunks: 100 });
      expect(activeRead.ok).toBe(true);
      if (!activeRead.ok || activeRead.mode !== 'bytes') throw new Error('expected bytes read');
      expect(activeRead.gap).toBeUndefined();
      expect(activeRead.done).toBe(false);
      expect(Buffer.concat(activeRead.chunks.map((c) => c.bytes))).toEqual(activePayload);
    } finally {
      manager.dispose();
    }
  });
});
