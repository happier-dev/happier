import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type { Disposable, PtyExitEvent, PtyProcess, PtyProvider, PtySpawnParams } from './provider';
import { createTerminalPtySessionManager, type TerminalPtySessionManagerConfig } from './sessions';

class InstrumentedFakePty implements PtyProcess {
  public readonly pid: number;
  public readonly ownedProcessGroupId: number;
  public killCount = 0;
  private readonly onDataListeners = new Set<(data: string) => void>();
  private readonly onDataBytesListeners = new Set<(data: string | Buffer) => void>();
  private readonly onExitListeners = new Set<(e: PtyExitEvent) => void>();

  constructor(pid: number) {
    this.pid = pid;
    this.ownedProcessGroupId = pid;
  }

  write(_data: string): void {}
  resize(_cols: number, _rows: number): void {}
  kill(): void {
    this.killCount += 1;
  }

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

  emitString(text: string): void {
    for (const listener of [...this.onDataListeners]) listener(text);
  }

  emitExit(e: PtyExitEvent): void {
    for (const listener of [...this.onExitListeners]) listener(e);
  }

  get dataListenerCount(): number {
    return this.onDataListeners.size + this.onDataBytesListeners.size;
  }

  get exitListenerCount(): number {
    return this.onExitListeners.size;
  }
}

class InstrumentedFakeProvider implements PtyProvider {
  public readonly spawned: Array<{ params: PtySpawnParams; pty: InstrumentedFakePty }> = [];
  private nextPid = 40_000;

  spawn(params: PtySpawnParams): PtyProcess {
    const pty = new InstrumentedFakePty(this.nextPid++);
    this.spawned.push({ params, pty });
    return pty;
  }
}

function defaultConfig(overrides: Partial<TerminalPtySessionManagerConfig> = {}): TerminalPtySessionManagerConfig {
  return {
    bufferMaxBytes: 1_000_000,
    bufferMaxEvents: 1000,
    urlParseBufferLimit: 32_768,
    maxWriteChunkBytes: 16_384,
    defaultCols: 80,
    defaultRows: 24,
    ...overrides,
  };
}

const BASH_ENV = { SHELL: '/bin/bash' } as NodeJS.ProcessEnv;

