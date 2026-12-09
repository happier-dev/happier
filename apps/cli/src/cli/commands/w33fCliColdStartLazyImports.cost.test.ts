import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(import.meta.dirname, '../../../../..');
const REGISTER_SOURCE_RUNTIME = resolve(REPO_ROOT, 'packages/cli-common/registerSourceRuntime.mjs');
const CLI_TSCONFIG = resolve(REPO_ROOT, 'apps/cli/tsconfig.json');

async function measureLoadedModules(params: Readonly<{
  entryPath: string;
  exportName: string;
  callArgs: readonly unknown[];
  forbiddenSuffixes: readonly string[];
}>): Promise<Readonly<{
  totalLoaded: number;
  forbiddenLoaded: readonly string[];
}>> {
  const script = `
    import { registerHooks } from 'node:module';
    import { pathToFileURL } from 'node:url';
    const loaded = [];
    const hooks = registerHooks({
      load(url, context, next) {
        loaded.push(url);
        return next(url, context);
      },
    });
    const origLog = console.log;
    console.log = () => {};
    try {
      const mod = await import(pathToFileURL(${JSON.stringify(params.entryPath)}).href);
      await mod[${JSON.stringify(params.exportName)}](...${JSON.stringify(params.callArgs)});
    } finally {
      console.log = origLog;
      hooks.deregister();
    }
    const suffixes = ${JSON.stringify(params.forbiddenSuffixes)};
    const forbiddenLoaded = loaded.filter((url) => suffixes.some((suffix) => url.includes(suffix)));
    process.stdout.write(JSON.stringify({ totalLoaded: loaded.length, forbiddenLoaded }));
  `;

  const { stdout } = await execFileAsync(
    process.execPath,
    ['--import', REGISTER_SOURCE_RUNTIME, '--input-type=module', '-e', script],
    {
      env: {
        ...process.env,
        TSX_TSCONFIG_PATH: CLI_TSCONFIG,
      },
      maxBuffer: 10 * 1024 * 1024,
    },
  );

  return JSON.parse(stdout.trim()) as Readonly<{
    totalLoaded: number;
    forbiddenLoaded: readonly string[];
  }>;
}

describe('W33-F CLI cold-start lazy import cost contracts', () => {
  it('auth/apiTokens --help loads 0 heavy crypto/network/executor modules', async () => {
    const result = await measureLoadedModules({
      entryPath: resolve(import.meta.dirname, 'auth/apiTokens.ts'),
      exportName: 'handleAuthApiTokens',
      callArgs: [['--help']],
      forbiddenSuffixes: [
        '/createCliActionExecutorFromCredentials.ts',
        '/credentialAxios.ts',
        '/persistence.ts',
        '/privateLabels.ts',
        '/accountProfile.ts',
        '/serverFeaturesClient.ts',
        '/accountServerActionDeps.ts',
        '/readCliAccountRecoveryContentHistory.ts',
        '/serverSelection.ts',
        '/tweetnacl/',
      ],
    });
    expect(result.forbiddenLoaded).toEqual([]);
  }, 120_000);

  it('pluginsSettings --help loads 0 action-spec/compiler/persistence/daemon modules', async () => {
    const result = await measureLoadedModules({
      entryPath: resolve(import.meta.dirname, 'pluginsSettings.ts'),
      exportName: 'handlePluginsSettingsCommand',
      callArgs: [['--help']],
      forbiddenSuffixes: [
        '/actionSpecs.ts',
        '/actionInputJsonSchema.ts',
        '/compiledCommands.ts',
        '/parseCommandInput.ts',
        '/persistence.ts',
        '/pluginInvocationLogsMachine.ts',
        '/tryHandleApprovalRequestCreated.ts',
        '/normalizeActionExecuteResult.ts',
      ],
    });
    expect(result.forbiddenLoaded).toEqual([]);
  }, 120_000);

  it('relay/access --help loads 0 SSH/systemTasks/profile/prompt modules', async () => {
    const result = await measureLoadedModules({
      entryPath: resolve(import.meta.dirname, 'relay/access.ts'),
      exportName: 'runRelayAccessSubcommand',
      callArgs: [['--help']],
      forbiddenSuffixes: [
        '/sshTransport.ts',
        '/sshHostTrustPrompt.ts',
        '/promptInput.ts',
        '/promptSecret.ts',
        '/serverProfiles.ts',
        '/cli-common/src/ssh/',
        '/cli-common/src/systemTasks/index.ts',
        '/cli-common/src/systemTasks/kinds/relayAccess',
      ],
    });
    expect(result.forbiddenLoaded).toEqual([]);
  }, 120_000);

  it('relay/host --help loads 0 SSH/firstPartyRuntime/relayHost/profile modules', async () => {
    const result = await measureLoadedModules({
      entryPath: resolve(import.meta.dirname, 'relay/host.ts'),
      exportName: 'runRelayHostSubcommand',
      callArgs: [['--help']],
      forbiddenSuffixes: [
        '/sshTransport.ts',
        '/serverProfiles.ts',
        '/backgroundServiceFollowUp.ts',
        '/hostReachability.ts',
        '/promptInput.ts',
        '/configuration.ts',
        '/cli-common/src/ssh/',
        '/cli-common/src/relayHost/',
        '/cli-common/src/firstPartyRuntime/',
        '/cli-common/src/systemTasks/',
      ],
    });
    expect(result.forbiddenLoaded).toEqual([]);
  }, 120_000);
});
