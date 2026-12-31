import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

import type { Disposable, PtyExitEvent, PtyProcess, PtyProvider, PtySpawnParams } from '@/integrations/pty/ptyProvider';
import { wrapBracketedPaste } from '@/agent/runtime/terminal/injection/bracketedPaste';
import { createClaudePromptSubmitVerificationPolicy } from '@/backends/claude/unifiedTerminal/claudePromptSubmitVerification';
import { parseClaudeScreenState } from '@/backends/claude/unifiedTerminal/tuiControls/screenState';
import { TERMINAL_SHIFT_TAB_SEQUENCE } from '../terminalHost/controlTypes';
import { createPtyTerminalHostAdapter } from './adapter';
import { createVirtualTerminalScreen } from './virtualTerminalScreen';

class FakePtyProcess implements PtyProcess {
  readonly writes: string[] = [];
  private readonly dataListeners = new Set<(data: string) => void>();
  private readonly exitListeners = new Set<(event: PtyExitEvent) => void>();

  constructor(private readonly onWrite?: ((process: FakePtyProcess, data: string) => void) | undefined) {}

  write(data: string): void {
    this.writes.push(data);
    this.onWrite?.(this, data);
  }

  resize(): void {}

  kill(): void {
    this.emitExit({ exitCode: 0 });
  }

  onData(listener: (data: string) => void): Disposable {
    this.dataListeners.add(listener);
    return { dispose: () => this.dataListeners.delete(listener) };
  }

  onExit(listener: (event: PtyExitEvent) => void): Disposable {
    this.exitListeners.add(listener);
    return { dispose: () => this.exitListeners.delete(listener) };
  }

  emitData(data: string): void {
    for (const listener of this.dataListeners) listener(data);
  }

  emitExit(event: PtyExitEvent): void {
    for (const listener of this.exitListeners) listener(event);
  }
}

function createFakeProvider() {
  const processes: FakePtyProcess[] = [];
  const spawnCalls: PtySpawnParams[] = [];
  const provider: PtyProvider = {
    spawn: (params) => {
      spawnCalls.push(params);
      const process = new FakePtyProcess();
      processes.push(process);
      return process;
    },
  };
  return { provider, processes, spawnCalls };
}

function createFakeProviderWithProcess(factory: () => FakePtyProcess) {
  const processes: FakePtyProcess[] = [];
  const spawnCalls: PtySpawnParams[] = [];
  const provider: PtyProvider = {
    spawn: (params) => {
      spawnCalls.push(params);
      const process = factory();
      processes.push(process);
      return process;
    },
  };
  return { provider, processes, spawnCalls };
}

it('relays the current terminal and app controls through the same private PTY', async () => {
  const { provider, processes } = createFakeProvider();
  const input = Object.assign(new EventEmitter(), {
    isTTY: true as const,
    isRaw: false,
    setRawMode: vi.fn(),
    resume: vi.fn(),
    pause: vi.fn(),
  });
  const output = Object.assign(new EventEmitter(), {
    isTTY: true as const,
    columns: 80,
    rows: 24,
    write: vi.fn(() => true),
  });
  const adapter = createPtyTerminalHostAdapter({ ptyProvider: provider });
  const handle = await adapter.createOrAttachHost({ sessionName: 'private', workingDirectory: '/work',
    spawnArgv: ['provider'], spawnEnv: {}, isolatedEnv: true });
  const suspend = vi.fn();
  const isForeground = vi.fn(async () => true);
  const view = adapter.attachForeground(handle, { input, output, job: { isForeground, suspend } });
  try {
    input.emit('data', Buffer.from('local input'));
    await adapter.createControlPort(handle)!.sendSpecialKey('Escape');
    expect(processes[0]?.writes).toEqual(['local input', '\u001b']);

    const report = '\u001b]7501;Claude is working\u0007';
    processes[0]?.emitData(`${report}Claude output`);
    expect(output.write).toHaveBeenCalledWith(`${report}Claude output`);
    expect(await adapter.createControlPort(handle)!.captureScreen()).toMatchObject({
      status: 'captured', capture: { text: expect.stringContaining('Claude output') },
    });

    input.emit('data', Buffer.from('\x1b[20'));
    input.emit('data', Buffer.from('0~literal\x1a\x1b[201~'));
    expect(suspend).not.toHaveBeenCalled();
    const writesBeforeSuspend = [...processes[0]!.writes];
    processes[0]?.emitData('\u001b[?1049h\u001b[?1006h\u001b[?2031h\u001b[?25l');
    input.emit('data', Buffer.from('before suspend\x1a'));
    expect(suspend).toHaveBeenCalledOnce();
    expect(input.setRawMode).toHaveBeenLastCalledWith(false);
    expect(output.write).toHaveBeenLastCalledWith('\u001b[?1049l\u001b[?1006l\u001b[?2031l\u001b[?25h\u001b[0m');
    const writesAtSuspension = output.write.mock.calls.length;
    processes[0]?.emitData('private background output');
    input.emit('data', Buffer.from('shell input'));
    expect(output.write).toHaveBeenCalledTimes(writesAtSuspension);
    expect(processes[0]?.writes).toEqual([...writesBeforeSuspend, 'before suspend']);
    process.emit('SIGCONT', 'SIGCONT');
    await vi.waitFor(() => expect(output.write).toHaveBeenLastCalledWith('\u001b[?1049h\u001b[?1006h\u001b[?2031h\u001b[?25l'));
    const utf8 = Buffer.from('é');
    input.emit('data', utf8.subarray(0, 1));
    input.emit('data', utf8.subarray(1));
    expect(processes[0]?.writes).toEqual([...writesBeforeSuspend, 'before suspend', 'é']);

    await adapter.dispose(handle);
    const writesAtExit = output.write.mock.calls.length;
    input.emit('data', Buffer.from('shell input'));
    processes[0]?.emitData('late output');
    expect(processes[0]?.writes).toEqual([...writesBeforeSuspend, 'before suspend', 'é']);
    expect(output.write).toHaveBeenCalledTimes(writesAtExit);
    expect(input.setRawMode).toHaveBeenLastCalledWith(false);
  } finally {
    view.dispose();
    await adapter.dispose(handle);
  }
});

