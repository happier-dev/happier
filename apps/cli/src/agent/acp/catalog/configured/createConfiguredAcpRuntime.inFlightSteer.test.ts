import { describe, expect, it } from 'vitest';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createMessageBufferFixture, createSessionProviderInputConsumerFixture } from '@/testkit/backends/catalogAcpRuntime';
import { createApprovedPermissionHandler } from '@/testkit/backends/permissionHandler';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { withTempDir } from '@/testkit/fs/tempDir';

import { createConfiguredAcpRuntime } from './createConfiguredAcpRuntime';
import { resolveConfiguredAcpBackendFromAccountSettings } from './resolveConfiguredAcpBackendFromAccountSettings';

/** Keeps the first prompt open until a second one arrives, answers the first, then finishes with the second. */
function writeSteerableAgent(dir: string): string {
  return writeAcpTestAgentScript({
    dir,
    fileName: 'configured-acp-in-flight-steer.mjs',
    source: `
      import readline from 'node:readline';
      const rl = readline.createInterface({ input: process.stdin });
      const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
      let primary = null;
      rl.on('line', (line) => {
        const request = JSON.parse(line);
        if (request.method === 'initialize') {
          send({ id: request.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: {} } });
        } else if (request.method === 'session/new') {
          send({ id: request.id, result: { sessionId: 'configured-session-1' } });
        } else if (request.method === 'session/prompt' && primary === null) {
          primary = request.id;
        } else if (request.method === 'session/prompt') {
          send({ id: primary, result: { stopReason: 'end_turn' } });
          send({ id: request.id, result: { stopReason: 'end_turn' } });
        } else if (request.id !== undefined) {
          send({ id: request.id, result: {} });
        }
      });
    `,
  });
}

async function withRuntime(
  capabilities: Readonly<Record<string, unknown>>,
  run: (runtime: ReturnType<typeof createConfiguredAcpRuntime>) => Promise<void>,
): Promise<void> {
  await withTempDir('happier-configured-acp-steer-', async (dir) => {
    const backend = resolveConfiguredAcpBackendFromAccountSettings({
      acpCatalogSettingsV1: {
        v: 2,
        backends: [{
          id: 'review-bot',
          name: 'review-bot',
          title: 'Review Bot',
          command: process.execPath,
          args: [writeSteerableAgent(dir)],
          capabilities,
          createdAt: 1,
          updatedAt: 1,
        }],
      },
    }, 'review-bot');
    if (!backend) throw new Error('configured backend did not resolve');
    const runtime = createConfiguredAcpRuntime({
      backend,
      loggerLabel: 'ConfiguredAcpTest',
      directory: dir,
      session: createMutableApiSessionClientFixture<Record<string, unknown>>({ metadata: {} }),
      messageBuffer: createMessageBufferFixture(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      launchEnv: {},
      onThinkingChange: () => {},
      providerInputConsumer: createSessionProviderInputConsumerFixture(),
    });
    try {
      await run(runtime);
    } finally {
      await runtime.reset();
    }
  });
}

describe('createConfiguredAcpRuntime in-flight steering', () => {
  it('delivers a message into the running turn of a backend that declares steering', async () => {
    await withRuntime({ supportsInFlightSteer: true }, async (runtime) => {
      runtime.beginTurn();
      await runtime.startOrLoad({});
      const primary = runtime.sendPrompt('hello');
      // Teardown aborts the held prompt if the steering assertion fails.
      void primary.catch(() => {});
      await expect.poll(() => runtime.supportsInFlightSteer()).toBe(true);

      const accepted: string[] = [];
      await runtime.steerPrompt('change course', { onProviderPromptAccepted: () => { accepted.push('steer'); } });

      await primary;
      await expect.poll(() => accepted).toEqual(['steer']);
    });
  }, 20_000);

  it('keeps steering off for a backend saved without the declaration', async () => {
    await withRuntime({ supportsLoadSession: true }, async (runtime) => {
      await runtime.startOrLoad({});
      expect(runtime.supportsInFlightSteer()).toBe(false);
    });
  }, 20_000);
});