describe('TerminalPtySessionManager leak and single-buffer contracts', () => {
  it('disposes and removes superseded ended PTY sessions across 100 create/overwrite/exit cycles without orphaning entries', async () => {
    const provider = new InstrumentedFakeProvider();
    const manager = createTerminalPtySessionManager({
      ptyProvider: provider,
      config: defaultConfig(),
      env: BASH_ENV,
      platform: 'linux',
    });

    const cycles = 100;
    const chunk = Buffer.alloc(16 * 1024, 0x61); // 16 KB
    const chunksPerCycle = 32; // 512 KB per cycle
    let lastTerminalId = '';

    try {
      for (let cycle = 0; cycle < cycles; cycle += 1) {
        const opened = await manager.ensure({ terminalKey: 'reused-shell', cwd: '/project' });
        expect(opened.ok).toBe(true);
        if (!opened.ok) throw new Error(opened.errorCode);
        lastTerminalId = opened.terminalId;

        const current = provider.spawned[cycle]!.pty;
        for (let i = 0; i < chunksPerCycle; i += 1) {
          current.emitBytes(chunk);
        }

        // Only the newly created live session should exist; prior ended sessions must never be orphaned.
        expect(manager.list()).toHaveLength(1);
        expect(manager.metrics().activeTerminals).toBe(1);

        if (cycle > 0) {
          const previous = provider.spawned[cycle - 1]!.pty;
          expect(previous.dataListenerCount).toBe(0);
          expect(previous.exitListenerCount).toBe(0);
        }

        current.emitExit({ exitCode: 0 });
        expect(manager.metrics().activeTerminals).toBe(0);
        expect(current.dataListenerCount).toBe(0);
        expect(current.exitListenerCount).toBe(0);
      }

      // Bounded retained exit for the latest terminal stays queryable until closed or replaced.
      expect(manager.list()).toEqual([
        expect.objectContaining({
          terminalId: lastTerminalId,
          terminalKey: 'reused-shell',
          ended: true,
          exit: { exitCode: 0, signal: null },
        }),
      ]);
      expect(manager.metrics().activeTerminals).toBe(0);

      expect(manager.close({ terminalId: lastTerminalId })).toEqual({ ok: true });
      expect(manager.list()).toEqual([]);
      expect(manager.metrics().activeTerminals).toBe(0);
    } finally {
      manager.dispose();
    }
  });

  it('reaps exited terminals from active tracking and detaches PTY listeners immediately while preserving post-exit read contracts', async () => {
    const provider = new InstrumentedFakeProvider();
    const manager = createTerminalPtySessionManager({
      ptyProvider: provider,
      config: defaultConfig(),
      env: BASH_ENV,
      platform: 'linux',
    });

    try {
      const terminalIds: string[] = [];
      for (let i = 0; i < 20; i += 1) {
        const opened = await manager.ensure({ terminalKey: `unique-term-${i}`, cwd: '/project' });
        expect(opened.ok).toBe(true);
        if (!opened.ok) throw new Error(opened.errorCode);
        terminalIds.push(opened.terminalId);
        provider.spawned[i]!.pty.emitBytes(Buffer.from(`output-${i}\n`, 'utf8'));
      }
      expect(manager.metrics().activeTerminals).toBe(20);

      for (let i = 0; i < 20; i += 1) {
        provider.spawned[i]!.pty.emitExit({ exitCode: i });
      }

      // None remain active in sessionsById; all native PTY listeners were detached on exit.
      expect(manager.metrics().activeTerminals).toBe(0);
      for (const { pty } of provider.spawned) {
        expect(pty.dataListenerCount).toBe(0);
        expect(pty.exitListenerCount).toBe(0);
      }

      // Post-exit stream replay and exit metadata remain intact until explicit close.
      const sampleRead = manager.readByteStream({ terminalId: terminalIds[7]!, byteOffset: 0, maxBytes: 4096, maxFrames: 10 });
      expect(sampleRead).toMatchObject({ ok: true, done: true });
      if (sampleRead.ok) {
        expect(sampleRead.frames.at(-1)).toMatchObject({ t: 'exit', exitCode: 7, signal: null });
      }
      expect(manager.get(terminalIds[7]!)).toMatchObject({ ended: true, exit: { exitCode: 7, signal: null } });

      for (const terminalId of terminalIds) {
        expect(manager.close({ terminalId })).toEqual({ ok: true });
      }
      expect(manager.list()).toEqual([]);
      expect(manager.metrics().activeTerminals).toBe(0);
    } finally {
      manager.dispose();
    }
  });

  it.each(['linux', 'win32'] as const)('serves managed service logs, retainedOutput, and observeOutput from the single canonical byteRing without legacy EventBuffer (%s)', async (platform) => {
    const provider = new InstrumentedFakeProvider();
    const manager = createTerminalPtySessionManager({
      ptyProvider: provider,
      config: defaultConfig({ bufferMaxBytes: 64 * 1024, bufferMaxEvents: 256 }),
      env: BASH_ENV,
      platform,
    });

    try {
      const custody = {
        serverId: 'home',
        machineId: 'machine',
        installationId: 'installation',
        workspaceRefId: 'ws',
        projectKey: 'proj',
        rootPath: '/project',
        requesterAccountId: 'alice',
      };
      const service = await manager.spawnManagedService({
        terminalKey: 'svc-single-ring',
        custody,
        launch: { command: '/bin/sh', args: [], cwd: '/project', env: {}, release: () => {} },
      });

      const pty = provider.spawned[0]!.pty;
      const emit = (text: string) => {
        if (platform === 'win32') {
          pty.emitString(text);
        } else {
          pty.emitBytes(Buffer.from(text, 'utf8'));
        }
      };

      const observedLines: string[] = [];
      const stopObserving = manager.observeOutput({
        terminalId: service.terminalId,
        maxLength: 16,
        onOutput: (line) => observedLines.push(line),
      });

      emit('line-1\nhello 世界🚀\n');
      expect(observedLines.at(-1)).toBe('hello 世界🚀');

      // Paginated readLog must not split multi-byte UTF-8 characters mid-codepoint.
      const page1 = await service.logs({ kind: 'read', maxBytes: 15 });
      if (!('kind' in page1) || page1.kind !== 'page') throw new Error('expected page');
      expect(page1.page.text).not.toContain('\uFFFD');

      const page2 = await service.logs({ kind: 'read', maxBytes: 64, cursor: page1.page.nextCursor ?? undefined });
      if (!('kind' in page2) || page2.kind !== 'page') throw new Error('expected page');
      expect(page2.page.text).not.toContain('\uFFFD');
      expect(page1.page.text + page2.page.text).toBe('line-1\nhello 世界🚀\n');

      const backlog = 'x'.repeat(2 * 8192) + 'ready 世界🚀\n';
      emit(backlog);
      const initial = await service.logs({ kind: 'read', maxBytes: 8192, cursor: page2.page.nextCursor ?? undefined });
      if (!('kind' in initial) || initial.kind !== 'page') throw new Error('expected initial page');
      const followed: string[] = [];
      const controller = new AbortController();
      const watcher = await service.logs({ kind: 'watch', maxBytes: 8192, cursor: initial.page.nextCursor ?? undefined,
        signal: controller.signal, emit: result => { if (result.kind === 'page') followed.push(result.page.text); } });
      if (!('dispose' in watcher)) throw new Error('expected watch subscription');
      try {
        expect(followed).toEqual(['x'.repeat(8192), 'ready 世界🚀\n']);
        followed.length = 0;
        emit(backlog);
        expect(followed).toEqual(['x'.repeat(8192), 'x'.repeat(8192), 'ready 世界🚀\n']);
        controller.abort();
        emit('after cancellation\n');
        expect(followed.at(-1)).toBe('ready 世界🚀\n');
      } finally {
        watcher.dispose();
      }

      pty.emitExit({ exitCode: 0 });

      // A settled interactive terminal can exhaust its own retention budget while the
      // finished service handle still owns its output.
      const interactive = await manager.ensure({ terminalKey: 'interactive-after-service', cwd: '/project' });
      if (!interactive.ok) throw new Error(interactive.errorCode);
      const terminal = provider.spawned[1]!.pty;
      const payload = 'x'.repeat(64 * 1024);
      if (platform === 'win32') terminal.emitString(payload);
      else terminal.emitBytes(Buffer.from(payload));
      terminal.emitExit({ exitCode: 0 });
      expect(manager.readByteStream({ terminalId: interactive.terminalId, byteOffset: 0, maxBytes: 64 * 1024, maxFrames: 256 }))
        .toMatchObject({ ok: true, done: true });

      const result = await service.process.wait();
      expect(Buffer.from(result.stdout).toString('utf8')).toBe('line-1\nhello 世界🚀\n' + backlog.repeat(2) + 'after cancellation\n');
      expect(result.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
      stopObserving();
    } finally {
      manager.dispose();
    }
  });

  it('does not maintain a duplicate legacy EventBuffer alongside byteRing in sessions.ts', () => {
    const source = readFileSync(new URL('./sessions.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/\btype EventBuffer\b/);
    expect(source).not.toMatch(/\bfunction pushEvent\b/);
    expect(source).not.toMatch(/\bfunction readFromBuffer\b/);
  });
});
