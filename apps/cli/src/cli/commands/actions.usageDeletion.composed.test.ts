import { AccountSettingsSchema, FeaturesResponseSchema } from '@happier-dev/protocol';
import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { SESSION_MCP_CONTEXT_FILE_ENV } from '@/mcp/runtime/sessionMcpLocalContext';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter, installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';
import { handleActionsCommand } from './actions';

const machine = vi.hoisted(() => ({ answer: undefined as unknown, methods: [] as string[] }));
vi.mock('@/session/transport/rpc/machineRpc', async importOriginal => {
  const call = async ({ method }: { method: string }) => { machine.methods.push(method); return machine.answer; };
  return { ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(), callMachineRpc: call, callExactMachineRpc: call };
});

const actionId = 'usage.sources.history.delete';
let priorExitCode: typeof process.exitCode;
beforeEach(() => { priorExitCode = process.exitCode; vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, ''); installAxiosRequestMethodAdapter(); });
afterEach(() => {
  resetActiveAccountSettingsSnapshotForTests();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  process.exitCode = priorExitCode;
});

// Home HTTP and the Machine's answer are the substituted boundaries. The command,
// approval, its stored record and the printed result are real.
it.each([
  { outcome: 'deleted', answer: { success: true, deletedEventCount: 3 },
    printed: { ok: true, data: { success: true, deletedEventCount: 3 } } },
  { outcome: 'refused', answer: { ok: false, errorCode: 'usage_source_unavailable', error: 'usage_source_unavailable' },
    printed: { ok: false, error: { code: 'usage_source_unavailable' } } },
])('prints what an approved usage deletion did when it was $outcome', async ({ answer, printed }) => {
  Object.assign(machine, { answer, methods: [] });
  await withConfiguredDaemonTestHome({ prefix: 'cli-usage-deletion-' }, async () => {
    const sockets = await createRequesterCurrentnessSocketHarness();
    onTestFinished(() => sockets.close());
    const serverHttpBaseUrl = sockets.serverUrl;
    vi.stubGlobal('fetch', async () => Response.json(FeaturesResponseSchema.parse({ features: { sessions: { enabled: true } },
      capabilities: { serverIdentity: { serverIdentityId: 'srv_usage_deletion' } } })));
    const home = Fastify();
    registerPlainArtifactRoutes(home, 'owner');
    home.get('/v1/account/profile', async () => ({ id: 'owner' }));
    home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
    home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: serverHttpBaseUrl });
    onTestFinished(async () => { restoreHttp(); await home.close(); });
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    await handleActionsCommand(['invoke', actionId, '--input-json',
      JSON.stringify({ serverId: 'home', machineId: 'machine', sourceId: 'root' }), '--yes', '--json'], {
      readCredentialsFn: async () => credentials,
      createExecutorFn: params => ({
        ...createCliActionExecutor({ ...params, token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
          serverId: 'home', serverHttpBaseUrl, serverIdentityId: 'srv_usage_deletion', runtimeActionMachineId: 'machine',
          isApprovalExecutionOriginCurrent: async () => true,
          actionsSettingsProvider: createActionSettingsProvider({ allowEnvironmentOverride: false, accountSettings: AccountSettingsSchema.parse({}) }) }),
        resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); },
      }),
    });
    expect(machine.methods).toEqual([actionId]);
    expect(JSON.parse(output), output).toMatchObject(printed);
  });
});
