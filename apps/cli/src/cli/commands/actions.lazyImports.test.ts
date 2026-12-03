import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

describe('Action command loading', () => {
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
