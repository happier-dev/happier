import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createDaemonPluginChangeService } from '@/plugins/daemon/changeService';
import { createDaemonPathPluginChangePreparer } from '@/plugins/daemon/pathChangePreparer';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { startGitSmartHttpFixture } from '@/testkit/scm/gitSmartHttpFixture';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// Only the private listener, Home HTTP and plugin activation are substituted. Requester custody,
// Session Action dispatch, the approval preview, the plugin change owner and Git are real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43131, stop: async () => {} };
} }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); boundary.control = null; });
afterAll(() => pluginReloadController.shutdown());

it.each(['owner', 'member'] as const)('reads a Git plugin an Agent proposes with the Machine owner’s sign-in only in the owner’s own Session (%s)', async account => {
  const forge = await startGitSmartHttpFixture({ authorization: 'Basic fixture-owner' });
  onTestFinished(() => forge.close());
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  await mkdir(join(forge.sourceRepositoryPath, '.codex-plugin'));
  await writeFile(join(forge.sourceRepositoryPath, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'vendor-kit', version: '1.0.0' }));
  git(forge.sourceRepositoryPath, 'add', '.');
  git(forge.sourceRepositoryPath, 'commit', '-qm', 'plugin');
  git(forge.sourceRepositoryPath, 'push', '-q', forge.bareRepositoryPath, 'HEAD:main');
  // The Machine owner's own Git settings: they reach the forge, and sign in as the owner.
  const origin = 'https://forge.example.invalid/';
  const loopback = new URL('/', forge.url).href;
  const ownerConfig = join(forge.rootDirectory, 'owner.gitconfig');
  await writeFile(ownerConfig, `[url "${loopback}"]\n\tinsteadOf = ${origin}\n`
    + `[http "${loopback}"]\n\textraHeader = Authorization: Basic fixture-owner\n`);

  const changes = createDaemonPluginChangeService({ prepare: createDaemonPathPluginChangePreparer({
    happyHomeDir: join(forge.rootDirectory, 'plugins-home'),
    runtimeLifecycle: { prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }) },
  }) });
  const evaluated: string[] = [];
  const home = 'srv_plugin_install_proposal';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    homeServerIdentityId: home,
    ...(account === 'owner' ? { ordinaryAccountSession: true, externalActionAccountId: 'requester' } : {
      credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`, encryption: null },
    }),
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    pluginChangeService: { ...changes, requestPluginChange: async (...args) => {
      const change = await changes.requestPluginChange(...args);
      evaluated.push(change.kind);
      return change;
    } },
  });
  expect(h.tracked.requesterWorkAttributionV1?.accountId).toBe(account === 'owner' ? undefined : 'requester');
  vi.stubEnv('GIT_CONFIG_GLOBAL', ownerConfig);

  const response = await h.dispatch({ kind: 'action.execute', surface: 'agent', actionId: 'plugins.install',
    requestId: h.operationBase().requestId, input: { machineId: 'machine', source: { kind: 'git', locator: `${origin}repository.git` } },
    witness: { turnId: 'install-turn', inputId: 'install-input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
      agentStartCaller: { kind: 'session', sessionId: h.sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default' },
  });
  const signedIn = [...new Set(forge.requests.map(request => request.hadAuthorizationHeader))];
  expect(signedIn, JSON.stringify(response)).toEqual(account === 'owner' ? [true] : []);
  expect(evaluated).toEqual(account === 'owner' ? ['reviewRequired'] : []);
  if (account === 'member') expect(response).toMatchObject({ ok: true, result: { kind: 'action.execution', outcome: {
    ok: false, errorCode: 'unsupported_operation' } } });
}, 120_000);