type RecordedPtyStream = Readonly<{ cols: number; rows: number; chunks: readonly string[] }>;

function replayRecordedPtyStream(name: string) {
  const stream = JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')) as RecordedPtyStream;
  const screen = createVirtualTerminalScreen({ cols: stream.cols, rows: stream.rows });
  for (const chunk of stream.chunks) screen.write(chunk);
  return { screen, chunks: stream.chunks };
}

function parseCapturedScreen(screen: ReturnType<typeof createVirtualTerminalScreen>) {
  const capture = screen.capture();
  return parseClaudeScreenState(capture.text, { cursor: capture.cursor });
}

describe('createVirtualTerminalScreen with recorded Claude streams', () => {
  it('consumes the charset designation Claude re-sends while a permission dialog is open', () => {
    // The last recorded chunk re-asserts terminal modes with ESC ( B SI while the cursor sits on
    // the focused choice. Printing the designator's B over the ❯ hid the dialog selection.
    const { screen } = replayRecordedPtyStream('claude-2.1.325-permission-dialog.json');
    const state = parseCapturedScreen(screen);

    expect(screen.capture().text).toContain(' ❯ 1. Yes');
    expect(state.permissionPromptVisible).toBe(true);
    expect(state.visibleDialogSelection?.options.find((option) => option.focused)?.shortcut).toBe('1');
    expect(state.visibleDialogSelection?.options.map(({ shortcut }) => shortcut)).toEqual(['1', '2', '3', '4']);
    expect(state.visibleDialogSelection?.options[1]?.label).toMatch(/^Yes, and always allow access to .*permission\/project from this project$/u);
  });

  it('keeps a typed composer clean and submittable when Claude re-asserts its terminal modes', () => {
    // Recorded composer stream (cursor at the end of the typed prompt) followed by the recorded
    // mode re-assertion chunk from the permission stream, as it reaches a composer-focused cursor.
    const prompt = 'fix the flaky build please';
    const { screen } = replayRecordedPtyStream('claude-2.1.325-typed-composer.json');
    const { chunks } = replayRecordedPtyStream('claude-2.1.325-permission-dialog.json');
    const modeReassertion = chunks[chunks.length - 1]!;
    expect(modeReassertion.startsWith('\u001b(B')).toBe(true);

    screen.write(modeReassertion);

    expect(parseCapturedScreen(screen).composerContent).toBe(prompt);
    expect(createClaudePromptSubmitVerificationPolicy().isPromptStagedBeforeSubmit?.({
      promptText: prompt,
      screenText: screen.capture().text,
    })).toBe(true);
  });
});

