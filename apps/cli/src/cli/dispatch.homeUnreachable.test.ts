import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

describe('typed Agent start when the plugin census fails', () => {
  it.each([
    { agent: 'claude', failure: 'network', interactive: true, showsRecovery: true },
    { agent: 'claude', failure: 'timeout', interactive: true, showsRecovery: true },
    { agent: 'claude', failure: 503, interactive: true, showsRecovery: true },
    { agent: 'claude', failure: 403, interactive: true, showsRecovery: false },
    { agent: 'claude', failure: 503, interactive: false, showsRecovery: false },
    { agent: 'opencode', failure: 'network', interactive: true, showsRecovery: false },
  ])('reports $agent census failure $failure in a terminal ($interactive)', async ({
    agent, failure, interactive, showsRecovery,
  }) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-agent-recovery-copy-'));
    const app = fastify();
    app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'], async (request, reply) => {
      if (failure === 'network' || failure === 'timeout') {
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
      expect(message).toContain(showsRecovery
        ? "Couldn't reach your Home, so Happier can't start Claude yet." : "Couldn't check your plugins with your Home.");
      expect(message.includes('To work now, run:')).toBe(showsRecovery);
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
