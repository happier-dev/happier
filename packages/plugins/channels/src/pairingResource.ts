import type {
  PluginDynamicResourceInvocationOptionsV1,
  PluginDynamicResourceRuntime,
} from '@happier-dev/plugin-sdk/resources';

import {
  CHANNEL_STATE_COLLECTION,
  CHANNEL_STATE_INDEX_ID,
  CHANNEL_STATE_RECORD_KIND,
} from './collections.js';
import { projectConversationConnectionManagementRow } from './accountLocalBindingPolicy.js';
import type { ConversationPairingManager } from './pairing.js';
import { requireChannelsResourceAccountStorage } from './requiredAccountStorage.js';

const EMPTY_CONNECTION_IDS: ReadonlySet<string> = new Set();

async function readPairingResource(
  pairing: ConversationPairingManager,
  options: PluginDynamicResourceInvocationOptionsV1,
): Promise<string> {
  const activeConnectionIds = pairing.readActiveConnectionIds();
  if (activeConnectionIds.size === 0) {
    return JSON.stringify(pairing.readManagementProjection(EMPTY_CONNECTION_IDS));
  }
  const collection = requireChannelsResourceAccountStorage(options, 'pairing').collection(CHANNEL_STATE_COLLECTION);
  const accountConnectionIds = new Set<string>();
  const pages = await Promise.all([...activeConnectionIds].map((connectionId) => collection.query({
    index: CHANNEL_STATE_INDEX_ID.byKind,
    prefix: [CHANNEL_STATE_RECORD_KIND.connection, connectionId],
    order: 'asc',
    limit: 1,
  }, { signal: options.signal })));
  for (const page of pages) {
    for (const row of page.rows) {
      accountConnectionIds.add(projectConversationConnectionManagementRow(row).connectionId);
    }
  }
  return JSON.stringify(pairing.readManagementProjection(accountConnectionIds));
}

/**
 * The pairing manager remains the sole owner of short-lived challenge and
 * proposal state, including which Account partition each item belongs to. The
 * Account connection index this Resource reads is that partition, and it is
 * handed to the manager instead of being applied to an already-answered
 * whole-daemon projection, so the producer stays the only decision-maker. The
 * generic Resource host owns delivery, currentness, cancellation, and observer
 * lifecycle for the partitioned view.
 */
export function createConversationPairingResourceRuntime(
  pairing: ConversationPairingManager,
): PluginDynamicResourceRuntime {
  return {
    async read(options) {
      return readPairingResource(pairing, options);
    },
    observe(invalidate, options) {
      const accountStorage = requireChannelsResourceAccountStorage(options, 'pairing');
      const pairingObservation = pairing.subscribe(() => invalidate());
      const connectionObservation = accountStorage.collection(CHANNEL_STATE_COLLECTION).watch({
        index: CHANNEL_STATE_INDEX_ID.byKind,
        prefix: [CHANNEL_STATE_RECORD_KIND.connection],
        order: 'asc',
      }, (notice) => {
        const activeIds = pairing.readActiveConnectionIds();
        if (activeIds.size === 0) return;
        if (notice?.kind === 'changed' && notice.rowIds?.length && !notice.rowIds.some((id) => activeIds.has(id))) {
          return;
        }
        invalidate();
      });
      return {
        dispose() {
          pairingObservation.dispose();
          connectionObservation.dispose();
        },
      };
    },
  };
}
