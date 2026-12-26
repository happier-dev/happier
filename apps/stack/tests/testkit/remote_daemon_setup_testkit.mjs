import { writeLoggedJsonBin } from '../../scripts/testkit/core/fake_bin_harness.mjs';
import { resolveStackRootFromMeta } from '../../scripts/testkit/core/stack_root.mjs';
import { createSyncLoggedCommandHarness } from '../../scripts/testkit/core/sync_logged_command_harness.mjs';

const stackRoot = resolveStackRootFromMeta(import.meta.url);

const logEnvVar = 'REMOTE_DAEMON_SETUP_LOG';

export function createRemoteDaemonSetupHarness(t, { prefix } = {}) {
  const harness = createSyncLoggedCommandHarness(t, {
    prefix,
    stackRoot,
    scriptName: 'remote_cmd.mjs',
    logEnvVar,
    setupBins: ({ tmp }) => ({
      binDirs: ['happier', 'ssh', 'scp'].map(name => writeLoggedJsonBin({
        root: tmp,
        name,
        logEnvVar,
        body: name === 'happier' ? '' : 'process.exit(1);',
      }).binDir),
    }),
  });

  return {
    readInvocationsLog: harness.readLog,
    runRemoteCommand: harness.runCommand,
  };
}
