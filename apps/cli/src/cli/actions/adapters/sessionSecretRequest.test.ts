import { once } from 'node:events';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ApprovalRequest } from '@happier-dev/protocol';

import { configuration, reloadConfiguration } from '@/configuration';
import { DAEMON_CONTROL_TOKEN_HEADER } from '@/daemon/controlTokenHeader';
import { PRIVATE_ACTION_INPUT_CONTINUE_PATH } from '@/daemon/externalActions/signedRootActionPaths';
import { ensureLocalMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { saveHttpHomeIdentityId, writeStoredCredentialsForServerId } from '@/persistence';
import { addServerProfile } from '@/server/serverProfiles';
import { runWithServerProfileSelection } from '@/server/serverSelection';
import { promptInput, promptSecretInput } from '@/terminal/prompts/promptInput';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { withTempDir } from '@/testkit/fs/tempDir';
import { reserveEphemeralPort } from '@/testkit/http/portUtils';
import { spawnTestProcess } from '@/testkit/process/spawn';
import { setStdioTtyForTest } from '@/testkit/process/stdio';

import { tryAnswerLocalSessionSecretRequest } from './sessionSecretRequest';

vi.mock('@/terminal/prompts/promptInput', () => ({ promptInput: vi.fn(), promptSecretInput: vi.fn() }));

const answer = { ok: true, result: { kind: 'secret_delivered' } };
const owner = { accountId: 'owner', machineId: 'target-machine' };
const foreignOwner = { accountId: 'other-account', machineId: 'other-machine' };

// Own the real publication lock in the process that answers authenticated control.
async function startControlDaemon(profileId: string, scope: string | undefined, custody: { accountId?: string; machineId: string }, port = 0) {
  const child = spawnTestProcess(process.execPath, [
    '--import', fileURLToPath(new URL('../../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url)),
    '--conditions=happier-source', '--input-type=module', '-e', `
      import { createServer } from 'node:http';
      const { acquireDaemonLock, clearDaemonStateForLockOwner, releaseDaemonLock, writeDaemonStateForLockOwner } =
        await import(${JSON.stringify(new URL('../../../persistence.ts', import.meta.url).href)});
      const lock = await acquireDaemonLock();
      if (!lock) throw new Error('Fixture could not acquire the daemon publication lock');
      const controlToken = 'fixture-control-' + process.pid;
      const endpoint = createServer(async (request, response) => {
        const continuation = request.url === ${JSON.stringify(PRIVATE_ACTION_INPUT_CONTINUE_PATH)};
        if (continuation) process.send('continuation');
        if (request.headers[${JSON.stringify(DAEMON_CONTROL_TOKEN_HEADER)}] !== controlToken) return response.writeHead(401).end();
        let body = '';
        for await (const chunk of request) body += chunk;
        if (request.url === '/ping') return response.end(JSON.stringify({ status: 'ok' }));
        if (!continuation || JSON.parse(body).choices?.[0]?.choice?.value !== 'synthetic-value') return response.writeHead(400).end();
        response.end(JSON.stringify(${JSON.stringify(answer)}));
      }).listen(${port}, '127.0.0.1', () => {
        const state = { ...${JSON.stringify(custody)}, pid: process.pid, httpPort: endpoint.address().port,
          startedAt: Date.now(), startedWithCliVersion: '0.3.0', controlToken };
        if (!writeDaemonStateForLockOwner(lock, state)) throw new Error('Fixture publication failed');
        process.once('message', async () => {
          clearDaemonStateForLockOwner(lock, state);
          await releaseDaemonLock(lock);
          process.exit(0);
        });
        process.send(state.httpPort);
      });
    `,
  ], { env: { ...process.env, HAPPIER_ACTIVE_SERVER_ID: profileId, HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: scope,
    TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../../tsconfig.runtime.json', import.meta.url)) },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const exited = once(child, 'exit');
  const stop = async () => { if (child.connected) child.send('stop'); await exited; };
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  });
  let continuations = 0;
  child.on('message', (message) => { if (message === 'continuation') continuations++; });
  const boundPort = await Promise.race([
    once(child, 'message').then(([message]) => message),
    exited.then(([code]) => { throw new Error(`Fixture daemon exited before publishing (${code})`); }),
  ]);
  if (typeof boundPort !== 'number' || !child.pid) throw new Error('Missing fixture control target');
  return { pid: child.pid, port: boundPort, continuations: () => continuations, stop };
}

it.each([
  'explicit profile', 'stopped', 'new Account', 'new Machine', 'unattributed',
  'same owner restart', 'foreign publication', 'foreign approval',
] as const)('handles the $0 local daemon while answering an approval', async (scenario) => {
  const replacing = scenario === 'same owner restart' || scenario === 'new Account'
    || scenario === 'new Machine' || scenario === 'unattributed';
  const scope = replacing || scenario === 'stopped' ? 'fixture-daemon-lifecycle' : undefined;
  await withTempDir('happier-secret-entry-', async (home) => {
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    vi.stubEnv('HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID', scope);
    for (const key of ['HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL',
      'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_WEBAPP_URL']) vi.stubEnv(key, undefined);
    reloadConfiguration();
    try {
      onTestFinished(setStdioTtyForTest({ stdin: true, stdout: true }));
      const currentness = vi.spyOn(axios, 'get').mockResolvedValue({
        status: 200, data: createAccountEncryptionCurrentnessFixture(),
      });
      onTestFinished(() => { currentness.mockRestore(); });
      const active = await addServerProfile({ name: 'active', serverUrl: 'https://home.example.test/active',
        webappUrl: 'https://home.example.test/active', use: true });
      const caller = scope ? active : await addServerProfile({ name: 'selected', serverUrl: 'https://home.example.test/selected',
        webappUrl: 'https://home.example.test/selected', use: false });
      reloadConfiguration();
      expect(configuration.activeServerId).toBe(active.id);
      if (scope) expect(dirname(configuration.daemonStateFile)).not.toBe(configuration.activeServerDir);
      const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: owner.accountId })).toString('base64url')}.fixture`, encryption: null };
      await writeStoredCredentialsForServerId(caller.id, credentials);
      await saveHttpHomeIdentityId({ serverId: caller.id, serverUrl: caller.serverUrl, homeServerIdentityId: 'srv_verified_home' });
      await runWithServerProfileSelection(caller.id,
        () => ensureLocalMachineId({ accountId: owner.accountId, initialMachineId: owner.machineId }));
      const approvalHome = { serverId: caller.id,
        serverIdentityId: scenario === 'foreign approval' ? 'srv_foreign_home' : 'srv_verified_home' };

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
        ...approvalHome, defaultSessionMachineId: 'target-machine',
        actionRequestId: 'secret-request', actionCaller: { kind: 'session', sessionId: 'live-session', starterDepth: 0, turnDepth: 0 },
      });
      expect(opened).toMatchObject({ ok: true, result: { artifactId: 'secret-approval' } });

      const foreign = scenario === 'foreign publication';
      const daemon = await startControlDaemon(foreign ? active.id : caller.id, scope,
        foreign ? foreignOwner : owner);
      let replacement: Awaited<ReturnType<typeof startControlDaemon>> | undefined;
      vi.mocked(promptInput).mockResolvedValue('t');
      vi.mocked(promptSecretInput).mockImplementation(async () => {
        if (scenario === 'stopped') await daemon.stop();
        if (replacing) {
          const port = await reserveEphemeralPort();
          await daemon.stop();
          replacement = await startControlDaemon(caller.id, scope, {
            accountId: scenario === 'new Account' ? 'other-account' : scenario === 'unattributed' ? undefined : owner.accountId,
            machineId: scenario === 'new Machine' ? 'other-machine' : owner.machineId }, port);
          expect(replacement.pid).not.toBe(daemon.pid);
          expect(replacement.port).not.toBe(daemon.port);
        }
        return 'synthetic-value';
      });
      const invocation = scope ? { currentLifecycle: true as const } : {};
      const result = await tryAnswerLocalSessionSecretRequest({
        ...invocation,
        artifactId: 'secret-approval',
        credentials,
        server: { serverId: caller.id, serverApiUrl: caller.serverUrl, serverIdentityId: 'srv_verified_home' },
        readAction: (id, input) => executor.execute(id, input, {
          surface: 'cli', authority: 'present_user', runtimeAccountId: owner.accountId,
          ...approvalHome, actionCaller: { kind: 'host' },
        }),
      });
      await (replacement ?? daemon).stop();
      const shouldPrompt = scenario !== 'foreign publication' && scenario !== 'foreign approval';
      const initialDelivery = scenario === 'explicit profile';
      const replacementDelivery = scenario === 'same owner restart';
      expect.soft(result).toEqual(initialDelivery || replacementDelivery ? answer : null);
      expect.soft(promptInput).toHaveBeenCalledTimes(shouldPrompt ? 1 : 0);
      expect.soft(promptSecretInput).toHaveBeenCalledTimes(shouldPrompt ? 1 : 0);
      expect.soft(daemon.continuations()).toBe(initialDelivery ? 1 : 0);
      expect(replacement?.continuations() ?? 0).toBe(replacementDelivery ? 1 : 0);
    } finally {
      vi.mocked(promptSecretInput).mockReset();
      vi.mocked(promptInput).mockReset();
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  });
});
