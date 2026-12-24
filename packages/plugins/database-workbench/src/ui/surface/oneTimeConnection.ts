import type { PluginEphemeralSharedScope } from '@happier-dev/plugin-sdk';
import type {
  DatabaseDescribeInputV1,
  DatabaseTargetV1,
} from '@happier-dev/plugin-sdk/database';
import { workbenchTargetKey } from '../../targetIdentity.js';

export type OneTimeConnection = NonNullable<
  DatabaseDescribeInputV1['oneTimeConnection']
>;
/** The page holds no address for a database opened once, after a reload for example; only the person can give it again. */
export const DATABASE_ONE_TIME_ADDRESS_FORGOTTEN = 'database_one_time_address_forgotten';

type Holder = {
  connection?: OneTimeConnection;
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
  connection?: OneTimeConnection,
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
          delete value.connection;
        },
      };
    },
  );
  if (!lease) return null;
  if (connection) lease.value.connection = connection;
  return {
    hasCredential: () => lease.value.connection !== undefined,
    take() {
      const credential = lease.value.connection;
      delete lease.value.connection;
      return credential;
    },
    settled: lease.value.settled,
    settle: lease.value.settle,
    release: () => lease.release(),
  };
}
