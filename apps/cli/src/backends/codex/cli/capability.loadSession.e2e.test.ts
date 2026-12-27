import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

import { cliCapability as codexCliCapability } from './capability';
import { resolveCodexAcpSpawn } from '@/backends/codex/acp/resolveCommand';
import type { DetectCliEntry, DetectCliSnapshot } from '@/capabilities/snapshots/cliSnapshot';

type DetectArgs = Parameters<NonNullable<typeof codexCliCapability.detect>>[0];

function resolveBinaryOnPath(name: string): string | null {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, [name], { encoding: 'utf8' }).trim();
    const firstLine = out.split(/\r?\n/)[0]?.trim();
    return firstLine && firstLine.length > 0 ? firstLine : null;
  } catch {
    return null;
  }
}

function resolveCodexAcpIfAvailable(): string | null {
  try {
    const spawn = resolveCodexAcpSpawn();
    if (spawn.command.includes('/') || spawn.command.includes('\\')) {
      return existsSync(spawn.command) ? spawn.command : null;
    }
    return resolveBinaryOnPath(spawn.command);
  } catch {
    return null;
  }
}

function resolveProbeGate(): { enabled: boolean; reason: string } {
  const providersGate = process.env.HAPPIER_E2E_PROVIDERS ?? process.env.HAPPY_E2E_PROVIDERS;
  const codexGate = process.env.HAPPIER_E2E_PROVIDER_CODEX ?? process.env.HAPPY_E2E_PROVIDER_CODEX;
  if (providersGate !== '1' || codexGate !== '1') {
    return {
      enabled: false,
      reason: 'requires HAPPIER_E2E_PROVIDERS=1 and HAPPIER_E2E_PROVIDER_CODEX=1',
    };
  }

  const resolvedCodexPath = resolveBinaryOnPath('codex');
  if (!resolvedCodexPath) {
    return { enabled: false, reason: 'requires codex binary on PATH' };
  }

  const resolvedAcpPath = resolveCodexAcpIfAvailable();
  if (!resolvedAcpPath) {
    return { enabled: false, reason: 'requires codex-acp binary' };
  }

  return { enabled: true, reason: 'probe requirements satisfied' };
}

function makeUnavailableCliEntry(): DetectCliEntry {
  return { available: false, resolvedPath: undefined };
}

describe('cli.codex capability (ACP)', () => {
  const gate = resolveProbeGate();
  if (gate.enabled) {
    it(`detects session/load support when codex ACP is available [${gate.reason}]`, async () => {
      const originalAcpBin = process.env.HAPPIER_CODEX_ACP_BIN;

      // This is a real binary probe. Keep it opt-in (mirrors provider harness gating).
      try {
        const envAcpBinRaw = process.env.HAPPIER_E2E_PROVIDER_CODEX_ACP_BIN ?? process.env.HAPPY_E2E_PROVIDER_CODEX_ACP_BIN;
        const envAcpBin = typeof envAcpBinRaw === 'string'
          ? envAcpBinRaw.trim()
          : '';
        if (envAcpBin) {
          process.env.HAPPIER_CODEX_ACP_BIN = envAcpBin;
        }

        const resolvedCodexPath = resolveBinaryOnPath('codex');
        expect(resolvedCodexPath).toBeTruthy();

        const resolvedAcpPath = resolveCodexAcpIfAvailable();
        expect(resolvedAcpPath).toBeTruthy();

        const request: DetectArgs['request'] = { id: 'cli.codex', params: { includeAcpCapabilities: true } };
        const context: DetectArgs['context'] = {
          cliSnapshot: {
            path: process.env.PATH ?? null,
            clis: {
              claude: makeUnavailableCliEntry(),
              codex: { available: true, resolvedPath: resolvedCodexPath as string },
              opencode: makeUnavailableCliEntry(),
              gemini: makeUnavailableCliEntry(),
              grok: makeUnavailableCliEntry(),
              auggie: makeUnavailableCliEntry(),
              qwen: makeUnavailableCliEntry(),
              kimi: makeUnavailableCliEntry(),
              kilo: makeUnavailableCliEntry(),
              kiro: makeUnavailableCliEntry(),
              devin: makeUnavailableCliEntry(),
              customAcp: makeUnavailableCliEntry(),
              pi: makeUnavailableCliEntry(),
              copilot: makeUnavailableCliEntry(),
              cursor: makeUnavailableCliEntry(),
              agy: makeUnavailableCliEntry(),
              fx: makeUnavailableCliEntry(),
              droid: makeUnavailableCliEntry(),
              codebuddy: makeUnavailableCliEntry(),
              goose: makeUnavailableCliEntry(),
            },
            tmux: { available: false },
            windowsTerminal: { available: false },
          } satisfies DetectCliSnapshot,
        };

        const rawResult = await codexCliCapability.detect({ request, context });
        const res = rawResult as {
          available: boolean;
          resolvedPath: string | null;
          acp?: { ok: boolean; loadSession?: boolean };
        };
        expect(res.available).toBe(true);
        expect(res.resolvedPath).toBe(resolvedCodexPath);
        expect(res.acp).toMatchObject({ ok: true, loadSession: true });
      } finally {
        if (originalAcpBin === undefined) {
          // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
          delete process.env.HAPPIER_CODEX_ACP_BIN;
        } else {
          process.env.HAPPIER_CODEX_ACP_BIN = originalAcpBin;
        }
      }
    }, 60_000);
  } else {
    it.skip(`detects session/load support when codex ACP is available [${gate.reason}]`, () => {});
  }
});