describe('createVirtualTerminalScreen', () => {
  it('overwrites stale footer cells when Claude redraws a Japanese composer', () => {
    const screen = createVirtualTerminalScreen({ cols: 40, rows: 24 });
    const prompt = 'これでいくわないす\nほで書類の保存場所わかるか？\n今回の元動画との馴染ませる方法をのこしといてくれへんかmdで';

    // Reduced from Claude Code 2.1.319's real 40-column PTY output: the
    // Japanese row overwrites the footer before an absolute-column erase.
    screen.write('\u001b[2;21H◐ medium · /effort');
    screen.write(`\u001b[H❯ これでいくわないす\r\n  ほで書類の保存場所わかるか？\u001b[32G\u001b[K\r\n  今回の元動画との馴染ませる方法をのこ\r\n  しといてくれへんかmdで\r\n${'─'.repeat(40)}`);

    expect(screen.capture().text).not.toContain('medium');
    expect(createClaudePromptSubmitVerificationPolicy().isPromptStagedBeforeSubmit?.({
      promptText: prompt,
      screenText: screen.capture().text,
    })).toBe(true);
  });

  it('wraps wide characters by terminal columns and keeps combining marks on their base', () => {
    const screen = createVirtualTerminalScreen({ cols: 5, rows: 3 });
    screen.write('abc界e');
    screen.write('\u0301');
    expect(screen.capture()).toEqual({ text: 'abc界\né', cursor: { x: 1, y: 1 } });

    screen.write('\u001b[Habcd界');
    expect(screen.capture()).toEqual({ text: 'abcd\n界', cursor: { x: 2, y: 1 } });
  });

  it('clears both cells of a wide character when overwriting or erasing either half', () => {
    const screen = createVirtualTerminalScreen({ cols: 8, rows: 3 });
    screen.write('a界b\r\u001b[3GX');
    expect(screen.capture().text).toBe('a Xb');
    screen.write('\r界b\r\u001b[1K');
    expect(screen.capture().text).toBe('  bb');
    screen.write('\r界\r\u001b[2G\u001b[K');
    expect(screen.capture().text).toBe('');
  });

  it('removes a wide character cut in half by a resize', () => {
    const screen = createVirtualTerminalScreen({ cols: 5, rows: 3 });
    screen.write('abc界');
    screen.resize(4, 3);
    expect(screen.capture().text).toBe('abc');
  });

  it('keeps an emoji modifier on its base across writes and cursor overwrites', () => {
    const screen = createVirtualTerminalScreen({ cols: 5, rows: 3 });
    screen.write('👍\u0301');
    screen.write('🏽XYZ');
    expect(screen.capture()).toEqual({ text: '👍́🏽XYZ', cursor: { x: 5, y: 0 } });

    screen.write('\u001b[3GX');
    expect(screen.capture().text).toBe('👍́🏽XYZ');
  });

  it('gives a standalone emoji modifier its own two cells', () => {
    const screen = createVirtualTerminalScreen({ cols: 5, rows: 3 });
    screen.write('a🏽X');
    expect(screen.capture()).toEqual({ text: 'a🏽X', cursor: { x: 4, y: 0 } });
  });

  it.each([
    ['❤', '\ufe0f', '❤️'],
    ['1', '\ufe0f\u20e3', '1️⃣'],
  ])('updates cell width when %s gains an emoji presentation', (base, marks, glyph) => {
    const screen = createVirtualTerminalScreen({ cols: 5, rows: 3 });
    screen.write(base);
    screen.write(`${marks}XYZ`);
    expect(screen.capture()).toEqual({ text: `${glyph}XYZ`, cursor: { x: 5, y: 0 } });
    screen.write('\u001b[3GX');
    expect(screen.capture().text).toBe(`${glyph}XYZ`);
  });

  it.each(['(', ')', '*', '+'])('consumes the ESC %s charset designation without printing it', (intermediate) => {
    const screen = createVirtualTerminalScreen({ cols: 10, rows: 3 });
    screen.write(`ab\u001b${intermediate}Bc\u001b${intermediate}0d`);
    expect(screen.capture()).toEqual({ text: 'abcd', cursor: { x: 4, y: 0 } });
  });

  it('keeps a question readable when Claude scrolls by lines and repeats its rule', () => {
    // Claude Code 2.1.358 uses these sequences when the terminal supports them, as Herdr Core does.
    const screen = createVirtualTerminalScreen({ cols: 60, rows: 12 });
    screen.write(['one', 'two', 'three', 'four'].map((line, row) => `\u001b[${row + 1};1H${line}`).join(''));
    screen.write([
      '\u001b[1H\u001b[2M\u001b[11H\u001b[2L',
      '\u001b[4H─\u001b[59b',
      '\u001b[5;1H  Ask · Header Color',
      '\u001b[7;1H  │ Which probe color?',
      '\u001b[8;1H  ❯ 1. Amber',
      '\u001b[9;1H    2. Blue',
      '\u001b[10;1H    3. Type something else',
      '\u001b[12;1H  ↑/↓ to navigate · enter to select · esc to cancel',
    ].join(''));

    const state = parseCapturedScreen(screen);
    expect(state.text.split('\n').slice(0, 4)).toEqual(['three', 'four', '', '─'.repeat(60)]);
    expect(state.unrecognizedConfirmationDialogVisible).toBe(false);
    expect(state.nativeQuestionPresentation).toMatchObject({
      question: 'Which probe color?', options: [{ label: 'Amber', focused: true }, { label: 'Blue' }, {}],
    });
  });

  it('inserts and deletes whole lines from the cursor row down', () => {
    const screen = createVirtualTerminalScreen({ cols: 4, rows: 4 });
    screen.write('a\r\nb\r\nc\r\nd');
    screen.write('\u001b[2;3H\u001b[L');
    expect(screen.capture()).toEqual({ text: 'a\n\nb\nc', cursor: { x: 0, y: 1 } });
    screen.write('\u001b[1;3H\u001b[2M');
    expect(screen.capture()).toEqual({ text: 'b\nc', cursor: { x: 0, y: 0 } });
    screen.write('\u001b[2H\u001b[99M');
    expect(screen.capture().text).toBe('b');
  });

  it('repeats the last printed character by its terminal width', () => {
    const screen = createVirtualTerminalScreen({ cols: 8, rows: 2 });
    screen.write('x\u001b[2b日\u001b[1m\u001b[b');
    expect(screen.capture()).toEqual({ text: 'xxx日日', cursor: { x: 7, y: 0 } });
  });

  it.each([
    ['accented letter', 'e\u0301', 1],
    ['emoji with a skin tone', '👍🏽', 2],
    ['emoji presentation', '❤\ufe0f', 2],
  ])('repeats a completed %s as its own glyph', (_name, glyph, width) => {
    const screen = createVirtualTerminalScreen({ cols: 8, rows: 2 });
    screen.write(`${glyph}\u001b[2b`);
    expect(screen.capture()).toEqual({ text: glyph.repeat(3), cursor: { x: width * 3, y: 0 } });
  });

  it.each([
    ['x', 4], ['日', 4], ['日', 5],
  ])('repeats %s on a %i-column screen without doing work beyond the screen', (glyph, cols) => {
    const repeat = (count: number) => {
      const screen = createVirtualTerminalScreen({ cols, rows: 3 });
      screen.write(`a\r\nb\r\n${glyph}\u001b[${count}b`);
      return screen.capture();
    };
    // Glyphs per row: a count that differs by whole rows ends on the same screen.
    const perRow = Math.floor(cols / (glyph === 'x' ? 1 : 2));
    for (let extra = 0; extra < perRow; extra += 1) {
      const small = 20 * perRow + extra;
      const written = createVirtualTerminalScreen({ cols, rows: 3 });
      written.write(`a\r\nb\r\n${glyph}${glyph.repeat(small)}`);
      expect(repeat(small)).toEqual(written.capture());
      expect(repeat(small + perRow * 500_000_000)).toEqual(written.capture());
    }
  });

  it('forgets the character to repeat after a full reset', () => {
    const screen = createVirtualTerminalScreen({ cols: 8, rows: 2 });
    screen.write('x\u001bc\u001b[b');
    expect(screen.capture()).toEqual({ text: '', cursor: { x: 0, y: 0 } });
  });

  it('inserts and deletes lines only inside the scroll region', () => {
    const screen = createVirtualTerminalScreen({ cols: 4, rows: 4 });
    screen.write('a\r\nb\r\nc\r\nd\u001b[2;3r');
    screen.write('\u001b[4;3H\u001b[M');
    expect(screen.capture()).toEqual({ text: 'a\nb\nc\nd', cursor: { x: 2, y: 3 } });
    screen.write('\u001b[2;3H\u001b[M');
    expect(screen.capture()).toEqual({ text: 'a\nc\n\nd', cursor: { x: 0, y: 1 } });
    screen.write('\u001b[L');
    expect(screen.capture().text).toBe('a\n\nc\nd');
    screen.write('\u001b[r\u001b[M');
    expect(screen.capture().text).toBe('\nc\nd');
  });

  it('scrolls only the margin rows on line feed and autowrap', () => {
    const screen = createVirtualTerminalScreen({ cols: 2, rows: 5 });
    screen.write('a\r\nb\r\nc\r\nd\r\ne\u001b[1;3r\u001b[3;1H\n');
    expect(screen.capture()).toEqual({ text: 'b\nc\n\nd\ne', cursor: { x: 0, y: 2 } });
    screen.write('xyz');
    expect(screen.capture()).toEqual({ text: 'c\nxy\nz\nd\ne', cursor: { x: 1, y: 2 } });
    // Below the margins the last row is a floor, not a reason to scroll.
    screen.write('\u001b[5;1H\n');
    expect(screen.capture()).toEqual({ text: 'c\nxy\nz\nd\ne', cursor: { x: 0, y: 4 } });
  });

  it('keeps separate scroll margins for the main and alternate screens', () => {
    const screen = createVirtualTerminalScreen({ cols: 4, rows: 4 });
    screen.write('a\r\nb\r\nc\r\nd\u001b[2;3r\u001b[?1049h');
    screen.write('w\r\nx\u001b[1;1H\u001b[M');
    expect(screen.capture().text).toBe('x');
    screen.write('\u001b[1;2r\u001b[?1049l\u001b[1;1H\u001b[M');
    expect(screen.capture().text).toBe('a\nb\nc\nd');
  });

  it('keeps scroll margins when a resize does not change the size', () => {
    const screen = createVirtualTerminalScreen({ cols: 4, rows: 4 });
    screen.write('a\r\nb\r\nc\r\nd\u001b[2;3r');
    screen.resize(4, 4);
    screen.write('\u001b[1;1H\u001b[M');
    expect(screen.capture().text).toBe('a\nb\nc\nd');
  });

  it.each(['?M', '?L', '?2b', '2 b'])('ignores the unrelated sequence CSI %s', (sequence) => {
    const screen = createVirtualTerminalScreen({ cols: 4, rows: 4 });
    screen.write('a\r\nb\r\nc\u001b[1;2H');
    const before = screen.capture();
    screen.write(`\u001b[${sequence}`);
    expect(screen.capture()).toEqual(before);
  });

  it('does not interpret a rectangular attribute change as scroll margins', () => {
    const screen = createVirtualTerminalScreen({ cols: 4, rows: 4 });
    screen.write('a\r\nb\r\nc\r\nd\u001b[1;3;3;4;1$r');
    screen.write('\u001b[4;1H\u001b[M');
    expect(screen.capture()).toEqual({ text: 'a\nb\nc', cursor: { x: 0, y: 3 } });
  });

  it('scrolls out cells a repeated wide character cannot cover', () => {
    const write = (tail: string) => {
      const screen = createVirtualTerminalScreen({ cols: 3, rows: 3 });
      screen.write(`\u001b[1;3Ha\u001b[2;3Hb\u001b[3;3Hc\u001b[H日\u001b[H${tail}`);
      return screen.capture();
    };
    for (let count = 1; count <= 12; count += 1) {
      expect(write(`\u001b[${count}b`)).toEqual(write('日'.repeat(count)));
    }
  });

  it('keeps the composer readable when Claude sends an image to the terminal', () => {
    // Claude Code 2.1.358 sends thumbnails as Kitty graphics where the terminal supports them.
    const screen = createVirtualTerminalScreen({ cols: 40, rows: 8 });
    const rule = '─'.repeat(40);
    screen.write(`\u001b[4;1H${rule}\u001b[5;1H❯ Yes\u001b[6;1H${rule}\u001b[5;6H`);
    const before = screen.capture();
    screen.write(`\u001b_Ga=T,U=1,q=2,f=100,m=1;${'QUJD'.repeat(100)}`);
    screen.write(`${'QUJD'.repeat(100)}\u001b`);
    screen.write('\\');

    expect(screen.capture()).toEqual(before);
    expect(parseCapturedScreen(screen).composerContent).toBe('Yes');
  });

  it.each([
    ['device control', 'P'], ['start of string', 'X'], ['privacy message', '^'], ['application program command', '_'],
  ])('ignores the payload of a %s string and resumes after it', (_name, introducer) => {
    const screen = createVirtualTerminalScreen({ cols: 10, rows: 2 });
    screen.write(`a\u001b${introducer}hidden\u0007\r\npayload\u001b\\b`);
    expect(screen.capture()).toEqual({ text: 'ab', cursor: { x: 2, y: 0 } });
    // A new escape sequence, CAN or the one-character terminator also ends the string.
    screen.write(`\u001b${introducer}hidden\u001b[1Cc\u001b${introducer}hidden\u0018d\u001b${introducer}hidden\u009ce`);
    expect(screen.capture().text).toBe('ab cde');
  });

  it('restores the cursor saved by DECSC around a scroll-region reset', () => {
    const screen = createVirtualTerminalScreen({ cols: 10, rows: 3 });
    screen.write('\u001b[2;4H\u001b7\u001b[r');
    expect(screen.capture().cursor).toEqual({ x: 0, y: 0 });
    screen.write('\u001b[3;1Hy\u001b8x');
    expect(screen.capture()).toEqual({ text: '\n   x\ny', cursor: { x: 4, y: 1 } });
  });

  it('restores the main screen and cursor when leaving the alternate screen', () => {
    const screen = createVirtualTerminalScreen({ cols: 10, rows: 3 });
    screen.write('$ claude');
    screen.write('\u001b[?1049h');
    expect(screen.capture()).toEqual({ text: '', cursor: { x: 0, y: 0 } });
    screen.write('\u001b[2;1H> composer');
    screen.write('\u001b[?1049l');
    expect(screen.capture()).toEqual({ text: '$ claude', cursor: { x: 8, y: 0 } });
  });

  it('tracks clear-screen and cursor-position terminal writes', () => {
    const screen = createVirtualTerminalScreen({ cols: 20, rows: 4 });

    screen.write('old line');
    screen.write('\u001b[2J\u001b[H> ready');
    screen.write('\u001b[2;3Hbox');

    expect(screen.capture()).toEqual({
      text: '> ready\n  box',
      cursor: { x: 5, y: 1 },
    });
  });
});

