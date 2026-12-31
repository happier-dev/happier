import { syncInstalledFirstPartyShims } from '@happier-dev/cli-common/firstPartyRuntime';
import { sourceRuntimeCommandDir, withSourceRuntimeCommandPath } from '@happier-dev/cli-common/sourceRuntimeEntries';

/** Expose exactly the source launch selected by the runtime owner to Session shells. */
export async function sourceDaemonCommandEnv({ env, cliHomeDir, cliLaunchSpec }) {
  if (cliLaunchSpec?.sourceSnapshot !== true) return env;
  await syncInstalledFirstPartyShims({ componentId: 'happier-cli', sourceLaunch: {
    shimDir: sourceRuntimeCommandDir(cliHomeDir), command: cliLaunchSpec.command, args: cliLaunchSpec.args, env,
  } });
  return withSourceRuntimeCommandPath({ env, cliHomeDir });
}
