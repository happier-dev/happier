import axios from '@/api/client/credentialAxios';
import { requestOriginHeaders } from '@/api/client/requestOrigin';
import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } from '@happier-dev/protocol/sessions/follow/changes';
import {
  ACCOUNT_ACTIVITY_DELIVERY_PRESENCE_HTTP_PATH_V1,
  ACCOUNT_PUSH_REGISTRATIONS_CHANGE_ENTITY_ID,
  ACCOUNT_WORKFLOW_FOLLOW_RECEIVERS_CHANGE_ENTITY_ID,
  AccountActivityDeliveryPresenceV1Schema,
  type AccountActivityDeliveryPresenceV1,
} from '@happier-dev/protocol/sessions/follow/accountActivityDeliveryPresenceV1';

type Scope = Readonly<{ token: string; serverHttpBaseUrl: string }>;
const connected = new Map<string, () => AccountActivityDeliveryPresenceV1 | undefined>();
const keyFor = (scope: Scope) => JSON.stringify([scope.token, normalizeServerHttpBaseUrl(scope.serverHttpBaseUrl)]);

export function readAccountDeliveryPresence(scope: Scope): AccountActivityDeliveryPresenceV1 | undefined {
  return connected.get(keyFor(scope))?.();
}

export function hasAccountDeliveryPresenceBinding(scope: Scope): boolean {
  return connected.has(keyFor(scope));
}

export function bindAccountDeliveryPresence(scope: Scope, read: () => AccountActivityDeliveryPresenceV1 | undefined): () => void {
  const key = keyFor(scope);
  connected.set(key, read);
  return () => {
    if (connected.get(key) === read) connected.delete(key);
  };
}

export function isAccountDeliveryPresenceEntity(entityId: string): boolean {
  return entityId === ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID || entityId === ACCOUNT_PUSH_REGISTRATIONS_CHANGE_ENTITY_ID
    || entityId === ACCOUNT_WORKFLOW_FOLLOW_RECEIVERS_CHANGE_ENTITY_ID || entityId === NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1;
}

/** One projection for the authenticated daemon transport. An unobserved fact
 * gives callers no basis for skipping the existing live transport. */
export function createAccountDeliveryPresence(scope: Scope, onChange?: (presence: AccountActivityDeliveryPresenceV1 | undefined) => void) {
  let snapshot: AccountActivityDeliveryPresenceV1 | undefined;
  let pending: AbortController | undefined;
  const read = () => snapshot;
  const release = bindAccountDeliveryPresence(scope, read);
  const publish = (next: AccountActivityDeliveryPresenceV1 | undefined) => {
    if (snapshot === next) return;
    snapshot = next;
    onChange?.(next);
  };
  const invalidate = () => {
    pending?.abort();
    pending = undefined;
    publish(undefined);
  };
  return {
    read,
    async refresh() {
      invalidate();
      const request = new AbortController();
      pending = request;
      try {
        const response = await axios.get(`${scope.serverHttpBaseUrl}${ACCOUNT_ACTIVITY_DELIVERY_PRESENCE_HTTP_PATH_V1}`, {
          headers: {
            ...requestOriginHeaders({ owner: 'account-delivery-presence', purpose: 'observe-delivery-demand',
              callSite: 'notifications/activity/accountDeliveryPresence.ts#refresh' }),
            Authorization: `Bearer ${scope.token}`,
          },
          signal: request.signal,
          validateStatus: () => true,
        });
        if (pending === request && response.status === 200) {
          publish(AccountActivityDeliveryPresenceV1Schema.safeParse(response.data).data);
        }
      } catch {
        // The incumbent read remains available on older Homes and after a failed observation.
      } finally {
        if (pending === request) pending = undefined;
      }
    },
    dispose() {
      invalidate();
      release();
    },
  };
}