describe('createPtyTerminalHostAdapter', () => {
  it('spawns a PTY process and captures the virtual terminal screen', async () => {
    const fake = createFakeProvider();
    const adapter = createPtyTerminalHostAdapter({
      ptyProvider: fake.provider,
      cols: 80,
      rows: 4,
      inputStabilityDelayMs: 0,
      now: () => 123,
    });

    const handle = await adapter.createOrAttachHost({
      sessionName: 'happier-claude-windows',
      workingDirectory: 'C:\\repo',
      spawnArgv: ['node.exe', 'runner.cjs', 'launch.json'],
      spawnEnv: { HAPPIER_SECRET: 'secret', TERM: 'xterm-256color' },
      isolatedEnv: true,
    });
    fake.processes[0]?.emitData('\u001b[2J\u001b[HWhat would you like to work on?\r\n> ');

    expect(handle).toMatchObject({
      kind: 'windows_console',
      sessionName: 'happier-claude-windows',
      paneId: 'happier-claude-windows',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        requiresLocalAttachmentInfo: false,
      },
    });
    expect(fake.spawnCalls[0]).toMatchObject({
      file: 'node.exe',
      args: ['runner.cjs', 'launch.json'],
      options: {
        cwd: 'C:\\repo',
        cols: 80,
        rows: 4,
      },
    });
    expect(fake.spawnCalls[0]?.options.env?.HAPPIER_SECRET).toBe('secret');
    await expect(adapter.captureInputState?.(handle)).resolves.toMatchObject({
      stable: true,
      currentInput: 'What would you like to work on?\n>',
      cursor: { x: 2, y: 1 },
      observedAt: 123,
    });
    await expect(adapter.createControlPort?.(handle)?.captureScreen()).resolves.toMatchObject({
      status: 'captured',
      capture: {
        text: 'What would you like to work on?\n>',
        cursor: { x: 2, y: 1 },
        hostKind: 'windows_console',
      },
    });
  });

  it('injects prompts and terminal control keys through the PTY', async () => {
    const fake = createFakeProvider();
    const adapter = createPtyTerminalHostAdapter({
      ptyProvider: fake.provider,
      inputStabilityDelayMs: 0,
      now: () => 456,
    });

    const handle = await adapter.createOrAttachHost({
      sessionName: 'happier-claude-windows',
      workingDirectory: 'C:\\repo',
      spawnArgv: ['node.exe'],
      spawnEnv: {},
      isolatedEnv: true,
    });
    const result = await adapter.injectUserPrompt(handle, {
      text: 'line one\nline two',
      multiline: true,
      origin: { kind: 'ui_pending', nonce: 'n1' },
      scheduling: {},
    });
    const port = adapter.createControlPort?.(handle);
    await port?.sendSpecialKey('ShiftTab');
    await port?.sendSpecialKey('CtrlC');
    await port?.sendSpecialKey('ArrowUp');
    await port?.sendSpecialKey('ArrowDown');

    expect(result).toEqual({ status: 'injected', at: 456, bytesWritten: 17 });
    expect(fake.processes[0]?.writes).toEqual([
      'line one\nline two',
      '\r',
      TERMINAL_SHIFT_TAB_SEQUENCE,
      '\u0003',
      '\u001b[A',
      '\u001b[B',
    ]);
  });

  it('authorizes at the final PTY write boundary and leaves the terminal untouched when denied', async () => {
    const order: string[] = [];
    const fake = createFakeProviderWithProcess(() => new FakePtyProcess((_process, data) => {
      order.push(`write:${data}`);
    }));
    const adapter = createPtyTerminalHostAdapter({
      ptyProvider: fake.provider,
      inputStabilityDelayMs: 0,
    });
    const handle = await adapter.createOrAttachHost({
      sessionName: 'happier-claude-windows',
      workingDirectory: 'C:\\repo',
      spawnArgv: ['node.exe'],
      spawnEnv: {},
      isolatedEnv: true,
    });
    const input = {
      text: 'attempt prompt',
      multiline: false,
      origin: { kind: 'ui_pending' as const, nonce: 'n-authorize' },
      scheduling: {},
    };

    await expect(adapter.injectUserPrompt(handle, input, {
      authorizeBeforeWrite: async () => {
        order.push('authorize:denied');
        return false;
      },
    })).resolves.toEqual({
      status: 'failed',
      reason: 'no_target',
      phase: 'before_write',
      duplicateRisk: 'none',
      recoverable: false,
    });
    expect(order).toEqual(['authorize:denied']);

    await expect(adapter.injectUserPrompt(handle, input, {
      authorizeBeforeWrite: async () => {
        order.push('authorize:accepted');
        return true;
      },
    })).resolves.toMatchObject({ status: 'injected' });
    expect(order).toEqual([
      'authorize:denied',
      'authorize:accepted',
      'write:attempt prompt',
      'write:\r',
    ]);
  });

  it('writes large prompts to the PTY as one text operation plus a submit carriage return', async () => {
    const fake = createFakeProvider();
    const adapter = createPtyTerminalHostAdapter({
      ptyProvider: fake.provider,
      inputStabilityDelayMs: 0,
      postWriteLivenessDelayMs: 0,
      now: () => 789,
    });
    const handle = await adapter.createOrAttachHost({
      sessionName: 'happier-claude-windows',
      workingDirectory: 'C:\\repo',
      spawnArgv: ['node.exe'],
      spawnEnv: {},
      isolatedEnv: true,
    });
    const prompt = `${'line\n'.repeat(60_000)}tail`;

    await expect(adapter.injectUserPrompt(handle, {
      text: prompt,
      multiline: true,
      origin: { kind: 'ui_pending', nonce: 'n-large' },
      scheduling: {},
    })).resolves.toEqual({ status: 'injected', at: 789, bytesWritten: Buffer.byteLength(prompt) });

    expect(fake.processes[0]?.writes).toEqual([prompt, '\r']);
  });

  it('waits for a multiline prompt to reach the PTY composer before submitting it', async () => {
    const prompt = 'first line\nsecond line';
    const fake = createFakeProviderWithProcess(() => new FakePtyProcess((process, data) => {
      if (data === '\r') {
        process.emitData('\u001b[2J\u001b[HClaude Code\r\n> ');
      }
    }));
    const adapter = createPtyTerminalHostAdapter({
      ptyProvider: fake.provider,
      inputStabilityDelayMs: 0,
      postWriteLivenessDelayMs: 0,
      promptSubmitVerification: createClaudePromptSubmitVerificationPolicy(),
    });
    const handle = await adapter.createOrAttachHost({
      sessionName: 'happier-claude-windows',
      workingDirectory: 'C:\\repo',
      spawnArgv: ['node.exe'],
      spawnEnv: {},
      isolatedEnv: true,
    });

    const injection = adapter.injectUserPrompt(handle, {
      text: prompt,
      multiline: true,
      origin: { kind: 'ui_pending', nonce: 'n-delayed-paste' },
      scheduling: { timeoutMs: 500 },
    });

    await vi.waitFor(() => {
      expect(fake.processes[0]?.writes).toEqual([wrapBracketedPaste(prompt)]);
    });
    fake.processes[0]?.emitData('\u001b[2J\u001b[H> [Pasted text #1 +1 lines]');

    await expect(injection).resolves.toMatchObject({ status: 'injected' });
    expect(fake.processes[0]?.writes).toEqual([wrapBracketedPaste(prompt), '\r']);
  });

  it('waits for a single-line prompt to reach the PTY composer before submitting it', async () => {
    const prompt = 'Reply exactly WINDOWS_QA_READY and then wait for my next message.';
    const fake = createFakeProviderWithProcess(() => new FakePtyProcess((process, data) => {
      if (data === '\r') {
        process.emitData('\u001b[2J\u001b[HClaude Code\r\n> ');
      }
    }));
    const adapter = createPtyTerminalHostAdapter({
      ptyProvider: fake.provider,
      inputStabilityDelayMs: 0,
      postWriteLivenessDelayMs: 0,
      promptSubmitVerification: createClaudePromptSubmitVerificationPolicy(),
    });
    const handle = await adapter.createOrAttachHost({
      sessionName: 'happier-claude-windows',
      workingDirectory: 'C:\\repo',
      spawnArgv: ['node.exe'],
      spawnEnv: {},
      isolatedEnv: true,
    });

    const injection = adapter.injectUserPrompt(handle, {
      text: prompt,
      multiline: false,
      origin: { kind: 'ui_pending', nonce: 'n-delayed-single-line' },
      scheduling: { timeoutMs: 500 },
    });

    await vi.waitFor(() => {
      expect(fake.processes[0]?.writes).toEqual([prompt]);
    });
    fake.processes[0]?.emitData(`\u001b[2J\u001b[H> ${prompt}`);

    await expect(injection).resolves.toMatchObject({ status: 'injected' });
    expect(fake.processes[0]?.writes).toEqual([prompt, '\r']);
  });

  it('gives staging and Enter their own bounded phase after a slow successful PTY write', async () => {
    let nowMs = 1_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    const prompt = 'continue';
    const fake = createFakeProviderWithProcess(() => new FakePtyProcess((process, data) => {
      if (data === prompt) {
        nowMs += 100;
        process.emitData(`\u001b[2J\u001b[H> ${prompt}`);
      } else if (data === '\r') {
        process.emitData('\u001b[2J\u001b[HClaude Code\r\n> ');
      }
    }));
    const adapter = createPtyTerminalHostAdapter({
      ptyProvider: fake.provider,
      inputStabilityDelayMs: 0,
      postWriteLivenessDelayMs: 0,
      promptSubmitVerification: createClaudePromptSubmitVerificationPolicy(),
    });
    const handle = await adapter.createOrAttachHost({
      sessionName: 'happier-claude-windows',
      workingDirectory: 'C:\\repo',
      spawnArgv: ['node.exe'],
      spawnEnv: {},
      isolatedEnv: true,
    });

    try {
      await expect(adapter.injectUserPrompt(handle, {
        text: prompt,
        multiline: false,
        origin: { kind: 'ui_pending', nonce: 'n-slow-write' },
        scheduling: { timeoutMs: 100 },
      })).resolves.toMatchObject({ status: 'injected' });
    } finally {
      nowSpy.mockRestore();
    }

    expect(fake.processes[0]?.writes).toEqual([prompt, '\r']);
  });

  it('does not submit or report injection when multiline prompt staging times out', async () => {
    const prompt = 'first line\nsecond line';
    const fake = createFakeProvider();
    const adapter = createPtyTerminalHostAdapter({
      ptyProvider: fake.provider,
      inputStabilityDelayMs: 0,
      postWriteLivenessDelayMs: 0,
      promptSubmitVerification: createClaudePromptSubmitVerificationPolicy(),
    });
    const handle = await adapter.createOrAttachHost({
      sessionName: 'happier-claude-windows',
      workingDirectory: 'C:\\repo',
      spawnArgv: ['node.exe'],
      spawnEnv: {},
      isolatedEnv: true,
    });

    await expect(adapter.injectUserPrompt(handle, {
      text: prompt,
      multiline: true,
      origin: { kind: 'ui_pending', nonce: 'n-paste-timeout' },
      scheduling: { timeoutMs: 10 },
    })).resolves.toEqual({
      status: 'failed',
      reason: 'timeout',
      phase: 'after_write_before_enter',
      duplicateRisk: 'possible',
      recoverable: true,
    });
    expect(fake.processes[0]?.writes).toEqual([wrapBracketedPaste(prompt)]);
  });

  it('reports pane death after the PTY exits', async () => {
    const fake = createFakeProvider();
    const adapter = createPtyTerminalHostAdapter({ ptyProvider: fake.provider });
    const handle = await adapter.createOrAttachHost({
      sessionName: 'happier-claude-windows',
      workingDirectory: 'C:\\repo',
      spawnArgv: ['node.exe'],
      spawnEnv: {},
      isolatedEnv: true,
    });

    fake.processes[0]?.emitExit({ exitCode: 9 });

    await expect(adapter.evaluateLiveness(handle)).resolves.toMatchObject({
      paneAlive: false,
      paneDead: true,
      paneExitStatus: 9,
    });
    await expect(adapter.injectUserPrompt(handle, {
      text: 'hello',
      multiline: false,
      origin: { kind: 'ui_pending', nonce: 'n2' },
      scheduling: {},
    })).resolves.toMatchObject({
      status: 'failed',
      reason: 'pane_dead',
      recoverable: false,
    });
  });

  it('does not report a prompt as injected when the PTY closes immediately after the write', async () => {
    const fake = createFakeProviderWithProcess(() => new FakePtyProcess((process) => {
      queueMicrotask(() => process.emitExit({ exitCode: 1 }));
    }));
    const adapter = createPtyTerminalHostAdapter({
      ptyProvider: fake.provider,
      inputStabilityDelayMs: 0,
      postWriteLivenessDelayMs: 0,
    });
    const handle = await adapter.createOrAttachHost({
      sessionName: 'happier-claude-windows',
      workingDirectory: 'C:\\repo',
      spawnArgv: ['node.exe'],
      spawnEnv: {},
      isolatedEnv: true,
    });

    await expect(adapter.injectUserPrompt(handle, {
      text: 'hello',
      multiline: false,
      origin: { kind: 'ui_pending', nonce: 'n3' },
      scheduling: {},
    })).resolves.toEqual({
      status: 'failed',
      reason: 'host_unreachable',
      phase: 'after_enter_unknown',
      duplicateRisk: 'possible',
      recoverable: true,
    });
  });

  it('reports post-submit verification failure without claiming the live PTY host is unreachable', async () => {
    const prompt = 'Prompt remains visible while Claude accepts it asynchronously.';
    const fake = createFakeProviderWithProcess(() => new FakePtyProcess((process, data) => {
      if (data === prompt) {
        process.emitData(`\u001b[2J\u001b[H> ${prompt}`);
      }
    }));
    const adapter = createPtyTerminalHostAdapter({
      ptyProvider: fake.provider,
      inputStabilityDelayMs: 0,
      postWriteLivenessDelayMs: 0,
      promptSubmitVerification: createClaudePromptSubmitVerificationPolicy(),
    });
    const handle = await adapter.createOrAttachHost({
      sessionName: 'happier-claude-windows',
      workingDirectory: 'C:\\repo',
      spawnArgv: ['node.exe'],
      spawnEnv: {},
      isolatedEnv: true,
    });

    await expect(adapter.injectUserPrompt(handle, {
      text: prompt,
      multiline: false,
      origin: { kind: 'ui_pending', nonce: 'n-verification-failed' },
      scheduling: { timeoutMs: 1_000 },
    })).resolves.toEqual({
      status: 'failed',
      reason: 'verification_failed',
      phase: 'after_enter_unknown',
      duplicateRisk: 'possible',
      recoverable: true,
    });
    await expect(adapter.evaluateLiveness(handle)).resolves.toMatchObject({
      paneAlive: true,
      paneDead: false,
    });
    expect(fake.processes[0]?.writes).toEqual([prompt, '\r']);
  });

  it('does not mistake Claude\'s submitted prompt row for an unsent Windows composer draft', async () => {
    const prompt = 'Reply exactly with WIN-CLAUDE-UNIFIED-CS-AFTERFIX2-FIRST-20260629T1535Z and nothing else.';
    const fake = createFakeProviderWithProcess(() => new FakePtyProcess((process, data) => {
      process.emitData(data === '\r'
        ? `\u001b[2J\u001b[H> ${prompt}\r\nClaude Code\r\n> `
        : `\u001b[2J\u001b[H> ${prompt}`);
    }));
    const adapter = createPtyTerminalHostAdapter({
      ptyProvider: fake.provider,
      inputStabilityDelayMs: 0,
      postWriteLivenessDelayMs: 0,
      promptSubmitVerification: createClaudePromptSubmitVerificationPolicy(),
    });
    const handle = await adapter.createOrAttachHost({
      sessionName: 'happier-claude-windows',
      workingDirectory: 'C:\\repo',
      spawnArgv: ['node.exe'],
      spawnEnv: {},
      isolatedEnv: true,
    });

    await expect(adapter.injectUserPrompt(handle, {
      text: prompt,
      multiline: false,
      origin: { kind: 'ui_pending', nonce: 'n-stuck-single-line' },
      scheduling: {},
    })).resolves.toMatchObject({ status: 'injected' });

    expect(fake.processes[0]?.writes).toEqual([prompt, '\r']);
  });
});
