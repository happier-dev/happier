import type { PluginEphemeralSharedScope } from '@happier-dev/plugin-sdk';
import type {
  DatabaseDescribeInputV1,
  DatabaseTargetV1,
} from '@happier-dev/plugin-sdk/database';
import { workbenchTargetKey } from '../../targetIdentity.js';
import type { WorkbenchLaunchInput } from './launch.js';

export type OneTimeConnection = NonNullable<
  DatabaseDescribeInputV1['oneTimeConnection']
>;
/** The page holds no address for a database opened once, after a reload for example; only the person can give it again. */
export const DATABASE_ONE_TIME_ADDRESS_FORGOTTEN = 'database_one_time_address_forgotten';

export type WorktreeScope = Extract<WorkbenchLaunchInput['scope'], { kind: 'worktree' }>;
type ConnectionHandoff = Readonly<{ connection: OneTimeConnection; scope: WorktreeScope }>;
type Holder = {
  source?: ConnectionHandoff;
  settled: Promise<{ error?: unknown }>;
  settle(result: { error?: unknown }): void;
};

/**
 * The Connect form makes one transient handoff to the destination's confidential Describe Action.
 * Taking the address clears it from the handoff before the Action sends it to the daemon.
 */
export function holdOneTimeConnection(
  scope: PluginEphemeralSharedScope | null | undefined,
  target: DatabaseTargetV1,
  source?: ConnectionHandoff,
) {
  const lease = scope?.acquire<Holder>(
    `database.oneTimeConnection:${workbenchTargetKey(target)}`,
    () => {
      let settle!: Holder['settle'];
      const value: Holder = {
        settled: new Promise(resolve => { settle = resolve; }),
        settle: result => settle(result),
      };
      return {
        value,
        dispose: () => {
          delete value.source;
        },
      };
    },
  );
  if (!lease) return null;
  if (source) lease.value.source = source;
  return {
    originScope: lease.value.source?.scope,
    hasCredential: () => lease.value.source !== undefined,
    take() {
      const credential = lease.value.source?.connection;
      delete lease.value.source;
      return credential;
    },
    settled: lease.value.settled,
    settle: lease.value.settle,
    release: () => lease.release(),
  };
}
