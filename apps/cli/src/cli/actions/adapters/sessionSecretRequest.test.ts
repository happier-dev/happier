import { once } from 'node:events';
import { createServer } from 'node:http';
import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { APPROVAL_REQUEST_GET_ACTION_ID_V1, SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ApprovalRequest } from '@happier-dev/protocol';

import { reloadConfiguration } from '@/configuration';
import { ensureLocalMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { clearDaemonStateForTestTeardown, writeDaemonState } from '@/persistence';
import { promptInput, promptSecretInput } from '@/terminal/prompts/promptInput';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { withTempDir } from '@/testkit/fs/tempDir';

import { tryAnswerLocalSessionSecretRequest } from './sessionSecretRequest';

vi.mock('@/terminal/prompts/promptInput', () => ({ promptInput: vi.fn(), promptSecretInput: vi.fn() }));

it.each(['running', 'stopped'] as const)('handles the local daemon being %s when secret entry ends', async (daemon) => {
  await withTempDir('happier-secret-entry-', async (home) => {
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    reloadConfiguration();
    try {
      for (const stream of [process.stdin, process.stdout]) {
        const previous = Object.getOwnPropertyDescriptor(stream, 'isTTY');
        Object.defineProperty(stream, 'isTTY', { configurable: true, value: true });
        onTestFinished(() => {
          if (previous) Object.defineProperty(stream, 'isTTY', previous);
          else Reflect.deleteProperty(stream, 'isTTY');
        });
      }
      const currentness = vi.spyOn(axios, 'get').mockResolvedValue({
        status: 200, data: createAccountEncryptionCurrentnessFixture(),
      });
      onTestFinished(() => { currentness.mockRestore(); });
      await ensureLocalMachineId({ accountId: 'owner', initialMachineId: 'target-machine' });

      let approval: ApprovalRequest | null = null;
      const executor = createActionExecutor({
        approvalsCreate: async ({ request }) => { approval = request; return { artifactId: 'secret-approval' }; },
        approvalsGet: async () => approval,
        approvalsUpdate: async () => { throw new Error('Pending request was mutated'); },
        resolveSessionSecretRequestTarget: () => ({ machineId: 'target-machine', instanceKey: 'live-instance',
          onUnavailable: async () => true,
          deliver: async () => { throw new Error('Unexpected in-process private delivery'); } }),
      });
      const opened = await executor.execute(SECRET_REQUEST_ACTION_ID_V1, {
        purpose: 'Read an authorized test value',
        delivery: { kind: 'session_commands', variable: 'API_TOKEN' },
      }, {
        surface: 'agent', authority: 'account_automation', runtimeAccountId: 'owner',
        serverId: 'home', serverIdentityId: 'srv_verified_home', defaultSessionMachineId: 'target-machine',
        actionRequestId: 'secret-request', actionCaller: { kind: 'session', sessionId: 'live-session', starterDepth: 0, turnDepth: 0 },
      });
      expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true, result: { artifactId: 'secret-approval' } });

      let delivered = 0;
      const answer = { ok: true, result: { kind: 'secret_delivered' } };
      const endpoint = createServer((request, response) => {
        delivered += 1;
        request.resume();
        request.once('end', () => response.end(JSON.stringify(answer)));
      });
      endpoint.listen(0, '127.0.0.1');
      try {
        await once(endpoint, 'listening');
        const address = endpoint.address();
        if (!address || typeof address === 'string') throw new Error('Missing fixture address');
        writeDaemonState({ pid: process.pid, httpPort: address.port, controlToken: 'fixture-control-token',
          startedAt: Date.now(), startedWithCliVersion: '0.3.0' });
        vi.mocked(promptInput).mockResolvedValue('t');
        vi.mocked(promptSecretInput).mockImplementation(async () => {
          if (daemon === 'stopped') await clearDaemonStateForTestTeardown();
          return 'synthetic-value';
        });

        const result = await tryAnswerLocalSessionSecretRequest({
          artifactId: 'secret-approval',
          credentials: { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.fixture`, encryption: null },
          serverBaseUrl: 'https://home.example.test',
          readAction: async (id, input) => {
            expect(id).toBe(APPROVAL_REQUEST_GET_ACTION_ID_V1);
            return await executor.execute(id, input, {
              surface: 'cli', authority: 'present_user', runtimeAccountId: 'owner',
              serverId: 'home', serverIdentityId: 'srv_verified_home', actionCaller: { kind: 'host' },
            });
          },
        });
        expect(promptSecretInput).toHaveBeenCalledOnce();
        expect.soft(result).toEqual(daemon === 'running' ? answer : null);
        expect(delivered).toBe(daemon === 'running' ? 1 : 0);
      } finally {
        const closed = once(endpoint, 'close');
        endpoint.close();
        endpoint.closeAllConnections();
        await closed;
        vi.mocked(promptSecretInput).mockReset();
        vi.mocked(promptInput).mockReset();
      }
    } finally {
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  });
});
