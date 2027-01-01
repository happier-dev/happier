import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import packageJson from '../../../package.json' with { type: 'json' };

describe('Action command loading', () => {
  it('loads no process launch implementation when importing CLI dispatch', async () => {
    const repo = resolve(import.meta.dirname, '../../../../..');
    const entry = resolve(import.meta.dirname, '../dispatch.ts');
    const script = `
      import { registerHooks } from 'node:module';
      import { pathToFileURL } from 'node:url';
      const launchModules = new Set(['systemdUserResourceGovernor.ts', 'processCustody.ts']);
      const loaded = [];
      const hooks = registerHooks({ load(url, context, next) {
        const name = url.split('/').at(-1);
        if (launchModules.has(name)) loaded.push(name);
        return next(url, context);
      } });
      try {
        await import(pathToFileURL(${JSON.stringify(entry)}).href);
        console.log(JSON.stringify(loaded));
      } finally {
        hooks.deregister();
      }
    `;
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'), '--input-type=module', '-e', script,
    ], { env: { ...process.env, TSX_TSCONFIG_PATH: resolve(repo, 'apps/cli/tsconfig.json') } });
    expect(JSON.parse(stdout.trim())).toEqual([]);
  }, 120_000);

  it('refuses a disabled plugin Action during descriptor admission without loading the credentialed execution graph', async () => {
    const repo = resolve(import.meta.dirname, '../../../../..');
    const entry = resolve(import.meta.dirname, 'actions.ts');
    const script = `
      import { once } from 'node:events';
      import { createServer } from 'node:http';
      import { registerHooks } from 'node:module';
      import { pathToFileURL } from 'node:url';
      const pluginId = 'happier.analytics-views';
      let intentReads = 0;
      const server = createServer((request, response) => {
        response.setHeader('content-type', 'application/json');
        if (request.url === '/v2/account/settings') {
          return response.end(JSON.stringify({ version: 1, content: { t: 'plain', v: {} } }));
        }
        if (request.method === 'POST' && request.url === '/v1/plugins/availability/intents/read') {
          intentReads++;
          return response.end(JSON.stringify({
            availabilityCursor: 1, hostingCapability: { enabled: true, maxArtifactBytes: 16777216, maxAccountBytes: 268435456 },
            intent: { pluginId, desiredVersion: '1.0.0', enabled: false, offlineUiHosting: 'enabled', revision: '1', writableCollections: [] },
            release: null, uiArtifacts: [], packageAssets: [],
          }));
        }
        response.writeHead(404).end('{}');
      });
      await once(server.listen(0, '127.0.0.1'), 'listening');
      process.env.HAPPIER_SERVER_URL = 'http://127.0.0.1:' + server.address().port;
      const loaded = [];
      const hooks = registerHooks({ load(url, context, next) {
        if (url.endsWith('/createCliActionExecutorFromCredentials.ts') || url.endsWith('/createCliActionExecutor.ts')) loaded.push(url);
        return next(url, context);
      } });
      try {
        const { handleActionsCommand } = await import(pathToFileURL(${JSON.stringify(entry)}).href);
        const token = 'e30.' + Buffer.from(JSON.stringify({ sub: 'plugin-census-fixture', tokenEpoch: 0 })).toString('base64url') + '.signature';
        await handleActionsCommand(['invoke', pluginId + '/actions/list', '--input-json', '{}', '--json'], {
          readCredentialsFn: async () => ({ token, encryption: null, credentialProvenance: 'stored_session' }),
        });
        process.exitCode = 0;
        console.log(JSON.stringify({ intentReads, heavyModuleLoads: loaded.length }));
      } finally {
        hooks.deregister();
        server.close();
      }
    `;
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'), '--input-type=module', '-e', script,
    ], { env: { ...process.env, TSX_TSCONFIG_PATH: resolve(repo, 'apps/cli/tsconfig.json') } });
    const [envelope, census] = stdout.trim().split('\n');
    expect(JSON.parse(envelope!)).toMatchObject({ ok: false, error: { code: 'plugin_disabled' } });
    expect(JSON.parse(census!)).toEqual({ intentReads: 1, heavyModuleLoads: 0 });
  }, 120_000);

  it('keeps unrelated Action setup out of successful Machine plugin invocations', async () => {
    const repo = resolve(import.meta.dirname, '../../../../..');
    const entry = resolve(import.meta.dirname, 'actions.ts');
    const script = `
      import { once } from 'node:events';
      import { mkdtemp, rm } from 'node:fs/promises';
      import { createServer } from 'node:http';
      import { registerHooks } from 'node:module';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      import { pathToFileURL } from 'node:url';
      const pluginId = 'happier.analytics-views';
      const id = pluginId + '/actions/list';
      const home = await mkdtemp(join(tmpdir(), 'actions-plugin-load-'));
      process.env.HAPPIER_HOME_DIR = home;

      const requests = [];
      let intentReads = 0;
      const server = createServer(async (request, response) => {
        response.setHeader('content-type', 'application/json');
        if (request.url === '/v2/account/settings') {
          return response.end(JSON.stringify({ version: 1, content: { t: 'plain', v: {} } }));
        }
        if (request.method === 'POST' && request.url === '/v1/plugins/availability/intents/read') {
          intentReads++;
          return response.end(JSON.stringify({ availabilityCursor: 1, hostingCapability: { enabled: false },
            intent: null, release: null, uiArtifacts: [], packageAssets: [] }));
        }
        if (request.url === '/plugins/actions/execute' && request.headers['x-happier-daemon-token'] === 'test-control-token') {
          const chunks = [];
          for await (const chunk of request) chunks.push(chunk);
          const action = JSON.parse(Buffer.concat(chunks).toString());
          requests.push(action.actionId);
          const payload = action.actionId === 'action.spec.get' && action.input.id === id
            ? { actionSpec: { id, title: 'List Analytics Views', description: 'List views', executionPlacement: 'machine',
                safety: 'safe', placements: [], slash: null, bindings: null, examples: null,
                surfaces: { cli: true }, inputHints: null, inputSchema: { type: 'object', additionalProperties: false } } }
            : action.actionId === 'action.invoke' && action.input.action.pluginId === pluginId
              ? { items: [] } : null;
          if (payload) return response.end(JSON.stringify({ matched: true, result: { ok: true, result: payload } }));
        }
        response.writeHead(404).end('{}');
      });
      await once(server.listen(0, '127.0.0.1'), 'listening');
      process.env.HAPPIER_SERVER_URL = 'http://127.0.0.1:' + server.address().port;
      let unrelatedLoads = 0;
      let heavyModuleLoads = 0;
      let approvalPromptLoads = 0;
      let builtInCompilerLoads = 0;
      let managedInstallationLoads = 0;
      let protocolActionsBarrelLoads = 0;
      let enrollmentLoads = 0;
      let externalActionApiLoads = 0;
      let preCredentialLoads;
      let settingsDecryptorLoads = 0;
      let textMergeEngineLoads = 0;
      let syncClientBarrelLoads = 0;
      let deploymentTelemetryBarrelLoads = 0;
      const hooks = registerHooks({ load(url, context, next) {
        if (url.endsWith('/cli/src/settings/accountSettingsClient.ts')) settingsDecryptorLoads++;
        if (/\\/packages\\/deployments\\/(?:src|dist)\\/telemetry\\/export\\.(?:ts|js)$/.test(url)) deploymentTelemetryBarrelLoads++;
        if (/\\/packages\\/protocol\\/(?:src|dist)\\/diff\\/threeWayText\\.(?:ts|js)$/.test(url)) textMergeEngineLoads++;
        if (/\\/packages\\/sync-client\\/(?:src|dist)\\/index\\.(?:ts|js)$/.test(url)) syncClientBarrelLoads++;
        if (url.endsWith('/cli/actions/compileSingleCommand.ts')) builtInCompilerLoads++;
        if (url.endsWith('/cli/src/machines/managed/installationResponse.ts')) managedInstallationLoads++;
        if (/\\/packages\\/protocol\\/(?:src|dist)\\/actions\\/index\\.(?:ts|js)$/.test(url)) protocolActionsBarrelLoads++;
        if (/\\/packages\\/protocol\\/(?:src|dist)\\/machines\\/enrollmentV1\\.(?:ts|js)$/.test(url)) enrollmentLoads++;
        if (/\\/packages\\/protocol\\/(?:src|dist)\\/actions\\/externalActionApi\\.(?:ts|js)$/.test(url)) externalActionApiLoads++;
        if (url.endsWith('/approvalPrompt.ts')) approvalPromptLoads++;
        if (url.endsWith('/installedWorkflowActionAuthorization.ts')) unrelatedLoads++;
        if (url.endsWith('/createCliActionExecutorFromCredentials.ts') || url.endsWith('/createCliActionExecutor.ts')) heavyModuleLoads++;
        return next(url, context);
      } });
      try {
        const { writeDaemonState } = await import(pathToFileURL(${JSON.stringify(resolve(repo, 'apps/cli/src/persistence.ts'))}).href);
        writeDaemonState({ pid: process.pid, httpPort: server.address().port,
          startedAt: Date.now(), startedWithCliVersion: ${JSON.stringify(packageJson.version)}, controlToken: 'test-control-token' });
        const { handleActionsCommand } = await import(pathToFileURL(${JSON.stringify(entry)}).href);
        const token = 'e30.' + Buffer.from(JSON.stringify({ sub: 'plugin-census-fixture', tokenEpoch: 0 })).toString('base64url') + '.signature';
        await handleActionsCommand(['invoke', id, '--input-json', '{}', '--json'], {
          readCredentialsFn: async () => {
            preCredentialLoads ??= { enrollmentLoads, externalActionApiLoads };
            return { token, encryption: null, credentialProvenance: 'stored_session' };
          },
        });
        process.exitCode = 0;
        console.log(JSON.stringify({ requests, intentReads, unrelatedLoads, heavyModuleLoads, approvalPromptLoads, builtInCompilerLoads, managedInstallationLoads, protocolActionsBarrelLoads, preCredentialLoads, settingsDecryptorLoads, textMergeEngineLoads, syncClientBarrelLoads, deploymentTelemetryBarrelLoads }));
      } finally {
        hooks.deregister();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(home, { recursive: true, force: true });
      }
    `;
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--conditions=happier-source', '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
      '--input-type=module', '-e', script,
    ], { cwd: repo, env: { ...process.env, TSX_TSCONFIG_PATH: resolve(repo, 'apps/cli/tsconfig.json') } });
    const [envelope, census] = stdout.trim().split('\n');
    expect(JSON.parse(envelope!), census).toMatchObject({ ok: true });
    expect(JSON.parse(census!)).toEqual({ requests: ['action.spec.get', 'action.invoke'], intentReads: 1, unrelatedLoads: 0, heavyModuleLoads: 1, approvalPromptLoads: 0,
      builtInCompilerLoads: 0, managedInstallationLoads: 0, protocolActionsBarrelLoads: 0,
      preCredentialLoads: { enrollmentLoads: 0, externalActionApiLoads: 0 },
      settingsDecryptorLoads: 0, textMergeEngineLoads: 0, syncClientBarrelLoads: 0, deploymentTelemetryBarrelLoads: 0 });
  }, 120_000);

  it('resolves a live daemon control target without loading daemon command clients', async () => {
    const repo = resolve(import.meta.dirname, '../../../../..');
    const entry = resolve(repo, 'apps/cli/src/daemon/multiDaemon.ts');
    const script = `
      import { once } from 'node:events';
      import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
      import { createServer } from 'node:http';
      import { registerHooks } from 'node:module';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      import { pathToFileURL } from 'node:url';
      const home = await mkdtemp(join(tmpdir(), 'actions-daemon-target-load-'));
      process.env.HAPPIER_HOME_DIR = home;
      const controlToken = 'target-load-control';
      const server = createServer((request, response) => {
        if (request.url === '/ping' && request.headers['x-happier-daemon-token'] === controlToken) {
          return response.end(JSON.stringify({ status: 'ok' }));
        }
        response.writeHead(401).end();
      });
      await once(server.listen(0, '127.0.0.1'), 'listening');
      const serverDir = join(home, 'servers', 'fixture-home');
      await mkdir(serverDir, { recursive: true });
      const state = { pid: process.pid, httpPort: server.address().port, controlToken,
        startedAt: Date.now(), startedWithCliVersion: 'test-cli' };
      await writeFile(join(serverDir, 'daemon.state.json'), JSON.stringify(state));
      let serviceCommandLoads = 0;
      let daemonControlClientLoads = 0;
      let firstPartyRuntimeBarrelLoads = 0;
      const hooks = registerHooks({ load(url, context, next) {
        if (url.endsWith('/cli/src/daemon/service/cli.ts')) serviceCommandLoads++;
        if (url.endsWith('/cli/src/daemon/controlClient.ts')) daemonControlClientLoads++;
        if (url.endsWith('/cli-common/src/firstPartyRuntime/index.ts')) firstPartyRuntimeBarrelLoads++;
        return next(url, context);
      } });
      try {
        const { resolveLiveDaemonControlTargetForServer } = await import(pathToFileURL(${JSON.stringify(entry)}).href);
        const target = await resolveLiveDaemonControlTargetForServer('fixture-home');
        console.log(JSON.stringify({ target, serviceCommandLoads, daemonControlClientLoads, firstPartyRuntimeBarrelLoads }));
      } finally {
        hooks.deregister();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(home, { recursive: true, force: true });
      }
    `;
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--conditions=happier-source', '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
      '--input-type=module', '-e', script,
    ], { cwd: repo, env: { ...process.env, TSX_TSCONFIG_PATH: resolve(repo, 'apps/cli/tsconfig.json') } });
    expect(JSON.parse(stdout.trim())).toEqual({
      target: { pid: expect.any(Number), httpPort: expect.any(Number), startedWithCliVersion: 'test-cli', controlToken: 'target-load-control' },
      serviceCommandLoads: 0,
      daemonControlClientLoads: 0,
      firstPartyRuntimeBarrelLoads: 0,
    });
  }, 120_000);

  it('does not load the Protocol root or execution kernel for a cancelled inbox.get', async () => {
    const repo = resolve(import.meta.dirname, '../../../../..');
    const entry = resolve(import.meta.dirname, 'actions.ts');
    const script = `
      import { registerHooks } from 'node:module';
      import { pathToFileURL } from 'node:url';
      const loaded = [];
      registerHooks({ load(url, context, next) {
        loaded.push(url);
        return next(url, context);
      }});
      const { handleActionsCommand } = await import(pathToFileURL(${JSON.stringify(entry)}).href);
      await handleActionsCommand(['invoke', 'inbox.get', '--input-json', '{}', '--json'], {
        // Credentials and saved profiles are device-storage boundaries. Keep the
        // real command and credentialed executor beneath those boundaries.
        readCredentialsFn: async () => ({ token: 'inbox-load-fixture', encryption: null }),
        getServerProfileFn: async () => { throw new Error('profile_not_stored'); },
      }, AbortSignal.abort());
      process.exitCode = 0;
      console.log(JSON.stringify({
        protocolRootLoads: loaded.filter(url => /\\/packages\\/protocol\\/(?:src|dist)\\/index\\.(?:ts|js)$/.test(url)).length,
        executionKernelLoads: loaded.filter(url => url.endsWith('/createCliActionExecutor.ts')).length,
        credentialExecutorLoads: loaded.filter(url => url.endsWith('/createCliActionExecutorFromCredentials.ts')).length,
      }));
    `;
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'), '--input-type=module', '-e', script,
    ], { env: { ...process.env, TSX_TSCONFIG_PATH: resolve(repo, 'apps/cli/tsconfig.json') } });
    const lines = stdout.trim().split('\n');
    expect(JSON.parse(lines.slice(0, -1).join('\n'))).toMatchObject({
      ok: false, kind: 'actions_invoke', error: { code: 'cancelled' },
    });
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({
      protocolRootLoads: 0, credentialExecutorLoads: 1, executionKernelLoads: 0,
    });
  }, 120_000);

  it('does not load deployment CI, filesystem transfer or Session MCP clients or the full Action catalog for a signed-out built-in Action', async () => {
    const repo = resolve(import.meta.dirname, '../../../../..');
    const entry = resolve(import.meta.dirname, 'actions.ts');
    const script = `
      import { registerHooks } from 'node:module';
      import { pathToFileURL } from 'node:url';
      const names = ['deploymentCiStep.ts', 'accountArtifactStore.ts', 'readEnvironmentForHost.ts', 'createCredentialedFilesystemTransferClient.ts', 'sessionMcpLocalClient.ts', 'actionSpecs.ts', 'actionSpecFamilies.generated.ts', 'compiledCommands.ts'];
      const loaded = [];
      registerHooks({ load(url, context, next) {
        if (names.some(name => url.endsWith('/' + name))) loaded.push(url);
        return next(url, context);
      }});
      const { handleActionsCommand } = await import(pathToFileURL(${JSON.stringify(entry)}).href);
      await handleActionsCommand(['invoke', 'session.list', '--json'], { readCredentialsFn: async () => null });
      process.exitCode = 0;
      console.log(JSON.stringify({ loaded }));
    `;
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'), '--input-type=module', '-e', script,
    ], { env: { ...process.env, TSX_TSCONFIG_PATH: resolve(repo, 'apps/cli/tsconfig.json') } });
    const [envelope, census] = stdout.trim().split('\n');
    expect(JSON.parse(envelope!)).toMatchObject({ ok: false, error: { code: 'not_authenticated' } });
    expect(JSON.parse(census!)).toEqual({ loaded: [] });
  }, 120_000);

  it('loads current policy and the roster without opening unrelated execution families', async () => {
    const repo = resolve(import.meta.dirname, '../../../../..');
    const entry = resolve(repo, 'apps/cli/src/session/actions/createCliActionExecutorFromCredentials.ts');
    const script = `
      import { once } from 'node:events';
      import { createServer } from 'node:http';
      import { registerHooks } from 'node:module';
      import { pathToFileURL } from 'node:url';
      const paths = [];
      const server = createServer((request, response) => {
        const path = new URL(request.url, 'http://127.0.0.1').pathname;
        paths.push(path);
        response.setHeader('content-type', 'application/json');
        if (path === '/v2/account/settings') {
          response.end(JSON.stringify({ version: 1, content: { t: 'plain', v: {} } }));
        } else if (path === '/v1/machines') {
          response.end('[]');
        } else {
          response.writeHead(404).end('{}');
        }
      });
      await once(server.listen(0, '127.0.0.1'), 'listening');
      const loaded = [];
      const hooks = registerHooks({ load(url, context, next) {
        loaded.push(new URL(url).pathname);
        return next(url, context);
      }});
      try {
        const { createCliActionExecutorFromCredentials } = await import(pathToFileURL(${JSON.stringify(entry)}).href);
        const { FeaturesResponseSchema } = await import(pathToFileURL(${JSON.stringify(resolve(repo, 'packages/protocol/src/index.ts'))}).href);
        const token = 'header.' + Buffer.from(JSON.stringify({ sub: 'census', tokenEpoch: 4,
          provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url') + '.signature';
        const serverId = 'srv_home';
        const execute = createCliActionExecutorFromCredentials({
          credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
          serverId, serverIdentityId: serverId, serverApiUrl: 'http://127.0.0.1:' + server.address().port,
          resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated',
            features: FeaturesResponseSchema.parse({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: serverId } } }) }),
        });
        const result = await execute.execute('machines.list', {}, {
          surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, serverIdentityId: serverId,
        });
        const unrelated = loaded.filter(path => [
          '/session/creation/cliActionDeps.ts', '/agent/reviews/comments/executor.ts',
          '/session/actions/projectSourceTeamMove.ts', '/session/actions/cliActionDeps/connections.ts',
          '/session/actions/cliActionDeps/deploymentDefaults.ts',
        ].some(suffix => path.endsWith(suffix)));
        console.log(JSON.stringify({ result, paths, unrelated }));
      } finally {
        hooks.deregister();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    `;
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--conditions=happier-source', '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
      '--input-type=module', '-e', script,
    ], { cwd: repo, env: { ...process.env, TSX_TSCONFIG_PATH: resolve(repo, 'apps/cli/tsconfig.json') } });
    const observed = JSON.parse(stdout.trim().split('\n').at(-1)!);
    expect(observed.result, JSON.stringify({ code: observed.result.errorCode, paths: observed.paths })).toMatchObject({ ok: true, result: { items: [] } });
    expect(observed.paths).toEqual(['/v2/account/settings', '/v1/machines']);
    expect(observed.unrelated).toEqual([]);
  }, 120_000);

  it.each([
    { name: 'Session list', argv: ['session', 'list', '--json'] },
    { name: 'Machine list', argv: ['machines', 'list', '--json'] },
    { name: 'receipt get', argv: ['deployments', 'receipts', 'get', '--action-server-id', 'home', '--deployment-id', 'receipt', '--json'] },
  ])('keeps authenticated execution dependencies out of signed-out $name', async ({ argv }) => {
    const repo = resolve(import.meta.dirname, '../../../../..');
    const registry = resolve(import.meta.dirname, '../commandRegistry.ts');
    const runtime = resolve(import.meta.dirname, '../actions/executeCommand.ts');
    const script = `
      import { registerHooks } from 'node:module';
      import { pathToFileURL } from 'node:url';
      const names = ['approvalPrompt.ts', 'toolsSessionMcp.ts', 'projectAccountRows.ts', 'actionToolContext.ts',
        'serverFeaturesSnapshotStore.ts', 'registryHostV1.ts', 'normalizeActionExecutorThrownError.ts'];
      const loaded = [];
      registerHooks({ load(url, context, next) {
        if (names.some(name => url.endsWith('/' + name))) loaded.push(url);
        return next(url, context);
      }});
      const { resolveAdmittedActionCliCommand } = await import(pathToFileURL(${JSON.stringify(registry)}).href);
      const { runCompiledActionCliCommand } = await import(pathToFileURL(${JSON.stringify(runtime)}).href);
      const argv = ${JSON.stringify(argv)};
      const command = await resolveAdmittedActionCliCommand(argv);
      await runCompiledActionCliCommand({ command, argv,
        deps: { readCredentialsFn: async () => null, hasSessionMcpContextFn: () => false } });
      process.exitCode = 0;
      console.log(JSON.stringify({ loaded }));
    `;
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'), '--input-type=module', '-e', script,
    ], { env: { ...process.env, TSX_TSCONFIG_PATH: resolve(repo, 'apps/cli/tsconfig.json') } });
    const [envelope, census] = stdout.trim().split('\n');
    expect(JSON.parse(envelope!)).toMatchObject({ ok: false, error: { code: 'not_authenticated' } });
    expect(JSON.parse(census!)).toEqual({ loaded: [] });
  }, 120_000);
});
