import type { PluginEphemeralSharedScope } from '@happier-dev/plugin-sdk';
import type {
  DatabaseDescribeInputV1,
  DatabaseTargetV1,
} from '@happier-dev/plugin-sdk/database';
import { workbenchTargetKey } from '../../targetIdentity.js';

export type OneTimeConnection = NonNullable<
  DatabaseDescribeInputV1['oneTimeConnection']
>;
type Holder = {
  connection?: OneTimeConnection;
  taken: Promise<void>;
  take(): void;
};

/**
 * A one-time address lives only in this client's memory, shared by the form that took it and the workbench page that
 * uses it. The form passes it on: its hold lasts until the page takes its own (`taken`), and the page's hold lasts for
 * the page's life. The last hold to go drops the address; nothing is stored or retained when idle.
 */
export function holdOneTimeConnection(
  scope: PluginEphemeralSharedScope | null | undefined,
  target: DatabaseTargetV1,
  connection?: OneTimeConnection,
) {
  const lease = scope?.acquire<Holder>(
    `database.oneTimeConnection:${workbenchTargetKey(target)}`,
    () => {
      let take!: () => void;
      const value: Holder = {
        taken: new Promise<void>((resolve) => {
          take = resolve;
        }),
        take: () => take(),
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
  else if (lease.value.connection) lease.value.take();
  return {
    read: () => lease.value.connection,
    taken: lease.value.taken,
    release: () => lease.release(),
  };
}
