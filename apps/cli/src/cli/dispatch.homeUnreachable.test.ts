import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

describe('typed Agent start when the plugin census fails', () => {
  it.each([
    { reason: 'recovers from a broken connection', agent: 'claude', failure: 'network', interactive: true, name: 'Claude', native: 'claude', continues: true },
    { reason: 'recovers from a transport timeout', agent: 'claude', failure: 'timeout', interactive: true, name: 'Claude', native: 'claude', continues: true },
    { reason: 'recovers from an unavailable Home', agent: 'claude', failure: 503, interactive: true, name: 'Claude', native: 'claude', continues: true },
    { reason: 'preserves a Home refusal', agent: 'claude', failure: 403, interactive: true, name: null },
    { reason: 'names the Agent without terminal hints in a script', agent: 'claude', failure: 503, interactive: false, name: 'Claude' },
    { reason: 'recognizes a reserved provider placeholder', agent: 'codex', failure: 'network', interactive: true, name: 'Codex', native: 'codex' },
    { reason: 'prints a native command independently of idless resume', agent: 'opencode', failure: 'network', interactive: true, name: 'OpenCode', native: 'opencode' },
    { reason: 'resolves a command whose spelling differs from its backend id', agent: 'ohmypi', failure: 'network', interactive: true, name: 'Oh My Pi', native: 'omp' },
    { reason: 'omits a native command for a configurable launcher', agent: 'custom-acp', failure: 'network', interactive: true, name: 'Custom ACP Agent' },
  ])('$reason', async ({
    agent, failure, interactive, name, native, continues,
  }) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-agent-recovery-copy-'));
    const app = fastify();
    app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'], async (request, reply) => {
      if (typeof failure !== 'number') {
        reply.hijack();
        if (failure === 'network') request.raw.socket.destroy();
        return;
      }
      return reply.code(failure).send({ error: failure === 403 ? 'forbidden' : 'service_unavailable' });
    });
    const originalExitCode = process.exitCode;
    const streams = [process.stdin, process.stdout];
    const originalTty = streams.map(stream => Object.getOwnPropertyDescriptor(stream, 'isTTY'));
    try {
      const origin = await app.listen({ host: '127.0.0.1', port: 0 });
      vi.stubEnv('HAPPIER_HOME_DIR', happyHomeDir);
      vi.stubEnv('HAPPIER_SERVER_URL', origin);
      vi.stubEnv('HAPPIER_WEBAPP_URL', origin);
      vi.stubEnv('HAPPIER_TOKEN', undefined);
      vi.stubEnv('HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS', '1000');
      vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', undefined);
      vi.resetModules();
      const { writeCredentialsTokenOnly } = await import('@/persistence');
      await writeCredentialsTokenOnly({ token: 'stored-session-bearer' });
      const { dispatchCli } = await import('./dispatch');
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
      for (const stream of streams) Object.defineProperty(stream, 'isTTY', { configurable: true, value: interactive });

      await dispatchCli({ args: [agent], rawArgv: [agent], terminalRuntime: null });

      expect(process.exitCode).toBe(1);
      const message = stderr.mock.calls.flat().join('\n');
      expect(message).toContain(name
        ? `Couldn't reach your Home, so Happier can't start ${name} yet.`
        : "Couldn't check your plugins with your Home.");
      expect(message.match(/To work now, run: ([^\s]+)/)?.[1]).toBe(native);
      const continuation = 'When your Home is back, continue it in Happier from the same folder:';
      if (continues) {
        expect(message).toContain(`${continuation} happier claude --continue`);
      } else {
        expect(message).not.toContain(continuation);
      }
    } finally {
      process.exitCode = originalExitCode;
      streams.forEach((stream, index) => {
        const original = originalTty[index];
        if (original) Object.defineProperty(stream, 'isTTY', original);
        else Reflect.deleteProperty(stream, 'isTTY');
      });
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      vi.resetModules();
      await app.close();
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });
});
