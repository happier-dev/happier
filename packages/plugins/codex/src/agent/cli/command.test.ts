import { describe, expect, it } from 'vitest';

import {
  codexCliSessionCommandConfig,
  resolveCodexCliSessionExtraOptions,
} from './command';

describe('Codex CLI command policy', () => {
  it('declares Codex-owned session command parsing options', () => {
    expect(codexCliSessionCommandConfig).toEqual({
      sessionRuntimeId: 'codex',
      accountSettingsAgentId: 'codex',
      directoryFlags: ['-C', '--cd'],
      forwardModelFlag: true,
      versionFlags: ['-V', '--version'],
    });
  });

  it('normalizes terminal and remote starting modes to host session modes', () => {
    expect(
      resolveCodexCliSessionExtraOptions({
        startingMode: 'terminal',
        directory: '/tmp/codex',
      }),
    ).toEqual({
      ok: true,
      options: {
        startingMode: 'local',
        directory: '/tmp/codex',
      },
    });

    expect(
      resolveCodexCliSessionExtraOptions({
        startingMode: 'remote',
      }),
    ).toEqual({
      ok: true,
      options: {
        startingMode: 'remote',
      },
    });
  });

  it('rejects ambiguous starting modes without exiting the host process', () => {
    expect(
      resolveCodexCliSessionExtraOptions({
        startingMode: 'nope',
      }),
    ).toEqual({
      ok: false,
      errorMessage: 'Invalid --happy-starting-mode: nope. Use "terminal" or "remote".',
    });
  });
});
