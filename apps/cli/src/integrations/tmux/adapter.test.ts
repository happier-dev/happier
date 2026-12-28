import { describe, expect, it, vi } from 'vitest';
import { execFile, spawn } from 'node:child_process';
import { rmdir, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';

import {
  createTmuxTerminalHostAdapter,
  resolveTmuxCommandEnvironmentForHostHandle,
  type TmuxTerminalHostUtility,
} from './adapter';
import { TmuxUtilities, type TmuxSpawnResult } from './TmuxUtilities';
import type { TmuxCommandResult } from './types';
import {
  createClaudeUnifiedPromptInput,
  createClaudeUnifiedTurnNeutralControlInput,
} from '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/turnInput';

function createUtility(overrides?: Partial<TmuxTerminalHostUtility>): TmuxTerminalHostUtility {
  return {
    executeTmuxCommand: vi.fn(async (args: readonly string[]): Promise<TmuxCommandResult> => ({
      returncode: 0,
      stdout: args[0] === 'display-message' ? '0\t12345\tclaude\n' : '',
      stderr: '',
      command: [...args],
    })),
    spawnInTmux: vi.fn(async (): Promise<TmuxSpawnResult> => ({ success: true, creationDisposition: 'created_or_uncertain', sessionId: 'session-a:@7', sessionName: 'session-a', windowName: 'claude', windowId: '@7', pid: 12345 })),
    captureCurrentInput: vi.fn(async () => ''),
    captureCursorPosition: vi.fn(async () => null),
    sendKeys: vi.fn(async () => true),
    killWindow: vi.fn(async () => true),
    ...overrides,
  };
}

describe('createTmuxTerminalHostAdapter', () => {
  it('observes the native command of the exact tmux pane', async () => {
    const argv = [process.execPath, '-e', 'setInterval(() => {}, 1000)'];
    const native = spawn(argv[0]!, argv.slice(1), { stdio: 'ignore' });
    const exited = new Promise<void>(resolve => native.once('exit', () => resolve()));
    try {
      await new Promise<void>((resolve, reject) => {
        native.once('spawn', resolve);
        native.once('error', reject);
      });
      const utility = createUtility({
        executeTmuxCommand: vi.fn(async (args: readonly string[]) => ({
          returncode: 0,
          stdout: args[0] === 'display-message' ? `0|${native.pid}|node\n` : '',
          stderr: '',
          command: [...args],
        })),
      });
      const adapter = createTmuxTerminalHostAdapter({ tmux: utility });
      const handle = await adapter.createOrAttachHost({
        sessionName: 'session-a', workingDirectory: process.cwd(), spawnArgv: argv, spawnEnv: {}, isolatedEnv: false,
      });
      await expect(adapter.captureProcessObservations?.(handle)).resolves.toEqual([{ pid: native.pid, argv }]);
      expect(utility.executeTmuxCommand).toHaveBeenCalledWith(['has-session', '-t', '=session-a:@7']);
    } finally {
      if (native.pid) {
        native.kill();
        await exited;
      }
    }
  });

  it.each(['queued prompt', 'turn-neutral control'] as const)('writes a ready Claude %s through the real input producer', async (kind) => {
    const adapter = createTmuxTerminalHostAdapter({ tmux: createUtility(), wait: async () => undefined });
    const input = kind === 'queued prompt'
      ? createClaudeUnifiedPromptInput({ text: 'hello claude', sessionId: 'session-a', nonce: 1, isSteer: false })
      : createClaudeUnifiedTurnNeutralControlInput({ text: '/goal clear', sessionId: 'session-a', nonce: 1 });

    await expect(adapter.injectUserPrompt({ kind: 'tmux', sessionName: 'session-a', paneId: '@7', attachMetadata: {
      attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required',
    } }, input))
      .resolves.toMatchObject({ status: 'injected', bytesWritten: Buffer.byteLength(input.text) });
  });

  it('still defers a real Claude queued prompt while terminal input is changing', async () => {
    const utility = createUtility({
      captureCurrentInput: vi.fn(async () => 'changed draft').mockResolvedValueOnce('first draft'),
    });
    const adapter = createTmuxTerminalHostAdapter({ tmux: utility, wait: async () => undefined });
    const input = createClaudeUnifiedPromptInput({ text: 'hello claude', sessionId: 'session-a', nonce: 1, isSteer: false });

    await expect(adapter.injectUserPrompt({ kind: 'tmux', sessionName: 'session-a', paneId: '@7', attachMetadata: {
      attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required',
    } }, input))
      .resolves.toMatchObject({ status: 'deferred', reason: 'user_typing', recoverable: true });
    expect(vi.mocked(utility.executeTmuxCommand).mock.calls.some(([args]) => args[0] === 'load-buffer')).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('preserves unconfirmed exclusive creation ownership across the real tmux owner', async () => {
    let launchCommand = '';
    class AcceptedTmux extends TmuxUtilities {
      override async executeTmuxCommand(cmd: string[]): Promise<TmuxCommandResult | null> {
        if (cmd[0] === 'list-sessions') return { returncode: 0, stdout: '', stderr: '', command: cmd };
        if (cmd[0] === 'new-session') {
          launchCommand = cmd[cmd.indexOf(';') - 1]!;
          return { returncode: 1, stdout: '', stderr: '', command: cmd, timedOut: true };
        }
        return null;
      }
    }
    const adapter = createTmuxTerminalHostAdapter({ tmux: new AcceptedTmux() });
    try {
      await expect(adapter.createOrAttachHost({
        sessionName: 'owned-session', workingDirectory: '/workspace', spawnArgv: ['native'], spawnEnv: {}, isolatedEnv: true,
      })).rejects.toMatchObject({ creationDisposition: 'created_or_uncertain', cleanupIncomplete: false });
    } finally {
      const { stdout } = await promisify(execFile)('/bin/sh', ['-c', `printf '%s\\n' ${launchCommand}`]);
      const scriptPath = stdout.trim().split('\n')[1]!;
      await unlink(scriptPath);
      await rmdir(dirname(scriptPath));
    }
  });
  it('preserves classified OS spawnFailure errno on the TerminalHostCreationError cause', async () => {
    const utility = createUtility({
      spawnInTmux: vi.fn(async (): Promise<TmuxSpawnResult> => ({
        success: false,
        creationDisposition: 'not_created' as const,
        spawnFailure: { reason: 'other' as const, errno: 'EACCES', nativeErrno: -13 },
        error: 'spawn EACCES',
      })),
    });
    const adapter = createTmuxTerminalHostAdapter({ tmux: utility });
    await expect(adapter.createOrAttachHost({
      sessionName: 'owned-session', workingDirectory: '/workspace', spawnArgv: ['native'], spawnEnv: {}, isolatedEnv: true,
    })).rejects.toMatchObject({
      creationDisposition: 'not_created',
      cause: expect.objectContaining({ code: 'EACCES' }),
    });
  });

  it('routes a persisted custom tmux root through the host handle', () => {
    expect(resolveTmuxCommandEnvironmentForHostHandle({
      kind: 'tmux',
      sessionName: 'happy',
      paneId: 'owned-window',
      socketDir: '/tmp/happier-tmux-root',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'shared',
        locality: 'same_machine',
        liveProbe: 'required',
      },
    })).toEqual({ TMUX_TMPDIR: '/tmp/happier-tmux-root' });
  });

  it('persists the immutable tmux window id returned by the host', async () => {
    const adapter = createTmuxTerminalHostAdapter({ tmux: createUtility() });

    await expect(adapter.createOrAttachHost({
      sessionName: 'session-a',
      workingDirectory: '/workspace/project',
      spawnArgv: ['/managed/node', 'claude_local_launcher.cjs'],
      spawnEnv: {},
      isolatedEnv: true,
    })).resolves.toMatchObject({
      kind: 'tmux',
      sessionName: 'session-a',
      paneId: '@7',
    });
  });

  it('forwards inherited environment removals to the tmux window owner', async () => {
    const utility = createUtility();
    const adapter = createTmuxTerminalHostAdapter({ tmux: utility });

    await adapter.createOrAttachHost({
      sessionName: 'session-a',
      workingDirectory: '/workspace/project',
      spawnArgv: ['/managed/node', 'claude_local_launcher.cjs'],
      spawnEnv: { HAPPIER_ALLOWED: 'allowed' },
      unsetEnvKeys: ['openai_api_key'],
      isolatedEnv: true,
    });

    expect(utility.spawnInTmux).toHaveBeenCalledWith(
      ['/managed/node', 'claude_local_launcher.cjs'],
      {
        sessionName: 'session-a',
        windowName: 'session-a',
        cwd: '/workspace/project',
        unsetEnvKeys: ['openai_api_key'],
        isolatedEnv: true,
        requireNewSession: true,
      },
      { HAPPIER_ALLOWED: 'allowed' },
    );
  });

  it('destroys the exact owned tmux session instead of only its provider window', async () => {
    const utility = createUtility();
    const adapter = createTmuxTerminalHostAdapter({ tmux: utility });

    await adapter.dispose({
      kind: 'tmux',
      sessionName: 'session-a',
      paneId: 'claude',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'exclusive',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    });

    expect(utility.executeTmuxCommand).toHaveBeenCalledWith(['kill-session'], '=session-a');
    expect(utility.killWindow).not.toHaveBeenCalled();
  });

  it('injects prompts into the explicit tmux target and returns typed host metadata', async () => {
    const utility = createUtility();
    const adapter = createTmuxTerminalHostAdapter({ tmux: utility, now: () => 123 });

    await expect(adapter.injectUserPrompt({
      kind: 'tmux',
      sessionName: 'session-a',
      paneId: 'claude',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'exclusive',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    }, {
      text: 'queued prompt',
      multiline: false,
      origin: { kind: 'ui_pending', nonce: 'nonce-1' },
      scheduling: { timeoutMs: 1_000 },
    })).resolves.toEqual({
      status: 'injected',
      injectedAt: 123,
      bytesWritten: Buffer.byteLength('queued prompt'),
      hostKind: 'tmux',
      hostSessionName: 'session-a',
      paneId: 'claude',
    });

    const calls = vi.mocked(utility.executeTmuxCommand).mock.calls;
    const loadCall = calls.find((call) => call[0][0] === 'load-buffer');
    const bufferName = loadCall?.[0][2];
    expect(bufferName).toMatch(/^happier_prompt_[a-f0-9]+$/);
    expect(loadCall).toEqual([
      ['load-buffer', '-b', bufferName, '-'],
      undefined,
      undefined,
      undefined,
      undefined,
      'queued prompt',
      { timeoutMs: expect.any(Number) },
    ]);
    expect(calls).toContainEqual([
      ['paste-buffer', '-p', '-r', '-d', '-b', bufferName, '-t', '=session-a:claude'],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { timeoutMs: expect.any(Number) },
    ]);
    expect(calls).toContainEqual([
      ['send-keys', '-t', '=session-a:claude', 'C-m'],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { timeoutMs: expect.any(Number) },
    ]);
  });

  it('fails before writing when the tmux target is missing', async () => {
    const adapter = createTmuxTerminalHostAdapter({ tmux: createUtility(), now: () => 321 });

    await expect(adapter.injectUserPrompt({
      kind: 'tmux',
      sessionName: '',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'exclusive',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    }, {
      text: 'queued prompt',
      multiline: false,
      origin: { kind: 'ui_pending', nonce: 'nonce-1' },
      scheduling: {},
    })).resolves.toMatchObject({
      status: 'failed',
      reason: 'no_target',
      phase: 'liveness',
      duplicateRisk: 'none',
      observedAt: 321,
      recoverable: true,
    });
  });

  it('captureInputState returns the FULL pane so multi-line steer vetoes above the composer are visible (R-E1)', async () => {
    // A live-shaped Claude pane: the permission prompt sits SEVERAL rows ABOVE the bottom composer.
    // tmux must surface the whole pane, not just the last line, or the multi-line screen parser is blinded.
    const pane = [
      '● Bash(rm -rf build)',
      '  Do you want to proceed?',
      '  1. Yes',
      '  2. No',
      '',
      '│ > │',
    ].join('\n');
    let captures = 0;
    // Use the REAL TmuxUtilities (only the tmux command boundary mocked) so the genuine
    // captureCurrentInput slicing behavior is exercised, not a hand-mocked stub.
    const tmux = new TmuxUtilities();
    tmux.executeTmuxCommand = vi.fn(async (args: readonly string[]): Promise<TmuxCommandResult> => {
      if (args[0] === 'capture-pane') {
        captures += 1;
        return { returncode: 0, stdout: `${pane}\n`, stderr: '', command: [...args] };
      }
      if (args[0] === 'display-message') {
        return { returncode: 0, stdout: '4\t6\n', stderr: '', command: [...args] };
      }
      return { returncode: 0, stdout: '', stderr: '', command: [...args] };
    }) as TmuxUtilities['executeTmuxCommand'];
    const adapter = createTmuxTerminalHostAdapter({ tmux, now: () => 999, wait: async () => {} });

    const state = await adapter.captureInputState!({
      kind: 'tmux',
      sessionName: 'session-a',
      paneId: 'claude',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'exclusive',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    });

    // The line ABOVE the bottom composer must be present (was dropped by the last-line-only bug).
    expect(state.currentInput).toContain('Do you want to proceed?');
    expect(state.currentInput).toContain('> ');
    expect(state.stable).toBe(true);
    expect(state.cursor).toEqual({ x: 4, y: 6 });
    expect(state.observedAt).toBe(999);
    // Two capture passes (parity with zellij), not three (no isUserTyping re-capture; R-E3).
    expect(captures).toBe(2);
    // Styling must be preserved (-e) so the dim-placeholder composer detection has SGR info (ported S-8).
    const captureCalls = (tmux.executeTmuxCommand as ReturnType<typeof vi.fn>).mock.calls
      .filter((call) => (call[0] as readonly string[])[0] === 'capture-pane');
    expect(captureCalls.length).toBe(2);
    for (const call of captureCalls) {
      expect(call[0]).toContain('-e');
    }
  });

  it('honors scheduled deferrals before probing tmux liveness', async () => {
    const utility = createUtility();
    const adapter = createTmuxTerminalHostAdapter({ tmux: utility, now: () => 456 });

    await expect(adapter.injectUserPrompt({
      kind: 'tmux',
      sessionName: 'session-a',
      paneId: 'claude',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'exclusive',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    }, {
      text: 'queued prompt',
      multiline: false,
      origin: { kind: 'ui_pending', nonce: 'nonce-1' },
      scheduling: { deferReason: 'permission', retryAfterMs: 250 },
    })).resolves.toEqual({
      status: 'deferred',
      reason: 'permission',
      recoverable: true,
      observedAt: 456,
      retryAfterMs: 250,
      hostKind: 'tmux',
      hostSessionName: 'session-a',
      paneId: 'claude',
    });

    expect(utility.executeTmuxCommand).not.toHaveBeenCalled();
  });

  it('does not run provider-specific submit verification without an explicit policy', async () => {
    const utility = createUtility();
    const adapter = createTmuxTerminalHostAdapter({ tmux: utility, now: () => 512 });

    await expect(adapter.injectUserPrompt({
      kind: 'tmux',
      sessionName: 'session-a',
      paneId: 'claude',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'exclusive',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    }, {
      text: 'first line\nsecond line',
      multiline: true,
      origin: { kind: 'ui_pending', nonce: 'nonce-multiline-no-policy' },
      scheduling: { timeoutMs: 1_000 },
    })).resolves.toMatchObject({
      status: 'injected',
      hostKind: 'tmux',
      hostSessionName: 'session-a',
      paneId: 'claude',
    });

    expect(utility.captureCurrentInput).not.toHaveBeenCalled();
  });

  it('does not treat an unavailable post-submit screen capture as successful submission', async () => {
    const tmux = new TmuxUtilities();
    let submitted = false;
    tmux.executeTmuxCommand = vi.fn(async (args: readonly string[]): Promise<TmuxCommandResult> => {
      if (args[0] === 'send-keys' && args.includes('C-m')) submitted = true;
      if (args[0] === 'capture-pane') {
        return submitted
          ? { returncode: 1, stdout: '', stderr: 'capture failed', command: [...args] }
          : { returncode: 0, stdout: '> queued prompt', stderr: '', command: [...args] };
      }
      return {
        returncode: 0,
        stdout: args[0] === 'display-message' ? '0\t12345\tclaude\n' : '',
        stderr: '',
        command: [...args],
      };
    }) as TmuxUtilities['executeTmuxCommand'];
    const adapter = createTmuxTerminalHostAdapter({
      tmux,
      now: () => 513,
      wait: async () => {},
      promptSubmitVerification: {
        shouldVerifyAfterSubmit: () => true,
        verifyAfterSubmit: ({ screenText }) => screenText.includes('queued prompt'),
      },
    });

    await expect(adapter.injectUserPrompt({
      kind: 'tmux',
      sessionName: 'session-a',
      paneId: 'claude',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'exclusive',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    }, {
      text: 'queued prompt',
      multiline: false,
      origin: { kind: 'ui_pending', nonce: 'nonce-capture-failed' },
      scheduling: { timeoutMs: 1_000 },
    })).resolves.toMatchObject({
      status: 'failed',
      reason: 'verification_failed',
      phase: 'after_enter_unknown',
      duplicateRisk: 'likely',
      // After Enter the Session awaits the provider's verdict; it never resends or ends the prompt.
      recoverable: true,
    });
    expect(submitted).toBe(true);
  });

  it('ends a prompt whose Enter tmux refused instead of awaiting a provider that never received it', async () => {
    const tmux = new TmuxUtilities();
    tmux.executeTmuxCommand = vi.fn(async (args: readonly string[]): Promise<TmuxCommandResult> => ({
      returncode: args[0] === 'send-keys' && args.includes('C-m') ? 1 : 0,
      stdout: args[0] === 'display-message' ? '0\t12345\tclaude\n' : '',
      stderr: '',
      command: [...args],
    })) as TmuxUtilities['executeTmuxCommand'];
    const adapter = createTmuxTerminalHostAdapter({ tmux, now: () => 514, wait: async () => {} });

    await expect(adapter.injectUserPrompt({
      kind: 'tmux',
      sessionName: 'session-a',
      paneId: 'claude',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'exclusive',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    }, {
      text: 'queued prompt',
      multiline: false,
      origin: { kind: 'ui_pending', nonce: 'nonce-enter-refused' },
      scheduling: { timeoutMs: 1_000 },
    })).resolves.toMatchObject({
      status: 'failed',
      reason: 'submit_failed',
      phase: 'after_enter_unknown',
      duplicateRisk: 'possible',
      recoverable: false,
    });
  });

  it('reports unstable input state when tmux screen capture is unavailable', async () => {
    const utility = createUtility({
      captureCurrentInput: vi.fn(async () => {
        throw new Error('capture unavailable');
      }),
    });
    const adapter = createTmuxTerminalHostAdapter({ tmux: utility, now: () => 514, wait: async () => {} });

    await expect(adapter.captureInputState!({
      kind: 'tmux',
      sessionName: 'session-a',
      paneId: 'claude',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'exclusive',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    })).resolves.toMatchObject({
      stable: false,
      currentInput: '',
      observedAt: 514,
    });
  });

  it('defers instead of failing when tmux liveness is inconclusive', async () => {
    const utility = createUtility({
      executeTmuxCommand: vi.fn(async (args: readonly string[]): Promise<TmuxCommandResult> => ({
        returncode: args[0] === 'display-message' ? 1 : 0,
        stdout: '',
        stderr: args[0] === 'display-message' ? 'display-message timed out' : '',
        command: [...args],
      })),
    });
    const adapter = createTmuxTerminalHostAdapter({ tmux: utility, now: () => 789 });

    await expect(adapter.injectUserPrompt({
      kind: 'tmux',
      sessionName: 'session-a',
      paneId: 'claude',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'exclusive',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    }, {
      text: 'queued prompt',
      multiline: false,
      origin: { kind: 'ui_pending', nonce: 'nonce-1' },
      scheduling: {},
    })).resolves.toEqual({
      status: 'deferred',
      reason: 'liveness_uncertain',
      recoverable: true,
      observedAt: 789,
      hostKind: 'tmux',
      hostSessionName: 'session-a',
      paneId: 'claude',
    });
  });

  it('createControlPort targets the handle pane and types literal text WITHOUT submitting', async () => {
    const utility = createUtility();
    const adapter = createTmuxTerminalHostAdapter({ tmux: utility, now: () => 555 });

    const port = adapter.createControlPort?.({
      kind: 'tmux',
      sessionName: 'session-a',
      paneId: 'claude',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'exclusive',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    });

    expect(port?.hostKind).toBe('tmux');
    await expect(port?.sendLiteralText('/model')).resolves.toEqual({ status: 'sent', at: expect.any(Number) });

    const calls = vi.mocked(utility.executeTmuxCommand).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toEqual(['send-keys', '-t', '=session-a:claude', '-l', '--', '/model']);
    // Literal typing must never submit: no Enter / C-m key may be sent by sendLiteralText.
    expect(calls.some(([args]) => args.includes('C-m') || args.includes('Enter'))).toBe(false);
  });
});
